import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { AccessStatus } from '../../src/access';
import { APPLICATION_LOOKBACK_MS, DELIVERY_MAX_ATTEMPTS, applicationAlertText, runApplicationAlertsTick } from '../../src/applications/alerts';
import { AFTER_SQL, BY_IDS_SQL, NEWEST_SQL, type ApplicationPosition, type ApplicationReader, type ApplicationRow } from '../../src/applications/reader';
import { createLogger } from '../../src/logger';
import { MemoryStore } from '../helpers/memoryStore';

const NOW = new Date('2026-12-07T10:00:00.000Z');
const LEAD = 7001;
const LEAD_B = 7002;
const MINUTE = 60 * 1000;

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

  byIds(ids: readonly string[]): Promise<ApplicationRow[]> {
    return Promise.resolve(this.rows.filter((r) => ids.includes(r.id)));
  }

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

function setup(options: { statuses?: Record<number, AccessStatus>; leads?: number[]; adminBaseUrl?: string } = {}) {
  const store = new MemoryStore();
  const reader = new FakeReader();
  const sent: { chatId: number; text: string }[] = [];
  const logs: string[] = [];
  const statuses: Record<number, AccessStatus> = { ...options.statuses };
  /** A recipient mapped here fails its next sends with the error. */
  const failures = new Map<number, Error>();
  const clock = { now: NOW };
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
      routes: [{ branch: 'germany', team: 'it', telegramIds: options.leads ?? [LEAD] }],
      access: { status: (id: number) => Promise.resolve(statuses[id] ?? 'allowed') },
      send: (chatId, text) => {
        if (failures.has(chatId)) return Promise.reject(failures.get(chatId) ?? new Error('failure'));
        sent.push({ chatId, text });
        return Promise.resolve();
      },
      clock: () => clock.now,
      logger,
      ...(options.adminBaseUrl === undefined ? {} : { adminBaseUrl: options.adminBaseUrl }),
    });
  const forbid = (id: number) => failures.set(id, Object.assign(new Error('Forbidden: bot was blocked'), { error_code: 403 }));
  const advance = (ms: number) => {
    clock.now = new Date(clock.now.getTime() + ms);
  };
  return { store, reader, sent, logs, run, statuses, failures, forbid, advance, clock };
}

const LATER = new Date('2026-12-07T10:05:00.000Z');

