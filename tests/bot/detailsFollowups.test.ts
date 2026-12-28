import Anthropic from '@anthropic-ai/sdk';
import type { Update } from 'grammy/types';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { answerTurn } from '../../src/bot/answerTurn';
import type { BriefProvider } from '../../src/brief/types';
import { CODE_BUSY_NOTICE, CODE_EMPTY_NOTICE, CODE_FAILED_NOTICE, CODE_LIMIT_NOTICE, CODE_WITHHELD_NOTICE, MAX_CODE_CALLS_PER_DAY } from '../../src/code/agent';
import { MemoryStore } from '../helpers/memoryStore';
import { message, text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, submitDetails, testPrisma, TG, usingPrisma, type Harness, type HarnessOptions } from '../helpers/harness';
import {
  BOT_MENTION,
  chatMemberUpdate,
  groupText,
  leftMemberMessage,
  newMembersMessage,
  privateText,
  user,
} from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});
afterEach(() => {
  vi.useRealTimers();
});

const DE_MEMBERS = -1001000000400;
const OTHER_TEAM = -1001000000401;
const PAGES = { origin: 'rais.example.org', shortName: 'rais_app' };
const DAY = 24 * 60 * 60 * 1000;
const QUIET = 10 * 1000;

const NOTES = [
  "We talk all the time and I still don't have your full details. Awkward. Fix that and I can send you meeting invites too.",
  "Small confession. I'm answering someone I barely know. Tell me who you are and I'll be even more useful.",
  "You know everything about me. I'm missing a few things about you.",
];
const FORM = 'https://rais.example.org/app/details';
const LINK = 'https://t.me/raisbobo_test_bot/rais_app?startapp=details';

/** TG.amina (owner) and TG.bek are execs; TG.member is a plain member of the members group. */
const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
    { key: 'uk-team', chatId: OTHER_TEAM, country: 'UK', kind: 'exec' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 100, maxAnswerTokens: 400 },
};

async function bot(options: HarnessOptions = {}): Promise<Harness> {
  const h = await createHarness({ register, pages: PAGES, newcomers: true, ...options });
  h.tg.setStatus(GROUP_ID, TG.member.id, 'left');
  h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
  return h;
}

/** A register entry; `knownBefore` marks it as one that existed when the form went live. */
async function registerRow(h: Harness, id: number, fields: { name?: string; email?: string; role?: string } = {}, knownBefore = true): Promise<void> {
  const row = await h.rawStore.insertRegisterPerson({ name: fields.name ?? `Person ${id}`, telegramId: id, source: 'card', now: h.now.value, ...fields });
  if (!knownBefore) return;
  if (h.rawStore instanceof MemoryStore) h.rawStore.beforeDetails.add(row!.id);
  else await testPrisma().registerPerson.update({ where: { id: row!.id }, data: { beforeDetails: true } });
}

/** Takes the email out of a register entry, so the person has something to tell again. */
async function forgetEmail(h: Harness, id: number): Promise<void> {
  if (h.rawStore instanceof MemoryStore) [...h.rawStore.register.values()].find((person) => person.telegramId === id)!.email = null;
  else await testPrisma().registerPerson.update({ where: { telegramId: BigInt(id) }, data: { email: null } });
}

const later = (h: Harness, ms: number): void => {
  h.now.value = new Date(h.now.value.getTime() + ms);
};

const buttonsOf = (h: Harness, chatId: number, index: number) => h.tg.message(chatId, h.tg.messagesTo(chatId)[index]!.messageId!).buttons;

