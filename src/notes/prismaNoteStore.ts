import { randomUUID } from 'node:crypto';
import { Prisma, type MemoryChange, type MemoryNote, type PrismaClient } from '@prisma/client';
import { MEMORY_MS, UNDO_MS } from '../memory/constants';
import type { ConversationId } from '../store/types';
import { sameNote } from './text';
import { NOTES_MAX, type Note, type NoteChange, type NoteStore, type NoteVerb, type RememberResult, type ShownNoteChange, type UndoResult } from './types';

type Tx = Prisma.TransactionClient;

/** The note before a change. */
interface Previous {
  text: string;
  conversationId: ConversationId;
  at: string;
}

const previousOf = (note: MemoryNote): Prisma.InputJsonObject => ({ text: note.text, conversationId: note.conversationId, at: note.notedAt.toISOString() });
const previousIn = (change: MemoryChange | null): Previous | null => (change?.previous ?? null) as unknown as Previous | null;
const shown = ({ id, verb, text }: MemoryChange): NoteChange => ({ id, verb: verb as NoteVerb, text: text ?? '' });

/** Rolls back an undo of several notes that do not all fit. */
class NotesFull extends Error {}

/** The notes in Postgres. Every write of one person's notes holds that person's lock, so the limit and the versions hold. */
export class PrismaNoteStore implements NoteStore {
  constructor(private readonly prisma: PrismaClient) {}

  async list(userId: number): Promise<{ enabled: boolean; notes: Note[] }> {
    const [enabled, notes] = await Promise.all([isEnabled(this.prisma, userId), visible(this.prisma, userId)]);
    const ids = notes.flatMap((note) => note.conversationId ?? []);
    const chats = await this.prisma.conversation.findMany({ where: { userId: BigInt(userId), id: { in: ids } }, select: { id: true, title: true } });
    return { enabled, notes: notes.map((note) => toNote(note, new Map(chats.map((chat) => [chat.id, chat.title])))) };
  }

  remember(userId: number, { text, replaces, conversationId, now }: Parameters<NoteStore['remember']>[1]): Promise<RememberResult> {
    return this.locked(userId, async (tx): Promise<RememberResult> => {
      if (!(await isEnabled(tx, userId))) return { state: 'off' };
      // Held until the commit: a delete of the chat comes wholly before this and is seen, or after it and hides the note.
      if (conversationId !== null) {
        const open = await tx.$queryRaw<unknown[]>`
          SELECT 1 FROM "conversations" WHERE "id" = ${conversationId}::uuid AND "user_id" = ${BigInt(userId)} AND "kind" = 'chat' AND "deleted_at" IS NULL FOR SHARE`;
        if (open.length === 0) return { state: 'closed' };
      }
      const notes = await visible(tx, userId);
      const old = replaces === undefined ? undefined : notes.find((note) => note.id === replaces);
      if (replaces !== undefined && old === undefined) return { state: 'gone' };
      if (notes.some((note) => sameNote(note.text, text))) return { state: 'same' };
      if (old !== undefined) {
        const version = old.version + 1;
        await tx.memoryNote.update({ where: { id: old.id }, data: { text, conversationId, version, notedAt: now } });
        await settle(tx, old.id);
        return { state: 'done', change: await note(tx, { userId, noteId: old.id, verb: 'updated', text, previous: previousOf(old), version, now }) };
      }
      if (await isFull(tx, userId)) return { state: 'full' };
      const created = await tx.memoryNote.create({ data: { id: randomUUID(), userId: BigInt(userId), text, conversationId, notedAt: now, createdAt: now } });
      return { state: 'done', change: await note(tx, { userId, noteId: created.id, verb: 'remembered', text, version: created.version, now }) };
    });
  }

  forget(userId: number, which: readonly string[] | 'all', now: Date): Promise<NoteChange[]> {
    return this.locked(userId, async (tx) => {
      const going = (await visible(tx, userId)).filter((row) => which === 'all' || which.includes(row.id));
      const changes: NoteChange[] = [];
      for (const old of going) {
        await remove(tx, old.id);
        changes.push(await note(tx, { userId, noteId: old.id, verb: 'forgot', text: old.text, previous: previousOf(old), version: old.version + 1, now }));
      }
      return changes;
    });
  }

