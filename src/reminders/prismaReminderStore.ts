import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { addDays, berlinDayStart } from '../clock';
import { isUniqueViolation } from '../store/uniqueViolation';
import type { ReminderStore } from './storeTypes';
import type {
  BoardRecord,
  HonkRecord,
  IsoDate,
  IssueSnapshot,
  MuteReason,
  MuteRecord,
  NewReminder,
  NewSharedTask,
  PersonRecord,
  ReminderRecord,
  SharedReminderPost,
  SharedTaskRecord,
  SharedValues,
  SnoozeRecord,
} from './types';

type PersonRow = Prisma.ReminderPersonGetPayload<object>;
type ReminderRow = Prisma.SentReminderGetPayload<object>;

function toPerson(row: PersonRow): PersonRecord {
  return { id: row.id, email: row.email, seededAt: row.seededAt, pausedUntil: row.pausedUntil };
}

function toReminder(row: ReminderRow): ReminderRecord {
  return {
    id: row.id,
    issueId: row.issueId,
    kind: row.kind,
    dueDate: row.dueDate.toISOString().slice(0, 10),
    personId: row.personId,
    identifier: row.identifier,
    title: row.title,
    url: row.url,
    teamName: row.teamName,
    chatId: row.chatId === null ? null : Number(row.chatId),
    claimedAt: row.claimedAt,
    sentAt: row.sentAt,
    messageId: row.messageId,
  };
}

function toHonk(row: Prisma.HonkGetPayload<object>): HonkRecord {
  return {
    chatId: Number(row.chatId),
    messageId: row.messageId,
    personId: row.personId,
    issueId: row.issueId,
    kind: row.kind,
    identifier: row.identifier,
    title: row.title,
    url: row.url,
    postedAt: row.postedAt,
    state: row.state,
    removeAfter: row.removeAfter,
  };
}

function toSharedTask(row: Prisma.SharedTaskGetPayload<object>): SharedTaskRecord {
  return {
    issueId: row.issueId,
    askerId: Number(row.askerId),
    identifier: row.identifier,
    title: row.title,
    url: row.url,
    passed: { title: row.passedTitle, dueDate: row.passedDue === null ? null : row.passedDue.toISOString().slice(0, 10), labelIds: row.passedLabels },
    chatId: row.chatId === null ? null : Number(row.chatId),
    messageId: row.messageId,
    postKind: row.postKind,
    postDay: row.postDay === null ? null : row.postDay.toISOString().slice(0, 10),
    postDue: row.postDue === null ? null : row.postDue.toISOString().slice(0, 10),
    oldChatId: row.oldChatId === null ? null : Number(row.oldChatId),
    oldMessageId: row.oldMessageId,
    createdAt: row.createdAt,
    closedAt: row.closedAt,
    askerToldAt: row.askerToldAt,
  };
}

const passedColumns = ({ title, dueDate, labelIds }: SharedValues) => ({
  passedTitle: title,
  passedDue: dueDate === null ? null : new Date(`${dueDate}T00:00:00.000Z`),
  passedLabels: labelIds,
});

function laterOf(a: Date | null, b: Date | null): Date | null {
  if (a === null || b === null) return a ?? b;
  return a > b ? a : b;
}

/**
 * The database side of the Goose takeover. PrismaStore extends it, so the
 * bot has one store; the methods are documented on ReminderStore.
 */
export abstract class PrismaReminderStore implements ReminderStore {
  protected constructor(protected readonly prisma: PrismaClient) {}

  async ensurePerson(email: string): Promise<PersonRecord> {
    const lower = email.toLowerCase();
    const existing = await this.prisma.reminderPerson.findUnique({ where: { email: lower } });
    if (existing) return toPerson(existing);
    try {
      return toPerson(await this.prisma.reminderPerson.create({ data: { id: randomUUID(), email: lower } }));
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return toPerson(await this.prisma.reminderPerson.findUniqueOrThrow({ where: { email: lower } }));
    }
  }

  async findPersonByEmail(email: string): Promise<PersonRecord | null> {
    const row = await this.prisma.reminderPerson.findUnique({ where: { email: email.toLowerCase() } });
    return row ? toPerson(row) : null;
  }

  async listPeople(): Promise<PersonRecord[]> {
    const rows = await this.prisma.reminderPerson.findMany({ orderBy: { createdAt: 'asc' } });
    return rows.map(toPerson);
  }

  async setPause(personId: string, until: Date): Promise<void> {
    await this.prisma.reminderPerson.update({ where: { id: personId }, data: { pausedUntil: until } });
  }

