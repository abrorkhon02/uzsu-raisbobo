import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { runChatReminderTick } from '../../src/chatReminders';
import { berlinClockLabel } from '../../src/clock';
import { memberToolList, toolList } from '../../src/tools/definitions';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, groupText, privateText, topicText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_MEMBERS = -1001000000400;
const OTHER_CHAT = -1001000000888;
const REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: { telegramId: TG.amina.id, name: 'Amina' } as never,
  members: { dailyRequests: 50, maxAnswerTokens: 400 },
};

// The harness clock starts at 2026-11-08 12:00 UTC, 13:00 Berlin time (UTC+01:00).
const DUE = '2026-11-08T18:00:00+01:00';
const DUE_INSTANT = new Date('2026-11-08T17:00:00.000Z');

async function harness(register: AccessRegister = REGISTER): Promise<Harness> {
  const h = await createHarness({ register });
  h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
  return h;
}

/** Amina asks in the exec group; the model calls one tool. Returns the tool result. */
async function ask(h: Harness, name: string, input: unknown, send = () => groupText(TG.amina, GROUP_ID, `${BOT_MENTION} please`)) {
  h.model.script(tool(name, input), text('Done.'));
  await h.send(send());
  return h.model.toolResults(h.model.requests.length - 1)[0]!;
}

const asMember = (h: Harness, name: string, input: unknown) => ask(h, name, input, () => privateText(TG.member, 'please'));
const parsed = (result: { content?: unknown }): Record<string, unknown> => JSON.parse(result.content as string) as Record<string, unknown>;
const lastCard = (h: Harness) => h.tg.cardsIn(GROUP_ID).at(-1)!;
const activeIn = (h: Harness, chatId: number) => h.rawStore.listActiveChatReminders({ chatId });

function seed(h: Harness, over: Partial<Parameters<Harness['rawStore']['createChatReminder']>[0]> = {}) {
  return h.rawStore.createChatReminder({
    chatId: GROUP_ID,
    threadId: null,
    createdBy: TG.bek.id,
    createdByTier: 'exec',
    text: 'Seeded reminder',
    dueAt: DUE_INSTANT,
    repeat: 'none',
    createdAt: h.now.value,
    ...over,
  });
}

