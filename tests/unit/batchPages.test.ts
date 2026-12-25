import { describe, expect, it } from 'vitest';
import { BatchPages, batchPageAt, batchPageStarts, type BatchPagesDeps } from '../../src/services/batchPages';
import { pageCallbackData, parseCallbackData } from '../../src/services/actions';

import { visibleLength } from '../../src/text';
import { cardText, type BatchPayload } from '../../src/tools/actions';

const ID = '3f2b8c1e-5d4a-4c9b-8a7e-1b2c3d4e5f60';

/** `fits` for steps of the given sizes: a range fits when its sizes add up to at most `room`. */
const room = (sizes: number[], limit: number) => (from: number, to: number) => sizes.slice(from, to).reduce((sum, size) => sum + size, 0) <= limit;

describe('batchPageStarts', () => {
  it('starts a new page at the step that would not fit the page before it', () => {
    expect(batchPageStarts(6, room([400, 400, 400, 900, 100, 100], 1000))).toEqual([0, 2, 3, 5]);
  });

  it('keeps all steps on one page when they fit together', () => {
    expect(batchPageStarts(3, room([100, 100, 100], 1000))).toEqual([0]);
  });

  it('gives no pages when a single step does not fit one', () => {
    expect(batchPageStarts(3, room([100, 1200, 100], 1000))).toBeNull();
  });
});

describe('BatchPages.startsOf', () => {
  it('leaves room on every page for the note on what is not on the card', () => {
    const pages = new BatchPages({ linkPolicy: () => ({ telegram: { chatIds: [], usernames: [], invites: [] }, asker: '' }) } as unknown as BatchPagesDeps);
    const steps = Array.from({ length: 12 }, () => ({ action: 'create' as const, teamId: 't', teamName: 'Operations', title: 'Tea', description: 'd'.repeat(880), dueDate: null, assigneeId: null, assigneeName: null }));
    const payload: BatchPayload = { kind: 'linear_batch', askerName: 'Amina', steps, notIncluded: 'n'.repeat(300) };

    const starts = pages.startsOf(payload)!;

    expect(starts).toEqual([0, 3, 6, 9]);
    expect(pages.startsOf({ ...payload, notIncluded: undefined })).toEqual([0, 4, 8]);
    const lengths = starts.map((_, index) => visibleLength(cardText(payload, 'pending', undefined, undefined, undefined, batchPageAt(steps.length, starts, index))));
    expect(lengths.filter((length) => length > 3796)).toEqual([]);
  });
});

describe('batchPageAt', () => {
  it('names the steps of a page from where it starts to where the next one starts', () => {
    expect(batchPageAt(6, [0, 2, 3], 1)).toEqual({ index: 1, pages: 3, from: 2, to: 3 });
    expect(batchPageAt(6, [0, 2, 3], 2)).toEqual({ index: 2, pages: 3, from: 3, to: 6 });
  });
});

describe('page button data', () => {
  it('reads the card id and the page, and stays within the 64 bytes Telegram allows', () => {
    const data = pageCallbackData(ID, 100);

    expect(Buffer.byteLength(data)).toBeLessThanOrEqual(64);
    expect(parseCallbackData(data)).toEqual({ choice: 'pg', id: ID, page: 100 });
  });

  it('refuses page 0 and a page of four digits', () => {
    expect(parseCallbackData(`act:pg:${ID}:0`)).toBeNull();
    expect(parseCallbackData(`act:pg:${ID}:1000`)).toBeNull();
  });
});
