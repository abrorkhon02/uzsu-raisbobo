import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { promisify } from 'node:util';
import ts from 'typescript';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileText, type FileText } from '../../src/files';
import { createLogger } from '../../src/logger';
import { shownIn, SMALL_HEIC } from '../helpers/heicFiles';

// Who is read when, who is turned away, how a read is given up, and what the worker gets to see.

const MB = 1024 * 1024;
const ANNA = 1;
const BEK = 2;
/** Takes minutes: every unclosed element is searched for to the end of the file. */
const ENDLESS = { bytes: Buffer.from('<div hidden>'.repeat(200_000)), name: 'a.html' };
const GIVEN_UP: FileText = { ok: false, reason: 'timeout' };
const BUSY: FileText = { ok: false, reason: 'busy' };
const hello = (): { bytes: Buffer; name: string } => ({ bytes: Buffer.from('hello'), name: 'b.txt' });
const HELLO: FileText = { ok: true, format: 'TXT', text: 'hello', truncated: false };

/** Fills the reader with a file that ends only when it is given up; `end` gives up everything started through `read`. */
function occupied(person = 99) {
  const controller = new AbortController();
  const { signal } = controller;
  const all: Promise<FileText>[] = [];
  /** Starts a read; the array holds its result once there is one. */
  const read = (who: number, input = hello(), own: AbortSignal = signal): FileText[] => {
    const settled: FileText[] = [];
    all.push(readFileText(input, { person: who, signal: own, timeoutMs: 60_000 }).then((result) => (settled.push(result), result)));
    return settled;
  };
  const running = read(person, ENDLESS);
  return {
    read,
    running,
    end: async (): Promise<void> => {
      controller.abort();
      await Promise.all(all);
    },
  };
}

/** Lets every result that is already decided arrive. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('a read that is given up', () => {
  it('leaves the queue at once, while the file before it is still being read', async () => {
    const { read, running, end } = occupied();
    const own = new AbortController();
    const queued = read(ANNA, hello(), own.signal);

    own.abort();
    await settle();

    expect([queued, running]).toEqual([[GIVEN_UP], []]);
    await end();
  });

  it('gives its place in the queue back', async () => {
    const { read, end } = occupied();
    const own = new AbortController();
    read(ANNA, hello(), own.signal);
    for (let i = 0; i < 4; i += 1) read(ANNA);

    own.abort();
    const next = read(ANNA);
    await settle();

    expect(next).toEqual([]);
    await end();
  });

  it('ends its worker when it is running, so the next file is read', async () => {
    const own = new AbortController();
    const running = readFileText(ENDLESS, { person: ANNA, signal: own.signal, timeoutMs: 60_000 });
    const next = readFileText(hello(), { person: BEK });

    own.abort();

    expect(await Promise.all([running, next])).toEqual([GIVEN_UP, HELLO]);
  });

  it('never starts when it was given up before', async () => {
    expect(await readFileText(hello(), { person: ANNA, signal: AbortSignal.abort() })).toEqual(GIVEN_UP);
  });
});

describe('the time a file may take', () => {
  // Only the timers of this thread stand still; the worker reads on the real clock.
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => void vi.useRealTimers());

  const photo = { bytes: SMALL_HEIC, name: 'photo.jpg' };

  it('is 30 seconds for a HEIC photo, whatever its name', async () => {
    const inTime = readFileText(photo, { person: ANNA });
    vi.advanceTimersByTime(29_999);
    expect(await inTime).toMatchObject({ ok: true, format: 'HEIC' });

    const late = readFileText(photo, { person: ANNA });
    vi.advanceTimersByTime(30_000);
    expect(await late).toEqual(GIVEN_UP);
  });

  it('is 10 seconds for any other kind, also one named as a HEIC photo', async () => {
    const inTime = readFileText(hello(), { person: ANNA });
    vi.advanceTimersByTime(9_999);
    expect(await inTime).toEqual(HELLO);

    const late = readFileText({ ...hello(), name: 'photo.heic' }, { person: ANNA });
    vi.advanceTimersByTime(10_000);
    expect(await late).toEqual(GIVEN_UP);
  });

  it('starts when the file itself is read, not while it waits behind a slow photo', async () => {
    const slow = readFileText(photo, { person: ANNA });
    const next = readFileText(hello(), { person: BEK });

    vi.advanceTimersByTime(29_999);

    expect(await slow).toMatchObject({ ok: true, format: 'HEIC' });
    expect(await next).toEqual(HELLO);
  });
});

describe('the order of reading', () => {
  it('serves a second person after the file being read, not after all five of the first', async () => {
    const finished: string[] = [];
    const slow = (name: string) => readFileText(ENDLESS, { person: ANNA, timeoutMs: 150 }).then(() => finished.push(name));
    const files = ['Anna 1', 'Anna 2', 'Anna 3', 'Anna 4', 'Anna 5'].map(slow);
    const other = readFileText(hello(), { person: BEK }).then(() => finished.push('Bek'));

    await Promise.all([...files, other]);

    expect(finished).toEqual(['Anna 1', 'Bek', 'Anna 2', 'Anna 3', 'Anna 4', 'Anna 5']);
  });
});

describe('what may wait', () => {
  it('reads all five files of one message', async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => readFileText(hello(), { person: ANNA })));

    expect(results).toEqual([HELLO, HELLO, HELLO, HELLO, HELLO]);
  });

  it('is five files of one person, the sixth is turned away and another person still waits', async () => {
    const { read, end } = occupied();

    const own = Array.from({ length: 6 }, () => read(ANNA));
    const other = read(BEK);
    await settle();

    expect([own, other]).toEqual([[[], [], [], [], [], [BUSY]], []]);
    await end();
  });

  it('is sixteen files of everyone, the seventeenth is turned away', async () => {
    const { read, end } = occupied();

    const people = Array.from({ length: 17 }, (_, person) => read(person));
    await settle();

    expect(people.map((results) => results.length)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
    expect(people[16]).toEqual([BUSY]);
    await end();
  });

  it('is exactly 80 MB of files, one byte more is turned away', async () => {
    const { read, end } = occupied();
    const file = (size: number) => ({ bytes: Buffer.alloc(size, 'a'), name: 'a.txt' });

    const large = [read(ANNA, file(40 * MB)), read(BEK, file(40 * MB - 1))];
    const over = read(3, file(2));
    const last = read(4, file(1));
    await settle();

    expect([large, over, last]).toEqual([[[], []], [BUSY], []]);
    await end();
  });
});

describe('a worker that does not start', () => {
  /** Bytes another thread has taken: they cannot be copied, so the start throws. */
  function takenBytes(): Uint8Array {
    const bytes = new Uint8Array(4);
    structuredClone(bytes, { transfer: [bytes.buffer] });
    return bytes;
  }

  it('makes that file broken and leaves the next one alone', async () => {
    const log = new PassThrough();

    const failed = await readFileText({ bytes: takenBytes(), name: 'a.txt' }, { person: ANNA, logger: createLogger('info', log) });
    const next = await readFileText(hello(), { person: ANNA });

    expect([failed, next]).toEqual([{ ok: false, reason: 'broken' }, HELLO]);
    expect(JSON.parse(String(log.read()))).toMatchObject({ msg: 'file worker failed' });
  });
});