describe('set_reminder for a chat, by an exec', () => {
  it('posts a card and stores nothing before the press', async () => {
    const h = await harness();
    const result = await ask(h, 'set_reminder', { text: 'Send the poster', due: DUE, target: 'here' });

    expect(parsed(result)).toEqual({ status: 'awaiting_confirmation' });
    expect(lastCard(h).text).toBe('Set a reminder\n\nSend the poster\n8 Nov 2026, 18:00 Berlin\nIn Superheroes');
    expect(await activeIn(h, GROUP_ID)).toEqual([]);
  });

  it('stores one reminder with the topic on the press, and a second press adds nothing', async () => {
    const h = await harness();
    await ask(h, 'set_reminder', { text: 'Send the poster', due: DUE, repeat: 'weekly', target: 'here' }, () => topicText(TG.amina, GROUP_ID, 9, `${BOT_MENTION} please`));
    const card = lastCard(h);
    await h.press(TG.amina, card, '✅ Do it');
    await h.press(TG.amina, card, '✅ Do it');

    const stored = await activeIn(h, GROUP_ID);
    expect(stored.map((r) => [r.chatId, r.threadId, r.createdBy, r.createdByTier, r.text, r.dueAt.toISOString(), r.repeat])).toEqual([
      [GROUP_ID, 9, TG.amina.id, 'exec', 'Send the poster', '2026-11-08T17:00:00.000Z', 'weekly'],
    ]);
    expect(lastCard(h).text).toBe('✅ Rais posts it here on Sun 8 Nov 2026, 18:00.');
  });

  it('refuses a past time and a time more than 365 days ahead, with no card', async () => {
    const h = await harness();
    const past = await ask(h, 'set_reminder', { text: 'Too late', due: '2026-11-08T12:00:00+01:00', target: 'here' });
    const far = await ask(h, 'set_reminder', { text: 'Too far', due: '2027-11-10T12:00:00+01:00', target: 'here' });

    expect(past.is_error).toBe(true);
    expect(parsed(past).error).toContain('in the past');
    expect(far.is_error).toBe(true);
    expect(parsed(far).error).toContain('more than 365 days ahead');
    expect(h.tg.cardsIn(GROUP_ID)).toEqual([]);
    expect(await activeIn(h, GROUP_ID)).toEqual([]);
  });

  it('accepts a time exactly 365 days ahead', async () => {
    const h = await harness();
    const result = await ask(h, 'set_reminder', { text: 'Next year', due: '2027-11-08T13:00:00+01:00', target: 'here' });

    expect(parsed(result)).toEqual({ status: 'awaiting_confirmation' });
  });

  it('refuses a malformed due without a card', async () => {
    const h = await harness();
    const result = await ask(h, 'set_reminder', { text: 'Soon', due: 'tomorrow evening', target: 'here' });

    expect(result.is_error).toBe(true);
    expect(h.tg.cardsIn(GROUP_ID)).toEqual([]);
  });

  it('refuses a chat at 20 active reminders, at the proposal', async () => {
    const h = await harness();
    for (let n = 0; n < 20; n += 1) await seed(h, { text: `Seeded ${n}` });
    const result = await ask(h, 'set_reminder', { text: 'One more', due: DUE, target: 'here' });

    expect(result.is_error).toBe(true);
    expect(parsed(result).error).toContain('already has 20 active reminders');
    expect(h.tg.cardsIn(GROUP_ID)).toEqual([]);
  });

  it('ends the card without a reminder when the chat filled up before the press', async () => {
    const h = await harness();
    for (let n = 0; n < 19; n += 1) await seed(h, { text: `Seeded ${n}` });
    await ask(h, 'set_reminder', { text: 'The twentieth', due: DUE, target: 'here' });
    await seed(h, { text: 'Taken meanwhile' });
    await h.press(TG.amina, lastCard(h), '✅ Do it');

    expect(await activeIn(h, GROUP_ID)).toHaveLength(20);
    expect(lastCard(h).text).toContain('too many active reminders');
  });

  it('ends the card without a reminder when its time passed before the press', async () => {
    const h = await harness();
    await ask(h, 'set_reminder', { text: 'Quick one', due: '2026-11-08T13:05:00+01:00', target: 'here' });
    h.now.value = new Date('2026-11-08T12:08:00.000Z');
    await h.press(TG.amina, lastCard(h), '✅ Do it');

    expect(await activeIn(h, GROUP_ID)).toEqual([]);
    expect(lastCard(h).text).toContain('has already passed');
  });

  it('refuses a chat excluded from memory, with no card', async () => {
    const h = await harness({ ...REGISTER, memory: { exclude: [GROUP_ID] } });
    const result = await ask(h, 'set_reminder', { text: 'Send the poster', due: DUE, target: 'here' });

    expect(result.is_error).toBe(true);
    expect(parsed(result).error).toContain('excluded from memory');
    expect(h.tg.cardsIn(GROUP_ID)).toEqual([]);
    expect(await activeIn(h, GROUP_ID)).toEqual([]);
  });
});

