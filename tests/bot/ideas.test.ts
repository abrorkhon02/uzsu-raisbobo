import { Writable } from 'node:stream';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { runIdeasDigestTick, ideaCopy } from '../../src/ideas';
import { createLogger } from '../../src/logger';
import { toast } from '../../src/copy';
import { IDEA_PROMPT } from '../../src/model/prompt';
import { escapeHtml, visibleLength } from '../../src/text';
import { createHarness, GROUP_ID, makeStore, START_TIME, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { text, tool } from '../helpers/fakeModel';
import { callback, privateText, user } from '../helpers/telegram';
import type { Update } from 'grammy/types';
import type { Store } from '../../src/store/types';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const MEMBERS = -1001000000300;
const OWNER = TG.amina;
const OTHER_MEMBER = user(8002, 'Other', 'other_member');
const OFFICER = user(8003, 'Officer', 'officer_one');
const OTHER_OFFICER = user(8004, 'Second', 'officer_two');
const DO_IT = 'Send';
const CANCEL = 'Not now';

const REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: { telegramId: TG.amina.id, name: 'Amina' } as never,
  members: { dailyRequests: 100, maxAnswerTokens: 400 },
};

const TITLE = 'Weekly digest of open tasks';
const SUMMARY = 'Post a short list of every open task on Monday morning.';

let h: Harness;
beforeEach(async () => {
  h = await createHarness({ register: REGISTER, ideasOwner: OWNER.id });
  h.tg.setStatus(GROUP_ID, TG.member.id, 'left');
  h.tg.setStatus(MEMBERS, TG.member.id, 'member');
  h.tg.setStatus(MEMBERS, OTHER_MEMBER.id, 'member');
});

type Who = typeof TG.amina;

/** `who` asks in a private chat and the model proposes one idea. Returns the tool result. */
async function propose(who: Who, title = TITLE, summary = SUMMARY) {
  h.model.script(tool('propose_idea', { title, summary }), text('Offered.'));
  await h.send(privateText(who, 'please add a weekly digest'));
  return h.model.toolResults(h.model.requests.length - 1)[0]!;
}

async function ideas(status?: 'new' | 'taken' | 'skipped') {
  return h.rawStore.listIdeas({ ...(status === undefined ? {} : { status }), limit: 50 });
}

async function seed(store: Store, title: string, minutesAgo: number, askerId = TG.member.id, summary = `${title} summary`, kind: 'idea' | 'fault' | 'report' = 'idea') {
  return store.createIdea({ createdAt: new Date(START_TIME.getTime() - minutesAgo * 60_000), askerId, chatId: askerId, tier: 'member', kind, title, summary });
}

