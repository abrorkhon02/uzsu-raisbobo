import { describe, expect, it, vi } from 'vitest';
import {
  WHATS_NEW_PAGE_SIZE,
  patchNoteBlock,
  patchNoteMessage,
  whatsNewMessage,
  whatsNewPageFor,
  whatsNewPageFromCallback,
} from '../../src/copy';
import { visibleLength } from '../../src/text';
import { createLogger } from '../../src/logger';
import { formatNoteDate, latestNotes, PATCH_NOTES, type PatchNote } from '../../src/patchNotes';
import { alertRecipient } from '../../src/health/stopAlert';
import { announcePatchNotes } from '../../src/patchNotesAnnounce';
import { MemoryStore } from '../helpers/memoryStore';
import { htmlProblem } from '../helpers/telegram';

const logger = createLogger('silent');
const note = (id: string, version = '0.1', date = id.slice(0, 10), title = `Title ${id}`): PatchNote => ({ id, version, date, title, items: [`Do ${id}.`] });
const N1 = note('2026-12-01-1', '0.1', '2026-12-01');
const N2 = note('2026-12-05-1', '0.2', '2026-12-05');
const N3 = note('2026-12-09-1', '0.3', '2026-12-09');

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
  const versionKey = (version: string): [number, number] => {
    const match = /^(\d+)\.(\d+)$/.exec(version);
    expect(match).not.toBeNull();
    return [Number(match![1]), Number(match![2])];
  };
  const after = (a: [number, number], b: [number, number]): boolean => a[0] !== b[0] ? a[0] > b[0] : a[1] > b[1];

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

  it('has versions that strictly increase and dates that never decrease', () => {
    for (let i = 0; i < PATCH_NOTES.length; i += 1) {
      const entry = PATCH_NOTES[i]!;
      expect(entry.version).toMatch(/^\d+\.\d+$/);
      expect(entry.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(entry.id.startsWith(`${entry.date}-`)).toBe(true);
      if (i === 0) continue;
      const previous = PATCH_NOTES[i - 1]!;
      expect(after(versionKey(entry.version), versionKey(previous.version))).toBe(true);
      expect(entry.date >= previous.date).toBe(true);
    }
  });

  it('starts at version 0.1 on 2026-12-09 and ends with the newest release', () => {
    expect(PATCH_NOTES[0]).toMatchObject({ version: '0.1', date: '2026-12-09' });
    expect(after(versionKey(PATCH_NOTES.at(-1)!.version), versionKey(PATCH_NOTES.at(-2)!.version))).toBe(true);
  });

  it('has a title and short items without em dashes in every note', () => {
    for (const entry of PATCH_NOTES) {
      expect(entry.title).not.toBe('');
      expect(entry.items.length).toBeGreaterThan(0);
      for (const item of entry.items) {
        expect(item.trim()).not.toBe('');
        expect(item).not.toContain('\u2014');
      }
    }
  });

  it('formats a note date as day, short month and year', () => {
    expect(formatNoteDate('2026-12-08')).toBe('8 Dec 2026');
    expect(formatNoteDate('2026-12-17')).toBe('17 Dec 2026');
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

  it('never announces a backfilled note, even when it is new', async () => {
    const store = new MemoryStore();
    await start(store, [N1, N2]).done;
    const old: PatchNote = { ...note('2026-12-09-1'), backfilled: true };
    const next = start(store, [old, N1, N2, N3]);
    await next.done;
    expect(next.sent).toEqual([patchNoteMessage(N3)]);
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
  it('puts the header, the version, date and title heading, and the items in an expandable quote, escaped', () => {
    const html = patchNoteMessage({ id: 'x', version: '0.3', date: '2026-12-16', title: 'A <b> & B', items: ['One <i>.', 'Two.'] });
    expect(html).toBe("<b>What's new in Rais</b>\n\n<b>Rais 0.3</b> · 16 Dec 2026 · A &lt;b&gt; &amp; B\n<blockquote expandable>• One &lt;i&gt;.\n• Two.</blockquote>");
    expect(htmlProblem(html)).toBeNull();
  });

  it('lists notes newest first for /whatsnew', () => {
    expect(latestNotes(3, [N1, N2, N3, note('2026-12-12-1', '0.4', '2026-12-12')]).map((entry) => entry.id)).toEqual(['2026-12-12-1', '2026-12-09-1', '2026-12-05-1']);
    const html = whatsNewMessage([N2, N1]);
    expect(html.indexOf('Rais 0.2')).toBeLessThan(html.indexOf('Rais 0.1'));
    expect(html).toContain('<blockquote expandable>');
  });

  it('shows newest first on one page for plain, all and unknown arguments, and one version for an exact one', () => {
    const notes = [N1, N2, N3];
    const plain = whatsNewPageFor('', notes)!;
    expect(plain.html).toBe(whatsNewMessage([N3, N2, N1]));
    expect(plain.keyboard).toEqual([]);
    expect(plain.pages).toBe(1);
    expect(whatsNewPageFor('all', notes)).toEqual(plain);
    expect(whatsNewPageFor('99', notes)).toEqual(plain);
    expect(whatsNewPageFor('later', notes)).toEqual(plain);
    expect(whatsNewPageFor('0.2', notes)).toEqual({ html: whatsNewMessage([N2]), keyboard: [], page: 1, pages: 1 });
  });

  it('returns no page when there are no notes', () => {
    expect(whatsNewPageFor('', [])).toBeNull();
    expect(whatsNewPageFromCallback('wn:1')).not.toBeNull();
    expect(whatsNewPageFromCallback('wn:1', [])).toBeNull();
  });

  it('puts the 5 newest versions on page 1 and the rest on the next page, with only buttons that lead somewhere', () => {
    const notes = Array.from({ length: 7 }, (_, i) => note(`2026-12-0${i + 1}-1`, `0.${i + 1}`, `2026-12-0${i + 1}`));
    const first = whatsNewPageFor('', notes)!;
    expect(WHATS_NEW_PAGE_SIZE).toBe(5);
    expect(first.page).toBe(1);
    expect(first.pages).toBe(2);
    expect(first.html.startsWith("<b>What's new in Rais</b> · 1/2\n\n")).toBe(true);
    for (const version of ['0.7', '0.6', '0.5', '0.4', '0.3']) expect(first.html).toContain(`Rais ${version}`);
    expect(first.html).not.toContain('Rais 0.2');
    expect(first.html).not.toContain('Rais 0.1');
    expect(first.keyboard).toEqual([[{ text: 'Older ›', callback_data: 'wn:2' }]]);

    const second = whatsNewPageFromCallback('wn:2', notes)!;
    expect(second.page).toBe(2);
    expect(second.pages).toBe(2);
    expect(second.html.startsWith("<b>What's new in Rais</b> · 2/2\n\n")).toBe(true);
    expect(second.html).toContain('Rais 0.2');
    expect(second.html).toContain('Rais 0.1');
    expect(second.html).not.toContain('Rais 0.7');
    expect(second.keyboard).toEqual([[{ text: '‹ Newer', callback_data: 'wn:1' }]]);
    expect(whatsNewPageFromCallback('wn:1', notes)!.html).toBe(first.html);
  });

  it('offers both directions on a middle page and refuses malformed or out-of-range callbacks', () => {
    const notes = Array.from({ length: 11 }, (_, i) => note(`2026-12-${String(i + 1).padStart(2, '0')}-1`, `0.${i + 1}`, `2026-12-${String(i + 1).padStart(2, '0')}`));
    const middle = whatsNewPageFromCallback('wn:2', notes)!;
    expect(middle.pages).toBe(3);
    expect(middle.keyboard).toEqual([
      [
        { text: '‹ Newer', callback_data: 'wn:1' },
        { text: 'Older ›', callback_data: 'wn:3' },
      ],
    ]);
    for (const data of ['wn:0', 'wn:01', 'wn:4', 'wn:99', 'wn:', 'wn:x', 'wx:1', '']) expect(whatsNewPageFromCallback(data, notes)).toBeNull();
  });

  it('keeps the header attached to an oversized first note across pages within the message limit', () => {
    const oversized: PatchNote = {
      id: '2026-12-17-9',
      version: '0.9',
      date: '2026-12-17',
      title: 'Oversized',
      items: Array.from({ length: 120 }, (_, i) => `Item ${i + 1} ${'x'.repeat(40)}.`),
    };
    const first = whatsNewPageFor('', [oversized])!;
    expect(first.pages).toBeGreaterThan(1);
    const pages = Array.from({ length: first.pages }, (_, i) => whatsNewPageFromCallback(`wn:${i + 1}`, [oversized])!);
    for (const page of pages) {
      expect(htmlProblem(page.html)).toBeNull();
      expect(visibleLength(page.html)).toBeLessThanOrEqual(4096);
      expect(page.html).not.toBe("<b>What's new in Rais</b>");
    }
    expect(pages[0]!.html.startsWith("<b>What's new in Rais</b> · 1/")).toBe(true);
    expect(pages[0]!.html).toContain('<b>Rais 0.9</b>');
    expect(pages.map((page) => page.html).join('\n')).toContain('Item 120');
    expect(first.keyboard).toEqual([[{ text: 'Older ›', callback_data: 'wn:2' }]]);

    const tinyFirst = whatsNewPageFor('', [oversized], 120)!;
    expect(tinyFirst.pages).toBeGreaterThan(1);
    const tiny = Array.from({ length: tinyFirst.pages }, (_, i) => whatsNewPageFromCallback(`wn:${i + 1}`, [oversized], 120)!);
    expect(tiny[0]!.html).not.toBe("<b>What's new in Rais</b>");
    expect(tiny[0]!.html.startsWith("<b>What's new in Rais</b> · 1/")).toBe(true);
    for (const page of tiny) {
      expect(htmlProblem(page.html)).toBeNull();
      expect(visibleLength(page.html)).toBeLessThanOrEqual(120);
    }
    expect(tiny.map((page) => page.html).join('\n')).toContain('Item 120');
  });

  it('keeps every page body plus its label within a small limit', () => {
    const notes: PatchNote[] = Array.from({ length: 8 }, (_, i) => ({
      id: `2026-12-${String(i + 1).padStart(2, '0')}-1`,
      version: `0.${i + 1}`,
      date: '2026-12-10',
      title: `Release ${i + 1}`,
      items: [`Item one of release ${i + 1} with enough words to matter.`],
    }));
    const limit = 140;
    const first = whatsNewPageFor('', notes, limit)!;
    expect(first.pages).toBeGreaterThan(1);
    const pages = Array.from({ length: first.pages }, (_, i) => whatsNewPageFromCallback(`wn:${i + 1}`, notes, limit)!);
    for (const page of pages) {
      expect(htmlProblem(page.html)).toBeNull();
      expect(visibleLength(page.html)).toBeLessThanOrEqual(limit);
    }
  });

  it('fits fewer than 5 versions on a page when 5 would pass the message limit, and splits only between versions when they fit', () => {
    const longNotes: PatchNote[] = Array.from({ length: 8 }, (_, i) => ({
      id: `2026-12-1${i}-1`,
      version: `0.${i + 1}`,
      date: '2026-12-10',
      title: `Release ${i + 1}`,
      items: Array.from({ length: 6 }, (_, j) => `Item ${j + 1} of release ${i + 1} ${'x'.repeat(180)}.`),
    }));
    const blocks = [...longNotes].reverse().map(patchNoteBlock);
    const first = whatsNewPageFor('', longNotes)!;
    expect(first.pages).toBeGreaterThan(1);
    const pages = Array.from({ length: first.pages }, (_, i) => whatsNewPageFromCallback(`wn:${i + 1}`, longNotes)!);
    const pageBlocks = pages.map((page) => {
      expect(htmlProblem(page.html)).toBeNull();
      expect(visibleLength(page.html)).toBeLessThanOrEqual(4096);
      expect(page.html.split('<blockquote expandable>')).toHaveLength(page.html.split('</blockquote>').length);
      const headerEnd = page.html.indexOf('\n\n');
      return page.html.slice(headerEnd + 2).split('\n\n');
    });
    expect(Math.min(...pageBlocks.map((entries) => entries.length))).toBeLessThan(WHATS_NEW_PAGE_SIZE);
    for (const entries of pageBlocks) for (const block of entries) expect(blocks).toContain(block);
    expect(pageBlocks.flat()).toEqual(blocks);
  });
});
