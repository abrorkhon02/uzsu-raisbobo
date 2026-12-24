import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaCaseStore } from '../../src/feedback/caseStore';
import type { Circles, Subject } from '../../src/feedback/routes';
import type { Delivery, NewCase, Reader } from '../../src/feedback/types';
import { testPrisma, truncateAll } from '../helpers/harness';

const prisma = testPrisma();
const OWNER: Reader = { telegramId: 7001, name: 'Olim' };
const SHIRIN: Reader = { telegramId: 7002, name: 'Shirin' };
const BEK: Reader = { telegramId: 7003, name: 'Bek' };
const READERS = [OWNER, SHIRIN, BEK].map((reader) => reader.telegramId);
const UMAR = 7004;
const SENDER = { telegramId: 7705550123, username: 'nodira_test', displayName: 'Nodira Testova' };
const STAR = -10;
const DE_CLOSED = -21;

let now: Date;
/** The members of each group, null for one that cannot be read. */
let members: Record<'star' | 'team' | 'closed', number[] | null>;
let global: number[];
let topicId: number;

const circleOf = (kind: 'TEAM' | 'CONFIDENTIAL' | 'STAR', chatId: number, of: number[] | null) => ({ place: { kind, chatId, topicId }, members: of === null ? null : new Set(of) });
const circles = (): Promise<Circles> =>
  Promise.resolve({
    global,
    aboutGlobal: { DE: [], UK: [], Global: [] },
    globalOnlyAbout: [],
    starChamber: circleOf('STAR', STAR, members.star),
    countries: {
      DE: { team: circleOf('TEAM', -20, members.team), confidential: circleOf('CONFIDENTIAL', DE_CLOSED, members.closed) },
      UK: { team: circleOf('TEAM', -30, []), confidential: null },
    },
  });
const store = new PrismaCaseStore(prisma, circles, () => now);

const about = (telegramId: number | null): Subject => ({ telegramId, country: 'DE' });
const draft = (over: Partial<NewCase> = {}): NewCase => ({ kind: 'PERSON', country: 'DE', subjects: [about(UMAR)], globalOnly: false, subjectNames: [], body: 'The meeting ran over', ...over });

async function sent(over: Partial<NewCase> = {}, sender: typeof SENDER | null = SENDER): Promise<{ id: string; reference: string; key: string | null }> {
  const result = await store.create(draft(over), sender, READERS);
  if (result.state !== 'sent') throw new Error(`the case was not sent: ${result.state}`);
  return result;
}
async function owedTo(id: string): Promise<Delivery[]> {
  const result = await store.deliveriesOf(id);
  if (result.state !== 'ok') throw new Error('nobody may read the case');
  return result.owed;
}
/** Sends every card the case is owed, as message 1, 2 and so on. */
async function deliverAll(id: string): Promise<Delivery[]> {
  const owed = await owedTo(id);
  for (const [index, { copy, seq }] of owed.entries()) await store.delivered(copy.id, index + 1, seq);
  return owed;
}
const places = (owed: Delivery[]) => owed.map(({ copy }) => [copy.kind, copy.chatId]).sort();

/** Every row of every table, as text. */
async function dump(): Promise<string> {
  const tables = await prisma.$queryRaw<{ name: string }[]>`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'`;
  const rows = await Promise.all(tables.map(({ name }) => prisma.$queryRawUnsafe<{ row: string }[]>(`SELECT t::text AS row FROM "${name}" t`)));
  return rows.flat().map(({ row }) => row).join('\n');
}

beforeEach(async () => {
  await truncateAll(prisma);
  now = new Date('2026-12-23T10:00:00.000Z');
  global = [OWNER.telegramId];
  topicId = 3;
  members = { star: [OWNER.telegramId, SHIRIN.telegramId], team: [OWNER.telegramId], closed: [OWNER.telegramId, BEK.telegramId] };
});
afterAll(async () => {
  await prisma.$disconnect();
});

