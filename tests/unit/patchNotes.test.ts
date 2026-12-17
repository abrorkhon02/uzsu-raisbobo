import { describe, expect, it } from 'vitest';
import { patchNoteMessage, whatsNewMessage } from '../../src/copy';
import { createLogger } from '../../src/logger';
import { latestNotes, PATCH_NOTES, type PatchNote } from '../../src/patchNotes';
import { alertRecipient, announcePatchNotes } from '../../src/patchNotesAnnounce';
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
      for (const item of entry.items) expect(item).not.toContain('—');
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

describe('the recipient', () => {
  it('is ALERT_TELEGRAM_ID when set, else the owner of the register', () => {
    expect(alertRecipient({ ALERT_TELEGRAM_ID: ' 42 ' }, 7)).toBe(42);
    expect(alertRecipient({}, 7)).toBe(7);
    expect(alertRecipient({}, undefined)).toBeNull();
    expect(alertRecipient({ ALERT_TELEGRAM_ID: 'abc' }, 7)).toBeNull();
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
