import { describe, expect, it } from 'vitest';
import { groupMessageUrl } from '../../src/format/links';

describe('groupMessageUrl', () => {
  it('drops the -100 prefix of a supergroup id and adds the topic and the message', () => {
    expect(groupMessageUrl(-1001000000300, 11, 57)).toBe('https://t.me/c/1000000300/11/57');
    expect(groupMessageUrl(-1002345678901, 2, 9)).toBe('https://t.me/c/2345678901/2/9');
  });

  it('leaves the topic out for a supergroup without topics', () => {
    expect(groupMessageUrl(-1001000000300, null, 57)).toBe('https://t.me/c/1000000300/57');
  });

  it('has no link for a chat that is not a supergroup', () => {
    expect(groupMessageUrl(-4711, 2, 9)).toBeNull();
    expect(groupMessageUrl(7001, 2, 9)).toBeNull();
  });
});