  async clearPause(personId: string, expected?: Date): Promise<boolean> {
    const result = await this.prisma.reminderPerson.updateMany({
      where: { id: personId, pausedUntil: expected ?? { not: null } },
      data: { pausedUntil: null },
    });
    return result.count > 0;
  }

  /**
   * Carries what is stored under one e-mail over to another, inside the caller's transaction. When the new e-mail
   * already has state, that row stays: it takes the later pause and whatever it does not hold itself.
   */
  protected async moveReminderState(tx: Prisma.TransactionClient, fromEmail: string, toEmail: string): Promise<void> {
    // A claim, mute or snooze locks its own table first and then the person row. The move does the same: it waits for
    // those under way before it holds anything they need, and keeps back the next ones until it is through.
    await tx.$executeRaw`LOCK TABLE "sent_reminders", "issue_mutes", "snoozes", "seen_issues", "honks" IN SHARE ROW EXCLUSIVE MODE`;
    await tx.$queryRaw`SELECT "id"::text AS "id" FROM "reminder_people" WHERE "email" IN (${fromEmail}, ${toEmail}) ORDER BY "id" FOR UPDATE`;
    const from = await tx.reminderPerson.findUnique({ where: { email: fromEmail } });
    if (from === null) return;
    const to = await tx.reminderPerson.findUnique({ where: { email: toEmail } });
    if (to === null) {
      await tx.reminderPerson.update({ where: { id: from.id }, data: { email: toEmail } });
      return;
    }
    await tx.$executeRaw`
      UPDATE "issue_mutes" AS m SET "person_id" = ${to.id}::uuid
      WHERE m."person_id" = ${from.id}::uuid
        AND NOT EXISTS (SELECT 1 FROM "issue_mutes" AS k WHERE k."person_id" = ${to.id}::uuid AND k."issue_id" = m."issue_id")`;
    await tx.$executeRaw`
      UPDATE "snoozes" AS m SET "person_id" = ${to.id}::uuid
      WHERE m."person_id" = ${from.id}::uuid
        AND NOT EXISTS (SELECT 1 FROM "snoozes" AS k WHERE k."person_id" = ${to.id}::uuid AND k."issue_id" = m."issue_id")`;
    await tx.$executeRaw`
      UPDATE "seen_issues" AS m SET "person_id" = ${to.id}::uuid
      WHERE m."person_id" = ${from.id}::uuid
        AND NOT EXISTS (SELECT 1 FROM "seen_issues" AS k WHERE k."person_id" = ${to.id}::uuid AND k."issue_id" = m."issue_id")`;
    await tx.$executeRaw`
      UPDATE "sent_reminders" AS m SET "person_id" = ${to.id}::uuid
      WHERE m."person_id" = ${from.id}::uuid
        AND NOT EXISTS (
          SELECT 1 FROM "sent_reminders" AS k
          WHERE k."person_id" = ${to.id}::uuid AND k."issue_id" = m."issue_id" AND k."kind" = m."kind" AND k."due_date" = m."due_date")`;
    await tx.honk.updateMany({ where: { personId: from.id }, data: { personId: to.id } });
    await tx.reminderPerson.update({
      where: { id: to.id },
      data: { pausedUntil: laterOf(from.pausedUntil, to.pausedUntil), seededAt: to.seededAt ?? from.seededAt },
    });
    // What is left under the old row clashed; it goes with the row.
    await tx.reminderPerson.delete({ where: { id: from.id } });
  }

  async remindedOn(personId: string, issueId: string, day: IsoDate): Promise<boolean> {
    const slot = new Date(`${day}T00:00:00.000Z`);
    const count = await this.prisma.sentReminder.count({
      where: {
        personId,
        issueId,
        OR: [
          { sentAt: { gte: berlinDayStart(day), lt: berlinDayStart(addDays(day, 1)) } },
          // Claimed and not marked: these slots are dated by the day of sending.
          { sentAt: null, dueDate: slot, kind: { in: ['DUE', 'OVERDUE', 'SNOOZE'] } },
        ],
      },
    });
    return count > 0;
  }

  async recordHonk(honk: Omit<HonkRecord, 'state' | 'removeAfter'>): Promise<void> {
    const data = {
      personId: honk.personId,
      issueId: honk.issueId,
      kind: honk.kind,
      identifier: honk.identifier,
      title: honk.title,
      url: honk.url,
      postedAt: honk.postedAt,
    };
    await this.prisma.honk.upsert({
      where: { chatId_messageId: { chatId: BigInt(honk.chatId), messageId: honk.messageId } },
      create: { chatId: BigInt(honk.chatId), messageId: honk.messageId, ...data },
      update: { ...data, state: 'live', removeAfter: null },
    });
  }

