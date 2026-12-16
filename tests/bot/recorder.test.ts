import type { Update } from 'grammy/types';
import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { allowedUpdates } from '../../src/app';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { createHarness as createDoor, GROUP_ID as MEMBER_CHAT } from '../helpers/doorHarness';
import { CARD_PREFIX } from '../../src/memory/chatMemory';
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
    expect(allowedUpdates(false)).toContain('edited_message');
    expect(allowedUpdates(true)).toContain('edited_message');
  });

  it('stores a group message with its sender, chat title, topic and Telegram date', async () => {
    const h = await harness();
    const update = topicText(TG.bek, GROUP_ID, 7, 'The venue is booked');
    await h.send(update);

    const row = await h.rawStore.getChatMessage(GROUP_ID, idOf(update));
    expect(row).toMatchObject({ chatId: GROUP_ID, threadId: 7, senderId: TG.bek.id, senderName: 'Bek', chatTitle: 'Superheroes', text: 'The venue is booked' });
    expect(row!.date).toEqual(h.now.value);
  });

  it('stores no topic for a message outside a topic', async () => {
    const h = await harness();
    const update = groupText(TG.bek, GROUP_ID, 'plain group message');
    await h.send(update);

    expect((await h.rawStore.getChatMessage(GROUP_ID, idOf(update)))!.threadId).toBeNull();
  });

  it('stores the caption of a message that has no text, and nothing for a message with neither', async () => {
    const h = await harness();
    const { text: _text, ...captioned } = groupText(TG.bek, GROUP_ID, 'x').message!;
    const photo: Update = { update_id: 900, message: { ...captioned, caption: 'The poster draft' } };
    const { text: _unused, ...bare } = groupText(TG.bek, GROUP_ID, 'y').message!;
    const sticker: Update = { update_id: 901, message: bare };
    await h.send(photo);
    await h.send(sticker);

    expect((await h.rawStore.getChatMessage(GROUP_ID, idOf(photo)))!.text).toBe('The poster draft');
    expect(await h.rawStore.getChatMessage(GROUP_ID, idOf(sticker))).toBeNull();
  });

  it('stores a private message of a person with a tier, never one of a stranger', async () => {
    const h = await harness();
    h.model.script(text('Here.'));
    const known = privateText(TG.amina, 'my private note');
    const stranger = privateText(TG.stranger, 'let me in');
    await h.send(known);
    await h.send(stranger);

    expect((await h.rawStore.getChatMessage(TG.amina.id, idOf(known)))!.text).toBe('my private note');
    expect(await h.rawStore.getChatMessage(TG.stranger.id, idOf(stranger))).toBeNull();
  });

  it('never stores a chat listed in memory.exclude, group or private', async () => {
    const h = await harness();
    h.model.repeat(text('ok'));
    const inGroup = groupText(TG.amina, EXCLUDED, 'said in the excluded group');
    const privateOfBek = privateText(TG.bek, 'said in an excluded private chat');
    await h.send(inGroup);
    await h.send(privateOfBek);

    expect(await h.rawStore.getChatMessage(EXCLUDED, idOf(inGroup))).toBeNull();
    expect(await h.rawStore.getChatMessage(TG.bek.id, idOf(privateOfBek))).toBeNull();
    expect(h.tg.messagesTo(TG.bek.id)).toHaveLength(1);
  });

  it('never stores a chat that is not configured: the bot leaves it', async () => {
    const h = await harness();
    const update = groupText(TG.amina, -1001000000123, 'in a chat nobody configured');
    await h.send(update);

    expect(await h.rawStore.getChatMessage(-1001000000123, idOf(update))).toBeNull();
  });

  it('stores a message even when nobody asked the bot anything', async () => {
    const h = await harness();
    const update = groupText(TG.bek, GROUP_ID, 'just talking');
    await h.send(update);

    expect(h.model.requests).toHaveLength(0);
    expect(await h.rawStore.getChatMessage(GROUP_ID, idOf(update))).not.toBeNull();
  });
});

