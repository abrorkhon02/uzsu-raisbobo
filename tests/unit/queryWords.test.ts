import { describe, expect, it } from 'vitest';
import { inputSchemas, queryWords } from '../../src/tools/definitions';

describe('queryWords', () => {
  it('keeps the first spelling of each distinct word, case ignored, in order', () => {
    expect(queryWords('  SPRING   poster  spring ')).toEqual(['SPRING', 'poster']);
  });
});

describe('list_issues query word cap', () => {
  it('accepts six distinct words and rejects seven', () => {
    expect(inputSchemas.list_issues.safeParse({ query: 'a1 b2 c3 d4 e5 f6' }).success).toBe(true);
    const seven = inputSchemas.list_issues.safeParse({ query: 'a1 b2 c3 d4 e5 f6 g7' });
    expect(seven.success).toBe(false);
    expect(seven.error?.issues[0]?.message).toBe('query must have at most 6 different words');
  });

  it('counts repeated words once', () => {
    expect(inputSchemas.list_issues.safeParse({ query: 'a1 b2 c3 d4 e5 f6 a1 A1' }).success).toBe(true);
  });
});
