import { randomUUID } from 'node:crypto';
import { Prisma, type FeedbackEvent, type PrismaClient } from '@prisma/client';
import { addDays, berlinDate, type Clock } from '../clock';
import { daysBetween } from '../reminders/dates';
import { codeOf } from './errorCode';
import { hashKey, newKey, newReference } from './keys';
import { commonCountry, routeOf, routingNow, type CaseCountry, type CaseFacts, type CaseKind, type Circles, type Readers, type Route, type Routing, type Subject } from './routes';
import { actionsOf, FORWARD, isClosed } from './steps';
import {
  DETAILS_PER_DAY,
  NAME_MAX,
  READER_TEXT_MAX,
  REMIND_AFTER_DAYS,
  SENDER_TEXT_MAX,
  type Board,
  type CaseEvent,
  type CaseStatus,
  type CaseStore,
  type CaseSummary,
  type ClosedStatus,
  type Copy,
  type CopyKind,
  type CreateResult,
  type Deliveries,
  type EventKind,
  type NewCase,
  type Push,
  type Reader,
  type ReaderAction,
  type ReaderCase,
  type ReaderEvent,
  type ReaderResult,
  type ReaderStatus,
  type Reminder,
  type Sender,
  type SenderCase,
  type SenderEventKind,
  type SenderProof,
  type SenderResult,
  type TextProblem,
} from './types';

type Tx = Prisma.TransactionClient;

const FULL = { sender: true, events: { orderBy: { seq: 'asc' } } } satisfies Prisma.FeedbackCaseInclude;
type CaseRow = Prisma.FeedbackCaseGetPayload<{ include: typeof FULL }>;
type SummaryRow = Omit<CaseRow, 'sender' | 'events'>;

const OPEN_STATUSES = (Object.keys(FORWARD) as CaseStatus[]).filter((status) => !isClosed(status));
const SENDER_EVENTS: readonly string[] = ['SENDER_ADDITION', 'WITHDRAWN'] satisfies SenderEventKind[];
const REFERENCE_TRIES = 20;
/** Days the board counts closed cases for, today included. */
const CLOSED_DAYS = 30;

/**
 * A failed call of the store. The error of the database stays behind, since it can quote the whole row, the text and the
 * sender included.
 */
export class FeedbackStoreError extends Error {
  constructor(readonly code: string) {
    super(`the feedback store failed: ${code}`);
    this.name = 'FeedbackStoreError';
  }
}

