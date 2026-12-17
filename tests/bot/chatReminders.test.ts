import { Writable } from 'node:stream';
import { GrammyError } from 'grammy';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { nextReminderDue, runChatReminderTick, REMINDER_OVERDUE_MS } from '../../src/chatReminders';
import { addBerlinDays } from '../../src/clock';
import { createLogger } from '../../src/logger';
import { REMINDER_CLAIM_LEASE_MS, type NewChatReminder, type Store } from '../../src/store/types';
import { makeStore, testPrisma, usingPrisma } from '../helpers/harness';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const CHAT = -1001000000555;
const T0 = new Date('2026-12-17T09:00:00.000Z');

interface Sent {
  chatId: number;
  text: string;
  threadId: number | undefined;
}

class FakeApi {
  readonly sent: Sent[] = [];
  /** Errors thrown by the next sends, in order. */
  failures: Error[] = [];
  calls = 0;
  sendMessage = (chatId: number | string, text: string, other?: { message_thread_id?: number }): Promise<{ message_id: number }> => {
    this.calls += 1;
    const failure = this.failures.shift();
    if (failure) return Promise.reject(failure);
    this.sent.push({ chatId: Number(chatId), text, threadId: other?.message_thread_id });
    return Promise.resolve({ message_id: this.calls });
  };
}

let store: Store;
let api: FakeApi;
let now: Date;
let logs: string[];

beforeEach(async () => {
  store = await makeStore();
  api = new FakeApi();
  now = T0;
  logs = [];
});

function tick(): ReturnType<typeof runChatReminderTick> {
  const sink = new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      logs.push(chunk.toString());
      callback();
    },
  });
  return runChatReminderTick({ store, api: api as never, logger: createLogger('trace', sink), clock: () => now });
}

function reminder(over: Partial<NewChatReminder> = {}): NewChatReminder {
  return { chatId: CHAT, threadId: 12, createdBy: 7001, createdByTier: 'exec', text: 'Bring the <laptop> & the badge', dueAt: T0, repeat: 'none', createdAt: new Date(T0.getTime() - DAY), ...over };
}

function grammy(code: number, description: string): GrammyError {
  return new GrammyError('sendMessage failed', { ok: false, error_code: code, description }, 'sendMessage', {});
}

function active(): Promise<Awaited<ReturnType<Store['listActiveChatReminders']>>> {
  return store.listActiveChatReminders({});
}

