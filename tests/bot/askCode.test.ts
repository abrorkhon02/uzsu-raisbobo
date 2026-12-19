import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import type { CodeSource } from '../../src/github/code';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, groupText, privateText } from '../helpers/telegram';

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
const answerOf = (h: Harness, index: number): string => (JSON.parse(h.model.toolResults(index)[0]!.content as string) as { answer: string }).answer;

/** The main model asks, the sub-agent reads one file and answers `final`, the main model closes. */
function script(h: Harness, final: string): void {
  h.model.script(
    tool('ask_code', { question: `How does the scan work? ${QUESTION_MARK}` }),
    tool('code_read', { repo: 'verifier-app', path: PATH_MARK }),
    text(final),
    text('Done.'),
  );
}

const PLAINTXT = `The pass is checked at the door and the door opens when it is valid. It is in ${PATH_MARK}.`;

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

  it('gives a member a sanitized plain answer and never shows the main model what the sub-agent read', async () => {
    const source = fakeSource();
    const h = await harness(source);
    script(h, `When a member shows their pass at the door, the pass is checked against the member list and the door opens if it is valid. The check is done by scan() in ${PATH_MARK} and by makeSignedPass.`);

    await h.send(privateText(TG.member, `how does the scan work? ${QUESTION_MARK}`));

    expect(source.calls).toBe(1);
    expect(subSystem(h)).toContain('outside the IT team');
    // The sub-agent saw the file; the main conversation did not.
    expect(JSON.stringify(h.model.requests[2]!.messages)).toContain(FILE_MARK);
    const mainRequest = JSON.stringify(h.model.requests[3]!.messages);
    expect(mainRequest).not.toContain(FILE_MARK);
    expect(mainRequest).not.toContain('code_read');
    const answer = answerOf(h, 3);
    expect(answer).toContain('the pass is checked against the member list');
    expect(answer).not.toContain(PATH_MARK);
    expect(answer).not.toContain('makeSignedPass');
    expect(answer).not.toContain('scan()');
  });

  it('gives leadership in a private chat a technical answer with the path kept', async () => {
    const h = await harness(fakeSource());
    script(h, `The scan is in ${PATH_MARK}.`);

    await h.send(privateText(TG.amina, `how does the scan work? ${QUESTION_MARK}`));

    expect(subSystem(h)).toContain('leadership or the IT team');
    expect(answerOf(h, 3)).toContain(PATH_MARK);
  });

  it('gives a member of an IT exec group a technical answer in a private chat', async () => {
    const h = await harness(fakeSource(), 'it');
    script(h, `The scan is in ${PATH_MARK}.`);

    await h.send(privateText(TG.member, 'how does the scan work?'));

    expect(subSystem(h)).toContain('leadership or the IT team');
    expect(answerOf(h, 3)).toContain(PATH_MARK);
  });

  it('gives a member of an IT exec group a plain answer in a member group', async () => {
    const h = await harness(fakeSource(), 'it');
    script(h, PLAINTXT);

    await h.send(groupText(TG.member, MEMBERS, `${BOT_MENTION} how does the scan work?`));

    expect(subSystem(h)).toContain('outside the IT team');
    expect(answerOf(h, 3)).not.toContain(PATH_MARK);
  });

  it('gives leadership a plain answer in a member group', async () => {
    const h = await harness(fakeSource());
    h.tg.setStatus(MEMBERS, TG.amina.id, 'member');
    script(h, PLAINTXT);

    await h.send(groupText(TG.amina, MEMBERS, `${BOT_MENTION} how does the scan work?`));

    expect(subSystem(h)).toContain('outside the IT team');
    expect(answerOf(h, 3)).not.toContain(PATH_MARK);
  });

  it('gives an officer of a non-IT exec group a plain answer', async () => {
    const h = await harness(fakeSource(), 'exec');
    script(h, PLAINTXT);

    await h.send(privateText(TG.member, 'how does the scan work?'));

    expect(subSystem(h)).toContain('outside the IT team');
    expect(answerOf(h, 3)).not.toContain(PATH_MARK);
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
      text('Done.'),
    );

    await h.send(privateText(TG.amina, 'how does the scan work?'));

    expect(contentOf(h, 2)).toContain('unknown repository');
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

  it('answers a failed sub-agent run with a plain notice and no detail', async () => {
    const h = await harness(fakeSource());
    h.model.script(tool('ask_code', { question: 'How does the scan work?' }), new Error('boom'), text('Done.'));

    await h.send(privateText(TG.amina, 'how does the scan work?'));

    const result = h.model.toolResults(2)[0]!;
    expect(result.is_error).toBe(true);
    expect((result.content as string)).not.toContain('boom');
  });
});
