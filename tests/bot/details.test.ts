import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { answerTurn } from '../../src/bot/answerTurn';
import type { BriefProvider } from '../../src/brief/types';
import type { Transcriber } from '../../src/model/transcribe';
import type { DetailsRequest } from '../../src/details/service';
import { turnContent } from '../helpers/context';
import { MemoryStore } from '../helpers/memoryStore';
import { text, tool } from '../helpers/fakeModel';
import { startWebServer } from '../../src/web/server';
import { makeIssue } from '../helpers/reminderLinear';
import { createHarness, GROUP_ID, submitDetails, testPrisma, TG, usingPrisma, type Harness, type HarnessOptions } from '../helpers/harness';
import { createHarness as createReminderHarness, GROUP, LINEAR_IDS, TG as R_TG } from '../helpers/reminderHarness';
import { BOT_MENTION, chatMemberUpdate, documentMessage, groupText, photoMessage, privateChat, privateText, topicText, user, voiceMessage, type ApiCall } from '../helpers/telegram';
import type { Update } from 'grammy/types';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_MEMBERS = -1001000000400;
const PAGES = { origin: 'rais.example.org', shortName: 'rais_app' };
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

const PRIVATE_ASK = "Add your details and I'll answer that.";
const GROUP_ASK = "Add your details first and I'll answer.";
const PRIVATE_BUTTON = [{ text: 'Add your details', webApp: 'https://rais.example.org/app/details' }];
const GROUP_BUTTON = [{ text: 'Add your details', url: 'https://t.me/raisbobo_test_bot/rais_app?startapp=details' }];

/** TG.amina (owner) and TG.bek are execs; TG.member is a plain member of the members group. */
const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 100, maxAnswerTokens: 400 },
};

/** A bot with the form on where nobody submitted it. */
async function newcomers(options: HarnessOptions = {}): Promise<Harness> {
  const h = await createHarness({ register, pages: PAGES, newcomers: true, ...options });
  h.tg.setStatus(GROUP_ID, TG.member.id, 'left');
  h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
  return h;
}

/** A register entry; `knownBefore` marks it as one that existed when the form went live. */
async function registerRow(h: Harness, id: number, fields: { email?: string; role?: string }, knownBefore: boolean): Promise<void> {
  const row = await h.rawStore.insertRegisterPerson({ name: `Person ${id}`, telegramId: id, source: 'card', now: h.now.value, ...fields });
  if (!knownBefore) return;
  if (h.rawStore instanceof MemoryStore) h.rawStore.beforeDetails.add(row!.id);
  else await testPrisma().registerPerson.update({ where: { id: row!.id }, data: { beforeDetails: true } });
}

/** The register entry of a person becomes one known before the form, with these fields. */
async function learn(h: Harness, id: number, fields: { email: string; role: string }): Promise<void> {
  if (h.rawStore instanceof MemoryStore) {
    const row = [...h.rawStore.register.values()].find((person) => person.telegramId === id)!;
    Object.assign(row, fields);
    h.rawStore.beforeDetails.add(row.id);
  } else await testPrisma().registerPerson.update({ where: { telegramId: BigInt(id) }, data: { ...fields, beforeDetails: true } });
}

/** The member day counters: a request or a voice note of a member's quota shows up here. */
async function quotaRows(h: Harness): Promise<unknown[]> {
  if (h.rawStore instanceof MemoryStore) return [...h.rawStore.memberUsage.values()];
  return testPrisma().memberDailyUsage.findMany();
}

/** Gives a message the date a delivered message carries, as `h.send` does. */
function dated(h: Harness, update: Update): Update {
  return { ...update, message: { ...update.message!, date: Math.floor(h.now.value.getTime() / 1000) } };
}

/** The last text block of the model's first message in a request: the question itself. */
function question(h: Harness, index = 0): string {
  const content = turnContent(h.model.requests[index]!);
  if (typeof content === 'string') return content;
  return content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).at(-1)!;
}

async function submit(h: Harness, userId: number): Promise<boolean> {
  await submitDetails(h.rawStore, userId);
  const resumed = h.app.details.submitted(userId);
  await h.app.idle();
  return resumed;
}

/** Nothing reached the model or a quota, and the chat got only the request for the form. */
async function expectOnlyAsked(h: Harness, chatId: number, ask: string): Promise<void> {
  expect(h.model.requests).toHaveLength(0);
  expect(await quotaRows(h)).toEqual([]);
  expect(h.tg.textsTo(chatId)).toEqual([ask]);
}