describe('chat reminder delivery', () => {
  it('sends a due reminder once, with the exact escaped text, in its chat and topic', async () => {
    await store.createChatReminder(reminder());

    await tick();
    await tick();

    expect(api.sent).toEqual([{ chatId: CHAT, text: '⏰ Bring the &lt;laptop&gt; &amp; the badge', threadId: 12 }]);
    expect(await active()).toEqual([]);
  });

  it('sends into the chat itself when the reminder has no topic', async () => {
    await store.createChatReminder(reminder({ threadId: null }));
    await tick();
    expect(api.sent[0]?.threadId).toBeUndefined();
  });

  it('does not send before the due time', async () => {
    await store.createChatReminder(reminder({ dueAt: new Date(T0.getTime() + 1) }));
    await tick();
    expect(api.sent).toEqual([]);
    now = new Date(T0.getTime() + 1);
    await tick();
    expect(api.sent).toHaveLength(1);
  });

  it('logs ids and the outcome, never the text', async () => {
    await store.createChatReminder(reminder({ text: 'secret-text-123' }));
    await tick();
    const all = logs.join('');
    expect(all).toContain('chat_reminder');
    expect(all).toContain('"outcome":"sent"');
    expect(all).not.toContain('secret-text-123');
  });

  it('keeps the Berlin wall time of a daily repeat across the spring change', async () => {
    // 2027-03-27 08:00 Berlin is 07:00Z (winter time); the clocks change on the night to the 28th.
    const dueAt = new Date('2027-03-27T07:00:00.000Z');
    now = dueAt;
    const created = await store.createChatReminder(reminder({ dueAt, repeat: 'daily' }));

    await tick();

    const [next] = await store.listActiveChatReminders({ chatId: CHAT });
    expect(next?.id).toBe(created.id);
    expect(next?.dueAt.toISOString()).toBe('2027-03-28T06:00:00.000Z');
    expect(next?.attempts).toBe(0);
    expect(api.sent).toHaveLength(1);
  });

  it('keeps the Berlin wall time of a daily repeat across the autumn change', async () => {
    const dueAt = new Date('2026-10-24T06:00:00.000Z');
    now = dueAt;
    await store.createChatReminder(reminder({ dueAt, repeat: 'daily' }));
    await tick();
    const [next] = await active();
    expect(next?.dueAt.toISOString()).toBe('2026-10-25T07:00:00.000Z');
  });

  it('moves a weekly repeat by seven days', async () => {
    const dueAt = new Date('2027-03-25T07:00:00.000Z');
    now = dueAt;
    await store.createChatReminder(reminder({ dueAt, repeat: 'weekly' }));
    await tick();
    const [next] = await active();
    expect(next?.dueAt.toISOString()).toBe('2027-04-01T06:00:00.000Z');
  });

  it('marks a reminder more than six hours overdue as missed and sends nothing', async () => {
    await store.createChatReminder(reminder({ dueAt: new Date(T0.getTime() - REMINDER_OVERDUE_MS - 1) }));
    const result = await tick();
    expect(result.missed).toBe(1);
    expect(api.calls).toBe(0);
    expect(await active()).toEqual([]);
  });

  it('still sends a reminder exactly six hours overdue', async () => {
    await store.createChatReminder(reminder({ dueAt: new Date(T0.getTime() - REMINDER_OVERDUE_MS) }));
    await tick();
    expect(api.sent).toHaveLength(1);
  });

  it('skips the missed occurrences of an overdue repeat and keeps it active at the next one', async () => {
    const dueAt = new Date(T0.getTime() - 2 * DAY - HOUR);
    await store.createChatReminder(reminder({ dueAt, repeat: 'daily' }));
    await tick();
    expect(api.calls).toBe(0);
    const [next] = await active();
    expect(next?.dueAt.toISOString()).toBe(new Date(dueAt.getTime() + 3 * DAY).toISOString());
  });

  it('cancels a reminder whose chat refuses the bot (403)', async () => {
    await store.createChatReminder(reminder());
    api.failures = [grammy(403, 'Forbidden: bot was kicked from the supergroup chat')];
    const result = await tick();
    expect(result.canceled).toBe(1);
    expect(await active()).toEqual([]);
    now = new Date(now.getTime() + 60_000);
    await tick();
    expect(api.calls).toBe(1);
  });

  it('cancels a reminder whose chat is not found (400)', async () => {
    await store.createChatReminder(reminder());
    api.failures = [grammy(400, 'Bad Request: chat not found')];
    expect((await tick()).canceled).toBe(1);
    expect(await active()).toEqual([]);
  });

  it('retries a transient failure on the next tick and sends once', async () => {
    await store.createChatReminder(reminder());
    api.failures = [new Error('network down')];
    expect((await tick()).retried).toBe(1);
    now = new Date(now.getTime() + 60_000);
    expect((await tick()).sent).toBe(1);
    expect(api.sent).toHaveLength(1);
    expect(await active()).toEqual([]);
  });

  it('marks a reminder missed after three failed tries', async () => {
    await store.createChatReminder(reminder());
    api.failures = [new Error('down'), new Error('down'), new Error('down'), new Error('down')];
    for (let i = 0; i < 3; i += 1) {
      await tick();
      now = new Date(now.getTime() + 60_000);
    }
    expect(api.calls).toBe(3);
    expect(await active()).toEqual([]);
    await tick();
    expect(api.calls).toBe(3);
  });

  it('sends once when two ticks run at the same time', async () => {
    await store.createChatReminder(reminder());
    await Promise.all([tick(), tick()]);
    expect(api.sent).toHaveLength(1);
  });

  it('lets a later tick take over a claim whose tick crashed, once the lease is over', async () => {
    await store.createChatReminder(reminder());
    const [claimed] = await store.claimDueChatReminders(now, 5);
    expect(claimed?.attempts).toBe(1);
    await tick();
    expect(api.calls).toBe(0);
    now = new Date(now.getTime() + REMINDER_CLAIM_LEASE_MS + 1);
    await tick();
    expect(api.sent).toHaveLength(1);
  });
});

