import { afterAll, describe, expect, it, vi } from 'vitest';
import { fallbackRegister, type AccessRegister } from '../../src/accessRegister';
import { PrismaCaseStore } from '../../src/feedback/caseStore';
import { parseFeedback } from '../../src/feedback/circles';
import type { NewCase, Sender } from '../../src/feedback/types';
import type { Transcriber } from '../../src/model/transcribe';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, MINUTE, PEOPLE, START_TIME, testPrisma, TG, type Harness } from '../helpers/harness';
import { bot, BOT_INFO, BOT_MENTION, callback, groupChat, groupText, photoMessage, plainText, privateChat, privateText, topicText, voiceMessage, type ApiCall, type Extra, type ShownMessage } from '../helpers/telegram';

// Feedback from the message in the private chat to the cards of its readers, what they do with it and what its sender reads: the real bot, register and tables.

const prisma = testPrisma();
const STAR = -1003000000001;
const DE_TEAM = -1003000000002;
const DE_CLOSED = -1003000000003;
const UK_TEAM = -1003000000004;
const WORDS = 'The regatta meeting ran two hours over';

const config = parseFeedback({
  global: [TG.amina.id],
  aboutGlobal: { DE: [TG.bek.id] },
  starChamber: { chatId: STAR, topicId: 5 },
  countries: { DE: { team: { chatId: DE_TEAM, topicId: 7 }, confidential: { chatId: DE_CLOSED, topicId: 3 } }, UK: { team: { chatId: UK_TEAM, topicId: 9 } } },
});

/** The register of the server: the groups of the settings are groups Rais works in. */
const base = fallbackRegister({ people: PEOPLE, groupChatId: GROUP_ID });
const withGroups: AccessRegister = { ...base, groups: [...base.groups, ...[STAR, DE_TEAM, DE_CLOSED, UK_TEAM].map((chatId, index) => ({ key: `team-${index}`, chatId, country: 'DE' as const, kind: 'exec' as const }))] };

/** The cases as the bot of the last `world` holds them, for what a sender does. */
let cases: PrismaCaseStore;

/** `before`: the bot starts again on the chats and tables of an earlier one. */
async function world(settings = config, { register, before, transcribe }: { register?: AccessRegister; before?: Harness; transcribe?: Transcriber } = {}): Promise<Harness> {
  const now = before?.now ?? { value: START_TIME };
  const h = await createHarness({
    clock: now,
    ...(register === undefined ? {} : { register }),
    ...(transcribe === undefined ? {} : { transcribe }),
    ...(before === undefined ? {} : { store: before.rawStore, world: before.tg.world }),
    feedback: { config: settings, openStore: (circles) => (cases = new PrismaCaseStore(prisma, circles, () => now.value)) },
  });
  // Bek and Dilnoza are served by Rais; the stranger is not.
  h.tg.setStatus(GROUP_ID, TG.dilnoza.id, 'member');
  for (const person of before === undefined ? [TG.amina, TG.bek, TG.dilnoza, TG.admin] : []) {
    await h.rawStore.insertRegisterPerson({ name: `${person.first_name} Testova`, telegramId: person.id, country: 'DE', source: 'people', now: START_TIME });
  }
  const groups: [number, number[]][] = [
    [STAR, [TG.amina.id, TG.bek.id, TG.admin.id]],
    [DE_TEAM, [TG.bek.id, TG.dilnoza.id]],
    [DE_CLOSED, [TG.bek.id]],
    [UK_TEAM, [TG.bek.id]],
  ];
  for (const [chat, members] of groups) {
    for (const id of members) h.tg.setStatus(chat, id, 'member');
    h.tg.setStatus(chat, BOT_INFO.id, 'administrator');
    h.tg.memberCounts.set(chat, members.length + 1);
  }
  return h;
}

/** The board of open cases stands beside the cards; only its own tests look at it. */
const isBoard = ({ payload }: ApiCall): boolean => String(payload.text).includes('Closed in the last 30 days:');
const boardsIn = (h: Harness, chatId: number): ApiCall[] => h.tg.messagesTo(chatId).filter(isBoard);
const board = (h: Harness, chatId: number): ShownMessage => h.tg.message(chatId, boardsIn(h, chatId).at(-1)!.messageId!);
const othersTo = (h: Harness, chatId: number): ApiCall[] => h.tg.messagesTo(chatId).filter((call) => !isBoard(call));
const sentTo = (h: Harness, chatId: number): string[] => othersTo(h, chatId).map(({ payload }) => (payload.parse_mode === 'HTML' ? plainText(String(payload.text)) : String(payload.text)));
const card = (h: Harness, chatId: number): ShownMessage => h.tg.message(chatId, othersTo(h, chatId).at(-1)!.messageId!);
const shows = (h: Harness, chatId: number): string => plainText(card(h, chatId).text);
const labels = (h: Harness, chatId: number): string[] => card(h, chatId).buttons.map((button) => button.text);
/** What a log line says beside its level, time and words. */
function fields(line: string): Record<string, unknown> {
  const { level: _level, time: _time, msg: _msg, ...rest } = JSON.parse(line) as Record<string, unknown>;
  return rest;
}
const reference = async (): Promise<string> => (await prisma.feedbackCase.findFirstOrThrow()).reference;
const chatRows = async (): Promise<string[]> => (await prisma.chatMessage.findMany({ select: { text: true }, orderBy: [{ chatId: 'desc' }, { messageId: 'asc' }] })).map((row) => row.text);
/** `who` answers a message of their private chat. */
const answering = (who: typeof TG.bek, message: { message_id: number; text: string }, words: string) =>
  privateText(who, words, { reply_to_message: { ...message, date: 0, chat: privateChat(who) } });
const photo = (who: typeof TG.bek, caption: string) => photoMessage(who, privateChat(who), [{ id: 'photo-1', size: 10, width: 10 }], caption);
/** `who` starts a case and names `person` for it; the card is left open. */
async function about(h: Harness, who: typeof TG.bek, person: string): Promise<void> {
  await h.send(privateText(who, `/feedback ${WORDS}`));
  await h.press(who, card(h, who.id), 'Person');
  await h.send(privateText(who, person));
}
const inGroups = (before?: Harness): Promise<Harness> => world(config, { register: withGroups, ...(before === undefined ? {} : { before }) });
/** `who` sends a case; `person` is the one it is about. */
async function sendCase(h: Harness, who: typeof TG.bek, words = WORDS, person?: string): Promise<string> {
  if (person === undefined) await h.send(privateText(who, `/feedback ${words}`));
  else await about(h, who, person);
  await h.press(who, card(h, who.id), 'Send');
  return reference();
}
const press = (h: Harness, who: typeof TG.bek, shown: ShownMessage, label: string): Promise<void> =>
  h.send(callback(who, shown.chatId, shown.buttons.find(({ text: name }) => name === label)!.data!, shown.messageId, shown.threadId, shown.buttons));
/** `who` answers a message of Rais where it stands. */
function answers(who: typeof TG.bek, shown: ShownMessage, words: string, extra: Extra = {}) {
  const chat = shown.chatId < 0 ? groupChat(shown.chatId) : privateChat(who);
  const replied = { reply_to_message: { message_id: shown.messageId, date: 0, chat, from: BOT_INFO, text: shown.text }, ...extra };
  return shown.threadId === undefined ? privateText(who, words, replied) : topicText(who, shown.chatId, shown.threadId, words, replied);
}
const now = (h: Harness, shown: ShownMessage): ShownMessage => h.tg.message(shown.chatId, shown.messageId);
const names = (shown: ShownMessage): string[] => shown.buttons.map(({ text: name }) => name);
const events = () => prisma.feedbackEvent.findMany({ orderBy: { seq: 'asc' }, select: { kind: true, toStatus: true, actorName: true, text: true } });

afterAll(() => prisma.$disconnect());

describe('a named case', () => {
  it('goes from a complaint in the chat to the card in the topic of its readers, and leaves chat memory', async () => {
    const h = await world();
    h.model.script(tool('propose_feedback', { kind: 'FEEDBACK', country: 'DE', persons: [] }), text(`You wrote: ${WORDS}`));
    await h.send(privateText(TG.bek, WORDS));
    expect(shows(h, TG.bek.id)).toBe(`💬 Feedback · Germany\nConcerns: nobody in particular\nSeen by: Bek Testova, Dilnoza Testova\n${WORDS}`);
    expect(sentTo(h, DE_TEAM)).toEqual([]);

    await h.press(TG.bek, card(h, TG.bek.id), 'Send');
    expect(h.tg.messagesIn(DE_TEAM, 7).map(({ payload }) => plainText(String(payload.text)))).toEqual([`💬 Feedback · Germany · ${await reference()}\nFrom: Bek (@bekzod_n), 8 Nov 2026\n\n${WORDS}\n\nReceived`]);
    expect(shows(h, TG.bek.id)).toBe(`Sent. Your feedback is ${await reference()}.`);
    expect(h.model.requests).toHaveLength(1);
    expect(JSON.stringify(await prisma.chatMessage.findMany({ select: { text: true } }))).not.toContain(WORDS);
  });

  it('gets one fixed line, and nothing of it, when somebody in a group asks Rais about its card', async () => {
    const h = await inGroups();
    await sendCase(h, TG.dilnoza);
    const posted = card(h, DE_TEAM);
    const before = sentTo(h, DE_TEAM).length;
    // Talk under the card that does not call Rais by name is nobody's question to him.
    await h.send(answers(TG.bek, posted, 'who takes this?'));
    expect(sentTo(h, DE_TEAM)).toHaveLength(before);

    await h.send(answers(TG.bek, posted, `${BOT_MENTION} what do you think?`));
    expect(sentTo(h, DE_TEAM).slice(before)).toEqual(['I do not read feedback.']);
    expect(h.model.requests).toEqual([]);
    expect(await chatRows()).not.toContain(`${BOT_MENTION} what do you think?`);
  });

  it.each(['/cases', '/my-cases', '/my_feedback', '/my-feedback', `/cases@${BOT_INFO.username}`])('is found by %s in the private chat, without a model call', async (typed) => {
    const h = await world();
    await h.send(privateText(TG.dilnoza, typed));
    expect(sentTo(h, TG.dilnoza.id)).toEqual(['Your feedback is in the app: open My profile, then Feedback.']);
    expect(h.model.requests).toEqual([]);
  });

  it('about a member of the group sends the group nothing and the other members a private message each', async () => {
    const h = await world();
    await h.send(privateText(TG.dilnoza, `/feedback ${WORDS}`));
    await h.press(TG.dilnoza, card(h, TG.dilnoza.id), 'Person');
    await h.send(privateText(TG.dilnoza, 'bek testova'));
    expect(shows(h, TG.dilnoza.id)).toContain('Concerns: Bek Testova\nSeen by: Amina Testova, Admin Testova');

    await h.press(TG.dilnoza, card(h, TG.dilnoza.id), 'Send');
    const ref = await reference();
    const withOther = (name: string): string =>
      `💬 Feedback · Germany · ${ref}\nConcerns: Bek Testova\nFrom: Dilnoza (@dilnoza_s), 8 Nov 2026\nAlso with ${name}\n\n${WORDS}\n\nReceived`;
    expect([STAR, TG.bek.id, TG.amina.id, TG.admin.id].map((chat) => sentTo(h, chat))).toEqual([[], [], [withOther('Admin Testova')], [withOther('Amina Testova')]]);
  });

  it('is made once by two presses on Send at the same time', async () => {
    const h = await world();
    await h.send(privateText(TG.stranger, `/feedback ${WORDS}`));
    const shown = card(h, TG.stranger.id);
    await Promise.all([h.press(TG.stranger, shown, 'Send'), h.press(TG.stranger, shown, 'Send')]);
    expect(await prisma.feedbackCase.count()).toBe(1);
    expect(sentTo(h, STAR)).toHaveLength(1);
  });
});

