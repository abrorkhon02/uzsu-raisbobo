import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { purgeAnswerPages } from '../../src/pages/answerPages';
import type { AnswerPage, StructureRoleInput } from '../../src/store/types';
import { post, signed, startChatServer } from '../helpers/chatWeb';
import { text, tool } from '../helpers/fakeModel';
import { GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_INFOCOM = -1001000000701;
const DE_OPS = -1001000000703;
const AMINA = TG.amina.id;
const LINE = 'Summary: DE InfoCom, 8 Nov 2026';
const BODY = 'Summary of DE InfoCom:\n\nBek paints the **zebraladder** on Friday.';
const DAY = 24 * 60 * 60 * 1000;

const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec', branch: 'DE', team: 'leadership' },
    { key: 'de-infocom', chatId: DE_INFOCOM, country: 'DE', kind: 'exec', branch: 'DE', team: 'infocom' },
    { key: 'de-ops', chatId: DE_OPS, country: 'DE', kind: 'exec', branch: 'DE', team: 'operations' },
  ],
  exec: [AMINA],
  brief: [],
  mail: new Map(),
  owner: AMINA,
  members: { dailyRequests: 200, maxAnswerTokens: 400 },
};

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

interface Row {
  id: number;
  at: string;
  role: string;
  markdown: string;
  pageId?: string;
  summary?: true;
  firstPart?: string;
  whole?: string;
  thread?: string;
  closed?: true;
  unproven?: true;
}

interface World {
  h: Harness;
  /** Gives Amina one role in a team of the German branch, or none. */
  roleIn: (team: StructureRoleInput['team'] | null) => Promise<void>;
  call: (action: string, body?: Record<string, unknown>) => Promise<{ status: number; body: Record<string, unknown> & { rows: Row[]; mark: string; answer: Row } }>;
  /** Rais's rows as a read of the history gives them. */
  answers: (body?: Record<string, unknown>) => Promise<Row[]>;
}

/** Amina in the web chat, head of InfoCom and outside its group. */
async function world(): Promise<World> {
  const { h, port, close } = await startChatServer({ register, pages: true, statuses: [{ chatId: DE_INFOCOM, userId: AMINA, status: 'left' }] });
  closers.push(close);
  await h.rawStore.insertRegisterPerson({ name: 'Amina', telegramId: AMINA, source: 'card', now: h.now.value });
  const roleIn: World['roleIn'] = async (team) => {
    const roles = team === null ? [] : [{ name: 'Amina', branch: 'DE' as const, team, role: 'Head of team', level: 'executive' as const, toConfirm: false }];
    await h.rawStore.replaceStructureRoles('DE', roles, h.now.value, h.now.value);
  };
  await roleIn('infocom');
  const call: World['call'] = async (action, body = {}) => {
    const res = await post(port, action, { initData: signed(h, AMINA), ...body });
    return { status: res.status, body: JSON.parse(res.body) as Awaited<ReturnType<World['call']>>['body'] };
  };
  const answers: World['answers'] = async (body) => {
    const res = await call('history', body);
    expect(res.status).toBe(200);
    return res.body.rows.filter((row) => row.role === 'rais');
  };
  return { h, roleIn, call, answers };
}

const pageId = (n: number): string => `summary-page-${String(n).padStart(9, '0')}`;

/** Stores the `n`th exchange of Amina's private chat, a question and the row that shows its page, a summary unless `over` says otherwise. */
async function shown(h: Harness, n: number, over: Partial<AnswerPage> = {}, rowText = LINE): Promise<Row> {
  const page = { id: pageId(n), chatId: AMINA, askerId: AMINA, threadId: null, requiredTier: 'exec', posted: false, question: 'What happened?', markdown: BODY, kind: 'summary', sourceChatIds: [DE_INFOCOM], createdAt: h.now.value, ...over } as AnswerPage;
  await h.rawStore.createAnswerPage(page);
  const row = { chatId: AMINA, conversationId: page.conversationId ?? null, threadId: null, chatTitle: null, date: h.now.value };
  await h.rawStore.recordChatMessage({ ...row, messageId: 900 + 2 * n, senderId: AMINA, senderName: 'Amina', text: 'What happened?' });
  await h.rawStore.recordChatMessage({ ...row, messageId: 901 + 2 * n, senderId: null, senderName: 'RaisBobo', text: rowText, answer: { replyTo: 900 + 2 * n, askerId: AMINA, tier: 'exec', rank: 'exec', card: false, pageId: page.id } });
  return { id: 901 + 2 * n, role: 'rais', at: h.now.value.toISOString(), markdown: rowText, pageId: page.id };
}

const plain = { kind: undefined, sourceChatIds: undefined, markdown: 'The ladder is in the cellar.\n\nBehind the door.' };

