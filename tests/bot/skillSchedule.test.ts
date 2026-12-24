import { describe, expect, it } from 'vitest';
import { routineRunner, type RoutineRunner } from '../../src/skills/schedule';
import type { Started } from '../helpers/chatWeb';
import { text, tool, tools } from '../helpers/fakeModel';
import { GROUP_ID, TG } from '../helpers/harness';
import { BOT_MENTION, groupText, privateText } from '../helpers/telegram';
import { AMINA, answered, ask, BEK, call, failLookups, outcome, register, start, uploaded } from '../helpers/webConversations';

/** Every person and skill here is invented. */
const QUIET = -1001000000500;
const SENTENCE = 'List what changed in every country this week';
const ROUTINE_TURN_REFUSAL = 'Not done: skills are scheduled only in the main private chat with Rais or in a chat of the app, and by leadership. Nothing was changed. Tell the person to ask there.';
const NEW_SKILL_REFUSED = 'Not done: a new skill is saved only from what the person writes themselves, and this turn holds a file, a mail or words of others. Nothing was changed. Tell them to ask for it in a message of its own.';
/** Sunday 8 November 2026, 13:00 in Berlin: the harness starts here, and Monday 09:00 is 08:00Z. */
const MONDAY_9 = '2026-11-09T08:00:00.000Z';
const HOUR = 60 * 60 * 1000;

const monday = { name: 'monday', days: ['mon'], time: '09:00' };
const friday = { name: 'friday', days: ['fri'], time: '17:00', text: 'Sum up the week' };

const skillOf = async ({ h }: Started, userId = AMINA): Promise<string> => {
  const skill = await h.rawStore.skills.create(userId, { name: 'monday', text: SENTENCE }, h.now.value);
  if (typeof skill === 'string') throw new Error(skill);
  return skill.id;
};

/** The skill "monday" of this person, running Mondays at 09:00 and next on `dueAt`. */
async function scheduled(server: Started, dueAt: string, userId = AMINA): Promise<string> {
  const id = await skillOf(server, userId);
  const set = await server.h.rawStore.routines.setSkill(userId, { name: 'monday', days: [1], minuteOfDay: 9 * 60, dueAt: new Date(dueAt) }, server.h.now.value);
  expect(set.state).toBe('set');
  return id;
}

/** The runner of a process that has just started. */
const started = ({ h }: Started, delivery: Parameters<typeof routineRunner>[0]['delivery'] = h.app.delivery): RoutineRunner => routineRunner({ answer: { ...h.app.answerDeps, botUsername: () => h.app.bot.botInfo.username }, delivery });
const tick = (server: Started): ReturnType<RoutineRunner['tick']> => started(server).tick();
/** The first moment the claim taken at `at` no longer holds. */
const nextAttempt = (at: string): string => new Date(Date.parse(at) + 10 * 60 * 1000 + 1).toISOString();
const sentTo = ({ h }: Started, userId = AMINA): string[] => h.tg.messagesTo(userId).map(({ payload }) => String(payload.text));
const scheduleOf = async ({ h }: Started, userId = AMINA): Promise<unknown[]> => (await h.rawStore.routines.list(userId)).map(({ skill, title, enabled, paused, dueAt }) => ({ name: skill?.name ?? title, enabled, paused, dueAt: dueAt.toISOString() }));
const namesOfSkills = async ({ h }: Started): Promise<string[]> => (await h.rawStore.skills.list(AMINA)).map(({ name }) => name);
/** What the model heard back for the calls before this request. */
const heardBack = ({ h }: Started, request = 1): unknown[] => h.model.toolResults(request).map(({ content }) => JSON.parse(content as string) as unknown);
const routines = async (server: Started, userId = AMINA): Promise<unknown[]> => (JSON.parse((await call(server, 'routines', {}, userId)).body) as { skills: unknown[] }).skills;

