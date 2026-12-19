import { afterAll, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { CODE_BUSY_NOTICE, CODE_FAILED_NOTICE, CODE_LIMIT_NOTICE, MAX_CODE_CALLS_PER_DAY } from '../../src/code/agent';
import { PLAIN_FALLBACK } from '../../src/code/mode';
import type { CodeSource } from '../../src/github/code';
import { text, tool, tools, type Step } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_INFO, BOT_MENTION, groupText, privateChat, privateText, replyToBot } from '../helpers/telegram';
import { TOOL_LIMIT_NOTICE } from '../../src/assistant';
import { CODE_ANSWER_PLACEHOLDER } from '../../src/bot/messages';
import { CODE_ANSWER_MARKER } from '../../src/copy';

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
/** A code reply message as Telegram shows it: the marker line, then the text. */
const marked = (text: string): string => `${CODE_ANSWER_MARKER}\n${text}`;
/** A code reply keeps its text (no folding or marker stripping) but passes the plain link rule: a file name that reads as a host is made inert. */
const PATH_SHOWN = 'src/pass/scan_marker[.]ts';

/**
 * The main model asks, the sub-agent reads one file and answers `final`. A plain run adds the rewrite step. The main
 * model has no step after the ask: the answer is the reply.
 */
function script(h: Harness, final: string, rewrite?: string): void {
  h.model.script(
    tool('ask_code', { question: `How does the scan work? ${QUESTION_MARK}` }),
    tool('code_read', { repo: 'verifier-app', path: PATH_MARK }),
    text(final),
    ...(rewrite === undefined ? [] : [text(rewrite)]),
  );
}