describe('a chat summary in the web history', () => {
  it('shows the first part of its page beside its neutral line, and an ordinary answer with its whole page', async () => {
    const { h, answers } = await world();
    const summary = await shown(h, 1, { markdown: `${BODY}\n\n${Array.from({ length: 40 }, (_, i) => `- Point ${i} of the hall`).join('\n')}` });
    const ordinary = await shown(h, 2, plain, 'The ladder is in the cellar.');

    const [first, second] = await answers();

    expect(first).toMatchObject({ ...summary, summary: true });
    expect(first!.firstPart).toMatch(/^Summary of DE InfoCom:\n\nBek paints the \*\*zebraladder\*\* on Friday\.\n\n- Point 0 of the hall\n/);
    expect(first!.firstPart).not.toContain('Point 39');
    expect(first!.whole).toContain('Point 39');
    expect(second).toEqual({ ...ordinary, whole: plain.markdown });
  });

  it('of 1,200 characters stands whole, and one more leaves its first part and the way into a thread', async () => {
    const { h, answers } = await world();
    await shown(h, 1, { markdown: `Summary of Harbour:\n\n${'x'.repeat(1180)}` });
    await shown(h, 2, { markdown: `Summary of Harbour:\n\n${'y'.repeat(1181)}` });

    const [short, long] = await answers();

    expect([short!.whole, short!.thread]).toEqual([`Summary of Harbour:\n\n${'x'.repeat(1180)}`, undefined]);
    expect([long!.whole, long!.thread, long!.markdown]).toEqual([undefined, 'button', LINE]);
    expect(long!.firstPart!.length).toBeLessThan(700);
    expect((await h.rawStore.getChatMessage(AMINA, null, short!.id))!.text).toBe(LINE);
  });

  it('closes when the role that allowed it is lost between two reads', async () => {
    const { h, roleIn, answers } = await world();
    const row = await shown(h, 1);
    expect(await answers()).toEqual([{ ...row, summary: true, firstPart: BODY, whole: BODY }]);

    await roleIn(null);

    expect(await answers()).toEqual([{ ...row, summary: true, closed: true }]);
  });

  it('closes when the membership that allowed it is lost between two reads', async () => {
    const { h, roleIn, answers } = await world();
    await roleIn('operations');
    h.tg.setStatus(DE_INFOCOM, AMINA, 'member');
    const row = await shown(h, 1);
    expect(await answers()).toEqual([{ ...row, summary: true, firstPart: BODY, whole: BODY }]);

    h.tg.setStatus(DE_INFOCOM, AMINA, 'left');

    expect(await answers()).toEqual([{ ...row, summary: true, closed: true }]);
  });

  it('is shown on the last instant of its 30 days and closed one millisecond later', async () => {
    const { h, answers } = await world();
    const row = await shown(h, 1, { createdAt: new Date(h.now.value.getTime() - 30 * DAY) });
    expect(await answers()).toEqual([{ ...row, summary: true, firstPart: BODY, whole: BODY }]);

    h.now.value = new Date(h.now.value.getTime() + 1);

    expect(await answers()).toEqual([{ ...row, summary: true, closed: true }]);
  });

  it('is closed once its page is purged, and so is the answer to a follow-up, while an ordinary answer keeps its text', async () => {
    const { h, answers } = await world();
    const old = { createdAt: new Date(h.now.value.getTime() - 31 * DAY) };
    const summary = await shown(h, 1, old);
    const followUp = await shown(h, 2, old, 'Answer about a chat summary');
    const ordinary = await shown(h, 3, { ...plain, ...old }, 'The ladder is in the cellar.');
    await purgeAnswerPages({ store: h.rawStore, logger: h.logger, clock: () => h.now.value });
    expect(await h.rawStore.getAnswerPage(pageId(1))).toBeNull();

    expect(await answers()).toEqual([{ ...summary, summary: true, closed: true }, { ...followUp, summary: true, closed: true }, ordinary]);
  });

  it('is neither open nor closed while the roles of its reader cannot be read, and the rest of the history loads', async () => {
    const { h, answers } = await world();
    const summary = await shown(h, 1);
    const ordinary = await shown(h, 2, plain, 'The ladder is in the cellar.');
    vi.spyOn(h.app.answerDeps.store, 'listStructureRoles').mockRejectedValue(new Error('database down'));

    expect(await answers()).toEqual([{ ...summary, summary: true, unproven: true }, { ...ordinary, whole: plain.markdown }]);
  });

  it('is neither open nor closed while the pages cannot be read, and the rest of the history loads', async () => {
    const { h, answers } = await world();
    const summary = await shown(h, 1);
    const ordinary = await shown(h, 2, plain, 'The ladder is in the cellar.');
    vi.spyOn(h.app.answerDeps.store, 'listAnswerPages').mockRejectedValue(new Error('database down'));

    expect(await answers()).toEqual([{ ...summary, summary: true, unproven: true }, { ...ordinary, unproven: true }]);
  });

  it('asked in a group closes when its asker leaves that group', async () => {
    const { h, answers } = await world();
    h.tg.setStatus(DE_OPS, AMINA, 'member');
    const row = await shown(h, 1, { chatId: DE_OPS });
    expect(await answers()).toEqual([{ ...row, summary: true, firstPart: BODY, whole: BODY }]);

    h.tg.setStatus(DE_OPS, AMINA, 'left');

    expect(await answers()).toEqual([{ ...row, summary: true, closed: true }]);
  });
});

