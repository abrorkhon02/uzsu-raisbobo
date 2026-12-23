import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaCaseStore } from '../../src/feedback/caseStore';
import { DailyLimit } from '../../src/feedback/dailyLimit';
import type { Circles, Subject } from '../../src/feedback/routes';
import type { Delivery, NewCase, Reader } from '../../src/feedback/types';
import { testPrisma, truncateAll } from '../helpers/harness';

const prisma = testPrisma();
const OWNER: Reader = { telegramId: 7001, name: 'Olim' };
const SHIRIN: Reader = { telegramId: 7002, name: 'Shirin' };
const BEK: Reader = { telegramId: 7003, name: 'Bek' };
const UMAR = 7004;
const SENDER = { telegramId: 7705550123, username: 'nodira_test', displayName: 'Nodira Testova' };
const STAR = -10;
const DE_CLOSED = -21;

let now: Date;
/** The members of each group, null for one that cannot be read. */
let members: Record<'star' | 'team' | 'closed', number[] | null>;

const circleOf = (kind: 'TEAM' | 'CONFIDENTIAL' | 'STAR', chatId: number, of: number[] | null) => ({ place: { kind, chatId, topicId: 3 }, members: of === null ? null : new Set(of) });
const circles = (): Promise<Circles> =>
  Promise.resolve({
    global: [OWNER.telegramId],
    aboutGlobal: [],
    globalOnlyAbout: [],
    starChamber: circleOf('STAR', STAR, members.star),
    countries: {
      DE: { team: circleOf('TEAM', -20, members.team), confidential: circleOf('CONFIDENTIAL', DE_CLOSED, members.closed) },
      UK: { team: circleOf('TEAM', -30, []), confidential: null },
    },
  });
const store = new PrismaCaseStore(prisma, circles, () => now);

const about = (telegramId: number): Subject => ({ telegramId, registerId: null, country: 'DE' });
const draft = (over: Partial<NewCase> = {}): NewCase => ({ kind: 'PERSON', country: 'DE', subjects: [about(UMAR)], globalOnly: false, body: 'The meeting ran over', ...over });

