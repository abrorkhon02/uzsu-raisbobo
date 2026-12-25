import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { formatToasterResult, runToasterImport, type ToasterImportResult } from '../../src/cli/importToaster';
import { PrismaCaseStore } from '../../src/feedback/caseStore';
import type { Circles } from '../../src/feedback/routes';
import { testPrisma, truncateAll } from '../helpers/harness';

const prisma = testPrisma();
const folder = mkdtempSync(join(tmpdir(), 'toaster-'));

/** One reader for each place a case can go to. */
const GLOBAL = 7001;
const STAR = 7002;
const CLOSED = 7003;
const TEAM = 7004;
const circles: Circles = {
  global: [GLOBAL],
  aboutGlobal: { DE: [], UK: [], Global: [] },
  globalOnlyAbout: [],
  starChamber: { place: { kind: 'STAR', chatId: -10, topicId: 1 }, members: new Set([STAR]) },
  countries: {
    DE: { team: { place: { kind: 'TEAM', chatId: -20, topicId: 2 }, members: new Set([TEAM]) }, confidential: { place: { kind: 'CONFIDENTIAL', chatId: -21, topicId: 3 }, members: new Set([CLOSED]) } },
    UK: { team: { place: { kind: 'TEAM', chatId: -30, topicId: 4 }, members: new Set() }, confidential: null },
  },
};
const store = new PrismaCaseStore(prisma, () => Promise.resolve(circles), () => new Date('2026-12-24T20:00:00.000Z'));

const NODIRA = 7705550123;
const KEY = 'A7K2-M9QX-4T8B-R3WC';
const digest = (text: string): string => createHash('sha256').update(text).digest('hex');
const [IDEA, CONCERN, COMPLAINT, PRAISE] = Array.from({ length: 4 }, () => randomUUID()) as [string, string, string, string];
const [NODIRA_1, NODIRA_2, BAHOR] = Array.from({ length: 3 }, () => randomUUID()) as [string, string, string];

type Row = Record<string, unknown>;
const caseRow = (over: Row): Row => ({
  access_key_hash: digest(String(over.id)),
  anonymous: false,
  department: null,
  region: null,
  sentiment: null,
  solution: null,
  submitted_on: '2026-10-05',
  submitted_at: '2026-10-05T14:30:00.125+02:00',
  closed_on: null,
  event_seq: 0,
  submitter_id: null,
  ...over,
});
const eventRow = (caseId: string, seq: number, over: Row): Row => ({
  id: randomUUID(),
  case_id: caseId,
  seq,
  text: null,
  from_status: null,
  to_status: null,
  actor_reviewer_id: null,
  actor_name: null,
  occurred_on: '2026-10-06',
  occurred_at: '2026-10-06T09:00:00+00:00',
  ...over,
});
const byBek = { actor_reviewer_id: '7003', actor_name: 'Bek' };

/** An export with four invented cases, built anew for each test. */
const toasterExport = (): { cases: Row[]; submitters: Row[]; events: Row[] } => ({
  cases: [
    caseRow({ id: IDEA, reference: 'UZ-AAA1', type: 'IDEA', route_key: 'team', status: 'SEEN', body: 'The picnic had no tea', solution: 'Bring two samovars', department: 'OPERATIONS', region: 'Berlin', event_seq: 1, submitter_id: NODIRA_1 }),
    caseRow({ id: CONCERN, reference: 'UZ-BBB2', type: 'COMPLIANCE', route_key: 'global', status: 'RECEIVED', body: 'The raffle was not drawn', access_key_hash: digest('A7K2M9QX4T8BR3WC'), anonymous: true, submitted_at: null, event_seq: 1 }),
    caseRow({ id: COMPLAINT, reference: 'UZ-CCC3', type: 'PERSON', route_key: 'sensitive', status: 'DECLINED', body: 'The choir was too loud', closed_on: '2026-10-08', event_seq: 3, submitter_id: BAHOR }),
    caseRow({ id: PRAISE, reference: 'UZ-DDD4', type: 'FEEDBACK', route_key: 'team', status: 'WITHDRAWN', body: 'The plov was good', sentiment: 'POSITIVE', department: 'GENERAL', submitted_at: '2026-10-07T08:00:00Z', closed_on: '2026-10-08', event_seq: 1, submitter_id: NODIRA_2 }),
  ],
  submitters: [
    { id: NODIRA_1, telegram_user_id: String(NODIRA), chat_id: String(NODIRA), username: 'nodira_test', display_name: 'Nodira Testova' },
    { id: NODIRA_2, telegram_user_id: NODIRA, chat_id: NODIRA, username: 'nodira_test', display_name: 'Nodira Testova' },
    { id: BAHOR, telegram_user_id: 7705550124, chat_id: 7705550124, username: null, display_name: 'Bahor Testova' },
  ],
  events: [
    eventRow(IDEA, 1, { kind: 'STATUS_CHANGE', from_status: 'RECEIVED', to_status: 'SEEN', actor_reviewer_id: 7004, actor_name: 'Temur' }),
    eventRow(CONCERN, 1, { kind: 'SUBMITTER_ADDITION', text: 'Nor the week after', occurred_at: null }),
    eventRow(COMPLAINT, 1, { kind: 'PUBLIC_REPLY', text: 'We are asking the choir', ...byBek }),
    eventRow(COMPLAINT, 2, { kind: 'INTERNAL_NOTE', text: 'It was the neighbours', ...byBek }),
    eventRow(COMPLAINT, 3, { kind: 'STATUS_CHANGE', from_status: 'RECEIVED', to_status: 'DECLINED', text: 'It was another choir', ...byBek }),
    eventRow(PRAISE, 1, { kind: 'WITHDRAWN', from_status: 'RECEIVED', to_status: 'WITHDRAWN' }),
  ],
});

