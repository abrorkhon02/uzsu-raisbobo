import { afterAll, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { answerTurn, type AnswerTurnInput, type SlotClaim } from '../../src/bot/answerTurn';
import { CODE_WITHHELD_NOTICE } from '../../src/code/agent';
import type { CodeSource } from '../../src/github/code';
import { FIRST_ALLOCATED_CHAT_MESSAGE_ID } from '../../src/store/types';
import { aMailbox, FakeMailClient } from '../helpers/fakeMail';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness, type HarnessOptions } from '../helpers/harness';
import { privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const MEMBERS = -1001000000400;
const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 2, maxAnswerTokens: 400 },
};

async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const h = await createHarness({ register, ...options });
  h.tg.setStatus(MEMBERS, TG.member.id, 'member');
  return h;
}

describe('the private chat keeps its answers', () => {
  it('sends an exec the model answer as written', async () => {
    const h = await harness();
    h.model.script(text('The hall is booked for **Friday**.'));

    await h.send(privateText(TG.amina, 'when is the hall booked?'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual(['The hall is booked for Friday.']);
    expect(h.model.requests).toHaveLength(1);
  });

  it('sends a member the model answer as written', async () => {
    const h = await harness();
    h.model.script(text('Membership costs **20 EUR** a year.'));

    await h.send(privateText(TG.member, 'how much is membership?'));

    expect(h.tg.textsTo(TG.member.id)).toEqual(['Membership costs 20 EUR a year.']);
    expect(h.model.requests).toHaveLength(1);
  });
});

const QUESTION_ID = FIRST_ALLOCATED_CHAT_MESSAGE_ID;
// Between the two, every turn keeps an id for a row on what it did before a summary or a code answer.
const ANSWER_ID = FIRST_ALLOCATED_CHAT_MESSAGE_ID + 2;
const PAGES = { origin: 'rais.example.org', shortName: 'rais_app' };

function ask(h: Harness, who: (typeof TG)[keyof typeof TG], question: string, claim?: SlotClaim): ReturnType<typeof answerTurn> {
  const input: AnswerTurnInput = { userId: who.id, conversationId: null, senderName: who.first_name, text: question, ...(claim === undefined ? {} : { claim }) };
  return answerTurn(h.app.answerDeps, input);
}

const toolNames = (h: Harness, index: number): string[] => ((h.model.requests[index]!.tools ?? []) as { name: string }[]).map((entry) => entry.name);

describe('a web chat turn', () => {
  it('answers an exec on the exec path, in their own private chat, where the mail tools are offered', async () => {
    const h = await harness({ mailboxes: [aMailbox({ label: 'IT', readers: [TG.amina.id] })], mailClientFor: () => new FakeMailClient() });
    h.model.script(text('The hall is booked for **Friday**.'));

    const result = await ask(h, TG.amina, 'when is the hall booked?');

    expect(result).toEqual({
      kind: 'answered',
      question: { id: QUESTION_ID, at: h.now.value },
      answer: { id: ANSWER_ID, at: h.now.value, markdown: 'The hall is booked for **Friday**.', sources: [] },
      rank: 'exec',
    });
    expect(toolNames(h, 0)).toContain('search_mail');
  });

  it('answers a member on the member path, with the member answer budget and no Linear tools', async () => {
    const h = await harness();
    h.model.script(text('Membership costs **20 EUR** a year.'));

    const result = await ask(h, TG.member, 'how much is membership?');

    expect(result).toEqual({
      kind: 'answered',
      question: { id: QUESTION_ID, at: h.now.value },
      answer: { id: ANSWER_ID, at: h.now.value, markdown: 'Membership costs **20 EUR** a year.', sources: [] },
      rank: 'officer',
    });
    expect(h.model.requests[0]!.max_tokens).toBe(400);
    expect(toolNames(h, 0)).not.toContain('list_issues');
  });

  it('refuses a user with no tier before anything is stored or asked', async () => {
    const h = await harness();
    h.model.script(text('should not be asked'));

    const result = await ask(h, TG.stranger, 'hello?');

    expect(result).toEqual({ kind: 'refused' });
    expect(h.model.requests).toHaveLength(0);
    expect(await h.rawStore.getChatMessage(TG.stranger.id, null, QUESTION_ID)).toBeNull();
    // No message id was given out for the refused turn: the first one is still free.
    expect(await h.rawStore.allocateChatMessageId(TG.stranger.id)).toBe(QUESTION_ID);
  });

  it.each([
    ['could not be written', () => Promise.reject(new Error('database down'))],
    ['the store did not write', () => Promise.resolve(false)],
  ])('marks an answer whose row %s as not saved', async (_, refused) => {
    const h = await harness();
    const record = h.rawStore.recordChatMessage.bind(h.rawStore);
    h.rawStore.recordChatMessage = (message, shownText) => (message.answer === undefined ? record(message, shownText) : refused());
    h.model.script(text('The agenda is short.'));

    const result = await ask(h, TG.amina, 'what is on the agenda?');

    expect(result).toMatchObject({ kind: 'answered', answer: { id: ANSWER_ID, unsaved: true } });
  });

  it('refuses and drops the stored question when access is lost while the model works', async () => {
    const h = await harness();
    h.model.script(() => {
      h.revoke(TG.amina);
      return text('never shown');
    });

    const result = await ask(h, TG.amina, 'what is on the agenda?');

    expect(result).toEqual({ kind: 'refused' });
    expect(await h.rawStore.getChatMessage(TG.amina.id, null, QUESTION_ID)).toBeNull();
    expect(await h.rawStore.getChatMessage(TG.amina.id, null, ANSWER_ID)).toBeNull();
  });

  it('counts a web turn toward the member daily cap and gives the limit notice once it is used up', async () => {
    const h = await harness();
    h.model.repeat(text('ok'));

    const first = await ask(h, TG.member, 'question one');
    await h.send(privateText(TG.member, 'question two'));
    const third = await ask(h, TG.member, 'question three');

    expect(first).toMatchObject({ kind: 'answered', answer: { markdown: 'ok' } });
    expect(h.tg.textsTo(TG.member.id)).toEqual(['ok']);
    expect(third).toEqual({ kind: 'limit', rank: 'officer' });
    expect(h.model.requests).toHaveLength(2);
  });

  it('stores no row and gives out no id for a question asked over the member daily cap', async () => {
    const h = await harness();
    h.model.repeat(text('ok'));
    await ask(h, TG.member, 'question one');
    await ask(h, TG.member, 'question two');

    const third = await ask(h, TG.member, 'question three');

    expect(third).toEqual({ kind: 'limit', rank: 'officer' });
    expect(await h.rawStore.getChatMessage(TG.member.id, null, QUESTION_ID + 6)).toBeNull();
    expect((await h.rawStore.getChatMessage(TG.member.id, null, QUESTION_ID + 3))?.text).toBe('question two');
    // The refused turn took no id: the next one still to be given out follows the answer to the second question.
    expect(await h.rawStore.allocateChatMessageId(TG.member.id)).toBe(QUESTION_ID + 6);
  });

  it('stores no row when another turn takes the last free slot just before this one claims it', async () => {
    const h = await harness();
    h.model.repeat(text('ok'));
    await ask(h, TG.member, 'question one');
    // One slot is free when this turn starts; another turn takes it just before this one claims it.
    h.onStore('takeMemberRequestQuiet', async () => {
      h.onStore('takeMemberRequestQuiet', null);
      await h.rawStore.takeMemberRequest(TG.member.id, '2026-11-08', 2);
    });

    const result = await ask(h, TG.member, 'question two');

    expect(result).toEqual({ kind: 'limit', rank: 'officer' });
    expect(await h.rawStore.getChatMessage(TG.member.id, null, QUESTION_ID + 3)).toBeNull();
    expect(h.model.requests).toHaveLength(1);
  });

  it('stores no row and returns a failed turn when the member request slot cannot be claimed', async () => {
    const h = await harness();
    h.model.repeat(text('ok'));
    h.failStore('takeMemberRequestQuiet');

    expect(await ask(h, TG.member, 'question one')).toMatchObject({ kind: 'failed' });

    expect(await h.rawStore.getChatMessage(TG.member.id, null, QUESTION_ID)).toBeNull();
    expect(h.model.requests).toHaveLength(0);
    expect(await h.rawStore.allocateChatMessageId(TG.member.id)).toBe(QUESTION_ID);
  });

  it('takes the one request slot of a member turn before the question is stored, and the model call does not take a second', async () => {
    const h = await harness();
    h.model.repeat(text('ok'));

    await ask(h, TG.member, 'question one');

    expect(h.storeCalls.filter((call) => call === 'takeMemberRequestQuiet')).toHaveLength(1);
    expect(await h.rawStore.memberRequestsUsed(TG.member.id, '2026-11-08')).toBe(1);
  });

  it('leaves the one-time over-cap notice of the Telegram chat unused when a web turn is refused for the cap', async () => {
    const h = await harness();
    h.model.repeat(text('ok'));
    await ask(h, TG.member, 'question one');
    await ask(h, TG.member, 'question two');

    expect(await ask(h, TG.member, 'question three')).toEqual({ kind: 'limit', rank: 'officer' });
    expect(await ask(h, TG.member, 'question four')).toEqual({ kind: 'limit', rank: 'officer' });

    expect(await h.rawStore.takeMemberRequest(TG.member.id, '2026-11-08', 2)).toBe('capped');
    expect(await h.rawStore.takeMemberRequest(TG.member.id, '2026-11-08', 2)).toBe('silent');
  });

  it('takes one request slot for a send whose first turn failed after the claim and whose retry shares its claim', async () => {
    const h = await harness();
    h.model.repeat(text('ok'));
    const claim: SlotClaim = { counted: false };
    h.failStore('allocateChatMessageId');

    expect(await ask(h, TG.member, 'question one', claim)).toMatchObject({ kind: 'failed', rank: 'officer' });
    expect(await h.rawStore.memberRequestsUsed(TG.member.id, '2026-11-08')).toBe(1);
    const retry = await ask(h, TG.member, 'question one', claim);

    expect(retry).toMatchObject({ kind: 'answered', answer: { markdown: 'ok' } });
    expect(await h.rawStore.memberRequestsUsed(TG.member.id, '2026-11-08')).toBe(1);
    expect(claim.counted).toBe(true);
  });

  it('takes a slot for each send that has its own claim', async () => {
    const h = await harness();
    h.model.repeat(text('ok'));

    await ask(h, TG.member, 'question one', { counted: false });
    await ask(h, TG.member, 'question two', { counted: false });

    expect(await h.rawStore.memberRequestsUsed(TG.member.id, '2026-11-08')).toBe(2);
  });

  it('never limits an exec, whatever the member counter holds for the same id', async () => {
    const h = await harness();
    h.model.repeat(text('ok'));
    await h.rawStore.takeMemberRequest(TG.amina.id, '2026-11-08', 2);
    await h.rawStore.takeMemberRequest(TG.amina.id, '2026-11-08', 2);

    const result = await ask(h, TG.amina, 'question one');

    expect(result).toMatchObject({ kind: 'answered', answer: { markdown: 'ok' } });
    expect(await h.rawStore.memberRequestsUsed(TG.amina.id, '2026-11-08')).toBe(2);
  });

  it('returns the fixed IT line for a code answer that shows a code fence once the link rule has run', async () => {
    const source: CodeSource = {
      tree: () => Promise.resolve({ paths: ['src/pass/scan.ts'], truncated: false }),
      read: () => Promise.resolve({ text: 'export function scan() {}', fromLine: 1, toLine: 1, totalLines: 1, truncated: false }),
      search: () => Promise.resolve({ hits: [], fallback: false }),
      recent: () => Promise.resolve([]),
    };
    const h = await harness({ code: { source, repos: ['example-org/verifier-app'] } });
    h.model.script(
      tool('ask_code', { question: 'How does the scan work?' }),
      tool('code_read', { repo: 'verifier-app', path: 'src/pass/scan.ts' }),
      // The code agent passes this text; once the refused link without a label is gone, three backticks make a fence.
      text('Run it like ``[](\nhttps://rais:pw@evil.example.com/a)` this.'),
    );

    const result = await ask(h, TG.amina, 'how does the scan work?');

    expect(result).toMatchObject({ kind: 'answered', answer: { markdown: CODE_WITHHELD_NOTICE } });
  });

  it('keeps only the label of a link the link rule refuses, in the answer and in its row', async () => {
    const h = await harness();
    h.model.script(text('Book it with [the form](https://rais:pw@evil.example.com/steal) or see [the issue](https://linear.app/uzsu/issue/OPS-1).'));

    const result = await ask(h, TG.amina, 'how do I book the hall for OPS-1?');

    const shown = 'Book it with the form or see [the issue](https://linear.app/uzsu/issue/OPS-1).';
    expect(result).toMatchObject({ kind: 'answered', answer: { markdown: shown } });
    expect((await h.rawStore.getChatMessage(TG.amina.id, null, ANSWER_ID))?.text).toBe(shown);
  });

  it('stores a long answer as a page and returns its summary and page id, which the answer row carries', async () => {
    const h = await harness({ pages: PAGES });
    const summary = '**4 people, 2 things open**: catering and the poster.';
    const notes = Array.from({ length: 40 }, (_, i) => `- Note ${String(i).padStart(2, '0')}: padding that keeps the details long`).join('\n');
    const details = `**Team**\n- Odil: lead\n- Jasurbek: logistics\n\n**Notes**\n${notes}`;
    h.model.script(text(`${summary}\n---details---\n${details}`));

    const result = await ask(h, TG.amina, 'who is on the Bonn team?');

    if (result.kind !== 'answered' || result.answer === null) throw new Error('expected an answer');
    const { pageId } = result.answer;
    expect(pageId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(result.answer.markdown).toBe(summary);
    expect(await h.rawStore.getAnswerPage(pageId!)).toMatchObject({
      chatId: TG.amina.id,
      askerId: TG.amina.id,
      requiredTier: 'exec',
      question: 'who is on the Bonn team?',
      markdown: `${summary}\n\n${details}`,
    });
    const rows = await h.app.memory.dmHistory(TG.amina.id, null, 'exec');
    expect(rows.find((row) => row.messageId === ANSWER_ID)?.pageId).toBe(pageId);
  });

  it('stores the question and the answer under negative ids, the answer tied to the question', async () => {
    const h = await harness();
    h.model.script(text('The hall is booked for Friday.'));

    await ask(h, TG.amina, 'when is the hall booked?');

    const rows = await h.app.memory.dmHistory(TG.amina.id, null, 'exec');
    expect(rows.map(({ messageId, senderId, senderName, text: body, bot }) => ({ messageId, senderId, senderName, text: body, bot }))).toEqual([
      { messageId: QUESTION_ID, senderId: TG.amina.id, senderName: 'Amina', text: 'when is the hall booked?', bot: false },
      { messageId: ANSWER_ID, senderId: null, senderName: 'RaisBobo', text: 'The hall is booked for Friday.', bot: true },
    ]);
    // An answer row is shown only while the question it answers is stored: removing the question hides it.
    await h.rawStore.deleteChatMessage(TG.amina.id, null, QUESTION_ID);
    expect(await h.app.memory.dmHistory(TG.amina.id, null, 'exec')).toEqual([]);
  });

  it('waits for a private chat turn of the same user to finish before it starts', async () => {
    const h = await harness();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.model.script(async () => {
      await held;
      return text('Answer in the chat.');
    }, text('Answer on the web.'));

    await h.deliver(privateText(TG.amina, 'asked in the chat'));
    h.app.flushBursts();
    await vi.waitFor(() => expect(h.model.requests).toHaveLength(1));
    const web = ask(h, TG.amina, 'asked on the web');
    // Everything the web turn does runs on promises of the in-memory store and the stubs: one macrotask lets all of it
    // run that is not waiting for the lock.
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(h.model.requests).toHaveLength(1);
    expect(await h.rawStore.getChatMessage(TG.amina.id, null, QUESTION_ID)).toBeNull();

    release();
    const result = await web;
    await h.app.idle();
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Answer in the chat.']);
    expect(result).toMatchObject({ kind: 'answered', question: { id: QUESTION_ID }, answer: { markdown: 'Answer on the web.' } });
    expect(h.model.requests).toHaveLength(2);
  });
});
