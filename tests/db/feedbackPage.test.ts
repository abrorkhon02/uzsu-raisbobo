import { afterAll, afterEach, expect, it } from 'vitest';
import { fallbackRegister, type AccessRegister } from '../../src/accessRegister';
import { PrismaCaseStore } from '../../src/feedback/caseStore';
import { parseFeedback } from '../../src/feedback/circles';
import type { Transcriber } from '../../src/model/transcribe';
import { startWebServer, type WebServer } from '../../src/web/server';
import { post, signed, TOKEN } from '../helpers/chatWeb';
import { text } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, MINUTE, PEOPLE, START_TIME, testPrisma, TG, type Harness } from '../helpers/harness';
import { BOT_INFO, plainText, privateText } from '../helpers/telegram';
import { chat, OGG, raw, TRIP } from '../helpers/webConversations';

// The feedback call of the Mini App over HTTP, with the real bot, register and tables behind it.

const prisma = testPrisma();
const MEMBERS = -1001000000400;
const STAR = -1003000000001;
const DE_TEAM = -1003000000002;
const DE_CLOSED = -1003000000003;
const UK_TEAM = -1003000000004;
const WORDS = 'The regatta meeting ran two hours over';
const REQUEST = '0b8f6f0e-3c1d-4a52-9d0e-5f1f2a3b4c5d';
const REFUSED = [403, { state: 'not_available' }];
const FORM = { kind: 'FEEDBACK', country: 'DE', globalOnly: false, persons: [] };