describe('the idea card', () => {
  it('stores one idea with status new when the asker presses the send button', async () => {
    await propose(OWNER);
    const card = h.tg.cardsIn(OWNER.id).at(-1)!;
    expect(card.text).toContain('Send this idea to the developer?');

    await h.press(OWNER, card, DO_IT);

    const stored = await ideas();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ title: TITLE, summary: SUMMARY, status: 'new', askerId: OWNER.id, tier: 'exec', notifiedAt: null });
    expect(h.tg.message(card.chatId, card.messageId).text).toContain('Idea sent to the developer.');
  });

  it.each([
    ['fault', 'Send this fault to the developer?', 'Fault sent to the developer.'],
    ['report', 'Send this report to the developer?', 'Report sent to the developer.'],
  ])('names a %s on the card, stores its kind and says what was sent', async (kind, header, sentLine) => {
    h.model.script(tool('propose_idea', { kind, title: TITLE, summary: SUMMARY }), text('Offered.'));
    await h.send(privateText(OWNER, 'send this to the developer'));
    const card = h.tg.cardsIn(OWNER.id).at(-1)!;
    expect(card.text).toContain(header);

    await h.press(OWNER, card, DO_IT);

    expect((await ideas()).map((idea) => idea.kind)).toEqual([kind]);
    expect(h.tg.message(card.chatId, card.messageId).text).toContain(sentLine);
  });

  /** Everything the chat shows of a turn that put the card up and then wrote `words`. */
  async function beside(words: string): Promise<string> {
    h.model.script(tool('propose_idea', { kind: 'report', title: TITLE, summary: SUMMARY }), text(words));
    await h.send(privateText(TG.member, 'send the summary of this situation to the dev'));
    return h.tg.messagesTo(TG.member.id).map((call) => h.tg.message(TG.member.id, call.messageId!).text).join('\n');
  }

  it.each([
    'Not done: sending the summary to the developer, since I have no way to reach them directly.',
    'Не сделано.\nNot done: отправить это разработчику, у меня нет способа связаться с ним.',
  ])('never says beside the card that sending to the developer was not done', async (words) => {
    const shown = await beside(words);

    expect(shown).toContain('Send this report to the developer?');
    expect(shown).not.toContain('Not done');
  });

  it.each([
    "Not done: I can't send it to the person who looks after it.",
    'Not done: не могу отправить это человеку, который за это отвечает.',
    'Not done: buni mas’ul odamga yubora olmayman.',
    'Not done: I cannot reach or tell the developer.',
    'Not done: sending the title and the summary to the developer.',
  ])('drops the line however it names the sending: %s', async (words) => {
    expect(await beside(words)).not.toContain('Not done');
  });

  it.each([
    'Not done: booking a train, no tool of mine does that.',
    "Not done: I can't open the Dev board.",
    "Not done: I can't send Bek the file.",
    'Not done: the calendar of the developer is closed to me.',
    'Not done: sending it to the developer and booking the train.',
    'Not done: booking the train; sending it to the developer.',
    'Not done: отправить это разработчику и забронировать поезд.',
  ])('keeps a line that tells of something else undone: %s', async (words) => {
    expect(await beside(words)).toContain(words);
  });

  it('drops the line also from the earlier answer that goes out when the call after the card fails', async () => {
    h.model.script(
      text('Press the confirmation card.\nNot done: I cannot reach the developer.'),
      tool('propose_idea', { kind: 'report', title: TITLE, summary: SUMMARY }),
      new Error('model down'),
    );

    await h.send(privateText(TG.member, 'send the summary of this situation to the dev'));

    const shown = h.tg.messagesTo(TG.member.id).map((call) => h.tg.message(TG.member.id, call.messageId!).text);
    expect(shown.join('\n')).toContain('Send this report to the developer?');
    expect(shown.at(-1)).toBe('Press the confirmation card.');
  });

  it('stores nothing when the asker declines', async () => {
    await propose(OWNER);
    const card = h.tg.cardsIn(OWNER.id).at(-1)!;

    await h.press(OWNER, card, CANCEL);

    expect(await ideas()).toEqual([]);
    expect(h.tg.message(card.chatId, card.messageId).text).toContain('Cancelled.');
  });

  it('puts a card up for every request, however many a person has made that day', async () => {
    for (let i = 1; i <= 5; i += 1) expect((await propose(TG.member, `Idea ${i}`)).is_error).not.toBe(true);

    expect(h.tg.cardsIn(TG.member.id)).toHaveLength(5);
  });

  it('puts up one card for one request, also when the model proposes a second one', async () => {
    h.model.script(tool('propose_idea', { title: TITLE, summary: SUMMARY }), tool('propose_idea', { title: 'Book a train', summary: 'I want to book a train here.' }), text('Offered.'));

    await h.send(privateText(TG.member, 'please add a weekly digest and train booking'));

    expect(h.tg.cardsIn(TG.member.id)).toHaveLength(1);
    expect(h.model.toolResults(2).map((result) => result.is_error)).toEqual([true]);
  });

  it('lets the member who was offered the card press it, and nobody else', async () => {
    await propose(TG.member);
    const card = h.tg.cardsIn(TG.member.id).at(-1)!;
    const data = card.buttons.find((b) => b.text === DO_IT)!.data!;

    h.tg.reset();
    await h.send(callback(TG.stranger, card.chatId, data, card.messageId));
    expect(await ideas()).toEqual([]);
    expect(h.tg.toasts).toEqual([undefined]);

    h.tg.reset();
    await h.send(callback(OTHER_MEMBER, card.chatId, data, card.messageId));
    expect(await ideas()).toEqual([]);
    expect(h.tg.toasts).toEqual([toast.notYours]);

    await h.press(TG.member, card, DO_IT);
    const stored = await ideas();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ title: TITLE, askerId: TG.member.id, tier: 'member', status: 'new' });
  });

  it('lets an officer press their own idea card, and another officer not', async () => {
    h.tg.setStatus(GROUP_ID, OFFICER.id, 'member');
    h.tg.setStatus(GROUP_ID, OTHER_OFFICER.id, 'member');
    await propose(OFFICER);
    const card = h.tg.cardsIn(OFFICER.id).at(-1)!;
    const data = card.buttons.find((b) => b.text === DO_IT)!.data!;

    h.tg.reset();
    await h.send(callback(OTHER_OFFICER, card.chatId, data, card.messageId));
    expect(await ideas()).toEqual([]);
    expect(h.tg.toasts).toEqual([toast.notYours]);

    await h.press(OFFICER, card, DO_IT);
    const stored = await ideas();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ title: TITLE, askerId: OFFICER.id, tier: 'officer', status: 'new' });
  });
});