/** The cases in Postgres. Every change of a case holds the lock of its row. */
export class PrismaCaseStore implements CaseStore {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly circles: () => Promise<Circles>,
    private readonly clock: Clock,
  ) {}

  async create(draft: NewCase, sender: Sender | null, shown: readonly number[]): Promise<CreateResult> {
    const body = readText(draft.body, SENDER_TEXT_MAX);
    if (typeof body !== 'string') return body;
    const { kind, country, globalOnly, subjects, subjectNames } = draft;
    const routing = routeOf(draft, await this.circles());
    if (routing.state === 'no_reader') return routing;
    if (routing.readers.some((reader) => !shown.includes(reader))) return { state: 'readers_changed', routing };
    const now = this.clock();
    const key = sender === null ? newKey() : null;
    return this.transaction(async (tx) => {
      const id = randomUUID();
      const senderId = sender === null ? null : randomUUID();
      if (sender !== null) await tx.feedbackSender.create({ data: { id: senderId!, telegramId: BigInt(sender.telegramId), username: sender.username, displayName: sender.displayName } });
      const data = {
        id,
        accessKeyHash: key === null ? null : hashKey(key),
        anonymous: sender === null,
        kind,
        country,
        route: routing.route,
        globalOnly,
        subjectIds: [...new Set(subjects.flatMap(({ telegramId }) => telegramId ?? []))].map(BigInt),
        subjectUnresolved: subjects.some(({ telegramId }) => telegramId === null),
        subjectCountry: commonCountry(subjects),
        subjectNames: subjectNames.map((name) => [...name.replaceAll('\0', '')].slice(0, NAME_MAX).join('')),
        body,
        submittedOn: today(now),
        submittedAt: sender === null ? null : now,
        senderId,
      };
      for (let tries = 0; tries < REFERENCE_TRIES; tries += 1) {
        const reference = newReference();
        const { count } = await tx.feedbackCase.createMany({ data: [{ ...data, reference }], skipDuplicates: true });
        if (count > 0) return { state: 'sent', id, reference, key };
      }
      throw new FeedbackStoreError('no_free_reference');
    });
  }

  ofSender(proof: SenderProof): Promise<SenderResult> {
    return this.asSender<never>(proof, (_tx, row) => ({ state: 'done', case: toSenderCase(row) }));
  }

  async casesOf(telegramId: number): Promise<CaseSummary[]> {
    const rows = await this.transaction((tx) =>
      tx.feedbackCase.findMany({ where: { anonymous: false, sender: { telegramId: BigInt(telegramId) } }, orderBy: [{ submittedAt: 'desc' }, { reference: 'asc' }] }),
    );
    return rows.map(toSummary);
  }

  async addDetails(proof: SenderProof, text: string): Promise<SenderResult<TextProblem | 'closed' | 'limit'>> {
    const details = readText(text, SENDER_TEXT_MAX);
    if (typeof details !== 'string') return details;
    return this.asSender<TextProblem | 'closed' | 'limit'>(proof, async (tx, row) => {
      const day = today(this.clock()).getTime();
      // Notes are passed over, so that nothing tells the sender there are any.
      const newest = row.events.findLast(({ kind }) => kind === 'SENDER_ADDITION' || kind === 'PUBLIC_REPLY');
      if (newest?.kind === 'SENDER_ADDITION' && newest.text === details && newest.occurredOn.getTime() === day) return { state: 'done', case: toSenderCase(row) };
      if (isClosed(statusOf(row))) return { state: 'closed' };
      if (row.events.filter((event) => event.kind === 'SENDER_ADDITION' && event.occurredOn.getTime() === day).length >= DETAILS_PER_DAY) return { state: 'limit' };
      return { state: 'done', case: toSenderCase(await this.append(tx, row, { kind: 'SENDER_ADDITION', text: details })) };
    });
  }

  withdraw(proof: SenderProof): Promise<SenderResult<'closed'>> {
    return this.asSender<'closed'>(proof, async (tx, row) =>
      isClosed(statusOf(row)) ? { state: 'closed' } : { state: 'done', case: toSenderCase(await this.append(tx, row, { kind: 'WITHDRAWN', text: null, to: 'WITHDRAWN' })) },
    );
  }

  open(readerId: number, reference: string): ReturnType<CaseStore['open']> {
    return this.asReader(readerId, reference, (_tx, row, { groups }) => ({ state: 'done', case: toReaderCase(row), groups: groups.map(({ chatId }) => chatId) }));
  }

  move(reader: Reader, reference: string, to: ReaderStatus, text: string | null): Promise<ReaderResult<TextProblem | 'closed' | 'not_forward'>> {
    return this.asReader<ReaderResult<TextProblem | 'closed' | 'not_forward'>>(reader.telegramId, reference, async (tx, row) => {
      if (isClosed(statusOf(row))) return { state: 'closed' };
      if (!FORWARD[statusOf(row)].includes(to)) return { state: 'not_forward' };
      const reason = isClosed(to) ? readText(text ?? '', READER_TEXT_MAX) : null;
      if (reason !== null && typeof reason !== 'string') return reason;
      return { state: 'done', case: toReaderCase(await this.append(tx, row, { kind: 'STATUS_CHANGE', text: reason, to, reader })) };
    });
  }

  reply(reader: Reader, reference: string, text: string): Promise<ReaderResult<TextProblem | 'closed'>> {
    return this.write(reader, reference, 'REPLY', text);
  }

  note(reader: Reader, reference: string, text: string): Promise<ReaderResult<TextProblem | 'closed'>> {
    return this.write(reader, reference, 'NOTE', text);
  }

  async boardOf(chatId: number): Promise<Board | null> {
    const circles = await this.circles();
    if (membersUnread(chatId, circles)) return null;
    const since = new Date(`${addDays(berlinDate(this.clock()), 1 - CLOSED_DAYS)}T00:00:00.000Z`);
    const card = { chatId: BigInt(chatId), messageId: { not: null } };
    const rows = await this.transaction((tx) =>
      tx.feedbackCase.findMany({
        where: { copies: { some: card }, OR: [{ status: { in: OPEN_STATUSES } }, { closedOn: { gte: since } }] },
        include: { ...FULL, copies: { where: card } },
        orderBy: [{ submittedOn: 'asc' }, { reference: 'asc' }],
      }),
    );
    const board: Board = { open: [], closed: { IMPLEMENTED: 0, DECLINED: 0, WITHDRAWN: 0 } };
    for (const row of rows.filter((found) => mayStandIn(chatId, routingOf(found, circles)))) {
      const status = statusOf(row);
      if (isClosed(status)) {
        board.closed[status as ClosedStatus] += 1;
        continue;
      }
      const { messageId, threadId } = row.copies[0]!;
      board.open.push({ reference: row.reference, kind: row.kind as CaseKind, status, submittedOn: isoDate(row.submittedOn), author: row.sender?.displayName ?? null, messageId: messageId!, threadId });
    }
    return board;
  }

  async storedKeys(hashes: readonly string[]): Promise<string[]> {
    const rows = await this.transaction((tx) => tx.feedbackCase.findMany({ where: { accessKeyHash: { in: [...hashes] } }, select: { accessKeyHash: true } }));
    return rows.flatMap((row) => row.accessKeyHash ?? []);
  }

  async isCard(chatId: number, messageId: number): Promise<boolean> {
    return (await this.transaction((tx) => tx.feedbackCopy.count({ where: { chatId: BigInt(chatId), messageId } }))) > 0;
  }

  async casesToDeliver(): Promise<string[]> {
    const owed = { OR: [{ deliveryPending: true, claimed: false }, { refreshPending: true }, { notices: { some: { deliveryPending: true } } }] };
    const rows = await this.transaction((tx) => tx.feedbackCase.findMany({ where: { OR: [{ deliveryPending: true }, { copies: { some: owed } }] }, select: { id: true } }));
    return rows.map((row) => row.id);
  }

  async deliveriesOf(caseId: string): Promise<Deliveries> {
    const circles = await this.circles();
    return this.transaction(async (tx) => {
      const row = await locked(tx, Prisma.sql`"id" = ${caseId}::uuid`);
      if (row === null) return { state: 'ok', owed: [] };
      const withdrawn = row.status === 'WITHDRAWN';
      if (withdrawn) {
        // Not done at the withdrawal: a card on its way at that moment must still find its copy, to be brought up to date.
        await tx.feedbackCopy.deleteMany({ where: { caseId, messageId: null } });
        await tx.feedbackCase.update({ where: { id: caseId }, data: { deliveryPending: false } });
      }
      const routing = routingOf(row, circles);
      if (routing.state === 'no_reader') return { ...routing, subjects: subjectsOf(row) };
      const read = () => tx.feedbackCopy.findMany({ where: { caseId }, include: { notices: { where: { deliveryPending: true }, orderBy: { event: { seq: 'asc' } } } }, orderBy: { id: 'asc' } });
      const isOwed = (copy: Awaited<ReturnType<typeof read>>[number]): boolean => (copy.deliveryPending && !copy.claimed) || copy.refreshPending || copy.notices.length > 0;
      if (!withdrawn && (row.deliveryPending || (await read()).some(isOwed))) {
        await tx.feedbackCopy.createMany({
          data: [
            ...routing.groups.map(({ kind, chatId }) => ({ id: randomUUID(), caseId, kind, chatId: BigInt(chatId) })),
            ...routing.people.map((person) => ({ id: randomUUID(), caseId, kind: 'PRIVATE', chatId: BigInt(person) })),
          ],
          skipDuplicates: true,
        });
        // A card that was not sent yet goes to the topic of the settings of now.
        for (const { kind, chatId, topicId } of routing.groups) {
          await tx.feedbackCopy.updateMany({ where: { caseId, kind, chatId: BigInt(chatId), messageId: null }, data: { threadId: topicId } });
        }
        // With the members of a group unknown the usual readers are still to come.
        if (row.deliveryPending && !routing.unread) await tx.feedbackCase.update({ where: { id: caseId }, data: { deliveryPending: false } });
      }
      const shown = toReaderCase(row);
      // A card that its place may not have now keeps what it is owed until it may.
      const owed = (await read())
        .filter((copy) => isOwed(copy) && mayHave(copy, routing))
        .map((copy) => ({
          copy: toCopy(copy),
          case: shown,
          readers: routing.readers,
          seq: row.eventSeq,
          refresh: copy.refreshPending,
          notices: copy.notices.map((notice) => ({ id: notice.id, event: shown.events.find((event) => event.id === notice.eventId)! })),
        }));
      return { state: 'ok', owed };
    });
  }

  async claim(copyId: string): Promise<boolean> {
    const { count } = await this.transaction((tx) => tx.feedbackCopy.updateMany({ where: { id: copyId, claimed: false, messageId: null }, data: { claimed: true } }));
    return count > 0;
  }

  async unclaim(copyId: string): Promise<void> {
    await this.transaction((tx) => tx.feedbackCopy.updateMany({ where: { id: copyId, messageId: null }, data: { claimed: false } }));
  }

  async delivered(copyId: string, messageId: number, seq: number): Promise<void> {
    await this.transaction(async (tx) => {
      const copy = await tx.feedbackCopy.findUnique({ where: { id: copyId }, select: { caseId: true } });
      const row = copy === null ? null : await locked(tx, Prisma.sql`"id" = ${copy.caseId}::uuid`);
      if (row === null) return;
      await tx.feedbackCopy.update({ where: { id: copyId }, data: { deliveryPending: false, claimed: true, messageId, refreshPending: row.eventSeq > seq } });
      // What the sender did while the first card was on its way is told under it.
      const missed = row.events.filter((event) => event.seq > seq && SENDER_EVENTS.includes(event.kind));
      await tx.feedbackNotice.createMany({ data: missed.map((event) => ({ id: randomUUID(), copyId, eventId: event.id })), skipDuplicates: true });
    });
  }

  async noticeDelivered(noticeId: string): Promise<void> {
    await this.transaction((tx) => tx.feedbackNotice.updateMany({ where: { id: noticeId }, data: { deliveryPending: false } }));
  }

  async waitingCards(): Promise<string[]> {
    const day = berlinDate(this.clock());
    const rows = await this.transaction((tx) =>
      tx.feedbackCase.findMany({
        where: { status: { in: OPEN_STATUSES }, submittedOn: { lte: new Date(`${addDays(day, -REMIND_AFTER_DAYS)}T00:00:00.000Z`) } },
        include: { ...FULL, copies: { where: { messageId: { not: null } } } },
        orderBy: [{ submittedOn: 'asc' }, { reference: 'asc' }],
      }),
    );
    return rows.flatMap((row) => row.copies.filter((copy) => isWaiting(row, copy, day)).map(({ id }) => id));
  }

  async takeReminder(copyId: string): Promise<Reminder | null> {
    const circles = await this.circles();
    return this.transaction(async (tx) => {
      const found = await tx.feedbackCopy.findUnique({ where: { id: copyId }, select: { caseId: true } });
      const row = found === null ? null : await locked(tx, Prisma.sql`"id" = ${found.caseId}::uuid`);
      if (row === null) return null;
      const copy = await tx.feedbackCopy.findUniqueOrThrow({ where: { id: copyId } });
      const day = berlinDate(this.clock());
      if (!isWaiting(row, copy, day) || !mayHave(copy, routingOf(row, circles))) return null;
      const { seq, on } = lastTouch(row);
      await tx.feedbackCopy.update({ where: { id: copyId }, data: { remindedSeq: seq } });
      return { copy: toCopy(copy), reference: row.reference, days: daysBetween(on, day) };
    });
  }

  async returnReminder(copyId: string): Promise<void> {
    await this.transaction((tx) => tx.feedbackCopy.updateMany({ where: { id: copyId }, data: { remindedSeq: null } }));
  }

  async pushes(): Promise<Push[]> {
    const rows = await this.transaction((tx) =>
      tx.feedbackCase.findMany({ where: { events: { some: { pushPending: true } } }, include: { sender: true, events: { where: { pushPending: true }, orderBy: { seq: 'asc' } } } }),
    );
    return rows.flatMap((row) => (row.sender === null ? [] : [{ telegramId: Number(row.sender.telegramId), reference: row.reference, status: statusOf(row), events: row.events.map(toEvent) }]));
  }

  async pushed(eventIds: readonly string[]): Promise<void> {
    await this.transaction((tx) => tx.feedbackEvent.updateMany({ where: { id: { in: [...eventIds] } }, data: { pushPending: false } }));
  }

  purge(): Promise<number> {
    return this.transaction(async (tx) => {
      const gone = await tx.$queryRaw<{ sender_id: string | null }[]>`
        DELETE FROM "feedback_cases" WHERE "closed_on" <= ${berlinDate(this.clock())}::date - interval '12 months' RETURNING "sender_id"`;
      await tx.feedbackSender.deleteMany({ where: { id: { in: gone.flatMap((row) => row.sender_id ?? []) } } });
      return gone.length;
    });
  }

  private async write(reader: Reader, reference: string, action: Extract<ReaderAction, 'REPLY' | 'NOTE'>, text: string): Promise<ReaderResult<TextProblem | 'closed'>> {
    const kind = action === 'REPLY' ? 'PUBLIC_REPLY' : 'INTERNAL_NOTE';
    return this.asReader<ReaderResult<TextProblem | 'closed'>>(reader.telegramId, reference, async (tx, row) => {
      if (!actionsOf(statusOf(row)).includes(action)) return { state: 'closed' };
      const words = readText(text, READER_TEXT_MAX);
      return typeof words !== 'string' ? words : { state: 'done', case: toReaderCase(await this.append(tx, row, { kind, text: words, reader })) };
    });
  }

  /** Runs `work` on the case if this person is one of its readers now. */
  private async asReader<Result>(readerId: number, reference: string, work: (tx: Tx, row: CaseRow, routing: Readers) => Result | Promise<Result>): Promise<Result | { state: 'not_found' }> {
    // Asked before the transaction, so that no lock waits for Telegram; judged inside it, on the case as it is there.
    const circles = await this.circles();
    return this.transaction(async (tx) => {
      const row = await locked(tx, Prisma.sql`"reference" = ${written(reference)}`);
      if (row === null) return { state: 'not_found' };
      const routing = routingOf(row, circles);
      return mayRead(readerId, routing) ? work(tx, row, routing) : { state: 'not_found' };
    });
  }

  private async asSender<Refusal extends string>(proof: SenderProof, work: (tx: Tx, row: CaseRow) => SenderResult<Refusal> | Promise<SenderResult<Refusal>>): Promise<SenderResult<Refusal>> {
    const hash = 'key' in proof ? hashKey(proof.key) : null;
    if ('key' in proof && hash === null) return { state: 'not_found' };
    const theirs =
      'key' in proof
        ? Prisma.sql`"access_key_hash" = ${hash}`
        : Prisma.sql`"reference" = ${written(proof.reference)} AND "sender_id" IN (SELECT "id" FROM "feedback_senders" WHERE "telegram_id" = ${BigInt(proof.telegramId)})`;
    return this.transaction(async (tx): Promise<SenderResult<Refusal>> => {
      const row = await locked(tx, theirs);
      return row === null ? { state: 'not_found' } : work(tx, row);
    });
  }

  /** Adds an event to a locked case and marks what is now owed to its cards and to a named sender. */
  private async append(tx: Tx, row: CaseRow, event: { kind: EventKind; text: string | null; to?: CaseStatus; reader?: Reader }): Promise<CaseRow> {
    const { kind, text, to, reader } = event;
    const now = this.clock();
    const seq = row.eventSeq + 1;
    await tx.feedbackCase.update({
      where: { id: row.id },
      data: { eventSeq: seq, ...(to === undefined ? {} : { status: to, closedOn: isClosed(to) ? today(now) : null }) },
    });
    const { id } = await tx.feedbackEvent.create({
      data: {
        id: randomUUID(),
        caseId: row.id,
        seq,
        kind,
        text,
        fromStatus: to === undefined ? null : row.status,
        toStatus: to ?? null,
        actorId: reader === undefined ? null : BigInt(reader.telegramId),
        actorName: reader === undefined ? null : [...reader.name].slice(0, 64).join(''),
        occurredOn: today(now),
        occurredAt: reader === undefined && row.anonymous ? null : now,
        pushPending: !row.anonymous && (kind === 'STATUS_CHANGE' || kind === 'PUBLIC_REPLY'),
      },
    });
    const cards = await tx.feedbackCopy.findMany({ where: { caseId: row.id, messageId: { not: null } }, select: { id: true } });
    await tx.feedbackCopy.updateMany({ where: { id: { in: cards.map((card) => card.id) } }, data: { refreshPending: true } });
    if (reader === undefined) await tx.feedbackNotice.createMany({ data: cards.map((card) => ({ id: randomUUID(), copyId: card.id, eventId: id })) });
    return tx.feedbackCase.findUniqueOrThrow({ where: { id: row.id }, include: FULL });
  }

  private async transaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(work);
    } catch (error) {
      throw error instanceof FeedbackStoreError ? error : new FeedbackStoreError(codeOf(error));
    }
  }
}