describe('the readers on the card', () => {
  it('are UzSU Global only while one member of the group is not known', async () => {
    const h = await world();
    h.tg.memberCounts.set(DE_TEAM, 4);
    await h.send(privateText(TG.bek, `/feedback ${WORDS}`));
    expect(shows(h, TG.bek.id)).toContain('Seen by: Amina Testova\n');
  });

  it('are shown again, with nothing stored, when somebody else would read the case at Send', async () => {
    const h = await world();
    await h.send(privateText(TG.bek, `/feedback ${WORDS}`));
    h.tg.setStatus(DE_TEAM, TG.amina.id, 'member');
    h.tg.memberCounts.set(DE_TEAM, 4);
    h.now.value = new Date(h.now.value.getTime() + MINUTE);
    await h.press(TG.bek, card(h, TG.bek.id), 'Send');
    expect(await prisma.feedbackCase.count()).toBe(0);
    expect(shows(h, TG.bek.id)).toContain('Seen by: Bek Testova, Dilnoza Testova, Amina Testova\n');
    expect(shows(h, TG.bek.id)).toContain('The readers have changed. Check them before you send.');

    await h.press(TG.bek, card(h, TG.bek.id), 'Send');
    expect(sentTo(h, DE_TEAM)).toHaveLength(1);
  });
});

describe('a name written for the case', () => {
  it.each([
    ['a person Rais does not serve', TG.stranger, 'Global', 'Stranger (@some_stranger)', 0],
    ['a person whose access cannot be checked', TG.dilnoza, 'Germany', 'Dilnoza (@dilnoza_s)', 9],
  ])('is kept as written for %s, whether the register holds it or not, and its reader is given it', async (_who, sender, country, from, failures) => {
    const h = await world();
    await h.rawStore.insertRegisterPerson({ name: 'Farrukh Karimov', telegramId: 7101, country: 'DE', source: 'people', now: START_TIME });
    for (let i = 0; i < failures; i += 1) h.tg.failNext('getChatMember', 500, 'Internal Server Error', GROUP_ID);
    for (const name of ['karimov', 'farrukh karimov', 'Nobody Known']) {
      await about(h, sender, name);
      expect(shows(h, sender.id)).toBe(`💬 Feedback · ${country}\nConcerns: ${name}\nSeen by: UzSU Global\n${WORDS}`);
    }
    await h.press(sender, card(h, sender.id), 'Send');
    expect(sentTo(h, TG.amina.id)).toEqual([`💬 Feedback · ${country} · ${await reference()}\nConcerns: "Nobody Known" (named by the sender)\nFrom: ${from}, 8 Nov 2026\n\n${WORDS}\n\nReceived`]);
  });

  it('that also fits a reader of feedback about UzSU Global does not go to that reader, and the card says why it cannot be sent', async () => {
    const h = await world();
    await h.send(privateText(TG.stranger, `/feedback ${WORDS}`));
    await h.press(TG.stranger, card(h, TG.stranger.id), 'Country');
    await h.press(TG.stranger, card(h, TG.stranger.id), 'Germany');
    await h.press(TG.stranger, card(h, TG.stranger.id), 'Person');
    await h.send(privateText(TG.stranger, 'bek testova'));
    expect(shows(h, TG.stranger.id)).toBe(`💬 Feedback · Germany\nConcerns: bek testova\nNobody can read feedback with these names, so it cannot be sent.\n${WORDS}`);
    expect(labels(h, TG.stranger.id)).not.toContain('Send');
  });

  it.each([
    ['without an account', null],
    ['with an account that only a username gave', 7102],
  ])('that the register holds %s is compared with the names of UzSU Global', async (_what, telegramId) => {
    const h = await world();
    await h.rawStore.insertRegisterPerson({ name: 'Amina Linear', telegramId, country: 'DE', source: 'people', now: START_TIME });
    await prisma.registerPerson.updateMany({ where: { name: 'Amina Linear' }, data: { telegramIdByUsername: telegramId !== null } });
    await h.rawStore.insertRegisterPerson({ name: 'Farrukh Linear', telegramId: 7101, country: 'DE', source: 'people', now: START_TIME });
    await about(h, TG.dilnoza, 'Farrukh Linear');
    await h.press(TG.dilnoza, card(h, TG.dilnoza.id), 'Person');
    await h.send(privateText(TG.dilnoza, 'Amina Linear'));
    expect(shows(h, TG.dilnoza.id)).toContain('Concerns: Farrukh Linear, Amina Linear\nSeen by: Bek Testova\n');
    await h.press(TG.dilnoza, card(h, TG.dilnoza.id), 'Send');
    expect(sentTo(h, TG.bek.id)).toEqual([`💬 Feedback · Germany · ${await reference()}\nConcerns: "Farrukh Linear" (named by the sender), "Amina Linear" (named by the sender)\nFrom: Dilnoza (@dilnoza_s), 8 Nov 2026\n\n${WORDS}\n\nReceived`]);
  });

  it('that several people have is chosen from their names, and the one chosen does not read the case', async () => {
    const h = await world();
    await h.send(privateText(TG.dilnoza, `/feedback ${WORDS}`));
    await h.press(TG.dilnoza, card(h, TG.dilnoza.id), 'Person');
    await h.send(privateText(TG.dilnoza, 'testova'));
    expect(shows(h, TG.dilnoza.id)).toContain('Which "testova"?');
    expect(labels(h, TG.dilnoza.id).toSorted()).toEqual(['Admin Testova', 'Amina Testova', 'Bek Testova', 'Cancel', 'Dilnoza Testova', 'Keep as written', 'Send without a name']);

    await h.press(TG.dilnoza, card(h, TG.dilnoza.id), 'Bek Testova');
    expect(shows(h, TG.dilnoza.id)).toContain('Concerns: Bek Testova\nSeen by: Amina Testova, Admin Testova\n');
  });
});

describe('what the turn of a complaint noted about the person', () => {
  const complain = async (h: Harness, words = WORDS): Promise<void> => {
    const { notes } = h.rawStore;
    await notes.remember(TG.bek.id, { text: 'Likes short answers', conversationId: null, now: START_TIME });
    const { id } = (await notes.list(TG.bek.id)).notes[0]!;
    await notes.remember(TG.bek.id, { text: 'Works on Sundays', conversationId: null, now: START_TIME });
    const forgotten = (await notes.list(TG.bek.id)).notes.find((note) => note.id !== id)!.id;
    h.model.script(
      tool('remember', { text: 'Was at the regatta meeting', said: WORDS }),
      tool('remember', { text: 'Dislikes long meetings', said: WORDS, replaces: id.slice(0, 8) }),
      tool('remember', { text: 'Dislikes the regatta', said: WORDS, replaces: id.slice(0, 8) }),
      tool('forget_notes', { ids: [forgotten.slice(0, 8)] }),
      tool('propose_feedback', { kind: 'FEEDBACK', country: 'DE', persons: [] }),
      text('Write /feedback.'),
    );
    await h.send(privateText(TG.bek, words));
  };

  it('is gone from the notes and their changes once the card shows, and the older note is back, but not a forgotten one', async () => {
    const h = await world();
    await complain(h);
    expect(sentTo(h, TG.bek.id)).toEqual([`💬 Feedback · Germany\nConcerns: nobody in particular\nSeen by: Bek Testova, Dilnoza Testova\n${WORDS}`]);
    expect((await prisma.memoryNote.findMany()).map((note) => note.text)).toEqual(['Likes short answers']);
    expect((await prisma.memoryChange.findMany()).map((change) => [change.text, change.previous])).toEqual([['Likes short answers', null], [null, null]]);
  });

  it('is gone too when the open card stays instead of a new one, and that card sends what it shows', async () => {
    const h = await world();
    await h.send(privateText(TG.bek, '/feedback The sails were torn'));
    const open = card(h, TG.bek.id);
    await complain(h);

    const lines = sentTo(h, TG.bek.id).slice(1);
    expect(lines[0]).toContain('The sails were torn');
    expect(lines.slice(1)).toEqual(['Send or cancel your open feedback card first.']);
    expect(h.tg.isDeleted(TG.bek.id, open.messageId)).toBe(true);
    expect((await prisma.memoryNote.findMany()).map((note) => note.text)).toEqual(['Likes short answers']);
    expect((await chatRows()).join()).not.toContain(WORDS);
    await h.press(TG.bek, h.tg.message(TG.bek.id, h.tg.messagesTo(TG.bek.id).at(-2)!.messageId!), 'Send');
    expect((await prisma.feedbackCase.findMany()).map((row) => row.body)).toEqual(['The sails were torn']);
  });

  it('is gone too when the words are too long for a card', async () => {
    const h = await world();
    const long = `${WORDS} ${'x'.repeat(1201 - WORDS.length - 1)}`;
    await complain(h, long);

    expect(sentTo(h, TG.bek.id)).toEqual(['At most 1200 characters, please. This has 1201.']);
    expect((await prisma.memoryNote.findMany()).map((note) => note.text)).toEqual(['Likes short answers']);
    expect((await chatRows()).join()).not.toContain(WORDS);
  });

  it('leaves no row of a caption beside a text either, and gets no card that would leave it out', async () => {
    const h = await world();
    h.tg.addFile('photo-1', Buffer.from('fake-jpeg-bytes'));
    h.model.script(tool('propose_feedback', { kind: 'FEEDBACK', country: 'DE', persons: [] }));
    // The bot takes one update after the other.
    await h.deliver(privateText(TG.bek, 'The sails were torn'));
    await h.send(photo(TG.bek, WORDS));

    expect(h.model.requests).toHaveLength(1);
    expect(sentTo(h, TG.bek.id)).toEqual(['Write it as text after /feedback.']);
    expect((await chatRows()).join()).not.toMatch(/regatta|sails/i);
  });

  it('takes no card from the name of Rais alone under a complaint', async () => {
    const h = await world();
    h.model.script(text('I hear you.'));
    await h.send(privateText(TG.bek, WORDS));
    h.model.script(tool('propose_feedback', { kind: 'FEEDBACK', country: 'DE', persons: [] }));
    await h.send(privateText(TG.bek, BOT_MENTION, { reply_to_message: { message_id: 900, date: 0, chat: privateChat(TG.bek), from: TG.bek, text: WORDS } }));

    expect(sentTo(h, TG.bek.id)).toEqual(['I hear you.', 'Write it as text after /feedback.']);
  });

  it('leaves no row of a caption either, though a caption gets no card', async () => {
    const h = await world();
    h.tg.addFile('photo-1', Buffer.from('fake-jpeg-bytes'));
    h.model.script(tool('propose_feedback', { kind: 'FEEDBACK', country: 'DE', persons: [] }), text('Write /feedback.'));
    await h.send(photo(TG.bek, WORDS));

    expect(sentTo(h, TG.bek.id)).toEqual(['Write it as text after /feedback.']);
    expect((await chatRows()).join()).not.toContain(WORDS);
  });

  it('is gone too when a card was offered before on the same day, and the model does not go on with it', async () => {
    const h = await world();
    h.model.script(tool('propose_feedback', { kind: 'IDEA', country: 'DE', persons: [] }));
    await h.send(privateText(TG.bek, 'The sails were torn'));
    await h.press(TG.bek, card(h, TG.bek.id), 'Cancel');
    await complain(h);

    expect(sentTo(h, TG.bek.id).slice(1)).toEqual(['To send this as feedback, write /feedback with the text.']);
    expect((await prisma.memoryNote.findMany()).map((note) => note.text)).toEqual(['Likes short answers']);
    expect((await chatRows()).join()).not.toContain(WORDS);
  });

  it('keeps the card away while it cannot be taken back', async () => {
    const h = await world();
    await prisma.$executeRaw`ALTER TABLE "memory_notes" ADD CONSTRAINT "refused_by_test" CHECK ("version" < 4)`;
    try {
      await complain(h);
    } finally {
      await prisma.$executeRaw`ALTER TABLE "memory_notes" DROP CONSTRAINT "refused_by_test"`;
    }
    expect(JSON.stringify(h.model.requests.at(-1)!.messages)).toContain('The feedback card could not be shown.');
    expect(sentTo(h, TG.bek.id).join()).not.toContain('Seen by');
    expect(h.logs.filter((line) => line.includes('"tool":"propose_feedback"') && line.includes('tool_failed'))).toHaveLength(1);
    expect(h.logs.join()).not.toMatch(/regatta|long meetings/i);
  });
});