function run(content: unknown, apply: boolean): Promise<ToasterImportResult> {
  const file = join(folder, 'export.json');
  writeFileSync(file, JSON.stringify(content));
  return runToasterImport({ file, apply, env: { DATABASE_URL: process.env.TEST_DATABASE_URL } });
}
const rows = async (): Promise<unknown[]> => [
  await prisma.feedbackCase.findMany({ orderBy: { reference: 'asc' } }),
  await prisma.feedbackSender.findMany({ orderBy: { id: 'asc' } }),
  await prisma.feedbackEvent.findMany({ orderBy: { id: 'asc' } }),
  await prisma.feedbackCopy.findMany({ orderBy: { id: 'asc' } }),
];
const NOTHING = [[], [], [], []];

beforeEach(() => truncateAll(prisma));
afterAll(async () => {
  rmSync(folder, { recursive: true });
  await prisma.$disconnect();
});

it('the cases of the Toaster are read, answered and delivered as cases of Rais, by the people who had them before', async () => {
  await run(toasterExport(), true);

  // The old key opens the anonymous case, which has no sender and no time.
  expect(await store.ofSender({ key: KEY })).toMatchObject({
    state: 'done',
    case: { reference: 'UZ-BBB2', anonymous: true, kind: 'COMPLIANCE', country: 'DE', body: 'The raffle was not drawn', submittedOn: '2026-10-05', submittedAt: null, events: [{ kind: 'SENDER_ADDITION', text: 'Nor the week after', on: '2026-10-06', at: null }] },
  });
  expect(await store.open(GLOBAL, 'UZ-BBB2')).toMatchObject({ state: 'done', case: { route: 'global', sender: null, subjects: [], subjectNames: [] } });

  // Named senders see their own, with what Rais has no field for below the text, and never a note.
  expect(await store.casesOf(NODIRA)).toMatchObject([
    { reference: 'UZ-DDD4', status: 'WITHDRAWN', body: 'The plov was good\n\nDepartment: Leadership and general\nSentiment: positive' },
    { reference: 'UZ-AAA1', status: 'SEEN', body: 'The picnic had no tea\n\nProposed solution: Bring two samovars\nDepartment: Events and regions\nRegion: Berlin', submittedAt: new Date('2026-10-05T12:30:00.125Z') },
  ]);
  const complaint = await store.ofSender({ telegramId: 7705550124, reference: 'UZ-CCC3' });
  expect(complaint).toMatchObject({ state: 'done', case: { status: 'DECLINED', closedOn: '2026-10-08', body: 'The choir was too loud' } });
  expect(complaint.state === 'done' && complaint.case.events.map(({ text }) => text)).toEqual(['We are asking the choir', 'It was another choir']);
  expect(await store.open(CLOSED, 'UZ-CCC3')).toMatchObject({
    case: { sender: { telegramId: 7705550124, username: null, displayName: 'Bahor Testova' }, events: [{}, { kind: 'INTERNAL_NOTE', text: 'It was the neighbours', actor: { telegramId: 7003, name: 'Bek' } }, {}] },
  });
  expect(await prisma.feedbackCase.findMany({ select: { reference: true, accessKeyHash: true, globalOnly: true }, orderBy: { reference: 'asc' } })).toEqual([
    { reference: 'UZ-AAA1', accessKeyHash: null, globalOnly: false },
    { reference: 'UZ-BBB2', accessKeyHash: digest('A7K2M9QX4T8BR3WC'), globalOnly: true },
    { reference: 'UZ-CCC3', accessKeyHash: null, globalOnly: false },
    { reference: 'UZ-DDD4', accessKeyHash: null, globalOnly: false },
  ]);

  const readersOf = async (reference: string): Promise<number[]> => {
    const looks = await Promise.all([GLOBAL, STAR, CLOSED, TEAM].map(async (person) => ({ person, state: (await store.open(person, reference)).state })));
    return looks.filter(({ state }) => state === 'done').map(({ person }) => person);
  };
  expect(await readersOf('UZ-AAA1')).toEqual([TEAM]);
  expect(await readersOf('UZ-BBB2')).toEqual([GLOBAL]);
  expect(await readersOf('UZ-CCC3')).toEqual([CLOSED]);

  // The open cases owe their cards, the closed ones nothing, and no sender is told anything.
  expect((await store.casesToDeliver()).sort()).toEqual([IDEA, CONCERN].sort());
  const cards = async (id: string) => {
    const deliveries = await store.deliveriesOf(id);
    return deliveries.state === 'ok' ? deliveries.owed.map(({ copy, notices }) => [copy.kind, copy.chatId, notices.length]) : deliveries.state;
  };
  expect(await cards(IDEA)).toEqual([['TEAM', -20, 0]]);
  expect(await cards(CONCERN)).toEqual([['PRIVATE', GLOBAL, 0]]);
  expect(await store.pushes()).toEqual([]);

  // The next step of a reader follows the imported events.
  expect(await store.move({ telegramId: TEAM, name: 'Temur' }, 'UZ-AAA1', 'IN_PROGRESS', null)).toMatchObject({ state: 'done', case: { events: [{ seq: 1 }, { seq: 2, to: 'IN_PROGRESS' }] } });
});