describe('a history with a page that could not be judged', () => {
  it('comes without its mark, and with it once the lookup answers again', async () => {
    const { h, call } = await world();
    await shown(h, 1);
    const roles = vi.spyOn(h.app.answerDeps.store, 'listStructureRoles').mockRejectedValue(new Error('database down'));
    expect((await call('history')).body.mark).toBeUndefined();

    roles.mockRestore();
    const { body } = await call('history');

    expect(body.mark).toBe((await call('changes')).body.mark);
    expect(body.rows.at(-1)!.firstPart).toContain('Bek paints');
  });
});

describe('an answer and a summary drawn from the same chat', () => {
  it('are judged apart in a thread: reading that chat opens the answer, and only summarising it opens the summary', async () => {
    const { h, roleIn, call } = await world();
    h.tg.setStatus(DE_INFOCOM, AMINA, 'member');
    await roleIn(null);
    const root = pageId(9);
    await h.rawStore.createAnswerPage({ id: root, chatId: AMINA, askerId: AMINA, threadId: null, requiredTier: 'exec', posted: false, question: 'Where?', markdown: 'In the cellar.', createdAt: h.now.value });
    const conversation = '11111111-1111-4111-8111-111111111111';
    await h.rawStore.createConversation({ id: conversation, userId: AMINA, kind: 'thread', title: 'Where?', originPageId: root, originMessageId: null, parentConversationId: null, createdAt: h.now.value });
    const answer = await shown(h, 1, { ...plain, sourceChatIds: [DE_INFOCOM], conversationId: conversation }, 'The ladder is in the cellar.');
    const summary = await shown(h, 2, { conversationId: conversation });

    const { rows } = (await call('history', { conversation })).body;

    expect(rows.filter((row) => row.role === 'rais')).toEqual([{ ...answer, whole: plain.markdown }, { ...summary, summary: true, closed: true }]);
  });
});

describe('five summaries of one chat in the web history', () => {
  it('ask Telegram once for the membership of that chat', async () => {
    const { h, roleIn, answers } = await world();
    await roleIn('operations');
    h.tg.setStatus(DE_INFOCOM, AMINA, 'member');
    const asked = () => h.tg.calls.filter((call) => call.method === 'getChatMember' && call.payload.chat_id === DE_INFOCOM).length;
    // Each page has another tier, question or age, so no two of them are the same page read twice.
    for (const n of [1, 2, 3, 4, 5]) await shown(h, n, { requiredTier: n % 2 === 0 ? 'officer' : 'exec', createdAt: new Date(h.now.value.getTime() - n * DAY) });

    const rows = await answers();

    expect(rows.map((row) => row.firstPart)).toEqual([BODY, BODY, BODY, BODY, BODY]);
    expect(asked()).toBe(1);
  });
});

describe('an answer of the web chat', () => {
  it('is marked as a summary when it is one or is drawn from one, and not otherwise', async () => {
    const { h, call } = await world();
    await h.rawStore.recordChatMessage({ chatId: DE_INFOCOM, conversationId: null, threadId: null, messageId: 9001, senderId: TG.bek.id, senderName: 'Bek', chatTitle: 'DE InfoCom', date: h.now.value, text: 'I will paint on Friday.' });
    h.model.script(tool('summarize_chat', { chat: 'DE InfoCom' }), text('Bek paints.'), text('Bek does.'), text('Nine.'));

    const summary = (await call('send', { clientId: 'client-0001', text: 'What happened in DE InfoCom?' })).body.answer;
    const followUp = (await call('send', { clientId: 'client-0002', text: 'Who?', pageId: summary.pageId })).body.answer;
    const ordinary = (await call('send', { clientId: 'client-0003', text: 'What is three times three?' })).body.answer;

    expect(summary).toMatchObject({ markdown: 'Summary of DE InfoCom:\n\nBek paints.', summary: true });
    expect(followUp).toMatchObject({ markdown: 'Bek does.', summary: true });
    expect(ordinary).toMatchObject({ markdown: 'Nine.' });
    expect(ordinary.summary).toBeUndefined();
  });
});

describe('an open chat that holds a summary', () => {
  it('sees no change when the page of the summary closes', async () => {
    const { h, roleIn, call, answers } = await world();
    await shown(h, 1);
    const before = (await call('changes')).body.mark;

    await roleIn(null);

    expect((await answers())[0]!.closed).toBe(true);
    expect((await call('changes')).body.mark).toBe(before);
  });

  it('catches up with the first part of an open summary and the closed mark of one that is not', async () => {
    const { h, roleIn, answers } = await world();
    const row = await shown(h, 1);
    const from = { at: row.at, id: 0 };
    expect(await answers({ from })).toEqual([{ ...row, summary: true, firstPart: BODY, whole: BODY }]);

    await roleIn(null);

    expect(await answers({ from })).toEqual([{ ...row, summary: true, closed: true }]);
  });
});