async function sent(over: Partial<NewCase> = {}, sender: typeof SENDER | null = SENDER): Promise<{ id: string; reference: string; key: string | null }> {
  const result = await store.create(draft(over), sender);
  if (result.state !== 'sent') throw new Error(`the case was not sent: ${result.state}`);
  return result;
}
/** Sends every card the case is owed, as message 1, 2 and so on. */
async function deliverAll(id: string): Promise<Delivery[]> {
  const owed = await store.deliveriesOf(id);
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
  members = { star: [OWNER.telegramId, SHIRIN.telegramId], team: [OWNER.telegramId], closed: [OWNER.telegramId, BEK.telegramId] };
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe('a person the case is about', () => {
  it('cannot open it, list it or act on it, also when added to the readers after it was sent', async () => {
    const { reference } = await sent();
    members.closed!.push(UMAR);
    const umar = { telegramId: UMAR, name: 'Umar' };

    expect(await store.open(UMAR, reference)).toEqual({ state: 'not_found' });
    expect(await store.openCases('confidential', { readerId: UMAR })).toEqual([]);
    expect(await store.openCases('confidential', { chatId: DE_CLOSED })).toEqual([]);
    expect(await store.move(umar, reference, 'DECLINED', 'Not true')).toEqual({ state: 'not_found' });
    expect(await store.reply(umar, reference, 'Who wrote this?')).toEqual({ state: 'not_found' });
    expect(await store.note(umar, reference, 'Seen')).toEqual({ state: 'not_found' });
    expect(await store.open(UMAR, 'UZ-0000')).toEqual({ state: 'not_found' });

    expect(await store.open(BEK.telegramId, reference)).toMatchObject({ state: 'done', case: { status: 'RECEIVED', events: [] } });
    expect(await store.openCases('confidential', { readerId: BEK.telegramId })).toMatchObject([{ reference }]);
  });

  it('gets no later message about it in a group they joined; the other readers get it in private', async () => {
    const { id, reference } = await sent();
    expect(places(await deliverAll(id))).toEqual([['CONFIDENTIAL', DE_CLOSED], ['STAR', STAR]]);

    members.closed!.push(UMAR);
    await store.move(BEK, reference, 'SEEN', null);

    expect(places(await store.deliveriesOf(id))).toEqual([['PRIVATE', BEK.telegramId], ['STAR', STAR]]);
  });
});

it('a group that cannot be read gets its card once it can; until then only UzSU Global has one', async () => {
  const { id } = await sent();
  members.team = null;
  expect(places(await deliverAll(id))).toEqual([['PRIVATE', OWNER.telegramId]]);

  members.team = [OWNER.telegramId];
  expect(await store.casesToDeliver()).toEqual([id]);
  expect(places(await deliverAll(id))).toEqual([['CONFIDENTIAL', DE_CLOSED], ['STAR', STAR]]);
  expect(await store.casesToDeliver()).toEqual([]);
});

describe('the database', () => {
  const refused = async (sql: string, reason: string) => expect(prisma.$executeRawUnsafe(sql)).rejects.toThrow(reason);

  it('refuses a copy for a subject, an act by one, and a leadership copy of a case about a person', async () => {
    const { id } = await sent();
    const copy = (kind: string, chat: number) => `INSERT INTO "feedback_copies" ("id", "case_id", "kind", "chat_id") VALUES ('${randomUUID()}', '${id}', '${kind}', ${chat})`;

    await refused(copy('PRIVATE', UMAR), 'nobody gets a copy of a case about themselves');
    await refused(copy('TEAM', -20), 'this route has no copy of this kind');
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

  it('refuses another route, and another set of subjects', async () => {
    const { id } = await sent();

    await refused(`UPDATE "feedback_cases" SET "route" = 'star'`, 'a feedback case keeps its kind, country, route, subjects and sender');
    await refused(`UPDATE "feedback_subjects" SET "telegram_id" = 7999`, 'a feedback case keeps its subjects');
    await refused(`DELETE FROM "feedback_subjects"`, 'a feedback case keeps its subjects');
    await refused(`INSERT INTO "feedback_subjects" ("id", "case_id", "telegram_id") VALUES ('${randomUUID()}', '${id}', 7999)`, 'a feedback case keeps the subjects it was created with');
  });

  it('tells no text and no name of a row it refuses', async () => {
    const error: unknown = await store.create(draft(), { ...SENDER, telegramId: -5 }).catch((reason: unknown) => reason);

    expect(error).toMatchObject({ name: 'FeedbackStoreError', code: '23514' });
    expect(inspect(error, { depth: 9 })).not.toMatch(/Nodira|nodira|meeting/);
  });
});

it('an anonymous case leaves nothing of its sender in any table, whatever the sender does', async () => {
  const id = String(SENDER.telegramId);
  const { reference } = await sent();
  expect(await dump()).toContain(id);
  await truncateAll(prisma);

  new DailyLimit(5, () => now).take(SENDER.telegramId);
  const anonymous = await sent({}, null);
  const key = anonymous.key!;
  await store.reply(BEK, anonymous.reference, 'Which meeting?');
  await store.note(BEK, anonymous.reference, 'Ask the team');
  expect(await store.addDetails({ key: key.toLowerCase() }, 'The one on Monday')).toMatchObject({ state: 'done' });
  expect(await store.withdraw({ key })).toMatchObject({ case: { submittedAt: null, events: [{ text: 'Which meeting?' }, { text: 'The one on Monday', at: null }, { kind: 'WITHDRAWN', at: null }] } });

  const rows = await dump();
  expect(rows).toContain('The one on Monday');
  for (const trace of [id, SENDER.username, SENDER.displayName, key, key.replaceAll('-', '')]) expect(rows).not.toContain(trace);
  expect(await store.casesOf(SENDER.telegramId)).toEqual([]);
  expect(await store.ofSender({ telegramId: SENDER.telegramId, reference })).toEqual({ state: 'not_found' });
  expect(await store.pushes()).toEqual([]);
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
  const [card] = await store.deliveriesOf(id);
  await store.addDetails({ telegramId: SENDER.telegramId, reference }, 'It was on Monday');
  await store.delivered(card!.copy.id, 1, card!.seq);

  expect(await store.deliveriesOf(id)).toMatchObject([{ copy: { kind: 'TEAM', chatId: -20, messageId: 1 }, refresh: true, notices: [{ event: { text: 'It was on Monday' } }] }]);
});

it('a case takes ten details on one Berlin day', async () => {
  const { reference } = await sent();
  const add = () => store.addDetails({ telegramId: SENDER.telegramId, reference }, 'More');
  for (let count = 0; count < 9; count += 1) await add();
  expect(await add()).toMatchObject({ state: 'done' });
  expect(await add()).toEqual({ state: 'limit' });
  now = new Date('2026-12-23T23:00:00.000Z');
  expect(await add()).toMatchObject({ state: 'done' });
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

it('a case goes 12 months after it was closed, with its sender, subjects, events, copies and notices', async () => {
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
  expect([await prisma.feedbackSender.count(), await prisma.feedbackSubject.count(), await prisma.feedbackEvent.count(), await prisma.feedbackCopy.count(), await prisma.feedbackNotice.count()]).toEqual([1, 0, 0, 0, 0]);
});
