import { describe, expect, it } from 'vitest';
import { inputSchemas } from '../../src/tools/definitions';

// A message ref is `<chatId>:<messageId>` as search_chat_memory returns it;
// both tools that take one share the schema.

const forget = (ref: string) => inputSchemas.forget_message.safeParse({ ref });
const save = (ref: string) => inputSchemas.save_to_knowledge.safeParse({ text: 'A fact.', ref });

describe('a message ref', () => {
  it.each(['-1001000000777:45', '7001:1', '-5:2147483647'])('accepts %s', (ref) => {
    expect(forget(ref).success).toBe(true);
    expect(save(ref).success).toBe(true);
  });

  it.each([
    ['chat 0', '0:45'],
    ['negative chat 0', '-0:45'],
    ['message 0', '-1001000000777:0'],
    ['message 2147483648', '-1001000000777:2147483648'],
    ['a chat id that is not a safe integer', '-9999999999999999:45'],
    ['no message id', '-1001000000777:'],
    ['text', 'latest'],
  ])('refuses %s', (_name, ref) => {
    expect(forget(ref).success).toBe(false);
    expect(save(ref).success).toBe(false);
  });

  it('trims the ref and may be left out', () => {
    expect(forget('  -1001000000777:45 ')).toMatchObject({ success: true, data: { ref: '-1001000000777:45' } });
    expect(inputSchemas.forget_message.safeParse({}).success).toBe(true);
  });
});
