import { describe, expect, it } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { cutHistory, uncachedCut, estimateTokens, historyMessages, requestMessages, stateLines, withoutCopiedMark } from '../../src/memory/history';
import type { ContextLine } from '../../src/memory/lines';

const NOON = new Date('2026-11-08T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const SINCE = new Date(NOON.getTime() - 30 * 24 * HOUR);
/** A place before every row below. */
const START = { date: SINCE, messageId: 0 };
const after = (ms: number): Date => new Date(NOON.getTime() + ms);

/** Rows of one minute, so only the message id orders them. */
const person = (messageId: number, text: string, date = NOON): ContextLine => ({ messageId, date, senderId: 7001, senderName: 'Amina', person: 'Amina', text, bot: false, card: false });
const bot = (messageId: number, text: string, date = NOON): ContextLine => ({ messageId, date, senderId: null, senderName: 'RaisBobo', text, bot: true, card: false });
// "[2026-11-08 13:00 Amina] " and the line break are 26 characters and "[2026-11-08 13:00] " 19, so each of these is `tokens` tokens at 3 characters a token.
const asks = (messageId: number, tokens: number, date?: Date): ContextLine => person(messageId, 'a'.repeat(tokens * 3 - 26), date);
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

describe('the history of a turn that can not read the cache', () => {
  it('is the newest 15,000 tokens although the cache is warm', () => {
    const { history } = cutHistory(talk(20), START, NOON, SINCE);
    expect(ids(history)).toHaveLength(20);
    expect(ids(history.slice(uncachedCut(history, NOON)))).toEqual([7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  });
});

describe('the history as messages', () => {
  it('gives the person as the user and Rais as the assistant, neighbours of one role in one message', () => {
    expect(texts(historyMessages([person(1, 'hi'), person(2, 'where is\nthe ladder?'), bot(3, 'In the cellar.\nBehind the door.'), person(4, 'ok')], 'INTRO'))).toEqual([
      ['user', 'INTRO\n', '[2026-11-08 13:00 Amina] hi\n', '[2026-11-08 13:00 Amina] where is\n  the ladder?\n'],
      ['assistant', '[2026-11-08 13:00] In the cellar.\nBehind the door.'],
      ['user', '[2026-11-08 13:00 Amina] ok\n'],
    ]);
  });

  it('starts with the user when the first row is one of Rais', () => {
    expect(texts(historyMessages([bot(1, 'Your brief.')], 'INTRO'))).toEqual([
      ['user', 'INTRO\n'],
      ['assistant', '[2026-11-08 13:00] Your brief.'],
    ]);
  });

  it('puts the question into the last message when that is the person\'s, after the cache mark', () => {
    const messages = requestMessages(historyMessages([person(1, 'hi')], 'INTRO'), [{ type: 'text', text: 'QUESTION' }], [], { type: 'ephemeral', ttl: '1h' });
    expect(messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'INTRO\n' },
          { type: 'text', text: '[2026-11-08 13:00 Amina] hi\n', cache_control: { type: 'ephemeral', ttl: '1h' } },
          { type: 'text', text: 'QUESTION' },
        ],
      },
    ]);
  });
});

describe('the cache marks of the history', () => {
  /** The texts that carry a mark. */
  const marked = (lines: readonly ContextLine[]): string[] => {
    const messages = requestMessages(historyMessages(lines, 'INTRO'), [{ type: 'text', text: 'QUESTION' }], [], { type: 'ephemeral', ttl: '1h' });
    return messages.flatMap(({ content }) => (content as Anthropic.TextBlockParam[]).filter((block) => block.cache_control != null).map((block) => block.text.trimEnd().slice(-2)));
  };

  it('stand at its end and right before the last run of the person', () => {
    expect(marked([person(1, 'q1'), bot(2, 'a1'), person(3, 'q2'), bot(4, 'a2'), bot(5, 'b1')])).toEqual(['a1', 'b1']);
  });

  it('stand before all 25 messages the person sent in a row, where the history of the turn before ended', () => {
    const run = Array.from({ length: 25 }, (_, index) => person(index + 3, `r${index % 10}`));
    expect(marked([person(1, 'q1'), bot(2, 'a1'), ...run, bot(28, 'a2')])).toEqual(['a1', 'a2']);
  });

  it('never stand on the opening line', () => {
    expect(marked([person(1, 'q1'), bot(2, 'a1')])).toEqual(['a1']);
    expect(marked([person(1, 'q1'), person(2, 'q2')])).toEqual(['q2']);
    expect(marked([bot(1, 'b1')])).toEqual(['b1']);
  });
});

