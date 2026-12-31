import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dayBook, limitedModel, limitedTranscriber } from '../../lab/budget';
import { labModelClient } from '../../lab/model';
import { loadSettings } from '../../lab/settings';
import type { ModelClient } from '../../src/model/client';
import { text } from '../helpers/fakeModel';

// The lab runs the real code, so these tests hold what keeps it away from everything real. The start and the network
// guard run as they do for a tester, in a process of their own. No test can reach another machine even with its rule
// broken: names end in .invalid, or a recorder sits below the guard and opens nothing.

const ROOT = path.resolve(__dirname, '../..');
const PRELOAD = path.join(ROOT, 'lab/preload.cjs');
// Longer than the 30 s a child process is given, so a hung start is reported as that child's failure.
vi.setConfig({ testTimeout: 40_000 });

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), 'rais-lab-test-'));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

interface Run {
  code: number;
  out: string;
  err: string;
}

/** Runs node with nothing in the environment but PATH, HOME and `env`. */
function node(args: string[], env: Record<string, string> = {}): Promise<Run> {
  return new Promise((resolve) => {
    execFile(process.execPath, args, { cwd: folder, env: { PATH: process.env.PATH, HOME: folder, ...env }, timeout: 30_000 }, (error, out, err) => {
      resolve({ code: error === null ? 0 : typeof error.code === 'number' ? error.code : -1, out, err });
    });
  });
}

function settingsFile(databaseUrl: string): string {
  const file = path.join(folder, 'settings.json');
  writeFileSync(file, JSON.stringify({ databaseUrl, labPort: 0, appPort: 0, telegramPort: 0, limitUsd: 1 }));
  return file;
}

/** A checkout of its own for a spawned start: the lab's sources copied, everything else linked, and no .env. */
function checkout(): string {
  const root = path.join(folder, 'checkout');
  cpSync(path.join(ROOT, 'lab'), path.join(root, 'lab'), { recursive: true });
  for (const name of ['src', 'tests', 'node_modules']) symlinkSync(path.join(ROOT, name), path.join(root, name));
  return path.join(root, 'lab/start.cjs');
}

const start = (databaseUrl: string, env?: Record<string, string>): Promise<Run> => node(['--require', PRELOAD, checkout(), '--scripted', '--settings', settingsFile(databaseUrl)], env);
const load = (databaseUrl: string, env: Record<string, string> = {}) => () => loadSettings({ argv: ['--scripted', '--settings', settingsFile(databaseUrl)], env, root: folder });
const LAB_DATABASE = 'postgresql://lab@127.0.0.1:1/rais_lab';

/** Runs a script behind the network guard; it prints one JSON line. */
async function guarded(script: string): Promise<unknown> {
  const { out, err } = await node(['--require', PRELOAD, '-e', script]);
  if (out === '') throw new Error(err);
  return JSON.parse(out);
}

describe('settings of the real bot', () => {
  it('refuses the start when the environment holds one, and names it without its value', async () => {
    const run = await start(LAB_DATABASE, { BOT_TOKEN: '123:real-token' });
    expect(run).toEqual({ code: 1, out: '', err: 'lab not started: settings of the real bot are present: BOT_TOKEN\n' });
  });

  it.each(['.env', 'prisma/.env'])('refuses the start when %s holds one', (name) => {
    mkdirSync(path.join(folder, 'prisma'));
    writeFileSync(path.join(folder, name), 'LOG_LEVEL=info\nexport LINEAR_API_KEY_DE="lin_real"\n');
    expect(load(LAB_DATABASE)).toThrow(/^settings of the real bot are present: LINEAR_API_KEY_DE$/);
  });
});