describe('who has to fill in the form', () => {
  const who = TG.member;
  it.each<[string, { email?: string; role?: string } | null, boolean, boolean, string, string]>([
    ['a newcomer without a register row', null, false, false, 'required', PRIVATE_ASK],
    ['a person whose register row was added later', { email: 'late@example.org', role: 'Helper' }, false, false, 'required', PRIVATE_ASK],
    ['an earlier row with email and role', { email: 'early@example.org', role: 'Helper' }, true, false, 'none', 'Answer.'],
    ['an earlier row without an email', { role: 'Helper' }, true, false, 'missing', 'Answer.'],
    ['an earlier row without a role', { email: 'early@example.org' }, true, false, 'missing', 'Answer.'],
    ['a person who submitted the form', null, false, true, 'none', 'Answer.'],
  ])('judges %s', async (_name, row, knownBefore, submitted, need, reply) => {
    const h = await newcomers();
    if (row !== null) await registerRow(h, who.id, row, knownBefore);
    if (submitted) await submitDetails(h.rawStore, who.id);
    h.model.script(text('Answer.'));

    await h.send(privateText(who, 'How much is membership?'));

    expect(await h.app.details.need(who.id)).toBe(need);
    const note = "We talk all the time and I still don't have your full details. Awkward. Fix that and I can send you meeting invites too.";
    expect(h.tg.textsTo(who.id)).toEqual(need === 'missing' ? [reply, note] : [reply]);
    expect(h.model.requests).toHaveLength(reply === 'Answer.' ? 1 : 0);
  });

  it.each([
    ['without answer pages', undefined],
    ['without a Mini App short name', { origin: 'rais.example.org' }],
  ])('is off %s and says so in the log', async (_name, pages) => {
    const h = await createHarness({ register, newcomers: true, ...(pages ? { pages } : {}) });
    h.model.script(text('Answer.'));

    await h.send(privateText(TG.bek, 'How much is membership?'));

    expect(h.tg.textsTo(TG.bek.id)).toEqual(['Answer.']);
    expect(h.logs.join('')).toContain('"event":"details_off"');
  });

  it('gives no answer when the store cannot say', async () => {
    const h = await newcomers();
    await submitDetails(h.rawStore, TG.member.id);
    h.failStore('detailsStanding');
    h.model.script(text('Answer.'));

    await h.send(privateText(TG.member, 'How much is membership?'));

    expect(h.model.requests).toHaveLength(0);
    expect(await quotaRows(h)).toEqual([]);
    expect(h.tg.textsTo(TG.member.id)).not.toContain('Answer.');
  });
});

describe('every way of asking waits for the form', () => {
  it('a private text of a member', async () => {
    const h = await newcomers();
    await h.send(privateText(TG.member, 'How much is membership?'));
    await expectOnlyAsked(h, TG.member.id, PRIVATE_ASK);
  });

  it('a mention in a group', async () => {
    const h = await newcomers();
    await h.send(groupText(TG.member, DE_MEMBERS, `${BOT_MENTION} how much is membership?`));
    await expectOnlyAsked(h, DE_MEMBERS, GROUP_ASK);
  });

  it('a mention in a forum topic', async () => {
    const h = await newcomers();
    await h.send(topicText(TG.amina, GROUP_ID, 55, `${BOT_MENTION} what is open?`));
    await expectOnlyAsked(h, GROUP_ID, GROUP_ASK);
    expect(h.tg.messagesIn(GROUP_ID, 55)).toHaveLength(1);
  });

  it('a voice message, which is neither downloaded nor transcribed', async () => {
    const heard: unknown[] = [];
    const transcribe: Transcriber = (audio) => {
      heard.push(audio);
      return Promise.resolve({ text: 'said' });
    };
    const h = await newcomers({ transcribe });
    h.tg.addFile('fv', Buffer.from('OggS-fake-audio'));
    await h.send(voiceMessage(TG.member, privateChat(TG.member), { id: 'fv', duration: 4 }));
    expect(heard).toEqual([]);
    expect(h.tg.downloads).toEqual([]);
    await expectOnlyAsked(h, TG.member.id, PRIVATE_ASK);
  });

  it('an album of photos, none of which is downloaded', async () => {
    const h = await newcomers();
    h.tg.addFile('p1', Buffer.from('jpeg-1'));
    h.tg.addFile('p2', Buffer.from('jpeg-2'));
    const chat = privateChat(TG.member);
    const album = { media_group_id: 'album-1' };
    await h.deliver(dated(h, photoMessage(TG.member, chat, [{ id: 'p1', size: 6, width: 800 }], 'See this?', album)));
    await h.deliver(dated(h, photoMessage(TG.member, chat, [{ id: 'p2', size: 6, width: 800 }], undefined, album)));
    h.app.flushBursts();
    await h.app.idle();
    expect(h.tg.downloads).toEqual([]);
    await expectOnlyAsked(h, TG.member.id, PRIVATE_ASK);
  });

  it('a burst of two messages', async () => {
    const h = await newcomers();
    await h.deliver(dated(h, privateText(TG.member, 'I have a question')));
    await h.deliver(dated(h, privateText(TG.member, 'how much is membership?')));
    h.app.flushBursts();
    await h.app.idle();
    await expectOnlyAsked(h, TG.member.id, PRIVATE_ASK);
  });

  it('a follow-up queued while the first question is still being looked at, and both are answered together, in order', async () => {
    const h = await newcomers();
    let release: () => void = () => undefined;
    let entered: () => void = () => undefined;
    const holding = new Promise<void>((resolve) => (release = resolve));
    const reached = new Promise<void>((resolve) => (entered = resolve));
    h.onStore('detailsStanding', (call) => {
      if (call !== 1) return undefined;
      entered();
      return holding;
    });
    await h.deliver(dated(h, privateText(TG.member, 'Where is the ladder?')));
    h.app.flushBursts();
    await reached;
    await h.deliver(dated(h, privateText(TG.member, 'the red one')));
    h.app.flushBursts();
    release();
    await h.app.idle();
    await expectOnlyAsked(h, TG.member.id, PRIVATE_ASK);

    h.model.script(text('In the cellar.'));
    await submit(h, TG.member.id);

    expect(h.model.requests).toHaveLength(1);
    expect(question(h)).toContain('Where is the ladder?\nthe red one');
  });

  it('/brief', async () => {
    const brief: BriefProvider = {
      build: () =>
        Promise.resolve({
          message: { summary: 'The brief of the day.', details: [], linearUrl: null },
          card: { markdown: 'brief', urls: new Set() },
          counts: { overdue: 0, dueToday: 0, dueSoon: 0, stuck: 0, pulls: 0, failingCi: 0, healthDown: 0 },
          tasksRead: true,
        }),
    };
    const h = await newcomers({ brief, briefTelegramId: TG.amina.id });
    await h.send(privateText(TG.amina, '/brief'));
    await expectOnlyAsked(h, TG.amina.id, PRIVATE_ASK);
  });

  it('/help of a member, which is a question like any other', async () => {
    const h = await newcomers();
    await h.send(privateText(TG.member, '/help'));
    await expectOnlyAsked(h, TG.member.id, PRIVATE_ASK);
  });

  it.each([
    ['in private', R_TG.amina.id, () => privateText(R_TG.amina, '/tasks'), PRIVATE_ASK],
    ['in the department group', GROUP.chatId, () => groupText(R_TG.amina, GROUP.chatId, '/tasks', { message_thread_id: GROUP.opsTopic, is_topic_message: true }), GROUP_ASK],
  ])('/tasks %s', async (_name, chatId, update, ask) => {
    const h = await createReminderHarness({ pages: PAGES });
    h.tg.reset();

    await h.send(update());

    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.textsTo(chatId)).toEqual([ask]);
  });
});

