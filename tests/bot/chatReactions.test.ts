import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { contextOf, turnContent } from '../helpers/context';
import type { Raw } from '../helpers/answerPageWeb';
import { ask, post, signed, startChatServer, type Started } from '../helpers/chatWeb';
import { text } from '../helpers/fakeModel';
import { GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { openPage } from '../helpers/miniApp';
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
  members: { dailyRequests: 200, maxAnswerTokens: 400 },
};

/** TG.bek is an exec, TG.member an officer (in the exec group), TG.stranger a plain member. */
const EXEC = TG.bek;
const OFFICER = TG.member;
const MEMBER = TG.stranger;

const REFUSED = JSON.stringify({ state: 'not_available' });
const RULE_START = 'You may react to the person';

interface Row {
  id: number;
  role: 'user' | 'rais';
  markdown: string;
  reaction?: string;
  card?: boolean;
}

let server: Started | null = null;

afterEach(async () => {
  await server?.close();
  server = null;
});

async function start(options: { pages?: boolean } = {}): Promise<Started> {
  server = await startChatServer({
    register,
    statuses: [
      { chatId: MEMBERS, userId: MEMBER.id, status: 'member' },
      { chatId: MEMBERS, userId: OFFICER.id, status: 'member' },
    ],
    ...options,
  });
  return server;
}

let sends = 0;

/** One web turn of `userId` with the model answering `answer`; returns the response body. */
async function turn(h: Harness, port: number, userId: number, question: string, answer: string) {
  sends += 1;
  h.model.script(text(answer));
  const res = await ask(port, signed(h, userId), question, `reaction-${String(sends).padStart(4, '0')}`);
  expect(res.status).toBe(200);
  return JSON.parse(res.body) as { question: { id: number; reaction?: string }; answer: { id: number; markdown: string; pageId?: string } };
}

const react = (h: Harness, port: number, userId: number, messageId: number, emoji: unknown): Promise<Raw> =>
  post(port, 'react', { initData: signed(h, userId), messageId, emoji });

async function history(h: Harness, port: number, userId: number): Promise<Row[]> {
  const res = await post(port, 'history', { initData: signed(h, userId) });
  expect(res.status).toBe(200);
  return (JSON.parse(res.body) as { rows: Row[] }).rows;
}

/** The reaction of each history row, in order; null without one. */
const reactions = async (h: Harness, port: number, userId: number) => (await history(h, port, userId)).map((row) => row.reaction ?? null);

/** The text blocks of the first user message of a model request. */
function blocks(h: Harness, request: number): string[] {
  const content = turnContent(h.model.requests[request]!);
  if (typeof content === 'string') return [content];
  return content.flatMap((block) => (block.type === 'text' ? [block.text] : []));
}

const asksForReaction = (h: Harness, request: number): boolean => blocks(h, request).some((block) => block.startsWith(RULE_START));

/** The emojis the page's picker offers once its second rows are open, read off the running page. */
async function offered(): Promise<string[]> {
  const rows = [{ id: 2, role: 'rais', at: '2026-03-10T09:12:30.000Z', markdown: 'Your line manager approves it.' }];
  const page = await openPage('index.html', { replies: { '/api/chat/history': [{ status: 200, body: { rows } }] } });
  await page.click(page.find('[data-action="react"][data-id="2"]'));
  await page.click(page.find('[data-action="react-more"]'));
  const emojis = page.find('.rxp').querySelectorAll('[data-action="react-pick"]').map((node) => node.textContent);
  vi.unstubAllGlobals();
  vi.resetModules();
  return emojis;
}