it('a case is not sent when somebody would read it whom the sender was not shown', async () => {
  const refused = await store.create(draft({ kind: 'IDEA', subjects: [] }), SENDER, [SHIRIN.telegramId]);

  expect(refused).toMatchObject({ state: 'readers_changed', routing: { route: 'team', readers: [OWNER.telegramId] } });
  expect([await prisma.feedbackCase.count(), await prisma.feedbackSender.count()]).toEqual([0, 0]);
  expect(await store.create(draft({ kind: 'IDEA', subjects: [] }), SENDER, [SHIRIN.telegramId, OWNER.telegramId])).toMatchObject({ state: 'sent' });
});

describe('a person the case is about', () => {
  it('cannot open it, list it or act on it, also when added to the readers after it was sent', async () => {
    const { id, reference } = await sent();
    await deliverAll(id);
    members.closed!.push(UMAR);
    const umar = { telegramId: UMAR, name: 'Umar' };

    expect(await store.open(UMAR, reference)).toEqual({ state: 'not_found' });
    expect(await store.boardOf(DE_CLOSED)).toEqual({ open: [], closed: { IMPLEMENTED: 0, DECLINED: 0, WITHDRAWN: 0 } });
    expect(await store.move(umar, reference, 'DECLINED', 'Not true')).toEqual({ state: 'not_found' });
    expect(await store.reply(umar, reference, 'Who wrote this?')).toEqual({ state: 'not_found' });
    expect(await store.note(umar, reference, 'Seen')).toEqual({ state: 'not_found' });
    expect(await store.open(UMAR, 'UZ-0000')).toEqual({ state: 'not_found' });

    expect(await store.open(BEK.telegramId, reference)).toMatchObject({ state: 'done', case: { status: 'RECEIVED', events: [] } });
    members.closed!.pop();
    expect(await store.boardOf(DE_CLOSED)).toMatchObject({ open: [{ reference, status: 'RECEIVED' }] });
  });

  it('gets no later message about it in a group they joined; the other readers get it in private, and with none left the case says so', async () => {
    const { id, reference } = await sent();
    expect(places(await deliverAll(id))).toEqual([['CONFIDENTIAL', DE_CLOSED], ['STAR', STAR]]);

    members.closed!.push(UMAR);
    await store.move(BEK, reference, 'SEEN', null);

    expect(places(await owedTo(id))).toEqual([['PRIVATE', BEK.telegramId], ['STAR', STAR]]);

    global = [UMAR];
    expect(await store.casesToDeliver()).toEqual([id]);
    expect(await store.deliveriesOf(id)).toEqual({ state: 'no_reader', subjects: [about(UMAR)] });
  });
});

it('a group that cannot be read gets its card once it can, in the topic set by then; until then only UzSU Global has one', async () => {
  const { id } = await sent();
  members.team = null;
  expect(places(await deliverAll(id))).toEqual([['PRIVATE', OWNER.telegramId]]);

  members.team = [OWNER.telegramId];
  expect(await store.casesToDeliver()).toEqual([id]);
  await store.deliveriesOf(id); // The sending fails.
  topicId = 4;
  const owed = await deliverAll(id);
  expect(places(owed)).toEqual([['CONFIDENTIAL', DE_CLOSED], ['STAR', STAR]]);
  expect(owed.map(({ copy }) => copy.threadId)).toEqual([4, 4]);
  expect(await store.casesToDeliver()).toEqual([]);
});

it('a withdrawn case reaches nobody new; the card that was sent says that it was withdrawn', async () => {
  const early = await sent();
  await store.withdraw({ telegramId: SENDER.telegramId, reference: early.reference });
  expect(await store.casesToDeliver()).toEqual([early.id]);
  expect(await owedTo(early.id)).toEqual([]);
  expect(await store.casesToDeliver()).toEqual([]);

  const { id, reference } = await sent();
  const star = (await owedTo(id)).find(({ copy }) => copy.kind === 'STAR')!;
  await store.withdraw({ telegramId: SENDER.telegramId, reference });
  // The reader still sees the buttons of an open case.
  expect(await store.reply(BEK, reference, 'Which meeting?')).toEqual({ state: 'closed' });
  expect(await store.note(BEK, reference, 'Ask the team')).toEqual({ state: 'closed' });
  expect(await prisma.feedbackEvent.count({ where: { caseId: id } })).toBe(1);
  await store.delivered(star.copy.id, 1, star.seq);

  expect(await owedTo(id)).toMatchObject([{ copy: { kind: 'STAR', messageId: 1 }, case: { status: 'WITHDRAWN' }, refresh: true, notices: [{ event: { kind: 'WITHDRAWN' } }] }]);
});

