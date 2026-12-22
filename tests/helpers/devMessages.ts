import type { Store } from '../../src/store/types';
import type { MemoryStore } from './memoryStore';
import { testPrisma, usingPrisma } from './harness';

/** The `dev_messages` rows of either store, as the development session would read them from the database. */
export async function devRows(store: Store) {
  const rows = usingPrisma()
    ? await testPrisma().devMessage.findMany()
    : [...(store as MemoryStore).devMessages.values()].map(({ file, ...row }) => ({ ...row, fileId: file?.id ?? null, fileKind: file?.kind ?? null }));
  return rows
    .map((row) => ({ messageId: Number(row.telegramMessageId), text: row.text, replyText: row.replyText, fileId: row.fileId, fileKind: row.fileKind }))
    .sort((a, b) => a.messageId - b.messageId);
}

/** Sets read_at on one row, as the development session does. */
export async function markRead(store: Store, telegramMessageId: number, readAt: Date): Promise<void> {
  if (usingPrisma()) {
    await testPrisma().devMessage.update({ where: { telegramMessageId: BigInt(telegramMessageId) }, data: { readAt } });
    return;
  }
  [...(store as MemoryStore).devMessages.values()].find((row) => row.telegramMessageId === telegramMessageId)!.readAt = readAt;
}