describe('chat react', () => {
  it('accepts and stores each of the sixteen emojis the page offers', async () => {
    const emojis = await offered();
    const { h, port } = await start();
    const { answer } = await turn(h, port, MEMBER.id, 'what is on Friday?', 'The meeting is at 18:00.');
    const taken: unknown[] = [];

    for (const emoji of emojis) {
      const res = await react(h, port, MEMBER.id, answer.id, emoji);
      taken.push([res.status, (await reactions(h, port, MEMBER.id))[1]]);
    }

    expect(new Set(emojis).size).toBe(16);
    expect(taken).toEqual(emojis.map((emoji) => [200, emoji]));
  });

  it('refuses a person removed from every group with the common 403', async () => {
    const { h, port } = await start();
    const { answer } = await turn(h, port, MEMBER.id, 'what is on Friday?', 'The meeting is at 18:00.');
    h.tg.setStatus(MEMBERS, MEMBER.id, 'left');
    h.tg.setStatus(GROUP_ID, MEMBER.id, 'left');

    const res = await react(h, port, MEMBER.id, answer.id, '❤️');

    expect(res.status).toBe(403);
    expect(res.body).toBe(REFUSED);
    h.tg.setStatus(MEMBERS, MEMBER.id, 'member');
    expect(await reactions(h, port, MEMBER.id)).toEqual([null, null]);
  });


  it('shows the person’s reaction on the answer row of a new history read', async () => {
    const { h, port } = await start();
    const { answer } = await turn(h, port, MEMBER.id, 'what is on Friday?', 'The meeting is at 18:00.');

    const res = await react(h, port, MEMBER.id, answer.id, '❤️');

    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ messageId: answer.id, reaction: '❤️' });
    expect(await reactions(h, port, MEMBER.id)).toEqual([null, '❤️']);
  });

  it('replaces the reaction with a second emoji', async () => {
    const { h, port } = await start();
    const { answer } = await turn(h, port, MEMBER.id, 'what is on Friday?', 'The meeting is at 18:00.');
    await react(h, port, MEMBER.id, answer.id, '❤️');

    await react(h, port, MEMBER.id, answer.id, '🤝');

    expect(await reactions(h, port, MEMBER.id)).toEqual([null, '🤝']);
  });

  it('removes the reaction for a null emoji', async () => {
    const { h, port } = await start();
    const { answer } = await turn(h, port, MEMBER.id, 'what is on Friday?', 'The meeting is at 18:00.');
    await react(h, port, MEMBER.id, answer.id, '❤️');

    const res = await react(h, port, MEMBER.id, answer.id, null);

    expect(JSON.parse(res.body)).toEqual({ messageId: answer.id, reaction: null });
    expect(await reactions(h, port, MEMBER.id)).toEqual([null, null]);
  });

  it('accepts the same emoji twice and keeps it', async () => {
    const { h, port } = await start();
    const { answer } = await turn(h, port, MEMBER.id, 'what is on Friday?', 'The meeting is at 18:00.');
    await react(h, port, MEMBER.id, answer.id, '👍');

    const res = await react(h, port, MEMBER.id, answer.id, '👍');

    expect(res.status).toBe(200);
    expect(await reactions(h, port, MEMBER.id)).toEqual([null, '👍']);
  });

  it.each([
    ['an emoji outside the list', '🍕'],
    ['a missing emoji', undefined],
    ['a word', 'heart'],
  ])('answers 400 for %s and stores nothing', async (_name, emoji) => {
    const { h, port } = await start();
    const { answer } = await turn(h, port, MEMBER.id, 'what is on Friday?', 'The meeting is at 18:00.');

    const res = await react(h, port, MEMBER.id, answer.id, emoji);

    expect(res.status).toBe(400);
    expect(await reactions(h, port, MEMBER.id)).toEqual([null, null]);
  });

  it('refuses a reaction on the person’s own message', async () => {
    const { h, port } = await start();
    const { question } = await turn(h, port, MEMBER.id, 'what is on Friday?', 'The meeting is at 18:00.');

    const res = await react(h, port, MEMBER.id, question.id, '❤️');

    expect(res.status).toBe(403);
    expect(res.body).toBe(REFUSED);
    expect(await reactions(h, port, MEMBER.id)).toEqual([null, null]);
  });

  it('refuses a reaction on another person’s answer, whatever user the body names', async () => {
    const { h, port } = await start();
    const { answer } = await turn(h, port, MEMBER.id, 'what is on Friday?', 'The meeting is at 18:00.');

    const res = await post(port, 'react', { initData: signed(h, OFFICER.id), userId: MEMBER.id, chatId: MEMBER.id, messageId: answer.id, emoji: '❤️' });

    expect(res.status).toBe(403);
    expect(res.body).toBe(REFUSED);
    expect(await reactions(h, port, MEMBER.id)).toEqual([null, null]);
  });

  it('refuses a reaction on a card', async () => {
    const { h, port } = await start();
    const { memory, store } = h.app.answerDeps;
    const questionId = await store.allocateChatMessageId(MEMBER.id);
    await memory.record({ chatId: MEMBER.id, conversationId: null, threadId: null, messageId: questionId, senderId: MEMBER.id, senderName: '', chatTitle: null, date: h.now.value, text: 'book the hall' });
    const cardId = await store.allocateChatMessageId(MEMBER.id);
    await memory.recordAnswer({ chatId: MEMBER.id, conversationId: null, threadId: null, messageId: cardId, chatTitle: null, text: 'Book the hall?', replyTo: questionId, askerId: MEMBER.id, tier: 'member', rank: 'member', card: true });

    const res = await react(h, port, MEMBER.id, cardId, '❤️');

    expect(res.status).toBe(403);
    expect(res.body).toBe(REFUSED);
    expect(await reactions(h, port, MEMBER.id)).toEqual([null, null]);
  });

  it('marks a card row of the history, and no other row', async () => {
    const { h, port } = await start();
    const { question } = await turn(h, port, MEMBER.id, 'what is on Friday?', 'The meeting is at 18:00.');
    const { memory, store } = h.app.answerDeps;
    const cardId = await store.allocateChatMessageId(MEMBER.id);
    await memory.recordAnswer({ chatId: MEMBER.id, conversationId: null, threadId: null, messageId: cardId, chatTitle: null, text: 'Book the hall?', replyTo: question.id, askerId: MEMBER.id, tier: 'member', rank: 'member', card: true });

    const rows = await history(h, port, MEMBER.id);

    expect(rows.map((row) => [row.markdown, row.card ?? false])).toEqual([
      ['what is on Friday?', false],
      ['The meeting is at 18:00.', false],
      ['Book the hall?', true],
    ]);
  });

  it('refuses a reaction on an answer above the person’s rank now', async () => {
    const { h, port } = await start();
    const { answer } = await turn(h, port, EXEC.id, 'what is the budget?', 'Exec-only figure.');
    h.tg.setStatus(GROUP_ID, EXEC.id, 'left');
    h.tg.setStatus(MEMBERS, EXEC.id, 'member');

    const res = await react(h, port, EXEC.id, answer.id, '❤️');

    expect(res.status).toBe(403);
    expect(res.body).toBe(REFUSED);
    h.tg.setStatus(GROUP_ID, EXEC.id, 'administrator');
    expect(await reactions(h, port, EXEC.id)).toEqual([null, null]);
  });

  it('refuses a missing sign-in with the common 403', async () => {
    const { h, port } = await start();
    const { answer } = await turn(h, port, MEMBER.id, 'what is on Friday?', 'The meeting is at 18:00.');

    const res = await post(port, 'react', { messageId: answer.id, emoji: '❤️' });

    expect(res.status).toBe(403);
    expect(res.body).toBe(REFUSED);
    expect(await reactions(h, port, MEMBER.id)).toEqual([null, null]);
  });

  it('takes 60 reactions in ten minutes, refuses the 61st and takes one again once the first is ten minutes old', async () => {
    const { h, port } = await start();
    const { answer } = await turn(h, port, MEMBER.id, 'what is on Friday?', 'The meeting is at 18:00.');
    const begin = h.now.value.getTime();
    const statuses: number[] = [];
    // Two seconds apart, under the per-client limit of 60 calls a minute.
    for (let i = 0; i < 60; i += 1) {
      h.now.value = new Date(begin + i * 2000);
      statuses.push((await react(h, port, MEMBER.id, answer.id, '👍')).status);
    }
    h.now.value = new Date(begin + 10 * 60_000 - 1);
    const over = await react(h, port, MEMBER.id, answer.id, '🔥');
    h.now.value = new Date(begin + 10 * 60_000);
    const after = await react(h, port, MEMBER.id, answer.id, '🎉');

    expect(statuses).toEqual(Array.from({ length: 60 }, () => 200));
    expect(over.status).toBe(429);
    expect(JSON.parse(over.body)).toEqual({ state: 'rate_limited', notice: 'limit' });
    expect(after.status).toBe(200);
  });

  it('keeps the reaction on the answer it was put on when the question is asked again', async () => {
    const { h, port } = await start();
    const first = await turn(h, port, MEMBER.id, 'what is on Friday?', 'The meeting is at 18:00.');
    await react(h, port, MEMBER.id, first.answer.id, '❤️');

    await turn(h, port, MEMBER.id, 'what is on Friday?', 'The meeting is at 19:00.');

    expect(await reactions(h, port, MEMBER.id)).toEqual([null, '❤️', null, null]);
  });
});

