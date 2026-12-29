import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaStore } from '../../src/store/prismaStore';
import { testPrisma, truncateAll } from '../helpers/harness';

const DAY = '2026-10-28';
let store: PrismaStore;

beforeEach(async () => {
  await truncateAll(testPrisma());
  store = new PrismaStore(testPrisma());
});
afterAll(async () => {
  await testPrisma().$disconnect();
});

describe('the one sticker a day', () => {
  it('goes to one of many claims at once, for a chat and for a person, and to a new day again', async () => {
    const chats = await Promise.all([1, 2, 3, 4].map((person) => store.stickers.claim(DAY, -100, person)));
    const persons = await Promise.all([-201, -202, -203, -204].map((chat) => store.stickers.claim(DAY, chat, 9)));

    expect([chats.filter(Boolean).length, persons.filter(Boolean).length]).toEqual([1, 1]);
    expect(await new PrismaStore(testPrisma()).stickers.claim(DAY, -100, 8)).toBe(false);
    expect(await store.stickers.claim('2026-10-29', -100, 9)).toBe(true);
  });

  it('keeps the switch and counts different tasks, and forgets only the days before the given one', async () => {
    await store.stickers.setOff(1, true);
    await store.stickers.setOff(1, true);
    expect([await store.stickers.isOff(1), await store.stickers.isOff(2)]).toEqual([true, false]);
    expect([await store.stickers.finished(1, DAY, 'a'), await store.stickers.finished(1, DAY, 'a'), await store.stickers.finished(1, DAY, 'b')]).toEqual([1, 1, 2]);
    await store.stickers.claim(DAY, -100, 1);

    await store.stickers.prune(DAY);
    expect(await store.stickers.claim(DAY, -100, 1)).toBe(false);
    await store.stickers.prune('2026-10-29');

    expect([await store.stickers.claim(DAY, -100, 1), await store.stickers.finished(1, DAY, 'c'), await store.stickers.isOff(1)]).toEqual([true, 1, true]);
  });
});