it('a dry run writes nothing and counts what the apply then writes, and another apply changes nothing, also of a case that has moved on', async () => {
  const counts = { present: 0, cases: 4, open: 2, closed: 2, team: 2, confidential: 1, global: 1, anonymous: 1, senders: 3, events: 6 };
  const dry = await run(toasterExport(), false);
  expect(dry).toEqual({ applied: false, ...counts });
  expect(formatToasterResult(dry)).toBe(
    'dry run (nothing written; pass --apply to write)\nfeedback already here, left unchanged: 0\nnew feedback: 4 (open: 2, closed: 2, anonymous: 1)\nroutes of the new feedback: team 2, confidential 1, global 1\nnew senders: 3\nnew events: 6\n',
  );
  expect(await rows()).toEqual(NOTHING);

  expect(await run(toasterExport(), true)).toEqual({ applied: true, ...counts });
  await store.deliveriesOf(IDEA);
  await store.move({ telegramId: TEAM, name: 'Temur' }, 'UZ-AAA1', 'IMPLEMENTED', 'There is tea now');
  const before = await rows();

  expect(await run(toasterExport(), true)).toEqual({ applied: true, present: 4, cases: 0, open: 0, closed: 0, team: 0, confidential: 0, global: 0, anonymous: 0, senders: 0, events: 0 });
  expect(await rows()).toEqual(before);
});

describe('the whole export is refused, without a value of it in the message,', () => {
  it('when one case is longer than 1200 characters with what goes below its text', async () => {
    const content = toasterExport();
    // "\n\nDepartment: Leadership and general\nSentiment: positive" takes 56.
    content.cases[3]!.body = 'x'.repeat(1145);
    await expect(run(content, true)).rejects.toThrow(/^the export is refused: cases\.3\.body is longer than 1200 characters with what goes below it$/);
    expect(await rows()).toEqual(NOTHING);

    content.cases[3]!.body = 'x'.repeat(1144);
    expect(await run(content, true)).toMatchObject({ cases: 4 });
  });

  it('when one value is not known', async () => {
    const content = toasterExport();
    content.cases[3]!.department = 'CATERING';
    await expect(run(content, true)).rejects.toThrow(/^the export is refused: cases\.3\.department invalid_value$/);
    expect(await rows()).toEqual(NOTHING);
  });

  it('when an anonymous case comes with its sender or a time', async () => {
    const content = toasterExport();
    Object.assign(content.cases[3]!, { anonymous: true });
    Object.assign(content.events[1]!, { occurred_at: '2026-10-06T09:00:00Z' });
    await expect(run(content, true)).rejects.toThrow(
      /^the export is refused: cases\.3\.submitter_id does not fit anonymous; cases\.3\.submitted_at does not fit anonymous; events\.1\.occurred_at does not fit who acted; events\.5\.occurred_at does not fit who acted$/,
    );
    expect(await rows()).toEqual(NOTHING);
  });
});

it('an apply that fails at its last rows leaves none of the others', async () => {
  await run(toasterExport(), true);
  const [event] = await prisma.feedbackEvent.findMany({ where: { caseId: CONCERN } });
  await prisma.feedbackCase.deleteMany({ where: { id: { not: CONCERN } } });
  await prisma.feedbackSender.deleteMany();
  const before = await rows();

  const content = toasterExport();
  content.cases.splice(1, 1);
  content.events.splice(1, 1);
  content.events[0]!.id = event!.id;
  await expect(run(content, true)).rejects.toMatchObject({ code: 'P2002' });
  expect(await rows()).toEqual(before);
});