it('an anonymous case leaves its sender in no feedback table, log line or delivered text, and its card leaves the chat', async () => {
  const h = await world();
  await h.send(privateText(TG.stranger, `/feedback ${WORDS}`));
  const logged = h.logs.length;
  h.tg.failNext('editMessageText', 400, `Bad Request: chat ${TG.stranger.id} not found`, TG.stranger.id);
  await h.press(TG.stranger, card(h, TG.stranger.id), '⬜️ Anonymous');
  // The card still shows the name as going with the case, so the first Send only draws it again.
  expect(labels(h, TG.stranger.id)).toContain('⬜️ Anonymous');
  await h.press(TG.stranger, card(h, TG.stranger.id), 'Send');
  expect(await prisma.feedbackCase.count()).toBe(0);
  const shown = card(h, TG.stranger.id);
  expect(plainText(shown.text)).toContain('This chat keeps what you typed. The readers do not see your name.');
  h.tg.failNext('sendMessage', 429, 'Too Many Requests', STAR);
  await h.press(TG.stranger, shown, 'Send');
  await h.app.feedback!.tick();

  const row = await prisma.feedbackCase.findFirstOrThrow();
  expect(sentTo(h, STAR)).toEqual([`💬 Feedback · Global · ${row.reference}\nFrom: Anonymous, 8 Nov 2026\n\n${WORDS}\n\nReceived`]);
  const tables = [row, await prisma.feedbackSender.findMany(), await prisma.feedbackEvent.findMany(), await prisma.feedbackCopy.findMany(), await prisma.feedbackNotice.findMany()];
  const kept = JSON.stringify(tables, (_key, value: unknown) => (typeof value === 'bigint' ? String(value) : value)) + sentTo(h, STAR).join() + h.logs.slice(logged).join();
  for (const trace of [String(TG.stranger.id), 'Stranger', 'some_stranger']) expect(kept).not.toContain(trace);
  expect(h.logs.join()).not.toContain(WORDS);
  expect(h.logs.slice(logged).map(fields)).toEqual([
    { event: 'feedback_press_failed', code: 'telegram_400' },
    { event: 'feedback_created', kind: 'FEEDBACK' },
    { event: 'feedback_delivered', kind: 'FEEDBACK', route: 'star', sent: 0, updated: 0, told: 0, gone: 0, failed: 1, unreachable: 0, uncertain: 0 },
    { event: 'feedback_delivered', kind: 'FEEDBACK', route: 'star', sent: 1, updated: 0, told: 0, gone: 0, failed: 0, unreachable: 0, uncertain: 0 },
  ]);
  expect(await prisma.chatMessage.count()).toBe(0);
  expect(h.model.requests).toHaveLength(0);
  expect(h.tg.isDeleted(TG.stranger.id, shown.messageId)).toBe(true);
  expect(shows(h, TG.stranger.id)).toMatch(/^Sent anonymously\. Rais cannot write to you about it\.\nOptional: keep this key to read replies here\. It is shown only once\.\n\S+$/);
});