  edit(userId: number, id: string, version: number, text: string, now: Date): Promise<Note | 'changed' | 'gone'> {
    return this.locked(userId, async (tx) => {
      const old = (await visible(tx, userId)).find((row) => row.id === id);
      if (old === undefined) return 'gone';
      if (old.version !== version) return 'changed';
      const saved = await tx.memoryNote.update({ where: { id }, data: { text, version: version + 1, notedAt: now } });
      await settle(tx, id);
      const chat = saved.conversationId === null ? null : await tx.conversation.findUnique({ where: { id: saved.conversationId }, select: { id: true, title: true } });
      return toNote(saved, new Map(chat === null ? [] : [[chat.id, chat.title]]));
    });
  }

  undo(userId: number, change: string, now: Date): Promise<UndoResult> {
    return this.locked(userId, async (tx) => takeBack(tx, userId, change, now));
  }

  async revert(userId: number, changes: readonly string[], before: readonly Note[]): Promise<void> {
    await this.locked(userId, async (tx) => {
      const rows = await tx.memoryChange.findMany({ where: { id: { in: [...changes] }, userId: BigInt(userId) }, orderBy: { version: 'asc' } });
      for (const id of new Set(rows.map((row) => row.noteId))) {
        const own = rows.filter((row) => row.noteId === id);
        const last = own.at(-1)!;
        const now = await tx.memoryNote.findUnique({ where: { id }, select: { version: true } });
        // The note is gone, so its words of the turn must not come back with what the person did to it since either.
        if (now === null) await tx.memoryChange.deleteMany({ where: { noteId: id, userId: BigInt(userId), version: { gte: own[0]!.version } } });
        // What the person asked to forget stays forgotten.
        if (last.verb === 'forgot' || now?.version !== last.version) continue;
        // A later change of the turn has cleared what the first one would put back.
        const kept = before.find((note) => note.id === id);
        const old = previousIn(own[0]!) ?? (kept === undefined ? null : { text: kept.text, conversationId: kept.source?.conversation ?? null, at: kept.at.toISOString() });
        if (old === null) {
          await remove(tx, id);
          continue;
        }
        await tx.memoryNote.update({ where: { id }, data: { text: old.text, conversationId: old.conversationId, version: last.version + 1, notedAt: new Date(old.at) } });
      }
      await tx.memoryChange.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } });
    });
  }

  async undoForgotten(userId: number, changes: readonly string[], now: Date): Promise<{ state: 'undone'; count: number } | { state: 'gone' | 'full' }> {
    try {
      const count = await this.locked(userId, async (tx) => {
        const rows = await tx.memoryChange.findMany({ where: { id: { in: [...changes] }, userId: BigInt(userId), verb: 'forgot' }, select: { id: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
        let back = 0;
        for (const { id } of rows) {
          const { state } = await takeBack(tx, userId, id, now);
          if (state === 'full') throw new NotesFull();
          if (state === 'undone') back += 1;
        }
        return back;
      });
      return count === 0 ? { state: 'gone' } : { state: 'undone', count };
    } catch (error) {
      if (error instanceof NotesFull) return { state: 'full' };
      throw error;
    }
  }

  restore(userId: number, id: string, now: Date): Promise<UndoResult> {
    return this.locked(userId, async (tx) => {
      const forgot = await tx.memoryChange.findFirst({ where: { noteId: id, userId: BigInt(userId), verb: 'forgot', undoneAt: null }, orderBy: { version: 'desc' }, select: { id: true } });
      return forgot === null ? { state: 'gone' } : takeBack(tx, userId, forgot.id, now);
    });
  }

  clear(userId: number): Promise<number> {
    return this.locked(userId, async (tx) => {
      await tx.memoryChange.deleteMany({ where: { userId: BigInt(userId) } });
      return (await tx.memoryNote.deleteMany({ where: { userId: BigInt(userId) } })).count;
    });
  }

  async setEnabled(userId: number, enabled: boolean): Promise<void> {
    await this.locked(userId, (tx) => tx.memorySetting.upsert({ where: { userId: BigInt(userId) }, create: { userId: BigInt(userId), enabled }, update: { enabled } }));
  }

  async placeChanges(userId: number, changes: readonly string[], messageId: number): Promise<void> {
    if (changes.length > 0) await this.prisma.memoryChange.updateMany({ where: { id: { in: [...changes] }, userId: BigInt(userId) }, data: { messageId } });
  }

  changesOf(userId: number, messageIds: readonly number[], now: Date): Promise<Map<number, ShownNoteChange[]>> {
    return this.changesUnder(userId, messageIds, now, false);
  }

  /** With `withAway` also the forgotten notes whose source chat was deleted since: a line in Telegram still counts them. */
  private async changesUnder(userId: number, messageIds: readonly number[], now: Date, withAway: boolean): Promise<Map<number, ShownNoteChange[]>> {
    const rows = messageIds.length === 0 ? [] : await this.prisma.memoryChange.findMany({ where: { userId: BigInt(userId), messageId: { in: [...messageIds] }, undoneAt: null, text: { not: null } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    const found = new Map<number, ShownNoteChange[]>();
    if (rows.length === 0) return found;
    const notes = new Map((await visible(this.prisma, userId)).map((row) => [row.id, row]));
    const away = await deletedAmong(this.prisma, rows.map((row) => previousIn(row)?.conversationId ?? null));
    for (const row of rows) {
      const current = notes.get(row.noteId);
      // What came from a deleted chat stays away with it, as in `takeBack`.
      const sourceAway = away.has(previousIn(row)?.conversationId ?? null);
      // The line of a note whose chat is deleted is hidden with it.
      if (row.verb !== 'forgot' && current === undefined) continue;
      const undoable = row.verb === 'forgot' ? (withAway || !sourceAway) && current === undefined && inTime(row, now) : current?.version === row.version && (row.verb === 'remembered' || (row.previous !== null && !sourceAway));
      if (row.verb === 'forgot' && !undoable) continue;
      found.set(row.messageId!, [...(found.get(row.messageId!) ?? []), { ...shown(row), undoable }]);
    }
    return found;
  }

  async besideChange(userId: number, change: string, now: Date): Promise<ShownNoteChange[]> {
    const messageId = (await this.prisma.memoryChange.findFirst({ where: { id: change, userId: BigInt(userId) }, select: { messageId: true } }))?.messageId;
    return messageId === null || messageId === undefined ? [] : ((await this.changesUnder(userId, [messageId], now, true)).get(messageId) ?? []);
  }

  async sweep(now: Date): Promise<number> {
    const ended = await this.prisma.memoryChange.updateMany({ where: { verb: 'forgot', text: { not: null }, createdAt: { lte: new Date(now.getTime() - UNDO_MS) } }, data: { text: null, previous: Prisma.DbNull } });
    const old = await this.prisma.memoryChange.deleteMany({ where: { createdAt: { lte: new Date(now.getTime() - MEMORY_MS) } } });
    return ended.count + old.count;
  }

  private locked<T>(userId: number, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('memory_notes', ${BigInt(userId)}))`;
      return work(tx);
    });
  }
}

/**
 * Part of the purge of conversations, in its transaction: the notes that came from a deleted one go, with every trace of
 * them. One removed for its age keeps its notes, which then name no chat; what its answers did goes with the answers.
 */
export async function purgeNotesOf(tx: Tx, purged: readonly string[], deleted: readonly string[]): Promise<void> {
  await tx.$executeRaw`DELETE FROM "memory_changes" c USING "chat_messages" m WHERE m."conversation_id" = ANY(${purged}::uuid[]) AND m."chat_id" = c."user_id" AND m."message_id" = c."message_id"`;
  if (deleted.length === 0) return;
  await tx.$executeRaw`DELETE FROM "memory_changes" WHERE "note_id" IN (SELECT "id" FROM "memory_notes" WHERE "conversation_id" = ANY(${deleted}::uuid[]))`;
  await tx.$executeRaw`DELETE FROM "memory_changes" WHERE "verb" = 'forgot' AND ("previous"->>'conversationId')::uuid = ANY(${deleted}::uuid[])`;
  await tx.$executeRaw`UPDATE "memory_changes" SET "previous" = NULL WHERE ("previous"->>'conversationId')::uuid = ANY(${deleted}::uuid[])`;
  await tx.$executeRaw`DELETE FROM "memory_notes" WHERE "conversation_id" = ANY(${deleted}::uuid[])`;
}

async function isEnabled(db: Tx, userId: number): Promise<boolean> {
  return (await db.memorySetting.findUnique({ where: { userId: BigInt(userId) } }))?.enabled ?? true;
}

/** The person's notes, newest first, without those whose conversation is deleted. */
async function visible(db: Tx, userId: number): Promise<MemoryNote[]> {
  const notes = await db.memoryNote.findMany({ where: { userId: BigInt(userId) }, orderBy: [{ notedAt: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }] });
  const hidden = await deletedAmong(db, notes.map((row) => row.conversationId));
  return notes.filter((row) => !hidden.has(row.conversationId));
}

/** Which of these conversations are deleted; the main chat never is. */
async function deletedAmong(db: Tx, conversations: readonly ConversationId[]): Promise<ReadonlySet<ConversationId>> {
  const rows = await db.conversation.findMany({ where: { id: { in: conversations.flatMap((id) => id ?? []) }, deletedAt: { not: null } }, select: { id: true } });
  return new Set(rows.map((row) => row.id));
}

/** Whether the person has all the notes they may have. Hidden ones count, so a deleted chat can always bring its notes back. */
const isFull = async (tx: Tx, userId: number): Promise<boolean> => (await tx.memoryNote.count({ where: { userId: BigInt(userId) } })) >= NOTES_MAX;

function toNote({ id, text, version, notedAt, conversationId }: MemoryNote, titles: ReadonlyMap<string, string>): Note {
  const title = conversationId === null ? null : titles.get(conversationId);
  return { id, text, version, at: notedAt, ...(title === undefined ? {} : { source: { conversation: conversationId, title } }) };
}

async function note(tx: Tx, { userId, noteId, verb, text, previous, version, now }: { userId: number; noteId: string; verb: NoteVerb; text: string; previous?: Prisma.InputJsonObject; version: number; now: Date }): Promise<NoteChange> {
  return shown(await tx.memoryChange.create({ data: { id: randomUUID(), userId: BigInt(userId), noteId, verb, text, version, createdAt: now, ...(previous === undefined ? {} : { previous }) } }));
}

/** What earlier changes of a note would put back is of no use once it has moved on. */
async function settle(tx: Tx, noteId: string): Promise<void> {
  await tx.memoryChange.updateMany({ where: { noteId }, data: { previous: Prisma.DbNull } });
}

/** Deletes a note and the text of it in every change. */
async function remove(tx: Tx, noteId: string): Promise<void> {
  await tx.memoryChange.updateMany({ where: { noteId }, data: { text: null, previous: Prisma.DbNull } });
  await tx.memoryNote.delete({ where: { id: noteId } });
}

const inTime = (change: MemoryChange, now: Date): boolean => change.createdAt.getTime() > now.getTime() - UNDO_MS;

async function takeBack(tx: Tx, userId: number, id: string, now: Date): Promise<UndoResult> {
  const read = () => tx.memoryChange.findFirst({ where: { id, userId: BigInt(userId) } });
  // Held as in `remember`: what came from a deleted chat stays away with it. Everything else is read behind this lock, since a purge of the chat may have cleared it meanwhile.
  const source = previousIn(await read())?.conversationId ?? null;
  if (source !== null) {
    const chat = await tx.$queryRaw<{ deleted: boolean }[]>`SELECT "deleted_at" IS NOT NULL AS "deleted" FROM "conversations" WHERE "id" = ${source}::uuid FOR SHARE`;
    if (chat[0]?.deleted === true) return { state: 'gone' };
  }
  const change = await read();
  if (change === null || change.undoneAt !== null || change.text === null) return { state: 'gone' };
  const { noteId } = change;
  const verb = change.verb as NoteVerb;
  const current = (await visible(tx, userId)).find((row) => row.id === noteId);
  const done = async (text: string): Promise<UndoResult> => {
    await tx.memoryChange.update({ where: { id: change.id }, data: { undoneAt: now, text: null, previous: Prisma.DbNull } });
    return { state: 'undone', verb, text, noteId };
  };
  if (verb === 'remembered') {
    if (current?.version !== change.version) return { state: 'gone' };
    await remove(tx, noteId);
    return done(change.text);
  }
  const before = previousIn(change);
  if (before === null) return { state: 'gone' };
  const back = { text: before.text, conversationId: before.conversationId, notedAt: new Date(before.at), version: change.version + 1 };
  if (verb === 'updated') {
    if (current?.version !== change.version) return { state: 'gone' };
    await tx.memoryNote.update({ where: { id: noteId }, data: back });
    return done(before.text);
  }
  if (!inTime(change, now) || (await tx.memoryNote.count({ where: { id: noteId } })) > 0) return { state: 'gone' };
  if (await isFull(tx, userId)) return { state: 'full' };
  await tx.memoryNote.create({ data: { id: noteId, userId: BigInt(userId), ...back, createdAt: back.notedAt } });
  return done(before.text);
}
