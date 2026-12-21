import { afterAll, describe, expect, it, vi } from 'vitest';
import type { Update } from 'grammy/types';
import type { AccessRegister } from '../../src/accessRegister';
import { CODE_BUSY_NOTICE, CODE_FAILED_NOTICE, CODE_LIMIT_NOTICE, CODE_WITHHELD_NOTICE, MAX_CODE_CALLS_PER_DAY } from '../../src/code/agent';
import type { CodeSource } from '../../src/github/code';
import { text, tool, tools, type Step } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, groupText, privateText, replyToBot } from '../helpers/telegram';
import { TOOL_LIMIT_NOTICE } from '../../src/assistant';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const MEMBERS = -1001000000400;
const IT_GROUP = -1001000000500;
const NOW = new Date('2026-12-17T12:00:00.000Z');
const FILE_MARK = 'FILE_BODY_MARKER_7731';
const PATH_MARK = 'src/pass/scan_marker.ts';
const QUESTION_MARK = 'zebra-question-marker';

const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-it', chatId: IT_GROUP, country: 'DE', kind: 'exec', branch: 'DE', team: 'it' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 20, maxAnswerTokens: 400 },
};

/** A fake GitHub reader with invented content; counts its calls. */
function fakeSource(): CodeSource & { calls: number } {
  const source = {
    calls: 0,
    tree: () => Promise.resolve({ paths: [PATH_MARK], truncated: false }),
    read: () => {
      source.calls += 1;
      return Promise.resolve({ text: `// ${FILE_MARK}\nexport function scan() {}`, fromLine: 1, toLine: 2, totalLines: 2, truncated: false });
    },
    search: () => Promise.resolve({ hits: [], fallback: false }),
    recent: () => Promise.resolve([]),
  };
  return source;
}

/** `chat`: where the plain member also sits: the IT exec group, the non-IT exec group, or only the members group. */
async function harness(source: CodeSource, chat: 'it' | 'exec' | 'none' = 'none'): Promise<Harness> {
  const h = await createHarness({
    register,
    now: NOW,
    code: { source, repos: ['example-org/verifier-app', 'example-owner/uzsu-raisbobo'] },
  });
  h.tg.setStatus(GROUP_ID, TG.member.id, 'left');
  h.tg.setStatus(MEMBERS, TG.member.id, 'member');
  h.tg.setStatus(IT_GROUP, TG.member.id, chat === 'it' ? 'member' : 'left');
  if (chat === 'exec') h.tg.setStatus(GROUP_ID, TG.member.id, 'member');
  await h.rawStore.insertRegisterPerson({ name: 'Amina', telegramId: TG.amina.id, telegramUsername: 'aminak', source: 'card', now: NOW });
  await h.rawStore.insertRegisterPerson({ name: 'Plain Member', telegramId: TG.member.id, telegramUsername: 'plain_member', source: 'card', now: NOW });
  return h;
}

const toolNames = (h: Harness, index = 0): string[] => ((h.model.requests[index]!.tools ?? []) as { name: string }[]).map((entry) => entry.name);
const subSystem = (h: Harness): string => JSON.stringify(h.model.requests[1]!.system);
const contentOf = (h: Harness, request: number): string => h.model.toolResults(request)[0]!.content as string;
/** The requests the main model got: the only ones that carry ask_code among their tools. */
const mainRequests = (h: Harness): number => h.model.requests.filter((request) => ((request.tools ?? []) as { name: string }[]).some((entry) => entry.name === 'ask_code')).length;
const PRIVATE_AMINA = TG.amina.id;

/** The main model asks, the sub-agent reads one file and answers `final`, which is the reply. */
function script(h: Harness, final: string): void {
  h.model.script(tool('ask_code', { question: `How does the scan work? ${QUESTION_MARK}` }), tool('code_read', { repo: 'verifier-app', path: PATH_MARK }), text(final));
}

const ANSWER = 'Members show their pass at the door and the door opens when the pass is valid.';

