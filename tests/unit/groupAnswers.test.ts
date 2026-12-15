import { describe, expect, it } from 'vitest';
import { GROUP_ANSWER_LIMIT, GroupAnswers } from '../../src/bot/answers';

describe('GroupAnswers', () => {
  it('remembers an answer by chat and message id', () => {
    const answers = new GroupAnswers();
    answers.add(-100, 7);
    expect(answers.has(-100, 7)).toBe(true);
    expect(answers.has(-100, 8)).toBe(false);
    expect(answers.has(-200, 7)).toBe(false);
  });

  it('keeps the newest 2000 answers and forgets the oldest first', () => {
    expect(GROUP_ANSWER_LIMIT).toBe(2000);
    const answers = new GroupAnswers();
    for (let id = 1; id <= 2001; id += 1) answers.add(-100, id);
    expect(answers.has(-100, 1)).toBe(false);
    expect(answers.has(-100, 2)).toBe(true);
    expect(answers.has(-100, 2001)).toBe(true);
  });

  it('counts a repeated id as new, so a refreshed answer outlives older ones', () => {
    const answers = new GroupAnswers(3);
    answers.add(-100, 1);
    answers.add(-100, 2);
    answers.add(-100, 3);
    answers.add(-100, 1);
    answers.add(-100, 4);
    expect(answers.has(-100, 1)).toBe(true);
    expect(answers.has(-100, 2)).toBe(false);
  });
});
