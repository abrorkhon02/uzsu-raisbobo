import type { Prisma, PrismaClient, Question as QuestionRow, QuestionPerson as PersonRow } from '@prisma/client';
import type { IsoDate } from '../clock';
import { MAX_OPEN_PER_PERSON, MAX_QUESTION_PEOPLE, QUESTION_CLOSE_AFTER_MS, complete } from './rules';
import type {
  NewQuestion,
  NewAnswer,
  Question,
  QuestionAnswerSaved,
  QuestionCloser,
  QuestionCreated,
  QuestionFile,
  QuestionMessages,
  QuestionOfMessage,
  QuestionPerson,
  QuestionStore,
  QuestionView,
} from './types';

type Db = PrismaClient | Prisma.TransactionClient;

const filesOf = (stored: Prisma.JsonValue): QuestionFile[] => stored as unknown as QuestionFile[];
const stored = (files: readonly QuestionFile[]): Prisma.InputJsonValue => files as unknown as Prisma.InputJsonValue;

function toQuestion(row: QuestionRow): Question {
  return {
    id: row.id,
    askerId: Number(row.askerId),
    text: row.text,
    files: filesOf(row.files),
    createdAt: row.createdAt,
    closedAt: row.closedAt,
    closedWhy: row.closedWhy,
  };
}

function toPerson(row: PersonRow): QuestionPerson {
  return {
    userId: Number(row.userId),
    state: row.state,
    messageId: row.messageId,
    answer: row.answer,
    answerFiles: filesOf(row.answerFiles),
    answeredAt: row.answeredAt,
  };
}

const toView = (row: QuestionRow & { people: PersonRow[] }): QuestionView => ({ ...toQuestion(row), people: row.people.map(toPerson) });

const BY_PERSON = { orderBy: { userId: 'asc' } } as const;
const NEWEST_FIRST: Prisma.QuestionOrderByWithRelationInput[] = [{ createdAt: 'desc' }, { id: 'asc' }];

/** Holds the question until the transaction ends, so that sends, answers and the withdrawal take turns; null for none, or a withdrawn one. */
async function lockQuestion(tx: Db, id: string): Promise<{ closed: boolean } | null> {
  const [row] = await tx.$queryRaw<{ closed: boolean; withdrawn: boolean }[]>`
    SELECT "closed_at" IS NOT NULL AS "closed", "withdrawn_at" IS NOT NULL AS "withdrawn" FROM "questions" WHERE "id" = ${id}::uuid FOR UPDATE`;
  return row === undefined || row.withdrawn ? null : row;
}

/** Every read, list and count of open ones leaves a withdrawn question out. */
const STANDING = { withdrawnAt: null } as const;

async function openCounts(db: Db, userIds: readonly number[]): Promise<Map<number, number>> {
  const rows = await db.questionPerson.groupBy({
    by: ['userId'],
    where: { userId: { in: userIds.map((id) => BigInt(id)) }, answeredAt: null, question: { closedAt: null, ...STANDING } },
    _count: { _all: true },
  });
  const counts = new Map(userIds.map((id) => [id, 0]));
  for (const row of rows) counts.set(Number(row.userId), row._count._all);
  return counts;
}

/**
 * Closes what somebody who leaves still asks, and their part in the questions of others: they count as not reached there,
 * and a question without an answer and without anybody left to give one closes. Nothing is told of these ends here: the
 * other side of each is returned, whoever was sent it and owes an answer, or its asker.
 */
export async function closeForLeaving(tx: Prisma.TransactionClient, userId: number, at: Date): Promise<{ questionId: string; to: number; as: 'asker' | 'asked' }[]> {
  const leaver = BigInt(userId);
  const own = { userId: leaver, answeredAt: null, state: { not: 'not_reached' as const } };
  const open = await tx.question.findMany({ where: { closedAt: null, ...STANDING, OR: [{ askerId: leaver }, { people: { some: own } }] }, select: { id: true, askerId: true }, orderBy: { id: 'asc' } });
  const others: { questionId: string; to: number; as: 'asker' | 'asked' }[] = [];
  for (const { id: questionId, askerId } of open) {
    if ((await lockQuestion(tx, questionId))?.closed !== false) continue;
    const asked = askerId === leaver;
    if (!asked) {
      const gone = await tx.questionPerson.updateMany({ where: { questionId, ...own }, data: { state: 'not_reached', messageId: null, fileMessageIds: [] } });
      if (gone.count === 0) continue;
      others.push({ questionId, to: Number(askerId), as: 'asker' });
    }
    const people = await tx.questionPerson.findMany({ where: { questionId }, ...BY_PERSON });
    if (asked) others.push(...people.filter((row) => row.state === 'sent' && row.answeredAt === null).map((row) => ({ questionId, to: Number(row.userId), as: 'asked' as const })));
    else if (people.some((row) => row.answeredAt !== null || row.state !== 'not_reached')) continue;
    await tx.question.update({ where: { id: questionId }, data: { closedAt: at, closedWhy: 'left', endClaimedAt: at, endSentAt: at } });
    await tx.questionPerson.updateMany({ where: { questionId, state: 'waiting' }, data: { state: 'not_reached' } });
  }
  return others;
}

