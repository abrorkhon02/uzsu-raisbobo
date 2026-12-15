import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { AccessStatus } from '../../src/access';
import { APPLICATION_BASELINE_LIMIT, APPLICATION_BATCH, APPLICATION_LOOKBACK_MS, APPLICATION_MAX_PAGES, DELIVERY_MAX_ATTEMPTS, applicationAlert, runApplicationAlertsTick } from '../../src/applications/alerts';
import { AFTER_SQL, BY_IDS_SQL, NEWEST_WINDOW_SQL, type ApplicationPosition, type ApplicationReader, type ApplicationRow } from '../../src/applications/reader';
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

const byPosition = (a: ApplicationRow, b: ApplicationRow) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

class FakeReader implements ApplicationReader {
  rows: ApplicationRow[] = [];
  afterCalls: ApplicationPosition[] = [];
  /** Runs after the baseline read result is computed and before it is returned. */
  afterBaselineRead?: () => void;

  byIds(ids: readonly string[]): Promise<ApplicationRow[]> {
    return Promise.resolve(this.rows.filter((r) => ids.includes(r.id)));
  }

  newestWindow(lookbackMs: number, limit: number): Promise<ApplicationRow[]> {
    const newest = Math.max(...this.rows.map((r) => r.createdAt.getTime()));
    const result = this.rows
      .filter((r) => r.createdAt.getTime() >= newest - lookbackMs)
      .sort(byPosition)
      .slice(0, limit);
    this.afterBaselineRead?.();
    return Promise.resolve(result);
  }

  after(position: ApplicationPosition, limit: number): Promise<ApplicationRow[]> {
    this.afterCalls.push(position);
    return Promise.resolve(
      this.rows
        .filter((r) => r.createdAt > position.createdAt || (r.createdAt.getTime() === position.createdAt.getTime() && r.id > position.id))
        .sort(byPosition)
        .slice(0, limit),
    );
  }
}

function setup(options: { statuses?: Record<number, AccessStatus>; leads?: number[]; adminBaseUrl?: string; baselineLimit?: number; copy?: boolean } = {}) {
  const copies: { chatId: number; topicId: number | undefined; text: string; button?: { label: string; url: string } }[] = [];
  const copyFailure: { error: Error | null } = { error: null };
  const hooks: { beforeAccess?: () => void; duringSend?: () => void } = {};
  const routeLeads = { current: options.leads ?? [LEAD] };
  const store = new MemoryStore();
  const reader = new FakeReader();
  const sent: { chatId: number; text: string; button?: { label: string; url: string } }[] = [];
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
      routes: [{ branch: 'germany', team: 'it', telegramIds: routeLeads.current }],
      access: {
        status: (id: number) => {
          hooks.beforeAccess?.();
          return Promise.resolve(statuses[id] ?? 'allowed');
        },
      },
      send: (chatId, text, button) => {
        hooks.duringSend?.();
        if (failures.has(chatId)) return Promise.reject(failures.get(chatId) ?? new Error('failure'));
        sent.push({ chatId, text, ...(button ? { button } : {}) });
        return Promise.resolve();
      },
      clock: () => clock.now,
      logger,
      ...(options.adminBaseUrl === undefined ? {} : { adminBaseUrl: options.adminBaseUrl }),
      ...(options.baselineLimit === undefined ? {} : { baselineLimit: options.baselineLimit }),
      ...(options.copy
        ? {
            copy: {
              chatId: -1001000000888,
              topicId: 5,
              send: (chatId: number, topicId: number | undefined, text: string, button?: { label: string; url: string }) => {
                if (copyFailure.error) return Promise.reject(copyFailure.error);
                copies.push({ chatId, topicId, text, ...(button ? { button } : {}) });
                return Promise.resolve();
              },
            },
          }
        : {}),
    });
  const forbid = (id: number) => failures.set(id, Object.assign(new Error('Forbidden: bot was blocked'), { error_code: 403 }));
  const advance = (ms: number) => {
    clock.now = new Date(clock.now.getTime() + ms);
  };
  return { copies, copyFailure, store, reader, sent, logs, run, statuses, failures, forbid, advance, clock, hooks, routeLeads };
}

