import { describe, expect, it } from 'vitest';
import type { Started } from '../helpers/chatWeb';
import { TG } from '../helpers/harness';
import { AMINA, BEK, call, MEMBER, outcome, register, start } from '../helpers/webConversations';
import { amina, task, workspaces } from '../helpers/webTasks';

/** Every person and task here is invented. The harness starts on Sunday 8 November 2026, 13:00 in Berlin. */
const settings = async (server: Started, userId = AMINA): Promise<unknown> => outcome(await call(server, 'settings', {}, userId));

describe('the rows of the Settings page', () => {
  /** Two routines, two reminders and two skills of this person, one routine and one reminder of them off. */
  async function fill({ h: { rawStore, now } }: Started, userId: number): Promise<void> {
    const at = now.value;
    for (const [n, on] of [true, false].entries()) {
      await rawStore.routines.create(userId, { title: `Routine ${n}`, text: 'List what is late', days: [1], minuteOfDay: 540, quiet: false, on, dueAt: new Date('2026-11-09T08:00:00.000Z') }, 'refuse', at);
      const { id } = await rawStore.createChatReminder({ chatId: userId, threadId: null, createdBy: userId, createdByTier: 'exec', text: `Reminder ${n}`, dueAt: new Date('2026-11-10T17:00:00.000Z'), repeat: 'none', createdAt: at });
      if (!on) await rawStore.switchPrivateReminder(userId, id, null, 20);
      await rawStore.skills.create(userId, { name: `skill${n}`, text: 'List what is late' }, at);
    }
  }
  const withBrief = { register: { ...register, brief: [AMINA] }, brief: { build: () => Promise.reject(new Error('not asked')) }, briefHour: 9 };

  it('stand at once: the state of each comes without a question to Linear', async () => {
    const { linearClient, de, uk } = workspaces([task(1, 'Order the tea', amina, null)]);
    const server = await start({ ...withBrief, linearClient });
    await fill(server, AMINA);

    expect(await settings(server)).toEqual([200, { brief: { on: true, days: [1, 2, 3, 4, 5, 6, 7], time: '09:00' }, routines: 1, reminders: 1, notes: { enabled: true, count: 0 }, skills: 2, people: true }]);
    expect([...de.reads, ...uk.reads]).toEqual([]);

    await server.h.rawStore.routines.setBriefOn(AMINA, false);
    expect(await settings(server)).toMatchObject([200, { brief: { on: false } }]);
  });

  it('are those a person has: no brief for an exec who gets none, and no brief, routines or People for a member', async () => {
    const server = await start({ ...withBrief, register: { ...register, brief: [AMINA, TG.stranger.id] } });
    await fill(server, MEMBER);

    expect(await settings(server, BEK)).toEqual([200, { routines: 0, reminders: 0, notes: { enabled: true, count: 0 }, skills: 0, people: true }]);
    expect(await settings(server, MEMBER)).toEqual([200, { reminders: 1, notes: { enabled: true, count: 0 }, skills: 2 }]);
  });
});

describe('the switch Stickers from Rais', () => {
  const stickers = { stickers: { done: 'F-done' } };
  const shown = async (server: Started, userId = AMINA): Promise<unknown> => ((await settings(server, userId)) as [number, { stickers?: boolean }])[1].stickers;
  const flip = async (server: Started, on: unknown, userId = AMINA): Promise<unknown> => outcome(await call(server, 'stickerswitch', { on }, userId));

  it('is on until a person switches their own off, and takes nothing but yes or no', async () => {
    const server = await start({ stickers });
    expect(await shown(server)).toBe(true);

    expect(await flip(server, false)).toEqual([200, { on: false }]);
    expect([await shown(server), await shown(server, BEK)]).toEqual([false, true]);
    expect((await flip(server, 'true')) as unknown[]).toEqual([400, { state: 'bad_request' }]);
    expect(await flip(server, true)).toEqual([200, { on: true }]);
    expect(await shown(server)).toBe(true);
  });

  it('is refused to somebody without access, and nothing changes', async () => {
    const server = await start({ stickers });

    expect(await flip(server, false, 7999999)).toEqual([403, { state: 'not_available' }]);
    expect(await server.h.rawStore.stickers.isOff(7999999)).toBe(false);
  });

  it('is not there without a pack', async () => {
    const server = await start();

    expect(await shown(server)).toBeUndefined();
  });
});