  async listLiveHonks(personId: string, issueId: string): Promise<HonkRecord[]> {
    const rows = await this.prisma.honk.findMany({ where: { personId, issueId, state: 'live' }, orderBy: { postedAt: 'asc' } });
    return rows.map(toHonk);
  }

  async listAllLiveHonks(): Promise<HonkRecord[]> {
    const rows = await this.prisma.honk.findMany({ where: { state: 'live' }, orderBy: { postedAt: 'asc' } });
    return rows.map(toHonk);
  }

  async listHandledHonksDue(now: Date): Promise<HonkRecord[]> {
    const rows = await this.prisma.honk.findMany({
      where: { state: 'handled', removeAfter: { lte: now } },
      orderBy: { removeAfter: 'asc' },
    });
    return rows.map(toHonk);
  }

  async markHonkHandled(chatId: number, messageId: number, removeAfter: Date): Promise<boolean> {
    const result = await this.prisma.honk.updateMany({
      where: { chatId: BigInt(chatId), messageId, state: 'live' },
      data: { state: 'handled', removeAfter },
    });
    return result.count > 0;
  }

  async markHonkGone(chatId: number, messageId: number): Promise<boolean> {
    const result = await this.prisma.honk.updateMany({
      where: { chatId: BigInt(chatId), messageId, state: { not: 'gone' } },
      data: { state: 'gone' },
    });
    return result.count > 0;
  }

  async purgeGoneHonks(before: Date): Promise<void> {
    await this.prisma.honk.deleteMany({ where: { state: 'gone', postedAt: { lt: before } } });
  }

  async addSharedTask({ passed, ...task }: NewSharedTask): Promise<void> {
    await this.prisma.sharedTask.createMany({ data: [{ ...task, ...passedColumns(passed), askerId: BigInt(task.askerId) }], skipDuplicates: true });
  }

  async setSharedPassed(issueId: string, passed: SharedValues): Promise<void> {
    await this.prisma.sharedTask.updateMany({ where: { issueId }, data: passedColumns(passed) });
  }

  async getSharedTask(issueId: string): Promise<SharedTaskRecord | null> {
    const row = await this.prisma.sharedTask.findUnique({ where: { issueId } });
    return row ? toSharedTask(row) : null;
  }

  async findSharedTasks(issueIds: readonly string[]): Promise<SharedTaskRecord[]> {
    if (issueIds.length === 0) return [];
    const rows = await this.prisma.sharedTask.findMany({ where: { issueId: { in: [...issueIds] } } });
    return rows.map(toSharedTask);
  }

  async setSharedReminder(issueId: string, post: SharedReminderPost, replaced: { chatId: number; messageId: number } | null): Promise<void> {
    await this.prisma.sharedTask.updateMany({
      where: { issueId },
      data: {
        chatId: BigInt(post.chatId),
        messageId: post.messageId,
        postKind: post.kind,
        postDay: new Date(`${post.day}T00:00:00.000Z`),
        postDue: new Date(`${post.dueDate}T00:00:00.000Z`),
        oldChatId: replaced === null ? null : BigInt(replaced.chatId),
        oldMessageId: replaced?.messageId ?? null,
      },
    });
  }

  async clearSharedReplaced(issueId: string): Promise<void> {
    await this.prisma.sharedTask.updateMany({ where: { issueId }, data: { oldChatId: null, oldMessageId: null } });
  }

  async listOpenSharedTasks(): Promise<SharedTaskRecord[]> {
    const rows = await this.prisma.sharedTask.findMany({ where: { askerToldAt: null }, orderBy: { createdAt: 'asc' } });
    return rows.map(toSharedTask);
  }

  async claimSharedPost(issueId: string, chatId: number): Promise<boolean> {
    const result = await this.prisma.sharedTask.updateMany({ where: { issueId, chatId: null }, data: { chatId: BigInt(chatId) } });
    return result.count === 1;
  }

  async releaseSharedPost(issueId: string): Promise<void> {
    await this.prisma.sharedTask.updateMany({ where: { issueId, messageId: null }, data: { chatId: null } });
  }

  async setSharedPostMessage(issueId: string, messageId: number): Promise<void> {
    await this.prisma.sharedTask.updateMany({ where: { issueId }, data: { messageId } });
  }

