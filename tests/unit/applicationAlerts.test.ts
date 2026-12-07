import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { AccessStatus } from '../../src/access';
import { applicationAlertText, runApplicationAlertsTick } from '../../src/applications/alerts';
import { AFTER_SQL, NEWEST_SQL, type ApplicationPosition, type ApplicationReader, type ApplicationRow } from '../../src/applications/reader';
import { createLogger } from '../../src/logger';
import { MemoryStore } from '../helpers/memoryStore';

const NOW = new Date('2026-12-07T10:00:00.000Z');
const LEAD = 7001;

function row(n: number, over: Partial<ApplicationRow> = {}): ApplicationRow {
  return {
    id: `00000000-0000-0000-0000-00000000000${n}`,
    reference: `APP-000${n}`,
    branch: 'germany',
    team: 'it',
    position: 'IT Executive',
    city: 'Berlin',
    fullName: `Applicant ${n}`,
    hoursPerWeek: '3–5 hours',
    createdAt: new Date(`2026-12-07T09:0${n}:00.000Z`),
    ...over,
  };
}

class FakeReader implements ApplicationReader {
  rows: ApplicationRow[] = [];
  afterCalls: ApplicationPosition[] = [];

  newest(): Promise<ApplicationRow | null> {
    return Promise.resolve(this.rows.at(-1) ?? null);
  }

  after(position: ApplicationPosition, limit: number): Promise<ApplicationRow[]> {
    this.afterCalls.push(position);
    return Promise.resolve(
      this.rows
        .filter((r) => r.createdAt > position.createdAt || (r.createdAt.getTime() === position.createdAt.getTime() && r.id > position.id))
        .slice(0, limit),
    );
  }
}

function setup(options: { statuses?: Record<number, AccessStatus>; forbidden?: number[]; adminBaseUrl?: string } = {}) {
  const store = new MemoryStore();
  const reader = new FakeReader();
  const sent: { chatId: number; text: string }[] = [];
  const logs: string[] = [];
  const statuses = options.statuses ?? {};
  const forbidden = new Set(options.forbidden ?? []);
  const logger = createLogger(
    'trace',
    new Writable({
      write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
        logs.push(chunk.toString());
        callback();
      },
    }),
  );
  const run = () =>
    runApplicationAlertsTick({
      reader,
      store,
      routes: [{ branch: 'germany', team: 'it', telegramIds: [LEAD] }],
      access: { status: (id: number) => Promise.resolve(statuses[id] ?? 'allowed') },
      send: (chatId, text) => {
        if (forbidden.has(chatId)) return Promise.reject(Object.assign(new Error('Forbidden: bot was blocked'), { error_code: 403 }));
        sent.push({ chatId, text });
        return Promise.resolve();
      },
      clock: () => NOW,
      logger,
      ...(options.adminBaseUrl === undefined ? {} : { adminBaseUrl: options.adminBaseUrl }),
    });
  return { store, reader, sent, logs, run, statuses };
}

