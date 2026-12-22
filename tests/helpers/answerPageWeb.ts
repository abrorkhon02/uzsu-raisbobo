import { createHmac } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import type { Api } from 'grammy';
import { Access } from '../../src/access';
import { parseAccessRegister } from '../../src/accessRegister';
import { createLogger } from '../../src/logger';
import { People } from '../../src/people';
import type { AnswerPage } from '../../src/store/types';

export const TOKEN = '123456:TEST-token-for-page-api';
export const NOW = new Date('2026-12-21T10:00:00.000Z');
export const NOW_S = Math.floor(NOW.getTime() / 1000);
export const DAY = 24 * 60 * 60 * 1000;

export const EXEC_GROUP = -1001000000001;
export const MEMBERS_GROUP = -1001000000003;
export const SECOND_EXEC_GROUP = -1001000000002;
export const EXEC = 7001;
export const EXEC_TWO = 7002;
export const OFFICER = 7005;
export const MEMBER = 7006;
export const STRANGER = 7099;

const people = new People([
  { name: 'Amina', telegramId: EXEC, linearEmail: 'amina@uzsu.example' },
  { name: 'Bobur', telegramId: EXEC_TWO, linearEmail: 'bobur@uzsu.example' },
]);
const register = parseAccessRegister(
  JSON.stringify({
    groups: [
      { key: 'superheroes', chatId: EXEC_GROUP, country: 'DE', kind: 'exec' },
      { key: 'uk-superheroes', chatId: SECOND_EXEC_GROUP, country: 'UK', kind: 'exec' },
      { key: 'de-members', chatId: MEMBERS_GROUP, country: 'DE', kind: 'members' },
    ],
    exec: [EXEC, EXEC_TWO],
    owner: EXEC,
    members: { dailyRequests: 10 },
  }),
  { people, groupChatId: EXEC_GROUP },
);

/** Telegram answers getChatMember from a table keyed "chat:user"; a missing key is "left". */
const STATUSES: Record<string, string> = {
  [`${EXEC_GROUP}:${EXEC}`]: 'member',
  [`${EXEC_GROUP}:${OFFICER}`]: 'administrator',
  [`${SECOND_EXEC_GROUP}:${EXEC_TWO}`]: 'member',
  [`${MEMBERS_GROUP}:${MEMBER}`]: 'member',
};
/** An Access over the STATUSES table; `onLookup` runs at every getChatMember call Telegram is asked. */
export function accessWith(onLookup?: () => void): Access {
  const telegram = {
    getChatMember: (chatId: number, userId: number) => {
      onLookup?.();
      return Promise.resolve({ status: STATUSES[`${chatId}:${userId}`] ?? 'left' });
    },
  } as unknown as Api;
  return new Access({ api: telegram, people, register, clock: () => NOW, logger: createLogger('silent') });
}
export const access = accessWith();

export function signed(userId: number, token = TOKEN): string {
  const fields: Record<string, string> = { auth_date: String(NOW_S - 60), user: JSON.stringify({ id: userId, first_name: 'Test' }) };
  const check = Object.keys(fields)
    .sort()
    .map((key) => `${key}=${fields[key]}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  return new URLSearchParams({ ...fields, hash: createHmac('sha256', secret).update(check).digest('hex') }).toString();
}

export function page(id: string, overrides: Partial<Exclude<AnswerPage, { kind: 'summary' }>> = {}): AnswerPage {
  return {
    id,
    chatId: EXEC_GROUP,
    askerId: EXEC,
    threadId: null,
    requiredTier: 'exec',
    posted: false,
    question: 'Who is on the Bonn team?',
    markdown: 'Summary.\n\n- Aziza\n- Bek',
    createdAt: new Date(NOW.getTime() - 2 * DAY),
    ...overrides,
  };
}

export interface Raw {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

export function send(port: number, method: string, path: string, body: string | null, headers: Record<string, string> = {}): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers: { connection: 'close', ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