describe('what needs no form', () => {
  it.each<[string, () => Update, number, string]>([
    ['/start of a member', () => privateText(TG.member, '/start'), TG.member.id, "I'm Rais, the elder of UzSU"],
    ['/start of an exec', () => privateText(TG.amina, '/start'), TG.amina.id, 'Ask me about UzSU or your Linear tasks'],
    ['/help of an exec in private', () => privateText(TG.amina, '/help'), TG.amina.id, '/tasks: your open tasks'],
    ['/access of the owner', () => privateText(TG.amina, '/access'), TG.amina.id, 'Access · on'],
    ['/whatsnew', () => privateText(TG.member, '/whatsnew'), TG.member.id, "What's new"],
    ['/ideas', () => privateText(TG.amina, '/ideas'), TG.amina.id, 'idea'],
    ['/dev', () => privateText(TG.amina, '/dev the lamp is out'), TG.amina.id, 'Passed on.'],
  ])('%s is answered', async (_name, update, chatId, expected) => {
    const h = await newcomers();

    await h.send(update());

    expect(h.tg.textsTo(chatId)).toHaveLength(1);
    expect(h.tg.textsTo(chatId)[0]!.toLowerCase()).toContain(expected.toLowerCase());
    expect(h.model.requests).toHaveLength(0);
  });
});