it('a name the sender wrote goes to the readers, without NUL and cut to 100 characters, and in no view of the sender', async () => {
  const { id, reference } = await sent({ subjects: [about(null)], subjectNames: ['Fer\0ro Lind', 'N'.repeat(101)] });
  const kept = ['Ferro Lind', 'N'.repeat(100)];

  expect(await store.open(OWNER.telegramId, reference)).toMatchObject({ state: 'done', case: { subjectNames: kept } });
  expect((await owedTo(id)).map((delivery) => delivery.case.subjectNames)).toEqual([kept]);
  const toSender = [await store.ofSender({ telegramId: SENDER.telegramId, reference }), await store.casesOf(SENDER.telegramId)];
  expect(JSON.stringify(toSender)).not.toContain('Ferro');
});

describe('the database', () => {
  const refused = async (sql: string, reason: string) => expect(prisma.$executeRawUnsafe(sql)).rejects.toThrow(reason);
  const named = (names: string, ids: string, unresolved: boolean) =>
    `INSERT INTO "feedback_cases" ("id", "reference", "access_key_hash", "anonymous", "kind", "country", "route", "global_only", "subject_ids", "subject_unresolved", "subject_names", "body", "submitted_on")
     VALUES ('${randomUUID()}', 'UZ-0000', '${'0'.repeat(64)}', true, 'PERSON', 'DE', 'global', false, '${ids}', ${unresolved}, ${names}, 'Late again', now())`;

  it.each([
    ['five names', `'{a,b,c,d,e}'`, '{}', true],
    ['a name beside a person with a known account', `'{a}'`, `{${UMAR}}`, false],
  ])('keeps %s', async (_what, names, ids, unresolved) => {
    expect(await prisma.$executeRawUnsafe(named(names, ids, unresolved))).toBe(1);
  });

  it.each([
    ['six names', `'{a,b,c,d,e,f}'`, true],
    ['a NULL among the names', `ARRAY['a', NULL]`, true],
    ['an empty name', `ARRAY['a', '']`, true],
    ['a name on a case about nobody', `'{a}'`, false],
  ])('refuses %s', async (_what, names, unresolved) => {
    await refused(named(names, '{}', unresolved), 'feedback_cases_subject_names_check');
  });

  it('refuses a copy for a subject, an act by one, a leadership copy of a case about a person, and one for the Star Chamber of a confidential case about nobody', async () => {
    const { id } = await sent();
    const nobody = await sent({ subjects: [] });
    const copy = (kind: string, chat: number, of = id) => `INSERT INTO "feedback_copies" ("id", "case_id", "kind", "chat_id") VALUES ('${randomUUID()}', '${of}', '${kind}', ${chat})`;

    await refused(copy('PRIVATE', UMAR), 'nobody gets a copy of a case about themselves');
    await refused(copy('TEAM', -20), 'this route has no copy of this kind');
    await refused(copy('STAR', STAR, nobody.id), 'this route has no copy of this kind');
    await refused(
      `INSERT INTO "feedback_events" ("id", "case_id", "seq", "kind", "text", "actor_id", "actor_name", "occurred_on", "occurred_at") VALUES ('${randomUUID()}', '${id}', 1, 'PUBLIC_REPLY', 'No', ${UMAR}, 'Umar', now(), now())`,
      'nobody acts on a case about themselves',
    );
    expect(await prisma.feedbackCopy.count()).toBe(0);
  });

  it('refuses the sender or a time of day in an anonymous case', async () => {
    await sent();
    const { id } = await sent({}, null);

    await refused(`UPDATE "feedback_cases" SET "submitted_at" = now() WHERE "id" = '${id}'`, 'feedback_cases_anonymous_check');
    await refused(`UPDATE "feedback_cases" SET "sender_id" = (SELECT "id" FROM "feedback_senders") WHERE "id" = '${id}'`, 'a feedback case keeps its kind, country, route, subjects and sender');
    await refused(
      `INSERT INTO "feedback_events" ("id", "case_id", "seq", "kind", "text", "occurred_on", "occurred_at") VALUES ('${randomUUID()}', '${id}', 1, 'SENDER_ADDITION', 'More', now(), now())`,
      'only an anonymous sender acts without a time',
    );
  });

  it('refuses to open a closed case again', async () => {
    const { reference } = await sent();
    await store.move(BEK, reference, 'DECLINED', 'Not ours');

    await refused(`UPDATE "feedback_cases" SET "status" = 'SEEN', "closed_on" = NULL`, 'a closed feedback case stays closed');
  });

  it.each([`"route" = 'star'`, `"subject_ids" = '{7999}'`, `"subject_unresolved" = true`, `"subject_country" = 'UK'`, `"subject_names" = '{Other}'`])('refuses to change a case to %s', async (change) => {
    await sent();

    await refused(`UPDATE "feedback_cases" SET ${change}`, 'a feedback case keeps its kind, country, route, subjects and sender');
  });

  it('refuses a case about an unresolved person on any route but UzSU Global', async () => {
    const insert = (route: string) =>
      `INSERT INTO "feedback_cases" ("id", "reference", "access_key_hash", "anonymous", "kind", "country", "route", "global_only", "subject_ids", "subject_unresolved", "body", "submitted_on")
       VALUES ('${randomUUID()}', 'UZ-0000', '${'0'.repeat(64)}', true, 'PERSON', 'DE', '${route}', false, '{${UMAR}}', true, 'Late again', now())`;

    for (const route of ['confidential', 'star', 'about_global']) await refused(insert(route), 'feedback_cases_unresolved_check');
    expect(await prisma.$executeRawUnsafe(insert('global'))).toBe(1);
  });

  it('tells no text and no name of a row it refuses', async () => {
    const error: unknown = await store.create(draft(), { ...SENDER, telegramId: -5 }, READERS).catch((reason: unknown) => reason);

    expect(error).toMatchObject({ name: 'FeedbackStoreError', code: '23514' });
    expect(inspect(error, { depth: 9 })).not.toMatch(/Nodira|nodira|meeting/);
  });
});

