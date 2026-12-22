import type { Update } from 'grammy/types';
import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { allowedUpdates } from '../../src/app';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { createHarness as createDoor, GROUP_ID as MEMBER_CHAT } from '../helpers/doorHarness';
import { CARD_PREFIX } from '../../src/memory/chatMemory';
import { chatLine, contextOf, isAnswering } from '../helpers/context';
import { message, text, tool } from '../helpers/fakeModel';
import { BOT_MENTION, edited, groupText, privateText, topicText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

// What the bot stores of the chats it is in: which messages, whose, and when it must not.

/** An exec group whose messages are never stored. */
const EXCLUDED = -1001000000999;

function register(excluded: readonly number[] = [EXCLUDED, TG.bek.id]): AccessRegister {
  return {
    on: true,
    groups: [
      { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
      { key: 'excluded', chatId: EXCLUDED, country: 'DE', kind: 'exec' },
    ],
    exec: [TG.amina.id, TG.bek.id],
    brief: [],
    mail: new Map(),
    owner: TG.amina.id,
    members: null,
    memory: { exclude: [...excluded] },
  };
}

async function harness(): Promise<Harness> {
  const h = await createHarness({ register: register() });
  h.tg.setStatus(EXCLUDED, TG.amina.id, 'member');
  return h;
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const idOf = (update: Update): number => (update.message ?? update.edited_message)!.message_id;

describe('recording received messages', () => {
  it('asks Telegram for edited messages too', () => {
    expect(allowedUpdates()).toContain('edited_message');
    expect(allowedUpdates()).toContain('edited_message');
  });

  it('stores a group message with its sender, chat title, topic and Telegram date', async () => {
    const h = await harness();
    const update = topicText(TG.bek, GROUP_ID, 7, 'The venue is booked');
    await h.send(update);

    const row = await h.rawStore.getChatMessage(GROUP_ID, null, idOf(update));
    expect(row).toMatchObject({ chatId: GROUP_ID, threadId: 7, senderId: TG.bek.id, senderName: 'Bek', chatTitle: 'Superheroes', text: 'The venue is booked' });
    expect(row!.date).toEqual(h.now.value);
  });

  it('stores no topic for a message outside a topic', async () => {
    const h = await harness();
    const update = groupText(TG.bek, GROUP_ID, 'plain group message');
    await h.send(update);

    expect((await h.rawStore.getChatMessage(GROUP_ID, null, idOf(update)))!.threadId).toBeNull();
  });

  it('stores the caption of a message that has no text, and nothing for a message with neither', async () => {
    const h = await harness();
    const { text: _text, ...captioned } = groupText(TG.bek, GROUP_ID, 'x').message!;
    const photo: Update = { update_id: 900, message: { ...captioned, caption: 'The poster draft' } };
    const { text: _unused, ...bare } = groupText(TG.bek, GROUP_ID, 'y').message!;
    const sticker: Update = { update_id: 901, message: bare };
    await h.send(photo);
    await h.send(sticker);

    expect((await h.rawStore.getChatMessage(GROUP_ID, null, idOf(photo)))!.text).toBe('The poster draft');
    expect(await h.rawStore.getChatMessage(GROUP_ID, null, idOf(sticker))).toBeNull();
  });

  it('stores a private message of a person with a tier, never one of a stranger', async () => {
    const h = await harness();
    h.model.script(text('Here.'));
    const known = privateText(TG.amina, 'my private note');
    const stranger = privateText(TG.stranger, 'let me in');
    await h.send(known);
    await h.send(stranger);

    expect((await h.rawStore.getChatMessage(TG.amina.id, null, idOf(known)))!.text).toBe('my private note');
    expect(await h.rawStore.getChatMessage(TG.stranger.id, null, idOf(stranger))).toBeNull();
  });

  it('never stores a chat listed in memory.exclude, group or private', async () => {
    const h = await harness();
    h.model.repeat(text('ok'));
    const inGroup = groupText(TG.amina, EXCLUDED, 'said in the excluded group');
    const privateOfBek = privateText(TG.bek, 'said in an excluded private chat');
    await h.send(inGroup);
    await h.send(privateOfBek);

    expect(await h.rawStore.getChatMessage(EXCLUDED, null, idOf(inGroup))).toBeNull();
    expect(await h.rawStore.getChatMessage(TG.bek.id, null, idOf(privateOfBek))).toBeNull();
    expect(h.tg.messagesTo(TG.bek.id)).toHaveLength(1);
  });

  it('never stores a chat that is not configured: the bot leaves it', async () => {
    const h = await harness();
    const update = groupText(TG.amina, -1001000000123, 'in a chat nobody configured');
    await h.send(update);

    expect(await h.rawStore.getChatMessage(-1001000000123, null, idOf(update))).toBeNull();
  });

  it('stores a message even when nobody asked the bot anything', async () => {
    const h = await harness();
    const update = groupText(TG.bek, GROUP_ID, 'just talking');
    await h.send(update);

    expect(h.model.requests).toHaveLength(0);
    expect(await h.rawStore.getChatMessage(GROUP_ID, null, idOf(update))).not.toBeNull();
  });
});

describe('edited messages', () => {
  it('update the stored text', async () => {
    const h = await harness();
    const original = groupText(TG.bek, GROUP_ID, 'The gala is on the 5th');
    await h.send(original);
    await h.send(edited({ ...original, message: { ...original.message!, text: 'The gala is on the 6th' } }));

    expect((await h.rawStore.getChatMessage(GROUP_ID, null, idOf(original)))!.text).toBe('The gala is on the 6th');
  });

  it('never bring back a message that is not stored', async () => {
    const h = await harness();
    const original = groupText(TG.bek, GROUP_ID, 'forgotten later');
    await h.send(original);
    await h.rawStore.deleteChatMessage(GROUP_ID, null, idOf(original));
    await h.send(edited({ ...original, message: { ...original.message!, text: 'edited after being forgotten' } }));

    expect(await h.rawStore.getChatMessage(GROUP_ID, null, idOf(original))).toBeNull();
  });

  it('leave an excluded chat unstored', async () => {
    const h = await harness();
    const original = groupText(TG.amina, EXCLUDED, 'first text');
    await h.send(edited(original));

    expect(await h.rawStore.getChatMessage(EXCLUDED, null, idOf(original))).toBeNull();
  });

  it('are stored in the member chat of the door, which handles nothing else of an edit', async () => {
    const h = await createDoor();
    const original = groupText(TG.member, MEMBER_CHAT, 'We meet at six');
    await h.send(original);
    await h.send(edited({ ...original, message: { ...original.message!, text: 'We meet at seven' } }));

    expect((await h.rawStore.getChatMessage(MEMBER_CHAT, null, idOf(original)))!.text).toBe('We meet at seven');
  });

  it('are not answered', async () => {
    const h = await harness();
    h.model.repeat(text('should not be sent'));
    await h.send(edited(privateText(TG.amina, 'edited question')));

    expect(h.model.requests).toHaveLength(0);
  });
});

describe('recording the bot answers', () => {
  it('stores each message the bot sent as the plain text people saw, under the question it answers', async () => {
    const h = await harness();
    h.model.script(text('**Bek** has it. See [the page](https://linear.app/p).'));
    const question = groupText(TG.amina, GROUP_ID, `${BOT_MENTION} who has the tea?`);
    await h.send(question);

    const sent = h.tg.messagesTo(GROUP_ID)[0]!;
    const row = await h.rawStore.getChatMessage(GROUP_ID, null, sent.messageId!);
    expect(row).toMatchObject({ senderName: 'RaisBobo', text: 'Bek has it. See the page (https://linear.app/p).' });
    expect(row!.date).toEqual(h.now.value);

    h.model.script(text('Still Bek.'));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} and the cups?`));
    expect(contextOf(h.model.requests.at(-1)!).recent).toEqual([
      chatLine('Amina', `${BOT_MENTION} who has the tea?`),
      chatLine('RaisBobo (bot)', 'Bek has it. See the page (https://linear.app/p).'),
    ]);
  });

  it('stores every plain chunk of an answer that Telegram refused as HTML', async () => {
    const h = await harness();
    h.model.script(text('First **line**'));
    h.tg.failNext('sendMessage', 400, "Bad Request: can't parse entities: bad");
    await h.send(privateText(TG.amina, 'q'));

    const sent = h.tg.messagesTo(TG.amina.id)[0]!;
    expect((await h.rawStore.getChatMessage(TG.amina.id, null, sent.messageId!))!.text).toBe('First line');
  });

  it('stores a fixed line as a reply too', async () => {
    const h = await harness();
    h.model.script(message([], 'refusal'), text('ok'));
    await h.send(privateText(TG.amina, 'something'));
    await h.send(privateText(TG.amina, 'and now'));

    const recent = contextOf(h.model.requests[1]!).recent;
    expect(recent).toHaveLength(2);
    expect(recent[0]).toBe(chatLine('Amina', 'something'));
    expect(recent[1]).toBe(chatLine('RaisBobo (bot)', h.tg.textsTo(TG.amina.id)[0]!));
    expect(h.tg.textsTo(TG.amina.id)[0]).not.toBe('');
  });

  it('stores the answer to an empty mention, a fixed line', async () => {
    const h = await harness();
    h.model.script(text('ok'));
    await h.send(groupText(TG.amina, GROUP_ID, BOT_MENTION));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} hello`));

    expect(contextOf(h.model.requests[0]!).recent).toEqual([
      chatLine('Amina', BOT_MENTION),
      chatLine('RaisBobo (bot)', h.tg.textsTo(GROUP_ID)[0]!),
    ]);
  });

  it('stores nothing for the canned replies to /start and /help', async () => {
    const h = await harness();
    await h.send(privateText(TG.amina, '/start'));
    await h.send(privateText(TG.amina, '/help'));
    expect(h.tg.messagesTo(TG.amina.id)).toHaveLength(2);
    h.model.script(text('ok'));
    await h.send(privateText(TG.amina, 'a question'));

    expect(contextOf(h.model.requests[0]!).recent).toEqual([chatLine('Amina', '/start'), chatLine('Amina', '/help')]);
  });

  it('stores nothing for the reply to /access in the owner chat', async () => {
    const h = await harness();
    await h.send(privateText(TG.amina, '/access'));
    expect(h.tg.messagesTo(TG.amina.id)).toHaveLength(1);
    const shown = h.tg.messagesTo(TG.amina.id)[0]!;

    expect(await h.rawStore.getChatMessage(TG.amina.id, null, shown.messageId!)).toBeNull();
  });

  it('shares a topic between two people: the next turn sees both exchanges in order', async () => {
    const h = await harness();
    h.model.repeat(text('noted'));
    await h.send(topicText(TG.amina, GROUP_ID, 7, `${BOT_MENTION} amina one`));
    h.now.value = new Date(h.now.value.getTime() + 60_000);
    await h.send(topicText(TG.bek, GROUP_ID, 7, `${BOT_MENTION} bek one`));
    await h.send(topicText(TG.amina, GROUP_ID, 7, `${BOT_MENTION} amina two`));

    expect(contextOf(h.model.requests.at(-1)!).recent).toEqual([
      chatLine('Amina', `${BOT_MENTION} amina one`),
      chatLine('RaisBobo (bot)', 'noted'),
      chatLine('Bek', `${BOT_MENTION} bek one`, '2026-11-08 13:01'),
      chatLine('RaisBobo (bot)', 'noted', '2026-11-08 13:01'),
    ]);
  });
});

