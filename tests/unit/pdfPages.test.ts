import { describe, expect, it } from 'vitest';
import { countPdfPages, fileBlock, fileTokenBound, PDF_API_PAGES, PDF_PAGE_TOKEN_BOUND } from '../../src/model/files';
import { maxRequestCostMicroUsd } from '../../src/model/spend';
import type Anthropic from '@anthropic-ai/sdk';

const bytes = (text: string) => Buffer.from(text, 'latin1');
const params = (): Anthropic.MessageCreateParamsNonStreaming => ({
  model: 'claude-sonnet-5-5',
  max_tokens: 100,
  messages: [{ role: 'user', content: [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'QQ==' } }, { type: 'text', text: 'hi' }] }],
});

describe('countPdfPages', () => {
  it('uses the largest /Count of a /Type /Pages object when visible', () => {
    const pdf = '%PDF-1.4\n1 0 obj\n<< /Type /Pages /Count 30 /Kids [2 0 R] >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 12 >>\nendobj\n3 0 obj\n<< /Type /Page >>\nendobj\n';
    expect(countPdfPages(bytes(pdf), 30)).toBe(30);
  });

  it('falls back to counting /Type /Page objects without a /Count', () => {
    expect(countPdfPages(bytes('%PDF-1.4\n<< /Type /Pages >>\n<< /Type /Page >>\n<< /Type /Page >>\n'), 30)).toBe(2);
  });

  it('trusts no count when the PDF has compressed object streams', () => {
    expect(countPdfPages(bytes('%PDF-1.5\n<< /Type /Pages /Count 3 >>\n<< /Type /Page >>\n<< /Type /ObjStm /N 5 >>\n'), 30)).toBe(0);
  });

  it('takes the page tally when it is larger than a stale /Count', () => {
    const pdf = '%PDF-1.4\n1 0 obj\n<< /Type /Pages /Count 1 >>\nendobj\n2 0 obj\n<< /Type /Page >>\nendobj\n3 0 obj\n<< /Type /Page >>\nendobj\n4 0 obj\n<< /Type /Page >>\nendobj\n';
    expect(countPdfPages(bytes(pdf), 30)).toBe(3);
  });

  it.each([
    [29, 29],
    [30, 30],
    [31, 31],
  ])('counts %i page objects to the last one', (pages, expected) => {
    expect(countPdfPages(bytes(`%PDF-1.4\n${'<< /Type /Page >>\nendobj\n'.repeat(pages)}`), 30)).toBe(expected);
  });

  it('finds the /Count of the last object, after which the file ends', () => {
    expect(countPdfPages(bytes('%PDF-1.4\n1 0 obj\n<< /Type /Page >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 7 >>'), 30)).toBe(7);
  });

  it('reads no /Count from the object after the page tree', () => {
    expect(countPdfPages(bytes('%PDF-1.4\n<< /Type /Pages >>\nendobj\n<< /Type /Outlines /Count 9 >>\nendobj\n<< /Type /Page >>'), 30)).toBe(1);
  });

  it('stops counting page objects one past the limit', () => {
    expect(countPdfPages(bytes('/Type /Page\n'.repeat(500)), 30)).toBe(31);
  });

  it('stops at the first /Count past the limit', () => {
    expect(countPdfPages(bytes('/Type /Pages /Count 31\nendobj\n/Type /Pages /Count 500\nendobj\n'), 30)).toBe(31);
  });

  it.each([
    ['9007199254740991', 9007199254740991],
    ['9007199254740992', 0],
    ['9'.repeat(400), 0],
  ])('takes a /Count of %s as %d', (count, expected) => {
    expect(countPdfPages(bytes(`%PDF-1.4\n<< /Type /Pages /Count ${count} >>\n<< /Type /Page >>`), 30)).toBe(expected);
  });

  it('reports 0 when there is nothing to count', () => {
    expect(countPdfPages(bytes('%PDF-1.4\n'), 30)).toBe(0);
  });
});

describe('spend admission of a PDF', () => {
  it('prices a known page count by pages and an unknown one (0) as 100 pages', () => {
    const file = (pages: number) => ({ kind: 'pdf' as const, data: 'QQ==', pages });
    expect(fileTokenBound(file(5))).toBe(5 * PDF_PAGE_TOKEN_BOUND);
    expect(fileTokenBound(file(0))).toBe(PDF_API_PAGES * PDF_PAGE_TOKEN_BOUND);
    expect(maxRequestCostMicroUsd(params(), [file(0)])).toBeGreaterThan(maxRequestCostMicroUsd(params(), [file(5)]));
  });
});

describe('spend admission of a text file', () => {
  const textFile = (length: number) => ({ kind: 'text' as const, name: 'a.csv', format: 'CSV', text: 'x'.repeat(length), truncated: false });
  const cost = (length: number) => {
    const file = textFile(length);
    return maxRequestCostMicroUsd({ ...params(), messages: [{ role: 'user', content: [fileBlock(file)] }] }, [file]);
  };

  it('counts one token a character', () => {
    expect(fileTokenBound(textFile(1234))).toBe(1234);
  });

  it('prices the text once, not again as part of the request', () => {
    // 1,000 more characters are 1,000 more tokens at the 1h cache write rate, $4 a million.
    expect(cost(2000) - cost(1000)).toBe(4000);
  });
});