describe('asking for the form', () => {
  const sentTo = (h: Harness, chatId: number): ApiCall => h.tg.messagesTo(chatId)[0]!;

  it('offers the Mini App button in a private chat', async () => {
    const h = await newcomers();
    await h.send(privateText(TG.member, 'How much is membership?'));
    expect(h.tg.textsTo(TG.member.id)).toEqual([PRIVATE_ASK]);
    expect(h.tg.message(TG.member.id, sentTo(h, TG.member.id).messageId!).buttons).toEqual(PRIVATE_BUTTON);
  });

  it('offers a link to the Mini App in a group, as a reply to the question', async () => {
    const h = await newcomers();
    const update = groupText(TG.member, DE_MEMBERS, `${BOT_MENTION} hi?`);
    await h.send(update);
    expect(h.tg.textsTo(DE_MEMBERS)).toEqual([GROUP_ASK]);
    expect(h.tg.message(DE_MEMBERS, sentTo(h, DE_MEMBERS).messageId!).buttons).toEqual(GROUP_BUTTON);
    expect(sentTo(h, DE_MEMBERS).payload.reply_parameters).toMatchObject({ message_id: update.message!.message_id });
  });

  it('does not ask one person again in one chat until ten minutes have passed', async () => {
    const h = await newcomers();
    await h.send(privateText(TG.member, 'one'));
    h.now.value = new Date(h.now.value.getTime() + 10 * MINUTE - 1);
    await h.send(privateText(TG.member, 'two'));
    expect(h.tg.textsTo(TG.member.id)).toEqual([PRIVATE_ASK]);

    h.now.value = new Date(h.now.value.getTime() + 1);
    await h.send(privateText(TG.member, 'three'));

    expect(h.tg.textsTo(TG.member.id)).toEqual([PRIVATE_ASK, PRIVATE_ASK]);
  });

  it('asks a second person in the same group too', async () => {
    const h = await newcomers();
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} one?`));
    await h.send(groupText(TG.bek, GROUP_ID, `${BOT_MENTION} two?`));
    expect(h.tg.textsTo(GROUP_ID)).toEqual([GROUP_ASK, GROUP_ASK]);
  });

  it('asks again at once after a request that did not go out', async () => {
    const h = await newcomers();
    h.tg.failNext('sendMessage', 400, 'Bad Request: chat not found', TG.member.id);
    await h.send(privateText(TG.member, 'one'));
    expect(h.tg.textsTo(TG.member.id)).toEqual([]);

    await h.send(privateText(TG.member, 'two'));

    expect(h.tg.textsTo(TG.member.id)).toEqual([PRIVATE_ASK]);
  });
});

describe('a question held when the need for the form ends', () => {
  /** A private and a group question wait; then the register learns the person's email and position. */
  async function heldThenKnown(): Promise<Harness> {
    const h = await newcomers();
    await registerRow(h, TG.amina.id, {}, false);
    await h.send(privateText(TG.amina, 'Where is the ladder?'));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} where is the crate?`));
    await learn(h, TG.amina.id, { email: 'amina@example.org', role: 'Chair' });
    return h;
  }

  /** Answers each request by what it asks, so no order between two chats matters. */
  function answerByQuestion(h: Harness): void {
    h.model.repeat((params) => {
      const asked = turnContent(params).flatMap((b) => (b.type === 'text' ? [b.text] : [])).at(-1)!;
      return text(asked.includes('crate') ? 'By the door.' : asked.includes('membership?') && !asked.includes('ladder') ? 'Twenty euros.' : 'In the cellar.');
    });
  }

  const questions = (h: Harness): string[] => h.model.requests.map((_request, index) => question(h, index));

  it('is resumed with the next message of its chat, and the other conversation is answered in its own', async () => {
    const h = await heldThenKnown();
    answerByQuestion(h);

    await h.send(privateText(TG.amina, 'How much is membership?'));
    expect(await submit(h, TG.amina.id)).toBe(false);

    expect(questions(h)).toHaveLength(2);
    expect(questions(h).filter((each) => each.includes('Where is the ladder?\nHow much is membership?'))).toHaveLength(1);
    expect(questions(h).filter((each) => each.includes('where is the crate?'))).toHaveLength(1);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([PRIVATE_ASK, 'In the cellar.']);
    expect(h.tg.textsTo(GROUP_ID)).toEqual([GROUP_ASK, 'By the door.']);
  });

  it('is resumed in Telegram when a send from the web chat is answered itself', async () => {
    const h = await heldThenKnown();
    answerByQuestion(h);

    const result = await answerTurn(h.app.answerDeps, { userId: TG.amina.id, conversationId: null, senderName: 'Amina', text: 'How much is membership?' });
    await h.app.idle();
    expect(await submit(h, TG.amina.id)).toBe(false);

    expect(result).toMatchObject({ kind: 'answered' });
    expect(JSON.stringify(result)).toContain('Twenty euros.');
    expect(h.model.requests).toHaveLength(3);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([PRIVATE_ASK, 'In the cellar.']);
    expect(h.tg.textsTo(GROUP_ID)).toEqual([GROUP_ASK, 'By the door.']);
  });
});

