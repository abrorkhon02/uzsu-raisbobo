import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyInitData } from '../../src/pages/initData';

const TOKEN = '123456:TEST-token-for-unit-tests';
const NOW = new Date(Date.UTC(2026, 11, 21, 12, 0, 0));
const NOW_S = Math.floor(NOW.getTime() / 1000);

/** Signs fields the way Telegram does for a Mini App launch. */
function signed(fields: Record<string, string>, token = TOKEN): string {
  const check = Object.keys(fields)
    .sort()
    .map((key) => `${key}=${fields[key]}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  const hash = createHmac('sha256', secret).update(check).digest('hex');
  return new URLSearchParams({ ...fields, hash }).toString();
}

const USER = JSON.stringify({ id: 7006, first_name: 'Test' });

describe('Telegram Mini App sign-in', () => {
  it('accepts a fresh sign-in and names the user', () => {
    expect(verifyInitData(signed({ auth_date: String(NOW_S - 60), query_id: 'AAE1', user: USER }), TOKEN, NOW)).toEqual({ userId: 7006 });
  });

  it('refuses a changed field', () => {
    const data = signed({ auth_date: String(NOW_S - 60), user: USER }).replace('7006', '7001');
    expect(verifyInitData(data, TOKEN, NOW)).toBeNull();
  });

  it('refuses a sign-in made with another bot token', () => {
    expect(verifyInitData(signed({ auth_date: String(NOW_S - 60), user: USER }, '999:other'), TOKEN, NOW)).toBeNull();
  });

  it('refuses a sign-in older than a day', () => {
    expect(verifyInitData(signed({ auth_date: String(NOW_S - 24 * 3600 - 1), user: USER }), TOKEN, NOW)).toBeNull();
    expect(verifyInitData(signed({ auth_date: String(NOW_S - 24 * 3600 + 60), user: USER }), TOKEN, NOW)).toEqual({ userId: 7006 });
  });

  it('refuses a sign-in dated in the future', () => {
    expect(verifyInitData(signed({ auth_date: String(NOW_S + 120), user: USER }), TOKEN, NOW)).toBeNull();
  });

  it('refuses a sign-in without a user', () => {
    expect(verifyInitData(signed({ auth_date: String(NOW_S - 60), chat_instance: '42' }), TOKEN, NOW)).toBeNull();
  });

  it('refuses a missing hash and an empty string', () => {
    expect(verifyInitData(`auth_date=${NOW_S}&user=${encodeURIComponent(USER)}`, TOKEN, NOW)).toBeNull();
    expect(verifyInitData('', TOKEN, NOW)).toBeNull();
  });
});
