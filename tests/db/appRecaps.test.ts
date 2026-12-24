import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { answerTurn } from '../../src/bot/answerTurn';
import { PrismaRecapStore } from '../../src/recaps/recapStore';
import type * as RecapText from '../../src/recaps/text';
import { PAGES } from '../helpers/chatWeb';
import { text } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, MINUTE, START_TIME, testPrisma, TG, type Harness } from '../helpers/harness';
import { privateText, type ApiCall } from '../helpers/telegram';

// The recap of a sitting in the Mini App: the real bot, web turns and tables, a scripted model and the offline Telegram.

const prisma = testPrisma();
const AMINA = TG.amina.id;
const HOUR = 60 * MINUTE;
const CHAT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
/** The first ids the web chat gives out: a question, a line told meanwhile, its answer; then the next question. */
const FIRST_QUESTION = -2147483647;
const SECOND_QUESTION = -2147483644;
const register: AccessRegister = {
  on: true,
  groups: [{ key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' }],
  exec: [AMINA],
  brief: [],
  mail: new Map(),
  owner: AMINA,
  members: null,
};

/** What a recap says; stage by stage the words change, the sending does not. */
const words = vi.hoisted(() => ({ nothing: false }));
vi.mock('../../src/recaps/text', async (original) => {
  const { recapText } = await original<typeof RecapText>();
  return { recapText: (...of: Parameters<typeof recapText>) => (words.nothing ? Promise.resolve(null) : recapText(...of)) };
});

beforeEach(() => {
  words.nothing = false;
});
afterAll(() => prisma.$disconnect());

/** The bot with its recaps on, and their first tick done. */
async function world(): Promise<Harness> {
  const h = await createHarness({ register, pages: PAGES, recaps: new PrismaRecapStore(prisma) });
  await h.app.recaps!.tick();
  return h;
}

async function ask(h: Harness, question = 'When is the regatta?', conversationId: string | null = null): Promise<void> {
  h.model.script(text('On Sunday.'));
  const result = await answerTurn(h.app.answerDeps, { userId: AMINA, conversationId, senderName: 'Amina', text: question });
  expect(result.kind).toBe('answered');
}

/** `ms` later the minute timer of the recaps fires. */
async function later(h: Harness, ms: number): Promise<void> {
  await h.app.idle();
  h.now.value = new Date(h.now.value.getTime() + ms);
  await h.app.recaps!.tick();
}

const recaps = (h: Harness): ApiCall[] => h.tg.messagesTo(AMINA).filter(({ payload }) => payload.text === 'Asked in the app');
/** Tries Telegram refused too: it refuses an edit that changes nothing, which these with their fixed words are. */
const edits = (h: Harness): ApiCall[] => h.tg.calls.filter(({ method, payload }) => method === 'editMessageText' && payload.chat_id === AMINA);
const buttons = (address: string) => ({ inline_keyboard: [[{ text: 'Open chat', web_app: { url: address } }]] });

describe('the recap of a sitting in the app', () => {
  it('comes 15 minutes after the last answer, silent, as one message for the sitting', async () => {
    const h = await world();
    await ask(h);
    await later(h, 10 * MINUTE);
    await ask(h, 'And who steers?');
    await later(h, 15 * MINUTE - 1);
    expect(recaps(h)).toEqual([]);

    await later(h, 1);
    await later(h, MINUTE);

    expect(recaps(h).map(({ payload }) => payload)).toEqual([
      { chat_id: AMINA, text: 'Asked in the app', disable_notification: true, reply_markup: buttons(`https://rais.example.org/app?message=${FIRST_QUESTION}`) },
    ]);
  });

  it('waits while a web turn of the person runs in any conversation', async () => {
    const h = await world();
    await h.rawStore.createConversation({ id: CHAT, userId: AMINA, kind: 'chat', title: 'Boats', originPageId: null, originMessageId: null, parentConversationId: null, createdAt: START_TIME });
    await ask(h);
    let finish = (): void => undefined;
    const waiting = new Promise<void>((resolve) => (finish = resolve));
    let begun = (): void => undefined;
    const started = new Promise<void>((resolve) => (begun = resolve));
    h.onStore('allocateChatMessageId', () => (begun(), waiting));
    const turn = ask(h, 'Which boat?', CHAT);
    await started;

    await later(h, 20 * MINUTE);
    expect(recaps(h)).toEqual([]);

    finish();
    await turn;
    await later(h, 15 * MINUTE);
    expect(recaps(h)).toHaveLength(1);
  });

  it('opens a separate conversation at its first message', async () => {
    const h = await world();
    await h.rawStore.createConversation({ id: CHAT, userId: AMINA, kind: 'chat', title: 'Boats', originPageId: null, originMessageId: null, parentConversationId: null, createdAt: START_TIME });
    await ask(h, 'Which boat?', CHAT);
    await later(h, 15 * MINUTE);

    expect(recaps(h)[0]!.payload.reply_markup).toEqual(buttons(`https://rais.example.org/app?chat=${CHAT}&message=${FIRST_QUESTION}`));
  });

  it('is edited to cover the next sitting while it is the last thing in the chat', async () => {
    const h = await world();
    await ask(h);
    await later(h, 15 * MINUTE);
    await ask(h, 'And who steers?');
    await later(h, 15 * MINUTE);

    expect(recaps(h)).toHaveLength(1);
    expect(edits(h).map(({ payload }) => payload)).toEqual([
      { chat_id: AMINA, message_id: recaps(h)[0]!.messageId, text: 'Asked in the app', reply_markup: buttons(`https://rais.example.org/app?message=${FIRST_QUESTION}`) },
    ]);
  });

  it('is sent anew when Telegram no longer has the earlier one', async () => {
    const h = await world();
    await ask(h);
    await later(h, 15 * MINUTE);
    h.tg.markGone(AMINA, recaps(h)[0]!.messageId!);
    await ask(h, 'And who steers?');
    await later(h, 15 * MINUTE);

    expect(recaps(h)).toHaveLength(2);
  });

  it.each([
    ['is still edited just before 48 hours', -1, 1],
    ['is sent anew from 48 hours on', 0, 2],
  ])('%s', async (_title, offset, messages) => {
    const h = await world();
    await ask(h);
    await later(h, 15 * MINUTE);
    // Counted from the message itself, not from the sitting that joined it last.
    await ask(h, 'And who steers?');
    await later(h, HOUR);
    await later(h, 47 * HOUR - 15 * MINUTE + offset);
    await ask(h, 'Who brings the oars?');
    await later(h, 15 * MINUTE);
    expect(recaps(h)).toHaveLength(messages);
  });

  it.each([
    ['a message of the bot such as a reminder', (h: Harness) => h.app.bot.api.sendMessage(AMINA, 'Reminder')],
    ['a word of the person that got no answer', async (h: Harness) => {
      h.tg.notStarted.add(AMINA);
      await h.send(privateText(TG.amina, '/ideas'));
      h.tg.notStarted.delete(AMINA);
    }],
  ])('is not edited after %s: the next sitting gets its own', async (_title, write) => {
    const h = await world();
    await ask(h);
    await later(h, 15 * MINUTE);
    await write(h);
    await h.app.idle();
    await ask(h, 'And who steers?');
    await later(h, 15 * MINUTE);

    expect(edits(h).filter(({ payload }) => payload.message_id === recaps(h)[0]!.messageId)).toEqual([]);
    expect(recaps(h).map(({ payload }) => payload.reply_markup)).toEqual([FIRST_QUESTION, SECOND_QUESTION].map((id) => buttons(`https://rais.example.org/app?message=${id}`)));
  });

  it('leaves a message whose seal failed alone', async () => {
    const h = await world();
    const seal = vi.spyOn(PrismaRecapStore.prototype, 'seal').mockRejectedValue(new Error('store unavailable'));
    try {
      await h.app.bot.api.sendMessage(AMINA, 'Reminder');
      await h.app.idle();
    } finally {
      seal.mockRestore();
    }
    expect(h.tg.textsTo(AMINA)).toEqual(['Reminder']);
    expect(h.logs.filter((line) => line.includes('app_recap_seal_failed'))).toHaveLength(1);
  });

  it('is tried once when the person blocked the bot, and logs no id and no words', async () => {
    const h = await world();
    await ask(h);
    h.logs.length = 0;
    h.tg.notStarted.add(AMINA);
    await later(h, 15 * MINUTE);
    h.tg.notStarted.delete(AMINA);
    await later(h, MINUTE);

    expect(h.tg.calls.filter(({ method }) => method === 'sendMessage').map(({ failed }) => failed)).toEqual([true]);
    const lines = h.logs.filter((line) => line.includes('app_recap')).map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines.map(({ level: _level, time: _time, ...rest }) => rest)).toEqual([
      { err: { name: 'GrammyError', code: 403 }, msg: 'app_recap_not_delivered' },
      { event: 'app_recaps', sent: 0, edited: 0, closed: 1, uncertain: 0, msg: 'app recaps' },
    ]);
  });

  it('does not come for a person who lost access, also not once they have it again', async () => {
    const h = await world();
    await ask(h);
    await later(h, 15 * MINUTE - 1);
    // The answer of a moment ago is remembered and must not count.
    expect((await h.app.access.tier(AMINA)).kind).toBe('exec');
    h.tg.setStatus(GROUP_ID, AMINA, 'left');
    await later(h, 1);
    h.tg.setStatus(GROUP_ID, AMINA, 'member');
    await later(h, MINUTE);

    expect(recaps(h)).toEqual([]);
  });

  it('is not sent when there is nothing to say, and its sitting is closed', async () => {
    const h = await world();
    await ask(h);
    words.nothing = true;
    await later(h, 15 * MINUTE);
    words.nothing = false;
    await later(h, MINUTE);

    expect(recaps(h)).toEqual([]);
  });

  it('is no message of the chat the app shows', async () => {
    const h = await world();
    await ask(h);
    await later(h, 15 * MINUTE);

    expect(recaps(h)).toHaveLength(1);
    expect((await prisma.chatMessage.findMany({ orderBy: { messageId: 'asc' }, select: { text: true } })).map((row) => row.text)).toEqual(['When is the regatta?', 'On Sunday.']);
  });

  it.each([
    ['comes for an answer 24 hours old', 0, 1],
    ['does not come for an older answer', 1, 0],
  ])('%s after a long stop', async (_title, over, messages) => {
    const h = await world();
    await ask(h);
    await later(h, 24 * HOUR + over);
    expect(recaps(h)).toHaveLength(messages);
  });

  it('does not come for what was asked before the feature first ran', async () => {
    const h = await createHarness({ register, pages: PAGES, recaps: new PrismaRecapStore(prisma) });
    await ask(h);
    await later(h, MINUTE);
    await later(h, 15 * MINUTE);
    expect(recaps(h)).toEqual([]);
  });
});

describe('the claim of a sitting', () => {
  it('goes to one of two processes that saw it due together', async () => {
    const h = await world();
    await ask(h);
    await h.app.idle();
    const at = new Date(h.now.value.getTime() + 15 * MINUTE);
    const [one, two] = [new PrismaRecapStore(prisma), new PrismaRecapStore(prisma)];
    const [mine, theirs] = [(await one.due(at))[0]!, (await two.due(at))[0]!];

    const claims = await Promise.all([one.claim(mine, at), two.claim(theirs, at)]);

    expect(claims.filter((claim) => claim !== null)).toHaveLength(1);
    expect(await prisma.appRecap.count()).toBe(1);
  });
});
