import { afterAll, describe, expect, it } from 'vitest';
import { PrismaCaseStore } from '../../src/feedback/caseStore';
import { parseFeedback } from '../../src/feedback/circles';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, MINUTE, START_TIME, testPrisma, TG, type Harness } from '../helpers/harness';
import { BOT_INFO, groupText, photoMessage, plainText, privateChat, privateText, type ShownMessage } from '../helpers/telegram';

// Giving feedback, from the message in the private chat to the cards of its readers: the real bot, register and tables.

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

async function world(settings = config): Promise<Harness> {
  const now = { value: START_TIME };
  const h = await createHarness({ feedback: { config: settings, openStore: (circles) => new PrismaCaseStore(prisma, circles, () => now.value) } });
  Object.defineProperty(now, 'value', { get: () => h.now.value });
  // Bek and Dilnoza are served by Rais; the stranger is not.
  h.tg.setStatus(GROUP_ID, TG.dilnoza.id, 'member');
  for (const person of [TG.amina, TG.bek, TG.dilnoza, TG.admin]) {
    await h.rawStore.insertRegisterPerson({ name: `${person.first_name} Testova`, telegramId: person.id, country: 'DE', source: 'people', now: START_TIME });
  }
  const groups: [number, number[]][] = [
    [STAR, [TG.amina.id, TG.bek.id, TG.admin.id]],
    [DE_TEAM, [TG.bek.id, TG.dilnoza.id]],
    [DE_CLOSED, [TG.bek.id]],
    [UK_TEAM, [TG.bek.id]],
  ];
  for (const [chat, members] of groups) {
    for (const id of [...members, BOT_INFO.id]) h.tg.setStatus(chat, id, 'member');
    h.tg.memberCounts.set(chat, members.length + 1);
  }
  return h;
}

const sentTo = (h: Harness, chatId: number): string[] => h.tg.messagesTo(chatId).map(({ payload }) => (payload.parse_mode === 'HTML' ? plainText(String(payload.text)) : String(payload.text)));
const card = (h: Harness, chatId: number): ShownMessage => h.tg.message(chatId, h.tg.messagesTo(chatId).at(-1)!.messageId!);
const shows = (h: Harness, chatId: number): string => plainText(card(h, chatId).text);
const labels = (h: Harness, chatId: number): string[] => card(h, chatId).buttons.map((button) => button.text);
/** What a log line says beside its level, time and words. */
function fields(line: string): Record<string, unknown> {
  const { level: _level, time: _time, msg: _msg, ...rest } = JSON.parse(line) as Record<string, unknown>;
  return rest;
}
const reference = async (): Promise<string> => (await prisma.feedbackCase.findFirstOrThrow()).reference;
const chatRows = async (): Promise<string[]> => (await prisma.chatMessage.findMany({ select: { text: true } })).map((row) => row.text);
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

afterAll(() => prisma.$disconnect());

