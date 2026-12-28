import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLogger } from '../../src/logger';
import { PAGE_CSP, startWebServer, type WebServer } from '../../src/web/server';
import { access, NOW, send, TOKEN } from '../helpers/answerPageWeb';
import { makeStore } from '../helpers/harness';

const SITE = path.resolve(__dirname, '../../site/answer-page');
const SHELL_PATH = '/a/openopenopenopenopen_-';

let server: WebServer | null = null;

async function start(): Promise<number> {
  const store = await makeStore();
  server = await startWebServer({ port: 0, logger: createLogger('silent'), calendar: null, pages: { store, access, botToken: TOKEN, now: () => NOW } });
  return server.port;
}

afterEach(async () => {
  await server?.close();
  server = null;
});

const scriptTags = (html: string): string[] => html.match(/<script\b[^>]*>/g) ?? [];

describe('answer page shell and assets', () => {
  it('serves a shell whose script tags all load a file, none inline', async () => {
    const shell = await send(await start(), 'GET', SHELL_PATH, null);
    expect(shell.status).toBe(200);
    const tags = scriptTags(shell.body);
    expect(tags).toEqual(['<script src="https://telegram.org/js/telegram-web-app.js">', expect.stringMatching(/^<script type="module" src="\/a\/assets\/page\.js\?v=[0-9a-f]{12}">$/)]);
    expect(shell.body).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/);
  });

  it('versions the stylesheet and the script in the shell by their content', async () => {
    const shell = await send(await start(), 'GET', SHELL_PATH, null);
    expect(shell.body).toMatch(/<link rel="stylesheet" href="\/a\/assets\/page\.css\?v=[0-9a-f]{12}">/);
    expect(shell.body).toMatch(/src="\/a\/assets\/page\.js\?v=[0-9a-f]{12}"/);
    expect(shell.body).not.toContain('{{');
  });

  it('stamps the shell with the hash of the files it links, as site/stamp.mjs writes it', async () => {
    const shell = await send(await start(), 'GET', SHELL_PATH, null);
    const stamp = (file: string): string => createHash('sha256').update(readFileSync(path.join(SITE, file))).digest('hex').slice(0, 12);
    expect(shell.body).toContain(`/a/assets/page.css?v=${stamp('page.css')}`);
    expect(shell.body).toContain(`/a/assets/page.js?v=${stamp('page.js')}`);
  });

  it('serves every module its script loads, and those these load', async () => {
    const port = await start();
    const type = async (file: string): Promise<[string, number, unknown]> => {
      const { status, headers } = await send(port, 'GET', file, '');
      return [file, status, headers['content-type']];
    };
    const seen = new Set<string>(['/a/assets/page.js']);
    for (const file of seen) {
      const { body } = await send(port, 'GET', file, '');
      for (const [, name] of body.matchAll(/^(?:import|export)\b[^;]*?from '\.\/([\w-]+\.js)[^']*'/gm)) seen.add(`/a/assets/${name}`);
    }

    expect([...seen]).toContain('/a/assets/quote.js');
    expect(await Promise.all([...seen].map(type))).toEqual([...seen].map((file) => [file, 200, 'text/javascript; charset=utf-8']));
  });

  it('keeps unsafe-inline out of the script sources of the page policy', async () => {
    const shell = await send(await start(), 'GET', SHELL_PATH, null);
    const csp = String(shell.headers['content-security-policy']);
    expect(csp).toBe(PAGE_CSP);
    const scriptSrc = csp.split('; ').find((directive) => directive.startsWith('script-src '));
    expect(scriptSrc).toBe("script-src 'self' https://telegram.org");
  });

  it.each([
    ['page.css', 'text/css; charset=utf-8'],
    ['page.js', 'text/javascript; charset=utf-8'],
    ['handoff.js', 'text/javascript; charset=utf-8'],
    ['linkQuestion.css', 'text/css; charset=utf-8'],
    ['rais.png', 'image/png'],
  ])('serves %s with its content type, the page policy and a one-year immutable cache under its present stamp', async (file, type) => {
    const port = await start();
    const stamp = createHash('sha256').update(readFileSync(path.join(SITE, file))).digest('hex').slice(0, 12);
    const res = await send(port, 'GET', `/a/assets/${file}?v=${stamp}`, null);
    expect((await send(port, 'GET', `/a/assets/${file}?v=000000000000`, null)).headers['cache-control']).toBe('no-store');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe(type);
    expect(res.headers['content-security-policy']).toBe(PAGE_CSP);
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(res.body).toBe(readFileSync(path.join(SITE, file), 'utf8'));
  });

  it('answers 404 for an asset that does not exist', async () => {
    const port = await start();
    expect((await send(port, 'GET', '/a/assets/nope.js', null)).status).toBe(404);
    expect((await send(port, 'GET', '/a/assets/..%2Fpage.html', null)).status).toBe(404);
  });

  it('answers 405 with Allow GET to a POST on an asset', async () => {
    const res = await send(await start(), 'POST', '/a/assets/page.js', '{}', { 'content-type': 'application/json' });
    expect(res.status).toBe(405);
    expect(res.headers['allow']).toBe('GET');
  });

  it('answers 404 for the shell and the assets when no pages are wired', async () => {
    server = await startWebServer({ port: 0, logger: createLogger('silent'), calendar: null });
    expect((await send(server.port, 'GET', SHELL_PATH, null)).status).toBe(404);
    expect((await send(server.port, 'GET', '/a/assets/page.js', null)).status).toBe(404);
  });
});