describe('the production build, started with --env-file', () => {
  const root = path.resolve(__dirname, '../..');
  let folder = '';

  /** Runs a script in the build as the bot is started, with an invented key in its environment file. */
  async function run(script: string): Promise<unknown> {
    writeFileSync(path.join(folder, 'run.js'), script);
    writeFileSync(path.join(folder, '.env'), 'INVENTED_KEY=from-the-file\n');
    const { stdout } = await promisify(execFile)(process.execPath, ['--env-file=.env', 'run.js'], { cwd: folder, env: { ALSO_INVENTED: 'from-the-shell' } });
    return JSON.parse(stdout);
  }

  beforeAll(() => {
    // Inside the repository, so the build finds its packages.
    const cache = path.join(root, 'node_modules/.cache');
    mkdirSync(cache, { recursive: true });
    folder = mkdtempSync(path.join(cache, 'files-build-'));
    const { config } = ts.readConfigFile(path.join(root, 'tsconfig.build.json'), ts.sys.readFile.bind(ts.sys)) as { config: object };
    const { options } = ts.parseJsonConfigFileContent(config, ts.sys, root);
    const entries = ['index.ts', 'worker.ts', 'yauzl.d.ts', 'libheif.d.ts'].map((name) => path.join(root, 'src/files', name));
    ts.createProgram(entries, { ...options, outDir: folder, sourceMap: false }).emit();
  }, 30_000);

  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  it('reads a file', async () => {
    const script = `require('./files').readFileText({ bytes: Buffer.from('a,b'), name: 'a.csv' }, { person: 1 }).then((result) => console.log(JSON.stringify(result)));`;

    expect(await run(script)).toEqual({ ok: true, format: 'CSV', text: 'a,b', truncated: false });
  });

  it('converts a HEIC photo', async () => {
    const script = `require('./files').readFileText({ bytes: Buffer.from('${SMALL_HEIC.toString('base64')}', 'base64'), name: 'a.heic' }, { person: 1 }).then(({ jpeg }) => console.log(JSON.stringify(Buffer.from(jpeg).toString('base64'))));`;

    expect(shownIn(Buffer.from((await run(script)) as string, 'base64'))).toEqual({ width: 96, height: 64, quarters: ['red', 'green', 'blue', 'white'] });
  });

  it('gives the worker no environment variable of the process', async () => {
    // Stands in for the worker, to say what it sees.
    writeFileSync(path.join(folder, 'files/worker.js'), `require('node:worker_threads').parentPort.postMessage({ worker: { ...process.env } });`);
    const script = `require('./files').readFileText({ bytes: Buffer.from('a'), name: 'a.csv' }, { person: 1 }).then(({ worker }) => console.log(JSON.stringify({ process: [process.env.INVENTED_KEY, process.env.ALSO_INVENTED], worker })));`;

    expect(await run(script)).toEqual({ process: ['from-the-file', 'from-the-shell'], worker: {} });
  });
});