describe('application alerts', () => {
  it('sends nothing on the first run and records the newest application', async () => {
    const t = setup();
    t.reader.rows = [row(1), row(2)];
    await t.run();

    expect(t.sent).toEqual([]);
    expect(t.store.applicationCursor).toEqual({ lastCreatedAt: row(2).createdAt, lastId: row(2).id });
  });

  it('starts the cursor at the clock when the table is empty, so a later row is alerted', async () => {
    const t = setup();
    await t.run();
    expect(t.store.applicationCursor).toEqual({ lastCreatedAt: NOW, lastId: '' });
    t.reader.rows = [row(1, { createdAt: new Date('2026-12-07T10:01:00.000Z') })];
    await t.run();
    expect(t.sent.map((s) => s.chatId)).toEqual([LEAD]);
  });

  it('sends one message per new application to the routed lead with the exact text', async () => {
    const t = setup({ adminBaseUrl: 'https://verify.example.org/' });
    t.reader.rows = [row(1)];
    await t.run();
    t.reader.rows.push(row(2), row(3, { fullName: 'Applicant 3', hoursPerWeek: '5+ hours', city: 'Hamburg' }));
    await t.run();

    expect(t.sent).toEqual([
      {
        chatId: LEAD,
        text: 'New application: IT Executive, IT, UzSU Germany\nApplicant 2, Berlin, 3–5 h/week\nRef APP-0002\nhttps://verify.example.org/applications',
      },
      {
        chatId: LEAD,
        text: 'New application: IT Executive, IT, UzSU Germany\nApplicant 3, Hamburg, 5+ h/week\nRef APP-0003\nhttps://verify.example.org/applications',
      },
    ]);
    expect(t.store.applicationCursor).toEqual({ lastCreatedAt: row(3).createdAt, lastId: row(3).id });
  });

  it('omits the link line when no admin base URL is set', () => {
    expect(applicationAlertText(row(1))).toBe('New application: IT Executive, IT, UzSU Germany\nApplicant 1, Berlin, 3–5 h/week\nRef APP-0001');
  });

  it('strips line breaks and control characters from applicant fields', () => {
    const text = applicationAlertText(row(1, { fullName: 'Eve\nRef FAKE‮', city: 'Ber\tlin' }));
    expect(text.split('\n')).toEqual(['New application: IT Executive, IT, UzSU Germany', 'Eve Ref FAKE, Ber lin, 3–5 h/week', 'Ref APP-0001']);
  });

  it('sends nothing for a team without a route and moves the cursor', async () => {
    const t = setup();
    await t.run();
    t.reader.rows = [row(1, { createdAt: new Date('2026-12-07T10:05:00.000Z'), team: 'finance_cooperation' })];
    await t.run();

    expect(t.sent).toEqual([]);
    expect(t.store.applicationCursor?.lastId).toBe(row(1).id);
    expect(t.logs.join('')).toContain('"unrouted":1');
  });

  it('skips a denied recipient and moves the cursor', async () => {
    const t = setup({ statuses: { [LEAD]: 'denied' } });
    await t.run();
    t.reader.rows = [row(1, { createdAt: new Date('2026-12-07T10:05:00.000Z') })];
    await t.run();

    expect(t.sent).toEqual([]);
    expect(t.store.applicationCursor?.lastId).toBe(row(1).id);
  });

  it('stops before the row when access is unknown, and sends it on the next tick', async () => {
    const t = setup({ statuses: { [LEAD]: 'unknown' } });
    await t.run();
    const first = row(1, { createdAt: new Date('2026-12-07T10:05:00.000Z') });
    const second = row(2, { createdAt: new Date('2026-12-07T10:06:00.000Z') });
    t.reader.rows = [first, second];
    await t.run();

    expect(t.sent).toEqual([]);
    expect(t.store.applicationCursor).toEqual({ lastCreatedAt: NOW, lastId: '' });

    t.statuses[LEAD] = 'allowed';
    await t.run();
    expect(t.sent.map((s) => s.text.split('\n')[2])).toEqual(['Ref APP-0001', 'Ref APP-0002']);
    expect(t.store.applicationCursor?.lastId).toBe(second.id);
  });

  it('counts a 403 and moves the cursor without a retry', async () => {
    const t = setup({ forbidden: [LEAD] });
    await t.run();
    t.reader.rows = [row(1, { createdAt: new Date('2026-12-07T10:05:00.000Z') })];
    await t.run();
    await t.run();

    expect(t.sent).toEqual([]);
    expect(t.store.applicationCursor?.lastId).toBe(row(1).id);
    expect(t.logs.join('')).toContain('"forbidden":1');
  });

  it('never logs applicant fields', async () => {
    const t = setup({ forbidden: [LEAD] });
    await t.run();
    t.reader.rows = [row(1, { createdAt: new Date('2026-12-07T10:05:00.000Z') })];
    await t.run();
    const logged = t.logs.join('');
    expect(logged).not.toContain('Applicant 1');
    expect(logged).not.toContain('Berlin');
  });

  it('selects only the allowed columns', () => {
    for (const sql of [NEWEST_SQL, AFTER_SQL]) {
      expect(sql.startsWith('SELECT id, reference, branch, team, position, city, "fullName", "hoursPerWeek", "createdAt" FROM "ApplicationSubmission"')).toBe(true);
      for (const forbidden of ['email', 'telegramOrPhone', 'whyJoin', 'experience', 'cv', 'portfolio', 'instagram', 'anythingElse', '*']) {
        expect(sql.toLowerCase()).not.toContain(forbidden.toLowerCase());
      }
    }
  });
});