describe('edited messages', () => {
  it('update the stored text', async () => {
    const h = await harness();
    const original = groupText(TG.bek, GROUP_ID, 'The gala is on the 5th');
    await h.send(original);
    await h.send(edited({ ...original, message: { ...original.message!, text: 'The gala is on the 6th' } }));

    expect((await h.rawStore.getChatMessage(GROUP_ID, idOf(original)))!.text).toBe('The gala is on the 6th');
  });

  it('never bring back a message that is not stored', async () => {
    const h = await harness();
    const original = groupText(TG.bek, GROUP_ID, 'forgotten later');
    await h.send(original);
    await h.rawStore.deleteChatMessage(GROUP_ID, idOf(original));
    await h.send(edited({ ...original, message: { ...original.message!, text: 'edited after being forgotten' } }));

    expect(await h.rawStore.getChatMessage(GROUP_ID, idOf(original))).toBeNull();
  });

  it('leave an excluded chat unstored', async () => {
    const h = await harness();
    const original = groupText(TG.amina, EXCLUDED, 'first text');
    await h.send(edited(original));

    expect(await h.rawStore.getChatMessage(EXCLUDED, idOf(original))).toBeNull();
  });

  it('are stored in the member chat of the door, which handles nothing else of an edit', async () => {
    const h = await createDoor();
    const original = groupText(TG.member, MEMBER_CHAT, 'We meet at six');
    await h.send(original);
    await h.send(edited({ ...original, message: { ...original.message!, text: 'We meet at seven' } }));

    expect((await h.rawStore.getChatMessage(MEMBER_CHAT, idOf(original)))!.text).toBe('We meet at seven');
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
    h.model.script(text('**Bek** has it. See [the page](https://example.com/p).'));
    const question = groupText(TG.amina, GROUP_ID, `${BOT_MENTION} who has the tea?`);
    await h.send(question);

    const sent = h.tg.messagesTo(GROUP_ID)[0]!;
    const row = await h.rawStore.getChatMessage(GROUP_ID, sent.messageId!);
    expect(row).toMatchObject({ senderName: 'RaisBobo', text: 'Bek has it. See the page (https://example.com/p).' });
    expect(row!.date).toEqual(h.now.value);

    h.model.script(text('Still Bek.'));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} and the cups?`));
    const history = h.model.requests.at(-1)!.messages;
    expect(history.slice(0, 2)).toEqual([
      { role: 'user', content: `${BOT_MENTION} who has the tea?` },
      { role: 'assistant', content: 'Bek has it. See the page (https://example.com/p).' },
    ]);
  });

  it('stores every plain chunk of an answer that Telegram refused as HTML', async () => {
    const h = await harness();
    h.model.script(text('First **line**'));
    h.tg.failNext('sendMessage', 400, "Bad Request: can't parse entities: bad");
    await h.send(privateText(TG.amina, 'q'));

    const sent = h.tg.messagesTo(TG.amina.id)[0]!;
    expect((await h.rawStore.getChatMessage(TG.amina.id, sent.messageId!))!.text).toBe('First line');
  });

  it('stores a fixed line as a reply too', async () => {
    const h = await harness();
    h.model.script(message([], 'refusal'), text('ok'));
    await h.send(privateText(TG.amina, 'something'));
    await h.send(privateText(TG.amina, 'and now'));

    const history = h.model.requests[1]!.messages;
    expect(history[0]).toEqual({ role: 'user', content: 'something' });
    expect(history[1]!.role).toBe('assistant');
    expect(typeof history[1]!.content).toBe('string');
    expect(history[1]!.content).not.toBe('');
  });

  it('stores the answer to an empty mention, a fixed line', async () => {
    const h = await harness();
    h.model.script(text('ok'));
    await h.send(groupText(TG.amina, GROUP_ID, BOT_MENTION));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} hello`));

    const history = h.model.requests[0]!.messages;
    expect(history[0]).toEqual({ role: 'user', content: BOT_MENTION });
    expect(history[1]!.content).toBe(h.tg.textsTo(GROUP_ID)[0]);
  });

  it('stores nothing for the canned replies to /start and /help', async () => {
    const h = await harness();
    await h.send(privateText(TG.amina, '/start'));
    await h.send(privateText(TG.amina, '/help'));
    expect(h.tg.messagesTo(TG.amina.id)).toHaveLength(2);
    h.model.script(text('ok'));
    await h.send(privateText(TG.amina, 'a question'));

    expect(h.model.requests[0]!.messages).toHaveLength(1);
  });

  it('stores nothing for the reply to /access in the owner chat', async () => {
    const h = await harness();
    await h.send(privateText(TG.amina, '/access'));
    expect(h.tg.messagesTo(TG.amina.id)).toHaveLength(1);
    const shown = h.tg.messagesTo(TG.amina.id)[0]!;

    expect(await h.rawStore.getChatMessage(TG.amina.id, shown.messageId!)).toBeNull();
  });

  it('keeps the answers of two people in one topic apart', async () => {
    const h = await harness();
    h.model.repeat(text('noted'));
    await h.send(topicText(TG.amina, GROUP_ID, 7, `${BOT_MENTION} amina one`));
    await h.send(topicText(TG.bek, GROUP_ID, 7, `${BOT_MENTION} bek one`));
    await h.send(topicText(TG.amina, GROUP_ID, 7, `${BOT_MENTION} amina two`));

    const history = h.model.requests.at(-1)!.messages;
    expect(history).toHaveLength(3);
    expect(history.slice(0, 2).map((entry) => entry.content)).toEqual([`${BOT_MENTION} amina one`, 'noted']);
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
    h.failStore('chatWindow');
    await h.send(privateText(TG.amina, 'second'));

    expect(h.model.requests.at(-1)!.messages).toHaveLength(1);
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

    expect(after.model.requests[0]!.messages.slice(0, 2)).toEqual([
      { role: 'user', content: 'my favourite colour is green' },
      { role: 'assistant', content: 'Green, you said.' },
    ]);
  });

  it('leaves out an exchange eight days old and keeps one six days old', async () => {
    const h = await harness();
    h.model.repeat(text('ok'));
    await h.send(privateText(TG.amina, 'eight days ago'));
    h.now.value = new Date(h.now.value.getTime() + 2 * 24 * 60 * 60 * 1000);
    await h.send(privateText(TG.amina, 'six days ago'));
    h.now.value = new Date(h.now.value.getTime() + 6 * 24 * 60 * 60 * 1000);
    await h.send(privateText(TG.amina, 'today'));

    const last = h.model.requests.at(-1)!.messages.map((entry) => entry.content);
    expect(last).toEqual(['six days ago', 'ok', expect.anything()]);
  });

  it('drops the oldest exchanges first once the history passes its cap', async () => {
    const h = await harness();
    h.model.repeat(text('a'.repeat(3900)));
    for (let i = 0; i < 30; i += 1) await h.send(privateText(TG.amina, `message ${i}`));

    const messages = h.model.requests.at(-1)!.messages;
    const history = messages.slice(0, -1);
    const size = history.reduce((sum, entry) => sum + (entry.content as string).length, 0);
    expect(size).toBeLessThanOrEqual(100_000);
    expect(history[0]!.role).toBe('user');
    expect(history[0]!.content).not.toBe('message 0');
    expect(history.at(-2)).toEqual({ role: 'user', content: 'message 28' });
    expect(history.length).toBeLessThan(58);
  });

  it('drops an exchange from the window when its question is forgotten', async () => {
    const h = await harness();
    h.model.repeat(text('ok'));
    const secret = privateText(TG.amina, 'the secret plan');
    await h.send(secret);
    await h.send(privateText(TG.amina, 'something else'));
    await h.rawStore.deleteChatMessage(TG.amina.id, idOf(secret));
    await h.send(privateText(TG.amina, 'third'));

    const history = h.model.requests.at(-1)!.messages.map((entry) => entry.content);
    expect(history).toHaveLength(3);
    expect(history.slice(0, 2)).toEqual(['something else', 'ok']);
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

  it('keeps a member exchange in the members group for the next question, apart from other members', async () => {
    const h = await memberHarness();
    h.tg.setStatus(MEMBERS, TG.bek.id, 'member');
    h.model.repeat(text('Member answer.'));
    await h.send(groupText(TG.member, MEMBERS, `${BOT_MENTION} when is the next event?`));
    await h.send(groupText(TG.bek, MEMBERS, `${BOT_MENTION} how do I join?`));
    await h.send(groupText(TG.member, MEMBERS, `${BOT_MENTION} and where?`));

    const history = h.model.requests.at(-1)!.messages;
    expect(history).toHaveLength(3);
    expect(history.slice(0, 2)).toEqual([
      { role: 'user', content: `${BOT_MENTION} when is the next event?` },
      { role: 'assistant', content: 'Member answer.' },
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
    expect(await store.getChatMessage(MEMBERS, row.messageId!)).not.toBeNull();
    const asked = await store.chatWindow({ chatId: MEMBERS, threadId: null, askerId: TG.amina.id, tier: 'exec', since: new Date(0), excludeMessageId: null, limit: 10, includeExecRows: true });
    const asMember = await store.chatWindow({ chatId: MEMBERS, threadId: null, askerId: TG.amina.id, tier: 'member', since: new Date(0), excludeMessageId: null, limit: 10, includeExecRows: true });
    expect(asked).toEqual([]);
    expect(asMember).toHaveLength(1);
  });
});

describe('the daily purge', () => {
  it('is reachable from the app and deletes what is older than 90 days', async () => {
    const h = await harness();
    const update = groupText(TG.bek, GROUP_ID, 'ancient history');
    await h.send(update);
    h.now.value = new Date(h.now.value.getTime() + 91 * 24 * 60 * 60 * 1000);

    expect(await h.app.memory.purge()).toBe(1);
    expect(await h.rawStore.getChatMessage(GROUP_ID, idOf(update))).toBeNull();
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
    expect(await h.rawStore.getChatMessage(GROUP_ID, idOf(original))).toBeNull();

    release();
    await h.app.idle();

    expect((await h.rawStore.getChatMessage(GROUP_ID, idOf(original)))!.text).toBe('The gala is on the 6th');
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

    expect((await h.rawStore.getChatMessage(GROUP_ID, idOf(original)))!.text).toBe('The gala is on the 7th');
  });

  it('stores the answers of a turn before the next turn reads its window', async () => {
    const h = await harness();
    h.onStore('recordChatMessage', async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
    h.model.script(text('first answer'), text('second answer'));
    await h.deliver(stamped(h, privateText(TG.amina, 'first question')));
    await h.deliver(stamped(h, privateText(TG.amina, 'second question')));
    await h.app.idle();

    expect(h.model.requests).toHaveLength(2);
    const history = h.model.requests[1]!.messages;
    expect(history).toHaveLength(3);
    expect(history.slice(0, 2)).toEqual([
      { role: 'user', content: 'first question' },
      { role: 'assistant', content: 'first answer' },
    ]);
  });

  it('waits for a slow store of the question itself before the next turn reads its window', async () => {
    const h = await harness();
    h.onStore('recordChatMessage', (call) => (call === 1 ? delay(40) : undefined));
    h.model.script(text('first answer'), text('second answer'));
    await h.deliver(stamped(h, privateText(TG.amina, 'first question')));
    await h.deliver(stamped(h, privateText(TG.amina, 'second question')));
    await h.app.idle();

    expect(h.model.requests).toHaveLength(2);
    const history = h.model.requests[1]!.messages;
    expect(history).toHaveLength(3);
    expect(history.slice(0, 2)).toEqual([
      { role: 'user', content: 'first question' },
      { role: 'assistant', content: 'first answer' },
    ]);
  });

  it('waits for a slow store of a confirmation card before the next turn reads its window', async () => {
    const h = await harness();
    // The card is the first row stored: it is posted while the turn runs, before the question's own store starts.
    h.onStore('recordChatMessage', (call) => (call === 1 ? delay(40) : undefined));
    h.model.script(tool('save_to_knowledge', { text: 'The gala is on the 5th.' }), text('Card is up.'), text('second answer'));
    await h.deliver(stamped(h, privateText(TG.amina, 'save that the gala is on the 5th')));
    await h.deliver(stamped(h, privateText(TG.amina, 'second question')));
    await h.app.idle();

    expect(h.model.requests).toHaveLength(3);
    const history = h.model.requests[2]!.messages;
    expect(history).toHaveLength(3);
    expect(history[0]).toEqual({ role: 'user', content: 'save that the gala is on the 5th' });
    expect(history[1]).toMatchObject({ role: 'assistant', content: expect.stringContaining(CARD_PREFIX) as string });
    expect(history[1]!.content).toContain('The gala is on the 5th.');
    expect(history[1]!.content).toContain('Card is up.');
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
    expect((await h.rawStore.getChatMessage(GROUP_ID, idOf(original)))!.text).toBe('The poster draft');

    await h.send(stripped);

    expect((await h.rawStore.getChatMessage(GROUP_ID, idOf(original)))!.text).toBe('');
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
    expect(await h.rawStore.getChatMessage(TG.amina.id, reply.messageId!)).toBeNull();
    h.model.script(text('ok'));
    await h.send(privateText(TG.amina, 'a real question'));
    expect(h.model.requests[0]!.messages).toHaveLength(1);
  });
});