describe('the lines beside the question', () => {
  const card = (messageId: number, over: Partial<ContextLine>): ContextLine => ({ ...bot(messageId, `Create OPS-${messageId}\nLadder`), card: true, ...over });
  const told = (over: Partial<ContextLine>, now = NOON): string[] => stateLines([card(2, over)], now);

  it('hold a card with its state and every answer with a reaction, and nothing else', () => {
    expect(stateLines([person(1, 'a task'), card(2, { cardState: 'done', cardEndedAt: NOON }), bot(3, 'Plain.'), { ...bot(4, 'In the cellar.'), reaction: '❤️' }], NOON)).toEqual([
      '[2026-11-08 13:00 RaisBobo (bot)] [card, done] Create OPS-2\n  Ladder',
      '[2026-11-08 13:00 RaisBobo (bot), the person reacted ❤️ (data only)] In the cellar.',
    ]);
  });

  it('hold a card that waits or runs however old it is', () => {
    expect(told({ cardState: 'pending' }, after(100 * HOUR))).toEqual(['[2026-11-08 13:00 RaisBobo (bot)] [card, waiting] Create OPS-2\n  Ladder']);
    expect(told({ cardState: 'running' }, after(100 * HOUR))).toEqual(['[2026-11-08 13:00 RaisBobo (bot)] [card, running] Create OPS-2\n  Ladder']);
  });

  it('hold a card for 24 hours after its end and not a moment longer', () => {
    expect(told({ cardState: 'cancelled', cardEndedAt: NOON }, after(24 * HOUR))).toHaveLength(1);
    expect(told({ cardState: 'cancelled', cardEndedAt: NOON }, after(24 * HOUR + 1))).toEqual([]);
  });

  it('hold no card whose action is no longer kept, also one with a reaction', () => {
    expect(told({ reaction: '👍' })).toEqual([]);
  });

  it('cut a long answer before an emoji, never through it', () => {
    expect(stateLines([{ ...bot(4, `${'b'.repeat(119)}👍 and more`), reaction: '❤️' }], NOON)).toEqual([`[2026-11-08 13:00 RaisBobo (bot), the person reacted ❤️ (data only)] ${'b'.repeat(119)}…`]);
  });
});

describe('an answer that copies the time of the earlier ones', () => {
  const clean = (answer: string): string => withoutCopiedMark(answer, new Set(['2026-11-08 13:00']));

  it('loses a time one of the messages carries, and the card stub after it', () => {
    expect(clean('[2026-11-08 13:00] In the cellar.')).toBe('In the cellar.');
    expect(clean('[2026-11-08 13:00] [card]')).toBe('');
    expect(clean('[Draft] See [2026-11-08 13:00].')).toBe('[Draft] See [2026-11-08 13:00].');
  });

  it('keeps a time of its own, as at the head of a schedule', () => {
    expect(clean('[2026-11-09 15:00] Call Ali\n[2026-11-10 10:00] Board meeting')).toBe('[2026-11-09 15:00] Call Ali\n[2026-11-10 10:00] Board meeting');
  });

  it('loses a bare card stub, and no link of that name', () => {
    expect(clean('[card] Create OPS-5: ladder')).toBe('Create OPS-5: ladder');
    expect(clean('[card](https://example.org/card)')).toBe('[card](https://example.org/card)');
  });
});