/** The case behind a condition, held until the end of the transaction and read behind that lock. */
async function locked(tx: Tx, condition: Prisma.Sql): Promise<CaseRow | null> {
  const [hit] = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "feedback_cases" WHERE ${condition} FOR UPDATE`;
  return hit === undefined ? null : tx.feedbackCase.findUnique({ where: { id: hit.id }, include: FULL });
}

const routingOf = (row: CaseRow, circles: Circles): Routing => routingNow(row.route as Route, factsOf(row), circles);

const mayRead = (person: number, routing: Routing): routing is Readers => routing.state === 'ok' && routing.readers.includes(person);

/** Whether a line that names the case may stand in this group. */
const mayStandIn = (chatId: number, routing: Routing): boolean => routing.state === 'ok' && routing.groups.some((group) => group.chatId === chatId);

/** Whether nobody can tell now who is in this group. */
const membersUnread = (chatId: number, { starChamber, countries }: Circles): boolean =>
  [starChamber, ...Object.values(countries).flatMap(({ team, confidential }) => [team, confidential])].some((circle) => circle?.place?.chatId === chatId && circle.members === null);

/** Whether the place of a card may have the case. */
const mayHave = ({ kind, chatId }: { kind: string; chatId: bigint }, routing: Routing): boolean =>
  kind === 'PRIVATE' ? mayRead(Number(chatId), routing) : routing.state === 'ok' && routing.groups.some((group) => group.kind === kind && group.chatId === Number(chatId));

/** What a reader did last with the case, or its sending. Days only, as an anonymous case has no more. */
function lastTouch({ events, submittedOn }: CaseRow): { seq: number; on: string } {
  const last = events.findLast((event) => !SENDER_EVENTS.includes(event.kind));
  return last === undefined ? { seq: 0, on: isoDate(submittedOn) } : { seq: last.seq, on: isoDate(last.occurredOn) };
}

/** Whether a card is owed the reminder of the quiet stretch that began with the last touch. */
function isWaiting(row: CaseRow, { messageId, remindedSeq }: { messageId: number | null; remindedSeq: number | null }, day: string): boolean {
  const { seq, on } = lastTouch(row);
  return !isClosed(statusOf(row)) && messageId !== null && remindedSeq !== seq && daysBetween(on, day) >= REMIND_AFTER_DAYS;
}

const statusOf = (row: SummaryRow): CaseStatus => row.status as CaseStatus;

/** The text as it is stored. Postgres holds no NUL. */
function readText(text: string, max: number): string | { state: TextProblem } {
  const words = text.replaceAll('\0', '').trim();
  if (words === '') return { state: 'empty' };
  return words.length > max ? { state: 'too_long' } : words;
}

const written = (reference: string): string => reference.trim().toUpperCase();
const today = (now: Date): Date => new Date(`${berlinDate(now)}T00:00:00.000Z`);
const isoDate = (date: Date): string => date.toISOString().slice(0, 10);

function subjectsOf({ subjectIds, subjectUnresolved, subjectCountry }: CaseRow): Subject[] {
  const country = subjectCountry as CaseCountry | null;
  return [...subjectIds.map(Number), ...(subjectUnresolved ? [null] : [])].map((telegramId) => ({ telegramId, country }));
}

function factsOf(row: CaseRow): CaseFacts {
  return {
    kind: row.kind as CaseKind,
    country: row.country as CaseCountry,
    globalOnly: row.globalOnly,
    subjects: subjectsOf(row),
  };
}

function toSummary(row: SummaryRow): CaseSummary {
  const { id, reference, anonymous, body, submittedOn, submittedAt, closedOn } = row;
  return {
    id,
    reference,
    anonymous,
    kind: row.kind as CaseKind,
    country: row.country as CaseCountry,
    status: statusOf(row),
    body,
    submittedOn: isoDate(submittedOn),
    submittedAt,
    closedOn: closedOn === null ? null : isoDate(closedOn),
  };
}

const toSenderCase = (row: CaseRow): SenderCase => ({ ...toSummary(row), events: row.events.filter((event) => event.kind !== 'INTERNAL_NOTE').map(toEvent) });

function toReaderCase(row: CaseRow): ReaderCase {
  const { sender } = row;
  return {
    ...toSummary(row),
    route: row.route as Route,
    subjects: subjectsOf(row),
    subjectNames: row.subjectNames,
    sender: sender === null ? null : { telegramId: Number(sender.telegramId), username: sender.username, displayName: sender.displayName },
    events: row.events.map((event): ReaderEvent => ({ ...toEvent(event), actor: event.actorId === null ? null : { telegramId: Number(event.actorId), name: event.actorName! } })),
  };
}

function toEvent({ id, seq, kind, text, fromStatus, toStatus, occurredOn, occurredAt }: FeedbackEvent): CaseEvent {
  return { id, seq, kind: kind as EventKind, text, from: fromStatus as CaseStatus | null, to: toStatus as CaseStatus | null, on: isoDate(occurredOn), at: occurredAt };
}

function toCopy({ id, kind, chatId, threadId, messageId }: { id: string; kind: string; chatId: bigint; threadId: number | null; messageId: number | null }): Copy {
  return { id, kind: kind as CopyKind, chatId: Number(chatId), threadId, messageId };
}
