import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLogger } from '../../src/logger';
import { formatNoteDate, PATCH_NOTES } from '../../src/patchNotes';
import { homeCsp, HomePageError, loadHomePage } from '../../src/web/home';
import { SECURITY_HEADERS, startWebServer, type WebServer } from '../../src/web/server';
import { buildHomePage, inlineScriptHashes } from '../../src/web/siteBuild';
import { rawRequest } from '../helpers/fakeGoogle';
import { HOME_PAGE, SITE_SOURCE_DIR } from '../helpers/homePage';

const logger = createLogger('silent');
let server: WebServer | null = null;
const dirs: string[] = [];

afterEach(async () => {
  await server?.close();
  server = null;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const newest = PATCH_NOTES[PATCH_NOTES.length - 1]!;

function inlineScripts(html: string): string[] {
  return [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]!);
}

function scriptSrc(csp: string): string[] {
  const directive = csp.split('; ').find((part) => part.startsWith('script-src '));
  return directive === undefined ? [] : directive.slice('script-src '.length).split(' ');
}

describe('home page', () => {
  it('is served at / with the newest patch note, the privacy link and the Telegram link', async () => {
    server = await startWebServer({ port: 0, home: HOME_PAGE, logger, calendar: null });
    const home = await rawRequest(server.port, 'GET', '/');
    expect(home.status).toBe(200);
    expect(home.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(home.body).toContain(`<span class="v">${newest.version}</span>`);
    expect(home.body).toContain(newest.title);
    expect(home.body).toContain(formatNoteDate(newest.date));
    expect(home.body).toContain('href="/privacy"');
    expect(home.body).toContain('href="https://t.me/uzsu_raisbobo_bot"');
    expect(home.body).toContain('<title>Rais: the UzSU assistant in Telegram</title>');
    expect(home.body).toContain('<meta property="og:type" content="website">');
    expect(home.body).not.toContain('{{');
    expect(home.body).not.toContain('\u2014');
    expect(home.headers['x-content-type-options']).toBe('nosniff');
    expect(home.headers['referrer-policy']).toBe('no-referrer');
  });

  it('allows exactly its own inline scripts, by hash, and no unsafe script source', async () => {
    server = await startWebServer({ port: 0, home: HOME_PAGE, logger, calendar: null });
    const home = await rawRequest(server.port, 'GET', '/');
    const csp = home.headers['content-security-policy']!;
    const scripts = inlineScripts(home.body);
    expect(scripts.length).toBeGreaterThanOrEqual(2);
    const expected = scripts.map((script) => `'sha256-${createHash('sha256').update(script, 'utf8').digest('base64')}'`);
    expect(scriptSrc(csp)).toEqual(expected);
    for (const directive of csp.split('; ').filter((part) => /^(script-src|default-src)/.test(part))) {
      expect(directive).not.toMatch(/unsafe-|https?:|\*/);
    }
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toMatch(/https?:\/\//);
  });

  it('leaves /privacy and the other routes on the standard headers', async () => {
    server = await startWebServer({ port: 0, home: HOME_PAGE, logger, calendar: null });
    const privacy = await rawRequest(server.port, 'GET', '/privacy');
    expect(privacy.status).toBe(200);
    expect(privacy.headers['content-security-policy']).toBe(SECURITY_HEADERS['content-security-policy']);
    expect(privacy.body).toContain('Privacy notice');
    const missing = await rawRequest(server.port, 'GET', '/nope');
    expect(missing.status).toBe(404);
    expect(missing.headers['content-security-policy']).toBe(SECURITY_HEADERS['content-security-policy']);
    expect((await rawRequest(server.port, 'POST', '/')).status).toBe(405);
  });

  it('loads no external resource and makes no network call', () => {
    const external = HOME_PAGE.html.match(/(?:src|href|action)="https?:\/\/[^"]*"/g) ?? [];
    expect([...new Set(external)].sort()).toEqual(['href="https://studentsunion.uz"', 'href="https://t.me/uzsu_raisbobo_bot"']);
    const scripts = inlineScripts(HOME_PAGE.html).join('\n');
    expect(scripts).not.toMatch(/\b(fetch|XMLHttpRequest|sendBeacon|WebSocket|EventSource|importScripts|eval)\s*\(|new Function/);
    expect(HOME_PAGE.html).not.toMatch(/<(link|img|iframe|script)\b[^>]*\b(src|href)="(https?:)?\/\//);
  });

  it('shows every patch note, newest first and open', () => {
    const versions = [...HOME_PAGE.html.matchAll(/<span class="v">([^<]*)<\/span>/g)].map((match) => match[1]);
    expect(versions).toEqual([...PATCH_NOTES].reverse().map((note) => note.version));
    expect(HOME_PAGE.html.match(/<details open>/g)).toHaveLength(1);
    const withOwnNote = buildHomePage(SITE_SOURCE_DIR, [...PATCH_NOTES, { id: 'x', version: '9.9', date: '2027-01-02', title: 'A <b>new</b> thing', items: ['Does <i>it</i>.'] }]);
    expect(withOwnNote.html).toContain('<span class="v">9.9</span>');
    expect(withOwnNote.html).toContain('A &lt;b&gt;new&lt;/b&gt; thing');
    expect(withOwnNote.html).toContain('<li>Does &lt;i&gt;it&lt;/i&gt;.</li>');
  });

  it('refuses a script it cannot cover by a hash', () => {
    expect(() => inlineScriptHashes('<script src="/x.js"></script>')).toThrow(/cannot be covered/);
    expect(inlineScriptHashes('<script>a()</script>')).toEqual([`'sha256-${createHash('sha256').update('a()').digest('base64')}'`]);
  });
});

describe('built home page file', () => {
  it('round-trips through the files the build writes', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rais-site-'));
    dirs.push(dir);
    writeFileSync(path.join(dir, 'index.html'), HOME_PAGE.html);
    writeFileSync(path.join(dir, 'script-hashes.json'), JSON.stringify(HOME_PAGE.scriptHashes));
    expect(loadHomePage(dir)).toEqual(HOME_PAGE);
    expect(homeCsp(HOME_PAGE.scriptHashes)).toContain(`script-src ${HOME_PAGE.scriptHashes.join(' ')};`);
  });

  it('fails the start with the path of the missing file, not a request', async () => {
    const dir = path.join(tmpdir(), 'rais-site-missing');
    expect(() => loadHomePage(dir)).toThrow(HomePageError);
    expect(() => loadHomePage(dir)).toThrow(path.join(dir, 'index.html'));
    // startWebServer without a given page reads dist/site, which does not exist next to the sources.
    await expect(startWebServer({ port: 0, logger, calendar: null })).rejects.toThrow(/home page not found or unreadable at .*index\.html/);
  });
});