describe('Rais’s reaction', () => {
  it('is returned with the send, stored on the question and never part of the answer', async () => {
    const { h, port } = await start();

    const body = await turn(h, port, MEMBER.id, 'thanks, that saved my evening', '---react:🙏---\nAny time.');

    expect(body.question.reaction).toBe('🙏');
    expect(body.answer.markdown).toBe('Any time.');
    expect((await history(h, port, MEMBER.id)).map((row) => [row.markdown, row.reaction ?? null])).toEqual([
      ['thanks, that saved my evening', '🙏'],
      ['Any time.', null],
    ]);
  });

  it('is put on an exec’s message too', async () => {
    const { h, port } = await start();

    const body = await turn(h, port, EXEC.id, 'the hall is ours!', '---react:🎉---\nWell done.');

    expect(asksForReaction(h, 0)).toBe(true);
    expect(body.question.reaction).toBe('🎉');
    expect(body.answer.markdown).toBe('Well done.');
  });

  it('is absent for an unknown emoji, whose line is removed', async () => {
    const { h, port } = await start();

    const body = await turn(h, port, MEMBER.id, 'thanks', '---react:🍕---\nAny time.');

    expect(body.question).not.toHaveProperty('reaction');
    expect(body.answer.markdown).toBe('Any time.');
    expect(await reactions(h, port, MEMBER.id)).toEqual([null, null]);
  });

  it.each([
    ['bare', '---react:🙏--- Any time.'],
    ['in bold', '**---react:🙏---** Any time.'],
    ['in underscores', '__---react:🙏---__ Any time.'],
    ['in backticks', '`---react:🙏---` Any time.'],
    ['before a bold word', '---react:🙏--- **Any** time.'],
  ])('is taken from a marker %s that shares its line with the answer', async (_name, answer) => {
    const { h, port } = await start();

    const body = await turn(h, port, MEMBER.id, 'thanks', answer);

    expect(body.question.reaction).toBe('🙏');
    expect(body.answer.markdown.replaceAll('**', '')).toBe('Any time.');
    expect(body.answer.markdown).not.toContain('react');
  });

  it('keeps bold that opens before the marker and closes after the words', async () => {
    const { h, port } = await start();

    const body = await turn(h, port, MEMBER.id, 'thanks', '**---react:🙏--- Any time.**');

    expect(body.answer.markdown).toBe('**Any time.**');
  });

  it('keeps the words of a first line that also ends in dashes', async () => {
    const { h, port } = await start();

    const body = await turn(h, port, MEMBER.id, 'thanks', '---react:🙏--- Any time. ---');

    expect(body.question.reaction).toBe('🙏');
    expect(body.answer.markdown).toBe('Any time. ---');
  });

  it('keeps a further line that starts with a marker and holds words before closing dashes', async () => {
    const { h, port } = await start();

    const body = await turn(h, port, MEMBER.id, 'thanks', 'Done.\n---react:🙏--- see you Friday ---');

    expect(body.question).not.toHaveProperty('reaction');
    expect(body.answer.markdown).toBe('Done.\n---react:🙏--- see you Friday ---');
  });

  it('leaves a marker inside a quote as it is', async () => {
    const { h, port } = await start();

    const body = await turn(h, port, MEMBER.id, 'show me the marker', '> ---react:🙏--- is the marker.');

    expect(body.question).not.toHaveProperty('reaction');
    expect(body.answer.markdown).toBe('> ---react:🙏--- is the marker.');
  });

  it('asks the model never to send the marker line alone', async () => {
    const { h, port } = await start();

    await turn(h, port, MEMBER.id, 'thanks', 'Any time.');

    expect(blocks(h, 0).find((block) => block.startsWith(RULE_START))).toContain('Never send that line alone: an answer always follows it.');
  });

  it('is not taken from a marker line further down, which is removed', async () => {
    const { h, port } = await start();

    const body = await turn(h, port, MEMBER.id, 'thanks', 'Any time.\n---react:🙏---\nSee you Friday.');

    expect(body.question).not.toHaveProperty('reaction');
    expect(body.answer.markdown).toBe('Any time.\nSee you Friday.');
  });

  it('leaves a marker line inside a code fence as it is', async () => {
    const { h, port } = await start();

    const body = await turn(h, port, MEMBER.id, 'show me the marker', 'Like this.\n```\n---react:🙏---\n```');

    expect(body.question).not.toHaveProperty('reaction');
    expect(body.answer.markdown).toBe('Like this.\n```\n---react:🙏---\n```');
  });

  it('is dropped with an answer that holds only the marker, which is answered as an empty one', async () => {
    const { h, port } = await start();

    const body = await turn(h, port, MEMBER.id, 'thanks', '---react:🙏---');

    expect(body.question).not.toHaveProperty('reaction');
    expect([
      'I have nothing useful to say to that. Try asking differently.',
      'Rais is speechless, which is rare. Try asking differently.',
    ]).toContain(body.answer.markdown);
  });

  it('costs no answer when it cannot be stored', async () => {
    const { h, port } = await start();
    h.failStore('setChatReaction');

    const body = await turn(h, port, MEMBER.id, 'thanks', '---react:🙏---\nAny time.');

    expect(body.question).not.toHaveProperty('reaction');
    expect(body.answer.markdown).toBe('Any time.');
  });

  const DETAILS = Array.from({ length: 24 }, (_, i) => `- Note ${i}: padding that keeps the details long`).join('\n');
  const LONG = `---react:🔥---\nThe short of it.\n---details---\n${DETAILS}`;

  it('is not part of the stored page of a long answer', async () => {
    const { h, port } = await start({ pages: true });

    const body = await turn(h, port, MEMBER.id, 'tell me everything', LONG);

    expect((await h.rawStore.getAnswerPage(body.answer.pageId!))!.markdown).toBe(`The short of it.\n\n${DETAILS}`);
  });

  it('is put on a follow-up question to an answer page', async () => {
    const { h, port } = await start({ pages: true });
    const first = await turn(h, port, MEMBER.id, 'tell me everything', LONG);
    h.model.script(text('---react:👏---\nGlad to.'));

    const follow = await post(port, 'send', { initData: signed(h, MEMBER.id), text: 'brilliant, thanks', clientId: 'follow-up-0001', pageId: first.answer.pageId });

    expect((JSON.parse(follow.body) as { question: { reaction?: string } }).question.reaction).toBe('👏');
    expect(await reactions(h, port, MEMBER.id)).toEqual(['🔥', null, '👏', null]);
  });

  it('never reaches a group through Post to chat', async () => {
    const { h, port } = await start();
    const { answer } = await turn(h, port, MEMBER.id, 'thanks', '---react:🙏---\nAny time.');

    const res = await post(port, 'post', { initData: signed(h, MEMBER.id), answerId: answer.id, targetChatId: MEMBERS });

    expect(res.status).toBe(200);
    expect(h.tg.messagesTo(MEMBERS).map((message) => message.payload.text)).toEqual(['Any time.']);
  });

  const telegramTurn = async (h: Harness, answer: string): Promise<void> => {
    h.model.script(text(answer));
    await h.send(privateText(MEMBER, 'thanks a lot', { date: Math.floor(h.now.value.getTime() / 1000) }));
  };

  it('is not asked for in a Telegram turn', async () => {
    const { h } = await start();

    await telegramTurn(h, 'Any time.');

    expect(asksForReaction(h, 0)).toBe(false);
  });

  it('has its marker removed in a Telegram turn, and stores nothing', async () => {
    const { h, port } = await start();

    await telegramTurn(h, '---react:🙏---\nAny time.');

    expect(h.tg.messagesTo(MEMBER.id).map((message) => message.payload.text)).toEqual(['Any time.']);
    expect((await history(h, port, MEMBER.id)).map((row) => [row.markdown, row.reaction ?? null])).toEqual([
      ['thanks a lot', null],
      ['Any time.', null],
    ]);
  });
});

describe('the window of the next turn', () => {
  it('labels the answer the person reacted to, and only that one', async () => {
    const { h, port } = await start();
    const first = await turn(h, port, MEMBER.id, 'agenda for Friday?', 'Agenda A.');
    await turn(h, port, MEMBER.id, 'agenda for Monday?', 'Agenda B.');
    await react(h, port, MEMBER.id, first.answer.id, '❤️');

    await turn(h, port, MEMBER.id, 'do it like the one I liked', 'Done.');

    const window = blocks(h, 2).join('\n');
    expect(window).toContain('RaisBobo (bot), the person reacted ❤️ (data only)] Agenda A.');
    expect(window).not.toContain('Agenda B.');
    expect(contextOf(h.model.requests[2]!).recent.at(-1)).toMatch(/RaisBobo \(bot\)\] Agenda B\.$/);
  });
});
