import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { errorSummary, type Logger } from '../logger';
import { isHeic } from './heicMark';
import { MAX_UNPACKED_BYTES, type FileInput, type FileText } from './types';

// Turns a file someone sent into plain text, and a HEIC photo into a JPEG. The file is untrusted, so it is read in a worker thread that can be stopped;
// this thread only copies the bytes. Nothing is stored. This file alone owns the queue, the giving up and the life of a worker.

export { isHeic } from './heicMark';
export { endingOf, HEIC_ENDINGS, readFormatOf, refusedByName } from './names';
export { MAX_JPEG_BYTES, type FileInput, type FileRefusal, type FileText } from './types';

/** Longest time one file may take, the start of the worker included, from when its own reading starts. */
const READ_TIMEOUT_MS = 10_000;
/** The same for a HEIC photo: on the server 12 megapixels take 3.6 s, 24 take 7.7 s and 48 take 13.5 s. */
const HEIC_TIMEOUT_MS = 30_000;
/** Heap of the worker, 256 MB in all: the young part counts one and a half times. The memory of the HEIC decoder is limited in heic.ts. Going over it ends the worker, not the bot. */
const HEAP_LIMITS = { maxOldGenerationSizeMb: 208, maxYoungGenerationSizeMb: 32 } as const;
/** What may wait behind the file being read; anything more is turned away. */
const MAX_WAITING_PER_PERSON = 5;
const MAX_WAITING = 16;
const MAX_WAITING_BYTES = 80 * 1024 * 1024;

/** The worker next to this file: compiled in production, TypeScript in the tests. */
const EXTENSION = path.extname(__filename);
const WORKER = path.join(__dirname, `worker${EXTENSION}`);
/**
 * Without this a worker inherits the flags of the process, and `--env-file` would load every key into it. TypeScript
 * loads only through a flag of the test runner, so there they stay.
 */
const WORKER_FLAGS = EXTENSION === '.js' ? { execArgv: [] } : {};

export interface ReadOptions {
  /** Whose file it is: people are served in turn. */
  person: number;
  /** Ends the read, waiting or running, with `timeout`. */
  signal?: AbortSignal;
  /** Told only of a worker that failed; the caller logs what became of the file. */
  logger?: Logger;
  timeoutMs?: number;
  heapLimits?: { maxOldGenerationSizeMb: number; maxYoungGenerationSizeMb: number };
}

interface Read {
  input: FileInput;
  options: ReadOptions;
  resolve: (result: FileText) => void;
  /** Takes the read out of the queue when it is given up; in place only while it waits. */
  leave: () => void;
}

/** The waiting reads of each person, whose turn is next first. Empty whenever nothing is being read. */
const waiting = new Map<number, Read[]>();
let isReading = false;

/** The text of a file, the JPEG of a HEIC photo, or the reason it was not read. Never rejects. Files are read one at a time, one of each person in turn. */
export function readFileText(input: FileInput, options: ReadOptions): Promise<FileText> {
  const { person, signal } = options;
  if (signal?.aborted === true) return Promise.resolve({ ok: false, reason: 'timeout' });
  if (input.bytes.length > MAX_UNPACKED_BYTES) return Promise.resolve({ ok: false, reason: 'too_big' });
  if (!hasRoom(person, input.bytes.length)) return Promise.resolve({ ok: false, reason: 'busy' });
  return new Promise((resolve) => {
    const leave = (): void => {
      const left = (waiting.get(person) ?? []).filter((other) => other !== read);
      if (left.length === 0) waiting.delete(person);
      else waiting.set(person, left);
      resolve({ ok: false, reason: 'timeout' });
    };
    const read: Read = { input, options, resolve, leave };
    signal?.addEventListener('abort', leave, { once: true });
    waiting.set(person, [...(waiting.get(person) ?? []), read]);
    if (!isReading) void readWaiting();
  });
}

function hasRoom(person: number, bytes: number): boolean {
  const reads = [...waiting.values()].flat();
  const held = reads.reduce((sum, read) => sum + read.input.bytes.length, 0);
  return (waiting.get(person)?.length ?? 0) < MAX_WAITING_PER_PERSON && reads.length < MAX_WAITING && held + bytes <= MAX_WAITING_BYTES;
}

/** Reads until nothing waits. */
async function readWaiting(): Promise<void> {
  isReading = true;
  for (let next = takeNext(); next !== undefined; next = takeNext()) {
    const { input, options, resolve, leave } = next;
    // From here runWorker answers for giving up, and only once the worker is gone.
    options.signal?.removeEventListener('abort', leave);
    const result = await runWorker(input, options);
    // Everyone who came while this file was read is served before this person's next one.
    const more = waiting.get(options.person);
    if (more !== undefined) {
      waiting.delete(options.person);
      waiting.set(options.person, more);
    }
    resolve(result);
  }
  isReading = false;
}

function takeNext(): Read | undefined {
  for (const [person, [next, ...rest]] of waiting) {
    if (rest.length === 0) waiting.delete(person);
    else waiting.set(person, rest);
    return next;
  }
  return undefined;
}

/** Reads one file in a worker of its own. Settles once the worker is gone, so the next file starts only when its memory is free. */
async function runWorker(input: FileInput, options: ReadOptions): Promise<FileText> {
  const { logger, signal, timeoutMs, heapLimits = HEAP_LIMITS } = options;
  const failed = (error: unknown): FileText => {
    logger?.error({ err: errorSummary(error) }, 'file worker failed');
    return { ok: false, reason: 'broken' };
  };
  let worker: Worker | undefined;
  let timer: NodeJS.Timeout | undefined;
  let giveUp = (): void => undefined;
  try {
    const limit = timeoutMs ?? (isHeic(input.bytes) ? HEIC_TIMEOUT_MS : READ_TIMEOUT_MS);
    const bytes = new Uint8Array(input.bytes);
    const started = new Worker(WORKER, {
      workerData: { bytes, name: input.name } satisfies FileInput,
      transferList: [bytes.buffer],
      resourceLimits: heapLimits,
      // No keys of the bot inside the thread that reads the file, and no parser output in the logs.
      env: {},
      ...WORKER_FLAGS,
      stdout: true,
      stderr: true,
    });
    worker = started;
    return await new Promise<FileText>((resolve) => {
      giveUp = () => resolve({ ok: false, reason: 'timeout' });
      timer = setTimeout(giveUp, limit);
      signal?.addEventListener('abort', giveUp);
      started.once('message', resolve);
      started.once('error', (error) => {
        const isOutOfMemory = (error as { code?: unknown }).code === 'ERR_WORKER_OUT_OF_MEMORY';
        resolve(isOutOfMemory ? { ok: false, reason: 'too_big' } : failed(error));
      });
      started.once('exit', () => resolve({ ok: false, reason: 'broken' }));
    });
  } catch (error) {
    return failed(error);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', giveUp);
    await worker?.terminate().catch(() => undefined);
  }
}