describe('every setting of the real bot', () => {
  it.each([
    'BOT_TOKEN',
    'ALERT_TELEGRAM_ID',
    'DATABASE_URL',
    'GROUP_CHAT_ID',
    'MEMBER_GROUP_CHAT_ID',
    'VERIFY_DATABASE_URL',
    'CALENDAR_TOKEN_KEY',
    'CODE_REPOS',
    'LINEAR_API_KEY',
    'NOTION_TOKEN',
    'GOOGLE_OAUTH_CLIENT_FILE',
    'GITHUB_TOKEN',
    'MAIL_PASSWORD_IT',
  ])('refuses %s', (name) => {
    expect(load(LAB_DATABASE, { [name]: 'x' })).toThrow(new RegExp(`^settings of the real bot are present: ${name}$`));
  });
});

describe('the database', () => {
  let server: Server;
  let connections: number;
  let port: number;
  beforeEach(async () => {
    connections = 0;
    server = createServer((socket) => {
      connections += 1;
      socket.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });
  afterEach(() => new Promise((resolve) => server.close(resolve)));

  it.each(['rais', 'collab'])('is refused when it is called %s', (name) => {
    expect(load(`postgresql://lab@127.0.0.1/${name}`)).toThrow(/^the database name must contain "lab"$/);
  });

  it.each(['postgresql://lab@db.invalid/rais_lab', 'postgresql://lab@127.0.0.1/rais_lab?host=db.invalid'])('is refused on another machine: %s', (address) => {
    expect(load(address)).toThrow(/^the database must be on this machine$/);
  });

  it('is refused by the start before anything connects to it', async () => {
    const run = await start(`postgresql://lab@127.0.0.1:${port}/rais`);
    expect(run).toEqual({ code: 1, out: '', err: 'lab not started: the database name must contain "lab"\n' });
    expect(connections).toBe(0);
  });
});

describe('the network guard', () => {
  it.each([
    ['fetch', "fetch('https://outside.invalid/')"],
    ['fetch in a worker thread', "new Promise((ok, no) => new (require('node:worker_threads').Worker)(\"fetch('https://outside.invalid/').catch((e) => require('node:worker_threads').parentPort.postMessage(e.cause.name))\", { eval: true }).on('message', (name) => no({ name })).on('error', no))"],
    ['http', "new Promise((ok, no) => require('node:http').get('http://outside.invalid/', ok).on('error', no))"],
    ['https', "new Promise((ok, no) => require('node:https').get('https://outside.invalid/', ok).on('error', no))"],
    ['a raw socket', "new Promise((ok, no) => require('node:net').connect(5432, 'outside.invalid', ok).on('error', no))"],
    ['a TLS socket', "new Promise((ok, no) => require('node:tls').connect(443, 'outside.invalid', ok).on('error', no))"],
  ])('refuses %s to another host', async (_name, call) => {
    const refused = await guarded(`(async () => { await ${call} })().then(() => 'connected', (e) => (e.cause ?? e).name).then((it) => { console.log(JSON.stringify(it)); process.exit(); })`);
    expect(refused).toBe('NetworkBlocked');
  });

  it('refuses a port of this machine that is not the lab’s own', async () => {
    const server = createServer((socket) => socket.end());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const said = await guarded(`require('node:net').connect(${port}, '127.0.0.1').on('connect', () => { console.log('"connected"'); process.exit(); }).on('error', (e) => console.log(JSON.stringify(e.name)))`);
    await new Promise((resolve) => server.close(resolve));
    expect(said).toBe('NetworkBlocked');
  });

  it.each([
    ['nothing without a key', { anthropicKey: null, speechKey: null }, []],
    ['the model service with its key', { anthropicKey: 'k', speechKey: null }, ['api.anthropic.com:443']],
    ['the speech service with its key', { anthropicKey: null, speechKey: 'k' }, ['api.elevenlabs.io:443']],
  ])('lets through %s', async (_name, keys, reached) => {
    const recorder = path.join(folder, 'recorder.cjs');
    // Loaded before the guard, so it is what the guard hands an allowed connection to.
    writeFileSync(
      recorder,
      `const net = require('node:net'); globalThis.reached = [];
       net.Socket.prototype.connect = function (...args) { const to = Array.isArray(args[0]) ? args[0][0] : args[0]; reached.push(to.host + ':' + to.port); process.nextTick(() => this.destroy(new Error('recorded'))); return this; };`,
    );
    const script = `require(${JSON.stringify(path.join(ROOT, 'lab/network.ts'))}).openOutside(${JSON.stringify(keys)});
      const https = require('node:https');
      const ask = (host) => new Promise((done) => https.get({ host, agent: false }).on('error', done));
      Promise.all(['api.anthropic.com', 'api.elevenlabs.io', 'api.telegram.org', 'api.linear.app'].map(ask)).then(() => console.log(JSON.stringify(reached)));`;
    const { out } = await node(['--require', recorder, '--require', PRELOAD, '-e', script]);
    expect(JSON.parse(out)).toEqual(reached);
  });

  it('lets servers listen on 127.0.0.1 only', async () => {
    const said = await guarded(`const net = require('node:net');
      const listen = (...where) => new Promise((done) => { const server = net.createServer(); server.on('error', () => done('failed')); try { server.listen(...where, () => { const { address } = server.address(); server.close(); done(address); }); } catch (e) { done(e.name); } });
      Promise.all([listen(0, '127.0.0.1'), listen(0), listen(0, '0.0.0.0'), listen({ port: 0, host: '::' })]).then((all) => console.log(JSON.stringify(all)));`);
    expect(said).toEqual(['127.0.0.1', 'NetworkBlocked', 'NetworkBlocked', 'NetworkBlocked']);
  });
});

describe('what a tester’s browser gets', () => {
  it('has Telegram’s script and Google’s redirect replaced by the lab’s own', async () => {
    const said = await guarded(`const http = require('node:http');
      const { startFront } = require(${JSON.stringify(path.join(ROOT, 'lab/front.ts'))});
      const { allowLocalPort } = require(${JSON.stringify(path.join(ROOT, 'lab/network.ts'))});
      const app = http.createServer((request, response) => request.url === '/calendar'
        ? response.writeHead(302, { location: 'https://accounts.google.com/consent' }).end()
        : response.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "default-src 'none'; script-src 'self' https://telegram.org; frame-ancestors https://web.telegram.org" }).end('<script src="https://telegram.org/js/telegram-web-app.js"></script>'));
      app.listen(0, '127.0.0.1', async () => {
        allowLocalPort(app.address().port);
        const front = await startFront({ port: 0, appPort: app.address().port, labAddress: 'http://127.0.0.1:4310' });
        allowLocalPort(front.port);
        const page = await fetch('http://127.0.0.1:' + front.port + '/app');
        const calendar = await fetch('http://127.0.0.1:' + front.port + '/calendar', { redirect: 'manual' });
        console.log(JSON.stringify([await page.text(), page.headers.get('content-security-policy'), calendar.headers.get('location')]));
        process.exit();
      });`);
    expect(said).toEqual([
      '<script src="/lab/web-app.js"></script>',
      "default-src 'none'; script-src 'self'; frame-ancestors 'none'",
      'http://127.0.0.1:4310/open?url=https%3A%2F%2Faccounts.google.com%2Fconsent',
    ]);
  });
});

describe('a request under another site’s name', () => {
  it('is refused by the front of the app, by the stand-in for Telegram and by the lab’s own pages', async () => {
    const said = await guarded(`const http = require('node:http');
      const { startFront } = require(${JSON.stringify(path.join(ROOT, 'lab/front.ts'))});
      const { LabTelegram } = require(${JSON.stringify(path.join(ROOT, 'lab/telegram.ts'))});
      const { startLabPage } = require(${JSON.stringify(path.join(ROOT, 'lab/page.ts'))});
      const { allowLocalPort } = require(${JSON.stringify(path.join(ROOT, 'lab/network.ts'))});
      const ask = (port, path, host) => new Promise((done) => http.request({ host: '127.0.0.1', port, path, headers: { host } }, (r) => { r.resume(); done(r.statusCode); }).end());
      (async () => {
        const front = await startFront({ port: 0, appPort: 1, labAddress: 'http://127.0.0.1:4310' });
        allowLocalPort(front.port);
        const telegram = new LabTelegram({ token: 't', bot: { id: 1, name: 'Lab', username: 'lab_bot' }, accounts: [], groups: [] });
        const port = await telegram.listen(0);
        const all = [];
        for (const host of ['evil.invalid', '127.0.0.1:' + front.port]) all.push(await ask(front.port, '/lab/web-app.js', host));
        for (const host of ['evil.invalid', 'localhost:' + port]) all.push(await ask(port, '/bott/getMe', host));
        const pages = await startLabPage({ port: 0, appAddress: 'http://127.0.0.1:1', token: 't', telegram, cost: async () => ({}) });
        allowLocalPort(pages.port);
        for (const host of ['evil.invalid', '127.0.0.1:' + pages.port]) all.push(await ask(pages.port, '/', host));
        console.log(JSON.stringify(all));
        process.exit();
      })();`);
    expect(said).toEqual([403, 200, 403, 200, 403, 200]);
  });
});

describe('the process', () => {
  it('prints neither a key nor the database password', async () => {
    const script = `const { hideInOutput, secretsOf } = require(${JSON.stringify(path.join(ROOT, 'lab/output.ts'))});
      hideInOutput(secretsOf({ databaseUrl: 'postgresql://lab:pass%2Fword@127.0.0.1/rais_lab', anthropicKey: 'model-key', speechKey: 'speech-key' }));
      const { labLogger } = require(${JSON.stringify(path.join(ROOT, 'lab/log.ts'))});
      labLogger().info({ note: 'model-key' }, 'speech-key');
      console.log('pass/word'); process.stdout.write(Buffer.from('model-key')); console.error('postgresql://lab:pass%2Fword@127.0.0.1');`;
    const { out, err } = await node(['--require', PRELOAD, '-e', script]);
    expect(out).toContain('"note":"[hidden]","msg":"[hidden]"');
    expect(out).toMatch(/\n\[hidden\]\n\[hidden\]$/);
    expect(err).toBe('postgresql://lab:[hidden]@127.0.0.1\n');
  });

  it('cuts the values out before anything of the app is loaded, and has emptied the environment by then', async () => {
    const probe = path.join(folder, 'probe.cjs');
    writeFileSync(
      probe,
      `const Module = require('node:module'); const load = Module._load;
       Module._load = function (request, parent, main) {
         const file = Module._resolveFilename(request, parent, main);
         if (file.startsWith(${JSON.stringify(path.join(ROOT, 'src') + path.sep)})) { process.stdout.write(Object.keys(process.env).sort().join() + ' model-key pass\\n'); process.exit(0); }
         return load.apply(this, arguments);
       };`,
    );
    const args = ['--require', PRELOAD, '--require', probe, checkout(), '--settings', settingsFile('postgresql://lab:pass@127.0.0.1:1/rais_lab')];
    const { out, err } = await node(args, { ANTHROPIC_API_KEY: 'model-key', ELEVENLABS_API_KEY: 'speech-key', ANTHROPIC_BASE_URL: 'https://outside.invalid', AWS_SECRET: 'x' });
    expect({ out, err }).toEqual({ out: 'HOME,PATH [hidden] [hidden]\n', err: '' });
  });
});

describe('the limits of a run', () => {
  // The most this call can cost is 719 millionths of a dollar.
  const params: Parameters<ModelClient['createMessage']>[0] = { model: 'claude-haiku-5-5', max_tokens: 1000, messages: [{ role: 'user', content: 'Hello' }] };
  const REFUSED = 'the spending limit of this lab run is reached';

  const book = (spentEarlier = 0) => {
    const file = path.join(folder, 'limits.spend.json');
    writeFileSync(file, JSON.stringify({ day: '2026-12-22', microUsd: spentEarlier, recordings: 0 }));
    return dayBook(file, { today: () => '2026-12-22' });
  };

  it('allows a call that can reach the limit exactly and refuses one that can pass it', async () => {
    let calls = 0;
    const inner: ModelClient = { createMessage: () => Promise.resolve(((calls += 1), text('Hi'))) };
    const at = (spent: number) => limitedModel(inner, { limitUsd: 0.01, book: book(spent) }).createMessage(params);
    await expect(at(9282)).rejects.toThrow(REFUSED);
    expect(calls).toBe(0);
    await at(9281);
    expect(calls).toBe(1);
  });

  it('counts a call still in flight at the most it can cost', async () => {
    const waiting: (() => void)[] = [];
    const inner: ModelClient = { createMessage: () => new Promise((resolve) => waiting.push(() => resolve(text('Hi')))) };
    const model = limitedModel(inner, { limitUsd: 0.001437, book: book() });
    const first = model.createMessage(params);
    await expect(model.createMessage(params)).rejects.toThrow(REFUSED);
    expect(waiting).toHaveLength(1);
    waiting[0]!();
    expect((await first).content).toMatchObject([{ type: 'text', text: 'Hi' }]);
  });

  it('counts a call that was cut off as spent in full', async () => {
    const inner: ModelClient = { createMessage: () => Promise.reject(new Error('connection lost')) };
    const model = limitedModel(inner, { limitUsd: 0.001437, book: book() });
    await expect(model.createMessage(params)).rejects.toThrow('connection lost');
    expect(model.spentMicroUsd()).toBe(719);
    await expect(model.createMessage(params)).rejects.toThrow(REFUSED);
  });

  it('sends no more recordings to the speech service than allowed', async () => {
    let heard = 0;
    const transcribe = limitedTranscriber(() => Promise.resolve({ text: String((heard += 1)), seconds: 1 }), 2, book());
    const audio = { bytes: new Uint8Array(1), mediaType: 'audio/ogg' } as unknown as Parameters<typeof transcribe>[0];
    expect([(await transcribe(audio)).text, (await transcribe(audio)).text]).toEqual(['1', '2']);
    await expect(transcribe(audio)).rejects.toMatchObject({ status: 429 });
    expect(heard).toBe(2);
  });
});

describe('files and the day’s spend', () => {
  // The most this call can cost is 719 millionths of a dollar, and it costs 60 once answered.
  const params: Parameters<ModelClient['createMessage']>[0] = { model: 'claude-haiku-5-5', max_tokens: 1000, messages: [{ role: 'user', content: 'Hello' }] };
  const REFUSED = 'the spending limit of this lab run is reached';
  const answering: ModelClient = { createMessage: () => Promise.resolve(text('Hi', { input_tokens: 100, output_tokens: 100 })) };
  const day = (options: { fresh?: boolean; today?: () => string } = {}) => dayBook(path.join(folder, 'settings.spend.json'), { today: () => '2026-12-22', ...options });
  const limited = (limitUsd: number, options: { fresh?: boolean; today?: () => string } = {}, inner: ModelClient = answering) => limitedModel(inner, { limitUsd, book: day(options) });
  /** A transcriber behind a cap of two recordings a day; `heard` counts what got through. */
  let heard = 0;
  beforeEach(() => {
    heard = 0;
  });
  const capped = (options: { fresh?: boolean; today?: () => string } = {}) => limitedTranscriber(() => Promise.resolve({ text: String((heard += 1)), seconds: 1 }), 2, day(options));
  const audio = { bytes: new Uint8Array(1), mediaType: 'audio/ogg' } as unknown as Parameters<ReturnType<typeof capped>>[0];

  it('counts a finished call at what it cost', async () => {
    const model = limited(0.000778);
    await model.createMessage(params);
    expect(model.spentMicroUsd()).toBe(60);
    await expect(model.createMessage(params)).rejects.toThrow(REFUSED);
  });

  it('holds each file as the longest PDF the app takes, at the long-prompt price', async () => {
    const withFile: typeof params = { ...params, messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] }] };
    // 30 pages of 6,000 tokens, 1,000 of overhead and 166 bytes of request at $1 a million, and 1,000 output tokens at $2.50.
    const most = 183_666;
    const at = (spent: number) => {
      writeFileSync(path.join(folder, 'settings.spend.json'), JSON.stringify({ day: '2026-12-22', microUsd: spent, recordings: 0 }));
      return limited(0.2).createMessage(withFile);
    };
    await expect(at(200_000 - most + 1)).rejects.toThrow(REFUSED);
    await expect(at(200_000 - most)).resolves.toBeDefined();
  });

  it('goes on counting after a restart', async () => {
    await limited(1).createMessage(params);
    const restarted = limited(0.000778);
    expect(restarted.spentMicroUsd()).toBe(60);
    await expect(restarted.createMessage(params)).rejects.toThrow(REFUSED);
  });

  it('starts anew with a fresh budget, for the runs after it too', async () => {
    await limited(1).createMessage(params);
    expect(limited(1, { fresh: true }).spentMicroUsd()).toBe(0);
    expect(limited(1).spentMicroUsd()).toBe(0);
  });

  it('starts anew on the next day, in a new run and in one that is still up', async () => {
    let day = '2026-12-22';
    const running = limited(1, { today: () => day });
    await running.createMessage(params);
    day = '2026-12-23';
    expect(running.spentMicroUsd()).toBe(0);
    expect(limited(1, { today: () => day }).spentMicroUsd()).toBe(0);
  });

  it('goes on counting recordings after a restart', async () => {
    await capped()(audio);
    const restarted = capped();
    await restarted(audio);
    await expect(restarted(audio)).rejects.toMatchObject({ status: 429 });
    expect(heard).toBe(2);
  });

  it('counts recordings from zero on the next day, in a run that is still up', async () => {
    let date = '2026-12-22';
    const running = capped({ today: () => date });
    await running(audio);
    await running(audio);
    date = '2026-12-23';
    await running(audio);
    await running(audio);
    await expect(running(audio)).rejects.toMatchObject({ status: 429 });
    expect(heard).toBe(4);
  });

  it('counts recordings from zero with a fresh budget', async () => {
    await capped()(audio);
    await capped()(audio);
    await capped({ fresh: true })(audio);
    expect(heard).toBe(3);
  });

  it('keeps the day’s spend when it counts a recording', async () => {
    await limited(1).createMessage(params);
    await capped()(audio);
    expect(limited(1).spentMicroUsd()).toBe(60);
  });

  it('has counted a call that was still in flight when the run was killed', async () => {
    let asked!: () => void;
    const called = new Promise<void>((resolve) => (asked = resolve));
    void limited(1, {}, { createMessage: () => (asked(), new Promise(() => undefined)) }).createMessage(params);
    await called;
    expect(limited(1).spentMicroUsd()).toBe(719);
  });

  it('refuses a spend file it cannot read', () => {
    writeFileSync(path.join(folder, 'settings.spend.json'), '{"day":');
    expect(() => limited(1)).toThrow('the spend file next to the settings cannot be read; start with --fresh-budget');
  });

  it('keeps the spend next to the settings file, fresh only when asked', () => {
    const file = settingsFile(LAB_DATABASE);
    const read = (...extra: string[]) => loadSettings({ argv: ['--scripted', '--settings', file, ...extra], env: {}, root: folder });
    expect(read()).toMatchObject({ spendFile: path.join(folder, 'settings.spend.json'), freshBudget: false });
    expect(read('--fresh-budget')).toMatchObject({ freshBudget: true });
  });

  it('does not repeat a model request that failed', async () => {
    let requests = 0;
    const model = labModelClient('k', { fetch: () => Promise.resolve(((requests += 1), new Response('{}', { status: 500 }))) });
    await expect(model.createMessage(params)).rejects.toMatchObject({ status: 500 });
    expect(requests).toBe(1);
  });
});