describe('a private reminder', () => {
  it('is stored at once for an exec, with no card', async () => {
    const h = await harness();
    const result = await ask(h, 'set_reminder', { text: 'Call the bank', due: DUE, target: 'me' });

    expect(parsed(result)).toMatchObject({ status: 'set', due: '8 Nov 2026, 18:00', repeat: 'none', reminds: 'only the person asking: no team and nobody else gets it, so never say that they do', arrives: 'as a private message from you', note: 'It comes by private message: the person must have started Rais in private. Say so.' });
    expect(h.tg.cardsIn(GROUP_ID)).toEqual([]);
    const stored = await h.rawStore.listActiveChatReminders({ createdBy: TG.amina.id });
    expect(stored.map((r) => [r.chatId, r.text, r.dueAt.toISOString()])).toEqual([[TG.amina.id, 'Call the bank', '2026-11-08T17:00:00.000Z']]);
  });

  it('is stored at once for a member, with no card, and a reminder for a chat is refused', async () => {
    const h = await harness();
    const own = await asMember(h, 'set_reminder', { text: 'Submit the form', due: DUE, target: 'me' });
    expect(parsed(own)).toEqual({ status: 'set', id: expect.any(String) as string, due: '8 Nov 2026, 18:00', repeat: 'none', reminds: 'only the person asking: no team and nobody else gets it, so never say that they do', arrives: 'here, in this chat' });
    expect(h.tg.cardsIn(TG.member.id)).toEqual([]);

    const chat = await ask(h, 'set_reminder', { text: 'For everyone', due: DUE, target: 'here' }, () => groupText(TG.member, DE_MEMBERS, `${BOT_MENTION} please`));
    expect(chat.is_error).toBe(true);
    expect(parsed(chat).error).toContain('A member cannot set a reminder in a chat');
    expect(h.tg.cardsIn(DE_MEMBERS)).toEqual([]);
    expect(await activeIn(h, DE_MEMBERS)).toEqual([]);
    const stored = await h.rawStore.listActiveChatReminders({ createdBy: TG.member.id });
    expect(stored.map((r) => [r.chatId, r.createdByTier, r.text])).toEqual([[TG.member.id, 'member', 'Submit the form']]);
  });

  it('is set or canceled in a turn that read a task only when the person asks for it', async () => {
    const h = await harness();
    await seed(h, { text: 'Call Bek' });
    const run = async (words: string, read = tool('get_issue', { identifier: 'OPS-12' }), privately = false) => {
      h.model.script(
        read,
        tool('set_reminder', { text: 'Submit hours', due: DUE, target: 'me' }),
        tool('cancel_reminder', { reminder: 'Call Bek' }),
        text('Done.'),
      );
      await h.send(privately ? privateText(TG.amina, words) : groupText(TG.amina, GROUP_ID, `${BOT_MENTION} ${words}`));
      return { set: (await activeIn(h, TG.amina.id)).map((entry) => entry.text), left: (await activeIn(h, GROUP_ID)).map((entry) => entry.text) };
    };

    expect(await run('what is in OPS-12?')).toEqual({ set: [], left: ['Call Bek'] });
    // A project's description and a view's name are words of others too. A group without a register reads neither, so in private.
    expect(await run('what is the project about?', tool('get_project', { project: 'Winter meetup' }), true)).toEqual({ set: [], left: ['Call Bek'] });
    expect(await run('which views are there?', tool('list_views', {}), true)).toEqual({ set: [], left: ['Call Bek'] });
    expect(await run('remind me about OPS-12 at 18:00')).toEqual({ set: ['Submit hours'], left: ['Call Bek'] });
    expect(await run('read OPS-12 and cancel the reminder to call Bek')).toEqual({ set: ['Submit hours'], left: [] });
  });

  it('stops an exec at 10 active private reminders', async () => {
    const h = await harness();
    for (let n = 0; n < 10; n += 1) await seed(h, { chatId: TG.amina.id, createdBy: TG.amina.id, text: `Personal ${n}` });
    const result = await ask(h, 'set_reminder', { text: 'The eleventh', due: DUE, target: 'me' });

    expect(result.is_error).toBe(true);
    expect(parsed(result).error).toContain('already has 10 active private reminders');
    expect(await h.rawStore.listActiveChatReminders({ createdBy: TG.amina.id })).toHaveLength(10);
  });

  it('stops a member at 3 active private reminders', async () => {
    const h = await harness();
    for (let n = 0; n < 3; n += 1) await seed(h, { chatId: TG.member.id, createdBy: TG.member.id, createdByTier: 'member', text: `Mine ${n}` });
    const result = await asMember(h, 'set_reminder', { text: 'The fourth', due: DUE, target: 'me' });

    expect(result.is_error).toBe(true);
    expect(parsed(result).error).toContain('already has 3 active private reminders');
    expect(await h.rawStore.listActiveChatReminders({ createdBy: TG.member.id })).toHaveLength(3);
  });

  it('is delivered by the tick as a private message, once', async () => {
    const h = await harness();
    await asMember(h, 'set_reminder', { text: 'Submit the form', due: DUE, target: 'me' });
    const deliver = () => runChatReminderTick({ store: h.rawStore, api: h.app.bot.api, logger: h.logger, clock: () => h.now.value });

    h.now.value = new Date('2026-11-08T16:59:00.000Z');
    await deliver();
    expect(h.tg.textsTo(TG.member.id)).toEqual(['Done.']);

    h.now.value = new Date('2026-11-08T17:00:30.000Z');
    await deliver();
    await deliver();
    expect(h.tg.textsTo(TG.member.id)).toEqual(['Done.', '⏰ Submit the form']);
    expect(await h.rawStore.listActiveChatReminders({ createdBy: TG.member.id })).toEqual([]);
  });

  it('is delivered by the tick in the chat and topic of a confirmed chat reminder', async () => {
    const h = await harness();
    await ask(h, 'set_reminder', { text: 'Send the poster', due: DUE, target: 'here' }, () => topicText(TG.amina, GROUP_ID, 9, `${BOT_MENTION} please`));
    await h.press(TG.amina, lastCard(h), '✅ Do it');
    h.now.value = new Date('2026-11-08T17:00:30.000Z');
    await runChatReminderTick({ store: h.rawStore, api: h.app.bot.api, logger: h.logger, clock: () => h.now.value });

    const sent = h.tg.callsOf('sendMessage').filter((c) => c.payload.text === '⏰ Send the poster');
    expect(sent.map((c) => [c.payload.chat_id, c.payload.message_thread_id])).toEqual([[GROUP_ID, 9]]);
  });
});