describe('a named case', () => {
  it('goes from a complaint in the chat to the card in the topic of its readers, and leaves chat memory', async () => {
    const h = await world();
    h.model.script(tool('propose_feedback', { kind: 'FEEDBACK', country: 'DE', persons: [] }), text(`You wrote: ${WORDS}`));
    await h.send(privateText(TG.bek, WORDS));
    expect(shows(h, TG.bek.id)).toBe(`💬 Feedback · Germany\nConcerns: nobody in particular\nSeen by: Bek Testova, Dilnoza Testova\n${WORDS}`);
    expect(sentTo(h, DE_TEAM)).toEqual([]);

    await h.press(TG.bek, card(h, TG.bek.id), 'Send');
    expect(h.tg.messagesIn(DE_TEAM, 7).map(({ payload }) => plainText(String(payload.text)))).toEqual([`💬 Feedback · Germany · ${await reference()}\nFrom: Bek (@bekzod_n)\n\n${WORDS}`]);
    expect(shows(h, TG.bek.id)).toBe(`Sent. Your case is ${await reference()}.`);
    expect(h.model.requests).toHaveLength(1);
    expect(JSON.stringify(await prisma.chatMessage.findMany({ select: { text: true } }))).not.toContain(WORDS);
  });

  it('about a member of the group sends the group nothing and the other members a private message each', async () => {
    const h = await world();
    await h.send(privateText(TG.dilnoza, `/feedback ${WORDS}`));
    await h.press(TG.dilnoza, card(h, TG.dilnoza.id), 'Person');
    await h.send(privateText(TG.dilnoza, 'bek testova'));
    expect(shows(h, TG.dilnoza.id)).toContain('Concerns: Bek Testova\nSeen by: Amina Testova, Admin Testova');

    await h.press(TG.dilnoza, card(h, TG.dilnoza.id), 'Send');
    const expected = `💬 Feedback · Germany · ${await reference()}\nConcerns: Bek Testova\nFrom: Dilnoza (@dilnoza_s)\n\n${WORDS}`;
    expect([STAR, TG.bek.id, TG.amina.id, TG.admin.id].map((chat) => sentTo(h, chat))).toEqual([[], [], [expected], [expected]]);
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
    expect(sentTo(h, TG.amina.id)).toEqual([`💬 Feedback · ${country} · ${await reference()}\nConcerns: "Nobody Known" (named by the sender)\nFrom: ${from}\n\n${WORDS}`]);
  });

  it('that also fits a reader of feedback about UzSU Global does not go to that reader, and the card says why it cannot be sent', async () => {
    const h = await world();
    await h.send(privateText(TG.stranger, `/feedback ${WORDS}`));
    await h.press(TG.stranger, card(h, TG.stranger.id), 'Country');
    await h.press(TG.stranger, card(h, TG.stranger.id), 'Germany');
    await h.press(TG.stranger, card(h, TG.stranger.id), 'Person');
    await h.send(privateText(TG.stranger, 'bek testova'));
    expect(shows(h, TG.stranger.id)).toBe(`💬 Feedback · Germany\nConcerns: bek testova\nNobody can read a case with these names, so it cannot be sent.\n${WORDS}`);
    expect(labels(h, TG.stranger.id)).not.toContain('Send');
  });

  it('that the register holds without an account is compared with the names of UzSU Global', async () => {
    const h = await world();
    await h.rawStore.insertRegisterPerson({ name: 'Amina Linear', telegramId: null, country: 'DE', source: 'people', now: START_TIME });
    await about(h, TG.dilnoza, 'Amina Linear');
    expect(shows(h, TG.dilnoza.id)).toContain('Concerns: Amina Linear\nSeen by: Bek Testova\n');
    await h.press(TG.dilnoza, card(h, TG.dilnoza.id), 'Send');
    expect(sentTo(h, TG.bek.id)).toEqual([`💬 Feedback · Germany · ${await reference()}\nConcerns: "Amina Linear" (named by the sender)\nFrom: Dilnoza (@dilnoza_s)\n\n${WORDS}`]);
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
    await Promise.all([h.send(privateText(TG.bek, 'The sails were torn')), h.send(photo(TG.bek, WORDS))]);

    expect(h.model.requests).toHaveLength(1);
    expect(sentTo(h, TG.bek.id)).toEqual(['Write it as text after /feedback.']);
    expect((await chatRows()).join()).not.toMatch(/regatta|sails/i);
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
  expect(sentTo(h, STAR)).toEqual([`💬 Feedback · Global · ${row.reference}\nFrom: Anonymous\n\n${WORDS}`]);
  const tables = [row, await prisma.feedbackSender.findMany(), await prisma.feedbackEvent.findMany(), await prisma.feedbackCopy.findMany(), await prisma.feedbackNotice.findMany()];
  const kept = JSON.stringify(tables, (_key, value: unknown) => (typeof value === 'bigint' ? String(value) : value)) + sentTo(h, STAR).join() + h.logs.slice(logged).join();
  for (const trace of [String(TG.stranger.id), 'Stranger', 'some_stranger']) expect(kept).not.toContain(trace);
  expect(h.logs.join()).not.toContain(WORDS);
  expect(h.logs.slice(logged).map(fields)).toEqual([
    { event: 'feedback_press_failed', code: 'telegram_400' },
    { event: 'feedback_created', kind: 'FEEDBACK' },
    { event: 'feedback_delivered', kind: 'FEEDBACK', route: 'star', sent: 0, failed: 1, unreachable: 0, uncertain: 0 },
    { event: 'feedback_delivered', kind: 'FEEDBACK', route: 'star', sent: 1, failed: 0, unreachable: 0, uncertain: 0 },
  ]);
  expect(await prisma.chatMessage.count()).toBe(0);
  expect(h.model.requests).toHaveLength(0);
  expect(h.tg.isDeleted(TG.stranger.id, shown.messageId)).toBe(true);
  expect(shows(h, TG.stranger.id)).toMatch(/^Sent anonymously\. Your access key, shown only once:\n\S+$/);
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

  it('answers a reply to any of its messages with one line, and neither keeps it nor shows it to the model', async () => {
    const h = await world();
    const reply = async (who: typeof TG.bek, message: { message_id: number; text: string }): Promise<void> => {
      await h.send(answering(who, message, 'did they read it?'));
      expect(sentTo(h, who.id).at(-1)).toBe('Replies to feedback do not reach anybody yet.');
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
    expect(sentTo(h, TG.amina.id)).toEqual([`Feedback case ${lost.reference} for the Star Chamber: 1 card may not have arrived. Rais does not send it again.`]);
  });

  it('that cannot be delivered is told once to the operator, however often it is tried', async () => {
    const h = await world();
    h.tg.notStarted.add(TG.admin.id);
    await about(h, TG.dilnoza, 'Bek Testova');
    await h.press(TG.dilnoza, card(h, TG.dilnoza.id), 'Send');
    await h.app.feedback!.tick();

    // Tried by the send and again by the tick.
    expect(h.tg.calls.filter((call) => call.method === 'sendMessage' && call.payload.chat_id === TG.admin.id)).toHaveLength(2);
    expect(sentTo(h, TG.amina.id).slice(1)).toEqual([`Feedback case ${await reference()} for the Star Chamber: 1 card cannot be delivered. Check that the reader has started the chat with Rais, or that the group and its topic are open to Rais.`]);
  });

  it('to a topic that is gone is told to the operator', async () => {
    const h = await world();
    h.tg.failNext('sendMessage', 400, 'Bad Request: message thread not found', STAR);
    await h.send(privateText(TG.stranger, `/feedback ${WORDS}`));
    await h.press(TG.stranger, card(h, TG.stranger.id), 'Send');
    expect(sentTo(h, TG.amina.id)).toEqual([`Feedback case ${await reference()} for the Star Chamber: 1 card cannot be delivered. Check that the reader has started the chat with Rais, or that the group and its topic are open to Rais.`]);
  });

  it('that Telegram refused and that could not be given back counts as one that may not have arrived', async () => {
    const h = await world();
    h.tg.failNext('sendMessage', 400, 'Bad Request: message thread not found', STAR);
    await h.send(privateText(TG.stranger, `/feedback ${WORDS}`));
    await prisma.$executeRawUnsafe(`CREATE FUNCTION "refused_by_test"() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'refused by the test'; END $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER "refused_by_test" BEFORE UPDATE ON "feedback_copies" FOR EACH ROW WHEN (OLD."claimed" AND NOT NEW."claimed") EXECUTE FUNCTION "refused_by_test"()`);
    try {
      await h.press(TG.stranger, card(h, TG.stranger.id), 'Send');
      await h.app.feedback!.tick();
    } finally {
      await prisma.$executeRawUnsafe('DROP FUNCTION "refused_by_test"() CASCADE');
    }

    expect(sentTo(h, STAR)).toEqual([]);
    expect(sentTo(h, TG.amina.id)).toEqual([`Feedback case ${await reference()} for the Star Chamber: 1 card may not have arrived. Rais does not send it again.`]);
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
    ['somebody else', TG.admin, ['A feedback case has no reader. Check the feedback settings.']],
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
