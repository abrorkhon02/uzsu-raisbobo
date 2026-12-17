import { describe, expect, it, vi } from 'vitest';
import { patchNoteMessage, whatsNewMessage } from '../../src/copy';
import { createLogger } from '../../src/logger';
import { latestNotes, PATCH_NOTES, type PatchNote } from '../../src/patchNotes';
import { alertRecipient } from '../../src/health/stopAlert';
import { announcePatchNotes } from '../../src/patchNotesAnnounce';
import { MemoryStore } from '../helpers/memoryStore';

const logger = createLogger('silent');
const note = (id: string, title = `Title ${id}`): PatchNote => ({ id, title, items: [`Do ${id}.`] });
const N1 = note('2026-12-01-1');
const N2 = note('2026-12-05-1');
const N3 = note('2026-12-09-1');

function start(store: MemoryStore, notes: readonly PatchNote[], options: { failSends?: number; recipient?: number | null } = {}) {
  const sent: string[] = [];
  let failures = options.failSends ?? 0;
  const done = announcePatchNotes({
    store,
    logger,
    clock: () => new Date('2026-12-17T10:00:00.000Z'),
    recipient: options.recipient === undefined ? 5 : options.recipient,
    notes,
    send: (html) => {
      if (failures > 0) {
        failures -= 1;
        return Promise.reject(new Error('telegram down'));
      }
      sent.push(html);
      return Promise.resolve();
    },
  });
  return { sent, done };
}

describe('the patch note list', () => {
  it('has unique ids of the form YYYY-MM-DD-n in order, oldest first', () => {
    const ids = PATCH_NOTES.map((entry) => entry.id);
    for (const id of ids) expect(id).toMatch(/^\d{4}-\d{2}-\d{2}-\d+$/);
    expect(new Set(ids).size).toBe(ids.length);
    const sortKey = (id: string): [string, number] => [id.slice(0, 10), Number(id.slice(11))];
    const sorted = [...ids].sort((a, b) => {
      const [dayA, nA] = sortKey(a);
      const [dayB, nB] = sortKey(b);
      return dayA === dayB ? nA - nB : dayA < dayB ? -1 : 1;
    });
    expect(ids).toEqual(sorted);
  });

  it('has a title and short items without em dashes in every note', () => {
    for (const entry of PATCH_NOTES) {
      expect(entry.title).not.toBe('');
      expect(entry.items.length).toBeGreaterThan(0);
      for (const item of entry.items) expect(item).not.toContain('\u2014');
    }
  });
});

describe('announcing patch notes at start', () => {
  it('sends only the newest note on the very first start and marks the older ones announced', async () => {
    const store = new MemoryStore();
    const { sent, done } = start(store, [N1, N2, N3]);
    await done;
    expect(sent).toEqual([patchNoteMessage(N3)]);
    for (const entry of [N1, N2, N3]) expect(await store.jobRunStatus(`patch-note:${entry.id}`)).toBe('finished');
  });

  it('sends nothing on a second start', async () => {
    const store = new MemoryStore();
    await start(store, [N1, N2]).done;
    const second = start(store, [N1, N2]);
    await second.done;
    expect(second.sent).toEqual([]);
  });

  it('sends a note added after the first start exactly once', async () => {
    const store = new MemoryStore();
    await start(store, [N1, N2]).done;
    const next = start(store, [N1, N2, N3]);
    await next.done;
    expect(next.sent).toEqual([patchNoteMessage(N3)]);
    const again = start(store, [N1, N2, N3]);
    await again.done;
    expect(again.sent).toEqual([]);
  });

  it('retries a failed send on the next start and never throws', async () => {
    const store = new MemoryStore();
    const failed = start(store, [N1], { failSends: 1 });
    await expect(failed.done).resolves.toBeUndefined();
    expect(failed.sent).toEqual([]);
    expect(await store.jobRunStatus('patch-note:2026-12-01-1')).toBe('failed');
    const retry = start(store, [N1]);
    await retry.done;
    expect(retry.sent).toEqual([patchNoteMessage(N1)]);
    expect(await store.jobRunStatus('patch-note:2026-12-01-1')).toBe('finished');
  });

  it('keeps the order: a later note waits when an earlier one fails', async () => {
    const store = new MemoryStore();
    await start(store, [N1]).done;
    const failed = start(store, [N1, N2, N3], { failSends: 1 });
    await failed.done;
    expect(failed.sent).toEqual([]);
    expect(await store.jobRunStatus('patch-note:2026-12-09-1')).toBeNull();
    const retry = start(store, [N1, N2, N3]);
    await retry.done;
    expect(retry.sent).toEqual([patchNoteMessage(N2), patchNoteMessage(N3)]);
  });

  it('claims nothing and sends nothing without an owner', async () => {
    const store = new MemoryStore();
    const run = start(store, [N1], { recipient: null });
    await run.done;
    expect(run.sent).toEqual([]);
    expect(await store.jobRunStatus('patch-note:2026-12-01-1')).toBeNull();
  });
});