const config = parseFeedback({
  global: [TG.amina.id],
  aboutGlobal: { DE: [TG.bek.id] },
  starChamber: { chatId: STAR, topicId: 5 },
  countries: { DE: { team: { chatId: DE_TEAM, topicId: 7 }, confidential: { chatId: DE_CLOSED, topicId: 3 } }, UK: { team: { chatId: UK_TEAM, topicId: 9 } } },
});
const base = fallbackRegister({ people: PEOPLE, groupChatId: GROUP_ID });
const register: AccessRegister = { ...base, on: true, groups: [...base.groups, { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' }], members: { dailyRequests: 2, maxAnswerTokens: 400 } };

interface World {
  h: Harness;
  cases: PrismaCaseStore;
  /** What the page asks as `who`: the status and the body of the answer. */
  ask: (who: { id: number }, body: Record<string, unknown>, action?: string) => Promise<[number, Record<string, unknown>]>;
  port: number;
}
const servers: WebServer[] = [];
afterEach(() => Promise.all(servers.splice(0).map((server) => server.close())));
afterAll(() => prisma.$disconnect());

/** The stranger is an ordinary member whom the register does not hold. */
async function world({ on = true, transcribe }: { on?: boolean; transcribe?: Transcriber } = {}): Promise<World> {
  let cases!: PrismaCaseStore;
  const now = { value: START_TIME };
  const h = await createHarness({ clock: now, register, ...(transcribe === undefined ? {} : { transcribe }), ...(on ? { feedback: { config, openStore: (circles) => (cases = new PrismaCaseStore(prisma, circles, () => now.value)) } } : {}) });
  h.tg.setStatus(GROUP_ID, TG.dilnoza.id, 'member');
  h.tg.setStatus(MEMBERS, TG.stranger.id, 'member');
  for (const person of [TG.amina, TG.bek, TG.dilnoza, TG.admin]) await h.rawStore.insertRegisterPerson({ name: `${person.first_name} Testova`, telegramId: person.id, country: 'DE', email: `${person.id}@uzsu.example`, source: 'people', now: START_TIME });
  const groups: [number, number[]][] = [
    [STAR, [TG.amina.id, TG.bek.id, TG.admin.id]],
    [DE_TEAM, [TG.bek.id, TG.dilnoza.id]],
    [DE_CLOSED, [TG.bek.id]],
    [UK_TEAM, [TG.bek.id]],
  ];
  for (const [chat, members] of groups) {
    for (const id of members) h.tg.setStatus(chat, id, 'member');
    h.tg.setStatus(chat, BOT_INFO.id, 'administrator');
    h.tg.memberCounts.set(chat, members.length + 1);
  }
  const { feedback } = h.app;
  const server = await startWebServer({
    port: 0,
    logger: h.logger,
    calendar: null,
    chat: { answer: h.app.answerDeps, delivery: h.app.delivery, botToken: TOKEN, now: () => now.value, ...(feedback === null ? {} : { feedback: feedback.desk }) },
  });
  servers.push(server);
  const ask: World['ask'] = async ({ id }, body, action = 'feedback') => {
    const answer = await post(server.port, action, { initData: signed(h, id), ...body });
    expect(answer.headers['cache-control']).toBe('no-store');
    await h.app.idle();
    return [answer.status, JSON.parse(answer.body) as Record<string, unknown>];
  };
  return { h, cases, ask, port: server.port };
}

/** Records a voice message as the page does and returns what the send of it says. */
async function speak({ h, port }: World, userClientId: string): Promise<{ clientId: string; voice: true }> {
  expect((await raw({ h, port, clockReads: { count: 0 }, close: () => Promise.resolve() }, 'voice', { 'x-client-id': userClientId, 'x-voice-type': 'audio/ogg' }, OGG)).status).toBe(200);
  return { clientId: userClientId, voice: true };
}
/** The cards in a chat, without the board of its open cases. */
const cardsIn = (h: Harness, chatId: number): string[] => h.tg.messagesTo(chatId).map(({ payload }) => plainText(String(payload.text))).filter((text) => !text.includes('Closed in the last 30 days:'));
/** Every row of every table, as text. */
async function rows(): Promise<{ table: string; row: string }[]> {
  const tables = await prisma.$queryRaw<{ name: string }[]>`SELECT table_name::text AS "name" FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`;
  return (await Promise.all(tables.map(async ({ name }) => (await prisma.$queryRawUnsafe<{ row: string }[]>(`SELECT t::text AS "row" FROM "${name}" t`)).map(({ row }) => ({ table: name, row }))))).flat();
}
const requestLines = (h: Harness): unknown[] =>
  h.logs
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter(({ event }) => event === 'chat_request')
    .map(({ time: _time, ...line }) => line);

it('a named case about somebody goes with the name of its sender to the readers the page showed, and not to that person', async () => {
  const { h, ask } = await world();
  expect(await ask(TG.dilnoza, { op: 'start' })).toEqual([200, { country: 'DE', kinds: ['IDEA', 'FEEDBACK', 'PERSON', 'COMPLIANCE'], textMax: 1200, subjectsMax: 5 }]);
  expect(await ask(TG.dilnoza, { op: 'people', name: 'be' })).toEqual([200, { people: [] }]);
  const { id } = await prisma.registerPerson.findFirstOrThrow({ where: { name: 'Bek Testova' } });
  expect(await ask(TG.dilnoza, { op: 'people', name: 'bek' })).toEqual([200, { people: [{ id, name: 'Bek Testova' }] }]);

  const form = { ...FORM, persons: [{ id }] };
  const [, seen] = await ask(TG.dilnoza, { op: 'readers', ...form });
  expect(seen).toEqual({ readers: ['Amina Testova', 'Admin Testova'], named: true, shown: expect.stringMatching(/^[\w-]{43}$/) as string });
  const sent = await ask(TG.dilnoza, { op: 'send', request: REQUEST, ...form, text: WORDS, anonymous: false, shown: seen.shown });
  const { reference } = await prisma.feedbackCase.findFirstOrThrow();
  expect(sent).toEqual([200, { state: 'sent', reference }]);
  const withOther = (name: string): string[] => [`💬 Feedback · Germany · ${reference}\nConcerns: Bek Testova\nFrom: Webuser, 8 Nov 2026\nAlso with ${name}\n\n${WORDS}\n\nReceived`];
  expect([STAR, DE_CLOSED, TG.bek.id, TG.amina.id, TG.admin.id].map((chat) => cardsIn(h, chat))).toEqual([[], [], [], withOther('Admin Testova'), withOther('Amina Testova')]);
  expect(await ask(TG.dilnoza, { op: 'cases' })).toEqual([200, { cases: [{ reference, kind: 'FEEDBACK', status: 'RECEIVED', text: WORDS, day: '2026-11-08' }] }]);
});

it('an anonymous case leaves its sender and its key in no table, log line or card, and every op logs the same line', async () => {
  const { h, ask } = await world();
  const before = new Set((await rows()).map(({ row }) => row));
  const form = { ...FORM, country: 'Global' };
  await ask(TG.stranger, { op: 'start' });
  await ask(TG.stranger, { op: 'people', name: 'bek' });
  const [, { shown }] = await ask(TG.stranger, { op: 'readers', ...form });
  const [status, sent] = await ask(TG.stranger, { op: 'send', request: REQUEST, ...form, text: WORDS, anonymous: true, shown });
  expect([status, sent]).toEqual([200, { state: 'sent', key: expect.stringMatching(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/) as string }]);
  const key = String(sent.key);
  await ask(TG.stranger, { op: 'cases' });
  await ask(TG.stranger, { op: 'case', key });
  await ask(TG.stranger, { op: 'details', key, text: 'The boats were late' });
  await ask(TG.stranger, { op: 'withdraw', key });

  const added = (await rows()).filter(({ row }) => !before.has(row));
  expect([...new Set(added.map(({ table }) => table))].sort()).toEqual(['feedback_cases', 'feedback_copies', 'feedback_events', 'feedback_notices']);
  const kept = [...added.map(({ row }) => row), ...h.logs, ...h.tg.messagesTo(STAR).map(({ payload }) => JSON.stringify(payload))].join('\n');
  expect(kept).toContain(WORDS);
  for (const trace of [String(TG.stranger.id), 'Webuser', key, key.replaceAll('-', '')]) expect(kept).not.toContain(trace);
  for (const words of [WORDS, 'The boats were late', 'Testova', 'UZ-']) expect(h.logs.join('\n')).not.toContain(words);
  expect(requestLines(h)).toEqual(Array.from({ length: 8 }, () => ({ level: 30, event: 'chat_request', action: 'feedback', status: 200, msg: 'chat request' })));
  expect(h.model.requests).toHaveLength(0);
});

it('the same request sent twice at once and once more later makes one case and gets the same key', async () => {
  const { h, ask } = await world();
  const [, { shown }] = await ask(TG.dilnoza, { op: 'readers', ...FORM });
  const send = () => ask(TG.dilnoza, { op: 'send', request: REQUEST, ...FORM, text: WORDS, anonymous: true, shown });
  const [first, second] = await Promise.all([send(), send()]);
  h.now.value = new Date(h.now.value.getTime() + 9 * MINUTE);
  const third = await send();
  expect(first).toEqual([200, { state: 'sent', key: expect.stringMatching(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/) as string }]);
  expect([second, third]).toEqual([first, first]);
  expect(await prisma.feedbackCase.count()).toBe(1);
  expect(cardsIn(h, DE_TEAM)).toHaveLength(1);
});

it('a case is not stored while the page shows other readers than those of now, or what another person was shown', async () => {
  const { h, ask } = await world();
  const send = (shown: unknown) => ask(TG.dilnoza, { op: 'send', request: REQUEST, ...FORM, text: WORDS, anonymous: false, shown });
  const [, others] = await ask(TG.bek, { op: 'readers', ...FORM });
  const [, own] = await ask(TG.dilnoza, { op: 'readers', ...FORM });
  expect(await send(others.shown)).toEqual([200, { state: 'readers_changed', readers: ['Bek Testova', 'Dilnoza Testova'], named: true, shown: own.shown }]);

  h.tg.setStatus(DE_TEAM, TG.amina.id, 'member');
  h.tg.memberCounts.set(DE_TEAM, 4);
  h.now.value = new Date(h.now.value.getTime() + MINUTE);
  const [, changed] = await send(own.shown);
  expect(changed).toMatchObject({ state: 'readers_changed', readers: ['Bek Testova', 'Dilnoza Testova', 'Amina Testova'] });
  expect(await prisma.feedbackCase.count()).toBe(0);
  expect((await send(changed.shown))[1]).toMatchObject({ state: 'sent' });
  expect(cardsIn(h, DE_TEAM)).toHaveLength(1);
});

it('the five cases of a day are counted together for the page and the chat', async () => {
  const { h, ask } = await world();
  const inChat = async (): Promise<void> => {
    await h.send(privateText(TG.dilnoza, `/feedback ${WORDS}`));
    await h.press(TG.dilnoza, h.tg.message(TG.dilnoza.id, h.tg.messagesTo(TG.dilnoza.id).at(-1)!.messageId!), 'Send');
  };
  const [, { shown }] = await ask(TG.dilnoza, { op: 'readers', ...FORM });
  const onPage = async (last: number) => (await ask(TG.dilnoza, { op: 'send', request: REQUEST.slice(0, -1) + last, ...FORM, text: WORDS, anonymous: true, shown }))[1].state;
  await inChat();
  await inChat();
  expect([await onPage(1), await onPage(2), await onPage(3), await onPage(4)]).toEqual(['sent', 'sent', 'sent', 'limit']);
  await inChat();
  expect(await prisma.feedbackCase.count()).toBe(5);
});

it('a case opens, takes details and is withdrawn by its key or by the reference of its own sender, and by nothing else', async () => {
  const { h, cases, ask } = await world();
  const [, { shown }] = await ask(TG.dilnoza, { op: 'readers', ...FORM });
  const send = (anonymous: boolean, last: number) => ask(TG.dilnoza, { op: 'send', request: REQUEST.slice(0, -1) + last, ...FORM, text: WORDS, anonymous, shown });
  const { key } = (await send(true, 1))[1];
  const { reference } = (await send(false, 2))[1];
  const hidden = (await prisma.feedbackCase.findFirstOrThrow({ where: { anonymous: true } })).reference;

  const wrong = [{ key: 'AAAA-AAAA-AAAA-AAA2' }, { key: 'no key' }, { key: 5 }, {}, { reference: hidden }, { reference: 'UZ-\0' }, { reference, key }];
  for (const op of ['case', 'details', 'withdraw']) {
    for (const proof of wrong) expect(await ask(TG.dilnoza, { op, ...proof, text: 'More' })).toEqual([200, { state: 'not_found' }]);
    expect(await ask(TG.bek, { op, reference, text: 'More' })).toEqual([200, { state: 'not_found' }]);
  }
  expect(await prisma.feedbackEvent.count()).toBe(0);

  const bek = { telegramId: TG.bek.id, name: 'Bek Testova' };
  await cases.note(bek, hidden, 'Sounds like Dilnoza');
  await cases.reply(bek, hidden, 'We will be shorter');
  expect(await ask(TG.stranger, { op: 'details', key, text: `My key is ${String(key)}` })).toEqual([200, { state: 'holds_key' }]);
  expect(await ask(TG.stranger, { op: 'details', key, text: ' ' })).toEqual([200, { state: 'empty' }]);
  const open = { reference: hidden, kind: 'FEEDBACK', country: 'DE', anonymous: true, status: 'RECEIVED', result: null, text: WORDS, day: '2026-11-08' };
  const entries = [{ by: 'team', text: 'We will be shorter', day: '2026-11-08' }, { by: 'you', text: 'Twice this month', day: '2026-11-08' }];
  expect(await ask(TG.stranger, { op: 'details', key, text: 'Twice this month' })).toEqual([200, { state: 'done', case: { ...open, entries } }]);
  expect(await ask(TG.stranger, { op: 'case', key })).toEqual([200, { state: 'done', case: { ...open, entries } }]);
  const typed = { clientId: REQUEST, text: `What about ${String(key)}?` };
  expect(await ask(TG.dilnoza, typed, 'send')).toEqual([200, { state: 'access_key', keys: [[11, 30]] }]);
  expect(await ask(TG.dilnoza, { ...typed, new: 'chat' }, 'send')).toEqual([200, { state: 'access_key', keys: [[11, 30]] }]);
  expect(await ask(TG.stranger, typed, 'send')).toEqual([200, { state: 'access_key', keys: [[11, 30]] }]);
  expect(await ask(TG.hidden, typed, 'send')).toEqual(REFUSED);
  const beside = `Open from 10am till 12pm, my key is ${String(key).replaceAll('-', ' ')} or ABCD`;
  expect(await ask(TG.dilnoza, { clientId: REQUEST, text: beside }, 'send')).toEqual([200, { state: 'access_key', keys: [[36, 55]] }]);
  expect(await ask(TG.dilnoza, { clientId: REQUEST, text: `code-${String(key)} please` }, 'send')).toEqual([200, { state: 'access_key', keys: [[5, 24]] }]);
  expect(await ask(TG.dilnoza, { op: 'check', text: beside })).toEqual([200, { holds: true }]);
  expect(await ask(TG.dilnoza, { op: 'check', text: 'Is the boat open from 10am till 12pm?' })).toEqual([200, { holds: false }]);
  expect(await prisma.chatMessage.count()).toBe(0);
  expect(h.model.requests).toEqual([]);
  const byReference = { op: 'withdraw', reference };
  expect(await ask(TG.dilnoza, byReference)).toEqual([200, { state: 'done', case: { ...open, reference, anonymous: false, status: 'WITHDRAWN', entries: [] } }]);
  expect(await ask(TG.dilnoza, byReference)).toEqual([200, { state: 'closed' }]);

  const shownIn = h.tg.messagesTo(DE_TEAM).map(({ messageId }) => plainText(h.tg.message(DE_TEAM, messageId!).text));
  expect(shownIn.filter((text) => text.startsWith('💬 Feedback · Germany')).map((text) => [text.includes('Twice this month'), text.endsWith('Withdrawn')])).toEqual([[true, false], [false, true]]);
});

it('an access key goes into no routine: not in a new one, a changed text, or the title or text of one brought back', async () => {
  const { h, ask } = await world();
  const [, { shown }] = await ask(TG.dilnoza, { op: 'readers', ...FORM });
  const { key } = (await ask(TG.dilnoza, { op: 'send', request: REQUEST, ...FORM, text: WORDS, anonymous: true, shown }))[1];
  const when = { days: [1], time: '09:00' };
  h.model.script(text('Late tasks'));
  const [, { routine }] = await ask(TG.amina, { text: 'List my late tasks', ...when }, 'routine_create');
  const kept = routine as { id: string };
  const words = `Read the replies of ${String(key)}`;

  const refused = [400, { state: 'bad_request' }];
  expect(await ask(TG.amina, { text: words, ...when }, 'routine_create')).toEqual(refused);
  expect(await ask(TG.amina, { id: kept.id, text: words, ...when }, 'routine_change')).toEqual(refused);
  expect(await ask(TG.amina, { routine: { ...kept, id: TRIP, text: words } }, 'routine_restore')).toEqual(refused);
  expect(await ask(TG.amina, { routine: { ...kept, id: TRIP, title: String(key) } }, 'routine_restore')).toEqual(refused);

  expect(await ask(TG.amina, {}, 'routines')).toEqual([200, { routines: [kept], mayPlan: true }]);
  expect(h.model.requests).toHaveLength(1);
});

it('an access key that is spoken starts no turn and is stored nowhere, its recording is let go, and a look that fails counts as a key', async () => {
  let said = 'The boat is open from 10am till 12pm';
  const there = await world({ transcribe: () => Promise.resolve({ text: said, seconds: 3 }) });
  const { h, ask } = there;
  const unheard = await speak(there, 'client-0001');
  await prisma.$executeRawUnsafe('ALTER TABLE "feedback_cases" RENAME COLUMN "access_key_hash" TO "renamed_by_test"');
  try {
    expect(await ask(TG.amina, unheard, 'send')).toEqual([200, { state: 'access_key' }]);
    expect(await ask(TG.amina, { clientId: REQUEST, text: said, new: 'chat' }, 'send')).toEqual([200, { state: 'access_key' }]);
  } finally {
    await prisma.$executeRawUnsafe('ALTER TABLE "feedback_cases" RENAME COLUMN "renamed_by_test" TO "access_key_hash"');
  }
  const [, { shown }] = await ask(TG.amina, { op: 'readers', ...FORM });
  const [, { key }] = await ask(TG.amina, { op: 'send', request: REQUEST, ...FORM, text: WORDS, anonymous: true, shown });
  said = `My key is ${[...String(key).replaceAll('-', '')].join(', ')}.`;
  const spoken = await speak(there, 'client-0002');
  expect(await ask(TG.amina, { ...spoken, new: 'chat' }, 'send')).toEqual([200, { state: 'access_key' }]);
  expect((await ask(TG.amina, { ...spoken, new: 'chat' }, 'send'))[1]).toEqual({ state: 'voice_gone' });
  expect([await prisma.chatMessage.count(), await prisma.conversation.count()]).toEqual([0, 0]);
  expect(h.model.requests).toEqual([]);
});

it('the feedback command, typed or spoken, is for neither the chat nor the model, and an ordinary question while feedback is off', async () => {
  const there = await world({ transcribe: () => Promise.resolve({ text: '/feedback fix the door', seconds: 3 }) });
  const { h, ask } = there;
  expect(await ask(TG.amina, { clientId: REQUEST, text: '/feedback@rais_bot fix the door', new: 'chat' }, 'send')).toEqual([200, { state: 'feedback' }]);
  const spoken = await speak(there, 'client-0001');
  expect(await ask(TG.amina, { ...spoken, new: 'chat' }, 'send')).toEqual([200, { state: 'feedback' }]);
  expect((await ask(TG.amina, { ...spoken, new: 'chat' }, 'send'))[1]).toEqual({ state: 'voice_gone' });
  expect([await prisma.chatMessage.count(), await prisma.conversation.count()]).toEqual([0, 0]);
  expect(h.model.requests).toEqual([]);

  const off = await world({ on: false });
  off.h.model.script(text('Noted.'));
  expect(await off.ask(TG.amina, { clientId: REQUEST, text: '/feedback fix the door' }, 'send')).toMatchObject([200, { answer: { markdown: 'Noted.' } }]);
  expect(JSON.stringify(off.h.model.requests.map(({ messages }) => messages))).toContain('/feedback fix the door');
});

it('an access key is refused in a note and in the title of a chat, which stay as they were', async () => {
  const { h, ask } = await world();
  const [, { shown }] = await ask(TG.amina, { op: 'readers', ...FORM });
  const [, { key }] = await ask(TG.amina, { op: 'send', request: REQUEST, ...FORM, text: WORDS, anonymous: true, shown });
  const typed = `Key ${String(key).replaceAll('-', ' ')}`;
  await prisma.memoryNote.create({ data: { id: REQUEST, userId: TG.amina.id, text: 'Likes rowing', notedAt: START_TIME, createdAt: START_TIME } });
  await chat(h, TRIP, TG.amina.id, 'Harbour trip');
  // Written with spaces, a key of many digits is refused as a phone number before it is looked up.
  expect(await ask(TG.amina, { id: REQUEST, version: 1, text: typed }, 'noteedit')).toEqual([422, { state: 'note_refused', reason: expect.stringMatching(/^(secret|phone)$/) as string }]);
  expect(await ask(TG.amina, { conversation: TRIP, title: typed }, 'rename')).toEqual(REFUSED);
  expect((await prisma.memoryNote.findFirstOrThrow()).text).toBe('Likes rowing');
  expect((await prisma.conversation.findFirstOrThrow()).title).toBe('Harbour trip');
});

it('a person has 60 looks, searches and changes in 10 minutes, all counted together, and nobody else is held up', async () => {
  const { h, ask } = await world();
  const calls = [{ op: 'case', key: 'AAAA-AAAA-AAAA-AAA2' }, { op: 'people', name: 'Nobody' }, { op: 'details', reference: 'UZ-0000', text: 'More' }, { op: 'withdraw', reference: 'UZ-0000' }];
  const start = h.now.value.getTime();
  const over = [429, { state: 'rate_limited', notice: 'limit' }];
  for (let count = 0; count < 60; count += 1) {
    // The server also counts the calls of one address in a minute.
    h.now.value = new Date(start + (count < 30 ? 0 : MINUTE));
    expect((await ask(TG.dilnoza, calls[count % 4]!))[0]).toBe(200);
  }
  h.now.value = new Date(start + 2 * MINUTE);
  for (const call of calls) expect(await ask(TG.dilnoza, call)).toEqual(over);
  expect((await ask(TG.bek, calls[0]!))[0]).toBe(200);
  h.now.value = new Date(start + 10 * MINUTE - 1);
  expect(await ask(TG.dilnoza, calls[0]!)).toEqual(over);
  h.now.value = new Date(start + 10 * MINUTE);
  expect((await ask(TG.dilnoza, calls[0]!))[0]).toBe(200);
});

it('a person without a tier, and everybody while feedback is off, gets the one refusal, and the menu learns only that it is on', async () => {
  const { ask } = await world();
  const off = await world({ on: false });
  for (const op of ['start', 'people', 'readers', 'send', 'cases', 'case', 'details', 'withdraw']) {
    const body = { op, ...FORM, name: 'bek', request: REQUEST, text: WORDS, anonymous: false, shown: 'x', reference: 'UZ-0000' };
    expect(await ask(TG.hidden, body)).toEqual(REFUSED);
    expect(await off.ask(TG.dilnoza, body)).toEqual(REFUSED);
  }
  expect(await ask(TG.dilnoza, {}, 'conversations')).toEqual([200, { feedback: true, questions: true, toAnswer: 0, tasks: true, conversations: [] }]);
  expect(await off.ask(TG.dilnoza, {}, 'conversations')).toEqual([200, { questions: true, toAnswer: 0, tasks: true, conversations: [] }]);
});
