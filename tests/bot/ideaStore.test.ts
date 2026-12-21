import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { NewIdea, Store } from '../../src/store/types';
import { makeStore, testPrisma, usingPrisma } from '../helpers/harness';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date('2026-12-21T09:00:00.000Z');

let store: Store;

beforeEach(async () => {
  store = await makeStore();
});

function idea(title: string, at: Date = T0): NewIdea {
  return { createdAt: at, askerId: 42, chatId: 42, tier: 'member', title, summary: `${title} summary` };
}

describe('idea proposals per day', () => {
  it('refuses the fourth proposal of a day and counts again the next day', async () => {
    const taken = [];
    for (let i = 0; i < 4; i += 1) taken.push(await store.takeIdeaProposal(42, '2026-12-21', 3));
    expect(taken).toEqual([true, true, true, false]);
    expect(await store.takeIdeaProposal(7, '2026-12-21', 3)).toBe(true);
    expect(await store.takeIdeaProposal(42, '2026-12-22', 3)).toBe(true);
  });

  it('prunes the counts of earlier days only', async () => {
    await store.takeIdeaProposal(42, '2026-12-20', 3);
    await store.takeIdeaProposal(42, '2026-12-21', 3);
    expect(await store.pruneIdeaProposalUsage('2026-12-21')).toBe(1);
    const results = [];
    for (let i = 0; i < 4; i += 1) results.push(await store.takeIdeaProposal(42, '2026-12-21', 2));
    expect(results).toEqual([true, false, false, false]);
  });
});

describe('idea decisions', () => {
  it('changes the status of a new idea once', async () => {
    const saved = await store.createIdea(idea('Export'));
    expect(saved.status).toBe('new');
    expect(await store.decideIdea(saved.id, 'taken', T0)).toBe(true);
    expect(await store.decideIdea(saved.id, 'skipped', new Date(T0.getTime() + DAY))).toBe(false);
    const [row] = await store.listIdeas({ limit: 5 });
    expect(row).toMatchObject({ id: saved.id, status: 'taken', decidedAt: T0 });
  });
});

describe('idea listing', () => {
  it('filters by status and notified and lists the newest first', async () => {
    const a = await store.createIdea(idea('Alpha', new Date(T0.getTime() - 2 * DAY)));
    const b = await store.createIdea(idea('Bravo', new Date(T0.getTime() - DAY)));
    await store.createIdea(idea('Charlie', T0));
    await store.decideIdea(a.id, 'skipped', T0);
    await store.markIdeasNotified([b.id], T0);

    const titles = async (filter: Parameters<Store['listIdeas']>[0]) => (await store.listIdeas(filter)).map((i) => i.title);
    expect(await titles({ limit: 10 })).toEqual(['Charlie', 'Bravo', 'Alpha']);
    expect(await titles({ status: 'new', limit: 10 })).toEqual(['Charlie', 'Bravo']);
    expect(await titles({ status: 'new', notified: false, limit: 10 })).toEqual(['Charlie']);
    expect(await titles({ notified: true, limit: 10 })).toEqual(['Bravo']);
    expect(await titles({ limit: 2 })).toEqual(['Charlie', 'Bravo']);
    const notified = (await store.listIdeas({ limit: 10 })).map((i) => [i.title, i.notifiedAt]);
    expect(notified).toEqual([['Charlie', null], ['Bravo', T0], ['Alpha', null]]);
  });
});

describe('idea listing order and ids', () => {
  it('keeps the oldest ideas under the limit with order oldest, and lists only the given ids', async () => {
    const a = await store.createIdea(idea('Alpha', new Date(T0.getTime() - 3 * DAY)));
    await store.createIdea(idea('Bravo', new Date(T0.getTime() - 2 * DAY)));
    const c = await store.createIdea(idea('Charlie', new Date(T0.getTime() - DAY)));

    const titles = async (filter: Parameters<Store['listIdeas']>[0]) => (await store.listIdeas(filter)).map((i) => i.title);
    expect(await titles({ limit: 2, order: 'oldest' })).toEqual(['Alpha', 'Bravo']);
    expect(await titles({ limit: 2 })).toEqual(['Charlie', 'Bravo']);
    expect(await titles({ ids: [c.id, a.id], limit: 10 })).toEqual(['Charlie', 'Alpha']);
    expect(await titles({ ids: [], limit: 10 })).toEqual([]);
  });
});

describe('idea purge', () => {
  it('deletes decided ideas older than the date and keeps new ones', async () => {
    const old = await store.createIdea(idea('Old decided', new Date(T0.getTime() - 300 * DAY)));
    const fresh = await store.createIdea(idea('Fresh decided', new Date(T0.getTime() - 300 * DAY)));
    await store.createIdea(idea('Old new', new Date(T0.getTime() - 300 * DAY)));
    await store.decideIdea(old.id, 'taken', new Date(T0.getTime() - 200 * DAY));
    await store.decideIdea(fresh.id, 'skipped', new Date(T0.getTime() - 10 * DAY));

    expect(await store.purgeIdeas(new Date(T0.getTime() - 180 * DAY))).toBe(1);
    const left = (await store.listIdeas({ limit: 10 })).map((i) => i.title).sort();
    expect(left).toEqual(['Fresh decided', 'Old new']);
    expect((await store.listIdeas({ status: 'new', limit: 10 })).map((i) => i.title)).toEqual(['Old new']);
  });
});