describe('the digest', () => {
  class FakeApi {
    readonly sent: { chatId: number; text: string }[] = [];
    sendMessage = (chatId: number | string, body: string): Promise<{ message_id: number }> => {
      this.sent.push({ chatId: Number(chatId), text: body });
      return Promise.resolve({ message_id: this.sent.length });
    };
  }

  it('sends the owner one message with the titles, marks the ideas notified, and sends nothing the second time', async () => {
    const store = await makeStore();
    const api = new FakeApi();
    await seed(store, 'Alpha idea', 30);
    await seed(store, 'Beta idea', 20);
    const run = (): Promise<boolean> => runIdeasDigestTick({ store, api: api as never, logger: createLogger('silent'), clock: () => START_TIME, ownerId: OWNER.id });

    expect(await run()).toBe(true);

    expect(api.sent).toHaveLength(1);
    expect(api.sent[0]!.chatId).toBe(OWNER.id);
    expect(api.sent[0]!.text).toContain('<b>Ideas (2)</b>');
    expect(api.sent[0]!.text).toContain('<b>1. Alpha idea</b>');
    expect(api.sent[0]!.text).toContain('<b>2. Beta idea</b>');
    const all = await store.listIdeas({ limit: 10 });
    expect(all.map((i) => i.notifiedAt)).toEqual([START_TIME, START_TIME]);

    expect(await run()).toBe(false);
    expect(api.sent).toHaveLength(1);
  });

  it.each([
    [['fault'], '<b>Fault</b>\n\n<b>1. Alpha</b>'],
    [['report', 'report'], '<b>Reports (2)</b>\n\n<b>1. Alpha</b>'],
    [['fault', 'idea'], '<b>Faults and ideas (2)</b>\n\n<b>1. Fault: Alpha</b>'],
  ] as const)('starts the message with what was sent: %j', async (kinds, start) => {
    const store = await makeStore();
    const api = new FakeApi();
    for (const [at, kind] of kinds.entries()) await seed(store, at === 0 ? 'Alpha' : 'Beta', 30 - at, TG.member.id, 'Words.', kind);

    await runIdeasDigestTick({ store, api: api as never, logger: createLogger('silent'), clock: () => START_TIME, ownerId: OWNER.id });

    expect(api.sent[0]!.text.slice(0, start.length)).toBe(start);
  });

  it('sends nothing before 09:00 Berlin and leaves the day for the 09:00 tick', async () => {
    const store = await makeStore();
    const api = new FakeApi();
    await seed(store, 'Alpha idea', 30);
    // 2026-11-08 is in CET (UTC+1): 07:59 UTC is 08:59 in Berlin.
    const run = (at: string): Promise<boolean> => runIdeasDigestTick({ store, api: api as never, logger: createLogger('silent'), clock: () => new Date(at), ownerId: OWNER.id });

    expect(await run('2026-11-08T07:59:00.000Z')).toBe(false);
    expect(api.sent).toEqual([]);
    expect((await store.listIdeas({ limit: 10 })).map((i) => i.notifiedAt)).toEqual([null]);

    expect(await run('2026-11-08T08:00:00.000Z')).toBe(true);
    expect(api.sent).toHaveLength(1);
  });

  it('counts in its header only the ideas that fit the message', async () => {
    const store = await makeStore();
    const api = new FakeApi();
    for (let i = 0; i < 20; i += 1) await seed(store, `${String(i).padStart(2, '0')} ${'t'.repeat(70)}`, 100 - i, TG.member.id, 's'.repeat(400));

    expect(await runIdeasDigestTick({ store, api: api as never, logger: createLogger('silent'), clock: () => START_TIME, ownerId: OWNER.id })).toBe(true);

    const body = api.sent[0]!.text;
    const blocks = [...body.matchAll(/<b>\d+\. /g)].length;
    expect(blocks).toBe(11);
    expect(body.startsWith('<b>Ideas (11)</b>')).toBe(true);
  });
});