describe('a stop or a store failure around the send', () => {
  it('keeps a patch note left running by a crash: not released at start, not sent again, and a later note is not held back', async () => {
    const store = new MemoryStore();
    await store.claimJobRun('patch-note:2026-12-01-1', new Date('2026-12-17T09:00:00.000Z'));
    await store.claimJobRun('brief:2026-12-17', new Date('2026-12-17T09:00:00.000Z'));
    expect(await store.releaseInterruptedJobRuns()).toBe(1);
    expect(await store.jobRunStatus('patch-note:2026-12-01-1')).toBe('running');

    const run = start(store, [N1, N2]);
    await run.done;
    expect(run.sent).toEqual([patchNoteMessage(N2)]);
    expect(await store.jobRunStatus('patch-note:2026-12-01-1')).toBe('running');
    expect(await store.jobRunStatus('patch-note:2026-12-05-1')).toBe('finished');
  });

  it('does not send a note twice when recording it as finished fails after the send', async () => {
    const store = new MemoryStore();
    await start(store, [N1]).done;
    store.finishJobRun = () => Promise.reject(new Error('database down'));
    const failed = start(store, [N1, N2]);
    await expect(failed.done).resolves.toBeUndefined();
    expect(failed.sent).toEqual([patchNoteMessage(N2)]);
    expect(await store.jobRunStatus('patch-note:2026-12-05-1')).toBe('running');

    await store.releaseInterruptedJobRuns();
    const restart = start(store, [N1, N2]);
    await restart.done;
    expect(restart.sent).toEqual([]);
  });

  it('sends only the newest note after a first start whose backfill failed, and nothing is half-marked', async () => {
    const store = new MemoryStore();
    const real = store.finishJobRuns.bind(store);
    let fail = true;
    store.finishJobRuns = (keys, at) => {
      if (fail) return Promise.reject(new Error('database down'));
      return real(keys, at);
    };
    const failed = start(store, [N1, N2, N3]);
    await failed.done;
    expect(failed.sent).toEqual([]);
    for (const entry of [N1, N2, N3]) expect(await store.jobRunStatus(`patch-note:${entry.id}`)).toBeNull();

    fail = false;
    const retry = start(store, [N1, N2, N3]);
    await retry.done;
    expect(retry.sent).toEqual([patchNoteMessage(N3)]);
  });

  it('logs the send error even when marking the row failed also fails', async () => {
    const store = new MemoryStore();
    store.failJobRun = () => Promise.reject(new Error('database down'));
    const error = vi.fn();
    const quiet = { ...logger, error, info: vi.fn(), warn: vi.fn() } as unknown as typeof logger;
    await announcePatchNotes({
      store,
      logger: quiet,
      clock: () => new Date('2026-12-17T10:00:00.000Z'),
      recipient: 5,
      notes: [N1],
      send: () => Promise.reject(new Error('telegram down')),
    });
    expect(error).toHaveBeenCalledTimes(2);
    expect(error.mock.calls.map((call) => String(call[1]))).toEqual(['patch_note_failed', 'patch_note_failed']);
  });
});

describe('the recipient', () => {
  it('is ALERT_TELEGRAM_ID when set, else the owner of the register', () => {
    expect(alertRecipient({ ALERT_TELEGRAM_ID: ' 42 ' }, 7)).toBe(42);
    expect(alertRecipient({}, 7)).toBe(7);
    expect(alertRecipient({}, undefined)).toBeNull();
  });

  it('falls back to the owner for a blank value and rejects a set value that is not a positive id', () => {
    expect(alertRecipient({ ALERT_TELEGRAM_ID: '   ' }, 7)).toBe(7);
    for (const bad of ['abc', '0', '-5', '1e2', '007', '4.5', '99999999999999999999']) {
      expect(alertRecipient({ ALERT_TELEGRAM_ID: bad }, 7)).toBeNull();
    }
  });
});

describe('the messages', () => {
  it('puts the header, the title and one bullet per item, escaped', () => {
    const html = patchNoteMessage({ id: 'x', title: 'A <b> & B', items: ['One <i>.', 'Two.'] });
    expect(html).toBe("<b>What's new in Rais</b>\n\n<b>A &lt;b&gt; &amp; B</b>\n• One &lt;i&gt;.\n• Two.");
  });

  it('lists notes newest first for /whatsnew', () => {
    expect(latestNotes(3, [N1, N2, N3, note('2026-12-12-1')]).map((entry) => entry.id)).toEqual(['2026-12-12-1', '2026-12-09-1', '2026-12-05-1']);
    const html = whatsNewMessage([N2, N1]);
    expect(html.indexOf(N2.title)).toBeLessThan(html.indexOf(N1.title));
  });
});
