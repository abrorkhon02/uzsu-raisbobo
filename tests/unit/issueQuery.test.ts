import { describe, expect, it } from 'vitest';
import { inputSchemas } from '../../src/tools/definitions';

const parse = (query: string) => inputSchemas.list_issues.safeParse({ query });

describe('list_issues query', () => {
  it('accepts 2 to 64 characters and trims them', () => {
    expect(parse('  Weihnachtsmarkt ')).toMatchObject({ success: true, data: { query: 'Weihnachtsmarkt' } });
    expect(parse('ab').success).toBe(true);
    expect(parse('x'.repeat(64)).success).toBe(true);
  });

  it('rejects 1 and 65 characters', () => {
    expect(parse('a').success).toBe(false);
    expect(parse('x'.repeat(65)).success).toBe(false);
  });
});