  async closeSharedTask(issueId: string, at: Date): Promise<void> {
    await this.prisma.sharedTask.updateMany({ where: { issueId, closedAt: null }, data: { closedAt: at } });
  }

  async claimSharedTold(issueId: string, at: Date): Promise<boolean> {
    const result = await this.prisma.sharedTask.updateMany({ where: { issueId, askerToldAt: null }, data: { askerToldAt: at } });
    return result.count === 1;
  }

  async releaseSharedTold(issueId: string): Promise<void> {
    await this.prisma.sharedTask.updateMany({ where: { issueId }, data: { askerToldAt: null } });
  }

  async purgeSharedTasks(closedBefore: Date): Promise<number> {
    // A main task set to done by hand may be closed while its parts are not: those are kept until the asker was told.
    const result = await this.prisma.sharedTask.deleteMany({ where: { closedAt: { lt: closedBefore }, askerToldAt: { not: null } } });
    return result.count;
  }

  async scheduleSnooze(personId: string, issueId: string, sendOn: IsoDate): Promise<void> {
    const date = new Date(`${sendOn}T00:00:00.000Z`);
    await this.prisma.snooze.upsert({
      where: { personId_issueId: { personId, issueId } },
      create: { personId, issueId, sendOn: date },
      update: { sendOn: date },
    });
  }

  async listSnoozes(personId: string, upTo: IsoDate): Promise<SnoozeRecord[]> {
    const rows = await this.prisma.snooze.findMany({
      where: { personId, sendOn: { lte: new Date(`${upTo}T00:00:00.000Z`) } },
      orderBy: { sendOn: 'asc' },
    });
    return rows.map((row) => ({ personId: row.personId, issueId: row.issueId, sendOn: row.sendOn.toISOString().slice(0, 10) }));
  }

  async deleteSnooze(personId: string, issueId: string): Promise<void> {
    await this.prisma.snooze.deleteMany({ where: { personId, issueId } });
  }

  async findMessageOwner(chatId: number, messageId: number): Promise<PersonRecord | null> {
    const chat = BigInt(chatId);
    const where = { chatId: chat, messageId };
    const personId =
      (await this.prisma.honk.findUnique({ where: { chatId_messageId: where }, select: { personId: true } }))?.personId ??
      (await this.prisma.sentReminder.findFirst({ where, select: { personId: true } }))?.personId ??
      (await this.prisma.seenIssue.findFirst({ where: { chatId: chat, messageId }, select: { personId: true } }))?.personId;
    if (!personId) return null;
    const row = await this.prisma.reminderPerson.findUnique({ where: { id: personId } });
    return row ? toPerson(row) : null;
  }