describe('Take and Skip', () => {
  /** The owner's digest or /ideas message with two ideas. */
  async function listed() {
    await seed(h.rawStore, 'Alpha idea', 30);
    await seed(h.rawStore, 'Beta idea', 20);
    await h.send(privateText(OWNER, '/ideas'));
    return h.tg.cardsIn(OWNER.id).at(-1)!;
  }

  it('sets the status the owner pressed and drops that idea from the buttons', async () => {
    const card = await listed();
    expect(card.buttons.map((b) => b.text)).toEqual(['Take 1', 'Skip 1', 'Take 2', 'Skip 2']);

    await h.press(OWNER, card, 'Take 1');
    await h.press(OWNER, h.tg.message(card.chatId, card.messageId), 'Skip 2');

    expect((await ideas('taken')).map((i) => i.title)).toEqual(['Alpha idea']);
    expect((await ideas('skipped')).map((i) => i.title)).toEqual(['Beta idea']);
    expect(await ideas('new')).toEqual([]);
    expect(h.tg.toasts).toEqual([ideaCopy.toastTaken, ideaCopy.toastSkipped]);
    expect(h.tg.message(card.chatId, card.messageId).buttons).toEqual([]);
  });

  it('changes nothing and answers with a toast when someone else presses', async () => {
    const card = await listed();
    const data = card.buttons.find((b) => b.text === 'Take 1')!.data!;
    h.tg.reset();

    await h.send(callback(TG.bek, card.chatId, data, card.messageId));

    expect(await ideas('new')).toHaveLength(2);
    expect(await ideas('taken')).toEqual([]);
    expect(h.tg.toasts).toEqual([ideaCopy.toastNotOwner]);
  });
});

describe('/ideas', () => {
  it('answers the owner in a private chat with the new ideas and the decided ones', async () => {
    await seed(h.rawStore, 'Alpha idea', 30);
    const decided = await seed(h.rawStore, 'Old idea', 60);
    await h.rawStore.decideIdea(decided.id, 'skipped', START_TIME);

    await h.send(privateText(OWNER, '/ideas'));

    const reply = h.tg.cardsIn(OWNER.id).at(-1)!;
    expect(reply.text).toContain('New ideas');
    expect(reply.text).toContain('1. Alpha idea');
    expect(reply.text).toContain('Skipped: Old idea');
    expect(h.model.requests).toHaveLength(0);
  });

  it('lists the 20 oldest of 25 new ideas, oldest first, like the digest', async () => {
    for (let i = 1; i <= 25; i += 1) await seed(h.rawStore, `Idea ${String(i).padStart(2, '0')}`, 200 - i);

    await h.send(privateText(OWNER, '/ideas'));

    const reply = h.tg.cardsIn(OWNER.id).at(-1)!;
    const titles = [...reply.text.matchAll(/\d+\. (Idea \d+)/g)].map((m) => m[1]!);
    expect(titles).toEqual(Array.from({ length: 20 }, (_, i) => `Idea ${String(i + 1).padStart(2, '0')}`));
  });

  it('stays silent for another user: no idea text goes out', async () => {
    await seed(h.rawStore, 'Alpha idea', 30);
    h.model.script(text('Hello.'));

    await h.send(privateText(TG.bek, '/ideas'));

    const sent = h.tg.calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.payload.text));
    expect(sent.join('\n')).not.toContain('Alpha idea');
    expect(sent.join('\n')).not.toContain('New ideas');
  });
});