describe('the note about missing details', () => {
  it('follows a delivered answer in private, with the Mini App button', async () => {
    const h = await bot();
    await registerRow(h, TG.member.id);
    h.model.script(text('Twenty euros.'));

    await h.send(privateText(TG.member, 'How much is membership?'));

    expect(h.tg.textsTo(TG.member.id)).toEqual(['Twenty euros.', NOTES[0]]);
    expect(buttonsOf(h, TG.member.id, 1)).toEqual([{ text: 'Complete your details', webApp: FORM }]);
  });

  it('follows a delivered answer in a group as a reply with a link', async () => {
    const h = await bot();
    await registerRow(h, TG.amina.id);
    h.model.script(text('Nothing.'));
    const update = groupText(TG.amina, GROUP_ID, `${BOT_MENTION} what is open?`);

    await h.send(update);

    expect(h.tg.textsTo(GROUP_ID)).toEqual(['Nothing.', NOTES[0]]);
    expect(buttonsOf(h, GROUP_ID, 1)).toEqual([{ text: 'Complete your details', url: LINK }]);
    expect(h.tg.messagesTo(GROUP_ID)[1]!.payload.reply_parameters).toMatchObject({ message_id: update.message!.message_id });
  });

  it('comes once in three days over all chats, then with the next text', async () => {
    const h = await bot();
    await registerRow(h, TG.amina.id);
    h.model.script(text('One.'), text('Two.'), text('Three.'), text('Four.'), text('Five.'));

    await h.send(privateText(TG.amina, 'one?'));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} two?`));
    later(h, 3 * DAY - 1);
    await h.send(privateText(TG.amina, 'three?'));
    later(h, 1);
    await h.send(privateText(TG.amina, 'four?'));
    later(h, 3 * DAY);
    await h.send(privateText(TG.amina, 'five?'));

    expect(h.tg.textsTo(GROUP_ID)).toEqual(['Two.']);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['One.', NOTES[0], 'Three.', 'Four.', NOTES[1], 'Five.', NOTES[2]]);
  });

  it.each<[string, (h: Harness) => void]>([
    ['the model refused', (h) => h.model.script(message([], 'refusal'))],
    ['the model failed', (h) => h.model.script(new Anthropic.APIConnectionError({ message: 'down' }))],
    ['the answer was cut off', (h) => h.model.script(message([], 'max_tokens'))],
    ['the answer did not go out', (h) => {
      h.model.script(text('Answer.'));
      h.tg.failNext('sendMessage', 400, 'Bad Request: chat not found', TG.member.id);
    }],
  ])('does not follow when %s', async (_name, arrange) => {
    const h = await bot();
    await registerRow(h, TG.member.id);
    arrange(h);

    await h.send(privateText(TG.member, 'How much is membership?'));

    expect(h.tg.textsTo(TG.member.id).filter((shown) => NOTES.includes(shown))).toEqual([]);
  });

  it('does not follow a fixed line', async () => {
    const h = await bot();
    await registerRow(h, TG.member.id);

    await h.send(privateText(TG.member, 'x'.repeat(5000)));

    expect(h.tg.textsTo(TG.member.id)).toHaveLength(1);
    expect(h.model.requests).toHaveLength(0);
  });

  it('does not follow the line about the daily limit', async () => {
    const h = await bot({ register: { ...register, members: { dailyRequests: 1, maxAnswerTokens: 400 } } });
    await registerRow(h, TG.member.id);
    await h.rawStore.takeMemberRequest(TG.member.id, '2026-11-08', 1);

    await h.send(privateText(TG.member, 'How much is membership?'));

    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.textsTo(TG.member.id)).toHaveLength(1);
    expect(h.tg.textsTo(TG.member.id)).not.toContain(NOTES[0]);
  });

  it.each(['/brief', '/tasks'])('does not follow a model answer to %s', async (command) => {
    const brief: BriefProvider = { build: () => Promise.reject(new Error('the asker is no recipient')) };
    const h = await bot({ brief, briefTelegramId: TG.bek.id, register: { ...register, brief: [TG.bek.id] } });
    await registerRow(h, TG.amina.id);
    h.model.script(text('All quiet.'));

    await h.send(privateText(TG.amina, command));

    expect(h.tg.textsTo(TG.amina.id)).toEqual(['All quiet.']);
  });

  const scanCode = (): HarnessOptions['code'] => ({
    source: {
      tree: () => Promise.resolve({ paths: ['src/scan.ts'], truncated: false }),
      read: () => Promise.resolve({ text: 'export function scan() {}', fromLine: 1, toLine: 1, totalLines: 1, truncated: false }),
      search: () => Promise.resolve({ hits: [], fallback: false }),
      recent: () => Promise.resolve([]),
    },
    repos: ['example-org/verifier-app'],
  });
  const askCode = tool('ask_code', { question: 'How does the scan work?' });

  it('follows a code answer that passes', async () => {
    const h = await bot({ code: scanCode() });
    await registerRow(h, TG.amina.id);
    h.model.script(askCode, text('The pass is checked at the door.'));

    await h.send(privateText(TG.amina, 'how does the scan work?'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual(['The pass is checked at the door.', NOTES[0]]);
  });

  it.each<[string, Anthropic.Message | Error, string]>([
    ['withheld', text('Like this:\n```\nexport function scan() {}\n```'), CODE_WITHHELD_NOTICE],
    ['failed', new Error('down'), CODE_FAILED_NOTICE],
    ['empty', text(''), CODE_EMPTY_NOTICE],
  ])('does not follow a code answer that is %s', async (_name, step, shown) => {
    const h = await bot({ code: scanCode() });
    await registerRow(h, TG.amina.id);
    h.model.script(askCode, step);

    await h.send(privateText(TG.amina, 'how does the scan work?'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual([shown]);
  });

  it('does not follow the line about the day limit of code questions', async () => {
    const h = await bot({ code: scanCode() });
    await registerRow(h, TG.amina.id, { email: 'amina@example.org', role: 'Chair' });
    for (let question = 0; question < MAX_CODE_CALLS_PER_DAY; question++) {
      h.model.script(askCode, text('Answer.'));
      await h.send(privateText(TG.amina, `code question ${question}?`));
      later(h, 5 * 60 * 1000);
    }
    await forgetEmail(h, TG.amina.id);
    h.model.script(askCode);
    const before = h.tg.textsTo(TG.amina.id).length;

    await h.send(privateText(TG.amina, 'one more code question?'));

    expect(h.tg.textsTo(TG.amina.id).slice(before)).toEqual([CODE_LIMIT_NOTICE]);
  });

  it('does not follow the line about a code question that is already running', async () => {
    const h = await bot({ code: scanCode() });
    await registerRow(h, TG.amina.id);
    let release = (): void => {};
    const slow = new Promise<Anthropic.Message>((resolve) => {
      release = () => resolve(text('The pass is checked at the door.'));
    });
    h.model.script(askCode, () => slow, askCode);

    await h.deliver(privateText(TG.amina, 'how does the scan work?'));
    h.app.flushBursts();
    await vi.waitFor(() => expect(h.model.requests).toHaveLength(2));
    await h.deliver(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} and the passes?`));
    h.app.flushBursts();
    await vi.waitFor(() => expect(h.tg.textsTo(GROUP_ID)).toEqual([CODE_BUSY_NOTICE]));
    release();
    await h.app.idle();

    expect(h.tg.textsTo(GROUP_ID)).toEqual([CODE_BUSY_NOTICE]);
  });

  it('does not follow a web chat answer', async () => {
    const h = await bot();
    await registerRow(h, TG.member.id);
    h.model.script(text('Twenty euros.'));

    const result = await answerTurn(h.app.answerDeps, { userId: TG.member.id, conversationId: null, senderName: 'Member', text: 'How much is membership?' });
    await h.app.idle();

    expect(result.kind).toBe('answered');
    expect(h.tg.textsTo(TG.member.id)).toEqual([]);
  });

  it('leaves the answer alone when its claim fails, and says so in the log', async () => {
    const h = await bot();
    await registerRow(h, TG.member.id);
    h.failStore('claimDetailsNote');
    h.model.script(text('Twenty euros.'));

    await h.send(privateText(TG.member, 'How much is membership?'));

    expect(h.tg.textsTo(TG.member.id)).toEqual(['Twenty euros.']);
    expect(h.logs.join('')).toContain('"msg":"details_note_failed"');
  });

  it('leaves the answer alone when the note cannot be sent, and says so in the log', async () => {
    const h = await bot();
    await registerRow(h, TG.member.id);
    h.onStore('claimDetailsNote', () => h.tg.failNext('sendMessage', 400, 'Bad Request: chat not found', TG.member.id));
    h.model.script(text('Twenty euros.'));

    await h.send(privateText(TG.member, 'How much is membership?'));

    expect(h.tg.textsTo(TG.member.id)).toEqual(['Twenty euros.']);
    expect(h.logs.join('')).toContain('"event":"details_note","state":"failed"');
  });
});