describe('list_reminders', () => {
  it('shows an exec the reminders of this chat and their own, not another chat or another person private ones', async () => {
    const h = await harness();
    await seed(h, { text: 'In this chat' });
    await seed(h, { chatId: OTHER_CHAT, text: 'In another chat' });
    await seed(h, { chatId: TG.amina.id, createdBy: TG.amina.id, text: 'Amina personal', dueAt: new Date(DUE_INSTANT.getTime() + 60_000) });
    await seed(h, { chatId: TG.bek.id, createdBy: TG.bek.id, text: 'Bek personal' });
    const content = parsed(await ask(h, 'list_reminders', {})) as { reminders: { text: string; where: string; due: string }[]; total: number };

    expect(content.reminders.map((r) => [r.text, r.where, r.due])).toEqual([
      ['In this chat', 'this chat', '8 Nov 2026, 18:00'],
      ['Amina personal', 'private message to you', '8 Nov 2026, 18:01'],
    ]);
    expect(content.total).toBe(2);
  });

  it('never lists another group reminder, even one the exec created, and shows them in no other chat', async () => {
    const h = await harness();
    await seed(h, { chatId: OTHER_CHAT, createdBy: TG.amina.id, text: 'Amina in the other group' });
    const inGroup = parsed(await ask(h, 'list_reminders', {})) as { reminders: unknown[]; total: number };
    const inPrivate = parsed(await ask(h, 'list_reminders', {}, () => privateText(TG.amina, 'please'))) as { reminders: unknown[]; total: number };

    expect(inGroup).toMatchObject({ reminders: [], total: 0 });
    expect(inPrivate).toMatchObject({ reminders: [], total: 0 });
  });

  it('never lists a reminder a member created in a chat', async () => {
    const h = await harness();
    await seed(h, { chatId: OTHER_CHAT, createdBy: TG.member.id, createdByTier: 'member', text: 'Member in a group' });
    const content = parsed(await asMember(h, 'list_reminders', {})) as { total: number };

    expect(content.total).toBe(0);
  });

  it('shows a member only their own private reminders', async () => {
    const h = await harness();
    await seed(h, { chatId: TG.member.id, createdBy: TG.member.id, createdByTier: 'member', text: 'Member own' });
    await seed(h, { chatId: TG.amina.id, createdBy: TG.amina.id, text: 'Amina personal' });
    await seed(h, { chatId: DE_MEMBERS, text: 'In the members chat' });
    const content = parsed(await asMember(h, 'list_reminders', {})) as { reminders: { text: string }[]; total: number };

    expect(content.reminders.map((r) => r.text)).toEqual(['Member own']);
    expect(content.total).toBe(1);
  });
});

