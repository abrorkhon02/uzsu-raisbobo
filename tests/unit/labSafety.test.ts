import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { limitedModel, limitedTranscriber } from '../../lab/budget';
import { loadSettings } from '../../lab/settings';
import type { ModelClient } from '../../src/model/client';
import { text } from '../helpers/fakeModel';

// The lab runs the real code, so these tests hold what keeps it away from everything real. The start and the network
// guard run as they do for a tester, in a process of their own. No test can reach another machine even with its rule
// broken: names end in .invalid, or a recorder sits below the guard and opens nothing.

const ROOT = path.resolve(__dirname, '../..');
const PRELOAD = path.join(ROOT, 'lab/preload.cjs');
const START = path.join(ROOT, 'lab/start.cjs');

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

const start = (databaseUrl: string, env?: Record<string, string>): Promise<Run> => node(['--require', PRELOAD, START, '--scripted', '--settings', settingsFile(databaseUrl)], env);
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
    const load = () => loadSettings({ argv: ['--scripted', '--settings', settingsFile(LAB_DATABASE)], env: {}, root: folder });
    expect(load).toThrow(/^settings of the real bot are present: LINEAR_API_KEY_DE$/);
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

  it.each(['rais', 'collab'])('is refused before connecting when it is called %s', async (name) => {
    const run = await start(`postgresql://lab@127.0.0.1:${port}/${name}`);
    expect(run).toEqual({ code: 1, out: '', err: 'lab not started: the database name must contain "lab"\n' });
    expect(connections).toBe(0);
  });

  it.each(['postgresql://lab@db.invalid/rais_lab', 'postgresql://lab@127.0.0.1/rais_lab?host=db.invalid'])('is refused on another machine: %s', async (address) => {
    const run = await start(address);
    expect(run).toEqual({ code: 1, out: '', err: 'lab not started: the database must be on this machine\n' });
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
    const args = ['--require', PRELOAD, '--require', probe, START, '--settings', settingsFile('postgresql://lab:pass@127.0.0.1:1/rais_lab')];
    const { out, err } = await node(args, { ANTHROPIC_API_KEY: 'model-key', ELEVENLABS_API_KEY: 'speech-key', ANTHROPIC_BASE_URL: 'https://outside.invalid', AWS_SECRET: 'x' });
    expect({ out, err }).toEqual({ out: 'HOME,PATH [hidden] [hidden]\n', err: '' });
  });
});

describe('the limits of a run', () => {
  // The most this call can cost is 719 millionths of a dollar.
  const params: Parameters<ModelClient['createMessage']>[0] = { model: 'claude-haiku-5-5', max_tokens: 1000, messages: [{ role: 'user', content: 'Hello' }] };
  const REFUSED = 'the spending limit of this lab run is reached';

  it('allows a call that can reach the limit exactly and refuses one that can pass it', async () => {
    let calls = 0;
    const inner: ModelClient = { createMessage: () => Promise.resolve(((calls += 1), text('Hi'))) };
    const at = (spent: number) => limitedModel(inner, { limitUsd: 0.01, recordedMicroUsd: () => Promise.resolve(spent) }).createMessage(params);
    await expect(at(9282)).rejects.toThrow(REFUSED);
    expect(calls).toBe(0);
    await at(9281);
    expect(calls).toBe(1);
  });

  it('counts a call still in flight at the most it can cost', async () => {
    const waiting: (() => void)[] = [];
    const inner: ModelClient = { createMessage: () => new Promise((resolve) => waiting.push(() => resolve(text('Hi')))) };
    const model = limitedModel(inner, { limitUsd: 0.001437, recordedMicroUsd: () => Promise.resolve(0) });
    const first = model.createMessage(params);
    await expect(model.createMessage(params)).rejects.toThrow(REFUSED);
    expect(waiting).toHaveLength(1);
    waiting[0]!();
    expect((await first).content).toMatchObject([{ type: 'text', text: 'Hi' }]);
  });

  it('counts a call that was cut off as spent in full', async () => {
    const inner: ModelClient = { createMessage: () => Promise.reject(new Error('connection lost')) };
    const model = limitedModel(inner, { limitUsd: 0.001437, recordedMicroUsd: () => Promise.resolve(0) });
    await expect(model.createMessage(params)).rejects.toThrow('connection lost');
    expect(await model.spentMicroUsd()).toBe(719);
    await expect(model.createMessage(params)).rejects.toThrow(REFUSED);
  });

  it('sends no more recordings to the speech service than allowed', async () => {
    let heard = 0;
    const transcribe = limitedTranscriber(() => Promise.resolve({ text: String((heard += 1)), seconds: 1 }), 2);
    const audio = { bytes: new Uint8Array(1), mediaType: 'audio/ogg' } as unknown as Parameters<typeof transcribe>[0];
    expect([(await transcribe(audio)).text, (await transcribe(audio)).text]).toEqual(['1', '2']);
    await expect(transcribe(audio)).rejects.toMatchObject({ status: 429 });
    expect(heard).toBe(2);
  });
});
