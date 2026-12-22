import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { createHarness, GROUP_ID, HOUR, MINUTE, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { text } from '../helpers/fakeModel';
import { BOT_MENTION, documentMessage, groupText, photoMessage, privateChat, privateText, user, voiceMessage } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const MEMBERS = -1001000000400;

const HELLO =
  "Hey! I don't think we know each other yet.\n\n" +
  "Already in UzSU? Ask your team to add you to their group, and we'll get properly acquainted.\n\n" +
  "Not a member yet? You're welcome to join us.";
const BUTTON = { inline_keyboard: [[{ text: 'Join UzSU', url: 'https://studentsunion.uz/join' }]] };

function register(over: Partial<AccessRegister> = {}): AccessRegister {
  return {
    on: true,
    groups: [
      { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
      { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
    ],
    exec: [TG.amina.id, TG.bek.id],
    brief: [],
    mail: new Map(),
    owner: TG.amina.id,
    members: { dailyRequests: 20, maxAnswerTokens: 400 },
    ...over,
  };
}

const harness = (over: Partial<AccessRegister> = {}): Promise<Harness> => createHarness({ register: register(over) });

const sent = (h: Harness, userId: number) => h.tg.messagesTo(userId).map((call) => [call.payload.text, call.payload.reply_markup]);
const stranger = TG.stranger;

describe('a stranger writing in private', () => {
  it('gets the greeting with the join button, once', async () => {
    const h = await harness();

    await h.send(privateText(stranger, 'hi'));
    await h.send(privateText(stranger, 'hello?'));

    expect(sent(h, stranger.id)).toEqual([[HELLO, BUTTON]]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('is greeted again after 24 hours and not a minute earlier', async () => {
    const h = await harness();
    await h.send(privateText(stranger, 'hi'));

    h.now.value = new Date(h.now.value.getTime() + 24 * HOUR - MINUTE);
    await h.send(privateText(stranger, 'still there?'));
    expect(sent(h, stranger.id)).toHaveLength(1);

    h.now.value = new Date(h.now.value.getTime() + MINUTE);
    await h.send(privateText(stranger, 'and now?'));
    expect(sent(h, stranger.id)).toEqual([[HELLO, BUTTON], [HELLO, BUTTON]]);
  });

  it.each([
    ['/start', () => privateText(stranger, '/start')],
    ['a voice message', () => voiceMessage(stranger, privateChat(stranger), { id: 'v', duration: 3 })],
    ['a forward', () => privateText(stranger, 'news', { forward_origin: { type: 'hidden_user', sender_user_name: 'x', date: 0 } })],
    ['a document', () => documentMessage(stranger, privateChat(stranger), { id: 'd', size: 3, name: 'a.txt', mime: 'text/plain' })],
    ['a location', () => privateText(stranger, '', { text: undefined, location: { latitude: 1, longitude: 2 } })],
  ])('is greeted for %s', async (_name, update) => {
    const h = await harness();

    await h.send(update());

    expect(sent(h, stranger.id)).toEqual([[HELLO, BUTTON]]);
  });

  it('gets one greeting for an album', async () => {
    const h = await harness();
    const part = (id: string) => photoMessage(stranger, privateChat(stranger), [{ id, size: 10, width: 10 }], undefined, { media_group_id: 'album' });

    await Promise.all([h.deliver(part('a')), h.deliver(part('b')), h.deliver(part('c'))]);
    await h.app.idle();

    expect(sent(h, stranger.id)).toEqual([[HELLO, BUTTON]]);
  });

  it('gets one greeting for two messages at the same moment', async () => {
    const h = await harness();

    await Promise.all([h.deliver(privateText(stranger, 'one')), h.deliver(privateText(stranger, 'two'))]);
    await h.app.idle();

    expect(sent(h, stranger.id)).toEqual([[HELLO, BUTTON]]);
  });

  it('gets the greeting when on the exec list but in no group', async () => {
    const h = await harness({ exec: [TG.dilnoza.id] });

    await h.send(privateText(TG.dilnoza, 'hi'));

    expect(sent(h, TG.dilnoza.id)).toEqual([[HELLO, BUTTON]]);
  });

  it('is left in silence while the member tier is off', async () => {
    const h = await harness({ members: null });

    await h.send(privateText(stranger, 'hi'));

    expect(h.tg.visibleCalls()).toEqual([]);
  });

  it('is not greeted again after a blocked send, and the failure is logged by class and code', async () => {
    const h = await harness();
    h.tg.failNext('sendMessage', 403, 'Forbidden: bot was blocked by the user');

    await h.send(privateText(stranger, 'hi'));
    await h.send(privateText(stranger, 'hi again'));

    expect(h.tg.calls.filter((call) => call.method === 'sendMessage')).toHaveLength(1);
    const logged = h.logs.map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => line.msg === 'stranger_answer_failed');
    expect(logged).toMatchObject([{ err: { name: 'GrammyError', code: 403 } }]);
    expect(h.logs.join('')).not.toContain('stranger_answered');
  });

  it('leaves nothing about the person or the message in the store or the log', async () => {
    const h = await harness();
    const update = privateText(stranger, 'my secret question');

    await h.send(update);

    expect(await h.rawStore.getChatMessage(stranger.id, update.message!.message_id)).toBeNull();
    const logs = h.logs.join('');
    expect(logs).toContain('"event":"stranger_answered"');
    for (const word of [String(stranger.id), 'Stranger', 'some_stranger', 'secret']) expect(logs).not.toContain(word);
  });

  it('is remembered for 1000 people, the oldest dropped first', async () => {
    const h = await harness();
    const person = (n: number) => user(20_000 + n, 'Visitor');
    for (let n = 1; n <= 1001; n += 1) await h.send(privateText(person(n), 'hi'));

    await h.send(privateText(person(2), 'again'));
    expect(sent(h, person(2).id)).toHaveLength(1);
    await h.send(privateText(person(1), 'again'));
    expect(sent(h, person(1).id)).toHaveLength(2);
  }, 30_000);
});

describe('who is never greeted as a stranger', () => {
  it.each([
    ['a member', TG.member, MEMBERS],
    ['an officer', TG.member, GROUP_ID],
    ['an exec', TG.amina, GROUP_ID],
  ])('%s gets an answer instead', async (_name, who, chatId) => {
    const h = await harness();
    h.tg.setStatus(GROUP_ID, TG.member.id, 'left');
    h.tg.setStatus(chatId, who.id, 'member');
    h.model.script(text('Salom.'));

    await h.send(privateText(who, 'salom'));

    expect(h.tg.textsTo(who.id)).toEqual(['Salom.']);
  });

  it('someone Telegram cannot be asked about, who is greeted once it can', async () => {
    const h = await harness();
    h.tg.failNext('getChatMember', 500, 'Internal Server Error');
    h.tg.failNext('getChatMember', 500, 'Internal Server Error');
    h.tg.failNext('getChatMember', 500, 'Internal Server Error');
    h.tg.failNext('getChatMember', 500, 'Internal Server Error');

    await h.send(privateText(stranger, 'hi'));
    expect(h.tg.visibleCalls()).toEqual([]);

    await h.send(privateText(stranger, 'hi again'));
    expect(sent(h, stranger.id)).toEqual([[HELLO, BUTTON]]);
  });

  it('someone added a minute ago, although the cache still says no', async () => {
    const h = await harness();
    expect(await h.app.access.tier(stranger.id)).toEqual({ kind: 'none' });
    h.tg.setStatus(MEMBERS, stranger.id, 'member');

    await h.send(privateText(stranger, 'hi'));
    expect(sent(h, stranger.id)).toEqual([]);

    h.model.script(text('Now I know you.'));
    await h.send(privateText(stranger, 'hi again'));
    expect(h.tg.textsTo(stranger.id)).toEqual(['Now I know you.']);
  });

  it('a person who writes in a group, even one a lookup does not find there', async () => {
    const h = await harness();

    await h.send(groupText(stranger, GROUP_ID, `${BOT_MENTION} hi`));

    expect(h.tg.messagesTo(GROUP_ID)).toEqual([]);
    expect(h.tg.messagesTo(stranger.id)).toEqual([]);
  });

  it('a bot, and a service message from a person', async () => {
    const h = await harness();

    await h.send(privateText({ ...stranger, is_bot: true }, 'beep'));
    await h.send(privateText(stranger, '', { text: undefined, pinned_message: { message_id: 1, date: 0, chat: privateChat(stranger) } }));

    expect(h.tg.visibleCalls()).toEqual([]);
  });
});