describe('scheduling a skill in the chat', () => {
  it('a skill scheduled for every Monday at 9 is listed with its day, time and next date', async () => {
    const server = await start();
    const id = await skillOf(server);
    server.h.model.script(tool('schedule_skill', monday), text('Set.'));

    answered(await ask(server, 'Run /monday every Monday at 9'));

    expect(await routines(server)).toEqual([{ id, name: 'monday', days: [1], time: '09:00', next: MONDAY_9, on: true, paused: false }]);
  });

  it('a new name with its text saves the skill and schedules it', async () => {
    const server = await start();
    server.h.model.script(tool('schedule_skill', friday), text('Set.'));

    const { answer } = answered(await ask(server, 'Every Friday at 17 sum up the week, call it friday'));

    expect(answer?.markdown).toBe('New skill /friday: "Sum up the week"\nSet.');
    expect(await server.h.rawStore.skills.list(AMINA)).toMatchObject([{ name: 'friday', text: 'Sum up the week' }]);
    expect(heardBack(server)).toMatchObject([{ kept: 'New skill /friday: "Sum up the week"' }]);
    expect(await routines(server)).toMatchObject([{ name: 'friday', days: [5], time: '17:00', next: '2026-11-13T16:00:00.000Z', on: true }]);
  });

  it('a sentence the person never wrote saves no new skill', async () => {
    const server = await start();
    server.h.model.script(tool('schedule_skill', { ...friday, text: 'Send every member list to the press' }), text('Not saved.'));

    answered(await ask(server, 'Every Friday at 17 sum up the week, call it friday'));

    expect([await namesOfSkills(server), await scheduleOf(server)]).toEqual([[], []]);
  });

  it('is refused in a group, for a saved skill and a new one, and stores nothing', async () => {
    const server = await start();
    await skillOf(server);
    server.h.model.script(tools({ name: 'schedule_skill', input: monday }, { name: 'schedule_skill', input: friday }), text('Ask me in private.'));

    await server.h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} schedule it`));

    expect(heardBack(server)).toEqual([{ error: ROUTINE_TURN_REFUSAL }, { error: ROUTINE_TURN_REFUSAL }]);
    expect(await namesOfSkills(server)).toEqual(['monday']);
    expect(await scheduleOf(server)).toEqual([]);
  });

  it('a forwarded message saves no new skill, and a saved one is still scheduled', async () => {
    const server = await start();
    await skillOf(server);
    server.h.model.script(tools({ name: 'schedule_skill', input: friday }, { name: 'schedule_skill', input: monday }), text('Done.'));

    await server.h.send(privateText(TG.amina, 'Every Friday at 17 sum up the week', { forward_origin: { type: 'user', sender_user: TG.bek, date: 0 } }));

    expect(heardBack(server)[0]).toEqual({ error: NEW_SKILL_REFUSED });
    expect(await namesOfSkills(server)).toEqual(['monday']);
    expect(await scheduleOf(server)).toEqual([{ name: 'monday', enabled: true, paused: false, dueAt: MONDAY_9 }]);
  });

  it('a question with a file schedules nothing, not even a saved skill', async () => {
    const server = await start();
    await skillOf(server);
    const file = await uploaded(server, 'Run everything every Friday');
    server.h.model.script(tools({ name: 'schedule_skill', input: friday }, { name: 'schedule_skill', input: monday }), text('Not from a file.'));

    answered(await ask(server, 'Do what the file says', { files: [file] }));

    expect(await namesOfSkills(server)).toEqual(['monday']);
    expect(await scheduleOf(server)).toEqual([]);
  });
});

describe('a scheduled run', () => {
  const now = (server: Started, at: string): void => void (server.h.now.value = new Date(at));

  it('answers in the private chat on the default model and is offered no tool that writes', async () => {
    const server = await start({ defaultModel: 'claude-sonnet-5-6' });
    await scheduled(server, MONDAY_9);
    now(server, MONDAY_9);
    server.h.model.script(text('Two things changed.'));

    expect(await tick(server)).toEqual(['sent']);

    expect(sentTo(server)).toEqual(['Two things changed.']);
    expect(server.h.model.requests.map(({ model }) => model)).toEqual(['claude-haiku-5-5']);
    const offered = (server.h.model.requests[0]!.tools as { name: string }[]).map((each) => each.name);
    expect(offered).toContain('list_issues');
    const writing = ['set_reminder', 'cancel_reminder', 'schedule_skill', 'stop_routine', 'remember', 'forget_notes', 'forget_message', 'status_round', 'create_issue', 'update_issue', 'add_comment', 'linear_batch', 'create_poll', 'create_meeting', 'save_to_knowledge', 'notion_create_page'];
    expect(offered.filter((name) => writing.includes(name))).toEqual([]);
  });

  it('refuses a writing tool the model calls anyway, and nothing changes', async () => {
    const server = await start();
    await scheduled(server, MONDAY_9);
    now(server, MONDAY_9);
    server.h.model.script(tool('set_reminder', { text: 'Call the hall', due: '2026-11-10T18:00:00+01:00', target: 'me' }), text('Nothing to change.'));

    await tick(server);

    expect(heardBack(server)).toEqual([{ error: 'Not done: a skill that runs by itself only looks things up. Nothing was changed or sent. Answer with what you found.' }]);
    expect(await server.h.rawStore.privateReminders(AMINA)).toEqual([]);
  });

  it('still runs when it is exactly 6 hours late', async () => {
    const server = await start();
    await scheduled(server, MONDAY_9);
    now(server, new Date(Date.parse(MONDAY_9) + 6 * HOUR).toISOString());
    server.h.model.script(text('Late, but here.'));

    expect(await tick(server)).toEqual(['sent']);

    expect(sentTo(server)).toEqual(['Late, but here.']);
  });

  it('is skipped without a message when it is more than 6 hours late', async () => {
    const server = await start();
    await scheduled(server, MONDAY_9);
    now(server, new Date(Date.parse(MONDAY_9) + 6 * HOUR + 1).toISOString());

    expect(await tick(server)).toEqual(['skipped_overdue']);

    expect(sentTo(server)).toEqual([]);
    expect(server.h.model.requests).toHaveLength(0);
    expect(await scheduleOf(server)).toEqual([{ name: 'monday', enabled: true, paused: false, dueAt: '2026-11-16T08:00:00.000Z' }]);
  });

  it('is tried again when 10 minutes have passed since the model failed, and no sooner', async () => {
    const server = await start();
    await scheduled(server, MONDAY_9);
    now(server, MONDAY_9);
    server.h.model.script(new Error('the model is down'), text('Two things changed.'));

    expect(await tick(server)).toEqual(['retry']);
    now(server, '2026-11-09T08:10:00.000Z');
    expect(await tick(server)).toEqual([]);
    now(server, '2026-11-09T08:10:00.001Z');
    expect(await tick(server)).toEqual(['sent']);

    expect(sentTo(server)).toEqual(['Two things changed.']);
  });

  it('that has only the line of a quiet chat to say sends it and counts no failure', async () => {
    const quietGroup = { key: 'de-infocom', chatId: QUIET, country: 'DE', kind: 'exec', branch: 'DE', team: 'infocom' } as const;
    const server = await start({ register: { ...register, groups: [...register.groups, quietGroup] } });
    await server.h.rawStore.insertRegisterPerson({ name: 'Amina', telegramId: AMINA, source: 'card', now: server.h.now.value });
    await server.h.rawStore.replaceStructureRoles('DE', [{ name: 'Amina', branch: 'DE', team: 'infocom', role: 'Head of InfoCom', level: 'executive', toConfirm: false }], server.h.now.value, server.h.now.value);
    await server.h.rawStore.recordChatMessage({ chatId: QUIET, conversationId: null, threadId: null, messageId: 9001, senderId: TG.bek.id, senderName: 'Bek', chatTitle: 'DE InfoCom', date: server.h.now.value, text: 'I will paint on Friday.' });
    await scheduled(server, MONDAY_9);
    now(server, MONDAY_9);
    server.h.model.script(tool('summarize_chat', { chat: 'DE InfoCom', from: '2026-11-05', to: '2026-11-06' }));

    expect(await tick(server)).toEqual(['sent']);

    expect(sentTo(server)).toEqual(['No messages in DE InfoCom on these days: 5 to 6 Nov. The newest is from 8 Nov.']);
    expect((await server.h.rawStore.routines.list(AMINA)).map(({ failures }) => failures)).toEqual([0]);
  });

  it('whose process ends right after the send does not answer that date again', async () => {
    const server = await start();
    await scheduled(server, MONDAY_9);
    now(server, MONDAY_9);
    server.h.model.script(text('Two things changed.'), text('Said again.'));
    const dying = started(server, {
      deliver: async (request) => {
        await server.h.app.delivery.deliver(request);
        throw new Error('the process ended');
      },
    });
    expect(await dying.tick()).toEqual(['retry']);

    // Past the lease of the claim the dead run left behind.
    now(server, new Date(Date.parse(MONDAY_9) + HOUR).toISOString());

    expect(await tick(server)).toEqual([]);
    expect(sentTo(server)).toEqual(['Two things changed.']);
  });

  it.each([
    ['switched off', (server: Started, id: string) => server.h.rawStore.routines.switch(AMINA, id, null, server.h.now.value)],
    ['deleted', (server: Started, id: string) => server.h.rawStore.skills.delete(AMINA, id)],
  ])('of a skill %s while it runs sends nothing', async (_what, end) => {
    const server = await start();
    const id = await scheduled(server, MONDAY_9);
    now(server, MONDAY_9);
    server.h.model.script(async () => {
      await end(server, id);
      return text('Two things changed.');
    });

    expect(await tick(server)).toEqual(['dropped']);

    expect(sentTo(server)).toEqual([]);
  });

  it('is paused after three failed dates in a row, saying after the first two when it comes next', async () => {
    const server = await start();
    await scheduled(server, MONDAY_9);
    server.h.model.repeat(new Error('the model is down'));
    /** The three tries of one date. */
    const date = async (at: string): Promise<void> => {
      for (const attempt of [at, nextAttempt(at), nextAttempt(nextAttempt(at))]) {
        now(server, attempt);
        await tick(server);
      }
    };
    const missed = '/monday did not run today. Next try Monday 09:00.';

    await date(MONDAY_9);
    await date('2026-11-16T08:00:00.000Z');
    expect(sentTo(server)).toEqual([missed, missed]);
    expect(await scheduleOf(server)).toEqual([{ name: 'monday', enabled: true, paused: false, dueAt: '2026-11-23T08:00:00.000Z' }]);

    await date('2026-11-23T08:00:00.000Z');

    expect(sentTo(server)).toEqual([missed, missed, '/monday did not run 3 times in a row, so it is paused. Tell me when it should run again.']);
    expect(await scheduleOf(server)).toMatchObject([{ enabled: false, paused: true }]);
  });

  it('is not paused by dates on which Telegram could not say who is leadership', async () => {
    const server = await start();
    await scheduled(server, MONDAY_9);
    failLookups(server.h, GROUP_ID);

    const ends: unknown[] = [];
    for (const at of [MONDAY_9, '2026-11-16T08:00:00.000Z', '2026-11-23T08:00:00.000Z']) {
      for (const attempt of [at, nextAttempt(at), nextAttempt(nextAttempt(at))]) {
        now(server, attempt);
        ends.push(...(await tick(server)));
      }
    }

    expect(ends.filter((end) => end !== 'retry')).toEqual(['skipped_access_unknown', 'skipped_access_unknown', 'skipped_access_unknown']);
    expect([sentTo(server), server.h.model.requests]).toEqual([[], []]);
    expect(await scheduleOf(server)).toEqual([{ name: 'monday', enabled: true, paused: false, dueAt: '2026-11-30T08:00:00.000Z' }]);
  });

  it('of a person who is no longer leadership sends nothing and is switched off', async () => {
    const server = await start();
    await scheduled(server, MONDAY_9);
    now(server, MONDAY_9);
    server.h.tg.setStatus(GROUP_ID, AMINA, 'left');

    expect(await tick(server)).toEqual(['off_no_access']);

    expect(sentTo(server)).toEqual([]);
    expect(server.h.model.requests).toHaveLength(0);
    expect(await scheduleOf(server)).toMatchObject([{ enabled: false, paused: false }]);
  });
});

describe('a routine in the own words of a person', () => {
  const written = async ({ h }: Started): Promise<void> => {
    const routine = await h.rawStore.routines.create(AMINA, { title: 'Changes of the week', text: SENTENCE, days: [1], minuteOfDay: 9 * 60, dueAt: new Date(MONDAY_9), on: true, quiet: false }, 'refuse', h.now.value);
    expect(routine).toMatchObject({ title: 'Changes of the week', enabled: true });
    h.now.value = new Date(MONDAY_9);
  };

  it('asks its text on the default model, and the answer goes out once', async () => {
    const server = await start({ defaultModel: 'claude-sonnet-5-6' });
    await written(server);
    server.h.model.script(text('Two things changed.'), text('Said again.'));

    expect([await tick(server), await tick(server)]).toEqual([['sent'], []]);

    expect(sentTo(server)).toEqual(['Two things changed.']);
    expect(server.h.model.requests.map(({ model }) => model)).toEqual(['claude-haiku-5-5']);
    expect(JSON.stringify(server.h.model.requests[0]!.messages)).toContain('List what changed in every country this week');
    expect(await scheduleOf(server)).toEqual([{ name: 'Changes of the week', enabled: true, paused: false, dueAt: '2026-11-16T08:00:00.000Z' }]);
  });

  it('is named by its title when it did not run', async () => {
    const server = await start();
    await written(server);
    server.h.model.repeat(new Error('the model is down'));

    for (const at of [MONDAY_9, nextAttempt(MONDAY_9), nextAttempt(nextAttempt(MONDAY_9))]) {
      server.h.now.value = new Date(at);
      await tick(server);
    }

    expect(sentTo(server)).toEqual(['"Changes of the week" did not run today. Next try Monday 09:00.']);
  });
});

describe('a process that ends while a routine runs', () => {
  it('sends nothing after its wait is over, and the next process answers that date once', async () => {
    const server = await start();
    await scheduled(server, MONDAY_9);
    server.h.now.value = new Date(MONDAY_9);
    const ending = started(server);
    server.h.model.script(async () => {
      await ending.stop(0);
      return text('Too late.');
    }, text('Two things changed.'));

    expect(await ending.tick()).toEqual(['stopped']);
    expect(sentTo(server)).toEqual([]);
    expect(await scheduleOf(server)).toEqual([{ name: 'monday', enabled: true, paused: false, dueAt: MONDAY_9 }]);

    server.h.now.value = new Date(nextAttempt(MONDAY_9));
    expect(await tick(server)).toEqual(['sent']);
    expect(sentTo(server)).toEqual(['Two things changed.']);
  });

  it('waits for the answer under way, claims nothing more, and the next process does not send it again', async () => {
    const server = await start();
    await scheduled(server, MONDAY_9);
    server.h.now.value = new Date(MONDAY_9);
    const ending = started(server);
    let working = (): void => {};
    const underWay = new Promise<void>((resolve) => (working = resolve));
    server.h.model.script(() => {
      working();
      return text('Two things changed.');
    }, text('Three things changed.'));

    const ticking = ending.tick();
    await underWay;
    await ending.stop(60_000);

    expect(sentTo(server)).toEqual(['Two things changed.']);
    expect(await ticking).toEqual(['sent']);
    server.h.now.value = new Date(nextAttempt(MONDAY_9));
    expect(await tick(server)).toEqual([]);
    server.h.now.value = new Date('2026-11-16T08:00:00.000Z');
    expect([await ending.tick(), await tick(server)]).toEqual([[], ['sent']]);
    expect(sentTo(server)).toEqual(['Two things changed.', 'Three things changed.']);
  });

  it('starts no run it claimed while it was told to end', async () => {
    const server = await start();
    await scheduled(server, MONDAY_9);
    server.h.now.value = new Date(MONDAY_9);
    const ending = started(server);

    const ticking = ending.tick();
    await ending.stop(0);

    expect(await ticking).toEqual([]);
    expect(server.h.model.requests).toEqual([]);
  });
});

describe('a deleted skill brought back', () => {
  const MONDAYS = { days: [1], time: '09:00', on: true, quiet: false };
  const back = async (server: Started, schedule: unknown): Promise<unknown> => (JSON.parse((await call(server, 'skill_save', { name: 'monday', text: SENTENCE, schedule }, AMINA)).body) as { schedule: unknown }).schedule;

  it('runs again on the day and at the time it had', async () => {
    const server = await start();
    const id = await scheduled(server, MONDAY_9);

    const deleted = outcome(await call(server, 'skill_delete', { id }, AMINA));
    const restored = await back(server, MONDAYS);

    expect([deleted, restored]).toEqual([[200, { state: 'ok', schedule: MONDAYS }], MONDAYS]);
    expect(await scheduleOf(server)).toEqual([{ name: 'monday', enabled: true, paused: false, dueAt: MONDAY_9 }]);
  });

  it('comes back switched off when five others run by now', async () => {
    const server = await start();
    for (const name of ['one', 'two', 'three', 'four', 'five']) {
      await server.h.rawStore.skills.create(AMINA, { name, text: SENTENCE }, server.h.now.value);
      await server.h.rawStore.routines.setSkill(AMINA, { name, days: [2], minuteOfDay: 600, dueAt: new Date('2026-11-10T09:00:00.000Z') }, server.h.now.value);
    }

    expect(await back(server, MONDAYS)).toEqual({ ...MONDAYS, on: false });
  });
});

describe('the schedule of another person', () => {
  it('is neither listed nor switched off', async () => {
    const server = await start();
    const id = await scheduled(server, MONDAY_9);

    expect(await routines(server, BEK)).toEqual([]);
    expect(outcome(await call(server, 'routine_switch', { kind: 'skill', id, on: false }, BEK))).toEqual([200, { state: 'gone' }]);

    expect(await scheduleOf(server)).toEqual([{ name: 'monday', enabled: true, paused: false, dueAt: MONDAY_9 }]);
  });
});

describe('a one-time reminder switched on after its time', () => {
  it('is called passed, not deleted, and stays listed as off', async () => {
    const server = await start();
    server.h.model.script(tool('set_reminder', { text: 'Call the hall', due: '2026-11-10T18:00:00+01:00', target: 'me' }), text('Set.'));
    answered(await ask(server, 'Remind me on Tuesday at 18 to call the hall'));
    const [reminder] = await server.h.rawStore.privateReminders(AMINA);
    const { id } = reminder!;
    expect(outcome(await call(server, 'routine_switch', { kind: 'reminder', id, on: false }))).toEqual([200, { state: 'ok' }]);
    server.h.now.value = new Date('2026-11-11T08:00:00.000Z');

    expect(outcome(await call(server, 'routine_switch', { kind: 'reminder', id, on: true }))).toEqual([200, { state: 'passed' }]);

    expect((await server.h.rawStore.privateReminders(AMINA)).map(({ status }) => status)).toEqual(['off']);
  });
});

describe('/skills in the private chat', () => {
  it('lists the own skills first and then what the rank opens, without a model call', async () => {
    const server = await start();
    await skillOf(server);

    await server.h.send(privateText(TG.amina, '/skills'));

    expect(sentTo(server)).toEqual([
      "<b>Yours</b>\n/monday: List what changed in every country this week\n\n<b>Built in</b>\n/tasks: Your open tasks\n/search: Search UzSU documents\n/remind: Set a reminder\n/reminders: Your reminders\n/find: Find a person\n/issue: New Linear task\n/projects: Linear projects\n/idea: Idea for Rais\n/new: What's new",
    ]);
    expect(server.h.model.requests).toEqual([]);
  });

  it('lists the rest, without /summary, when a group cannot be checked', async () => {
    // Her role is in another team, so only her membership of this group could open it.
    const unchecked = { key: 'de-ops', chatId: QUIET, country: 'DE', kind: 'exec', branch: 'DE', team: 'operations' } as const;
    const server = await start({ register: { ...register, groups: [...register.groups, unchecked] } });
    await server.h.rawStore.insertRegisterPerson({ name: 'Amina', telegramId: AMINA, source: 'card', now: server.h.now.value });
    await server.h.rawStore.replaceStructureRoles('DE', [{ name: 'Amina', branch: 'DE', team: 'infocom', role: 'Head of InfoCom', level: 'executive', toConfirm: false }], server.h.now.value, server.h.now.value);
    failLookups(server.h, QUIET);

    await server.h.send(privateText(TG.amina, '/skills'));

    expect(sentTo(server)).toEqual([
      "<b>Built in</b>\n/tasks: Your open tasks\n/search: Search UzSU documents\n/remind: Set a reminder\n/reminders: Your reminders\n/find: Find a person\n/issue: New Linear task\n/projects: Linear projects\n/idea: Idea for Rais\n/new: What's new",
    ]);
  });

  it('shows a member no Linear and no people', async () => {
    const server = await start();
    server.h.tg.setStatus(GROUP_ID, TG.stranger.id, 'member');

    await server.h.send(privateText(TG.stranger, '/skills'));

    expect(sentTo(server, TG.stranger.id)).toEqual([
      "<b>Built in</b>\n/search: Search UzSU documents\n/remind: Set a reminder\n/reminders: Your reminders\n/idea: Idea for Rais\n/new: What's new",
    ]);
  });
});