describe('what belongs to feedback', () => {
  it('/feedback and then the text leave no chat row and make no model request', async () => {
    const h = await world();
    await h.send(privateText(TG.bek, '/feedback'));
    await h.send(privateText(TG.bek, WORDS));

    expect(sentTo(h, TG.bek.id)).toEqual(['Write your feedback in one message.', `💬 Feedback · Germany\nConcerns: nobody in particular\nSeen by: Bek Testova, Dilnoza Testova\n${WORDS}`]);
    expect(await chatRows()).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('/start feedback, the press on Start behind a link, asks for the text as /feedback does, also somebody Rais does not serve', async () => {
    const h = await world();
    await h.send(privateText(TG.stranger, '/start feedback'));
    await h.send(privateText(TG.stranger, WORDS));

    expect(sentTo(h, TG.stranger.id)).toEqual(['Write your feedback in one message.', `💬 Feedback · Global\nConcerns: nobody in particular\nSeen by: the Star Chamber\n${WORDS}`]);
    expect(await chatRows()).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('"/feedback: text" and a caption with the command are taken, and after the caption the next message is the text', async () => {
    const h = await world();
    await h.send(privateText(TG.bek, `/feedback: ${WORDS}`));
    expect(shows(h, TG.bek.id)).toContain(`Seen by: Bek Testova, Dilnoza Testova\n${WORDS}`);
    await h.press(TG.bek, card(h, TG.bek.id), 'Cancel');

    await h.send(photo(TG.bek, `/feedback ${WORDS}`));
    expect(sentTo(h, TG.bek.id).at(-1)).toBe('Send it as text.');
    await h.send(privateText(TG.bek, 'The boats were late'));
    expect(shows(h, TG.bek.id)).toContain('Seen by: Bek Testova, Dilnoza Testova\nThe boats were late');
    expect(await chatRows()).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('the key of a case written with spaces is neither kept nor shown to the model; times are, unless the store cannot tell', async () => {
    const h = await world();
    await h.send(privateText(TG.dilnoza, `/feedback ${WORDS}`));
    await h.press(TG.dilnoza, card(h, TG.dilnoza.id), '⬜️ Anonymous');
    await h.press(TG.dilnoza, card(h, TG.dilnoza.id), 'Send');
    const key = shows(h, TG.dilnoza.id).split('\n').at(-1)!;
    await h.send(privateText(TG.dilnoza, `My key is ${key.replaceAll('-', ' ')}`));
    expect(sentTo(h, TG.dilnoza.id).at(-2)).toContain('Anonymous, 8 Nov 2026');
    await prisma.$executeRawUnsafe('ALTER TABLE "feedback_cases" RENAME COLUMN "access_key_hash" TO "renamed_by_test"');
    try {
      await h.send(privateText(TG.dilnoza, 'The boat is open from 10am till 12pm'));
    } finally {
      await prisma.$executeRawUnsafe('ALTER TABLE "feedback_cases" RENAME COLUMN "renamed_by_test" TO "access_key_hash"');
    }
    expect(sentTo(h, TG.dilnoza.id).at(-1)).toBe('This feedback did not open. Send the key again.');
    expect(h.logs.map(fields)).toContainEqual({ event: 'feedback_lookup_failed', code: 'P2022' });
    expect(await chatRows()).toEqual([]);
    expect(h.model.requests).toHaveLength(0);

    h.model.script(text('Which day?'));
    await h.send(privateText(TG.dilnoza, 'The boat is open from 10am till 12pm'));
    expect(h.model.requests).toHaveLength(1);
    expect(await chatRows()).toContain('The boat is open from 10am till 12pm');
  });

  it('a spoken key opens its case in private alone, and the words are neither kept nor shown to the model, also when the store cannot tell', async () => {
    let said = 'The boat is open from 10am till 12pm';
    const h = await world(config, { register: withGroups, transcribe: () => Promise.resolve({ text: said, seconds: 5 }) });
    h.tg.addFile('v1', Buffer.from('OggS spoken words'));
    const speaks = (chat: ReturnType<typeof privateChat>, caption?: string) => h.send(voiceMessage(TG.bek, chat, { id: 'v1', duration: 5 }, caption));
    await prisma.$executeRawUnsafe('ALTER TABLE "feedback_cases" RENAME COLUMN "access_key_hash" TO "renamed_by_test"');
    try {
      await speaks(privateChat(TG.bek));
    } finally {
      await prisma.$executeRawUnsafe('ALTER TABLE "feedback_cases" RENAME COLUMN "renamed_by_test" TO "access_key_hash"');
    }
    expect(sentTo(h, TG.bek.id)).toEqual(['This feedback did not open. Send the key again.']);

    await h.send(privateText(TG.bek, `/feedback ${WORDS}`));
    await h.press(TG.bek, card(h, TG.bek.id), '⬜️ Anonymous');
    await h.press(TG.bek, card(h, TG.bek.id), 'Send');
    said = `My key is ${shows(h, TG.bek.id).split('\n').at(-1)!.replaceAll('-', ', ')}.`;
    await speaks(privateChat(TG.bek));
    expect(sentTo(h, TG.bek.id).slice(-2)).toEqual([expect.stringContaining('Anonymous, 8 Nov 2026'), 'Your message holds more than the key, so I left it. Delete it when you no longer need it.']);
    await speaks(groupChat(GROUP_ID), `${BOT_MENTION} hear this`);
    expect(h.tg.messagesTo(GROUP_ID)).toEqual([]);
    expect(await chatRows()).toEqual(['[voice message]', '[voice message]', `${BOT_MENTION} hear this\n[voice message]`]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('answers a reply to any of its messages with one line, and neither keeps it nor shows it to the model', async () => {
    const h = await world();
    const reply = async (who: typeof TG.bek, message: { message_id: number; text: string }): Promise<void> => {
      await h.send(answering(who, message, 'did they read it?'));
      expect(sentTo(h, who.id).at(-1)).toBe('Use the buttons under this feedback.');
    };
    const fromRais = (chatId: number, messageId: number) => ({ message_id: messageId, text: plainText(h.tg.message(chatId, messageId).text) });
    /** A message of Dilnoza herself. */
    const written = async (words: string) => {
      const update = privateText(TG.dilnoza, words);
      await h.send(update);
      return { message_id: update.message!.message_id, text: words };
    };

    const command = await written(`/feedback ${WORDS}`);
    const draft = card(h, TG.dilnoza.id);
    await reply(TG.dilnoza, command);
    // An answer to such a reply.
    const first = answering(TG.dilnoza, command, 'he hit the table');
    await h.send(first);
    await reply(TG.dilnoza, { message_id: first.message!.message_id, text: 'he hit the table' });
    await reply(TG.dilnoza, fromRais(TG.dilnoza.id, draft.messageId));
    await h.press(TG.dilnoza, draft, 'Person');
    const name = await written('Bek Testova');
    const named = card(h, TG.dilnoza.id);
    await reply(TG.dilnoza, name);
    await h.press(TG.dilnoza, named, 'Send');
    await reply(TG.dilnoza, fromRais(TG.dilnoza.id, named.messageId));
    await reply(TG.amina, fromRais(TG.amina.id, card(h, TG.amina.id).messageId));

    await written('/feedback');
    const taken = await written('The boats were late');
    const second = card(h, TG.dilnoza.id);
    await reply(TG.dilnoza, taken);
    await h.press(TG.dilnoza, second, '⬜️ Anonymous');
    await h.press(TG.dilnoza, second, 'Send');
    await reply(TG.dilnoza, fromRais(TG.dilnoza.id, card(h, TG.dilnoza.id).messageId));

    expect(await chatRows()).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('takes the next message as the text after a card that failed', async () => {
    const h = await world();
    h.tg.failNext('sendMessage', 400, 'Bad Request: message thread not found', TG.bek.id);
    await h.send(privateText(TG.bek, `/feedback ${WORDS}`));
    expect(sentTo(h, TG.bek.id).at(-1)).toBe('That did not work. Try again.');

    await h.send(privateText(TG.bek, 'The boats were late'));
    expect(shows(h, TG.bek.id)).toContain('Seen by: Bek Testova, Dilnoza Testova\nThe boats were late');
    expect(await chatRows()).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('takes the next message as the name after a card that failed', async () => {
    const h = await world();
    await h.send(privateText(TG.dilnoza, `/feedback ${WORDS}`));
    await h.press(TG.dilnoza, card(h, TG.dilnoza.id), 'Person');
    h.tg.failNext('sendMessage', 400, 'Bad Request: message thread not found', TG.dilnoza.id);
    await h.send(privateText(TG.dilnoza, 'Bek Testova'));
    expect(sentTo(h, TG.dilnoza.id).at(-1)).toBe('That did not work. Try again.');

    await h.send(privateText(TG.dilnoza, 'Bek Testova'));
    expect(shows(h, TG.dilnoza.id)).toContain('Concerns: Bek Testova\nSeen by: Amina Testova, Admin Testova\n');
    expect(await chatRows()).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
  });
});

describe('a card that did not arrive', () => {
  it('is sent by the next tick when Telegram refused it, and is told once to the operator and never sent again when nobody can tell', async () => {
    const h = await world();
    h.tg.failNext('sendMessage', 429, 'Too Many Requests', STAR);
    await h.send(privateText(TG.stranger, `/feedback ${WORDS}`));
    await h.press(TG.stranger, card(h, TG.stranger.id), 'Send');
    expect(await prisma.feedbackCopy.count({ where: { messageId: { not: null } } })).toBe(0);
    await h.app.feedback!.tick();
    expect(await prisma.feedbackCopy.count({ where: { messageId: { not: null } } })).toBe(1);

    h.tg.failNext('sendMessage', 502, 'Bad Gateway', STAR);
    await h.send(privateText(TG.stranger, '/feedback The boats were late'));
    await h.press(TG.stranger, card(h, TG.stranger.id), 'Send');
    const before = h.tg.messagesTo(STAR).length;
    const lost = await prisma.feedbackCase.findFirstOrThrow({ where: { body: 'The boats were late' } });
    await h.app.feedback!.tick();
    expect(h.tg.messagesTo(STAR)).toHaveLength(before);
    expect(sentTo(h, TG.amina.id)).toEqual([`Feedback ${lost.reference} for the Star Chamber: 1 card may not have arrived. Rais does not send it again.`]);
  });

  it('that cannot be delivered is told once to the operator, however often it is tried', async () => {
    const h = await world();
    h.tg.notStarted.add(TG.admin.id);
    await about(h, TG.dilnoza, 'Bek Testova');
    await h.press(TG.dilnoza, card(h, TG.dilnoza.id), 'Send');
    await h.app.feedback!.tick();

    // Tried by the send and again by the tick.
    expect(h.tg.calls.filter((call) => call.method === 'sendMessage' && call.payload.chat_id === TG.admin.id)).toHaveLength(2);
    expect(sentTo(h, TG.amina.id).slice(1)).toEqual([`Feedback ${await reference()} for the Star Chamber: 1 card cannot be delivered. Check that the reader has started the chat with Rais, or that the group and its topic are open to Rais.`]);
  });

  it('to a topic that is gone is told to the operator', async () => {
    const h = await world();
    h.tg.failNext('sendMessage', 400, 'Bad Request: message thread not found', STAR);
    await h.send(privateText(TG.stranger, `/feedback ${WORDS}`));
    await h.press(TG.stranger, card(h, TG.stranger.id), 'Send');
    expect(sentTo(h, TG.amina.id)).toEqual([`Feedback ${await reference()} for the Star Chamber: 1 card cannot be delivered. Check that the reader has started the chat with Rais, or that the group and its topic are open to Rais.`]);
  });

  it.each([
    ['Telegram refused and that could not be given back', 'OLD."claimed" AND NOT NEW."claimed"', true, 0],
    ['arrived and could not be written down', 'NEW."message_id" IS NOT NULL', false, 1],
  ])('that %s counts as one that may not have arrived', async (_what, refused, lost, arrived) => {
    const h = await world();
    if (lost) h.tg.failNext('sendMessage', 400, 'Bad Request: message thread not found', STAR);
    await h.send(privateText(TG.stranger, `/feedback ${WORDS}`));
    await prisma.$executeRawUnsafe(`CREATE FUNCTION "refused_by_test"() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'refused by the test'; END $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER "refused_by_test" BEFORE UPDATE ON "feedback_copies" FOR EACH ROW WHEN (${refused}) EXECUTE FUNCTION "refused_by_test"()`);
    try {
      await h.press(TG.stranger, card(h, TG.stranger.id), 'Send');
      await h.app.feedback!.tick();
    } finally {
      await prisma.$executeRawUnsafe('DROP FUNCTION "refused_by_test"() CASCADE');
    }

    expect(sentTo(h, STAR)).toHaveLength(arrived);
    expect(sentTo(h, TG.amina.id)).toEqual([`Feedback ${await reference()} for the Star Chamber: 1 card may not have arrived. Rais does not send it again.`]);
  });

  it.each<[string, string, (h: Harness) => void]>([
    ['may not have arrived', '"uncertain":1', (h) => h.tg.failNext('sendMessage', 502, 'Bad Gateway', TG.bek.id)],
    ['cannot be delivered', '"unreachable":1', (h) => h.tg.notStarted.add(TG.bek.id)],
  ])('that %s is not told to the operator when the case is about them', async (_what, counted, lose) => {
    const h = await world();
    await about(h, TG.dilnoza, 'Amina Testova');
    expect(shows(h, TG.dilnoza.id)).toContain('Concerns: Amina Testova\nSeen by: Bek Testova\n');
    lose(h);
    await h.press(TG.dilnoza, card(h, TG.dilnoza.id), 'Send');
    expect(sentTo(h, TG.amina.id)).toEqual([]);
    expect(h.logs.at(-1)).toContain(counted);
  });
});

describe('a case that lost its last reader', () => {
  it.each([
    ['the operator', TG.amina, []],
    ['somebody else', TG.admin, ['A piece of feedback has no reader. Check the feedback settings.']],
  ])('and is about %s is logged; the operator is told of it only when it is not about them', async (_who, concerned, told) => {
    const settings = structuredClone(config);
    settings.global = [concerned.id];
    const h = await world(settings);
    await about(h, TG.dilnoza, `${concerned.first_name} Testova`);
    h.tg.failNext('sendMessage', 429, 'Too Many Requests', TG.bek.id);
    await h.press(TG.dilnoza, card(h, TG.dilnoza.id), 'Send');
    settings.aboutGlobal.DE.length = 0;
    await h.app.feedback!.tick();

    expect(sentTo(h, TG.amina.id)).toEqual(told);
    expect(h.logs.filter((line) => line.includes('"event":"feedback_no_reader"'))).toHaveLength(1);
  });
});

describe('in a group', () => {
  it('/feedback is answered with the way to the private chat, and its words are not kept', async () => {
    const h = await world();
    await h.send(groupText(TG.bek, GROUP_ID, `/feedback ${WORDS}`));
    expect(sentTo(h, GROUP_ID)).toEqual(['Feedback goes in our private chat. Write /feedback there.']);
    expect(await prisma.chatMessage.count()).toBe(0);
  });
});

describe('what the readers do with a case', () => {
  it('one of them takes it from Received to Done in the topic of the group, and the card shows it', async () => {
    const h = await inGroups();
    const ref = await sendCase(h, TG.stranger);
    const first = card(h, STAR);
    const head = `💬 Feedback · Global · ${ref}\nFrom: Stranger (@some_stranger), 8 Nov 2026\n\n${WORDS}`;
    expect(names(first)).toEqual(['Seen', 'In progress', 'Done', 'Declined', 'Reply', 'Note']);

    await press(h, TG.bek, first, 'Seen');
    expect(now(h, first).text).toBe(`${head}\n\nSeen by Bek Testova`);
    expect(names(now(h, first))).toEqual(['In progress', 'Done', 'Declined', 'Reply', 'Note']);
    await press(h, TG.admin, now(h, first), 'In progress');
    expect(now(h, first).text).toBe(`${head}\n\nIn progress, Admin Testova`);

    await press(h, TG.bek, now(h, first), 'Done');
    const question = card(h, STAR);
    expect(question.text).toBe(`Bek\nWhat was the result of feedback ${ref}?`);
    expect(h.tg.messagesIn(STAR, 5).at(-1)!.payload).toMatchObject({
      text: `<a href="tg://user?id=${TG.bek.id}">Bek</a>\nWhat was the result of feedback ${ref}?`,
      disable_notification: true,
      reply_parameters: { message_id: first.messageId },
      reply_markup: { force_reply: true, selective: true },
    });
    const answer = answers(TG.bek, question, 'Meetings end on time now');
    await h.send(answer);
    expect(now(h, first).text).toBe(`${head}\n\nDone by Bek Testova\nMeetings end on time now`);
    expect(names(now(h, first))).toEqual(['Reply', 'Note']);
    expect([question.messageId, answer.message!.message_id].map((id) => h.tg.isDeleted(STAR, id))).toEqual([true, true]);
    expect(sentTo(h, STAR)).toHaveLength(2);
  });

  it('a person concerned and a stranger who press or answer get "Not available", as for a case that does not exist, and change nothing', async () => {
    const h = await inGroups();
    const ref = await sendCase(h, TG.dilnoza, WORDS, 'Bek Testova');
    const shown = card(h, TG.amina.id);
    await press(h, TG.amina, shown, 'Done');
    const question = card(h, TG.amina.id);
    const calls = h.tg.calls.length;
    for (const data of [`fc:${ref}:seen`, `fc:${ref}:implemented`, `fc:${ref}:note`, 'fc:UZ-0000:seen']) {
      for (const who of [TG.bek, TG.stranger]) await h.send(callback(who, who.id, data, 1));
    }
    const made = h.tg.calls.slice(calls);
    expect(made.filter(({ method }) => method === 'answerCallbackQuery').map(({ payload }) => payload.text)).toEqual(Array<string>(8).fill('Not available'));
    expect(made.filter(({ method }) => /send|edit|delete/i.test(method))).toEqual([]);

    // In a group nobody is told that somebody asked.
    await h.send(answers(TG.bek, { ...question, chatId: STAR, threadId: 5 }, 'All fine'));
    expect(sentTo(h, STAR)).toEqual([]);
    await h.send(answers(TG.bek, { ...question, chatId: TG.bek.id }, 'All fine'));
    expect(sentTo(h, TG.bek.id)).toEqual(['Not available']);
    expect(await events()).toEqual([]);
    expect(now(h, shown).text).toContain('Received');
    expect(await chatRows()).toEqual([]);
  });

  it('is asked about and closed in private once a person concerned has joined the group', async () => {
    const h = await inGroups();
    const ref = await sendCase(h, TG.bek, WORDS, 'Dilnoza Testova');
    const shown = card(h, STAR);
    await press(h, TG.admin, shown, 'Declined');
    const old = card(h, STAR);
    h.tg.setStatus(STAR, TG.dilnoza.id, 'member');
    h.tg.memberCounts.set(STAR, 5);
    h.now.value = new Date(h.now.value.getTime() + MINUTE);
    const before = sentTo(h, STAR);

    await press(h, TG.dilnoza, shown, 'Done');
    expect(h.tg.answers.at(-1)!.text).toBe('Not available');
    await press(h, TG.bek, shown, 'Done');
    const question = card(h, TG.bek.id);
    expect(question.text).toBe(`Bek\nWhat was the result of feedback ${ref}?`);
    expect(h.tg.messagesTo(TG.bek.id).at(-1)!.payload).not.toHaveProperty('reply_parameters');
    await h.send(answers(TG.bek, question, 'Meetings end on time now'));
    expect(await events()).toEqual([{ kind: 'STATUS_CHANGE', toStatus: 'IMPLEMENTED', actorName: 'Bek Testova', text: 'Meetings end on time now' }]);

    // The question that still stands in the group.
    await h.send(answers(TG.admin, old, 'Not our task'));
    expect(sentTo(h, TG.admin.id).at(-1)).toBe(`Feedback ${ref} is already closed.`);
    expect(sentTo(h, STAR)).toEqual(before);
  });

  it('is asked about in private where Rais may not delete the answer, or cannot tell, and a reader without that chat is told so', async () => {
    const h = await inGroups();
    const ref = await sendCase(h, TG.stranger);
    const shown = card(h, STAR);
    h.tg.cannotDelete.add(STAR);
    await press(h, TG.bek, shown, 'Note');
    expect(card(h, TG.bek.id).text).toBe(`Bek\nInternal note on feedback ${ref}`);
    await h.send(answers(TG.bek, card(h, TG.bek.id), 'he hit the table'));
    expect((await events()).map(({ text: written }) => written)).toEqual(['he hit the table']);

    h.tg.notStarted.add(TG.admin.id);
    await press(h, TG.admin, shown, 'Note');
    expect(h.tg.answers.at(-1)!.text).toBe('Start a private chat with Rais first.');

    h.tg.cannotDelete.clear();
    h.tg.failNext('getChatMember', 500, 'Internal Server Error', STAR);
    await press(h, TG.bek, shown, 'Reply');
    expect(card(h, TG.bek.id).text).toBe(`Bek\nWhat should the sender of feedback ${ref} read?`);
    expect(sentTo(h, STAR)).toHaveLength(1);
  });

  it('an answer after a restart counts, in the name of whoever gave it', async () => {
    const before = await inGroups();
    const ref = await sendCase(before, TG.stranger);
    const shown = card(before, STAR);
    await press(before, TG.bek, shown, 'Declined');
    const question = card(before, STAR);
    expect(question.text).toBe(`Bek\nWhy is feedback ${ref} declined?`);

    const h = await inGroups(before);
    await h.send(answers(TG.admin, question, 'The meeting is over'));
    expect(await events()).toEqual([{ kind: 'STATUS_CHANGE', toStatus: 'DECLINED', actorName: 'Admin Testova', text: 'The meeting is over' }]);
    expect(now(h, shown).text).toContain('\n\nDeclined by Admin Testova\nThe meeting is over');
  });

  it('a question and what is written under it are in no row of chat memory and no request to the model, also from an anonymous administrator', async () => {
    const h = await inGroups();
    await sendCase(h, TG.stranger);
    const shown = card(h, STAR);
    await press(h, TG.bek, shown, 'Note');
    const question = card(h, STAR);

    const anonymous = { from: bot(1087968824, 'Group'), sender_chat: groupChat(STAR) };
    await h.send(answers(TG.bek, question, `@${BOT_INFO.username} he hit the table`, anonymous));
    expect(sentTo(h, STAR).at(-1)).toBe('Turn off anonymous posting to answer.');
    await h.send(answers(TG.bek, shown, 'he hit the table', anonymous));
    await h.send(answers(TG.stranger, question, 'he hit the table'));
    const told = sentTo(h, STAR).length;
    await h.send(answers(TG.stranger, question, 'Their key is 4K2P-7XQ1-AAAA-Z09B'));
    expect(sentTo(h, STAR)).toHaveLength(told);
    await h.send(answers(TG.bek, question, 'Their key is 4K2P-7XQ1-AAAA-Z09B'));
    expect(sentTo(h, STAR).at(-1)).toBe('Remove the access key and answer again.');
    // Words from the middle of the card, taken to another chat.
    const quoted = { external_reply: { origin: { type: 'user', sender_user: BOT_INFO, date: 0 }, chat: groupChat(STAR), message_id: shown.messageId }, quote: { text: 'regatta meeting', position: 90 } };
    await h.send(privateText(TG.bek, 'he hit the table, what now?', quoted));
    expect(sentTo(h, TG.bek.id).at(-1)).toBe('Use the buttons under this feedback.');
    const long = answers(TG.bek, question, `he hit the table ${'x'.repeat(800)}`);
    await h.send(long);
    // An answer that stays in the group is no more for the model than the case is.
    await h.send(answers(TG.admin, { ...question, messageId: long.message!.message_id, text: long.message!.text! }, `@${BOT_INFO.username} shorten this`));
    await h.send(answers(TG.bek, question, 'he hit the table'));
    expect(await events()).toEqual([{ kind: 'INTERNAL_NOTE', toStatus: null, actorName: 'Bek Testova', text: 'he hit the table' }]);

    await h.send(topicText(TG.bek, STAR, 5, 'Lunch at noon'));
    expect(await chatRows()).toEqual(['Lunch at noon']);
    expect(h.model.requests).toHaveLength(0);
    expect(h.logs.join()).not.toMatch(/hit the table|regatta/i);
  });

  it('two readers with private cards both see what one of them did', async () => {
    const h = await inGroups();
    const ref = await sendCase(h, TG.dilnoza, WORDS, 'Bek Testova');
    const [amina, admin] = [card(h, TG.amina.id), card(h, TG.admin.id)];
    await press(h, TG.amina, amina, 'Reply');
    expect(card(h, TG.amina.id).text).toBe(`Amina\nWhat should the sender of feedback ${ref} read?`);
    await h.send(answers(TG.amina, card(h, TG.amina.id), 'Thank you, we are on it'));
    const withOther = (name: string): string =>
      `💬 Feedback · Germany · ${ref}\nConcerns: Bek Testova\nFrom: Dilnoza (@dilnoza_s), 8 Nov 2026\nAlso with ${name}\n\n${WORDS}\n\nReceived\n\nReply by Amina Testova\nThank you, we are on it`;
    expect([amina, admin].map((shown) => now(h, shown).text)).toEqual([withOther('Admin Testova'), withOther('Amina Testova')]);
  });

  it('an answer of 801 characters or without text leaves the question open, one of 800 counts, and one to a closed case is told so', async () => {
    const h = await inGroups();
    const ref = await sendCase(h, TG.dilnoza, WORDS, 'Bek Testova');
    const shown = card(h, TG.amina.id);
    await press(h, TG.amina, shown, 'Done');
    const question = card(h, TG.amina.id);
    await press(h, TG.admin, card(h, TG.admin.id), 'Declined');
    const other = card(h, TG.admin.id);

    await h.send(photoMessage(TG.amina, privateChat(TG.amina), [{ id: 'photo-1', size: 10, width: 10 }], 'Look', { reply_to_message: answers(TG.amina, question, '').message!.reply_to_message }));
    await h.send(answers(TG.amina, question, 'x'.repeat(801)));
    expect(sentTo(h, TG.amina.id).slice(-2)).toEqual(['Answer the question with text.', 'At most 800 characters, please. This has 801. Answer the question again.']);
    expect(h.tg.isDeleted(TG.amina.id, question.messageId)).toBe(false);
    await h.send(answers(TG.amina, question, 'x'.repeat(800)));
    expect(now(h, shown).text).toContain(`Done by Amina Testova\n${'x'.repeat(800)}`);

    await h.send(answers(TG.admin, other, 'Not our task'));
    expect(sentTo(h, TG.admin.id).at(-1)).toBe(`Feedback ${ref} is already closed.`);
    expect((await events()).map((event) => event.toStatus)).toEqual(['IMPLEMENTED']);
  });

  it('a card with more than Telegram shows keeps the text, the state and the result, and leaves out the oldest notes', async () => {
    const h = await inGroups();
    const words = '&'.repeat(1200);
    await sendCase(h, TG.stranger, words);
    const shown = card(h, STAR);
    const write = async (button: string, answer: string): Promise<void> => {
      await press(h, TG.bek, now(h, shown), button);
      await h.send(answers(TG.bek, card(h, STAR), answer));
    };
    await write('Reply', `reply ${'r'.repeat(790)}`);
    for (const note of ['first', 'second', 'third']) await write('Note', `${note} ${'n'.repeat(790)}`);
    await write('Done', `result ${'d'.repeat(790)}`);

    const { text: drawn } = now(h, shown);
    expect(drawn.length).toBeLessThanOrEqual(4096);
    expect(drawn).toContain(`\n\n${words}\n\nDone by Bek Testova\nresult ${'d'.repeat(790)}\n\n2 older entries are left out.\n\nReply by Bek Testova\nreply rrr`);
    expect(drawn).toContain('\n\nInternal note by Bek Testova\nthird nnn');
    expect(drawn).not.toMatch(/first n|second n/);
  });

  it('a card that was deleted in Telegram is tried once and not again each minute', async () => {
    const h = await inGroups();
    const ref = await sendCase(h, TG.stranger);
    h.tg.markGone(STAR, card(h, STAR).messageId);
    await cases.move({ telegramId: TG.bek.id, name: 'Bek Testova' }, ref, 'SEEN', null);
    for (let minute = 0; minute < 3; minute += 1) await h.app.feedback!.tick();
    expect(h.tg.calls.filter(({ method, payload }) => method === 'editMessageText' && payload.chat_id === STAR)).toHaveLength(1);
    expect(sentTo(h, STAR)).toHaveLength(1);
    expect(h.logs.map(fields).findLast(({ event }) => event === 'feedback_delivered')).toEqual({ event: 'feedback_delivered', kind: 'FEEDBACK', route: 'star', sent: 0, updated: 0, told: 0, gone: 1, failed: 0, unreachable: 0, uncertain: 0 });
  });

  it('what the sender adds reaches the readers once with two deliveries at the same time, and a withdrawal closes the card', async () => {
    const h = await inGroups();
    const ref = await sendCase(h, TG.stranger);
    const shown = card(h, STAR);
    const proof = { telegramId: TG.stranger.id, reference: ref };
    await cases.addDetails(proof, 'It was <three> hours');
    // The second delivery starts while the notice of the first is on its way, and reads what is owed as far as it gets.
    const [listed, read] = [vi.spyOn(cases, 'casesToDeliver'), vi.spyOn(cases, 'deliveriesOf')];
    const second: Promise<void>[] = [];
    h.tg.onCall = async (method) => {
      if (method !== 'sendMessage' || second.length > 0) return;
      second.push(h.app.feedback!.tick());
      await vi.waitUntil(() => listed.mock.results.length === 2);
      await listed.mock.results[1]!.value;
      await new Promise(setImmediate);
      await Promise.all(read.mock.results.map(({ value }) => value as Promise<unknown>));
    };
    await h.app.feedback!.tick();
    await Promise.all(second);
    h.tg.onCall = null;
    expect(sentTo(h, STAR).slice(1)).toEqual([`The sender added to feedback ${ref}\n\nIt was <three> hours`]);
    expect(othersTo(h, STAR).at(-1)!.payload).toMatchObject({ message_thread_id: 5, disable_notification: true, reply_parameters: { message_id: shown.messageId } });
    expect(now(h, shown).text).toContain('Received\n\nAdded by the sender, 8 Nov 2026\nIt was <three> hours');

    await cases.withdraw(proof);
    await h.app.feedback!.tick();
    expect(sentTo(h, STAR).at(-1)).toBe(`The sender withdrew feedback ${ref}.`);
    expect(now(h, shown).text).toContain(`${WORDS}\n\nWithdrawn\n\n`);
    expect(names(now(h, shown))).toEqual([]);
  });

  it('a change that Telegram did not take is shown by the next tick, and a notice that may have arrived is not sent again', async () => {
    const h = await inGroups();
    const ref = await sendCase(h, TG.stranger);
    const shown = card(h, STAR);
    await cases.addDetails({ telegramId: TG.stranger.id, reference: ref }, 'It was three hours');
    h.tg.failNext('editMessageText', 502, 'Bad Gateway', STAR);
    await h.app.feedback!.tick();
    expect(now(h, shown).text).not.toContain('three hours');
    h.tg.failNext('sendMessage', 502, 'Bad Gateway', STAR);
    await h.app.feedback!.tick();
    await h.app.feedback!.tick();
    expect(now(h, shown).text).toContain('three hours');
    expect(sentTo(h, STAR)).toHaveLength(1);
  });

  it('is deleted by the tick 12 months after it was closed, and the log holds the count alone', async () => {
    const h = await inGroups();
    const ref = await sendCase(h, TG.stranger);
    await cases.move({ telegramId: TG.bek.id, name: 'Bek Testova' }, ref, 'DECLINED', 'Not our task');
    await h.app.feedback!.tick();
    h.now.value = new Date('2027-11-07T12:00:00.000Z');
    await h.app.feedback!.tick();
    expect(await prisma.feedbackCase.count()).toBe(1);
    h.now.value = new Date('2027-11-08T12:00:00.000Z');
    await h.app.feedback!.tick();
    expect(await prisma.feedbackCase.count()).toBe(0);
    expect(fields(h.logs.at(-1)!)).toEqual({ event: 'feedback_purged', count: 1 });
  });
});

describe('what its sender does with a sent case', () => {
  const BEK = { telegramId: TG.bek.id, name: 'Bek Testova' };
  /** A key as somebody types it from paper. */
  const spaced = (key: string): string => key.replaceAll('-', ' ').toLowerCase();
  /** Sends a case without a name and returns its key. */
  async function sendAnonymously(h: Harness, who: typeof TG.bek): Promise<string> {
    await h.send(privateText(who, `/feedback ${WORDS}`));
    await h.press(who, card(h, who.id), '⬜️ Anonymous');
    await h.press(who, card(h, who.id), 'Send');
    return /\S{4}-\S{4}-\S{4}-\S{4}/.exec(shows(h, who.id))![0];
  }
  /** `who` presses "Add details" and answers with `words`; returns the question and the answer. */
  async function adds(h: Harness, who: typeof TG.bek, shown: ShownMessage, words: string) {
    await press(h, who, shown, 'Add details');
    const question = card(h, who.id);
    const answer = answers(who, question, words);
    await h.send(answer);
    return { question, answerId: answer.message!.message_id };
  }
  const later = (h: Harness, ms: number): void => void (h.now.value = new Date(h.now.value.getTime() + ms));

  it('its access key goes into no routine: no card is posted, and a card that holds it is not saved', async () => {
    const h = await inGroups();
    const key = await sendAnonymously(h, TG.stranger);
    h.model.script(tool('set_routine', { title: 'Follow up', days: ['mon'], time: '09:00', text: `Read the replies of ${key}` }), text('Not that.'));

    await h.send(privateText(TG.bek, 'Every Monday at 9 check on my case'));

    expect(h.model.toolResults(h.model.requests.length - 1).map(({ content }) => JSON.parse(content as string) as unknown)).toEqual([{ error: 'Not saved: a routine holds no access key of any feedback. Repeat nothing of it.' }]);
    expect(h.tg.cardsIn(TG.bek.id)).toEqual([]);

    const id = '99999999-9999-4999-8999-999999999999';
    const payload = { kind: 'save_routine' as const, askerName: 'Bek', of: 'own' as const, routineId: null, skill: null, title: 'Follow up', text: `Read the replies of ${key}`, days: [1], minuteOfDay: 540, quiet: false };
    await h.rawStore.createPending({ id, telegramUserId: TG.bek.id, chatId: TG.bek.id, kind: payload.kind, payload, createdAt: h.now.value, expiresAt: new Date(h.now.value.getTime() + 10 * 60 * 1000) });
    await h.rawStore.setCardMessage(id, 5000);
    await h.send(callback(TG.bek, TG.bek.id, `act:do:${id}`, 5000));
    expect((await h.rawStore.getPending(id))?.state).toBe('failed');
    expect(await h.rawStore.routines.list(TG.bek.id)).toEqual([]);
  });

  it('a named one: news of a reply, the card without a reader or a note, details, and a withdrawal after a second press', async () => {
    const h = await inGroups();
    const ref = await sendCase(h, TG.stranger);
    expect(shows(h, TG.stranger.id)).toBe(`Sent. Your feedback is ${ref}.`);
    expect(labels(h, TG.stranger.id)).toEqual(['Open feedback']);
    await cases.note(BEK, ref, 'He hit the table');
    await h.app.feedback!.tick();
    expect(sentTo(h, TG.stranger.id)).toHaveLength(1);
    await cases.move(BEK, ref, 'SEEN', null);
    await cases.reply(BEK, ref, 'We talk to <them>');
    await h.app.feedback!.tick();
    await h.app.feedback!.tick();
    expect(sentTo(h, TG.stranger.id).slice(1)).toEqual([`News on your feedback ${ref}\n\nSeen\n\nReply from the team, 8 Nov 2026\nWe talk to <them>`]);
    expect(h.tg.messagesTo(TG.stranger.id).at(-1)!.payload).not.toHaveProperty('disable_notification');

    await press(h, TG.stranger, card(h, TG.stranger.id), 'Open feedback');
    const shown = card(h, TG.stranger.id);
    const [head, reply] = [`💬 Feedback · Global · ${ref}\nSent 8 Nov 2026\n\n${WORDS}`, 'Reply from the team, 8 Nov 2026\nWe talk to <them>'];
    expect(shown.text).toBe(`${head}\n\nSeen\n\n${reply}`);
    expect(names(shown)).toEqual(['Add details', 'Withdraw', 'Close']);

    const { question, answerId } = await adds(h, TG.stranger, shown, 'It was three hours');
    expect(question.text).toBe(`What do you want to add to feedback ${ref}?`);
    expect(h.tg.messagesTo(TG.stranger.id).at(-1)!.payload).toMatchObject({ disable_notification: true, reply_markup: { force_reply: true } });
    expect([question.messageId, answerId].map((id) => h.tg.isDeleted(TG.stranger.id, id))).toEqual([true, true]);
    expect(now(h, shown).text).toBe(`${head}\n\nSeen\n\n${reply}\n\nAdded by you, 8 Nov 2026\nIt was three hours`);
    expect(sentTo(h, STAR).at(-1)).toBe(`The sender added to feedback ${ref}\n\nIt was three hours`);

    await press(h, TG.stranger, shown, 'Withdraw');
    expect(names(now(h, shown))).toEqual(['Withdraw the feedback', 'Keep it', 'Close']);
    await press(h, TG.stranger, now(h, shown), 'Keep it');
    expect(names(now(h, shown))).toEqual(['Add details', 'Withdraw', 'Close']);
    expect((await prisma.feedbackCase.findFirstOrThrow()).status).toBe('SEEN');
    await press(h, TG.stranger, now(h, shown), 'Withdraw');
    await press(h, TG.stranger, now(h, shown), 'Withdraw the feedback');
    expect(now(h, shown).text).toContain(`${WORDS}\n\nWithdrawn\n\n`);
    expect(names(now(h, shown))).toEqual(['Close']);
    expect(sentTo(h, STAR).at(-1)).toBe(`The sender withdrew feedback ${ref}.`);
    await press(h, TG.stranger, now(h, shown), 'Close');
    expect(h.tg.isDeleted(TG.stranger.id, shown.messageId)).toBe(true);

    expect(await chatRows()).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
    expect(h.logs.join()).not.toMatch(new RegExp(`${ref}|regatta|three hours|${TG.stranger.id}`));
  });

  it('an anonymous one: opened by the key, which then stands in no message, log or row; after a restart it is asked for again', async () => {
    const h = await inGroups();
    const key = await sendAnonymously(h, TG.stranger);
    expect(shows(h, TG.stranger.id)).toBe(`Sent anonymously. Rais cannot write to you about it.\nOptional: keep this key to read replies here. It is shown only once.\n${key}`);
    const [ref, before] = [await reference(), h.tg.calls.length];
    await cases.reply(BEK, ref, 'We talk to them');
    const typed = privateText(TG.stranger, `\u201C${spaced(key)}\u201D.`);
    await h.send(typed);
    const shown = card(h, TG.stranger.id);
    const text = `💬 Feedback · Global · ${ref}\nAnonymous, 8 Nov 2026\n\n${WORDS}\n\nReceived\n\nReply from the team, 8 Nov 2026\nWe talk to them`;
    expect(shown.text).toBe(text);
    expect(h.tg.isDeleted(TG.stranger.id, typed.message!.message_id)).toBe(true);
    await adds(h, TG.stranger, shown, 'It was three hours');
    expect(now(h, shown).text).toBe(`${text}\n\nAdded by you, 8 Nov 2026\nIt was three hours`);
    await press(h, TG.stranger, shown, 'Add details');
    const question = card(h, TG.stranger.id);
    await h.app.feedback!.tick();
    // Nothing else holds the other words of a message.
    const left = 'Your message holds more than the key, so I left it. Delete it when you no longer need it.';
    const command = privateText(TG.stranger, `/feedback On my case ${key}: he hit the table`);
    for (const more of [privateText(TG.stranger, `${key} He hit the table`), photo(TG.stranger, key), privateText(TG.stranger, `${key} 4K2P-7XQ1-AAAA-Z09C`), command]) {
      await h.send(more);
      expect(sentTo(h, TG.stranger.id).slice(-2)).toEqual([`${text}\n\nAdded by you, 8 Nov 2026\nIt was three hours`, left]);
      expect(h.tg.isDeleted(TG.stranger.id, more.message!.message_id)).toBe(false);
    }

    const again = await inGroups(h);
    await again.send(answers(TG.stranger, question, 'He hit the table'));
    expect(sentTo(again, TG.stranger.id)).toEqual(['Open this feedback again to add details.']);
    const late = answers(TG.stranger, question, `${key} He hit the table`);
    await again.send(late);
    expect(shows(again, TG.stranger.id)).toBe(left);
    expect(again.tg.isDeleted(TG.stranger.id, late.message!.message_id)).toBe(false);
    await press(again, TG.stranger, shown, 'Withdraw');
    expect(again.tg.toasts).toEqual(['Send your access key again.']);
    await again.send(privateText(TG.stranger, key));
    expect(shows(again, TG.stranger.id)).toBe(`${text}\n\nAdded by you, 8 Nov 2026\nIt was three hours`);
    await press(again, TG.stranger, card(again, TG.stranger.id), 'Withdraw');
    expect(labels(again, TG.stranger.id)).toEqual(['Withdraw the feedback', 'Keep it', 'Close']);

    const sent = JSON.stringify([...h.tg.calls.slice(before), ...again.tg.calls].map(({ payload }) => payload)) + h.logs.join() + again.logs.join();
    for (const trace of [key, key.replaceAll('-', ''), spaced(key)]) expect(sent).not.toContain(trace);
    expect(await chatRows()).toEqual([]);
    expect([...h.model.requests, ...again.model.requests]).toHaveLength(0);
  });

  it('a key opens the case for 30 minutes after its last use', async () => {
    const h = await inGroups();
    const key = await sendAnonymously(h, TG.stranger);
    await h.send(privateText(TG.stranger, key));
    const shown = card(h, TG.stranger.id);
    for (const label of ['Withdraw', 'Keep it']) {
      later(h, 30 * MINUTE - 1);
      await press(h, TG.stranger, now(h, shown), label);
    }
    expect(names(now(h, shown))).toEqual(['Add details', 'Withdraw', 'Close']);
    later(h, 30 * MINUTE);
    await press(h, TG.stranger, now(h, shown), 'Withdraw');
    expect(h.tg.toasts.at(-1)).toBe('Send your access key again.');
    expect(names(now(h, shown))).toEqual(['Add details', 'Withdraw', 'Close']);
    // "Close" lets go of it at once: a press that Telegram still brings from the old card is told so.
    await h.send(privateText(TG.stranger, key));
    const closed = card(h, TG.stranger.id);
    await press(h, TG.stranger, closed, 'Close');
    await h.send(callback(TG.stranger, TG.stranger.id, closed.buttons[0]!.data!, closed.messageId));
    expect(h.tg.toasts.at(-1)).toBe('Send your access key again.');
  });

  it('somebody else who presses or guesses is answered as for a case that does not exist, and changes nothing', async () => {
    const h = await inGroups();
    const ref = await sendCase(h, TG.stranger);
    const key = await sendAnonymously(h, TG.stranger);
    await h.send(privateText(TG.stranger, key));
    const held = card(h, TG.stranger.id).buttons[0]!.data!.split(':')[2]!;
    const calls = h.tg.calls.length;
    const pressAll = async (proof: string): Promise<(string | undefined)[]> => {
      const from = h.tg.toasts.length;
      for (const action of ['open', 'add', 'withdraw', 'sure', 'keep']) await h.send(callback(TG.bek, TG.bek.id, `fs:${action}:${proof}`, 1));
      return h.tg.toasts.slice(from);
    };
    for (const proof of [ref, 'UZ-0000']) expect(await pressAll(proof)).toEqual(Array<string>(5).fill('Not available'));
    for (const proof of [held, 'AAAAAAAAAAAA']) expect(await pressAll(proof)).toEqual(Array<string>(5).fill('Send your access key again.'));
    expect(h.tg.calls.slice(calls).filter(({ method }) => method !== 'answerCallbackQuery')).toEqual([]);
    expect(await events()).toEqual([]);

    const guess = privateText(TG.bek, '4K2P-7XQ1-AAAA-Z09C');
    await h.send(guess);
    expect(sentTo(h, TG.bek.id)).toEqual(['No feedback has this key.']);
    expect(h.tg.isDeleted(TG.bek.id, guess.message!.message_id)).toBe(false);
    // In a group a key is neither kept nor answered, also the right one.
    const told = sentTo(h, STAR).length;
    await h.send(topicText(TG.stranger, STAR, 5, key));
    expect(sentTo(h, STAR)).toHaveLength(told);
    expect(await chatRows()).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('/feedback alone leads to the newest 10 named cases, and for a person without one only asks for the text', async () => {
    const h = await inGroups();
    await h.send(privateText(TG.bek, '/feedback'));
    expect(labels(h, TG.bek.id)).toEqual([]);
    const sender = { telegramId: TG.stranger.id, username: null, displayName: 'Stranger' };
    const refs: string[] = [];
    for (let i = 0; i < 11; i += 1) {
      later(h, 1);
      const made = await cases.create({ kind: 'IDEA', country: 'DE', globalOnly: false, subjects: [], subjectNames: [], body: `Idea ${i}` }, sender, [TG.bek.id, TG.dilnoza.id]);
      if (made.state === 'sent') refs.unshift(made.reference);
    }
    await cases.move(BEK, refs[0]!, 'IN_PROGRESS', null);
    await h.send(privateText(TG.stranger, '/feedback'));
    expect(shows(h, TG.stranger.id)).toBe('Write your feedback in one message.');
    await press(h, TG.stranger, card(h, TG.stranger.id), 'My feedback');
    expect(labels(h, TG.stranger.id)).toEqual([`${refs[0]} · 💡 Idea · In progress`, ...refs.slice(1, 10).map((ref) => `${ref} · 💡 Idea · Received`), 'Close']);
    await press(h, TG.stranger, card(h, TG.stranger.id), `${refs[9]} · 💡 Idea · Received`);
    expect(shows(h, TG.stranger.id)).toBe(`💡 Idea · Germany · ${refs[9]}\nSent 8 Nov 2026\n\nIdea 1\n\nReceived`);

    // Whoever looks at a sent case is no longer asked for the text of a new one.
    const made = await cases.create({ kind: 'IDEA', country: 'DE', globalOnly: false, subjects: [], subjectNames: [], body: 'Idea' }, { telegramId: TG.bek.id, username: null, displayName: 'Bek' }, [TG.bek.id, TG.dilnoza.id]);
    await h.send(privateText(TG.bek, '/feedback'));
    await press(h, TG.bek, card(h, TG.bek.id), 'My feedback');
    const mine = made.state === 'sent' ? made.reference : '';
    h.model.script(text('At noon.'));
    await h.send(privateText(TG.bek, 'When is the board meeting?'));
    expect(sentTo(h, TG.bek.id).at(-1)).toBe('At noon.');

    // Another command under the question what to add goes to the model without that question.
    await h.press(TG.bek, h.tg.message(TG.bek.id, h.tg.messagesTo(TG.bek.id).at(-2)!.messageId!), `${mine} · 💡 Idea · Received`);
    await press(h, TG.bek, card(h, TG.bek.id), 'Add details');
    h.model.script(text('Tushlik.'));
    const asked = card(h, TG.bek.id);
    await h.send(answers(TG.bek, asked, '/translate Lunch', { reply_to_message: { message_id: asked.messageId, date: h.now.value.getTime() / 1000, chat: privateChat(TG.bek), from: BOT_INFO, text: asked.text } }));
    expect(sentTo(h, TG.bek.id).at(-1)).toBe('Tushlik.');
    expect(JSON.stringify(h.model.requests.at(-1))).toContain('/translate Lunch');
    expect(JSON.stringify(h.model.requests.at(-1))).not.toContain(mine);
  });

  it('details of 1201 characters, without text or with a key leave the question open; the eleventh of a day is refused; the card stays within one message', async () => {
    const h = await inGroups();
    const ref = await sendCase(h, TG.stranger);
    const proof = { telegramId: TG.stranger.id, reference: ref };
    for (let i = 1; i < 10; i += 1) await cases.addDetails(proof, `${i} ${'x'.repeat(1000)}`);
    await press(h, TG.stranger, card(h, TG.stranger.id), 'Open feedback');
    const shown = card(h, TG.stranger.id);
    await press(h, TG.stranger, shown, 'Add details');
    const question = card(h, TG.stranger.id);
    const answered = async (words: string): Promise<string> => {
      await h.send(answers(TG.stranger, question, words));
      return sentTo(h, TG.stranger.id).at(-1)!;
    };
    expect(await answered('y'.repeat(1201))).toBe('At most 1200 characters, please. This has 1201. Answer the question again.');
    expect(await answered('My key is 4K2P-7XQ1-AAAA-Z09B')).toBe('Remove the access key and answer again.');
    await h.send(photoMessage(TG.stranger, privateChat(TG.stranger), [{ id: 'photo-1', size: 10, width: 10 }], 'Look', { reply_to_message: { message_id: question.messageId, date: 0, chat: privateChat(TG.stranger), from: BOT_INFO, text: question.text } }));
    expect(sentTo(h, TG.stranger.id).at(-1)).toBe('Answer the question with text.');
    // A command is no answer, and one about another case neither. The question stays open.
    expect(await answered('/feedback Bek shouted at me')).toContain('Bek shouted at me');
    await h.send(answers(TG.stranger, { ...question, text: 'What do you want to add to feedback UZ-0000?' }, 'One more'));
    expect(sentTo(h, TG.stranger.id).at(-1)).toBe('Open this feedback again to add details.');
    expect(await events()).toHaveLength(9);
    await answered('y'.repeat(1200));
    expect(await events()).toHaveLength(10);
    expect(now(h, shown).text).toMatch(new RegExp(`${WORDS}\n\nReceived\n\n7 older entries are left out\\.\n\nAdded by you, 8 Nov 2026\n8 x+\n\nAdded by you, 8 Nov 2026\n9 x+\n\nAdded by you, 8 Nov 2026\ny{1200}$`));

    await adds(h, TG.stranger, now(h, shown), 'One more');
    expect(sentTo(h, TG.stranger.id).at(-1)).toBe('This feedback takes 10 additions a day. Try again tomorrow.');
    expect(await events()).toHaveLength(10);

    await press(h, TG.stranger, now(h, shown), 'Add details');
    const old = card(h, TG.stranger.id);
    later(h, 30 * MINUTE);
    await h.send(answers(TG.stranger, old, 'One more'));
    expect(sentTo(h, TG.stranger.id).at(-1)).toBe('Open this feedback again to add details.');
  });

  it('that a reader closed meanwhile takes no details and no withdrawal, and the old card then shows the reason', async () => {
    const h = await inGroups();
    const ref = await sendCase(h, TG.stranger);
    for (let i = 0; i < 2; i += 1) await press(h, TG.stranger, h.tg.message(TG.stranger.id, h.tg.messagesTo(TG.stranger.id)[0]!.messageId!), 'Open feedback');
    const [first, second] = h.tg.messagesTo(TG.stranger.id).slice(-2).map(({ messageId }) => h.tg.message(TG.stranger.id, messageId!));
    await press(h, TG.stranger, first!, 'Add details');
    const question = card(h, TG.stranger.id);
    await cases.move(BEK, ref, 'DECLINED', 'No other room is free');
    const answer = answers(TG.stranger, question, 'It was three hours');
    await h.send(answer);
    expect(sentTo(h, TG.stranger.id).at(-1)).toBe(`Feedback ${ref} is already closed.`);
    expect(h.tg.isDeleted(TG.stranger.id, answer.message!.message_id)).toBe(false);
    await press(h, TG.stranger, second!, 'Withdraw');
    expect(h.tg.toasts.at(-1)).toBe(`Feedback ${ref} is already closed.`);
    for (const shown of [first!, second!]) {
      expect(now(h, shown).text).toContain(`${WORDS}\n\nDeclined\nNo other room is free`);
      expect(names(now(h, shown))).toEqual(['Close']);
    }
    expect((await events()).map(({ kind }) => kind)).toEqual(['STATUS_CHANGE']);
  });

  it('news leaves out a state the case has no more, and is not sent when nothing else is new', async () => {
    const h = await inGroups();
    const refs: string[] = [];
    for (const who of [TG.stranger, TG.dilnoza]) {
      const made = await cases.create({ kind: 'IDEA', country: 'Global', globalOnly: false, subjects: [], subjectNames: [], body: WORDS }, { telegramId: who.id, username: null, displayName: who.first_name }, [TG.amina.id, TG.bek.id, TG.admin.id]);
      if (made.state === 'sent') refs.push(made.reference);
    }
    for (const ref of refs) await cases.move(BEK, ref, 'SEEN', null);
    await cases.reply(BEK, refs[1]!, 'We talk to them');
    await cases.withdraw({ telegramId: TG.stranger.id, reference: refs[0]! });
    await cases.withdraw({ telegramId: TG.dilnoza.id, reference: refs[1]! });
    await h.app.feedback!.tick();
    expect(sentTo(h, TG.stranger.id)).toEqual([]);
    expect(sentTo(h, TG.dilnoza.id)).toEqual([`News on your feedback ${refs[1]}\n\nReply from the team, 8 Nov 2026\nWe talk to them`]);
    expect(await cases.pushes()).toEqual([]);
  });

  it('news that Telegram refused or that may have arrived is not sent again, too many at once wait a minute, and nobody else is kept waiting', async () => {
    const h = await inGroups();
    const sender = (who: typeof TG.bek) => ({ telegramId: who.id, username: null, displayName: who.first_name });
    const refs: string[] = [];
    for (const who of [TG.stranger, TG.dilnoza]) {
      const made = await cases.create({ kind: 'IDEA', country: 'Global', globalOnly: false, subjects: [], subjectNames: [], body: WORDS }, sender(who), [TG.amina.id, TG.bek.id, TG.admin.id]);
      if (made.state === 'sent') refs.push(made.reference);
    }
    const tellBoth = async (words: string): Promise<void> => {
      for (const ref of refs) await cases.reply(BEK, ref, words);
      await h.app.feedback!.tick();
      await h.app.feedback!.tick();
    };
    const news = (who: typeof TG.bek): string[] => sentTo(h, who.id).map((line) => line.split('\n').at(-1)!);
    h.tg.failNext('sendMessage', 403, 'Forbidden: bot was blocked by the user', TG.stranger.id);
    await tellBoth('First');
    h.tg.failNext('sendMessage', 502, 'Bad Gateway', TG.stranger.id);
    await tellBoth('Second');
    expect([news(TG.stranger), news(TG.dilnoza)]).toEqual([[], ['First', 'Second']]);
    h.tg.failNext('sendMessage', 429, 'Too Many Requests', TG.stranger.id);
    await tellBoth('Third');
    expect([news(TG.stranger), news(TG.dilnoza)]).toEqual([['Third'], ['First', 'Second', 'Third']]);
    expect(h.logs.map(fields).filter(({ event }) => event === 'feedback_news')).toEqual([
      { event: 'feedback_news', sent: 1, refused: 1, uncertain: 0, failed: 0 },
      { event: 'feedback_news', sent: 1, refused: 0, uncertain: 1, failed: 0 },
      { event: 'feedback_news', sent: 1, refused: 0, uncertain: 0, failed: 1 },
      { event: 'feedback_news', sent: 1, refused: 0, uncertain: 0, failed: 0 },
    ]);
  });
});

const at = (h: Harness, berlin: string): Promise<void> => {
  h.now.value = new Date(`${berlin}:00+01:00`);
  return h.app.feedback!.tick();
};
const DILNOZA = { telegramId: TG.dilnoza.id, username: 'dilnoza_s', displayName: 'Dilnoza' };
const FARRUKH = { telegramId: 7101, country: 'DE' as const };
const EVERYBODY = [TG.amina.id, TG.bek.id, TG.dilnoza.id, TG.admin.id];
/** A case straight from the store, with its cards owed; returns its reference. */
async function stored(facts: Partial<NewCase>, sender: Sender | null = DILNOZA): Promise<string> {
  const made = await cases.create({ kind: 'FEEDBACK', country: 'DE', globalOnly: false, subjects: [], subjectNames: [], body: WORDS, ...facts }, sender, EVERYBODY);
  if (made.state !== 'sent') throw new Error(made.state);
  return made.reference;
}
/** Farrukh is known to Rais, and later comes into the group of the confidential readers. */
const knowFarrukh = (h: Harness) => h.rawStore.insertRegisterPerson({ name: 'Farrukh Karimov', telegramId: FARRUKH.telegramId, country: 'DE', source: 'people', now: START_TIME });
function farrukhJoins(h: Harness): void {
  h.tg.setStatus(DE_CLOSED, FARRUKH.telegramId, 'member');
  h.tg.memberCounts.set(DE_CLOSED, 3);
}

describe('the board of open cases', () => {
  it('lists the open cases of its group, 30 at most, with links to their cards, and counts the closed ones', async () => {
    const h = await inGroups();
    const bek = { telegramId: TG.bek.id, name: 'Bek Testova' };
    const first = await sendCase(h, TG.bek);
    await cases.move(bek, first, 'SEEN', null);
    await cases.move(bek, await stored({}), 'IMPLEMENTED', 'Moved to Monday');
    const withdrawn = await stored({});
    // Only a case whose card arrived counts.
    await at(h, '2026-11-08T14:00');
    await cases.withdraw({ telegramId: TG.dilnoza.id, reference: withdrawn });
    h.now.value = new Date('2026-11-10T13:00:00+01:00');
    const second = await stored({ kind: 'IDEA' });
    await at(h, '2026-11-10T14:00');

    const shown = board(h, DE_TEAM);
    const cardOf = async (ref: string): Promise<number> => (await prisma.feedbackCopy.findFirstOrThrow({ where: { case: { reference: ref } } })).messageId!;
    expect(shown.html).toBe(
      `<b>📋 Open feedback (2)</b>\n<a href="https://t.me/c/3000000002/7/${await cardOf(first)}">${first}</a> · 💬 Feedback · Seen · 2 days · Bek\n` +
        `<a href="https://t.me/c/3000000002/7/${await cardOf(second)}">${second}</a> · 💡 Idea · Received · today · Dilnoza\n\nClosed in the last 30 days: ✅ 1 · ❌ 0 · ↩️ 1`,
    );
    expect(boardsIn(h, DE_TEAM).map(({ payload }) => [payload.message_thread_id, payload.disable_notification])).toEqual([[7, true]]);
    expect(h.tg.calls.filter(({ method }) => method === 'pinChatMessage').map(({ payload }) => [payload.chat_id, payload.message_id, payload.disable_notification])).toEqual([[DE_TEAM, shown.messageId, true]]);
    expect([STAR, DE_CLOSED, UK_TEAM].flatMap((chat) => boardsIn(h, chat))).toEqual([]);

    for (let more = 0; more < 28; more += 1) await stored({});
    await at(h, '2026-11-10T14:01');
    expect(plainText(board(h, DE_TEAM).text).split('\n')).toHaveLength(33);
    expect(board(h, DE_TEAM).text).not.toContain(' more');
    await stored({});
    await at(h, '2026-11-10T14:02');
    expect(plainText(board(h, DE_TEAM).text)).toMatch(/^📋 Open feedback \(31\)\n(?:UZ-.*\n){30}and 1 more\n\nClosed/);

    // The day of the closing and the 29 after it.
    await at(h, '2026-12-07T14:00');
    expect(board(h, DE_TEAM).text).toContain('✅ 1 · ❌ 0 · ↩️ 1');
    await at(h, '2026-12-08T14:00');
    expect(board(h, DE_TEAM).text).toContain('✅ 0 · ❌ 0 · ↩️ 0');
  });

  it('keeps no trace of a case about a person who has joined the group, open or closed', async () => {
    const h = await inGroups();
    await knowFarrukh(h);
    const about = await stored({ kind: 'PERSON', subjects: [FARRUKH] });
    const other = await stored({ kind: 'PERSON' });
    await at(h, '2026-11-08T14:00');
    expect(board(h, DE_CLOSED).text).toContain(about);
    expect(board(h, STAR).text).toContain(about);
    expect(board(h, STAR).text + board(h, DE_CLOSED).text).not.toMatch(/Farrukh|Karimov|7101/);

    farrukhJoins(h);
    await at(h, '2026-11-08T14:10');
    const alone = `📋 Open feedback (1)\n${other} · 🤝 Working with someone · Received · today · Dilnoza\n\nClosed in the last 30 days: ✅ 0 · ❌ 0 · ↩️ 0`;
    expect(plainText(board(h, DE_CLOSED).text)).toBe(alone);
    await cases.move({ telegramId: TG.amina.id, name: 'Amina Testova' }, about, 'DECLINED', 'Not so');
    await at(h, '2026-11-08T14:20');
    expect(plainText(board(h, DE_CLOSED).text)).toBe(alone);
    expect(plainText(board(h, STAR).text)).toBe('No open feedback.\n\nClosed in the last 30 days: ✅ 0 · ❌ 1 · ↩️ 0');
  });

  it('says that it cannot be shown while its group cannot be read, with and without cases alike, and a group without one gets none', async () => {
    const h = await inGroups();
    const ref = await stored({});
    const gone = await stored({ kind: 'PERSON' });
    await at(h, '2026-11-08T14:00');
    await prisma.feedbackCase.delete({ where: { reference: gone } });
    await stored({ country: 'UK' });
    for (const chat of [DE_TEAM, DE_CLOSED, UK_TEAM]) h.tg.memberCounts.set(chat, 9);
    await at(h, '2026-11-08T14:10');
    expect([DE_TEAM, DE_CLOSED].map((chat) => board(h, chat).text)).toEqual(['The list cannot be shown right now.', 'The list cannot be shown right now.']);
    expect(h.tg.messagesTo(UK_TEAM)).toEqual([]);

    h.tg.memberCounts.set(DE_TEAM, 3);
    await at(h, '2026-11-08T14:20');
    expect(board(h, DE_TEAM).text).toContain(ref);
  });

  it('is the same message after a restart, and one new message when it is gone', async () => {
    const first = await inGroups();
    await stored({});
    await at(first, '2026-11-08T14:00');
    const { messageId } = board(first, DE_TEAM);

    const h = await inGroups(first);
    await at(h, '2026-11-09T14:00');
    expect(boardsIn(h, DE_TEAM)).toEqual([]);
    expect(h.tg.message(DE_TEAM, messageId).text).toContain(' · 1 day · ');

    h.tg.markGone(DE_TEAM, messageId);
    await at(h, '2026-11-10T14:00');
    await at(h, '2026-11-11T14:00');
    expect(boardsIn(h, DE_TEAM)).toHaveLength(1);
    expect(board(h, DE_TEAM).text).toContain(' · 3 days · ');
  });

  it('shows of an anonymous case the days alone, not which of a day came first, and keeps no time of it', async () => {
    const h = await inGroups();
    for (const reference of ['UZ-ZZZZ', 'UZ-0000']) {
      const made = await stored({}, null);
      await prisma.feedbackCase.update({ where: { reference: made }, data: { reference } });
      await at(h, reference === 'UZ-ZZZZ' ? '2026-11-08T14:00' : '2026-11-08T17:30');
    }
    expect(plainText(board(h, DE_TEAM).text)).toBe(
      '📋 Open feedback (2)\nUZ-0000 · 💬 Feedback · Received · today · anonymous\nUZ-ZZZZ · 💬 Feedback · Received · today · anonymous\n\nClosed in the last 30 days: ✅ 0 · ❌ 0 · ↩️ 0',
    );
    expect((await prisma.departmentBoard.findMany()).map(({ updatedAt }) => updatedAt.toISOString())).toEqual(['2026-11-07T23:00:00.000Z']);
  });
});

describe('the reminder of a case nobody touches', () => {
  const reminders = (h: Harness, chatId: number): ApiCall[] => othersTo(h, chatId).filter(({ payload }) => String(payload.text).startsWith('⏳'));

  const arrived = (h: Harness): unknown[] => reminders(h, DE_TEAM).filter(({ failed }) => !failed).map(({ payload }) => payload.text);

  it('comes once under the card after 3 days, in the daytime, and again only after the next 3 days without a reader', async () => {
    const h = await inGroups();
    const ref = await stored({});
    await at(h, '2026-11-08T14:00');
    const { messageId } = card(h, DE_TEAM);
    // What the sender does is no touch of a reader.
    h.now.value = new Date('2026-11-09T14:00:00+01:00');
    await cases.addDetails({ telegramId: TG.dilnoza.id, reference: ref }, 'It was the second time');
    for (const early of ['2026-11-10T19:59', '2026-11-11T08:59']) await at(h, early);
    expect(reminders(h, DE_TEAM)).toEqual([]);

    await at(h, '2026-11-11T09:00');
    expect(reminders(h, DE_TEAM)).toHaveLength(1);
    for (const later of ['2026-11-11T09:01', '2026-11-12T12:00']) await at(h, later);
    expect(reminders(h, DE_TEAM).map(({ payload }) => [payload.text, payload.message_thread_id, payload.disable_notification, payload.reply_parameters])).toEqual([
      [`⏳ Feedback ${ref} has been waiting for 3 days.`, 7, true, { message_id: messageId }],
    ]);

    await cases.note({ telegramId: TG.bek.id, name: 'Bek Testova' }, ref, 'Asked the board');
    for (const early of ['2026-11-14T19:59', '2026-11-15T08:59', '2026-11-15T20:00']) await at(h, early);
    expect(reminders(h, DE_TEAM)).toHaveLength(1);
    await at(h, '2026-11-16T19:59');
    expect(reminders(h, DE_TEAM).slice(1).map(({ payload }) => payload.text)).toEqual([`⏳ Feedback ${ref} has been waiting for 4 days.`]);
  });

  it('that Telegram refused for too many messages comes 10 minutes later, and one that may have arrived never again', async () => {
    const h = await inGroups();
    const ref = await stored({});
    await at(h, '2026-11-08T14:00');
    h.tg.failNext('sendMessage', 429, 'Too Many Requests', DE_TEAM);
    for (const time of ['09:00', '09:09']) await at(h, `2026-11-11T${time}`);
    expect(arrived(h)).toEqual([]);
    await at(h, '2026-11-11T09:10');
    expect(arrived(h)).toEqual([`⏳ Feedback ${ref} has been waiting for 3 days.`]);

    await cases.note({ telegramId: TG.bek.id, name: 'Bek Testova' }, ref, 'Asked the board');
    h.tg.failNext('sendMessage', 502, 'Bad Gateway', DE_TEAM);
    for (const time of ['2026-11-14T09:00', '2026-11-14T09:10', '2026-11-15T12:00']) await at(h, time);
    expect(arrived(h)).toHaveLength(1);
  });

  it('reaches the other readers, in their group or in private, but no group a person concerned has joined', async () => {
    const h = await inGroups();
    await knowFarrukh(h);
    await stored({ kind: 'PERSON', subjects: [FARRUKH] });
    await stored({ kind: 'PERSON', subjects: [{ telegramId: TG.bek.id, country: 'DE' }] });
    await at(h, '2026-11-08T14:00');
    expect(sentTo(h, DE_CLOSED)).toHaveLength(1);

    farrukhJoins(h);
    await at(h, '2026-11-11T12:00');
    await at(h, '2026-11-11T12:10');
    expect([DE_CLOSED, STAR, TG.bek.id, TG.amina.id, TG.admin.id].map((chat) => reminders(h, chat).map(({ payload }) => payload.disable_notification))).toEqual([[], [true], [], [true], [true]]);
  });
});
