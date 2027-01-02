import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { PAGE_CSP, startWebServer, type WebServer } from '../../src/web/server';
import { access, NOW, send } from '../helpers/answerPageWeb';
import { createHarness, GROUP_ID, makeStore, testPrisma, TG, usingPrisma } from '../helpers/harness';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const SITE = path.resolve(__dirname, '../../site');
const CHAT_ASSETS = path.join(SITE, 'chat', 'assets');
const TOKEN = '123456:TEST-token-for-chat-assets';
const register: AccessRegister = {
  on: true,
  groups: [{ key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' }],
  exec: [TG.amina.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 5, maxAnswerTokens: 400 },
};

let server: WebServer | null = null;

afterEach(async () => {
  await server?.close();
  server = null;
});

async function start(): Promise<number> {
  const h = await createHarness({ register });
  server = await startWebServer({
    port: 0,
    logger: h.logger,
    calendar: null,
    pages: { store: await makeStore(), access, botToken: TOKEN, now: () => NOW },
    chat: { answer: { ...h.app.answerDeps, botUsername: () => h.app.bot.botInfo.username }, delivery: h.app.delivery, botToken: TOKEN, now: () => h.now.value },
  });
  return server.port;
}

/** Every rule of a stylesheet: its selector, its declarations and the at-rules it stands in. */
function rulesOf(css: string): Array<{ around: string[]; selector: string; body: string }> {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: Array<{ around: string[]; selector: string; body: string }> = [];
  const open: string[] = [];
  let from = 0;
  for (const brace of text.matchAll(/[{}]/g)) {
    const part = text.slice(from, brace.index).trim();
    from = brace.index + 1;
    if (brace[0] === '{') open.push(part);
    else {
      const selector = open.pop()!;
      if (part !== '') rules.push({ around: [...open], selector, body: part });
    }
  }
  return rules;
}

/** The /app/assets files a source file names, query strings dropped. */
function assetsNamedBy(source: string): string[] {
  return [...source.matchAll(/\/app\/assets\/([A-Za-z0-9._-]+?)(?:\?v=[0-9a-f]{12})?["'`)\s]/g)].map((match) => match[1]!);
}

const CHAT_CSP =
  "default-src 'none'; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src blob:; connect-src 'self'; frame-ancestors https://web.telegram.org https://*.telegram.org";

describe('chat shell assets', () => {
  it('serves the shell under the chat policy with every script a file and no inline script', async () => {
    const res = await send(await start(), 'GET', '/app', null);

    expect(res.status).toBe(200);
    expect(res.headers['content-security-policy']).toBe(CHAT_CSP);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.match(/<script\b[^>]*>/g)).toEqual(['<script src="https://telegram.org/js/telegram-web-app.js">', expect.stringMatching(/^<script type="module" src="\/app\/assets\/chat\.js\?v=[0-9a-f]{12}">$/)]);
    expect(res.body).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/);
    expect(res.body).not.toMatch(/\son[a-z]+=/);
  });

  it('lets only the chat page show blob pictures: the details page and the assets keep the page policy', async () => {
    const port = await start();

    const chat = await send(port, 'GET', '/app', null);
    const details = await send(port, 'GET', '/app/details', null);
    const script = await send(port, 'GET', '/app/assets/files.js', null);

    expect([chat, details, script].map((res) => [res.status, /img-src[^;]*/.exec(String(res.headers['content-security-policy']))?.[0]])).toEqual([
      [200, "img-src 'self' data: blob:"],
      [200, "img-src 'self' data:"],
      [200, "img-src 'self' data:"],
    ]);
    expect(PAGE_CSP).toContain("img-src 'self' data:;");
  });

  it('serves every file the shell, the script and the stylesheet name, each with its type and the page policy', async () => {
    const port = await start();
    const shell = await send(port, 'GET', '/app', null);
    const named = new Set([
      ...assetsNamedBy(shell.body),
      ...assetsNamedBy(readFileSync(path.join(CHAT_ASSETS, 'chat.js'), 'utf8')),
      ...assetsNamedBy(readFileSync(path.join(CHAT_ASSETS, 'chat.css'), 'utf8')),
      ...assetsNamedBy(readFileSync(path.join(SITE, 'chat', 'details.html'), 'utf8')),
      ...assetsNamedBy(readFileSync(path.join(CHAT_ASSETS, 'details.css'), 'utf8')),
      ...assetsNamedBy(readFileSync(path.join(CHAT_ASSETS, 'peopleData.js'), 'utf8')),
    ]);

    expect([...named].sort()).toEqual(['board.css', 'chat.css', 'chat.js', 'details.css', 'details.js', 'emblem-germany.webp', 'emblem-global.webp', 'emblem-uk.webp', 'linkQuestion.css', 'look-312.webp', 'look-still-312.webp', 'people.css', 'press.css', 'rais-avatar.png', 'rest-312.webp', 'rest-still-312.webp', 'sources.css', 'team-finance-coop.webp', 'team-infocom.webp', 'team-it.webp', 'team-leadership.webp', 'team-operations.webp', 'team-strategy.webp']);
    for (const [file, type] of [['press.js', 'text/javascript; charset=utf-8'], ['press.css', 'text/css; charset=utf-8'], ['linkQuestion.js', 'text/javascript; charset=utf-8'], ['linkQuestion.css', 'text/css; charset=utf-8'], ['chat.css', 'text/css; charset=utf-8'], ['people.js', 'text/javascript; charset=utf-8'], ['people.css', 'text/css; charset=utf-8'], ['chat.js', 'text/javascript; charset=utf-8'], ['rais-avatar.png', 'image/png'], ['files.js', 'text/javascript; charset=utf-8'], ['sources.js', 'text/javascript; charset=utf-8'], ['sources.css', 'text/css; charset=utf-8'], ['sync.js', 'text/javascript; charset=utf-8'], ['launchPlace.js', 'text/javascript; charset=utf-8'], ['writeAccess.js', 'text/javascript; charset=utf-8'], ['work.js', 'text/javascript; charset=utf-8'], ['cards.js', 'text/javascript; charset=utf-8'], ['items.js', 'text/javascript; charset=utf-8'], ['draw.js', 'text/javascript; charset=utf-8'], ['skillSheet.js', 'text/javascript; charset=utf-8'], ['routines.js', 'text/javascript; charset=utf-8'], ['brief.js', 'text/javascript; charset=utf-8'], ['fold.js', 'text/javascript; charset=utf-8'], ['markdown.js', 'text/javascript; charset=utf-8'], ['handoff.js', 'text/javascript; charset=utf-8'], ['common.js', 'text/javascript; charset=utf-8'], ['details.css', 'text/css; charset=utf-8'], ['details.js', 'text/javascript; charset=utf-8'], ['petMosh.js', 'text/javascript; charset=utf-8'], ['pet-mosh.json', 'application/json; charset=utf-8'], ['team-finance-coop.webp', 'image/webp'], ['team-infocom.webp', 'image/webp'], ['team-it.webp', 'image/webp'], ['team-leadership.webp', 'image/webp'], ['team-operations.webp', 'image/webp'], ['team-strategy.webp', 'image/webp'], ['face.js', 'text/javascript; charset=utf-8'], ['rest-312.webp', 'image/webp'], ['rest-still-312.webp', 'image/webp'], ['look-312.webp', 'image/webp'], ['look-still-312.webp', 'image/webp']] as const) {
      const res = await send(port, 'GET', `/app/assets/${file}`, null);
      expect([file, res.status, res.headers['content-type'], res.headers['content-security-policy']]).toEqual([file, 200, type, PAGE_CSP]);
      expect(res.body).toBe(readFileSync(path.join(CHAT_ASSETS, file), 'utf8'));
    }
  });

  it('hides the dots of a task from a mouse alone, so that every finger has them', async () => {
    const res = await send(await start(), 'GET', '/app/assets/chat.css', null);

    const hiding = rulesOf(res.body).filter(({ selector, body }) => /\.tkdots(?![\w-])/.test(selector) && /(^|;)\s*(opacity\s*:\s*0(?![.\d])|pointer-events\s*:\s*none|visibility\s*:\s*hidden|display\s*:\s*none)/.test(body));
    const mouse = ({ around }: { around: string[] }): boolean => around.some((rule) => rule.includes('(hover:hover) and (pointer:fine)'));

    expect({ fromAFinger: hiding.filter((rule) => !mouse(rule)).map(({ selector }) => selector), fromAMouse: hiding.filter(mouse).map(({ selector }) => selector) }).toEqual({
      fromAFinger: [],
      fromAMouse: ['.ui .tkdots'],
    });
  });

  it('loads no remote font, image or style: the stylesheet names no external address', () => {
    const css = readFileSync(path.join(CHAT_ASSETS, 'chat.css'), 'utf8');

    // The pictures it names are our own: each resolves to a file of the assets, on the page's own address.
    const base = new URL('https://rais.invalid/app/assets/chat.css');
    const named = [...css.matchAll(/url\(\s*["']?([^"')]*)/g)].map((match) => new URL(match[1]!, base));
    const foreign = named.filter((at) => at.origin !== base.origin || !existsSync(path.join(SITE, 'chat', at.pathname.replace(/^\/app\//, ''))));
    expect([named.length > 0, foreign.map(String)]).toEqual([true, []]);
    expect(css).not.toMatch(/@import|https?:\/\//);
  });
});

describe('shared Markdown module', () => {
  it('is served to the answer page under /a/assets with the same bytes the chat loads', async () => {
    const port = await start();

    const answerPage = await send(port, 'GET', '/a/assets/markdown.js', null);
    const chat = await send(port, 'GET', '/app/assets/markdown.js', null);

    expect(answerPage.status).toBe(200);
    expect(answerPage.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(chat.status).toBe(200);
    expect(answerPage.body).toBe(chat.body);
    expect(answerPage.body).toBe(readFileSync(path.join(CHAT_ASSETS, 'markdown.js'), 'utf8'));
  });
});

describe('shared handoff module', () => {
  it('is served to the answer page under /a/assets with the same bytes the chat loads', async () => {
    const port = await start();

    const answerPage = await send(port, 'GET', '/a/assets/handoff.js', null);
    const chat = await send(port, 'GET', '/app/assets/handoff.js', null);

    expect(answerPage.status).toBe(200);
    expect(answerPage.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(chat.status).toBe(200);
    expect(answerPage.body).toBe(chat.body);
    expect(answerPage.body).toBe(readFileSync(path.join(CHAT_ASSETS, 'handoff.js'), 'utf8'));
  });
});

describe('version stamps', () => {
  it('are current: node site/stamp.mjs --check exits 0', () => {
    expect(() => execFileSync(process.execPath, [path.join(SITE, 'stamp.mjs'), '--check'], { stdio: 'pipe' })).not.toThrow();
  });
});
