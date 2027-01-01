import { describe, expect, it } from 'vitest';
import { PATCH_NOTES } from '../../src/patchNotes';
import type { Started } from '../helpers/chatWeb';
import { text, tool } from '../helpers/fakeModel';
import { GROUP_ID, TG } from '../helpers/harness';
import { BOT_MENTION, groupText, privateText } from '../helpers/telegram';
import { AMINA, BEK, call, MEMBER, outcome, register, start } from '../helpers/webConversations';
import { amina, task, workspaces } from '../helpers/webTasks';

/** Every person and task here is invented. The harness starts on Sunday 8 November 2026, 13:00 in Berlin. */
const settings = async (server: Started, userId = AMINA): Promise<unknown> => outcome(await call(server, 'settings', {}, userId));

describe('the tiles and rows of the Settings page', () => {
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

    expect(await settings(server)).toEqual([200, { brief: { on: true, days: [1, 2, 3, 4, 5, 6, 7], time: '09:00' }, routines: 2, reminders: 1, nextReminder: '2026-11-10T17:00:00.000Z', notes: { enabled: true, count: 0 }, skills: 2, people: true }]);
    expect([...de.reads, ...uk.reads]).toEqual([]);

    await server.h.rawStore.routines.setBriefOn(AMINA, false);
    // The morning brief is the first of the routines, and the tile counts it while it is on.
    expect(await settings(server)).toMatchObject([200, { brief: { on: false }, routines: 1 }]);
  });

  it('give every release note, newest first, to whoever has a tier, and nothing to a stranger', async () => {
    const server = await start();
    const news = async (userId: number) => outcome(await call(server, 'news', {}, userId)) as [number, { notes?: { version: string; date: string; day: string; title: string; items: string[] }[] }];

    const [status, { notes }] = await news(MEMBER);

    expect([status, notes!.length, notes![0]!.version, notes!.at(-1)]).toEqual([
      200,
      PATCH_NOTES.length,
      '0.61',
      { version: '0.1', date: '9 Dec 2026', day: '2026-12-09', title: 'The member chat door', items: [expect.stringContaining('member chat door') as string] },
    ]);
    expect(await news(7999999)).toEqual([403, { state: 'not_available' }]);
  });

  it('say when the soonest of the own reminders that are on comes, and no time without one', async () => {
    const server = await start();
    const { rawStore, now } = server.h;
    const add = async (userId: number, due: string): Promise<string> =>
      (await rawStore.createChatReminder({ chatId: userId, threadId: null, createdBy: userId, createdByTier: 'exec', text: 'Stretch', dueAt: new Date(due), repeat: 'none', createdAt: now.value })).id;
    const next = async (): Promise<string> => ((await settings(server)) as [number, { nextReminder?: string }])[1].nextReminder ?? 'no time';
    await add(BEK, '2026-11-09T08:00:00.000Z');
    await rawStore.switchPrivateReminder(AMINA, await add(AMINA, '2026-11-09T09:00:00.000Z'), null, 20);
    const before = await next();

    // Past due and still waiting for their delivery, to the very moment: active, and not next.
    await add(AMINA, new Date(now.value.getTime() - 60_000).toISOString());
    await add(AMINA, now.value.toISOString());
    const due = await settings(server);

    await add(AMINA, '2026-11-12T08:00:00.000Z');
    await add(AMINA, '2026-11-10T17:00:00.000Z');

    expect([before, due, await next()]).toMatchObject(['no time', [200, { reminders: 2 }], '2026-11-10T17:00:00.000Z']);
    expect((due as [number, object])[1]).not.toHaveProperty('nextReminder');
  });

  it('are those a person has: no brief for an exec who gets none, and no brief, routines or People for a member', async () => {
    const server = await start({ ...withBrief, register: { ...register, brief: [AMINA, TG.stranger.id] } });
    await fill(server, MEMBER);

    expect(await settings(server, BEK)).toEqual([200, { routines: 0, reminders: 0, notes: { enabled: true, count: 0 }, skills: 0, people: true }]);
    expect(await settings(server, MEMBER)).toEqual([200, { reminders: 1, nextReminder: '2026-11-10T17:00:00.000Z', notes: { enabled: true, count: 0 }, skills: 2 }]);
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

  it('is not there without a pack, and cannot be set', async () => {
    const server = await start();

    expect(await shown(server)).toBeUndefined();
    expect(await flip(server, false)).toEqual([403, { state: 'not_available' }]);
    expect(await server.h.rawStore.stickers.isOff(AMINA)).toBe(false);
  });

  /** A message the model answers with one sticker_switch call; gives back what that call told the model. */
  const said = async ({ h }: Started, update: Parameters<Started['h']['send']>[0], input: object): Promise<unknown> => {
    const before = h.model.requests.length;
    h.model.script(tool('sticker_switch', input), text('Done.'));
    await h.send(update);
    return JSON.parse(h.model.toolResults(before + 1)[0]!.content as string);
  };

  it('is read and set in the private chat, for the person asking and nobody else', async () => {
    const server = await start({ stickers });

    expect(await said(server, privateText(TG.stranger, 'no more stickers'), { on: false })).toEqual({ on: false });
    expect([await shown(server, MEMBER), await shown(server)]).toEqual([false, true]);
    expect(await said(server, privateText(TG.stranger, 'do you send me stickers?'), {})).toEqual({ on: false });

    await said(server, privateText(TG.amina, 'no more stickers'), { on: false });
    await said(server, privateText(TG.amina, 'stickers again'), { on: true });
    expect([await shown(server), await shown(server, MEMBER)]).toEqual([true, false]);
  });

  it.each([
    ['in a group', groupText(TG.amina, GROUP_ID, `${BOT_MENTION} no more stickers`), 'only in the main private chat'],
    ['on words somebody else wrote', privateText(TG.amina, 'no more stickers', { forward_origin: { type: 'hidden_user', sender_user_name: 'Somebody', date: 1_794_000_000 } }), 'words of others'],
  ])('stays as it is when asked %s', async (_, update, why) => {
    const server = await start({ stickers });

    const { error } = (await said(server, update, { on: false })) as { error: string };
    expect(error).toContain(why);
    expect(await server.h.rawStore.stickers.isOff(AMINA)).toBe(false);
  });

  it('after a list of tasks, the sticker switch and a reminder change only as the person asks for them', async () => {
    const server = await start({ stickers });
    const { h } = server;
    await h.rawStore.createChatReminder({ chatId: AMINA, threadId: null, createdBy: AMINA, createdByTier: 'exec', text: 'Stretch', dueAt: new Date('2026-11-10T17:00:00.000Z'), repeat: 'none', createdAt: h.now.value });
    const state = async () => [
      await h.rawStore.stickers.isOff(AMINA),
      (await h.rawStore.listActiveChatReminders({ chatId: AMINA })).map((each) => each.text),
    ];
    const ran = async (words: string, ...calls: [string, object][]) => {
      h.model.script(tool('list_issues', {}), ...calls.map(([name, input]) => tool(name, input)), text('Done.'));
      await h.send(privateText(TG.amina, words));
    };
    const due = '2026-11-20T09:00:00+01:00';

    await ran(
      'what is open?',
      ['sticker_switch', { on: false }],
      ['set_reminder', { text: 'Pay', due, target: 'me' }],
      ['cancel_reminder', { reminder: 'Stretch' }],
    );
    expect(await state()).toEqual([false, ['Stretch']]);

    await ran('list my tasks and remind me to pay on the 20th at 9', ['set_reminder', { text: 'Pay', due, target: 'me' }]);
    expect(await state()).toEqual([false, ['Stretch', 'Pay']]);
  });

  it('is neither offered nor set in the chat without a pack', async () => {
    const server = await start();

    expect(await said(server, privateText(TG.amina, 'no more stickers'), { on: false })).toEqual({ error: 'This tool is not available here.' });
    expect(server.h.model.requests[0]!.tools!.map((each) => ('name' in each ? each.name : ''))).not.toContain('sticker_switch');
    expect(await server.h.rawStore.stickers.isOff(AMINA)).toBe(false);
  });
});