it('an anonymous case keeps neither its key nor the time of what its sender does', async () => {
  const anonymous = await sent({}, null);
  const key = anonymous.key!;
  await store.reply(BEK, anonymous.reference, 'Which meeting?');
  await store.note(BEK, anonymous.reference, 'Ask the team');
  expect(await store.addDetails({ key: key.toLowerCase() }, 'The one on Monday')).toMatchObject({ state: 'done' });
  expect(await store.withdraw({ key })).toMatchObject({ case: { submittedAt: null, events: [{ text: 'Which meeting?' }, { text: 'The one on Monday', at: null }, { kind: 'WITHDRAWN', at: null }] } });

  const rows = await dump();
  expect(rows).toContain('The one on Monday');
  for (const written of [key, key.replaceAll('-', '')]) expect(rows).not.toContain(written);
});

it('a named sender is told of a new status and a reply, not of a note and not by whom', async () => {
  const { reference } = await sent();
  await store.move(BEK, reference, 'IN_PROGRESS', null);
  await store.note(BEK, reference, 'Ask the team');
  await store.reply(OWNER, reference, 'Which meeting?');

  const pushes = await store.pushes();

  expect(pushes).toMatchObject([{ telegramId: SENDER.telegramId, reference, events: [{ kind: 'STATUS_CHANGE', to: 'IN_PROGRESS' }, { kind: 'PUBLIC_REPLY', text: 'Which meeting?' }] }]);
  expect(JSON.stringify(pushes)).not.toMatch(/Bek|Olim|7001|7003/);
});