/** A team member nobody has asked anything yet, standing in the exec group. */
function newcomer(h: Harness, id: number, firstName: string, chatId = GROUP_ID) {
  h.tg.setStatus(chatId, id, 'member');
  return user(id, firstName);
}

/** Lets the greeting's quiet period pass and waits for it. */
async function quiet(h: Harness, ms = QUIET): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await h.app.idle();
}

async function arrive(h: Harness, ...updates: Update[]): Promise<void> {
  for (const update of updates) await h.deliver(update);
}

async function greeting(options: HarnessOptions = {}): Promise<Harness> {
  const h = await bot(options);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  return h;
}

describe('the request for a position', () => {
  const POSITION = 'Add your position so it can be confirmed.';
  /** A form from before it asked for a position to confirm. */
  const oldForm = (h: Harness, id: number): Promise<void> => h.rawStore.saveMemberDetails({ telegramId: id, fullName: `Person ${id}`, email: `person${id}@example.org`, position: 'Helper', now: h.now.value });

  it('follows the next answer to a person with a stored form once, over all chats and for good', async () => {
    const h = await bot();
    await oldForm(h, TG.bek.id);
    h.model.script(text('One.'), text('Two.'), text('Three.'));

    await h.send(privateText(TG.bek, 'one?'));
    await h.send(groupText(TG.bek, GROUP_ID, `${BOT_MENTION} two?`));
    later(h, 30 * DAY);
    await h.send(privateText(TG.bek, 'three?'));

    // The question was answered at once: a stored form holds nothing back.
    expect(h.tg.textsTo(TG.bek.id)).toEqual(['One.', POSITION, 'Three.']);
    expect(buttonsOf(h, TG.bek.id, 1)).toEqual([{ text: 'Add your position', webApp: FORM }]);
    expect(h.tg.textsTo(GROUP_ID)).toEqual(['Two.']);
  });

  it('is a link in a group', async () => {
    const h = await bot();
    await oldForm(h, TG.bek.id);
    h.model.script(text('One.'));
    await h.send(groupText(TG.bek, GROUP_ID, `${BOT_MENTION} one?`));
    expect(h.tg.textsTo(GROUP_ID)).toEqual(['One.', POSITION]);
    expect(buttonsOf(h, GROUP_ID, 1)).toEqual([{ text: 'Add your position', url: LINK }]);
  });

  it('goes neither to the owner nor to somebody who claimed one', async () => {
    const h = await bot();
    await oldForm(h, TG.amina.id);
    await h.app.positionService.sent(TG.bek.id, { fullName: 'Bek', email: 'bek@example.org', position: 'IT officer', username: null }, { country: 'DE', team: 'it', rank: 'officer', title: null });
    await h.app.idle();
    h.model.script(text('One.'), text('Two.'));
    await h.send(privateText(TG.amina, 'one?'));
    await h.send(privateText(TG.bek, 'two?'));
    // The first message to the owner is the card about the claim.
    expect(h.tg.textsTo(TG.amina.id).slice(1)).toEqual(['One.']);
    expect(h.tg.textsTo(TG.bek.id)).toEqual(['Two.']);
  });
});