/** The text of the alert of a row, as sent. */
const alertText = (row: ApplicationRow, base?: string): string => applicationAlert(row, base).text;

/** The applicant a message is about: the first field of its detail line. */
const who = (message: { text: string }): string | undefined => message.text.split('\n')[1]?.split(' · ')[0];
const refs = (t: { sent: { text: string }[] }) => t.sent.map(who);
const codes = (t: { store: MemoryStore }) => t.store.deliveries.map((d) => [d.applicationId, d.status, d.lastErrorCode]);
const cursorOf = (r: ApplicationRow) => ({ lastCreatedAt: r.createdAt, lastId: r.id, baselineDone: true });
const upgrade = (t: { store: MemoryStore }, r: ApplicationRow) => {
  t.store.applicationCursor = { lastCreatedAt: r.createdAt, lastId: r.id, baselineDone: false };
};
const LATER = new Date('2026-12-07T10:05:00.000Z');

describe('application alerts', () => {
  it('suppresses what the baseline read returned and records the newest as the cursor', async () => {
    const t = setup();
    t.reader.rows = [row(1), row(2)];
    await t.run();
    await t.run();

    expect(t.sent).toEqual([]);
    expect(codes(t)).toEqual([
      [row(1).id, 'sent', 'baseline'],
      [row(2).id, 'sent', 'baseline'],
    ]);
    expect(t.store.applicationCursor).toEqual(cursorOf(row(2)));
  });

  it('starts the cursor at the clock when the table is empty, so a later row is alerted', async () => {
    const t = setup();
    await t.run();
    expect(t.store.applicationCursor).toEqual({ lastCreatedAt: NOW, lastId: '', baselineDone: true });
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

    const button = { label: 'Open in admin', url: 'https://verify.example.org/applications' };
    expect(t.sent).toEqual([
      { chatId: LEAD, text: '<b>New application</b> · IT Executive\nApplicant 2 · Berlin · 3–5 h/week', button },
      { chatId: LEAD, text: '<b>New application</b> · IT Executive\nApplicant 3 · Hamburg · 5+ h/week', button },
    ]);
    expect(t.store.applicationCursor).toEqual({ lastCreatedAt: row(3).createdAt, lastId: row(3).id, baselineDone: true });
  });

  it('has no button when no admin base URL is set', () => {
    expect(applicationAlert(row(1))).toEqual({ text: '<b>New application</b> · IT Executive\nApplicant 1 · Berlin · 3–5 h/week' });
  });

  it('builds the button link with a URL parser and keeps a base path', () => {
    expect(applicationAlert(row(1), 'https://verify.example.org/admin//').button).toEqual({ label: 'Open in admin', url: 'https://verify.example.org/admin/applications' });
  });

  it('gives no button for a base that is not https', () => {
    expect(applicationAlert(row(1), 'http://verify.example.org').button).toBeUndefined();
  });

  it('strips line breaks and control characters from applicant fields', () => {
    const text = alertText(row(1, { fullName: 'Eve\nRef FAKE‮', city: 'Ber\tlin' }));
    expect(text.split('\n')).toEqual(['<b>New application</b> · IT Executive', 'Eve Ref FAKE · Ber lin · 3–5 h/week']);
  });

  it('escapes applicant and position text, so a name with markup stays text', () => {
    const text = alertText(row(1, { fullName: 'Eve <a href="https://x.test">Smith</a> & Co', position: '<b>Lead</b>' }));
    expect(text).toBe(
      '<b>New application</b> · &lt;b&gt;Lead&lt;/b&gt;\nEve &lt;a href=&quot;https://x.test&quot;&gt;Smith&lt;/a&gt; &amp; Co · Berlin · 3–5 h/week',
    );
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

    expect(t.sent.map((s) => [s.chatId, who(s)])).toEqual([
      [LEAD_B, 'Applicant 1'],
      [LEAD_B, 'Applicant 2'],
    ]);
    expect(t.store.applicationCursor?.lastId).toBe(row(2).id);

    t.statuses[LEAD] = 'allowed';
    t.advance(2 * MINUTE);
    await t.run();
    expect(t.sent.filter((s) => s.chatId === LEAD).map((s) => who(s))).toEqual(['Applicant 1', 'Applicant 2']);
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

    expect(t.sent.map((s) => who(s)).sort()).toEqual(['Applicant 2', 'Applicant 3']);
    expect(t.store.applicationCursor?.lastId).toBe(fresh.id);
  });

  it('does not alert the applications of the lookback window that existed at the first run', async () => {
    const t = setup();
    t.reader.rows = [row(1), row(2)];
    await t.run();
    t.reader.rows.push(row(3, { createdAt: new Date(row(2).createdAt.getTime() + MINUTE) }));
    await t.run();

    expect(t.sent.map((s) => who(s))).toEqual(['Applicant 3']);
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

  it('settles a delivery as unrouted when the lead was removed from the route before the send', async () => {
    const t = setup({ leads: [LEAD, LEAD_B] });
    await t.run();
    t.reader.rows = [row(1, { createdAt: LATER })];
    t.failures.set(LEAD, new Error('down'));
    await t.run();
    t.failures.clear();
    t.routeLeads.current = [LEAD_B];
    t.advance(2 * MINUTE);
    await t.run();

    expect(t.sent.map((s) => s.chatId)).toEqual([LEAD_B]);
    expect(t.store.deliveries.map((d) => [d.recipient, d.status, d.lastErrorCode])).toEqual([
      [LEAD, 'denied', 'unrouted'],
      [LEAD_B, 'sent', null],
    ]);
  });

  it('treats the first tick after a cursor-only upgrade as a baseline and alerts only later rows', async () => {
    const t = setup();
    t.reader.rows = [row(1), row(2), row(3)];
    t.store.applicationCursor = { lastCreatedAt: row(3).createdAt, lastId: row(3).id, baselineDone: false };
    const fresh = row(4, { createdAt: new Date(row(3).createdAt.getTime() + MINUTE) });
    t.reader.rows.push(fresh);
    await t.run();

    expect(t.sent.map((s) => who(s))).toEqual(['Applicant 4']);
    expect(t.store.deliveries.map((d) => [d.applicationId, d.status, d.lastErrorCode])).toEqual([
      [row(1).id, 'sent', 'baseline'],
      [row(2).id, 'sent', 'baseline'],
      [row(3).id, 'sent', 'baseline'],
      [fresh.id, 'sent', null],
    ]);
    await t.run();
    expect(t.sent).toHaveLength(1);
    expect(t.store.applicationCursor?.baselineDone).toBe(true);

    // A row stamped inside the lookback window that commits after the baseline is delivered, not baselined.
    const late = row(5, { createdAt: new Date(row(3).createdAt.getTime() - 30 * 1000) });
    t.reader.rows.push(late);
    await t.run();
    expect(t.sent.map((s) => who(s))).toEqual(['Applicant 4', 'Applicant 5']);
    await t.run();
    expect(t.sent).toHaveLength(2);
  });

  it('delivers a row stamped before the first cursor that commits after an empty first start', async () => {
    const t = setup();
    await t.run();
    expect(t.store.applicationCursor).toEqual({ lastCreatedAt: NOW, lastId: '', baselineDone: true });
    const late = row(5, { createdAt: new Date(NOW.getTime() - 1000) });
    t.reader.rows = [late];
    await t.run();
    await t.run();

    expect(t.sent.map((s) => who(s))).toEqual(['Applicant 5']);
    expect(t.store.deliveries.map((d) => [d.applicationId, d.status, d.lastErrorCode])).toEqual([[late.id, 'sent', null]]);
  });

  it('keeps delivering new rows once routes appear after several ticks without any', async () => {
    const t = setup();
    t.routeLeads.current = [];
    t.reader.rows = [row(1)];
    await t.run();
    t.reader.rows.push(row(2));
    await t.run();
    t.reader.rows.push(row(3));
    await t.run();
    expect(t.sent).toEqual([]);

    t.routeLeads.current = [LEAD];
    t.reader.rows.push(row(4));
    await t.run();
    // The rows of the lookback window that were unrouted until now are still owed, then the new one.
    expect(t.sent.map((s) => who(s))).toEqual(['Applicant 1', 'Applicant 2', 'Applicant 3', 'Applicant 4']);
    expect(t.store.deliveries.every((d) => d.lastErrorCode !== 'baseline')).toBe(true);
  });

  it('alerts an application that commits after the baseline read, stamped after the newest', async () => {
    const t = setup();
    t.reader.rows = [row(1), row(2)];
    const racer = row(3, { createdAt: new Date(row(2).createdAt.getTime() + MINUTE) });
    t.reader.afterBaselineRead = () => {
      t.reader.afterBaselineRead = undefined;
      t.reader.rows.push(racer);
    };
    await t.run();

    expect(refs(t)).toEqual(['Applicant 3']);
    expect(t.store.deliveries.map((d) => d.lastErrorCode)).toEqual(['baseline', 'baseline', null]);
    expect(t.store.applicationCursor).toEqual(cursorOf(racer));
  });

  it('alerts an application that commits after the baseline read, stamped before the newest', async () => {
    const t = setup();
    t.reader.rows = [row(1), row(2)];
    const racer = row(3, { createdAt: new Date(row(2).createdAt.getTime() - 30 * 1000) });
    t.reader.afterBaselineRead = () => {
      t.reader.afterBaselineRead = undefined;
      t.reader.rows.push(racer);
    };
    await t.run();
    await t.run();

    expect(refs(t)).toEqual(['Applicant 3']);
    expect(t.store.applicationCursor).toEqual(cursorOf(row(2)));
  });

  it('suppresses a row exactly the lookback before the newest and leaves an older one alone', async () => {
    const t = setup();
    const r2 = row(2);
    const edge = row(1, { createdAt: new Date(r2.createdAt.getTime() - APPLICATION_LOOKBACK_MS) });
    const older = row(3, { createdAt: new Date(r2.createdAt.getTime() - APPLICATION_LOOKBACK_MS - 1) });
    t.reader.rows = [older, edge, r2];
    await t.run();
    await t.run();

    expect(t.sent).toEqual([]);
    expect(codes(t)).toEqual([
      [edge.id, 'sent', 'baseline'],
      [r2.id, 'sent', 'baseline'],
    ]);
  });

  it('a baseline whose write fails leaves nothing behind', async () => {
    const t = setup();
    t.reader.rows = [row(1), row(2), row(3)];
    upgrade(t, row(3));
    t.store.failNext('beginApplicationAlerts');
    await expect(t.run()).rejects.toThrow('db down');
    expect(codes(t)).toEqual([]);
    expect(t.store.applicationCursor?.baselineDone).toBe(false);
    expect(t.sent).toEqual([]);

    await t.run();
    expect(codes(t)).toEqual([
      [row(1).id, 'sent', 'baseline'],
      [row(2).id, 'sent', 'baseline'],
      [row(3).id, 'sent', 'baseline'],
    ]);
    expect(t.store.applicationCursor?.baselineDone).toBe(true);
    expect(t.sent).toEqual([]);
  });

  it('never baselines again once the baseline committed, even when the next write fails', async () => {
    const t = setup();
    const r4 = row(4, { createdAt: new Date(row(3).createdAt.getTime() + MINUTE) });
    t.reader.rows = [row(1), row(2), row(3), r4];
    upgrade(t, row(3));
    t.store.failNext('recordApplicationScan');
    await expect(t.run()).rejects.toThrow('db down');
    expect(codes(t)).toEqual([
      [row(1).id, 'sent', 'baseline'],
      [row(2).id, 'sent', 'baseline'],
      [row(3).id, 'sent', 'baseline'],
    ]);
    expect(t.store.applicationCursor).toEqual(cursorOf(row(3)));
    expect(t.sent).toEqual([]);

    const late = row(5, { createdAt: new Date(row(3).createdAt.getTime() - 30 * 1000) });
    t.reader.rows.push(late);
    await t.run();
    expect(refs(t).sort()).toEqual(['Applicant 4', 'Applicant 5']);
    expect(codes(t).filter((c) => c[2] !== 'baseline').sort()).toEqual([
      [r4.id, 'sent', null],
      [late.id, 'sent', null],
    ]);
    await t.run();
    expect(t.sent).toHaveLength(2);
  });

  it('refuses a baseline larger than the limit', async () => {
    const base = row(1).createdAt.getTime();
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => row(1, { id: `old-${String(i).padStart(5, '0')}`, createdAt: new Date(base - (n - 1 - i) * 10) }));

    const a = setup();
    a.reader.rows = many(APPLICATION_BASELINE_LIMIT + 1);
    const last = a.reader.rows.at(-1)!;
    upgrade(a, last);
    await a.run();
    expect(a.sent).toEqual([]);
    expect(codes(a)).toEqual([]);
    expect(a.store.applicationCursor?.baselineDone).toBe(false);
    expect(a.logs.join('')).toContain('application_alert_baseline_too_large');

    const b = setup();
    b.reader.rows = many(APPLICATION_BASELINE_LIMIT + 1);
    await b.run();
    expect(b.store.applicationCursor).toBeNull();
    expect(codes(b)).toEqual([]);

    const c = setup();
    c.reader.rows = many(APPLICATION_BASELINE_LIMIT);
    await c.run();
    await c.run();
    expect(codes(c)).toHaveLength(APPLICATION_BASELINE_LIMIT);
    expect(codes(c).every((x) => x[1] === 'sent' && x[2] === 'baseline')).toBe(true);
    expect(c.sent).toEqual([]);
  });

  describe('baseline limit', () => {
    const base = row(1).createdAt.getTime();
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => row(1, { id: `old-${String(i).padStart(5, '0')}`, createdAt: new Date(base - (n - 1 - i) * 10) }));

    it('starts with 1000 rows and refuses 1001, leaving cursor and ledger unchanged on consecutive ticks', async () => {
      const ok = setup();
      ok.reader.rows = many(1000);
      await ok.run();
      expect(ok.store.deliveries).toHaveLength(1000);
      expect(ok.store.applicationCursor?.baselineDone).toBe(true);

      const t = setup();
      t.reader.rows = many(1001);
      await t.run();
      await t.run();
      expect(t.store.applicationCursor).toBeNull();
      expect(t.store.deliveries).toHaveLength(0);
      expect(t.sent).toEqual([]);
      expect(t.logs.join('').match(/application_alert_baseline_too_large/g)).toHaveLength(2);
      expect(t.logs.join('')).toContain('"limit":1000');

      t.reader.rows = many(1001).slice(1);
      await t.run();
      expect(t.store.applicationCursor?.baselineDone).toBe(true);
      expect(t.store.deliveries).toHaveLength(1000);
      expect(t.store.deliveries.every((d) => d.status === 'sent' && d.lastErrorCode === 'baseline')).toBe(true);
      expect(t.sent).toEqual([]);
    });

    it('refuses an upgraded cursor twice without change, then starts at 1000', async () => {
      const t = setup();
      t.reader.rows = many(1001);
      upgrade(t, t.reader.rows.at(-1)!);
      const before = { ...t.store.applicationCursor! };
      await t.run();
      await t.run();
      expect(t.store.applicationCursor).toEqual(before);
      expect(t.store.applicationCursor?.baselineDone).toBe(false);
      expect(t.store.deliveries).toHaveLength(0);
      t.reader.rows = t.reader.rows.slice(1);
      await t.run();
      expect(t.store.applicationCursor?.baselineDone).toBe(true);
      expect(t.store.deliveries).toHaveLength(1000);
    });

    it('starts 1001 rows when the limit is 1001 and refuses 1002', async () => {
      const t = setup({ baselineLimit: 1001 });
      t.reader.rows = many(1001);
      await t.run();
      expect(t.store.applicationCursor?.baselineDone).toBe(true);
      expect(t.store.deliveries).toHaveLength(1001);

      const u = setup({ baselineLimit: 1001 });
      u.reader.rows = many(1002);
      await u.run();
      expect(u.store.applicationCursor).toBeNull();
      expect(u.store.deliveries).toHaveLength(0);
      expect(u.logs.join('')).toContain('"limit":1001');
    });
  });

  it('never stores the reserved baseline code for a send failure', async () => {
    const t = setup();
    await t.run();
    t.reader.rows = [row(1, { createdAt: LATER })];
    t.failures.set(LEAD, Object.assign(new Error('boom'), { code: 'baseline' }));
    await t.run();
    expect(t.sent).toEqual([]);
    expect(codes(t)).toEqual([[row(1).id, 'pending', 'send_error']]);
    expect(t.logs.join('')).not.toContain('"code":"baseline"');
  });

  it('keeps the reserved baseline code out of the store when a retry or settle carries it', async () => {
    const t = setup();
    await t.store.beginApplicationAlerts({ lastCreatedAt: NOW, lastId: '' }, [], NOW);
    await t.store.recordApplicationScan([{ applicationId: 'a', recipient: 1 }, { applicationId: 'b', recipient: 1 }], null, NOW);
    const [a, b] = await t.store.claimApplicationDeliveries(NOW, 10, MINUTE);
    await t.store.retryApplicationDelivery(a!.id, a!.leaseToken, NOW, 'baseline', NOW);
    await t.store.settleApplicationDelivery(b!.id, b!.leaseToken, 'failed_permanent', 'baseline', NOW);
    expect(t.store.deliveries.map((d) => d.lastErrorCode)).toEqual(['send_error', 'send_error']);
  });

  it('lets exactly one of two starts with the same epoch win', async () => {
    const t = setup();
    const epoch = { lastCreatedAt: row(2).createdAt, lastId: row(2).id };
    const results = await Promise.all([
      t.store.beginApplicationAlerts(epoch, [{ applicationId: 'a', recipient: 1 }], NOW),
      t.store.beginApplicationAlerts(epoch, [{ applicationId: 'b', recipient: 2 }], NOW),
    ]);
    expect(results).toEqual([true, false]);
    expect(t.store.deliveries.map((d) => [d.applicationId, d.recipient])).toEqual([['a', 1]]);
  });

  it('owes a recipient routed later the applications still in the scan range, and nothing outside it', async () => {
    const a = setup({ leads: [] });
    a.reader.rows = [row(1)];
    await a.run();
    a.routeLeads.current = [LEAD];
    await a.run();
    await a.run();
    expect(refs(a)).toEqual(['Applicant 1']);

    const b = setup({ leads: [] });
    b.reader.rows = [row(1)];
    await b.run();
    const r2 = row(2, { createdAt: new Date(row(1).createdAt.getTime() + APPLICATION_LOOKBACK_MS + MINUTE) });
    b.reader.rows.push(r2);
    await b.run();
    b.routeLeads.current = [LEAD];
    await b.run();
    await b.run();
    expect(refs(b)).toEqual(['Applicant 2']);

    const c = setup({ leads: [LEAD] });
    c.reader.rows = [row(1)];
    await c.run();
    c.routeLeads.current = [LEAD, LEAD_B];
    await c.run();
    await c.run();
    expect(c.sent).toHaveLength(1);
    expect(c.sent[0]!.chatId).toBe(LEAD_B);
    expect(refs(c)).toEqual(['Applicant 1']);
  });

  it('two overlapping first ticks baseline once', async () => {
    const t = setup();
    t.reader.rows = [row(1)];
    await Promise.all([t.run(), t.run()]);
    expect(codes(t)).toEqual([[row(1).id, 'sent', 'baseline']]);
    expect(t.sent).toEqual([]);
  });

  it('reaches new rows even when the lookback window holds more rows than the page cap', async () => {
    const t = setup();
    const base = row(1).createdAt.getTime();
    const many = APPLICATION_MAX_PAGES * APPLICATION_BATCH + 100;
    const old = Array.from({ length: many }, (_, i) =>
      row(1, { id: `old-${String(i).padStart(5, '0')}`, team: 'finance_cooperation', createdAt: new Date(base - 11_000 + (i * 10_000) / many) }),
    );
    const fresh = row(2, { createdAt: new Date(base + MINUTE) });
    t.reader.rows = [...old, row(1), fresh];
    t.store.applicationCursor = cursorOf(row(1));
    await t.run();

    expect(refs(t)).toEqual(['Applicant 2']);
    expect(t.store.applicationCursor).toEqual(cursorOf(fresh));
  });

  it('ignores a stale settle from an expired claim that a newer claim replaced', async () => {
    const t = setup();
    await t.store.beginApplicationAlerts({ lastCreatedAt: NOW, lastId: '' }, [], NOW);
    await t.store.recordApplicationScan([{ applicationId: 'a', recipient: LEAD }], null, NOW);
    const [stale] = await t.store.claimApplicationDeliveries(NOW, 10, 10 * MINUTE);
    const [current] = await t.store.claimApplicationDeliveries(new Date(NOW.getTime() + 11 * MINUTE), 10, 10 * MINUTE);
    await t.store.settleApplicationDelivery(stale!.id, stale!.leaseToken, 'sent', null, NOW);
    await t.store.retryApplicationDelivery(stale!.id, stale!.leaseToken, NOW, 'tg_502', NOW);
    expect(t.store.deliveries[0]).toMatchObject({ status: 'pending', lastErrorCode: null, leaseToken: current!.leaseToken });
    await t.store.settleApplicationDelivery(current!.id, current!.leaseToken, 'sent', null, NOW);
    expect(t.store.deliveries[0]?.status).toBe('sent');
  });

  it('does not send on a claim whose lease expired before the send, and claims the row again', async () => {
    const t = setup();
    await t.run();
    t.reader.rows = [row(1, { createdAt: LATER })];
    t.hooks.beforeAccess = () => {
      t.hooks.beforeAccess = undefined;
      t.advance(11 * MINUTE);
    };
    await t.run();

    // The first claim was skipped without a send; the second claim sent once.
    expect(t.sent).toHaveLength(1);
    expect(t.store.deliveries[0]).toMatchObject({ status: 'sent', attempts: 2 });
  });

  it('measures the backoff from the clock after the send attempt', async () => {
    const t = setup();
    await t.run();
    t.reader.rows = [row(1, { createdAt: LATER })];
    t.failures.set(LEAD, Object.assign(new Error('boom'), { error_code: 502 }));
    t.hooks.duringSend = () => t.advance(30 * 1000);
    const start = t.clock.now.getTime();
    await t.run();

    expect(t.store.deliveries[0]!.nextAttemptAt.getTime()).toBe(start + 30 * 1000 + MINUTE);
  });

  it('selects only the allowed columns', () => {
    for (const sql of [NEWEST_WINDOW_SQL, AFTER_SQL, BY_IDS_SQL]) {
      expect(sql.startsWith('SELECT id, reference, branch, team, position, city, "fullName", "hoursPerWeek", "createdAt" FROM "ApplicationSubmission"')).toBe(true);
      for (const forbidden of ['email', 'telegramOrPhone', 'whyJoin', 'experience', 'cv', 'portfolio', 'instagram', 'anythingElse', '*']) {
        expect(sql.toLowerCase()).not.toContain(forbidden.toLowerCase());
      }
    }
  });
});