describe('cancel_reminder', () => {
  it('lets an exec cancel any reminder of this chat, by words', async () => {
    const h = await harness();
    await seed(h, { text: 'Poster for the gala' });
    const result = parsed(await ask(h, 'cancel_reminder', { reminder: 'poster' }));

    expect(result).toMatchObject({ status: 'canceled', text: 'Poster for the gala' });
    expect(await activeIn(h, GROUP_ID)).toEqual([]);
  });

  it('lets an exec cancel by short id', async () => {
    const h = await harness();
    const saved = await seed(h, { text: 'Poster for the gala' });
    const result = parsed(await ask(h, 'cancel_reminder', { reminder: saved.id.slice(0, 8) }));

    expect(result).toMatchObject({ status: 'canceled', id: saved.id.slice(0, 8) });
    expect(await activeIn(h, GROUP_ID)).toEqual([]);
  });

  it('does not let an exec cancel another person private reminder or one of another chat', async () => {
    const h = await harness();
    await seed(h, { chatId: TG.bek.id, createdBy: TG.bek.id, text: 'Bek secret' });
    await seed(h, { chatId: OTHER_CHAT, text: 'Elsewhere' });
    const secret = await ask(h, 'cancel_reminder', { reminder: 'secret' });
    const elsewhere = await ask(h, 'cancel_reminder', { reminder: 'elsewhere' });

    expect(secret.is_error).toBe(true);
    expect(elsewhere.is_error).toBe(true);
    expect(await h.rawStore.listActiveChatReminders({})).toHaveLength(2);
  });

  it('does not let an exec cancel their own reminder of another group, from this group or from private', async () => {
    const h = await harness();
    const saved = await seed(h, { chatId: OTHER_CHAT, createdBy: TG.amina.id, text: 'Amina elsewhere' });
    const byWords = await ask(h, 'cancel_reminder', { reminder: 'elsewhere' });
    const byId = await ask(h, 'cancel_reminder', { reminder: saved.id.slice(0, 8) });
    const fromPrivate = await ask(h, 'cancel_reminder', { reminder: saved.id.slice(0, 8) }, () => privateText(TG.amina, 'please'));

    for (const result of [byWords, byId, fromPrivate]) expect(result.is_error).toBe(true);
    expect(await h.rawStore.listActiveChatReminders({})).toHaveLength(1);
  });

  it('does not let a member cancel their own reminder of a chat, by words or short id', async () => {
    const h = await harness();
    const saved = await seed(h, { chatId: OTHER_CHAT, createdBy: TG.member.id, createdByTier: 'member', text: 'Member elsewhere' });
    const byWords = await asMember(h, 'cancel_reminder', { reminder: 'elsewhere' });
    const byId = await asMember(h, 'cancel_reminder', { reminder: saved.id.slice(0, 8) });

    expect(byWords.is_error).toBe(true);
    expect(byId.is_error).toBe(true);
    expect(await h.rawStore.listActiveChatReminders({})).toHaveLength(1);
  });

  it('takes an exact short id over reminders whose text contains it', async () => {
    const h = await harness();
    const target = await seed(h, { text: 'Poster' });
    await seed(h, { text: `Ref ${target.id.slice(0, 8)} notes` });
    const result = parsed(await ask(h, 'cancel_reminder', { reminder: target.id.slice(0, 8) }));

    expect(result).toMatchObject({ status: 'canceled', text: 'Poster' });
    expect(await activeIn(h, GROUP_ID)).toHaveLength(1);
  });

  it('asks which one when an id prefix and a text match are different reminders', async () => {
    const h = await harness();
    const byPrefix = await seed(h, { text: 'Poster' });
    await seed(h, { text: `Ref ${byPrefix.id.slice(0, 5)} notes` });
    const result = await ask(h, 'cancel_reminder', { reminder: byPrefix.id.slice(0, 5) });

    expect(result.is_error).toBe(true);
    expect(parsed(result).error).toContain('Several reminders match');
    expect(await activeIn(h, GROUP_ID)).toHaveLength(2);
  });

  it('does not let a member cancel the reminder of another person or of a chat', async () => {
    const h = await harness();
    await seed(h, { chatId: DE_MEMBERS, text: 'Members chat gala' });
    await seed(h, { chatId: TG.amina.id, createdBy: TG.amina.id, text: 'Amina gala' });
    const chat = await asMember(h, 'cancel_reminder', { reminder: 'Members chat' });
    const other = await asMember(h, 'cancel_reminder', { reminder: 'Amina gala' });

    expect(chat.is_error).toBe(true);
    expect(other.is_error).toBe(true);
    expect(await h.rawStore.listActiveChatReminders({})).toHaveLength(2);
  });

  it('lets a member cancel their own', async () => {
    const h = await harness();
    await seed(h, { chatId: TG.member.id, createdBy: TG.member.id, createdByTier: 'member', text: 'Submit the form' });
    const result = parsed(await asMember(h, 'cancel_reminder', { reminder: 'submit' }));

    expect(result).toMatchObject({ status: 'canceled', text: 'Submit the form' });
    expect(await h.rawStore.listActiveChatReminders({})).toEqual([]);
  });

  it('asks which one when several match, and cancels none', async () => {
    const h = await harness();
    await seed(h, { text: 'Poster A' });
    await seed(h, { text: 'Poster B' });
    const result = await ask(h, 'cancel_reminder', { reminder: 'poster' });

    expect(result.is_error).toBe(true);
    expect(parsed(result).error).toContain('Several reminders match');
    expect(await activeIn(h, GROUP_ID)).toHaveLength(2);
  });
});