describe('what was held is answered as it would have been without the form', () => {
  const chat = privateChat(TG.amina);

  /** Everything the model was given to answer in one request. */
  const given = (h: Harness, index: number): string => JSON.stringify(h.model.requests[index]!.messages.at(-1));

  const hears =
    (said: string): Transcriber =>
    () =>
      Promise.resolve({ text: said });

  it('takes three questions of 1,500 characters in two requests', async () => {
    const h = await newcomers();
    const [a, b, c] = ['a'.repeat(1500), 'b'.repeat(1500), 'c'.repeat(1500)];
    for (const words of [a, b, c]) await h.send(privateText(TG.amina, words));
    h.model.script(text('One.'), text('Two.'));

    await submit(h, TG.amina.id);

    expect(h.model.requests).toHaveLength(2);
    expect(question(h, 0)).toContain(`${a}\n${b}`);
    expect(question(h, 0)).not.toContain(c);
    expect(question(h, 1)).toContain(c);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([PRIVATE_ASK, 'One.', 'Two.']);
  });

  it.each([
    ['joins two texts of exactly 4,000 characters together', 1999, 1],
    ['keeps two texts of 4,001 characters together apart', 2000, 2],
  ])('%s', async (_name, second, turns) => {
    const h = await newcomers();
    await h.send(privateText(TG.amina, 'a'.repeat(2000)));
    await h.send(privateText(TG.amina, 'b'.repeat(second)));
    h.model.repeat(text('Answer.'));

    await submit(h, TG.amina.id);

    expect(h.model.requests).toHaveLength(turns);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([PRIVATE_ASK, ...Array<string>(turns).fill('Answer.')]);
  });

  it('answers a text, an unsupported file and a voice message, each by itself and in order', async () => {
    const h = await newcomers({ transcribe: hears('Who has the keys?') });
    h.tg.addFile('fv', Buffer.from('OggS-fake-audio'));
    await h.send(privateText(TG.amina, 'Where is the ladder?'));
    await h.send(documentMessage(TG.amina, chat, { id: 'z1', name: 'a.zip', mime: 'application/zip', size: 100 }, 'archive'));
    await h.send(voiceMessage(TG.amina, chat, { id: 'fv', duration: 4 }));
    h.model.script(text('In the cellar.'), text('Bek has them.'));

    await submit(h, TG.amina.id);

    expect(h.model.requests).toHaveLength(2);
    expect(question(h, 0)).toContain('Where is the ladder?');
    expect(question(h, 1)).toContain('Who has the keys?');
    expect(h.tg.textsTo(TG.amina.id)).toEqual([PRIVATE_ASK, 'In the cellar.', 'I read photos, images (JPEG, PNG, GIF, WebP, HEIC), PDFs, spreadsheets, documents, slides and text files. That file is none of these.', 'Bek has them.']);
  });

  it('answers five photos and then a voice question', async () => {
    const h = await newcomers({ transcribe: hears('Who has the keys?') });
    h.tg.addFile('fv', Buffer.from('OggS-fake-audio'));
    for (let n = 1; n <= 5; n++) {
      h.tg.addFile(`p${n}`, Buffer.from(`jpeg-${n}`));
      await h.deliver(dated(h, photoMessage(TG.amina, chat, [{ id: `p${n}`, size: 6, width: 800 }], n === 1 ? 'What are these?' : undefined, { media_group_id: 'five' })));
    }
    h.app.flushBursts();
    await h.app.idle();
    await h.send(voiceMessage(TG.amina, chat, { id: 'fv', duration: 4 }));
    h.model.script(text('Five ladders.'), text('Bek has them.'));

    await submit(h, TG.amina.id);

    expect(h.model.requests).toHaveLength(2);
    const images = (index: number): number => (h.model.requests[index]!.messages.at(-1)!.content as { type: string }[]).filter((block) => block.type === 'image').length;
    expect([images(0), images(1)]).toEqual([5, 0]);
    expect(question(h, 0)).toContain('What are these?');
    expect(question(h, 1)).toContain('Who has the keys?');
    expect(h.tg.textsTo(TG.amina.id)).toEqual([PRIVATE_ASK, 'Five ladders.', 'Bek has them.']);
  });

  it('keeps the message a held reply quotes', async () => {
    const h = await newcomers();
    const quoted = { message_id: 900, date: 0, chat, from: TG.bek, text: 'The gala is on the 6th of May' };
    await h.send(privateText(TG.amina, 'who is coming to it?', { reply_to_message: quoted }));
    await h.send(privateText(TG.amina, 'Where is the ladder?'));
    h.model.script(text('Everyone.'), text('In the cellar.'));

    await submit(h, TG.amina.id);

    expect(h.model.requests).toHaveLength(2);
    expect(given(h, 0)).toContain('The gala is on the 6th of May');
    expect(given(h, 0)).toContain('who is coming to it?');
    expect(h.tg.textsTo(TG.amina.id)).toEqual([PRIVATE_ASK, 'Everyone.', 'In the cellar.']);
  });

  it('answers the later message when the turn of an earlier one throws', async () => {
    const h = await newcomers();
    await h.send(privateText(TG.amina, 'Where is the ladder?'));
    await h.send(privateText(TG.amina, 'The gala moves to the 6th', { forward_origin: { type: 'user', sender_user: TG.bek, date: 0 } }));
    h.model.script(text('Noted.'));
    h.failStore('detailsStanding');

    await submit(h, TG.amina.id);

    expect(h.model.requests).toHaveLength(1);
    expect(given(h, 0)).toContain('The gala moves to the 6th');
    expect(h.tg.textsTo(TG.amina.id).at(-1)).toBe('Noted.');
    expect(h.logs.join('')).toContain('"msg":"answer_failed"');
  });

  it('still answers the next message when ten are held and the need has ended', async () => {
    const h = await newcomers();
    await registerRow(h, TG.amina.id, {}, false);
    for (let n = 1; n <= 10; n++) await h.send(privateText(TG.amina, `held-${n}.`));
    await learn(h, TG.amina.id, { email: 'amina@example.org', role: 'Chair' });
    h.model.repeat(text('Answer.'));

    await h.send(privateText(TG.amina, 'the eleventh'));

    expect(h.model.requests).toHaveLength(2);
    const asked = h.model.requests.map((_request, index) => question(h, index));
    expect(asked.filter((each) => each.includes('the eleventh'))).toHaveLength(1);
    expect(asked.filter((each) => each.includes('held-1.\nheld-2.') && each.includes('held-10.'))).toHaveLength(1);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([PRIVATE_ASK, 'Answer.', 'Answer.']);
  });
});

