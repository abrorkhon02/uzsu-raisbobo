import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { errorSummary, type Logger } from '../logger';
import { MAX_UNPACKED_BYTES, type FileInput, type FileText } from './types';

// Turns a file someone sent into plain text. The file is untrusted, so it is read in a worker thread that can be stopped;
// this thread only copies the bytes. Nothing is stored.

export { refusedByName } from './names';
export type { FileInput, FileRefusal, FileText } from './types';

/** Longest time one file may take, the start of the worker included. */
const READ_TIMEOUT_MS = 10_000;
/** Heap of the worker, 256 MB in all: the young part counts one and a half times. Going over it ends the worker, not the bot. */
const HEAP_LIMITS = { maxOldGenerationSizeMb: 208, maxYoungGenerationSizeMb: 32 } as const;
/** Files waiting behind the one being read; more are turned away. */
const MAX_WAITING = 8;

/** The worker next to this file: compiled in production, TypeScript in the tests. */
const WORKER = path.join(__dirname, `worker${path.extname(__filename)}`);

export interface ReadOptions {
  logger?: Logger;
  timeoutMs?: number;
  heapLimits?: { maxOldGenerationSizeMb: number; maxYoungGenerationSizeMb: number };
}

let waiting = 0;
let last: Promise<unknown> = Promise.resolve();

/** The text of a file or the reason it was not read. Never rejects. Files are read one at a time, in order. */
export async function readFileText(input: FileInput, options: ReadOptions = {}): Promise<FileText> {
  // The file being read counts too.
  if (waiting > MAX_WAITING) return { ok: false, reason: 'busy' };
  waiting += 1;
  const turn = last.then(() => readNow(input, options));
  last = turn;
  try {
    return await turn;
  } finally {
    waiting -= 1;
  }
}

async function readNow(input: FileInput, options: ReadOptions): Promise<FileText> {
  const started = performance.now();
  const result: FileText =
    input.bytes.length > MAX_UNPACKED_BYTES ? { ok: false, reason: 'too_big' } : await runWorker(input, options);
  options.logger?.info(
    {
      bytes: input.bytes.length,
      ms: Math.round(performance.now() - started),
      ...(result.ok ? { format: result.format, characters: result.text.length, truncated: result.truncated } : { reason: result.reason }),
    },
    'file read',
  );
  return result;
}

function runWorker(input: FileInput, { logger, timeoutMs = READ_TIMEOUT_MS, heapLimits = HEAP_LIMITS }: ReadOptions): Promise<FileText> {
  return new Promise((resolve) => {
    const bytes = new Uint8Array(input.bytes);
    const worker = new Worker(WORKER, {
      workerData: { bytes, name: input.name } satisfies FileInput,
      transferList: [bytes.buffer],
      resourceLimits: heapLimits,
      // No keys of the bot inside the thread that reads the file, and no parser output in the logs.
      env: {},
      stdout: true,
      stderr: true,
    });
    let settled = false;
    const finish = (result: FileText): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // The next file starts only when the memory of this one is free.
      void worker.terminate().finally(() => resolve(result));
    };
    const timer = setTimeout(() => finish({ ok: false, reason: 'timeout' }), timeoutMs);
    worker.once('message', (result: FileText) => finish(result));
    worker.once('error', (error) => {
      const outOfMemory = (error as { code?: unknown }).code === 'ERR_WORKER_OUT_OF_MEMORY';
      if (!outOfMemory) logger?.error({ err: errorSummary(error) }, 'file worker failed');
      finish({ ok: false, reason: outOfMemory ? 'too_big' : 'broken' });
    });
    worker.once('exit', () => finish({ ok: false, reason: 'broken' }));
  });
}