describe('the welcome of newcomers', () => {
  const join = (who: ReturnType<typeof user>, chatId = GROUP_ID): Update => chatMemberUpdate(chatId, who, 'left', 'member');

  it('greets a person who joined a team group once the joins are quiet, with the link', async () => {
    const h = await greeting();
    await arrive(h, join(newcomer(h, 3001, 'Zarina')));

    await quiet(h, QUIET - 1);
    expect(h.tg.textsTo(GROUP_ID)).toEqual([]);
    await quiet(h, 1);

    expect(h.tg.textsTo(GROUP_ID)).toEqual(['Welcome, Zarina, tell us who you are.']);
    expect(buttonsOf(h, GROUP_ID, 0)).toEqual([{ text: 'Add your details', url: LINK }]);
  });

  it('names a join that Telegram reports twice once, also after the greeting went out', async () => {
    const h = await greeting();
    const who = newcomer(h, 3001, 'Zarina');
    await arrive(h, join(who), newMembersMessage(GROUP_ID, [who]));
    await quiet(h);
    await arrive(h, newMembersMessage(GROUP_ID, [who]));
    await quiet(h);

    expect(h.tg.textsTo(GROUP_ID)).toEqual(['Welcome, Zarina, tell us who you are.']);
  });

  it('puts several joins into one message, and each further join starts the quiet period again', async () => {
    const h = await greeting();
    await arrive(h, join(newcomer(h, 3001, 'Zarina')));
    await quiet(h, QUIET - 1);
    await arrive(h, join(newcomer(h, 3002, 'Timur')));
    await quiet(h, QUIET - 1);
    expect(h.tg.textsTo(GROUP_ID)).toEqual([]);
    await arrive(h, newMembersMessage(GROUP_ID, [newcomer(h, 3003, 'Lola')]));
    await quiet(h);

    expect(h.tg.textsTo(GROUP_ID)).toEqual(['Welcome, Zarina, Timur and Lola, tell us who you are.']);
  });

  it('greets a person who left and joined again', async () => {
    const h = await greeting();
    const who = newcomer(h, 3001, 'Zarina');
    await arrive(h, join(who));
    await quiet(h);
    await arrive(h, leftMemberMessage(GROUP_ID, who), join(who));
    await quiet(h);

    expect(h.tg.textsTo(GROUP_ID)).toHaveLength(2);
  });

  it('cleans a first name before it enters the message', async () => {
    const h = await greeting();
    await arrive(h, join(newcomer(h, 3001, '<b>@Zarina\u202E</b>')));

    await quiet(h);

    expect(h.tg.messagesTo(GROUP_ID)[0]!.payload.text).toBe('Welcome, &lt;b&gt; Zarina &lt;/b&gt;, tell us who you are.');
  });

  it.each<[string, (h: Harness) => Promise<Update[]>]>([
    ['joins a members group', (h) => Promise.resolve([join(newcomer(h, 3001, 'Zarina', DE_MEMBERS), DE_MEMBERS)])],
    ['is a bot', (h) => Promise.resolve([join({ ...newcomer(h, 3001, 'Helper'), is_bot: true })])],
    ['left again before the greeting', (h) => {
      const who = newcomer(h, 3001, 'Zarina');
      return Promise.resolve([join(who), leftMemberMessage(GROUP_ID, who)]);
    }],
    ['submitted the form', async (h) => {
      await submitDetails(h.rawStore, 3001);
      return [join(newcomer(h, 3001, 'Zarina'))];
    }],
    ['is known with everything', async (h) => {
      await registerRow(h, 3001, { email: 'z@example.org', role: 'Helper' });
      return [join(newcomer(h, 3001, 'Zarina'))];
    }],
    ['only writes, as present members do after a restart', (h) => {
      newcomer(h, 3001, 'Zarina');
      return Promise.resolve([groupText(user(3001, 'Zarina'), GROUP_ID, 'hello all')]);
    }],
  ])('does not greet a person who %s', async (_name, updates) => {
    const h = await greeting();
    await arrive(h, ...(await updates(h)));

    await quiet(h);

    expect(h.tg.textsTo(GROUP_ID)).toEqual([]);
    expect(h.tg.textsTo(DE_MEMBERS)).toEqual([]);
  });

  it('leaves a person without a tier by the time of the greeting out of it', async () => {
    const h = await greeting();
    const gone = newcomer(h, 3002, 'Timur');
    await arrive(h, join(newcomer(h, 3001, 'Zarina')), join(gone));
    h.tg.setStatus(GROUP_ID, gone.id, 'left');

    await quiet(h);

    expect(h.tg.textsTo(GROUP_ID)).toEqual(['Welcome, Zarina, tell us who you are.']);
  });

  it('greets a person who is still waiting when the bot shuts down', async () => {
    const h = await greeting();
    await arrive(h, join(newcomer(h, 3001, 'Zarina')));

    await h.app.shutdown();

    expect(h.tg.textsTo(GROUP_ID)).toEqual(['Welcome, Zarina, tell us who you are.']);
  });

  it.each([
    ['leaves out a person asked for details in this chat less than ten minutes ago', 10 * 60 * 1000 - 1, [] as string[]],
    ['greets a person asked for details in this chat ten minutes ago', 10 * 60 * 1000, ['Welcome, Zarina, tell us who you are.']],
  ])('%s', async (_name, wait, greetings) => {
    const h = await greeting();
    const who = newcomer(h, 3001, 'Zarina');
    await h.send(groupText(who, GROUP_ID, `${BOT_MENTION} hi?`));
    const asked = h.now.value.getTime();
    await arrive(h, join(who));
    h.now.value = new Date(asked + wait);

    await quiet(h);

    expect(h.tg.textsTo(GROUP_ID).slice(1)).toEqual(greetings);
  });

  it('does not ask a greeted person for the form again for ten minutes', async () => {
    const h = await greeting();
    const who = newcomer(h, 3001, 'Zarina');
    await arrive(h, join(who));
    await quiet(h);
    later(h, 10 * 60 * 1000 - 1);
    await h.send(groupText(who, GROUP_ID, `${BOT_MENTION} hi?`));
    expect(h.tg.textsTo(GROUP_ID)).toEqual(['Welcome, Zarina, tell us who you are.']);
    later(h, 1);

    await h.send(groupText(who, GROUP_ID, `${BOT_MENTION} hi again?`));

    expect(h.tg.textsTo(GROUP_ID)).toEqual(['Welcome, Zarina, tell us who you are.', "Add your details first and I'll answer."]);
  });

  it('asks for the form at once after a greeting that failed to send', async () => {
    const h = await greeting();
    const who = newcomer(h, 3001, 'Zarina');
    h.tg.failNext('sendMessage', 400, 'Bad Request: chat not found', GROUP_ID);
    await arrive(h, join(who));
    await quiet(h);
    expect(h.tg.textsTo(GROUP_ID)).toEqual([]);

    await h.send(groupText(who, GROUP_ID, `${BOT_MENTION} hi?`));

    expect(h.tg.textsTo(GROUP_ID)).toEqual(["Add your details first and I'll answer."]);
  });

  it('greets nobody while the form is off', async () => {
    const h = await greeting({ pages: { origin: 'rais.example.org' } });
    await arrive(h, join(newcomer(h, 3001, 'Zarina')));

    await quiet(h);

    expect(h.tg.textsTo(GROUP_ID)).toEqual([]);
  });
});