describe('logging', () => {
  it('never writes the title or the summary of an idea to a log line', async () => {
    const secretTitle = 'Zebra-quartz-title';
    const secretSummary = 'Marmalade-comet-summary';
    await propose(OWNER, secretTitle, secretSummary);
    const card = h.tg.cardsIn(OWNER.id).at(-1)!;
    await h.press(OWNER, card, DO_IT);
    await h.send(privateText(OWNER, '/ideas'));
    const list = h.tg.cardsIn(OWNER.id).at(-1)!;
    await h.press(OWNER, list, 'Take 1');
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk: Buffer | string, _encoding, done) {
        lines.push(chunk.toString());
        done();
      },
    });
    await seed(h.rawStore, secretTitle, 5);
    const digests: string[] = [];
    const api = {
      sendMessage: (_chatId: number, body: string) => {
        digests.push(body);
        return Promise.resolve({ message_id: 1 });
      },
    };
    await runIdeasDigestTick({ store: h.rawStore, api: api as never, logger: createLogger('trace', sink), clock: () => new Date(START_TIME.getTime() + 24 * 3_600_000), ownerId: OWNER.id });

    const all = [...h.logs, ...lines].join('');
    expect(all).toContain('idea_stored');
    expect(all).toContain('ideas_digest_sent');
    expect(all).not.toContain(secretTitle);
    expect(all).not.toContain(secretSummary);
    // The title went through the logged digest path: it is in the message, never in a log line.
    expect(digests.join('')).toContain(`<b>1. ${secretTitle}</b>`);
  });
});

describe('the idea card payload', () => {
  it('holds only the idea and its tier, with no asker name or placement', async () => {
    await propose(OWNER);
    const card = h.tg.cardsIn(OWNER.id).at(-1)!;
    const id = card.buttons.find((b) => b.text === DO_IT)!.data!.split(':')[2]!;

    expect((await h.rawStore.getPending(id))!.payload).toEqual({ kind: 'send_idea', about: 'idea', title: TITLE, summary: SUMMARY, tier: 'exec' });
  });
});

describe('the inbox switched off', () => {
  const IDEAS_OFF = '{"error":"Ideas are not collected just now. Say nothing about ideas; answer without proposing one."}';

  /** The model proposes an idea although the tool is not offered. */
  async function proposeAnyway(who: Who): Promise<void> {
    h.model.script(tool('propose_idea', { title: TITLE, summary: SUMMARY }), text('Offered.'));
    await h.send(privateText(who, 'please add a weekly digest'));
  }

  it('leaves the idea prompt out, refuses a propose_idea call that arrives anyway, and posts no card', async () => {
    h = await createHarness({ register: REGISTER, ideasOwner: null });
    await proposeAnyway(OWNER);

    const request = h.model.requests[1]!;
    expect(JSON.stringify(request)).not.toContain(IDEA_PROMPT);
    expect((request.tools as { name: string }[]).map((t) => t.name)).not.toContain('propose_idea');
    expect(h.model.toolResults(1).map((result) => result.content)).toEqual([IDEAS_OFF]);
    expect(h.tg.cardsIn(OWNER.id)).toEqual([]);
    expect(await ideas()).toEqual([]);
  });

  it('leaves the idea prompt out of the member prompt and refuses a member\'s propose_idea call too', async () => {
    h = await createHarness({ register: REGISTER, ideasOwner: null });
    h.tg.setStatus(GROUP_ID, TG.member.id, 'left');
    h.tg.setStatus(MEMBERS, TG.member.id, 'member');

    await proposeAnyway(TG.member);

    expect(JSON.stringify(h.model.requests[1]!)).not.toContain(IDEA_PROMPT);
    expect(h.model.toolResults(1).map((result) => result.content)).toEqual([IDEAS_OFF]);
    expect(h.tg.cardsIn(TG.member.id)).toEqual([]);
  });

  it('answers the stale toast and stores nothing for a card posted while the inbox was on and pressed after it went off', async () => {
    await propose(OWNER);
    const card = h.tg.cardsIn(OWNER.id).at(-1)!;
    const data = card.buttons.find((b) => b.text === DO_IT)!.data!;
    const off = await createHarness({ register: REGISTER, ideasOwner: null, store: h.rawStore });

    await off.send(callback(OWNER, card.chatId, data, card.messageId));

    expect(off.tg.toasts).toEqual([toast.stale]);
    expect(await ideas()).toEqual([]);
    expect((await h.rawStore.getPending(data.split(':')[2]!))?.state).toBe('pending');
  });

  it('offers propose_idea and its prompt while the inbox has an owner', async () => {
    h.model.script(text('Hello.'));
    await h.send(privateText(OWNER, 'hi'));
    const request = h.model.requests[0]!;
    expect(JSON.stringify(request.system)).toContain('Ideas: when the person asks you to do something no tool of yours does');
    // It waits in no group: a question no tool answers names none.
    expect((request.tools as { name: string; defer_loading?: boolean }[]).find((t) => t.name === 'propose_idea')?.defer_loading).toBeUndefined();
    expect((request.tools as { name: string }[]).map((t) => t.name)).toContain('propose_idea');
  });
});