describe('chat reminder store', () => {
  it('lists, counts and cancels active reminders by chat and creator', async () => {
    const a = await store.createChatReminder(reminder({ dueAt: new Date(T0.getTime() + 2 * HOUR) }));
    const b = await store.createChatReminder(reminder({ chatId: CHAT - 1, createdBy: 7002, createdByTier: 'member', dueAt: new Date(T0.getTime() + HOUR) }));

    expect((await active()).map((r) => r.id)).toEqual([b.id, a.id]);
    expect((await store.listActiveChatReminders({ chatId: CHAT })).map((r) => r.id)).toEqual([a.id]);
    expect((await store.listActiveChatReminders({ createdBy: 7002 })).map((r) => r.id)).toEqual([b.id]);
    expect(await store.countActiveChatReminders({ chatId: CHAT })).toBe(1);
    expect(await store.countActiveChatReminders({ createdBy: 7001 })).toBe(1);

    expect(await store.cancelChatReminder(a.id, 7002)).toBe(false);
    expect(await store.cancelChatReminder(a.id, 7001)).toBe(true);
    expect(await store.cancelChatReminder(a.id, null)).toBe(false);
    expect(await store.cancelChatReminder(b.id, null)).toBe(true);
    expect(await store.countActiveChatReminders({ createdBy: 7001 })).toBe(0);
  });

  it('purges finished reminders older than the cutoff and keeps active and recent ones', async () => {
    const old = new Date(T0.getTime() - 200 * DAY);
    const oldSent = await store.createChatReminder(reminder({ createdAt: old }));
    const oldActive = await store.createChatReminder(reminder({ createdAt: old, repeat: 'daily', dueAt: new Date(T0.getTime() + DAY) }));
    const recentSent = await store.createChatReminder(reminder());
    await store.markChatReminderSent(oldSent.id, T0, null);
    await store.markChatReminderSent(recentSent.id, T0, null);

    expect(await store.purgeChatReminders(new Date(T0.getTime() - 180 * DAY))).toBe(1);
    expect((await active()).map((r) => r.id)).toEqual([oldActive.id]);
    expect(await store.purgeChatReminders(new Date(T0.getTime() + DAY))).toBe(1);
  });
});

describe('Berlin day arithmetic', () => {
  it('adds calendar days at the same wall time across both changes', () => {
    expect(addBerlinDays(new Date('2027-03-27T07:00:00.000Z'), 1).toISOString()).toBe('2027-03-28T06:00:00.000Z');
    expect(addBerlinDays(new Date('2026-10-24T06:00:00.000Z'), 1).toISOString()).toBe('2026-10-25T07:00:00.000Z');
    expect(addBerlinDays(new Date('2026-12-17T09:30:00.000Z'), 7).toISOString()).toBe('2026-12-24T09:30:00.000Z');
  });

  it('counts a repeat from the original due time', () => {
    const due = new Date('2027-03-27T07:00:00.000Z');
    expect(nextReminderDue(due, 'daily', new Date('2027-03-30T10:00:00.000Z'))?.toISOString()).toBe('2027-03-31T06:00:00.000Z');
    expect(nextReminderDue(due, 'none', due)).toBeNull();
  });
});
