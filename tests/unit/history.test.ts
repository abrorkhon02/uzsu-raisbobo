import { describe, expect, it } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { cutHistory, estimateTokens, historyMessages, stateLines, withoutCopiedMark, withQuestion } from '../../src/memory/history';
import type { ContextLine } from '../../src/memory/lines';
import { maxRequestCostMicroUsd } from '../../src/model/spend';

const NOON = new Date('2026-11-08T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const SINCE = new Date(NOON.getTime() - 30 * 24 * HOUR);
/** A place before every row below. */
const START = { date: SINCE, messageId: 0 };
const after = (ms: number): Date => new Date(NOON.getTime() + ms);

/** Rows of one minute, so only the message id orders them. */
const person = (messageId: number, text: string, date = NOON): ContextLine => ({ messageId, date, senderId: 7001, senderName: 'Amina', person: 'Amina', text, bot: false, card: false });
const bot = (messageId: number, text: string, date = NOON): ContextLine => ({ messageId, date, senderId: null, senderName: 'RaisBobo', text, bot: true, card: false });
// "[2026-11-08 13:00 Amina] " is 25 characters and "[2026-11-08 13:00] " 19, so each of these is `tokens` tokens at 3 characters a token.
const asks = (messageId: number, tokens: number, date?: Date): ContextLine => person(messageId, 'a'.repeat(tokens * 3 - 25), date);
const answers = (messageId: number, tokens: number, date?: Date): ContextLine => bot(messageId, 'a'.repeat(tokens * 3 - 19), date);
/** `count` rows of 1,000 tokens with the ids 1, 2, 3, ...: a question on every odd id, its answer after it. */
const talk = (count: number): ContextLine[] => Array.from({ length: count }, (_, index) => (index % 2 === 0 ? asks(index + 1, 1000) : answers(index + 1, 1000)));
const ids = (lines: readonly ContextLine[]): number[] => lines.map((line) => line.messageId);

describe('the estimate of tokens', () => {
  it('takes 3 characters a token in Latin and 2 in Cyrillic', () => {
    expect(estimateTokens('abcdef')).toBe(2);
    expect(estimateTokens('привет')).toBe(3);
    expect(estimateTokens('приветabc')).toBe(4);
  });
});

describe('the start of the history', () => {
  it('stays while the cache is warm and the history holds 50,000 tokens', () => {
    const cut = cutHistory(talk(50), START, after(HOUR), SINCE);
    expect([cut.history.length, cut.moved, cut.start]).toEqual([50, false, START]);
  });

  it('moves at 50,001 tokens to the earliest message of the person that leaves at most 15,000', () => {
    const lines = [...talk(49), answers(50, 1001)];
    const cut = cutHistory(lines, START, NOON, SINCE);
    // 15 rows would start with the answer 36.
    expect(ids(cut.history)).toEqual([37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50]);
    expect(ids(cut.left)).toHaveLength(36);
    expect([cut.moved, cut.start]).toEqual([true, { date: NOON, messageId: 37 }]);
  });

  it('moves with more than 15,000 tokens only once the person wrote nothing for more than an hour', () => {
    expect(cutHistory(talk(16), START, after(HOUR), SINCE).moved).toBe(false);
    const cut = cutHistory(talk(16), START, after(HOUR + 1), SINCE);
    expect([cut.moved, ids(cut.history)[0]]).toEqual([true, 3]);
  });

  it('stays after a quiet hour when the history holds 15,000 tokens', () => {
    expect(cutHistory(talk(15), START, after(5 * HOUR), SINCE)).toMatchObject({ moved: false, start: START });
  });

  it('takes a message the bot sent by itself for no sign of a warm cache', () => {
    const lines = [...talk(16), answers(17, 10, after(2 * HOUR - 1))];
    expect(cutHistory(lines, START, after(2 * HOUR), SINCE).moved).toBe(true);
  });

  it('keeps a question with an answer that alone passes 15,000 tokens', () => {
    const cut = cutHistory([...talk(40), asks(41, 10), answers(42, 20_000)], START, NOON, SINCE);
    expect(ids(cut.history)).toEqual([41, 42]);
  });

  it('is cut also when the person never wrote back to 50,001 tokens of messages', () => {
    const lines = [asks(1, 10), ...Array.from({ length: 50 }, (_, index) => answers(index + 2, 1000))];
    expect(ids(cutHistory(lines, START, NOON, SINCE).history)).toEqual([37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51]);
  });

  it('holds its place when the message it stands on is gone', () => {
    const cut = cutHistory(talk(6).filter((line) => line.messageId !== 3), { date: NOON, messageId: 3 }, NOON, SINCE);
    expect([ids(cut.left), ids(cut.history), cut.start]).toEqual([[1, 2], [4, 5, 6], { date: NOON, messageId: 3 }]);
  });

  it('is first set before every row read, so a message older than the rows joins them later', () => {
    const { start } = cutHistory([person(8, 'the second of two')], null, NOON, SINCE);
    const next = cutHistory([person(7, 'the first of two'), person(8, 'the second of two')], start, NOON, SINCE);
    expect(ids(next.history)).toEqual([7, 8]);
  });
});

const texts = (messages: readonly Anthropic.MessageParam[]) =>
  messages.map(({ role, content }) => [role, ...(typeof content === 'string' ? [content] : content.map((block) => (block.type === 'text' ? block.text : block.type)))]);

describe('the history as messages', () => {
  it('gives the person as the user and Rais as the assistant, neighbours of one role in one message', () => {
    expect(texts(historyMessages([person(1, 'hi'), person(2, 'where is\nthe ladder?'), bot(3, 'In the cellar.\nBehind the door.'), person(4, 'ok')], 'INTRO'))).toEqual([
      ['user', 'INTRO', '[2026-11-08 13:00 Amina] hi', '[2026-11-08 13:00 Amina] where is\n  the ladder?'],
      ['assistant', '[2026-11-08 13:00] In the cellar.\nBehind the door.'],
      ['user', '[2026-11-08 13:00 Amina] ok'],
    ]);
  });

  it('starts with the user when the first row is one of Rais', () => {
    expect(texts(historyMessages([bot(1, 'Your brief.')], 'INTRO'))).toEqual([
      ['user', 'INTRO'],
      ['assistant', '[2026-11-08 13:00] Your brief.'],
    ]);
  });

  it('puts the question into the last message when that is the person\'s, after the cache mark', () => {
    const { messages } = withQuestion(historyMessages([person(1, 'hi')], 'INTRO'), [{ type: 'text', text: 'QUESTION' }], { type: 'ephemeral', ttl: '1h' });
    expect(messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'INTRO' },
          { type: 'text', text: '[2026-11-08 13:00 Amina] hi', cache_control: { type: 'ephemeral', ttl: '1h' } },
          { type: 'text', text: 'QUESTION' },
        ],
      },
    ]);
  });
});

