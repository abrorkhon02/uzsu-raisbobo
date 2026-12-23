import { describe, expect, it } from 'vitest';
import { answerShapes, type ReadAnswer } from '../../src/pages/wholeAnswers';

// How an answer shows in the Mini App: whole or in part, and with which way into a thread.

const LIST = '- one\n- two\n- three\n- four';
/** Text of `length` characters as a reader sees them, ending in a list of four items (18 characters and a line break). */
const listed = (length: number): string => `${'x'.repeat(length - 19)}\n\n${LIST}`;
const minute = (at: number): Date => new Date(Date.UTC(2026, 11, 23, 9, at));
const answer = (id: number, text: string | undefined, over: Partial<ReadAnswer> = {}): ReadAnswer => ({ id, at: minute(id), text, ...over });
const inMain = (text: string | undefined) => answerShapes([answer(1, text)], true).get(1);
const offers = (answers: ReadAnswer[]) => [...answerShapes(answers, true)].flatMap(([id, { thread }]) => (thread === 'offer' ? [id] : []));

const x = 'x'.repeat(700);

describe('an answer in the main chat', () => {
  it.each([
    ['1,200 characters', 'x'.repeat(1200), { whole: true }],
    ['1,201 characters', 'x'.repeat(1201), { whole: false, thread: 'button' }],
    ['599 characters with a list of four', listed(599), { whole: true }],
    ['600 characters with a list of four', listed(600), { whole: true, thread: 'offer' }],
    ['1,200 characters with a list of four', listed(1200), { whole: true, thread: 'offer' }],
    ['1,201 characters with a list of four', listed(1201), { whole: false, thread: 'button' }],
    ['a list of three', `${x}\n\n- one\n- two\n- three`, { whole: true }],
    ['a list of four with blank and indented lines between its items', `${x}\n\n1. one\n\n2. two\n   more of two\n3. three\n4. four`, { whole: true, thread: 'offer' }],
    ['two lists of two', `${x}\n\n- one\n- two\n\nAnd then:\n\n- three\n- four`, { whole: true }],
    ['a table', `${x}\n\n| Hall | Seats |\n| --- | --- |\n| B | 120 |`, { whole: true, thread: 'offer' }],
    ['one heading', `## Hall\n\n${x}`, { whole: true }],
    ['two headings', `## Hall\n\n${x}\n\n## Food\n\nSoup.`, { whole: true, thread: 'offer' }],
    ['two titles in bold', `**Hall:**\n\n${x}\n\n**Food**\n\nSoup.`, { whole: true, thread: 'offer' }],
    ['bold words inside its sentences', `**Hall** B.\n\n${x}\n\n**Food** is soup.`, { whole: true }],
    ['a list of four inside code', `${x}\n\n\`\`\`\n${LIST}\n\`\`\``, { whole: true }],
    ['a page that is gone or closed', undefined, { whole: false }],
  ])('of %s', (_name, text, shape) => {
    expect(inMain(text)).toEqual(shape);
  });

  it('is measured without its markup, its addresses and the links that go to its sources', () => {
    const address = `https://example.org/${'y'.repeat(80)}`;
    expect(inMain(`**${'x'.repeat(1195)}** [hall](${address}) ([Seats](${address}), [Food](${address}))`)).toEqual({ whole: true });
    expect(inMain(`**${'x'.repeat(1196)}** [hall](${address}) ([Seats](${address}), [Food](${address}))`)).toEqual({ whole: false, thread: 'button' });
  });
});

describe('an offer of a thread', () => {
  const long = listed(700);

  it('does not come right after one that was ignored, and comes again after that', () => {
    expect(offers([answer(1, long), answer(2, long), answer(3, long), answer(4, long)])).toEqual([1, 3]);
  });

  it('comes again after an answer without one', () => {
    expect(offers([answer(1, long), answer(2, 'Yes.'), answer(3, long)])).toEqual([1, 3]);
  });

  it('comes again when a thread was started from the one before, whose own offer goes', () => {
    expect(offers([answer(1, long, { threadAt: minute(2) }), answer(2, long)])).toEqual([2]);
  });

  it('does not appear under an old answer when a thread is started above it later', () => {
    expect(offers([answer(1, long, { threadAt: minute(3) }), answer(2, long)])).toEqual([]);
  });
});

describe('an answer of a separate chat or a thread', () => {
  it('is whole at any length and never leads into a thread', () => {
    expect([...answerShapes([answer(1, listed(700)), answer(2, 'x'.repeat(5000)), answer(3, undefined)], false)]).toEqual([
      [1, { whole: true }],
      [2, { whole: true }],
      [3, { whole: false }],
    ]);
  });
});
