import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLogger } from '../../src/logger';
import { formatNoteDate, PATCH_NOTES } from '../../src/patchNotes';
import { homePage } from '../../src/web/home';
import { SECURITY_HEADERS, startWebServer, type WebServer } from '../../src/web/server';
import { rawRequest } from '../helpers/fakeGoogle';

const SITE_SOURCE_DIR = path.resolve(__dirname, '../../site');
const logger = createLogger('silent');
let server: WebServer | null = null;
const dirs: string[] = [];

afterEach(async () => {
  await server?.close();
  server = null;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const newest = PATCH_NOTES[PATCH_NOTES.length - 1]!;
const ATTACK = '<script>alert(1)</script>';

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'rais-site-'));
  dirs.push(dir);
  return dir;
}

/** Independent extraction from a response body: every plain `<script>...</script>`. */
function inlineScripts(html: string): string[] {
  return [...html.matchAll(/<script>([\s\S]*?)<\/script\s*>/g)].map((match) => match[1]!);
}

function hashesOf(scripts: readonly string[]): string[] {
  return scripts.map((script) => `'sha256-${createHash('sha256').update(script, 'utf8').digest('base64')}'`);
}

function scriptSrc(csp: string): string[] {
  const directive = csp.split('; ').find((part) => part.startsWith('script-src '));
  return directive === undefined ? [] : directive.slice('script-src '.length).split(' ');
}

describe('home page', () => {
  it('is served at / with the newest patch note, the privacy link and the Telegram link', async () => {
    server = await startWebServer({ port: 0, logger, calendar: null });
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
    server = await startWebServer({ port: 0, logger, calendar: null });
    const home = await rawRequest(server.port, 'GET', '/');
    const csp = home.headers['content-security-policy']!;
    const scripts = inlineScripts(home.body);
    expect(scripts.length).toBeGreaterThanOrEqual(2);
    expect(scriptSrc(csp)).toEqual(hashesOf(scripts));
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
    server = await startWebServer({ port: 0, logger, calendar: null });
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
    const page = homePage();
    const external = page.html.match(/(?:src|href|action)="https?:\/\/[^"]*"/g) ?? [];
    expect([...new Set(external)].sort()).toEqual(['href="https://studentsunion.uz"', 'href="https://t.me/uzsu_raisbobo_bot"']);
    const scripts = inlineScripts(page.html).join('\n');
    expect(scripts).not.toMatch(/\b(fetch|XMLHttpRequest|sendBeacon|WebSocket|EventSource|importScripts|eval)\s*\(|new Function/);
    expect(page.html).not.toMatch(/<(link|img|iframe|script)\b[^>]*\b(src|href)="(https?:)?\/\//);
  });

  it('shows every patch note, newest first and open', () => {
    const page = homePage();
    const versions = [...page.html.matchAll(/<span class="v">([^<]*)<\/span>/g)].map((match) => match[1]);
    expect(versions).toEqual([...PATCH_NOTES].reverse().map((note) => note.version));
    expect(page.html.match(/<details open>/g)).toHaveLength(1);
    const withOwnNote = homePage(SITE_SOURCE_DIR, [...PATCH_NOTES, { id: 'x', version: '9.9', date: '2027-01-02', title: 'A <b>new</b> thing', items: ['Does <i>it</i>.'] }]);
    expect(withOwnNote.html).toContain('<span class="v">9.9</span>');
    expect(withOwnNote.html).toContain('A &lt;b&gt;new&lt;/b&gt; thing');
    expect(withOwnNote.html).toContain('<li>Does &lt;i&gt;it&lt;/i&gt;.</li>');
  });

  it('escapes a patch note date and text that contain a script and adds no script or hash', () => {
    const base = homePage();
    const tainted = homePage(SITE_SOURCE_DIR, [
      ...PATCH_NOTES,
      { id: 'x', version: '9.9', date: ATTACK, title: `Title ${ATTACK}`, items: [`Item ${ATTACK}`] },
    ]);
    expect(tainted.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(tainted.html).not.toContain(ATTACK);
    const baseScripts = inlineScripts(base.html);
    const taintedScripts = inlineScripts(tainted.html);
    expect(taintedScripts).toEqual(baseScripts);
    expect((tainted.html.match(/<script\b/gi) ?? []).length).toBe((base.html.match(/<script\b/gi) ?? []).length);
    expect(scriptSrc(tainted.csp)).toEqual(hashesOf(taintedScripts));
    expect(tainted.csp).toBe(base.csp);
  });

  it('refuses a template with an uppercase script tag or a script with attributes', () => {
    const upper = tempDir();
    writeFileSync(path.join(upper, 'index.src.html'), '<!doctype html><SCRIPT>a()</SCRIPT>');
    expect(() => homePage(upper)).toThrow(/lowercase/);

    const external = tempDir();
    writeFileSync(path.join(external, 'index.src.html'), '<!doctype html><script src="/x.js"></script>');
    expect(() => homePage(external)).toThrow(/cannot be covered by a hash/);
  });

  it('accepts a closing script tag with a space and CRLF line endings', () => {
    const dir = tempDir();
    cpSync(SITE_SOURCE_DIR, dir, { recursive: true });
    const file = path.join(dir, 'index.src.html');
    const source = readFileSync(file, 'utf8').replace(/<\/script>/g, '</script >').replace(/\n/g, '\r\n');
    writeFileSync(file, source);
    const page = homePage(dir);
    expect(scriptSrc(page.csp)).toEqual(hashesOf(inlineScripts(page.html)));
    expect(page.csp).toBe(homePage().csp);
  });

  it('keeps a patch note placeholder literal', () => {
    const page = homePage(SITE_SOURCE_DIR, [
      ...PATCH_NOTES,
      { id: 'x', version: '9.9', date: '2027-01-02', title: 'A {{ROLES}} note', items: ['Keeps {{ROLES}} literal.'] },
    ]);
    expect(page.html).toContain('A {{ROLES}} note');
    expect(page.html).toContain('<li>Keeps {{ROLES}} literal.</li>');
    expect(page.html.match(/class="matrix/g)).toHaveLength(1);
  });

  it('serves 503 on / and keeps /privacy up when the site source cannot be built', async () => {
    const logs: string[] = [];
    const capture = createLogger('info', { write: (line: string) => logs.push(line) });
    const missing = path.join(tempDir(), 'missing');
    server = await startWebServer({ port: 0, logger: capture, calendar: null, siteDir: missing });
    for (let i = 0; i < 2; i += 1) {
      const home = await rawRequest(server.port, 'GET', '/');
      expect(home.status).toBe(503);
      expect(home.headers['content-type']).toBe('text/plain; charset=utf-8');
      expect(home.headers['content-security-policy']).toBe(SECURITY_HEADERS['content-security-policy']);
      expect(home.headers['x-content-type-options']).toBe('nosniff');
      expect(home.headers['referrer-policy']).toBe('no-referrer');
      expect(home.body).not.toContain('<');
    }
    const privacy = await rawRequest(server.port, 'GET', '/privacy');
    expect(privacy.status).toBe(200);
    expect(privacy.headers['content-security-policy']).toBe(SECURITY_HEADERS['content-security-policy']);
    const text = logs.join('');
    expect(text.match(/home_page_unavailable/g)).toHaveLength(1);
    expect(text).toContain('ENOENT');
  });
});