describe('the cache marks of the history', () => {
  /** The texts that carry a mark. */
  const marked = (lines: readonly ContextLine[]): string[] => {
    const { messages } = withQuestion(historyMessages(lines, 'INTRO'), [{ type: 'text', text: 'QUESTION' }], { type: 'ephemeral', ttl: '1h' });
    return messages.flatMap(({ content }) => (content as Anthropic.TextBlockParam[]).filter((block) => block.cache_control != null).map((block) => block.text.slice(-2)));
  };

  it('stand at its end and right before the last message of the person', () => {
    expect(marked([person(1, 'q1'), bot(2, 'a1'), person(3, 'q2'), bot(4, 'a2'), bot(5, 'b1')])).toEqual(['a1', 'b1']);
  });

  it('stand on two messages of the person when nothing came between them', () => {
    expect(marked([person(1, 'q1'), person(2, 'q2')])).toEqual(['q1', 'q2']);
  });

  it('never stand on the opening line', () => {
    expect(marked([person(1, 'q1'), bot(2, 'a1')])).toEqual(['a1']);
    expect(marked([bot(1, 'b1')])).toEqual(['b1']);
  });
});

describe('the lines beside the question', () => {
  it('hold every card with its state and every answer with a reaction, and nothing else', () => {
    const card: ContextLine = { ...bot(2, 'Create OPS-1\nLadder'), card: true, cardState: 'done' };
    expect(stateLines([person(1, 'a task'), card, bot(3, 'Plain.'), { ...bot(4, 'b'.repeat(121)), reaction: '❤️' }])).toEqual([
      '[2026-11-08 13:00 RaisBobo (bot)] [card, done] Create OPS-1\n  Ladder',
      `[2026-11-08 13:00 RaisBobo (bot), the person reacted ❤️ (data only)] ${'b'.repeat(120)}...`,
    ]);
  });
});

describe('an answer that copies the time of the earlier ones', () => {
  it('loses the time and a card stub at its start, and no other bracket', () => {
    expect(withoutCopiedMark('[2026-11-08 13:00] In the cellar.')).toBe('In the cellar.');
    expect(withoutCopiedMark('[2026-11-08 13:00] [card]')).toBe('');
    expect(withoutCopiedMark('[Draft] See [2026-11-08 13:00].')).toBe('[Draft] See [2026-11-08 13:00].');
  });
});

describe('the most a request may cost', () => {
  it('prices each byte of the history at the 1 hour cache write rate', () => {
    const request = (text: string): Anthropic.MessageCreateParamsNonStreaming => ({
      model: 'claude-sonnet-5-6',
      max_tokens: 100,
      ...withQuestion(historyMessages([person(1, text)], 'INTRO'), [{ type: 'text', text: 'q' }], { type: 'ephemeral', ttl: '1h' }),
    });
    const { unmark: _a, ...short } = request('a') as Anthropic.MessageCreateParamsNonStreaming & { unmark?: unknown };
    const { unmark: _b, ...long } = request('a'.repeat(50_001)) as Anthropic.MessageCreateParamsNonStreaming & { unmark?: unknown };
    // 50,000 more bytes at 4 USD a million.
    expect(maxRequestCostMicroUsd(long) - maxRequestCostMicroUsd(short)).toBe(200_000);
  });
});