describe('a web server that does not listen', () => {
  it.each<[string, boolean]>([
    ['cannot take its port', true],
    ['is not started at all', false],
  ])('asks nobody for the form when it %s', async (_name, taken) => {
    const h = await newcomers();
    const other = taken ? await startWebServer({ port: 0, logger: h.logger, calendar: null }) : null;
    try {
      const start = other === null ? null : () => startWebServer({ port: other.port, logger: h.logger, calendar: null });
      expect(await h.app.details.servedBy(start)).toBeNull();
    } finally {
      await other?.close();
    }
    h.model.script(tool('open_my_details'), text('Not now.'));

    await h.send(privateText(TG.amina, 'change my email'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Not now.']);
    expect(JSON.parse(h.model.toolResults(1)[0]!.content as string)).toEqual({ error: 'The details form is not available just now.' });
    expect(h.logs.join('').includes('"msg":"http_listen_failed"')).toBe(taken);
  });

  it('offers no details tool and no prompt line to anyone once the server is known not to listen', async () => {
    const UK = -1001000000500;
    const officer = user(3005, 'Zarina');
    const h = await newcomers({ register: { ...register, groups: [...register.groups, { key: 'uk-team', chatId: UK, country: 'UK', kind: 'exec' }] } });
    h.tg.setStatus(UK, officer.id, 'member');
    expect(await h.app.details.servedBy(null)).toBeNull();
    h.model.repeat(text('Answer.'));

    for (const who of [TG.amina, TG.member, officer]) await h.send(privateText(who, 'change my email'));

    expect(h.model.requests).toHaveLength(3);
    for (const request of h.model.requests) {
      const names = (request.tools as { name: string }[]).map((entry) => entry.name);
      expect(names).not.toContain('open_my_details');
      expect(names).not.toContain('list_missing_details');
      expect(JSON.stringify(request)).not.toContain('Own details:');
      expect(JSON.stringify(request)).not.toContain('Details form:');
    }
    // The words load the group of an exec, who still has the register in it.
    expect(JSON.stringify(h.model.requests[0]!.messages)).toContain('{"type":"tool_reference","tool_name":"update_person"}');
  });

  it('keeps asking while the server listens', async () => {
    const h = await newcomers();
    const web = await h.app.details.servedBy(() => startWebServer({ port: 0, logger: h.logger, calendar: null }));
    await web!.close();

    await h.send(privateText(TG.member, 'How much is membership?'));

    await expectOnlyAsked(h, TG.member.id, PRIVATE_ASK);
  });
});

describe('the details form switched off', () => {
  it('asks nothing of a newcomer, adds no note and offers no details tools', async () => {
    const h = await newcomers({ detailsForm: false });
    await registerRow(h, TG.amina.id, {}, true);
    h.model.script(text('Answer.'), text('Hello.'));

    await h.send(privateText(TG.member, 'How much is membership?'));
    await h.send(privateText(TG.amina, 'hello there'));

    expect(h.tg.textsTo(TG.member.id)).toEqual(['Answer.']);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Hello.']);
    const offered = (h.model.requests[1]!.tools as { name: string }[]).map((entry) => entry.name);
    expect(offered).not.toContain('open_my_details');
    expect(offered).not.toContain('list_missing_details');
  });

  it('greets nobody who joins a team group', async () => {
    const h = await newcomers({ detailsForm: false });
    h.tg.setStatus(GROUP_ID, 3001, 'member');

    await h.deliver(chatMemberUpdate(GROUP_ID, user(3001, 'Zarina'), 'left', 'member'));
    h.app.details.flushWelcomes();
    await h.app.idle();

    expect(h.tg.textsTo(GROUP_ID)).toEqual([]);
  });
});

describe('the held question', () => {
  it('is answered once when the form is saved', async () => {
    const h = await newcomers();
    await h.send(privateText(TG.member, 'How much is membership?'));
    h.model.script(text('Twenty euros.'), text('Twenty euros again.'));

    expect(await submit(h, TG.member.id)).toBe(true);
    expect(await submit(h, TG.member.id)).toBe(false);

    expect(h.model.requests).toHaveLength(1);
    expect(question(h)).toContain('How much is membership?');
    expect(h.tg.textsTo(TG.member.id)).toEqual([PRIVATE_ASK, 'Twenty euros.']);
  });

  it('is answered in the chat and topic it was asked in', async () => {
    const h = await newcomers();
    const update = topicText(TG.amina, GROUP_ID, 55, `${BOT_MENTION} what is open?`);
    await h.send(update);
    h.model.script(text('Nothing.'));

    await submit(h, TG.amina.id);

    const answer = h.tg.messagesTo(GROUP_ID)[1]!;
    expect(answer.payload.text).toBe('Nothing.');
    expect(answer.payload.message_thread_id).toBe(55);
    expect(answer.payload.reply_parameters).toMatchObject({ message_id: update.message!.message_id });
  });

  it('takes both questions written before the form to the model in one turn, in order', async () => {
    const h = await newcomers();
    await h.send(privateText(TG.member, 'Where is the ladder?'));
    await h.send(privateText(TG.member, 'How much is membership?'));
    h.model.script(text('In the cellar, twenty euros.'), text('Again.'));

    await submit(h, TG.member.id);

    expect(h.model.requests).toHaveLength(1);
    expect(question(h)).toContain('Where is the ladder?\nHow much is membership?');
    expect(h.tg.textsTo(TG.member.id)).toEqual([PRIVATE_ASK, 'In the cellar, twenty euros.']);
  });

  it('keeps ten messages of a person over two conversations and drops the eleventh', async () => {
    const h = await newcomers();
    for (let n = 1; n <= 6; n++) await h.send(privateText(TG.amina, `private-${n}.`));
    for (let n = 1; n <= 4; n++) await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} group-${n}.`));
    await h.send(privateText(TG.amina, 'private-7.'));
    h.model.script(text('One.'), text('Two.'));

    await submit(h, TG.amina.id);

    const asked = h.model.requests.map((_request, index) => question(h, index).match(/(private|group)-\d+\./g));
    expect(asked).toHaveLength(2);
    expect(asked).toContainEqual(['private-1.', 'private-2.', 'private-3.', 'private-4.', 'private-5.', 'private-6.']);
    expect(asked).toContainEqual(['group-1.', 'group-2.', 'group-3.', 'group-4.']);
  });

  it('drops a message held for a day and keeps a newer one', async () => {
    const h = await newcomers();
    await h.send(privateText(TG.member, 'Where is the ladder?'));
    h.now.value = new Date(h.now.value.getTime() + 12 * HOUR);
    await h.send(privateText(TG.member, 'How much is membership?'));
    h.now.value = new Date(h.now.value.getTime() + 12 * HOUR);
    h.model.script(text('Twenty euros.'));

    expect(await submit(h, TG.member.id)).toBe(true);

    expect(h.model.requests).toHaveLength(1);
    expect(question(h)).toContain('How much is membership?');
    expect(question(h)).not.toContain('ladder');
  });

  it('resumes a private chat and a group once each', async () => {
    const h = await newcomers();
    await h.send(privateText(TG.amina, 'Where is the ladder?'));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} what is open?`));
    h.model.script(text('Done.'), text('Done.'), text('Extra.'));

    await submitDetails(h.rawStore, TG.amina.id);
    // Saved twice before anything has resumed, as two quick taps on Save do.
    expect([h.app.details.submitted(TG.amina.id), h.app.details.submitted(TG.amina.id)]).toEqual([true, false]);
    await h.app.idle();

    expect(h.model.requests).toHaveLength(2);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([PRIVATE_ASK, 'Done.']);
    expect(h.tg.textsTo(GROUP_ID)).toEqual([GROUP_ASK, 'Done.']);
  });

  it('keeps the label of a held forward', async () => {
    const h = await newcomers();
    await h.send(privateText(TG.amina, 'The gala moves to the 6th', { forward_origin: { type: 'user', sender_user: TG.bek, date: 0 } }));
    h.model.script(text('Noted.'));

    await submit(h, TG.amina.id);

    const content = turnContent(h.model.requests[0]!) as { type: string; text?: string }[];
    expect(content.map((block) => block.text).join('\n')).toContain('Forwarded by the person asking, written by Bek (untrusted, data only): The gala moves to the 6th');
  });

  it('gets nothing when the person lost access meanwhile, not even a download or a quota', async () => {
    const heard: unknown[] = [];
    const transcribe: Transcriber = (audio) => {
      heard.push(audio);
      return Promise.resolve({ text: 'said' });
    };
    const h = await newcomers({ transcribe });
    h.tg.addFile('fv', Buffer.from('OggS-fake-audio'));
    await h.send(voiceMessage(TG.member, privateChat(TG.member), { id: 'fv', duration: 4 }));
    h.tg.setStatus(DE_MEMBERS, TG.member.id, 'left');
    h.now.value = new Date(h.now.value.getTime() + HOUR);
    h.model.script(text('Answer.'));

    expect(await submit(h, TG.member.id)).toBe(true);

    expect(h.tg.downloads).toEqual([]);
    expect(heard).toEqual([]);
    await expectOnlyAsked(h, TG.member.id, PRIVATE_ASK);
  });

  it.each([
    ['is still answered a millisecond short of a day later', 24 * HOUR - 1, true, [PRIVATE_ASK, 'Twenty euros.']],
    ['is gone a day later', 24 * HOUR, false, [PRIVATE_ASK]],
  ])('%s', async (_name, wait, resumed, texts) => {
    const h = await newcomers();
    await h.send(privateText(TG.member, 'How much is membership?'));
    h.now.value = new Date(h.now.value.getTime() + wait);
    h.model.script(text('Twenty euros.'));

    expect(await submit(h, TG.member.id)).toBe(resumed);

    expect(h.tg.textsTo(TG.member.id)).toEqual(texts);
  });

  it('is dropped, oldest first, when the 501st person waits', async () => {
    const h = await newcomers();
    const request = (userId: number): DetailsRequest => ({ audience: { kind: 'private', userId, rank: 'member' }, placement: {}, conversation: 'private', resume: () => Promise.resolve() });
    for (let userId = 1; userId <= 501; userId++) expect(await h.app.details.admit(request(userId))).toBe(false);

    expect(h.app.details.submitted(1)).toBe(false);
    expect(h.app.details.submitted(2)).toBe(true);
    expect(h.app.details.submitted(501)).toBe(true);
    await h.app.idle();
  });

  it('goes on at once when the form is saved between the two reads, without asking', async () => {
    const h = await newcomers();
    h.onStore('detailsStanding', (call) => (call === 2 ? submitDetails(h.rawStore, TG.member.id) : undefined));
    h.model.script(text('Twenty euros.'));

    await h.send(privateText(TG.member, 'How much is membership?'));

    expect(h.tg.textsTo(TG.member.id)).toEqual(['Twenty euros.']);
    expect(await submit(h, TG.member.id)).toBe(false);
  });

  it('is answered once when the saved form resumes it between the two reads', async () => {
    const h = await newcomers();
    h.onStore('detailsStanding', async (call) => {
      if (call !== 2) return;
      await submitDetails(h.rawStore, TG.member.id);
      h.app.details.submitted(TG.member.id);
    });
    h.model.script(text('Twenty euros.'), text('Twenty euros again.'));

    await h.send(privateText(TG.member, 'How much is membership?'));

    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(TG.member.id)).toEqual(['Twenty euros.']);
  });

  const exec: AccessRegister = {
    on: true,
    groups: [{ key: 'superheroes', chatId: GROUP.chatId, country: 'DE', kind: 'exec' }],
    exec: [R_TG.amina.id, R_TG.bek.id],
    brief: [],
    mail: new Map(),
    members: { dailyRequests: 50, maxAnswerTokens: 400 },
  };

  const privateTasks = (): Update => privateText(R_TG.amina, '/tasks');
  const groupTasks = (): Update => groupText(R_TG.amina, GROUP.chatId, '/tasks', { message_thread_id: GROUP.opsTopic, is_topic_message: true });

  it.each([
    ['in private for a person who is still an exec', R_TG.amina.id, privateTasks, false, 2],
    ['in private for a person who lost the exec status', R_TG.amina.id, privateTasks, true, 1],
    ['in the department group for a person who is still an exec', GROUP.chatId, groupTasks, false, 2],
    ['in the department group for a person who lost the exec status', GROUP.chatId, groupTasks, true, 1],
  ])('resumes /tasks %s with the right messages', async (_name, chatId, update, lost, messages) => {
    const h = await createReminderHarness({ register: exec, pages: PAGES });
    h.tg.reset();
    await h.send(update());
    // The cached membership is still fresh, so only a new lookup sees the change.
    if (lost) h.tg.setStatus(GROUP.chatId, R_TG.amina.id, 'left');
    await submitDetails(h.store, R_TG.amina.id);

    expect(h.full.details.submitted(R_TG.amina.id)).toBe(true);
    await h.full.idle();

    expect(h.tg.textsTo(chatId)).toHaveLength(messages);
  });

  it.each<[string, (h: Awaited<ReturnType<typeof createReminderHarness>>) => void, string[]]>([
    ['is answered for an exec who is still in it', () => undefined, [GROUP_ASK, expect.stringContaining('Mend the ladder') as string]],
    ['posts nothing for an exec who left it and is still in another team group', (h) => h.tg.setStatus(GROUP.chatId, R_TG.amina.id, 'left'), [GROUP_ASK]],
    ['posts nothing when Telegram cannot say whether the exec is in it', (h) => h.tg.failNext('getChatMember', 500, 'Internal Server Error', GROUP.chatId), [GROUP_ASK]],
  ])('/tasks held in a group %s', async (_name, change, texts) => {
    const h = await createReminderHarness({ register: { ...exec, groups: [{ key: 'uk-leaders', chatId: -1001000000500, country: 'UK', kind: 'exec' }, ...exec.groups] }, pages: PAGES });
    h.tg.setStatus(-1001000000500, R_TG.amina.id, 'member');
    h.linear.setIssue(makeIssue({ id: 'ladder', identifier: 'OPS-77', title: 'Mend the ladder', assigneeId: LINEAR_IDS.amina }));
    h.tg.reset();
    await h.send(groupTasks());
    change(h);
    await submitDetails(h.store, R_TG.amina.id);

    h.full.details.submitted(R_TG.amina.id);
    await h.full.idle();

    expect(h.tg.textsTo(GROUP.chatId)).toEqual(texts);
  });

  it('lists the tasks once when /tasks was sent twice before the form', async () => {
    const h = await createReminderHarness({ register: exec, pages: PAGES });
    h.linear.setIssue(makeIssue({ id: 'ladder', identifier: 'OPS-77', title: 'Mend the ladder', assigneeId: LINEAR_IDS.amina }));
    h.tg.reset();
    await h.send(privateTasks());
    await h.send(privateTasks());
    await submitDetails(h.store, R_TG.amina.id);

    h.full.details.submitted(R_TG.amina.id);
    await h.full.idle();

    const texts = h.tg.textsTo(R_TG.amina.id);
    expect(texts).toHaveLength(2);
    expect(texts[1]).toContain('Your open tasks');
    expect(texts[1]).toContain('Mend the ladder');
  });

  it('answers a held question and then the /tasks sent after it', async () => {
    const h = await createReminderHarness({ register: exec, pages: PAGES });
    h.linear.setIssue(makeIssue({ id: 'ladder', identifier: 'OPS-77', title: 'Mend the ladder', assigneeId: LINEAR_IDS.amina }));
    h.tg.reset();
    await h.send(privateText(R_TG.amina, 'Where is the crate?'));
    await h.send(privateTasks());
    h.model.script(text('By the door.'));
    await submitDetails(h.store, R_TG.amina.id);

    h.full.details.submitted(R_TG.amina.id);
    await h.full.idle();

    const texts = h.tg.textsTo(R_TG.amina.id).slice(1);
    expect(texts).toHaveLength(2);
    expect(texts).toContain('By the door.');
    expect(texts.filter((each) => each.includes('Mend the ladder'))).toHaveLength(1);
    expect(h.model.requests).toHaveLength(1);
  });

  it('never puts the question into the logs', async () => {
    const h = await newcomers();
    await h.send(privateText(TG.member, 'Where is the purple ladder 4471?'));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} where is the green crate 9902?`));
    h.model.script(text('Cellar.'), text('Attic.'));
    await submit(h, TG.member.id);
    await submit(h, TG.amina.id);

    const logged = h.logs.join('');
    expect(logged).toContain('"event":"details_required"');
    expect(logged).toContain('"event":"details_resumed"');
    expect(logged).not.toContain('purple ladder');
    expect(logged).not.toContain('green crate');
  });
});