describe('application alerts', () => {
  it('sends nothing on the first run and records the newest application', async () => {
    const t = setup();
    t.reader.rows = [row(1), row(2)];
    await t.run();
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

  it('builds the link with a URL parser and keeps a base path', () => {
    expect(applicationAlertText(row(1), 'https://verify.example.org/admin//').split('\n').at(-1)).toBe('https://verify.example.org/admin/applications');
  });

  it('strips line breaks and control characters from applicant fields', () => {
    const text = applicationAlertText(row(1, { fullName: 'Eve\nRef FAKE‮', city: 'Ber\tlin' }));
    expect(text.split('\n')).toEqual(['New application: IT Executive, IT, UzSU Germany', 'Eve Ref FAKE, Ber lin, 3–5 h/week', 'Ref APP-0001']);
  });

  it('sends nothing for a team without a route and moves the cursor', async () => {
    const t = setup();
    await t.run();
    t.reader.rows = [row(1, { createdAt: LATER, team: 'finance_cooperation' })];
    await t.run();

    expect(t.sent).toEqual([]);
    expect(t.store.applicationCursor?.lastId).toBe(row(1).id);
    expect(t.logs.join('')).toContain('"unrouted":1');
  });

  it('treats a denied recipient as final', async () => {
    const t = setup({ statuses: { [LEAD]: 'denied' } });
    await t.run();
    t.reader.rows = [row(1, { createdAt: LATER })];
    await t.run();
    t.statuses[LEAD] = 'allowed';
    t.advance(24 * 60 * MINUTE);
    await t.run();

    expect(t.sent).toEqual([]);
    expect(t.store.deliveries.map((d) => d.status)).toEqual(['denied']);
    expect(t.store.applicationCursor?.lastId).toBe(row(1).id);
  });

  it('treats a 403 as final and does not retry', async () => {
    const t = setup();
    await t.run();
    t.reader.rows = [row(1, { createdAt: LATER })];
    t.forbid(LEAD);
    await t.run();
    t.failures.clear();
    t.advance(24 * 60 * MINUTE);
    await t.run();

    expect(t.sent).toEqual([]);
    expect(t.store.deliveries.map((d) => d.status)).toEqual(['forbidden']);
    expect(t.logs.join('')).toContain('"forbidden":1');
  });

  it('delivers a failed lead on a later tick and the others exactly once', async () => {
    const t = setup({ leads: [LEAD, LEAD_B] });
    await t.run();
    t.reader.rows = [row(1, { createdAt: LATER })];
    t.failures.set(LEAD, Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }));
    await t.run();
    expect(t.sent.map((s) => s.chatId)).toEqual([LEAD_B]);
    expect(t.store.applicationCursor?.lastId).toBe(row(1).id);

    t.failures.clear();
    await t.run();
    expect(t.sent.map((s) => s.chatId)).toEqual([LEAD_B]);

    t.advance(2 * MINUTE);
    await t.run();
    await t.run();
    expect(t.sent.map((s) => s.chatId).sort()).toEqual([LEAD, LEAD_B]);
    expect(t.store.deliveries.map((d) => d.status)).toEqual(['sent', 'sent']);
  });

  it('backs off exponentially, capped at one hour, and gives up after the attempt limit', async () => {
    const t = setup();
    await t.run();
    t.reader.rows = [row(1, { createdAt: LATER })];
    t.failures.set(LEAD, Object.assign(new Error('boom'), { error_code: 502 }));
    await t.run();
    const delivery = t.store.deliveries[0]!;
    expect(delivery.nextAttemptAt.getTime() - t.clock.now.getTime()).toBe(MINUTE);

    for (let attempt = 2; attempt <= DELIVERY_MAX_ATTEMPTS; attempt += 1) {
      t.clock.now = delivery.nextAttemptAt;
      await t.run();
      if (attempt < DELIVERY_MAX_ATTEMPTS) {
        expect(delivery.nextAttemptAt.getTime() - t.clock.now.getTime()).toBe(Math.min(60, 2 ** (attempt - 1)) * MINUTE);
      }
    }
    expect(delivery.status).toBe('failed_permanent');
    expect(delivery.attempts).toBe(DELIVERY_MAX_ATTEMPTS);
    expect(delivery.lastErrorCode).toBe('tg_502');
    expect(t.logs.join('')).toContain('application_alert_gave_up');
    expect(t.sent).toEqual([]);
  });

  it('keeps a persistently unknown lead from blocking a healthy lead on the same row and later rows', async () => {
    const t = setup({ leads: [LEAD, LEAD_B], statuses: { [LEAD]: 'unknown' } });
    await t.run();
    t.reader.rows = [row(1, { createdAt: LATER }), row(2, { createdAt: new Date('2026-12-07T10:06:00.000Z') })];
    await t.run();

    expect(t.sent.map((s) => [s.chatId, s.text.split('\n')[2]])).toEqual([
      [LEAD_B, 'Ref APP-0001'],
      [LEAD_B, 'Ref APP-0002'],
    ]);
    expect(t.store.applicationCursor?.lastId).toBe(row(2).id);

    t.statuses[LEAD] = 'allowed';
    t.advance(2 * MINUTE);
    await t.run();
    expect(t.sent.filter((s) => s.chatId === LEAD).map((s) => s.text.split('\n')[2])).toEqual(['Ref APP-0001', 'Ref APP-0002']);
    expect(t.sent.filter((s) => s.chatId === LEAD_B)).toHaveLength(2);
  });

  it('sends at most one duplicate when the tick dies between the send and the sent mark', async () => {
    const t = setup();
    await t.run();
    t.reader.rows = [row(1, { createdAt: LATER })];
    const settle = t.store.settleApplicationDelivery.bind(t.store);
    t.store.settleApplicationDelivery = () => Promise.reject(new Error('process died'));
    await expect(t.run()).rejects.toThrow('process died');
    expect(t.sent).toHaveLength(1);

    t.store.settleApplicationDelivery = settle;
    await t.run();
    expect(t.sent).toHaveLength(1);
    t.advance(11 * MINUTE);
    await t.run();
    await t.run();
    // The claim lease expired: the alert is sent once more, then marked. One duplicate beats a lost alert.
    expect(t.sent).toHaveLength(2);
    expect(t.store.deliveries.map((d) => d.status)).toEqual(['sent']);
  });

  it('does not double-send when two ticks overlap', async () => {
    const t = setup({ leads: [LEAD, LEAD_B] });
    await t.run();
    t.reader.rows = [row(1, { createdAt: LATER })];
    await Promise.all([t.run(), t.run()]);
    await t.run();

    expect(t.sent.map((s) => s.chatId).sort()).toEqual([LEAD, LEAD_B]);
  });

  it('delivers a row that commits late inside the lookback window and never twice', async () => {
    const t = setup();
    t.reader.rows = [row(1)];
    await t.run();
    const late = row(2, { createdAt: new Date(row(1).createdAt.getTime() - MINUTE) });
    const fresh = row(3, { createdAt: new Date(row(1).createdAt.getTime() + MINUTE) });
    t.reader.rows = [row(1), fresh, late];
    await t.run();
    await t.run();

    expect(t.sent.map((s) => s.text.split('\n')[2]).sort()).toEqual(['Ref APP-0002', 'Ref APP-0003']);
    expect(t.store.applicationCursor?.lastId).toBe(fresh.id);
  });

  it('does not alert the applications of the lookback window that existed at the first run', async () => {
    const t = setup();
    t.reader.rows = [row(1), row(2)];
    await t.run();
    t.reader.rows.push(row(3, { createdAt: new Date(row(2).createdAt.getTime() + MINUTE) }));
    await t.run();

    expect(t.sent.map((s) => s.text.split('\n')[2])).toEqual(['Ref APP-0003']);
    expect(APPLICATION_LOOKBACK_MS).toBeGreaterThan(MINUTE);
  });

  it('gives up on an application that no longer exists', async () => {
    const t = setup();
    await t.run();
    t.reader.rows = [row(1, { createdAt: LATER })];
    t.failures.set(LEAD, new Error('down'));
    await t.run();
    t.reader.rows = [];
    t.failures.clear();
    t.advance(2 * MINUTE);
    await t.run();

    expect(t.sent).toEqual([]);
    expect(t.store.deliveries.map((d) => [d.status, d.lastErrorCode])).toEqual([['failed_permanent', 'application_gone']]);
  });

  it('never logs applicant fields, on a 403 or on another failure', async () => {
    const cases: [Error, string][] = [
      [Object.assign(new Error('Forbidden: bot was blocked'), { error_code: 403 }), '"forbidden":1'],
      [
        Object.assign(new Error('Bad Request: cannot send "Applicant 1" from Berlin to chat'), { error_code: 400, description: 'Applicant 1 Berlin' }),
        'application_alert_retry',
      ],
    ];
    for (const [failure, expected] of cases) {
      const t = setup();
      await t.run();
      t.reader.rows = [row(1, { createdAt: LATER })];
      t.failures.set(LEAD, failure);
      await t.run();
      const logged = t.logs.join('');
      expect(logged).toContain(expected);
      expect(logged).not.toContain('Applicant 1');
      expect(logged).not.toContain('Berlin');
    }
  });

  it('selects only the allowed columns', () => {
    for (const sql of [NEWEST_SQL, AFTER_SQL, BY_IDS_SQL]) {
      expect(sql.startsWith('SELECT id, reference, branch, team, position, city, "fullName", "hoursPerWeek", "createdAt" FROM "ApplicationSubmission"')).toBe(true);
      for (const forbidden of ['email', 'telegramOrPhone', 'whyJoin', 'experience', 'cv', 'portfolio', 'instagram', 'anythingElse', '*']) {
        expect(sql.toLowerCase()).not.toContain(forbidden.toLowerCase());
      }
    }
  });
});