export class PrismaQuestionStore implements QuestionStore {
  constructor(private readonly prisma: PrismaClient) {}

  async create(question: NewQuestion, userIds: readonly number[], day: { since: Date; limit: number }): Promise<QuestionCreated> {
    if (userIds.length === 0 || userIds.length > MAX_QUESTION_PEOPLE || new Set(userIds).size !== userIds.length || userIds.includes(question.askerId)) {
      return { outcome: 'people' };
    }
    return this.prisma.$transaction(async (tx) => {
      // The asker first, then the people in one order, so that two creations never wait on each other.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('question_asker', ${BigInt(question.askerId)}))`;
      for (const userId of [...userIds].sort((a, b) => a - b)) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('question_person', ${BigInt(userId)}))`;
      }
      const asked = await tx.question.count({ where: { askerId: BigInt(question.askerId), createdAt: { gte: day.since } } });
      if (asked >= day.limit) return { outcome: 'daily' } as const;
      const open = await openCounts(tx, userIds);
      const full = userIds.filter((id) => open.get(id)! >= MAX_OPEN_PER_PERSON);
      if (full.length > 0) return { outcome: 'full', userIds: full } as const;
      await tx.question.create({
        data: {
          ...question,
          askerId: BigInt(question.askerId),
          files: stored(question.files),
          people: { create: userIds.map((userId) => ({ userId: BigInt(userId) })) },
        },
      });
      return { outcome: 'created' } as const;
    });
  }

  countAsked(askerId: number, since: Date): Promise<number> {
    return this.prisma.question.count({ where: { askerId: BigInt(askerId), createdAt: { gte: since } } });
  }

  countOpen(userIds: readonly number[]): Promise<Map<number, number>> {
    return openCounts(this.prisma, userIds);
  }

  async listWaiting(): Promise<{ questionId: string; askerId: number; userId: number }[]> {
    const rows = await this.prisma.questionPerson.findMany({
      where: { state: 'waiting', question: { closedAt: null, ...STANDING } },
      orderBy: [{ question: { createdAt: 'asc' } }, { userId: 'asc' }],
      include: { question: { select: { askerId: true } } },
    });
    return rows.map((row) => ({ questionId: row.questionId, askerId: Number(row.question.askerId), userId: Number(row.userId) }));
  }

  async claimSend(questionId: string, userId: number): Promise<Question | null> {
    return this.prisma.$transaction(async (tx) => {
      if ((await lockQuestion(tx, questionId))?.closed !== false) return null;
      const claimed = await tx.questionPerson.updateMany({ where: { questionId, userId: BigInt(userId), state: 'waiting' }, data: { state: 'claimed' } });
      return claimed.count === 1 ? toQuestion(await tx.question.findUniqueOrThrow({ where: { id: questionId } })) : null;
    });
  }

  async markSent(questionId: string, userId: number, messageId: number): Promise<boolean> {
    // Under the lock: a withdrawal either names this message or is seen here.
    return this.prisma.$transaction(async (tx) => {
      if ((await lockQuestion(tx, questionId)) === null) return false;
      const sent = await tx.questionPerson.updateMany({ where: { questionId, userId: BigInt(userId), state: 'claimed' }, data: { state: 'sent', messageId } });
      return sent.count === 1;
    });
  }

  async markNotReached(questionId: string, userId: number): Promise<void> {
    await this.prisma.questionPerson.updateMany({ where: { questionId, userId: BigInt(userId), state: 'claimed' }, data: { state: 'not_reached' } });
  }

  async retrySend(questionId: string, askerId: number, userId: number, at: Date): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      if ((await lockQuestion(tx, questionId)) === null) return false;
      // `takesAnother` of `rules.ts`, as the database asks it.
      const answered = { closedWhy: 'answered' as const, createdAt: { gt: new Date(at.getTime() - QUESTION_CLOSE_AFTER_MS) } };
      const again = await tx.questionPerson.updateMany({
        where: { questionId, userId: BigInt(userId), state: 'not_reached', question: { askerId: BigInt(askerId), ...STANDING, OR: [{ closedAt: null }, answered] } },
        data: { state: 'waiting' },
      });
      if (again.count !== 1) return false;
      await tx.question.updateMany({ where: { id: questionId, closedAt: { not: null } }, data: { closedAt: null, closedWhy: null, endClaimedAt: null, endSentAt: null } });
      return true;
    });
  }

  async releaseInterruptedSends(): Promise<number> {
    await this.prisma.question.updateMany({ where: { endClaimedAt: { not: null }, endSentAt: null }, data: { endClaimedAt: null } });
    const released = await this.prisma.questionPerson.updateMany({ where: { state: 'claimed' }, data: { state: 'not_reached' } });
    return released.count;
  }

  async addFileMessage(questionId: string, userId: number, messageId: number): Promise<boolean> {
    // Under the lock, as for the question's own message.
    return this.prisma.$transaction(async (tx) => {
      if ((await lockQuestion(tx, questionId)) === null) return false;
      const kept = await tx.questionPerson.updateMany({ where: { questionId, userId: BigInt(userId), state: 'sent' }, data: { fileMessageIds: { push: messageId } } });
      return kept.count === 1;
    });
  }

  async findByMessage(userId: number, messageId: number): Promise<QuestionOfMessage | null> {
    const found = await this.findOwn({ userId: BigInt(userId), OR: [{ messageId }, { fileMessageIds: { has: messageId } }] });
    return found === null ? null : { questionId: found.questionId, askerId: found.askerId, state: found.state };
  }

  async findByAnswer(userId: number, messageId: number): Promise<(QuestionOfMessage & { answer: string; files: QuestionFile[] }) | null> {
    return this.findOwn({ userId: BigInt(userId), answerMessageId: messageId });
  }

  private async findOwn(where: Prisma.QuestionPersonWhereInput): Promise<(QuestionOfMessage & { answer: string; files: QuestionFile[] }) | null> {
    const row = await this.prisma.questionPerson.findFirst({ where, include: { question: { select: { askerId: true, closedAt: true, withdrawnAt: true } } } });
    if (!row) return null;
    const { askerId, closedAt, withdrawnAt } = row.question;
    const state = withdrawnAt !== null ? 'withdrawn' : closedAt !== null ? 'closed' : 'open';
    return { questionId: row.questionId, askerId: Number(askerId), state, answer: row.answer ?? '', files: filesOf(row.answerFiles) };
  }

  async saveAnswer(questionId: string, userId: number, answer: NewAnswer, at: Date): Promise<QuestionAnswerSaved> {
    return this.prisma.$transaction(async (tx) => {
      const question = await lockQuestion(tx, questionId);
      const mine = { questionId, userId: BigInt(userId), state: 'sent' as const };
      const before = question === null ? null : await tx.questionPerson.findFirst({ where: mine, select: { answeredAt: true, answerMessageId: true } });
      const given = answer.givenAt ?? at;
      if (before === null || (answer.replaces !== undefined && before.answerMessageId !== answer.replaces)) return { outcome: 'not_asked' } as const;
      if (question!.closed) return { outcome: 'closed' } as const;
      if (answer.messageId !== undefined && (before.answerMessageId ?? 0) > answer.messageId) return { outcome: 'older' } as const;
      if (before.answeredAt !== null && before.answeredAt > given) {
        // An answer from the app came in between and stays; the message is the newest one known, for an edit of it.
        await tx.questionPerson.updateMany({ where: mine, data: { answerMessageId: answer.messageId } });
        return { outcome: 'older' } as const;
      }
      await tx.questionPerson.updateMany({
        where: mine,
        // Without a message, as from the app, the newest one known stays: an older message never replaces this answer.
        data: { answer: answer.text, answerFiles: stored(answer.files), answeredAt: given, answerMessageId: answer.messageId },
      });
      const people = await tx.questionPerson.findMany({ where: { questionId }, select: { state: true, answeredAt: true } });
      return { outcome: 'saved', complete: complete(people), again: before.answeredAt !== null } as const;
    });
  }

  async close(questionId: string, by: QuestionCloser, at: Date): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      if ((await lockQuestion(tx, questionId))?.closed !== false) return false;
      // Asked again under the lock: "Send again" may have queued somebody since the question was listed as due.
      if (by.why === 'answered' && !complete(await tx.questionPerson.findMany({ where: { questionId }, select: { state: true, answeredAt: true } }))) return false;
      const closed = await tx.question.updateMany({
        where: { id: questionId, ...(by.why === 'asker' ? { askerId: BigInt(by.askerId) } : {}) },
        data: { closedAt: at, closedWhy: by.why },
      });
      if (closed.count !== 1) return false;
      // Nothing is sent of a closed question: whoever still waited for it was not reached.
      await tx.questionPerson.updateMany({ where: { questionId, state: 'waiting' }, data: { state: 'not_reached' } });
      return true;
    });
  }

  async listDue(madeBy: Date): Promise<{ questionId: string; why: 'answered' | 'time' }[]> {
    // Complete as `rules.ts` has it, which the rows returned are asked again.
    const owing: Prisma.QuestionPersonWhereInput = { answeredAt: null, state: { not: 'not_reached' } };
    const rows = await this.prisma.question.findMany({
      where: { closedAt: null, ...STANDING, OR: [{ people: { none: owing, some: { answeredAt: { not: null } } } }, { createdAt: { lte: madeBy } }] },
      select: { id: true, createdAt: true, people: { select: { state: true, answeredAt: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    // The people are read after the questions, and "Send again" may queue somebody in between: only its age ends a question by time.
    return rows.map((row) => ({ questionId: row.id, why: complete(row.people) || row.createdAt > madeBy ? 'answered' : 'time' }));
  }

  async listUntold(): Promise<string[]> {
    const rows = await this.prisma.question.findMany({
      where: { closedAt: { not: null }, endClaimedAt: null, ...STANDING },
      select: { id: true },
      orderBy: [{ closedAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => row.id);
  }

  async claimEnd(questionId: string, at: Date): Promise<QuestionView | null> {
    const claimed = await this.prisma.question.updateMany({ where: { id: questionId, closedAt: { not: null }, endClaimedAt: null, ...STANDING }, data: { endClaimedAt: at } });
    if (claimed.count !== 1) return null;
    const row = await this.prisma.question.findUnique({ where: { id: questionId }, include: { people: BY_PERSON } });
    return row ? toView(row) : null;
  }

  async markEndSent(questionId: string, at: Date): Promise<void> {
    await this.prisma.question.updateMany({ where: { id: questionId, endClaimedAt: { not: null }, endSentAt: null }, data: { endSentAt: at } });
  }

  async releaseEnd(questionId: string): Promise<void> {
    await this.prisma.question.updateMany({ where: { id: questionId, endSentAt: null }, data: { endClaimedAt: null } });
  }

  async listAsked(askerId: number): Promise<QuestionView[]> {
    const rows = await this.prisma.question.findMany({ where: { askerId: BigInt(askerId), ...STANDING }, include: { people: BY_PERSON }, orderBy: NEWEST_FIRST });
    return rows.map(toView);
  }

  async listOpenFor(userId: number): Promise<QuestionView[]> {
    const mine = { userId: BigInt(userId), state: 'sent' as const };
    const rows = await this.prisma.question.findMany({
      where: { closedAt: null, ...STANDING, people: { some: mine } },
      include: { people: { where: mine } },
      orderBy: NEWEST_FIRST,
    });
    return rows.map(toView);
  }

  async read(questionId: string, readerId: number): Promise<QuestionView | null> {
    const asked = await this.prisma.question.findFirst({ where: { id: questionId, askerId: BigInt(readerId), ...STANDING }, include: { people: BY_PERSON } });
    if (asked) return toView(asked);
    const mine = { userId: BigInt(readerId), state: 'sent' as const };
    const sent = await this.prisma.question.findFirst({ where: { id: questionId, ...STANDING, people: { some: mine } }, include: { people: { where: mine } } });
    return sent ? toView(sent) : null;
  }

  async claimMention(userId: number, day: IsoDate): Promise<string[]> {
    const on = new Date(`${day}T00:00:00.000Z`);
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('question_mention', ${BigInt(userId)}))`;
      if ((await tx.questionPerson.count({ where: { userId: BigInt(userId), mentionedOn: on } })) > 0) return [];
      const open = await tx.questionPerson.findMany({
        where: { userId: BigInt(userId), state: 'sent', answeredAt: null, question: { closedAt: null, ...STANDING } },
        select: { questionId: true },
        orderBy: [{ question: { createdAt: 'asc' } }, { questionId: 'asc' }],
      });
      const ids = open.map((row) => row.questionId);
      await tx.questionPerson.updateMany({ where: { userId: BigInt(userId), questionId: { in: ids } }, data: { mentionedOn: on } });
      return ids;
    });
  }

  async withdraw(questionId: string, askerId: number, at: Date): Promise<QuestionMessages[] | null> {
    return this.prisma.$transaction(async (tx) => {
      const [own] = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "questions" WHERE "id" = ${questionId}::uuid AND "asker_id" = ${BigInt(askerId)} AND "withdrawn_at" IS NULL FOR UPDATE`;
      if (!own) return null;
      await tx.question.update({ where: { id: questionId }, data: { text: '', files: stored([]), withdrawnAt: at } });
      await tx.questionPerson.updateMany({ where: { questionId }, data: { answer: null, answerFiles: stored([]), answeredAt: null, answerMessageId: null } });
      const shown = await tx.questionPerson.findMany({ where: { questionId, messageId: { not: null } }, ...BY_PERSON });
      return shown.map((row) => ({ userId: Number(row.userId), messageId: row.messageId!, fileMessageIds: row.fileMessageIds }));
    });
  }

  async purge(madeBefore: Date): Promise<number> {
    const purged = await this.prisma.question.deleteMany({ where: { createdAt: { lt: madeBefore } } });
    return purged.count;
  }
}