describe('application alert copies', () => {
  it('copies each new routed application once, with the lead alert text', async () => {
    const t = setup({ copy: true, adminBaseUrl: 'https://verify.example.org/' });
    t.reader.rows = [row(1)];
    await t.run();
    t.reader.rows.push(row(2), row(3));
    await t.run();
    await t.run();

    expect(t.copies).toEqual([
      { chatId: -1001000000888, topicId: 5, text: alertText(row(2)), button: { label: 'Open in admin', url: 'https://verify.example.org/applications' } },
      { chatId: -1001000000888, topicId: 5, text: alertText(row(3)), button: { label: 'Open in admin', url: 'https://verify.example.org/applications' } },
    ]);
    expect(t.sent.map((s) => s.chatId)).toEqual([LEAD, LEAD]);
  });

  it('does not copy the baseline or an unrouted application', async () => {
    const t = setup({ copy: true });
    t.reader.rows = [row(1)];
    await t.run();
    t.reader.rows.push(row(2, { team: 'finance_cooperation' }));
    await t.run();

    expect(t.copies).toEqual([]);
    expect(t.sent).toEqual([]);
  });

  it('copies an application first found in the lookback window once', async () => {
    const t = setup({ copy: true, leads: [LEAD, LEAD_B] });
    t.reader.rows = [row(1)];
    await t.run();
    const late = row(2, { createdAt: new Date(row(1).createdAt.getTime() - MINUTE) });
    t.reader.rows = [row(1), late];
    await t.run();
    await t.run();

    expect(t.copies).toEqual([{ chatId: -1001000000888, topicId: 5, text: alertText(late, undefined) }]);
    expect(t.sent.map((s) => s.chatId).sort()).toEqual([LEAD, LEAD_B]);
  });

  it('copies nothing for an application delivered in an earlier scan, even when a lead is added to its route', async () => {
    const t = setup({ copy: true });
    t.reader.rows = [row(1)];
    await t.run();
    t.reader.rows.push(row(2));
    await t.run();
    expect(t.copies).toHaveLength(1);

    t.routeLeads.current = [LEAD, LEAD_B];
    await t.run();
    await t.run();

    expect(t.store.deliveries.filter((d) => d.applicationId === row(2).id).map((d) => d.recipient).sort()).toEqual([LEAD, LEAD_B]);
    expect(t.copies).toHaveLength(1);
    expect(t.copies[0]!.text).toBe(alertText(row(2), undefined));
  });

  it('copies one application once when two ticks overlap', async () => {
    const t = setup({ copy: true, leads: [LEAD, LEAD_B] });
    t.reader.rows = [row(1)];
    await t.run();
    t.reader.rows.push(row(2));
    await Promise.all([t.run(), t.run()]);
    await t.run();

    expect(t.copies).toEqual([{ chatId: -1001000000888, topicId: 5, text: alertText(row(2), undefined) }]);
  });

  it('logs a failing copy and still sends the lead alert', async () => {
    const t = setup({ copy: true });
    t.reader.rows = [row(1)];
    await t.run();
    t.copyFailure.error = new Error('copy broke');
    t.reader.rows.push(row(2));
    await t.run();
    t.copyFailure.error = null;
    await t.run();

    expect(t.sent.map((s) => s.chatId)).toEqual([LEAD]);
    expect(t.copies).toEqual([]);
    expect(t.logs.join('')).toContain('application_alert_copy_failed');
  });
});
