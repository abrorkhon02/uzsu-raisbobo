import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { NewDevMessage, Store } from '../../src/store/types';
import { devRows, markRead } from '../helpers/devMessages';
import { makeStore, testPrisma, usingPrisma } from '../helpers/harness';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const CUTOFF = new Date('2026-12-21T09:00:00.000Z');

let store: Store;

beforeEach(async () => {
  store = await makeStore();
});

function message(telegramMessageId: number, over: Partial<NewDevMessage> = {}): NewDevMessage {
  return { createdAt: CUTOFF, telegramMessageId, text: `note ${telegramMessageId}`, replyText: null, file: null, ...over };
}

describe('development messages in the store', () => {
  it('stores one row per Telegram message and returns null for the second write', async () => {
    const first = await store.createDevMessage(message(7, { replyText: 'Dev: done', file: { id: 'f1', kind: 'voice' } }));
    const second = await store.createDevMessage(message(7, { text: 'again' }));

    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(second).toBeNull();
    expect(await devRows(store)).toEqual([{ messageId: 7, text: 'note 7', replyText: 'Dev: done', fileId: 'f1', fileKind: 'voice' }]);
  });

  it('prunes only rows read before the cutoff', async () => {
    for (const id of [1, 2, 3]) await store.createDevMessage(message(id));
    await markRead(store, 1, new Date(CUTOFF.getTime() - 1));
    await markRead(store, 2, CUTOFF);

    expect(await store.pruneDevMessages(CUTOFF)).toBe(1);
    expect((await devRows(store)).map((row) => row.messageId)).toEqual([2, 3]);
  });
});
