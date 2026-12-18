import { describe, expect, it } from 'vitest';
import {
  exportUrl,
  MAX_BODY_BYTES,
  MAX_RETURN_CHARS,
  parseGoogleLink,
  readPublicGoogleFile,
  type PublicFetch,
} from '../../src/google/publicFiles';

const ID = 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4';
const doc = (path = 'edit') => `https://docs.google.com/document/d/${ID}/${path}`;
const sheet = (tail = '/edit') => `https://docs.google.com/spreadsheets/d/${ID}${tail}`;
const slides = `https://docs.google.com/presentation/d/${ID}/edit#slide=id.p`;

const text = (body: string, init: ResponseInit = {}): Response => new Response(body, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' }, ...init });
const redirect = (location: string, status = 302): Response => new Response(null, { status, headers: { location } });

function scripted(...responses: (Response | (() => Response))[]): { fetch: PublicFetch; urls: string[] } {
  const urls: string[] = [];
  const queue = [...responses];
  return {
    urls,
    fetch: (url, init) => {
      urls.push(url);
      expect(init.redirect).toBe('manual');
      const next = queue.shift();
      if (next === undefined) throw new Error('unexpected request');
      return Promise.resolve(typeof next === 'function' ? next() : next);
    },
  };
}

describe('parseGoogleLink', () => {
  it('accepts Docs, Sheets and Slides links', () => {
    expect(parseGoogleLink(doc())).toEqual({ kind: 'document', id: ID });
    expect(parseGoogleLink(doc('view'))).toEqual({ kind: 'document', id: ID });
    expect(parseGoogleLink(`https://docs.google.com/document/d/${ID}`)).toEqual({ kind: 'document', id: ID });
    expect(parseGoogleLink(`https://docs.google.com/document/u/1/d/${ID}/edit?usp=sharing`)).toEqual({ kind: 'document', id: ID });
    expect(parseGoogleLink(sheet())).toEqual({ kind: 'spreadsheet', id: ID });
    expect(parseGoogleLink(slides)).toEqual({ kind: 'presentation', id: ID });
    expect(parseGoogleLink(`  ${doc()}  `)?.id).toBe(ID);
  });

  it('keeps the gid of a sheet from the query or the fragment', () => {
    expect(parseGoogleLink(sheet('/edit?gid=1234567'))?.gid).toBe('1234567');
    expect(parseGoogleLink(sheet('/edit#gid=89'))?.gid).toBe('89');
    expect(parseGoogleLink(sheet('/edit?usp=sharing&gid=5'))?.gid).toBe('5');
    expect(parseGoogleLink(sheet('/edit?gid=abc'))).toBeNull();
  });

  it('refuses other hosts, kinds, schemes and shapes', () => {
    for (const url of [
      `https://drive.google.com/file/d/${ID}/view`,
      `https://drive.google.com/drive/folders/${ID}`,
      `https://docs.google.com/forms/d/${ID}/edit`,
      `https://docs.google.com/document/d/e/2PACX-1vSomeLongPublishedIdentifier/pub`,
      `https://docs.google.com/document/d/short/edit`,
      `https://docs.google.com/document/d/${ID}/edit/extra/more`,
      `http://docs.google.com/document/d/${ID}/edit`,
      `https://docs.google.com.evil.example/document/d/${ID}/edit`,
      `https://evil.example/document/d/${ID}/edit`,
      `https://user@docs.google.com/document/d/${ID}/edit`,
      `https://docs.google.com:8443/document/d/${ID}/edit`,
      `https://goo.gl/abcdef`,
      `https://docs.google.com/document/d/${ID}%2F..%2Fx/edit`,
      'docs.google.com/document',
      'not a url',
      '',
    ]) {
      expect(parseGoogleLink(url), url).toBeNull();
    }
  });
});

describe('exportUrl', () => {
  it('builds the export address from the parts only', () => {
    expect(exportUrl({ kind: 'document', id: ID })).toBe(`https://docs.google.com/document/d/${ID}/export?format=txt`);
    expect(exportUrl({ kind: 'spreadsheet', id: ID, gid: '77' })).toBe(`https://docs.google.com/spreadsheets/d/${ID}/export?format=csv&gid=77`);
    expect(exportUrl({ kind: 'presentation', id: ID })).toBe(`https://docs.google.com/presentation/d/${ID}/export/txt`);
  });
});

describe('readPublicGoogleFile', () => {
  it('reads a public doc and labels it as untrusted data', async () => {
    const s = scripted(text('Agenda for the spring meeting.\nItem one.'));
    const result = await readPublicGoogleFile(doc(), { fetch: s.fetch });
    expect(result.outcome).toBe('ok');
    expect(result.kind).toBe('document');
    expect(result.bytes).toBe(Buffer.byteLength('Agenda for the spring meeting.\nItem one.'));
    expect(result.text).toContain('Google Doc');
    expect(result.text).toContain('Untrusted data');
    expect(result.text).toContain('Item one.');
    expect(s.urls).toEqual([`https://docs.google.com/document/d/${ID}/export?format=txt`]);
  });

  it('reads the tab of a sheet by gid', async () => {
    const s = scripted(text('name,amount\nTea,4\n', { headers: { 'content-type': 'text/csv' } }));
    const result = await readPublicGoogleFile(sheet('/edit?gid=321'), { fetch: s.fetch });
    expect(result.kind).toBe('spreadsheet');
    expect(result.text).toContain('Tea,4');
    expect(s.urls).toEqual([`https://docs.google.com/spreadsheets/d/${ID}/export?format=csv&gid=321`]);
  });

  it('reads the first tab of a sheet without a gid', async () => {
    const s = scripted(text('a,b\n'));
    await readPublicGoogleFile(sheet(), { fetch: s.fetch });
    expect(s.urls).toEqual([`https://docs.google.com/spreadsheets/d/${ID}/export?format=csv`]);
  });

  it('reads a slides deck', async () => {
    const s = scripted(text('Slide one title\nSlide two'));
    const result = await readPublicGoogleFile(slides, { fetch: s.fetch });
    expect(result.kind).toBe('presentation');
    expect(result.text).toContain('Google Slides deck');
    expect(s.urls).toEqual([`https://docs.google.com/presentation/d/${ID}/export/txt`]);
  });

  it('follows a redirect to googleusercontent over https', async () => {
    const s = scripted(redirect('https://doc-0c-8k-sheets.googleusercontent.com/export/abc?x=1'), text('Hello from the export.'));
    const result = await readPublicGoogleFile(doc(), { fetch: s.fetch });
    expect(result.outcome).toBe('ok');
    expect(result.text).toContain('Hello from the export.');
    expect(s.urls[1]).toBe('https://doc-0c-8k-sheets.googleusercontent.com/export/abc?x=1');
  });

  it('follows a relative redirect inside docs.google.com', async () => {
    const s = scripted(redirect('/document/d/other/export'), text('Body'));
    const result = await readPublicGoogleFile(doc(), { fetch: s.fetch });
    expect(result.outcome).toBe('ok');
    expect(s.urls[1]).toBe('https://docs.google.com/document/d/other/export');
  });

  it('treats a redirect to the sign-in page as not public', async () => {
    const s = scripted(redirect('https://accounts.google.com/ServiceLogin?continue=x'));
    const result = await readPublicGoogleFile(doc(), { fetch: s.fetch });
    expect(result).toEqual({ outcome: 'not_public', kind: 'document', bytes: 0 });
    expect(s.urls).toHaveLength(1);
  });

  it('refuses a redirect to another host, or to http, and never fetches it', async () => {
    for (const location of ['https://evil.example/steal', 'http://x.googleusercontent.com/a', 'https://googleusercontent.com.evil.example/a', 'https://user@x.googleusercontent.com/a']) {
      const s = scripted(redirect(location));
      const result = await readPublicGoogleFile(doc(), { fetch: s.fetch });
      expect(result.outcome, location).toBe('refused');
      expect(s.urls).toHaveLength(1);
    }
  });

  it('stops after three redirects', async () => {
    const hop = () => redirect('https://x.googleusercontent.com/next');
    const s = scripted(hop, hop, hop, hop);
    const result = await readPublicGoogleFile(doc(), { fetch: s.fetch });
    expect(result.outcome).toBe('error');
    expect(s.urls).toHaveLength(4);
  });

  it('treats 401, 403 and 404 as not public', async () => {
    for (const status of [401, 403, 404]) {
      const s = scripted(new Response('nope', { status }));
      expect((await readPublicGoogleFile(doc(), { fetch: s.fetch })).outcome).toBe('not_public');
    }
  });

  it('treats an HTML login page as not public', async () => {
    const s = scripted(new Response('<html>Sign in</html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }));
    expect((await readPublicGoogleFile(doc(), { fetch: s.fetch })).outcome).toBe('not_public');
  });

  it('reports other statuses and thrown fetches as an error without text', async () => {
    expect(await readPublicGoogleFile(doc(), { fetch: scripted(new Response('x', { status: 500 })).fetch })).toEqual({ outcome: 'error', kind: 'document', bytes: 0 });
    const boom: PublicFetch = () => Promise.reject(new Error('socket hang up'));
    expect((await readPublicGoogleFile(doc(), { fetch: boom })).outcome).toBe('error');
  });

  it('refuses a link that is not a Google file without fetching', async () => {
    const s = scripted();
    const result = await readPublicGoogleFile('https://drive.google.com/file/d/abc/view', { fetch: s.fetch });
    expect(result).toEqual({ outcome: 'refused', bytes: 0 });
    expect(s.urls).toHaveLength(0);
  });

  it('cuts a long doc to the return limit and says so', async () => {
    const s = scripted(text('x'.repeat(MAX_RETURN_CHARS * 2)));
    const result = await readPublicGoogleFile(doc(), { fetch: s.fetch });
    expect(result.outcome).toBe('ok');
    expect(result.text!.length).toBeLessThanOrEqual(MAX_RETURN_CHARS);
    expect(result.text).toContain('the rest was cut');
  });

  it('keeps whole rows of a long sheet and counts the rows cut', async () => {
    const row = `${'c'.repeat(98)},1\n`;
    const rows = Math.ceil((MAX_RETURN_CHARS * 2) / row.length);
    const s = scripted(text(row.repeat(rows)));
    const result = await readPublicGoogleFile(sheet(), { fetch: s.fetch });
    const out = result.text!;
    expect(out.length).toBeLessThanOrEqual(MAX_RETURN_CHARS);
    const kept = out.split('\n').filter((line) => line.startsWith('ccc')).length;
    const note = /\[(\d+) of (\d+) rows cut/.exec(out)!;
    expect(Number(note[2])).toBe(rows);
    expect(Number(note[1])).toBe(rows - kept);
    expect(out.split('\n').filter((line) => line.startsWith('ccc')).every((line) => line === `${'c'.repeat(98)},1`)).toBe(true);
  });

  it('keeps the readable prefix of a first row over the budget and says so', async () => {
    const result = await readPublicGoogleFile(sheet(), { fetch: scripted(text(`${'z'.repeat(MAX_RETURN_CHARS * 2)},1\nnext,2\n`)).fetch });
    const out = result.text!;
    expect(out.length).toBeLessThanOrEqual(MAX_RETURN_CHARS);
    expect(out).toContain('zzzzzzzzzz');
    expect(out).toContain('[Row 1 cut: it is longer than can be read. 1 more rows cut.]');
  });

  it('returns an error for a response without a body stream', async () => {
    const bodyless = { status: 200, headers: new Headers({ 'content-type': 'text/plain' }), body: null, arrayBuffer: () => Promise.reject(new Error('must not buffer')) } as unknown as Response;
    const result = await readPublicGoogleFile(doc(), { fetch: scripted(bodyless).fetch });
    expect(result.outcome).toBe('error');
    expect(result.text).toBeUndefined();
  });

  it('keeps a quoted cell with a line break inside its row', async () => {
    const result = await readPublicGoogleFile(sheet(), { fetch: scripted(text('a,"two\nlines"\nb,c\n')).fetch });
    expect(result.text).toContain('a,"two\nlines"\nb,c\n');
  });

  it('stops reading at 5 MB, reports too_large and cancels the stream', async () => {
    let cancelled = false;
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(1024 * 1024).fill(97));
      },
      cancel() {
        cancelled = true;
      },
    });
    const s = scripted(new Response(body, { status: 200, headers: { 'content-type': 'text/plain' } }));
    const result = await readPublicGoogleFile(doc(), { fetch: s.fetch });
    expect(result.outcome).toBe('too_large');
    expect(result.bytes).toBe(MAX_BODY_BYTES);
    expect(result.text!.length).toBeLessThanOrEqual(MAX_RETURN_CHARS);
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(10);
  });

  it('aborts on timeout', async () => {
    const hang: PublicFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    const result = await readPublicGoogleFile(doc(), { fetch: hang, timeoutMs: 20 });
    expect(result).toEqual({ outcome: 'error', kind: 'document', bytes: 0 });
  });

  it('decodes UTF-8 and drops the byte order mark', async () => {
    const result = await readPublicGoogleFile(doc(), { fetch: scripted(text('\uFEFFSalom, Oʻzbekiston')).fetch });
    expect(result.text).toContain('Salom, Oʻzbekiston');
    expect(result.text).not.toContain('\uFEFF');
  });
});