/** The names of the tools offered in the first model request. */
const offered = (h: Harness): string[] => (h.model.requests[0]!.tools as { name: string }[]).map((entry) => entry.name);
const systemText = (h: Harness): string => JSON.stringify(h.model.requests[0]!.system);
const result = (h: Harness): string => h.model.toolResults(1)[0]!.content as string;

/** Everyone of the TG accounts submitted the form, so the tools are reached. */
async function known(options: HarnessOptions = {}): Promise<Harness> {
  const h = await bot(options);
  for (const who of [TG.amina, TG.bek, TG.member]) await submitDetails(h.rawStore, who.id);
  return h;
}

describe('open_my_details', () => {
  it('posts the button to the asker in private', async () => {
    const h = await known();
    h.model.script(tool('open_my_details'), text('There you go.'));

    await h.send(privateText(TG.member, 'I want to change my email'));

    expect(h.tg.textsTo(TG.member.id)).toEqual(['Here are your details.', 'There you go.']);
    expect(buttonsOf(h, TG.member.id, 0)).toEqual([{ text: 'Your details', webApp: FORM }]);
  });

  it('posts the link in the group it was asked in', async () => {
    const h = await known();
    h.model.script(tool('open_my_details'), text('There you go.'));

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} change my position`));

    expect(h.tg.textsTo(GROUP_ID)[0]).toBe('Here are your details.');
    expect(buttonsOf(h, GROUP_ID, 0)).toEqual([{ text: 'Your details', url: LINK }]);
  });

  it('is not followed by the note about missing details in the same turn', async () => {
    const h = await bot();
    await registerRow(h, TG.member.id);
    h.model.script(tool('open_my_details'), text('There you go.'));

    await h.send(privateText(TG.member, 'I want to change my email'));

    expect(h.tg.textsTo(TG.member.id)).toEqual(['Here are your details.', 'There you go.']);
  });

  it.each([
    ['an exec', TG.amina, true],
    ['a member', TG.member, false],
  ])('is offered to %s with its prompt line, and the list of missing details to execs only', async (_name, who, exec) => {
    const h = await known();
    h.model.script(tool('load_tools', { group: 'details' }), text('Hello.'));

    await h.send(privateText(who, 'hello there'));

    expect(offered(h)).toContain('open_my_details');
    expect(offered(h).includes('list_missing_details')).toBe(exec);
    expect(systemText(h)).toContain('Own details: never ask the person to type their own name, email or position in the chat.');
    expect(systemText(h)).not.toContain('open_my_details');
    expect(JSON.stringify(h.model.requests[1]!.messages.at(-1))).toContain('call open_my_details');
    expect(JSON.stringify(h.model.requests[1]).includes('update_person')).toBe(exec);
  });

  it('is neither offered nor run while the form is off', async () => {
    const h = await known({ pages: { origin: 'rais.example.org' } });
    h.model.script(tool('open_my_details'), text('Not now.'));

    await h.send(privateText(TG.amina, 'change my email'));

    expect(offered(h)).not.toContain('open_my_details');
    expect(offered(h)).not.toContain('list_missing_details');
    expect(JSON.stringify(h.model.requests[0])).toContain('{"type":"tool_reference","tool_name":"update_person"}');
    expect(JSON.stringify(h.model.requests[0])).not.toContain('open_my_details');
    expect(JSON.parse(result(h))).toEqual({ error: 'The details form is not available just now.' });
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Not now.']);
  });
});

describe('list_missing_details', () => {
  /** Puts people into a group as the tracker records them. */
  async function seen(h: Harness, chatId: number, ...ids: number[]): Promise<void> {
    for (const telegramId of ids) {
      await h.rawStore.recordGroupMembership({ chatId, telegramId, status: 'member', source: 'join', at: h.now.value, profile: { firstName: `P${telegramId}` }, allowNewPerson: false });
    }
  }

  async function team(h: Harness): Promise<void> {
    await registerRow(h, 3001, { name: 'Zarina Aliyeva', email: 'zarina@example.org', role: 'Helper' }, false);
    await registerRow(h, 3002, { name: 'Timur Rashidov' }, false);
    await registerRow(h, 3003, { name: 'Lola Karimova' }, false);
    await submitDetails(h.rawStore, 3003);
    await seen(h, GROUP_ID, TG.amina.id, 3001, 3002, 3003, 3004);
    await seen(h, OTHER_TEAM, 3002);
  }

  async function ask(h: Harness, update: Update, input: unknown = {}): Promise<string> {
    h.model.script(tool('list_missing_details', input), text('Done.'));
    await h.send(update);
    return result(h);
  }

  it('names who in this group has no form, without emails, and counts the unnamed', async () => {
    const h = await known();
    await team(h);

    const shown = await ask(h, groupText(TG.amina, GROUP_ID, `${BOT_MENTION} who has no details here?`), { chat: 'this' });

    expect(JSON.parse(shown)).toEqual({
      groups: [{ chat: 'Superheroes', missing: ['Timur Rashidov', 'Zarina Aliyeva'], not_in_register: 1 }],
    });
    expect(shown).not.toContain('@');
  });

  it('covers every group the asker is in now, and no group they are not in', async () => {
    const h = await known();
    await team(h);
    await seen(h, OTHER_TEAM, TG.amina.id);
    h.tg.setStatus(OTHER_TEAM, TG.amina.id, 'left');

    const shown = await ask(h, privateText(TG.amina, 'who has no details?'));

    expect((JSON.parse(shown) as { groups: { missing: string[] }[] }).groups.map((group) => group.missing)).toEqual([['Timur Rashidov', 'Zarina Aliyeva']]);
  });

  it.each<[string, (said: string) => Update, string[][]]>([
    ['in a group for that group alone', (said) => groupText(TG.amina, OTHER_TEAM, `${BOT_MENTION} ${said}`), [['Timur Rashidov']]],
    ['in a private chat for every group of the asker', (said) => privateText(TG.amina, said), [['Timur Rashidov', 'Zarina Aliyeva'], ['Timur Rashidov']]],
  ])('answers %s when none is named', async (_name, update, missing) => {
    const h = await known();
    await team(h);
    await seen(h, OTHER_TEAM, TG.amina.id);
    h.tg.setStatus(OTHER_TEAM, TG.amina.id, 'member');

    const shown = await ask(h, update('who has no details?'));

    expect((JSON.parse(shown) as { groups: { missing: string[] }[] }).groups.map((group) => group.missing)).toEqual(missing);
  });

  it.each<[string, boolean]>([
    ['was never seen in', false],
    ['has since left', true],
  ])('refuses a group the asker %s', async (_name, stored) => {
    const h = await known();
    await team(h);
    await h.send(groupText(TG.bek, OTHER_TEAM, 'good morning', { chat: { id: OTHER_TEAM, type: 'supergroup', title: 'Night Watch' } }));
    if (stored) await seen(h, OTHER_TEAM, TG.amina.id);
    h.tg.setStatus(OTHER_TEAM, TG.amina.id, 'left');

    const shown = await ask(h, privateText(TG.amina, 'who has no details there?'), { chat: 'Night Watch' });

    expect(JSON.parse(shown)).toEqual({ error: '"Night Watch" is not a chat this person is in.' });
  });

  it('shows nothing to an exec who lost the status while the model worked', async () => {
    const h = await known();
    await team(h);
    h.model.script(() => {
      h.tg.setStatus(GROUP_ID, TG.amina.id, 'left');
      return tool('list_missing_details');
    }, text('Timur has no details.'));

    await h.send(privateText(TG.amina, 'who has no details?'));

    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([]);
  });

  it('is refused to a member who asks for it anyway', async () => {
    const h = await known();
    await team(h);

    const shown = await ask(h, privateText(TG.member, 'who has no details?'));

    expect(shown).not.toContain('Timur');
    expect(h.logs.join('')).toContain('"event":"member_tool_refused"');
  });

  it('keeps names out of the logs', async () => {
    const h = await known();
    await team(h);

    await ask(h, privateText(TG.amina, 'who has no details?'));

    expect(h.logs.join('')).not.toContain('Timur');
    expect(h.logs.join('')).not.toContain('Zarina');
  });
});