describe('Take and Skip, where they are accepted', () => {
  async function listed() {
    await seed(h.rawStore, 'Alpha idea', 30);
    await h.send(privateText(OWNER, '/ideas'));
    return h.tg.cardsIn(OWNER.id).at(-1)!;
  }

  it('changes nothing when the owner presses from a group chat', async () => {
    const card = await listed();
    const data = card.buttons.find((b) => b.text === 'Take 1')!.data!;
    h.tg.reset();

    await h.send(callback(OWNER, GROUP_ID, data, card.messageId));

    expect(await ideas('new')).toHaveLength(1);
    expect(await ideas('taken')).toEqual([]);
    expect(h.tg.toasts).toEqual([ideaCopy.toastNotOwner]);
  });

  it('changes nothing when the press carries a business connection id', async () => {
    const card = await listed();
    const data = card.buttons.find((b) => b.text === 'Take 1')!.data!;
    const update = callback(OWNER, OWNER.id, data, card.messageId) as Update & { callback_query: { message: Record<string, unknown> } };
    update.callback_query.message.business_connection_id = 'bc1';
    h.tg.reset();

    await h.send(update);

    expect(await ideas('new')).toHaveLength(1);
    expect(h.tg.toasts).toEqual([ideaCopy.toastNotOwner]);
  });

  it('changes nothing when the pressed message is inaccessible to the bot', async () => {
    const card = await listed();
    const data = card.buttons.find((b) => b.text === 'Take 1')!.data!;
    const update = callback(OWNER, OWNER.id, data, card.messageId) as Update & { callback_query: { message: { date: number } } };
    update.callback_query.message.date = 0;
    h.tg.reset();

    await h.send(update);

    expect(await ideas('new')).toHaveLength(1);
    expect(await ideas('taken')).toEqual([]);
    expect(h.tg.toasts).toEqual([ideaCopy.toastNotOwner]);
  });

  it('answers the stale toast and touches nothing for callback data that is not an idea id', async () => {
    const card = await listed();
    h.tg.reset();
    let decideCalls = 0;
    h.onStore('decideIdea', () => {
      decideCalls += 1;
    });

    await h.send(callback(OWNER, OWNER.id, 'idea:take:abc', card.messageId));

    expect(decideCalls).toBe(0);
    expect(await ideas('new')).toHaveLength(1);
    expect(h.tg.toasts).toEqual([ideaCopy.toastGone]);
  });

  it('does not bring a decided row back when the second press comes from the same stale keyboard', async () => {
    await seed(h.rawStore, 'Alpha idea', 30);
    await seed(h.rawStore, 'Beta idea', 20);
    await seed(h.rawStore, 'Gamma idea', 10);
    await h.send(privateText(OWNER, '/ideas'));
    const stale = h.tg.cardsIn(OWNER.id).at(-1)!;

    await h.press(OWNER, stale, 'Take 1');
    await h.press(OWNER, stale, 'Skip 2');

    const left = h.tg.message(stale.chatId, stale.messageId).buttons.map((b) => b.text);
    expect(left).toEqual(['Take 3', 'Skip 3']);
  });
});