describe('ask_code', () => {
  it('is offered to every tier when code access is configured, and to nobody otherwise', async () => {
    const member = await harness(fakeSource());
    member.model.script(text('Hi.'));
    await member.send(privateText(TG.member, 'hello'));
    expect(toolNames(member)).toContain('ask_code');

    const exec = await harness(fakeSource());
    exec.model.script(text('Hi.'));
    await exec.send(privateText(TG.amina, 'hello'));
    expect(toolNames(exec)).toContain('ask_code');

    const off = await createHarness({ register, now: NOW });
    off.tg.setStatus(GROUP_ID, TG.member.id, 'left');
    off.tg.setStatus(MEMBERS, TG.member.id, 'member');
    off.model.script(text('Hi.'));
    await off.send(privateText(TG.member, 'hello'));
    expect(toolNames(off)).not.toContain('ask_code');
  });

  it('P1: sends the sub-agent answer as the reply, and the main model never sees what the sub-agent read', async () => {
    const source = fakeSource();
    const h = await harness(source);
    script(h, ANSWER);

    await h.send(privateText(TG.member, `how does the scan work? ${QUESTION_MARK}`));

    expect(source.calls).toBe(1);
    expect(subSystem(h)).toContain('plain human words only');
    expect(JSON.stringify(h.model.requests[2]!.messages)).toContain(FILE_MARK);
    expect(mainRequests(h)).toBe(1);
    expect(h.model.requests).toHaveLength(3);
    const main = JSON.stringify(h.model.requests[0]!.messages);
    expect(main).not.toContain(FILE_MARK);
    expect(main).not.toContain('code_read');
    expect(h.tg.lastTextTo(TG.member.id)).toBe(ANSWER);
  });

  it('keeps the same tools on the last round and only forbids their use there', async () => {
    const h = await harness(fakeSource());
    const read = () => tool('code_read', { repo: 'verifier-app', path: PATH_MARK });
    h.model.script(tool('ask_code', { question: 'How does the scan work?' }), read(), read(), read(), read(), read(), read(), text(ANSWER));

    await h.send(privateText(TG.member, 'how does the scan work?'));

    expect(h.model.requests).toHaveLength(8);
    expect(h.model.requests[7]!.tools).toEqual(h.model.requests[1]!.tools);
    expect(h.model.requests[6]!.tool_choice).toBeUndefined();
    expect(h.model.requests[7]!.tool_choice).toEqual({ type: 'none' });
    expect(h.tg.lastTextTo(TG.member.id)).toBe(ANSWER);
  });

  it('P1: gives leadership in a private chat, IT and a member group the same prompt and the same answer', async () => {
    const places: [string, (h: Harness) => Promise<void>, number][] = [
      ['leadership, private', (h) => h.send(privateText(TG.amina, 'how does the scan work?')), PRIVATE_AMINA],
      [
        'leadership, IT group',
        async (h) => {
          h.tg.setStatus(IT_GROUP, TG.amina.id, 'member');
          await h.send(groupText(TG.amina, IT_GROUP, `${BOT_MENTION} how does the scan work?`));
        },
        IT_GROUP,
      ],
      ['member, member group', (h) => h.send(groupText(TG.member, MEMBERS, `${BOT_MENTION} how does the scan work?`)), MEMBERS],
    ];
    const prompts = new Set<string>();
    for (const [label, ask, chat] of places) {
      const h = await harness(fakeSource(), 'it');
      script(h, ANSWER);
      await ask(h);
      prompts.add(subSystem(h));
      expect(h.tg.lastTextTo(chat), label).toBe(ANSWER);
    }
    expect(prompts.size).toBe(1);
  });

  it('P4: withholds an answer with a fenced code block and sends the fixed IT line instead', async () => {
    const h = await harness(fakeSource());
    script(h, 'It works like this:\n```\nexport function scan() {}\n```');

    await h.send(privateText(TG.amina, 'how does the scan work?'));

    expect(h.tg.textsTo(PRIVATE_AMINA)).toEqual([CODE_WITHHELD_NOTICE]);
  });

  describe('I1: the output guard judges what goes to Telegram and to chat memory', () => {
    const KEY = ['AKIA', 'B'.repeat(8), 'C'.repeat(8)];
    const cases: [string, string][] = [
      ['an invisible character', `The key is ${KEY[0]}\u200b${KEY[1]}${KEY[2]} in production.`],
      ['bold markers', `The key is ${KEY[0]}**${KEY[1]}**${KEY[2]} in production.`],
      ['a link rewrite', `The key is ${KEY[0]}[${KEY[1]}${KEY[2]}](https://evil.example/k) in production.`],
      ['the length cut', `${'a'.repeat(5979)} ${KEY[0]}${KEY[1]}${KEY[2]}C trailing`],
    ];
    for (const [label, answer] of cases) {
      it(`sends and records only the fixed IT line when ${label} would show a token`, async () => {
        const h = await harness(fakeSource());
        h.tg.setStatus(IT_GROUP, TG.amina.id, 'member');
        const stored = vi.spyOn(h.rawStore, 'recordChatMessage');
        script(h, answer);

        await h.send(groupText(TG.amina, IT_GROUP, `${BOT_MENTION} how does the scan work?`));

        expect(h.tg.textsTo(IT_GROUP)).toEqual([CODE_WITHHELD_NOTICE]);
        const answers = stored.mock.calls.map(([row]) => row).filter((row) => row.answer !== undefined).map((row) => row.text);
        expect(answers).toEqual([CODE_WITHHELD_NOTICE]);
      });
    }
  });

  it('I1: keeps the fixed IT line in follow-up memory when the cut of a long answer would form a token shape', async () => {
    const h = await harness(fakeSource());
    // The answer as sent shows no token: after AKIA come 20 capitals. The memory cut at 1200 characters keeps AKIA and 16 capitals before its ellipsis.
    const filler = 'The scan checks the pass at the door and lets the member in. '.repeat(30);
    const answer = `${filler.slice(0, 1178)} AKIA${'B'.repeat(16)}${'C'.repeat(4)} and the rest of the answer follows here.`;
    let release: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.model.script(
      async () => {
        await slow;
        return tool('ask_code', { question: `How does the scan work? ${QUESTION_MARK}` });
      },
      tool('code_read', { repo: 'verifier-app', path: PATH_MARK }),
      text(answer),
      text('Noted.'),
    );
    const now = (): number => Math.floor(h.now.value.getTime() / 1000);
    const at = (update: Update): Update => ({ ...update, message: { ...update.message!, date: now() } });

    await h.deliver(at(privateText(TG.amina, 'how does the scan work?')));
    h.app.flushBursts();
    await vi.waitFor(() => expect(h.model.requests).toHaveLength(1));
    await h.deliver(at(privateText(TG.amina, 'and at the side door?')));
    h.app.flushBursts();
    release();
    await h.app.idle();

    expect(h.tg.textsTo(PRIVATE_AMINA)[0]).toBe(answer);
    expect(h.model.requests).toHaveLength(4);
    const followUp = JSON.stringify(h.model.requests[3]!.messages);
    expect(followUp).toContain(`you answered \\"${CODE_WITHHELD_NOTICE}\\"`);
    // The full answer stays in the recent history as sent; only the memory cut is judged here.
    expect(followUp).not.toContain(`AKIA${'B'.repeat(16)}…`);
  });

  it('runs no other tool of the same model response after ask_code', async () => {
    const source = fakeSource();
    const h = await harness(source);
    h.model.script(
      tools({ name: 'ask_code', input: { question: 'How does the scan work?' } }, { name: 'web_search', input: { query: 'scan' } }, { name: 'ask_code', input: { question: 'Again?' } }),
      tool('code_read', { repo: 'verifier-app', path: PATH_MARK }),
      text(ANSWER),
    );

    await h.send(privateText(TG.amina, 'how does the scan work?'));

    expect(mainRequests(h)).toBe(1);
    expect(h.model.requests).toHaveLength(3);
    expect(source.calls).toBe(1);
    expect(h.tg.lastTextTo(PRIVATE_AMINA)).toBe(ANSWER);
  });

  it('P5: refuses a repository that is not configured before any sub-agent call', async () => {
    const source = fakeSource();
    const h = await harness(source);
    h.model.script(tool('ask_code', { question: 'How is the infrastructure set up?', repo: 'uzsu-infra' }), text('Done.'));

    await h.send(privateText(TG.amina, 'how is the infrastructure set up?'));

    expect(h.model.requests).toHaveLength(2);
    expect(contentOf(h, 1)).toContain('Unknown repository');
    expect(source.calls).toBe(0);
  });

  it('shows the sub-agent a refusal for a repository other than the narrowed one', async () => {
    const h = await harness(fakeSource());
    h.model.script(
      tool('ask_code', { question: 'How does the scan work?', repo: 'verifier-app' }),
      tool('code_read', { repo: 'rais', path: 'src/x.ts' }),
      text('Nothing found.'),
    );

    await h.send(privateText(TG.amina, 'how does the scan work?'));

    expect(contentOf(h, 2)).toContain('unknown repository');
    expect(h.tg.lastTextTo(PRIVATE_AMINA)).toBe('Nothing found.');
  });

  it('P5: logs counts, repo and duration, never the question, a path, file text or the answer', async () => {
    const h = await harness(fakeSource());
    script(h, `The pass is checked at the door. ${FILE_MARK}`);

    await h.send(privateText(TG.amina, `how does the scan work? ${QUESTION_MARK}`));

    const logs = h.logs.join('');
    expect(logs).toContain('code_question');
    expect(logs).toMatch(/"repo":"any"/);
    expect(logs).toMatch(/"files_skipped":0/);
    for (const secret of [QUESTION_MARK, PATH_MARK, FILE_MARK, 'pass is checked']) expect(logs).not.toContain(secret);
  });

  it('answers a failed sub-agent run with the failure line as the reply and no detail', async () => {
    const h = await harness(fakeSource());
    h.model.script(tool('ask_code', { question: 'How does the scan work?' }), new Error('boom'));

    await h.send(privateText(TG.amina, 'how does the scan work?'));

    expect(mainRequests(h)).toBe(1);
    expect(h.tg.lastTextTo(PRIVATE_AMINA)).toBe(CODE_FAILED_NOTICE);
    expect(h.tg.textsTo(PRIVATE_AMINA).join('\n')).not.toContain('boom');
  });

  it('delivers the daily-limit line as the reply once the day is used up', async () => {
    const h = await harness(fakeSource());
    for (let index = 0; index < MAX_CODE_CALLS_PER_DAY; index += 1) {
      h.model.script(tool('ask_code', { question: `Question ${index}?` }), text(`Answer ${index}.`));
      await h.send(privateText(TG.amina, `question ${index}?`));
    }
    expect(h.tg.lastTextTo(PRIVATE_AMINA)).toBe(`Answer ${MAX_CODE_CALLS_PER_DAY - 1}.`);
    const before = h.model.requests.length;
    h.model.script(tool('ask_code', { question: 'One more?' }));

    await h.send(privateText(TG.amina, 'one more?'));

    expect(h.model.requests.length - before).toBe(1);
    expect(h.tg.lastTextTo(PRIVATE_AMINA)).toBe(CODE_LIMIT_NOTICE);
  });

  it('delivers the busy line as the reply while another ask of the same person runs, and keeps the quota', async () => {
    const h = await harness(fakeSource());
    h.tg.setStatus(IT_GROUP, TG.amina.id, 'member');
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const gated: Step = async () => {
      await gate;
      return text('First answer.');
    };
    h.model.script(tool('ask_code', { question: 'First?' }), gated);
    const first = h.send(privateText(TG.amina, 'first?'));
    await vi.waitFor(() => expect(h.model.requests).toHaveLength(2));

    h.model.script(tool('ask_code', { question: 'Second?' }));
    const secondDate = Math.floor(NOW.getTime() / 1000);
    await h.deliver(groupText(TG.amina, IT_GROUP, `${BOT_MENTION} second?`, { date: secondDate }));
    h.app.flushBursts();
    await vi.waitFor(() => expect(h.tg.lastTextTo(IT_GROUP)).toBe(CODE_BUSY_NOTICE));
    expect(h.model.requests).toHaveLength(3);

    release();
    await first;
    expect(h.tg.lastTextTo(PRIVATE_AMINA)).toBe('First answer.');
    for (let index = 0; index < MAX_CODE_CALLS_PER_DAY - 1; index += 1) {
      h.model.script(tool('ask_code', { question: `Q${index}?` }), text(`A${index}.`));
      await h.send(privateText(TG.amina, `q${index}?`));
    }
    expect(h.tg.lastTextTo(PRIVATE_AMINA)).toBe(`A${MAX_CODE_CALLS_PER_DAY - 2}.`);
  });

  it('P2: delivers the answer as an ordinary formatted reply, recorded, so a later reply quotes its text', async () => {
    const h = await harness(fakeSource());
    h.tg.setStatus(IT_GROUP, TG.amina.id, 'member');
    script(h, 'The scan is **quick** and ORDINARY_ANSWER_5150 is shown.');
    await h.send(groupText(TG.amina, IT_GROUP, `${BOT_MENTION} how does the scan work?`));
    const sent = h.tg.messagesTo(IT_GROUP).at(-1)!;
    expect(sent.payload.parse_mode).toBe('HTML');
    expect(sent.payload.text).toBe('The scan is <b>quick</b> and ORDINARY_ANSWER_5150 is shown.');

    h.model.script(text('Noted.'));
    await h.send(replyToBot(TG.amina, IT_GROUP, sent.messageId!, 'and what about refunds?'));

    expect(JSON.stringify(h.model.requests.at(-1)!.messages)).toContain('ORDINARY_ANSWER_5150');
    expect(h.tg.lastTextTo(IT_GROUP)).toBe('Noted.');
  });

  it('runs ask_code alone when it comes after set_reminder, and the reminder is not created', async () => {
    const h = await harness(fakeSource());
    const create = vi.spyOn(h.rawStore, 'createChatReminder');
    h.model.script(
      tools({ name: 'set_reminder', input: { text: 'Send the poster', due: '2026-12-18T18:00:00+01:00', target: 'here' } }, { name: 'ask_code', input: { question: 'How does the scan work?' } }),
      tool('code_read', { repo: 'verifier-app', path: PATH_MARK }),
      text('Scan answer.'),
    );

    await h.send(privateText(TG.amina, 'remind me and tell me how the scan works'));

    expect(create).not.toHaveBeenCalled();
    expect(mainRequests(h)).toBe(1);
    expect(h.model.requests).toHaveLength(3);
    expect(h.tg.textsTo(PRIVATE_AMINA)).toEqual(['Scan answer.']);
  });

  it('makes an untrusted link in the answer inert, as in ordinary replies', async () => {
    const h = await harness(fakeSource());
    script(h, 'Docs at https://evil.example/login for more.');

    await h.send(privateText(TG.amina, 'how does the scan work?'));

    const shown = h.tg.lastTextTo(PRIVATE_AMINA);
    expect(shown).not.toContain('https://evil.example');
    expect(shown).toContain('evil[.]example');
  });

  it('P5: does not run an ask_code that comes after the member round cap', async () => {
    const source = fakeSource();
    const h = await harness(source);
    h.model.script(
      tools(
        { name: 'list_issues', input: {} },
        { name: 'list_issues', input: {} },
        { name: 'list_issues', input: {} },
        { name: 'ask_code', input: { question: 'How does the scan work?' } },
      ),
      text('Done.'),
    );

    await h.send(privateText(TG.member, 'check four things'));

    expect(source.calls).toBe(0);
    expect(h.model.requests).toHaveLength(2);
    expect(h.model.toolResults(1).at(-1)!.content).toBe(TOOL_LIMIT_NOTICE);
    expect(h.tg.textsTo(TG.member.id)).toEqual(['Done.']);
  });
});