describe('the lab as it starts', () => {
  /** Starts the real app twice over a store in memory, with a model that only counts its calls. */
  const twice = () => {
    const labFile = (name: string) => JSON.stringify(path.join(ROOT, name));
    return guarded(`const diagnostics = require('node:diagnostics_channel');
      const tokens = new Set();
      const { allowLocalPort } = require(${labFile('lab/network.ts')});
      const spendFile = ${JSON.stringify(path.join(folder, 'wired.spend.json'))};
      // A quarter of a dollar spent earlier today, as an earlier run would have left it.
      require('node:fs').writeFileSync(spendFile, JSON.stringify({ day: new Date().toISOString().slice(0, 10), microUsd: 250000 }));
      diagnostics.subscribe('http.server.request.start', ({ request }) => { const found = /^\\/bot([^/]+)\\//.exec(request.url); if (found) tokens.add(found[1]); });
      const { startLab } = require(${labFile('lab/lab.ts')});
      const { MemoryStore } = require(${labFile('tests/helpers/memoryStore.ts')});
      const { labLogger } = require(${labFile('lab/log.ts')});
      const { lab: person } = require(${labFile('lab/world/people.ts')});
      let asked = 0;
      const inner = { createMessage: () => { asked += 1; return Promise.reject(new Error('the fake model has no answer')); } };
      const settings = (spendFile) => ({ databaseUrl: 'postgresql://lab@127.0.0.1:1/rais_lab', labPort: 0, appPort: 0, telegramPort: 0, limitUsd: 0.000001, scripted: false, anthropicKey: 'k', speechKey: null, spendFile, freshBudget: false });
      const write = process.stdout.write.bind(process.stdout);
      process.stdout.write = () => true;
      (async () => {
        let answered = 0;
        const spent = [];
        for (let run = 0; run < 2; run += 1) {
          const lab = await startLab(settings(spendFile), labLogger(), { inner, claimStore: async () => ({ open: async () => new MemoryStore(), close: async () => {} }) });
          // A reply also shows that the bot is polling; a lab stopped before that ends the process.
          const before = lab.telegram.messages.length;
          const id = person('anora').id;
          lab.telegram.say(id, id, 'What is on my plate?');
          while (!lab.telegram.messages.slice(before).some((m) => m.from.bot && /[a-z]/i.test(m.text))) await new Promise((next) => setImmediate(next));
          answered += 1;
          allowLocalPort(Number(new URL(lab.address).port));
          spent.push((await (await fetch(lab.address + '/cost')).json()).spentUsd);
          await lab.stop();
        }
        write(JSON.stringify({ answered, asked, spent, tokens: [...tokens] }) + '\\n');
        process.exit();
      })();`) as Promise<{ answered: number; asked: number; spent: number[]; tokens: string[] }>;
  };

  it('puts the model behind the day’s spending limit and makes up a new bot token every time', async () => {
    const said = await twice();
    expect(said).toMatchObject({ answered: 2, asked: 0, spent: [0.25, 0.25] });
    expect(said.tokens).toHaveLength(2);
    for (const token of said.tokens) expect(token).toMatch(/^910000:[A-Za-z0-9_-]{32}$/);
  });

  /** Runs `body` in a process of its own, with the lab's scripted model and a store in memory; it prints one JSON line. */
  const scripted = (body: string) => {
    const labFile = (name: string) => JSON.stringify(path.join(ROOT, name));
    return guarded(`const http = require('node:http');
      const net = require('node:net');
      const diagnostics = require('node:diagnostics_channel');
      const { allowLocalPort } = require(${labFile('lab/network.ts')});
      const { startLab } = require(${labFile('lab/lab.ts')});
      const { MemoryStore } = require(${labFile('tests/helpers/memoryStore.ts')});
      const { labLogger } = require(${labFile('lab/log.ts')});
      const { lab: person } = require(${labFile('lab/world/people.ts')});
      const spendFile = ${JSON.stringify(path.join(folder, 'scripted.spend.json'))};
      const settings = { databaseUrl: 'postgresql://lab@127.0.0.1:1/rais_lab', labPort: 0, appPort: 0, telegramPort: 0, limitUsd: 1, scripted: true, anthropicKey: null, speechKey: null, spendFile, freshBudget: false };
      const write = process.stdout.write.bind(process.stdout);
      process.stdout.write = () => true;
      const start = (open) => startLab(settings, labLogger(), { claimStore: async () => ({ open, close: async () => {} }) });
      (async () => { ${body} })().then((said) => { write(JSON.stringify(said) + '\\n'); process.exit(); });`);
  };

  it('refuses the voice message after the twentieth of the day', async () => {
    const said = await scripted(`
      require('node:fs').writeFileSync(spendFile, JSON.stringify({ day: new Date().toISOString().slice(0, 10), microUsd: 0, recordings: 19 }));
      const lab = await start(async () => new MemoryStore());
      const id = person('anora').id;
      const replies = [];
      for (let at = 0; at < 2; at += 1) {
        const before = lab.telegram.messages.length;
        lab.telegram.say(id, id, '', { file: { kind: 'voice', name: 'voice.ogg', type: 'audio/ogg', bytes: new Uint8Array(4000) } });
        let reply;
        while (!(reply = lab.telegram.messages.slice(before).find((m) => m.from.bot && /leadership call|could not listen|not available right now/.test(m.text)))) await new Promise((next) => setImmediate(next));
        replies.push(reply.text);
      }
      await lab.stop();
      return replies;`);
    expect(said).toEqual([
      expect.stringContaining('The next leadership call is tomorrow at 19:00.'),
      '🎙 Voice is not available right now. Type it for me, please.',
    ]);
  });

  it('takes its ports before it opens the store, and answers no page until the world is ready', async () => {
    const said = await scripted(`
      const seen = [];
      const answers = [];
      const lab = await start(async () => {
        const ports = process._getActiveHandles().filter((handle) => handle instanceof net.Server).map((server) => server.address().port);
        for (const port of ports) {
          allowLocalPort(port);
          const received = new Promise((done) => {
            const look = ({ response }) => { diagnostics.unsubscribe('http.server.request.start', look); setImmediate(() => done(response.headersSent)); };
            diagnostics.subscribe('http.server.request.start', look);
          });
          answers.push(new Promise((done) => http.get({ host: '127.0.0.1', port, path: '/lab/web-app.js', agent: false }, (reply) => { reply.resume(); done(reply.statusCode); })));
          seen.push(await received);
        }
        return new MemoryStore();
      });
      const statuses = await Promise.all(answers);
      // A reply also shows that the bot is polling; a lab stopped before that ends the process.
      const before = lab.telegram.messages.length;
      const id = person('anora').id;
      lab.telegram.say(id, id, 'What is on my plate?');
      while (!lab.telegram.messages.slice(before).some((m) => m.from.bot && /leadership call/.test(m.text))) await new Promise((next) => setImmediate(next));
      await lab.stop();
      return { answeredEarly: seen.sort(), statuses: statuses.sort() };`);
    // The stand-in for Telegram refuses a stranger at once. The front page and the app's front wait, then answer.
    expect(said).toEqual({ answeredEarly: [false, false, true], statuses: [200, 401, 404] });
  });
});