it('a detail added while the card is on its way still reaches its readers', async () => {
  const { id, reference } = await sent({ kind: 'IDEA', subjects: [] });
  const [card] = await owedTo(id);
  await store.addDetails({ telegramId: SENDER.telegramId, reference }, 'It was on Monday');
  await store.delivered(card!.copy.id, 1, card!.seq);

  expect(await owedTo(id)).toMatchObject([{ copy: { kind: 'TEAM', chatId: -20, messageId: 1 }, refresh: true, notices: [{ event: { text: 'It was on Monday' } }] }]);
});

it('a case takes ten details on one Berlin day', async () => {
  const { reference } = await sent();
  const add = (text: string) => store.addDetails({ telegramId: SENDER.telegramId, reference }, text);
  for (let count = 1; count < 10; count += 1) await add(`More ${count}`);
  expect(await add('More 10')).toMatchObject({ state: 'done' });
  expect(await add('More 11')).toEqual({ state: 'limit' });
  now = new Date('2026-12-23T23:00:00.000Z');
  expect(await add('More 11')).toMatchObject({ state: 'done' });
});

it('details sent twice are stored, told and counted once, until a reader answered or the day is over', async () => {
  const { id, reference } = await sent();
  await deliverAll(id);
  const add = (text: string) => store.addDetails({ telegramId: SENDER.telegramId, reference }, text);
  const texts = async () => (await prisma.feedbackEvent.findMany({ orderBy: { seq: 'asc' } })).map((event) => event.text);
  for (let count = 1; count < 10; count += 1) await add(`More ${count}`);
  const notices = await prisma.feedbackNotice.count();
  // The sender learns nothing of the note.
  await store.note(BEK, reference, 'Asked Umar');
  expect(await add(' More 9 ')).toMatchObject({ state: 'done', case: { reference, events: Array.from({ length: 9 }, (_, index) => ({ text: `More ${index + 1}` })) } });
  expect(await prisma.feedbackNotice.count()).toBe(notices);
  expect(await add('More 1')).toMatchObject({ state: 'done' });
  expect(await add('More 1')).toMatchObject({ state: 'done' });
  expect((await texts()).slice(8)).toEqual(['More 9', 'Asked Umar', 'More 1']);

  now = new Date('2026-12-24T10:00:00.000Z');
  await add('More 1');
  await store.reply(BEK, reference, 'Is there more?');
  await add('More 1');
  expect((await texts()).slice(10)).toEqual(['More 1', 'More 1', 'Is there more?', 'More 1']);
});

describe('two at once', () => {
  it('close a case once', async () => {
    const { reference } = await sent();

    const results = await Promise.all([store.move(OWNER, reference, 'IMPLEMENTED', 'Settled'), store.move(BEK, reference, 'DECLINED', 'Not ours')]);

    expect(results.map((result) => result.state).sort()).toEqual(['closed', 'done']);
    expect(await prisma.feedbackEvent.count()).toBe(1);
  });

  it('either close a case or withdraw it', async () => {
    const { reference } = await sent();

    const results = await Promise.all([store.withdraw({ telegramId: SENDER.telegramId, reference }), store.move(BEK, reference, 'DECLINED', 'Not ours')]);

    expect(results.map((result) => result.state).sort()).toEqual(['closed', 'done']);
    expect(await prisma.feedbackEvent.count()).toBe(1);
  });
});

it('a case goes 12 months after it was closed, with its sender, events, copies and notices', async () => {
  const { id, reference } = await sent();
  await deliverAll(id);
  await store.addDetails({ telegramId: SENDER.telegramId, reference }, 'It was on Monday');
  await store.move(BEK, reference, 'IMPLEMENTED', 'Settled');
  const open = await sent({ kind: 'IDEA', subjects: [], body: 'A shared calendar' });
  expect(await prisma.feedbackNotice.count()).toBe(2);

  now = new Date('2027-12-22T12:00:00.000Z');
  expect(await store.purge()).toBe(0);
  now = new Date('2027-12-23T12:00:00.000Z');
  expect(await store.purge()).toBe(1);

  expect(await prisma.feedbackCase.findMany({ select: { id: true } })).toEqual([{ id: open.id }]);
  expect([await prisma.feedbackSender.count(), await prisma.feedbackEvent.count(), await prisma.feedbackCopy.count(), await prisma.feedbackNotice.count()]).toEqual([1, 0, 0, 0]);
});