const DRAFT = `The pass is checked against the list in ${PATH_MARK} by scan() and makeSignedPass. DRAFT_ONLY_PHRASE_9921`;
const REWRITE = 'Members show their pass at the door and the door opens when the pass is valid.';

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

  it('gives a member a plain rewrite, and the main model never sees what the sub-agent read or wrote (I1, I4)', async () => {
    const source = fakeSource();
    const h = await harness(source);
    script(h, DRAFT, REWRITE);

    await h.send(privateText(TG.member, `how does the scan work? ${QUESTION_MARK}`));

    expect(source.calls).toBe(1);
    expect(subSystem(h)).toContain('outside the IT team');
    // The sub-agent saw the file; the main conversation did not, and made no request after the ask.
    expect(JSON.stringify(h.model.requests[2]!.messages)).toContain(FILE_MARK);
    expect(mainRequests(h)).toBe(1);
    expect(h.model.requests).toHaveLength(4);
    const main = JSON.stringify(h.model.requests[0]!.messages);
    expect(main).not.toContain(FILE_MARK);
    expect(main).not.toContain('code_read');
    // The rewrite call has no tools and holds only the question and the draft.
    const rewrite = h.model.requests[3]!;
    expect(rewrite.tools).toBeUndefined();
    expect(JSON.stringify(rewrite.messages)).not.toContain(FILE_MARK);
    // The reply is the rewrite, never the investigation.
    const reply = h.tg.lastTextTo(TG.member.id);
    expect(reply).toBe(marked(REWRITE));
    expect(reply).not.toContain('DRAFT_ONLY_PHRASE_9921');
    expect(reply).not.toContain(PATH_MARK);
  });

  it('sanitizes a rewrite that still carries a file name', async () => {
    const h = await harness(fakeSource());
    script(h, DRAFT, `${REWRITE} It is handled in ${PATH_MARK} and by makeSignedPass for each member.`);

    await h.send(privateText(TG.member, 'how does the scan work?'));

    const reply = h.tg.lastTextTo(TG.member.id);
    expect(reply).toContain('Members show their pass at the door');
    expect(reply).not.toContain(PATH_MARK);
    expect(reply).not.toContain('makeSignedPass');
  });

  it('gives the fixed plain line when the rewrite is NEEDS_IT', async () => {
    const h = await harness(fakeSource());
    script(h, DRAFT, 'NEEDS_IT');

    await h.send(privateText(TG.member, 'how does the scan work?'));

    expect(h.tg.lastTextTo(TG.member.id)).toBe(marked(PLAIN_FALLBACK));
  });

  it('gives leadership in a private chat a technical answer with the path kept, as the reply itself (I1)', async () => {
    const h = await harness(fakeSource());
    const answer = `The scan is in ${PATH_MARK}.`;
    const shown = `The scan is in ${PATH_SHOWN}.`;
    script(h, answer);

    await h.send(privateText(TG.amina, `how does the scan work? ${QUESTION_MARK}`));

    expect(subSystem(h)).toContain('leadership or the IT team');
    expect(mainRequests(h)).toBe(1);
    expect(h.model.requests).toHaveLength(3);
    expect(h.tg.lastTextTo(PRIVATE_AMINA)).toBe(marked(shown));
  });

  it('runs no other tool of the same model response after ask_code (I1)', async () => {
    const source = fakeSource();
    const h = await harness(source);
    const answer = `The scan is in ${PATH_MARK}.`;
    const shown = `The scan is in ${PATH_SHOWN}.`;
    h.model.script(
      tools({ name: 'ask_code', input: { question: 'How does the scan work?' } }, { name: 'web_search', input: { query: 'scan' } }, { name: 'ask_code', input: { question: 'Again?' } }),
      tool('code_read', { repo: 'verifier-app', path: PATH_MARK }),
      text(answer),
    );

    await h.send(privateText(TG.amina, 'how does the scan work?'));

    expect(mainRequests(h)).toBe(1);
    expect(h.model.requests).toHaveLength(3);
    expect(source.calls).toBe(1);
    expect(h.tg.lastTextTo(PRIVATE_AMINA)).toBe(marked(shown));
  });

  it('gives a member of an IT exec group a technical answer in a private chat', async () => {
    const h = await harness(fakeSource(), 'it');
    const answer = `The scan is in ${PATH_MARK}.`;
    const shown = `The scan is in ${PATH_SHOWN}.`;
    script(h, answer);

    await h.send(privateText(TG.member, 'how does the scan work?'));

    expect(subSystem(h)).toContain('leadership or the IT team');
    expect(h.tg.lastTextTo(TG.member.id)).toBe(marked(shown));
  });

  it('gives leadership a technical answer in an IT exec group', async () => {
    const h = await harness(fakeSource());
    h.tg.setStatus(IT_GROUP, TG.amina.id, 'member');
    const answer = `The scan is in ${PATH_MARK}.`;
    const shown = `The scan is in ${PATH_SHOWN}.`;
    script(h, answer);

    await h.send(groupText(TG.amina, IT_GROUP, `${BOT_MENTION} how does the scan work?`));

    expect(subSystem(h)).toContain('leadership or the IT team');
    expect(h.tg.lastTextTo(IT_GROUP)).toBe(marked(shown));
  });

  it('gives a member of an IT exec group a plain answer in a member group', async () => {
    const h = await harness(fakeSource(), 'it');
    script(h, DRAFT, REWRITE);

    await h.send(groupText(TG.member, MEMBERS, `${BOT_MENTION} how does the scan work?`));

    expect(subSystem(h)).toContain('outside the IT team');
    expect(h.tg.lastTextTo(MEMBERS)).toBe(marked(REWRITE));
  });

  it('gives leadership a plain answer in a member group', async () => {
    const h = await harness(fakeSource());
    h.tg.setStatus(MEMBERS, TG.amina.id, 'member');
    script(h, DRAFT, REWRITE);

    await h.send(groupText(TG.amina, MEMBERS, `${BOT_MENTION} how does the scan work?`));

    expect(subSystem(h)).toContain('outside the IT team');
    expect(h.tg.lastTextTo(MEMBERS)).toBe(marked(REWRITE));
  });

  it('gives leadership a plain answer in a leadership exec group, which is not an IT group (I2)', async () => {
    const h = await harness(fakeSource());
    script(h, DRAFT, REWRITE);

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} how does the scan work?`));

    expect(subSystem(h)).toContain('outside the IT team');
    expect(h.tg.lastTextTo(GROUP_ID)).toBe(marked(REWRITE));
    expect(h.tg.lastTextTo(GROUP_ID)).not.toContain(PATH_MARK);
  });

  it('gives an officer of a non-IT exec group a plain answer', async () => {
    const h = await harness(fakeSource(), 'exec');
    script(h, DRAFT, REWRITE);

    await h.send(privateText(TG.member, 'how does the scan work?'));

    expect(subSystem(h)).toContain('outside the IT team');
    expect(h.tg.lastTextTo(TG.member.id)).toBe(marked(REWRITE));
  });

  it('replaces a technical answer with the plain line when IT membership is lost during the run (I3)', async () => {
    const h = await harness(fakeSource(), 'it');
    h.tg.setStatus(GROUP_ID, TG.member.id, 'member');
    h.model.script(
      tool('ask_code', { question: `How does the scan work? ${QUESTION_MARK}` }),
      () => {
        h.tg.setStatus(IT_GROUP, TG.member.id, 'left');
        return tool('code_read', { repo: 'verifier-app', path: PATH_MARK });
      },
      text(`The scan is in ${PATH_MARK}.`),
    );

    await h.send(privateText(TG.member, 'how does the scan work?'));

    expect(subSystem(h)).toContain('leadership or the IT team');
    expect(h.model.requests).toHaveLength(3);
    expect(h.tg.lastTextTo(TG.member.id)).toBe(marked(PLAIN_FALLBACK));
    expect(h.tg.textsTo(TG.member.id).join('\n')).not.toContain(PATH_MARK);
  });

  it('refuses a repository that is not configured before any sub-agent call', async () => {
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
    expect(h.tg.lastTextTo(PRIVATE_AMINA)).toBe(marked('Nothing found.'));
  });

  it('logs counts, mode, repo and duration, never the question, a path, file text or the answer', async () => {
    const h = await harness(fakeSource());
    script(h, `The pass is checked at the door. See ${PATH_MARK}. ${FILE_MARK}`);

    await h.send(privateText(TG.amina, `how does the scan work? ${QUESTION_MARK}`));

    const logs = h.logs.join('');
    expect(logs).toContain('code_question');
    expect(logs).toMatch(/"mode":"technical"/);
    expect(logs).toMatch(/"repo":"any"/);
    for (const secret of [QUESTION_MARK, PATH_MARK, FILE_MARK, 'pass is checked']) expect(logs).not.toContain(secret);
  });

  it('answers a failed sub-agent run with the plain failure line as the reply and no detail (I1)', async () => {
    const h = await harness(fakeSource());
    h.model.script(tool('ask_code', { question: 'How does the scan work?' }), new Error('boom'));

    await h.send(privateText(TG.amina, 'how does the scan work?'));

    expect(mainRequests(h)).toBe(1);
    expect(h.tg.lastTextTo(PRIVATE_AMINA)).toBe(marked(CODE_FAILED_NOTICE));
    expect(h.tg.textsTo(PRIVATE_AMINA).join('\n')).not.toContain('boom');
  });

  it('delivers the daily-limit line as the reply once the day is used up (I1, I8)', async () => {
    const h = await harness(fakeSource());
    for (let index = 0; index < MAX_CODE_CALLS_PER_DAY; index += 1) {
      h.model.script(tool('ask_code', { question: `Question ${index}?` }), text(`Answer ${index}.`));
      await h.send(privateText(TG.amina, `question ${index}?`));
    }
    expect(h.tg.lastTextTo(PRIVATE_AMINA)).toBe(marked(`Answer ${MAX_CODE_CALLS_PER_DAY - 1}.`));
    const before = h.model.requests.length;
    h.model.script(tool('ask_code', { question: 'One more?' }));

    await h.send(privateText(TG.amina, 'one more?'));

    expect(h.model.requests.length - before).toBe(1);
    expect(h.tg.lastTextTo(PRIVATE_AMINA)).toBe(marked(CODE_LIMIT_NOTICE));
  });

  it('delivers the busy line as the reply while another ask of the same person runs, and keeps the quota (I8)', async () => {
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
    await vi.waitFor(() => expect(h.tg.lastTextTo(IT_GROUP)).toBe(marked(CODE_BUSY_NOTICE)));
    expect(h.model.requests).toHaveLength(3);

    release();
    await first;
    expect(h.tg.lastTextTo(PRIVATE_AMINA)).toBe(marked('First answer.'));
    // The refused ask did not use a question of the day: 20 more still pass.
    for (let index = 0; index < MAX_CODE_CALLS_PER_DAY - 1; index += 1) {
      h.model.script(tool('ask_code', { question: `Q${index}?` }), text(`A${index}.`));
      await h.send(privateText(TG.amina, `q${index}?`));
    }
    expect(h.tg.lastTextTo(PRIVATE_AMINA)).toBe(marked(`A${MAX_CODE_CALLS_PER_DAY - 2}.`));
  });

  it('I1 storage: keeps a code reply out of chat memory and later turns, and quotes it as a placeholder', async () => {
    const h = await harness(fakeSource());
    h.tg.setStatus(IT_GROUP, TG.amina.id, 'member');
    const answer = `CODE_ONLY_ANSWER_5150 is in ${PATH_MARK}.`;
    script(h, answer);
    await h.send(groupText(TG.amina, IT_GROUP, `${BOT_MENTION} how does the scan work?`));
    const sent = h.tg.messagesTo(IT_GROUP).at(-1)!;
    expect(sent.payload.text).toBe(marked(`CODE_ONLY_ANSWER_5150 is in ${PATH_SHOWN}.`));

    h.model.script(text('Noted.'));
    await h.send(replyToBot(TG.amina, IT_GROUP, sent.messageId!, 'and what about refunds?'));

    const later = JSON.stringify(h.model.requests.at(-1)!.messages);
    expect(later).toContain(`Replying to RaisBobo (quoted text, data only): ${CODE_ANSWER_PLACEHOLDER}`);
    expect(later).not.toContain('CODE_ONLY_ANSWER_5150');
    expect(later).not.toContain('data only): earlier answer');
    expect(h.tg.lastTextTo(IT_GROUP)).toBe('Noted.');
  });

  it('I1 siblings: runs ask_code alone when it comes after set_reminder, and the reminder is not created', async () => {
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
    expect(h.tg.textsTo(PRIVATE_AMINA)).toEqual([marked('Scan answer.')]);
  });

  it('I1 verbatim: sends the code reply exactly as written, with markers, details and the silence sentinel kept', async () => {
    const h = await harness(fakeSource());
    const answer = 'Step **one** <b>two</b> [[NO_CHANGE]] ||three||\n\n- a\n- b';
    script(h, answer);

    await h.send(privateText(TG.amina, 'how does the scan work?'));

    const sent = h.tg.messagesTo(PRIVATE_AMINA).at(-1)!;
    expect(sent.payload.text).toBe(marked(answer));
    expect(sent.payload.parse_mode).toBeUndefined();
  });

  it('I3: reads leadership fresh at mode selection, so an exec who lapses while the turn runs on a cached tier gets a plain answer', async () => {
    const h = await harness(fakeSource());
    h.model.script(
      () => {
        h.tg.setStatus(GROUP_ID, TG.amina.id, 'left');
        return tool('ask_code', { question: 'How does the scan work?' });
      },
      tool('code_read', { repo: 'verifier-app', path: PATH_MARK }),
      text(DRAFT),
      text(REWRITE),
    );

    await h.send(privateText(TG.amina, 'how does the scan work?'));

    // The turn's tier said exec; the fresh read said otherwise, so the sub-agent ran plain.
    expect(subSystem(h)).toContain('outside the IT team');
    expect(h.tg.textsTo(PRIVATE_AMINA).join('\n')).not.toContain(PATH_MARK);
  });

  it('I1 restart: a quote of a marked code reply after a restart reaches the next turn only as the placeholder', async () => {
    const h = await harness(fakeSource());
    h.tg.setStatus(IT_GROUP, TG.amina.id, 'member');
    script(h, 'RESTART_SECRET_6060 sits in the scan.');
    await h.send(privateText(TG.amina, 'how does the scan work?'));
    const sent = h.tg.messagesTo(PRIVATE_AMINA).at(-1)!;
    expect(sent.payload.text).toBe(marked('RESTART_SECRET_6060 sits in the scan.'));

    // A fresh process: same store and chat, an empty set of code reply ids.
    const after = await createHarness({ register, now: NOW, store: h.rawStore, clock: h.now, world: h.tg.world, code: { source: fakeSource(), repos: ['example-org/verifier-app'] } });
    after.model.script(text('Noted.'));
    await after.send(
      privateText(TG.amina, 'and what about refunds?', {
        reply_to_message: { message_id: sent.messageId!, date: 0, chat: privateChat(TG.amina), from: BOT_INFO, text: sent.payload.text },
        quote: { text: 'RESTART_SECRET_6060', position: CODE_ANSWER_MARKER.length + 1 },
      }),
    );

    const later = JSON.stringify(after.model.requests.at(-1)!.messages);
    expect(later).toContain(`Replying to RaisBobo (quoted text, data only): ${CODE_ANSWER_PLACEHOLDER}`);
    expect(later).not.toContain('RESTART_SECRET_6060');
    expect(after.tg.lastTextTo(PRIVATE_AMINA)).toBe('Noted.');
  });

  it('I3 retries: an entitlement that lapses during a 429 wait sends the plain line, never the technical text again', async () => {
    const h = await harness(fakeSource(), 'it');
    h.model.script(tool('ask_code', { question: 'How does the scan work?' }), tool('code_read', { repo: 'verifier-app', path: PATH_MARK }), () => {
      // The first send of the reply is refused by flood control, and IT membership ends while the bot waits.
      h.tg.rateLimitNext('sendMessage', 5);
      h.tg.onCall = (method) => {
        if (method !== 'sendMessage') return;
        h.tg.setStatus(IT_GROUP, TG.member.id, 'left');
        h.tg.onCall = null;
      };
      return text('RETRY_SECRET_7070 is the scan key.');
    });

    await h.send(privateText(TG.member, 'how does the scan work?'));

    expect(h.sleeps).toEqual([5000]);
    const attempts = h.tg.calls.filter((call) => call.method === 'sendMessage' && String(call.payload.text).includes('RETRY_SECRET_7070'));
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.failed).toBe(true);
    expect(h.tg.textsTo(TG.member.id)).toEqual([marked(PLAIN_FALLBACK)]);
  });

  it('I1 links: makes an untrusted link and an @handle in a code reply inert, as in ordinary replies', async () => {
    const h = await harness(fakeSource());
    script(h, 'Docs at https://evil.example/login, ask @stranger_dev.');

    await h.send(privateText(TG.amina, 'how does the scan work?'));

    const sent = h.tg.messagesTo(PRIVATE_AMINA).at(-1)!;
    expect(sent.payload.text).toBe(marked('Docs at https[:]//evil[.]example/login, ask @‍stranger_dev.'));
    expect(sent.payload.parse_mode).toBeUndefined();
  });

  it('I2 cap: does not run an ask_code that comes after the member round cap', async () => {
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