describe('a failing store never blocks an answer', () => {
  it('still answers when storing the question and the answer fails, and logs it', async () => {
    const h = await harness();
    h.failStore('recordChatMessage', 5);
    h.model.script(text('Answered anyway.'));
    await h.send(privateText(TG.amina, 'hello'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Answered anyway.']);
    expect(h.logs.join('')).toContain('memory_record_failed');
  });

  it('still answers, with no history, when the window cannot be read', async () => {
    const h = await harness();
    h.model.repeat(text('ok'));
    await h.send(privateText(TG.amina, 'first'));
    h.failStore('chatContext');
    await h.send(privateText(TG.amina, 'second'));

    expect(contextOf(h.model.requests.at(-1)!)).toEqual({ recent: [], brief: null, recalled: [] });
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['ok', 'ok']);
    expect(h.logs.join('')).toContain('memory_window_failed');
  });
});

describe('the short-term window', () => {
  it('survives a restart: the last exchange reaches the model after the process restarts', async () => {
    const h = await harness();
    h.model.script(text('Green, you said.'));
    await h.send(privateText(TG.amina, 'my favourite colour is green'));

    const after = await createHarness({ register: register(), store: h.rawStore, clock: h.now, world: h.tg.world });
    after.model.script(text('Green.'));
    await after.send(privateText(TG.amina, 'what is my favourite colour?'));

    expect(contextOf(after.model.requests[0]!).recent).toEqual([
      chatLine('Amina', 'my favourite colour is green'),
      chatLine('RaisBobo (bot)', 'Green, you said.'),
    ]);
  });

  it('leaves out an exchange 31 days old and keeps one 29 days old', async () => {
    const h = await harness();
    h.model.repeat(text('ok'));
    await h.send(privateText(TG.amina, 'thirty-one days ago'));
    h.now.value = new Date(h.now.value.getTime() + 2 * 24 * 60 * 60 * 1000);
    await h.send(privateText(TG.amina, 'twenty-nine days ago'));
    h.now.value = new Date(h.now.value.getTime() + 29 * 24 * 60 * 60 * 1000);
    await h.send(privateText(TG.amina, 'today'));

    expect(contextOf(h.model.requests.at(-1)!).recent).toEqual([
      chatLine('Amina', 'twenty-nine days ago', '2026-11-10 13:00'),
      chatLine('RaisBobo (bot)', 'ok', '2026-11-10 13:00'),
    ]);
  });

  it('hands the newest 100 messages word for word and the 100 before them to the brief model', async () => {
    const h = await harness();
    h.model.repeat((params) => text(isAnswering(params) ? 'ok' : 'the brief'));
    for (let i = 0; i < 105; i += 1) {
      await h.send(privateText(TG.amina, `message ${i}`));
      // Five minutes apart, so answers and briefs stay under the hourly limit of 30 model calls.
      h.now.value = new Date(h.now.value.getTime() + 5 * 60_000);
    }

    const answering = h.model.requests.filter(isAnswering);
    const view = contextOf(answering.at(-1)!);
    expect(view.recent).toHaveLength(100);
    expect(view.recent[0]).toBe(chatLine('Amina', 'message 54', '2026-11-08 17:30'));
    expect(view.recent.at(-1)).toBe(chatLine('RaisBobo (bot)', 'ok', '2026-11-08 21:35'));
    expect(view.brief).toBe('the brief');
    const sentToBrief = h.model.requests.filter((request) => !isAnswering(request)).at(-1)!.messages[0]!.content as string;
    expect(sentToBrief).toContain(chatLine('Amina', 'message 4', '2026-11-08 13:20'));
    expect(sentToBrief).not.toContain('] message 3\n');
    expect(sentToBrief).toContain(chatLine('Amina', 'message 53', '2026-11-08 17:25'));
    expect(sentToBrief).not.toContain('] message 54\n');
  });

  it('drops an exchange from the window when its question is forgotten', async () => {
    const h = await harness();
    h.model.repeat(text('ok'));
    const secret = privateText(TG.amina, 'the secret plan');
    await h.send(secret);
    await h.send(privateText(TG.amina, 'something else'));
    await h.rawStore.deleteChatMessage(TG.amina.id, null, idOf(secret));
    await h.send(privateText(TG.amina, 'third'));

    expect(contextOf(h.model.requests.at(-1)!).recent).toEqual([
      chatLine('Amina', 'something else'),
      chatLine('RaisBobo (bot)', 'ok'),
    ]);
  });
});

describe('the member tier window', () => {
  const MEMBERS = -1001000000400;

  async function memberHarness(): Promise<Harness> {
    const h = await createHarness({
      register: {
        on: true,
        groups: [
          { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
          { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
        ],
        exec: [TG.amina.id],
        brief: [],
        mail: new Map(),
        owner: TG.amina.id,
        members: { dailyRequests: 50, maxAnswerTokens: 400 },
        memory: { exclude: [] },
      },
    });
    h.tg.setStatus(MEMBERS, TG.member.id, 'member');
    return h;
  }

  it('shares a member exchange in the members group with the next question of any member', async () => {
    const h = await memberHarness();
    h.tg.setStatus(MEMBERS, TG.bek.id, 'member');
    h.model.repeat(text('Member answer.'));
    await h.send(groupText(TG.member, MEMBERS, `${BOT_MENTION} when is the next event?`));
    h.now.value = new Date(h.now.value.getTime() + 60_000);
    await h.send(groupText(TG.bek, MEMBERS, `${BOT_MENTION} how do I join?`));
    h.now.value = new Date(h.now.value.getTime() + 60_000);
    await h.send(groupText(TG.member, MEMBERS, `${BOT_MENTION} and where?`));

    expect(contextOf(h.model.requests.at(-1)!).recent).toEqual([
      chatLine('unregistered "Member"', `${BOT_MENTION} when is the next event?`),
      chatLine('RaisBobo (bot)', 'Member answer.'),
      chatLine('Bek', `${BOT_MENTION} how do I join?`, '2026-11-08 13:01'),
      chatLine('RaisBobo (bot)', 'Member answer.', '2026-11-08 13:01'),
    ]);
  });

  it('keeps the exec tier and the member tier of one person apart in the same chat', async () => {
    const h = await memberHarness();
    h.tg.setStatus(MEMBERS, TG.amina.id, 'member');
    h.model.repeat(text('ok'));
    // Amina asks in the members group: the member tier answers, under its own key space.
    await h.send(groupText(TG.amina, MEMBERS, `${BOT_MENTION} as a member`));
    const store = h.rawStore;
    const row = h.tg.messagesTo(MEMBERS)[0]!;
    expect(await store.getChatMessage(MEMBERS, null, row.messageId!)).not.toBeNull();
    expect((await store.getChatMessage(MEMBERS, null, row.messageId!))!.answerTier).toBe('member');
    const query = { chatId: MEMBERS, threadId: null, since: new Date(0), excludeMessageId: null, limit: 10 };
    const withoutExecRows = await store.chatContext({ ...query, conversationId: null, includeExecRows: false });
    expect(withoutExecRows.map((entry) => entry.text)).toEqual(['ok', `${BOT_MENTION} as a member`]);
    expect((await store.chatContext({ ...query, conversationId: null, includeExecRows: true })).map((entry) => entry.text)).toEqual(['ok', `${BOT_MENTION} as a member`]);
  });
});

describe('the daily purge', () => {
  it('is reachable from the app, deletes what is older than 180 days and keeps a row 100 days old', async () => {
    const h = await harness();
    const ancient = groupText(TG.bek, GROUP_ID, 'ancient history');
    await h.send(ancient);
    h.now.value = new Date(h.now.value.getTime() + 81 * 24 * 60 * 60 * 1000);
    const kept = groupText(TG.bek, GROUP_ID, 'a hundred days old');
    await h.send(kept);
    h.now.value = new Date(h.now.value.getTime() + 100 * 24 * 60 * 60 * 1000);

    expect(await h.app.memory.purge()).toBe(1);
    expect(await h.rawStore.getChatMessage(GROUP_ID, null, idOf(ancient))).toBeNull();
    expect(await h.rawStore.getChatMessage(GROUP_ID, null, idOf(kept))).not.toBeNull();
    expect(await h.app.memory.purge()).toBeNull();
  });
});

describe('what a tool call sees of the question itself', () => {
  it('does not return the question being answered from search_chat_memory', async () => {
    const h = await harness();
    await h.send(groupText(TG.bek, GROUP_ID, 'the gala budget is 900 EUR'));
    h.model.script(tool('search_chat_memory', { query: 'gala budget' }), text('ok'));
    await h.send(privateText(TG.amina, 'what was the gala budget?'));

    const result = JSON.parse(h.model.toolResults(1)[0]!.content as string) as { messages: { text: string }[] };
    expect(result.messages.map((entry) => entry.text)).toEqual(['the gala budget is 900 EUR']);
  });
});

/** The update stamped with the test clock, as `send` does, for tests that deliver without waiting. */
function stamped(h: Harness, update: Update): Update {
  return { ...update, message: { ...update.message!, date: Math.floor(h.now.value.getTime() / 1000) } };
}

describe('the order of the writes of one message', () => {
  it('stores an edit after the insert it changes, even when the insert is slow', async () => {
    const h = await harness();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.onStore('recordChatMessage', () => gate);
    const original = groupText(TG.bek, GROUP_ID, 'The gala is on the 5th');
    await h.deliver(original);
    await h.deliver(edited({ ...original, message: { ...original.message!, text: 'The gala is on the 6th' } }));
    expect(await h.rawStore.getChatMessage(GROUP_ID, null, idOf(original))).toBeNull();

    release();
    await h.app.idle();

    expect((await h.rawStore.getChatMessage(GROUP_ID, null, idOf(original)))!.text).toBe('The gala is on the 6th');
  });

  it('applies two edits that arrive before the insert in the order they were made', async () => {
    const h = await harness();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.onStore('recordChatMessage', () => gate);
    const original = groupText(TG.bek, GROUP_ID, 'The gala is on the 5th');
    await h.deliver(original);
    await h.deliver(edited({ ...original, message: { ...original.message!, text: 'The gala is on the 6th' } }));
    await h.deliver(edited({ ...original, message: { ...original.message!, text: 'The gala is on the 7th' } }));

    release();
    await h.app.idle();

    expect((await h.rawStore.getChatMessage(GROUP_ID, null, idOf(original)))!.text).toBe('The gala is on the 7th');
  });

  it('stores the answers of a turn before the next turn reads its window', async () => {
    const h = await harness();
    h.onStore('recordChatMessage', async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
    h.model.script(text('first answer'), text('second answer'));
    await h.deliver(stamped(h, privateText(TG.amina, 'first question')));
    h.app.flushBursts();
    await h.deliver(stamped(h, privateText(TG.amina, 'second question')));
    h.app.flushBursts();
    await h.app.idle();

    expect(h.model.requests).toHaveLength(2);
    expect(contextOf(h.model.requests[1]!).recent).toEqual([
      chatLine('Amina', 'first question'),
      chatLine('RaisBobo (bot)', 'first answer'),
    ]);
  });

  it('waits for a slow store of the question itself before the next turn reads its window', async () => {
    const h = await harness();
    h.onStore('recordChatMessage', (call) => (call === 1 ? delay(40) : undefined));
    h.model.script(text('first answer'), text('second answer'));
    await h.deliver(stamped(h, privateText(TG.amina, 'first question')));
    h.app.flushBursts();
    await h.deliver(stamped(h, privateText(TG.amina, 'second question')));
    h.app.flushBursts();
    await h.app.idle();

    expect(h.model.requests).toHaveLength(2);
    expect(contextOf(h.model.requests[1]!).recent).toEqual([
      chatLine('Amina', 'first question'),
      chatLine('RaisBobo (bot)', 'first answer'),
    ]);
  });

  it('waits for a slow store of a confirmation card before the next turn reads its window', async () => {
    const h = await harness();
    // The card is the first row stored: it is posted while the turn runs, before the question's own store starts.
    h.onStore('recordChatMessage', (call) => (call === 1 ? delay(40) : undefined));
    h.model.script(tool('save_to_knowledge', { text: 'The gala is on the 5th.' }), text('Card is up.'), text('second answer'));
    await h.deliver(stamped(h, privateText(TG.amina, 'save that the gala is on the 5th')));
    h.app.flushBursts();
    await h.deliver(stamped(h, privateText(TG.amina, 'second question')));
    h.app.flushBursts();
    await h.app.idle();

    expect(h.model.requests).toHaveLength(3);
    const recent = contextOf(h.model.requests[2]!).recent;
    expect(recent[0]).toBe(chatLine('Amina', 'save that the gala is on the 5th'));
    const rest = recent.slice(1).join('\n');
    expect(rest).toContain(`${chatLine('RaisBobo (bot)', CARD_PREFIX)}`.slice(0, -0));
    expect(rest).toContain('The gala is on the 5th.');
  });
});

describe('an edit that removes the text', () => {
  /** A photo with a caption, and the same message edited so that it has neither text nor caption. */
  function photoWithCaption(caption: string): { original: Update; stripped: Update } {
    const { text: _text, ...base } = groupText(TG.bek, GROUP_ID, 'x').message!;
    const original: Update = { update_id: 910, message: { ...base, caption } };
    const stripped: Update = { update_id: 911, edited_message: { ...base, message_id: base.message_id, edit_date: 1 } };
    return { original, stripped };
  }

  it('is stored as an empty text', async () => {
    const h = await harness();
    const { original, stripped } = photoWithCaption('The poster draft');
    await h.send(original);
    expect((await h.rawStore.getChatMessage(GROUP_ID, null, idOf(original)))!.text).toBe('The poster draft');

    await h.send(stripped);

    expect((await h.rawStore.getChatMessage(GROUP_ID, null, idOf(original)))!.text).toBe('');
  });

  it('is never recalled afterwards', async () => {
    const h = await harness();
    const { original, stripped } = photoWithCaption('The poster draft');
    await h.send(original);
    await h.send(stripped);
    h.model.script(tool('search_chat_memory', { query: 'poster draft' }), text('Nothing.'));

    await h.send(privateText(TG.amina, 'what did we say about the artwork?'));

    const result = JSON.parse(h.model.toolResults(1)[0]!.content as string) as { messages: unknown[] };
    expect(result.messages).toEqual([]);
  });
});

describe('/deep with nothing after it', () => {
  it('sends its fixed reply and stores neither the reply nor an exchange', async () => {
    const h = await harness();
    await h.send(privateText(TG.amina, '/deep'));
    const reply = h.tg.messagesTo(TG.amina.id)[0]!;

    expect(reply).toBeDefined();
    expect(await h.rawStore.getChatMessage(TG.amina.id, null, reply.messageId!)).toBeNull();
    h.model.script(text('ok'));
    await h.send(privateText(TG.amina, 'a real question'));
    expect(h.model.requests[0]!.messages).toHaveLength(1);
  });
});