  async claimReminder(data: NewReminder): Promise<ReminderRecord | null> {
    try {
      const row = await this.prisma.sentReminder.create({
        data: {
          id: data.id,
          issueId: data.issueId,
          kind: data.kind,
          dueDate: new Date(`${data.dueDate}T00:00:00.000Z`),
          personId: data.personId,
          identifier: data.identifier,
          title: data.title,
          url: data.url,
          teamName: data.teamName,
          chatId: BigInt(data.chatId),
        },
      });
      return toReminder(row);
    } catch (error) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  async markReminderSent(id: string, messageId: number, sentAt: Date): Promise<void> {
    await this.prisma.sentReminder.update({ where: { id }, data: { messageId, sentAt } });
  }

  async releaseReminder(id: string): Promise<void> {
    await this.prisma.sentReminder.deleteMany({ where: { id, sentAt: null } });
  }

  async listMessageReminders(personId: string, chatId: number, messageId: number): Promise<ReminderRecord[]> {
    const rows = await this.prisma.sentReminder.findMany({ where: { personId, chatId: BigInt(chatId), messageId }, orderBy: { id: 'asc' } });
    return rows.map(toReminder);
  }

  async findLatestReminder(personId: string, issueId: string): Promise<ReminderRecord | null> {
    const row = await this.prisma.sentReminder.findFirst({
      where: { personId, issueId, sentAt: { not: null } },
      orderBy: { sentAt: 'desc' },
    });
    return row ? toReminder(row) : null;
  }

  async mutedIssueIds(personId: string): Promise<Set<string>> {
    const rows = await this.prisma.issueMute.findMany({ where: { personId }, select: { issueId: true } });
    return new Set(rows.map((row) => row.issueId));
  }

  async listMutes(personId: string): Promise<MuteRecord[]> {
    const rows = await this.prisma.issueMute.findMany({ where: { personId } });
    return rows.map((row) => ({
      issueId: row.issueId,
      reason: row.reason,
      dueDate: row.dueDate ? row.dueDate.toISOString().slice(0, 10) : null,
    }));
  }

  async muteIssue(personId: string, issueId: string, reason: MuteReason, dueDate: IsoDate | null = null): Promise<void> {
    const due = dueDate ? new Date(`${dueDate}T00:00:00.000Z`) : null;
    await this.prisma.issueMute.upsert({
      where: { personId_issueId: { personId, issueId } },
      create: { id: randomUUID(), personId, issueId, reason, dueDate: reason === 'DONE' ? due : null },
      update: {},
    });
    // A second Done on a task that is still muted by Done restarts the comparison from the new date.
    if (reason === 'DONE') {
      await this.prisma.issueMute.updateMany({ where: { personId, issueId, reason: 'DONE' }, data: { dueDate: due } });
    }
  }

  async unmuteIssue(personId: string, issueId: string): Promise<void> {
    await this.prisma.issueMute.deleteMany({ where: { personId, issueId } });
  }

  async findSnapshot(personId: string, issueId: string): Promise<IssueSnapshot | null> {
    const reminder = await this.findLatestReminder(personId, issueId);
    if (reminder) {
      return {
        issueId,
        identifier: reminder.identifier,
        title: reminder.title,
        url: reminder.url,
        teamName: reminder.teamName,
      };
    }
    const seen = await this.prisma.seenIssue.findUnique({ where: { personId_issueId: { personId, issueId } } });
    if (seen?.identifier && seen.title !== null && seen.url && seen.teamName) return { issueId, identifier: seen.identifier, title: seen.title, url: seen.url, teamName: seen.teamName };
    const post = await this.prisma.honk.findFirst({ where: { personId, issueId }, orderBy: { postedAt: 'desc' } });
    return post === null ? null : { issueId, identifier: post.identifier, title: post.title, url: post.url, teamName: '' };
  }

  async seedSeen(personId: string, issueIds: readonly string[], at: Date): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.seenIssue.createMany({
        data: issueIds.map((issueId) => ({ personId, issueId })),
        skipDuplicates: true,
      }),
      this.prisma.reminderPerson.update({ where: { id: personId }, data: { seededAt: at } }),
    ]);
  }

  async seenIssueIds(personId: string): Promise<Set<string>> {
    const rows = await this.prisma.seenIssue.findMany({ where: { personId }, select: { issueId: true } });
    return new Set(rows.map((row) => row.issueId));
  }

  async recordAnnouncement(personId: string, issueId: string, chatId: number, messageId: number): Promise<void> {
    await this.prisma.seenIssue.updateMany({ where: { personId, issueId }, data: { chatId: BigInt(chatId), messageId } });
  }

  async markSeen(personId: string, issueId: string): Promise<void> {
    await this.prisma.seenIssue.createMany({ data: [{ personId, issueId }], skipDuplicates: true });
  }

  async claimSeen(personId: string, snapshot: IssueSnapshot): Promise<boolean> {
    try {
      await this.prisma.seenIssue.create({
        data: {
          personId,
          issueId: snapshot.issueId,
          identifier: snapshot.identifier,
          title: snapshot.title,
          url: snapshot.url,
          teamName: snapshot.teamName,
        },
      });
      return true;
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  }

  async releaseSeen(personId: string, issueId: string): Promise<void> {
    await this.prisma.seenIssue.deleteMany({ where: { personId, issueId } });
  }

  async pruneSeen(personId: string, keepIssueIds: readonly string[]): Promise<void> {
    await this.prisma.seenIssue.deleteMany({ where: { personId, issueId: { notIn: [...keepIssueIds] } } });
  }

  async getBoard(departmentKey: string): Promise<BoardRecord | null> {
    const row = await this.prisma.departmentBoard.findUnique({ where: { departmentKey } });
    return row
      ? {
          departmentKey: row.departmentKey,
          chatId: Number(row.chatId),
          topicId: row.topicId,
          messageId: row.messageId,
          contentHash: row.contentHash,
          pinned: row.pinned,
        }
      : null;
  }

  async saveBoard(record: BoardRecord, at: Date): Promise<void> {
    const data = {
      chatId: BigInt(record.chatId),
      topicId: record.topicId,
      messageId: record.messageId,
      contentHash: record.contentHash,
      pinned: record.pinned,
      updatedAt: at,
    };
    await this.prisma.departmentBoard.upsert({
      where: { departmentKey: record.departmentKey },
      create: { departmentKey: record.departmentKey, ...data },
      update: data,
    });
  }
}