describe('the tool lists and the context line', () => {
  it('offers the three reminder tools to members and execs', () => {
    expect(memberToolList({ ideas: true }).map((t) => t.name)).toEqual(['search_knowledge', 'search_chat_memory', 'open_chat_file', 'ask_chat_history', 'summarize_chat', 'forget_message', 'list_positions', 'invite_person', 'set_reminder', 'list_reminders', 'cancel_reminder', 'propose_idea', 'whats_new', 'read_google_file']);
    expect(toolList().map((t) => t.name).filter((name) => /reminder/.test(name))).toEqual(['set_reminder', 'list_reminders', 'cancel_reminder']);
  });

  it('names the Berlin time of day and offset, in winter and in summer', () => {
    expect(berlinClockLabel(new Date('2026-11-08T12:00:00.000Z'))).toBe('13:00, UTC+01:00');
    expect(berlinClockLabel(new Date('2026-07-01T10:30:00.000Z'))).toBe('12:30, UTC+02:00');
    expect(berlinClockLabel(new Date('2026-12-31T23:05:00.000Z'))).toBe('00:05, UTC+01:00');
  });

  it('puts the Berlin time in the uncached user-side line, resolves "in 2 hours" from it, and keeps the cached system free of it', async () => {
    const h = await harness();
    h.model.script(tool('set_reminder', { text: 'Stretch', due: '2026-11-08T15:00:00+01:00', target: 'me' }), text('Set.'));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} remind me in 2 hours to stretch`));

    const request = h.model.requests[0]!;
    const blocks = request.messages[0]!.content as { type: string; text: string; cache_control?: unknown }[];
    expect(blocks[0]!.text).toBe('Today is Sunday, 2026-11-08, 13:00, UTC+01:00 (Europe/Berlin). The person asking is Amina. Model joke for this turn: GPT 6.3 Astra.');
    expect(blocks.some((block) => block.cache_control !== undefined)).toBe(false);
    expect(JSON.stringify(request.system)).not.toContain('13:00, UTC');
    const stored = await h.rawStore.listActiveChatReminders({ createdBy: TG.amina.id });
    expect(stored.map((r) => r.dueAt.toISOString())).toEqual(['2026-11-08T14:00:00.000Z']);
  });

  it('gives an officer the same time line, with no name', async () => {
    const h = await harness();
    h.model.script(text('Hi.'));
    await h.send(privateText(TG.member, 'hello'));

    const blocks = h.model.requests[0]!.messages[0]!.content as { text: string }[];
    expect(blocks[0]!.text).toBe('Today is Sunday, 2026-11-08, 13:00, UTC+01:00 (Europe/Berlin). The person asking is a UzSU officer. Model joke for this turn: GPT 6.3 Astra.');
  });
});