describe('a row decided elsewhere', () => {
  it('answers the already-decided toast and removes that row from the keyboard', async () => {
    const first = await seed(h.rawStore, 'Alpha idea', 30);
    await seed(h.rawStore, 'Beta idea', 20);
    await h.send(privateText(OWNER, '/ideas'));
    const card = h.tg.cardsIn(OWNER.id).at(-1)!;
    await h.rawStore.decideIdea(first.id, 'skipped', START_TIME);
    h.tg.reset();

    await h.press(OWNER, card, 'Take 1');

    expect(h.tg.toasts).toEqual([ideaCopy.toastGone]);
    expect(h.tg.message(card.chatId, card.messageId).buttons.map((b) => b.text)).toEqual(['Take 2', 'Skip 2']);
    expect(await ideas('taken')).toEqual([]);
  });

  it('keeps the decision toast when refreshing the keyboard fails', async () => {
    await seed(h.rawStore, 'Alpha idea', 30);
    await h.send(privateText(OWNER, '/ideas'));
    const card = h.tg.cardsIn(OWNER.id).at(-1)!;
    h.onStore('listIdeas', () => {
      throw new Error('refresh failed');
    });
    h.tg.reset();

    await h.press(OWNER, card, 'Take 1');

    expect(h.tg.toasts).toEqual([ideaCopy.toastTaken]);
    expect(await ideas('taken')).toHaveLength(1);
  });
});

describe('the digest order', () => {
  class FakeApi {
    readonly sent: string[] = [];
    sendMessage = (_chatId: number | string, body: string): Promise<{ message_id: number }> => {
      this.sent.push(body);
      return Promise.resolve({ message_id: this.sent.length });
    };
  }

  it('sends the 20 oldest of 25 new ideas first and the remaining 5 the next day', async () => {
    const store = await makeStore();
    const api = new FakeApi();
    for (let i = 1; i <= 25; i += 1) await seed(store, `Idea ${String(i).padStart(2, '0')}`, 200 - i);
    const run = (day: number): Promise<boolean> =>
      runIdeasDigestTick({ store, api: api as never, logger: createLogger('silent'), clock: () => new Date(START_TIME.getTime() + day * 24 * 3_600_000), ownerId: OWNER.id });

    expect(await run(0)).toBe(true);
    expect(await run(1)).toBe(true);

    const titles = (body: string): string[] => [...body.matchAll(/<b>\d+\. (Idea \d+)<\/b>/g)].map((m) => m[1]!);
    expect(titles(api.sent[0]!)).toEqual(Array.from({ length: 20 }, (_, i) => `Idea ${String(i + 1).padStart(2, '0')}`));
    expect(titles(api.sent[1]!)).toEqual(['Idea 21', 'Idea 22', 'Idea 23', 'Idea 24', 'Idea 25']);
  });
});

describe('/ideas with long titles', () => {
  it('ends on a whole row and sends a message Telegram parses when titles are full of quotes and ampersands', async () => {
    // Titles stay within the VARCHAR(80) column; the length comes from the summaries.
    const long = '"&'.repeat(36);
    const summary = '"&'.repeat(100);
    for (let i = 0; i < 20; i += 1) await seed(h.rawStore, `${i}${long}`, 100 - i, TG.member.id, summary);
    for (let i = 0; i < 10; i += 1) {
      const decided = await seed(h.rawStore, `d${i}${long}`, 300 - i);
      await h.rawStore.decideIdea(decided.id, 'skipped', new Date(START_TIME.getTime() - i * 1000));
    }

    await h.send(privateText(OWNER, '/ideas'));

    expect(h.tg.payloadErrors).toEqual([]);
    const sent = h.tg.calls.filter((c) => c.method === 'sendMessage').at(-1)!;
    const body = String(sent.payload.text);
    expect(visibleLength(body)).toBeLessThanOrEqual(3800);
    const wholeRows = Array.from({ length: 10 }, (_, i) => `Skipped: ${escapeHtml(`d${i}${long}`)}`);
    expect(wholeRows).toContain(body.split('\n').at(-1));
    expect(body).not.toMatch(/&[a-z]*$/);
  });
});
