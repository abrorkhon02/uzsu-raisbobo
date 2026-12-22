import { randomBytes } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { AnswerTurnDeps } from '../bot/answerTurn';
import { checkFile, claimOf, maxFileBytes, promptLabel, type CheckedFile, type FileRefusal, type UploadedFile } from '../bot/attachments';
import { BURST_MAX_FILES } from '../bot/bursts';
import { MAX_IMAGE_BYTES, MAX_PDF_BYTES, MAX_TURN_BYTES } from '../model/files';

/** How long an uploaded file waits for its question. */
export const WAIT_MS = 10 * 60 * 1000;
/** Most bytes the waiting files of everyone may hold; the process shares a small server. */
export const WAITING_MAX_BYTES = 80 * 1024 * 1024;

interface Waiting {
  userId: number;
  bytes: number;
  /** Null while the file is still arriving: its room is taken before its first byte is read. */
  file: UploadedFile | null;
  /** Aborted when the file is given up while it is still arriving. */
  arrival: AbortController;
  /** From when the file is gone. */
  until: number;
  /** Turns using the file now; its bytes count until the last one ends, whatever happened to the file meanwhile. */
  holds: number;
}

/** The files of one send, kept in memory until `release`; `answered` ends their wait. */
export interface HeldFiles {
  files: readonly UploadedFile[];
  /** Ends this use of the files; whether all of them still wait for a question afterwards. */
  release: (answered: boolean) => boolean;
}

/** Uploaded files waiting for their question: in memory only, each bound to the person who sent it, within a cap per person and one for everyone. */
export class WaitingFiles {
  private readonly entries = new Map<string, Waiting>();

  constructor(private readonly now: () => number) {}

  /** Takes room for a file about to arrive: its id and the signal that it is no longer wanted, or why there is none. */
  reserve(userId: number, bytes: number): { fileId: string; signal: AbortSignal } | FileRefusal | 'busy' {
    this.prune();
    let everyone = bytes;
    let own = bytes;
    let count = 1;
    for (const entry of this.entries.values()) {
      everyone += entry.bytes;
      if (entry.userId !== userId) continue;
      own += entry.bytes;
      count += 1;
    }
    if (count > BURST_MAX_FILES) return { reason: 'count', limit: BURST_MAX_FILES };
    if (own > MAX_TURN_BYTES) return { reason: 'size', limit: MAX_TURN_BYTES, bytes: own };
    if (everyone > WAITING_MAX_BYTES) return 'busy';
    const fileId = randomBytes(16).toString('base64url');
    const arrival = new AbortController();
    this.entries.set(fileId, { userId, bytes, file: null, arrival, until: Infinity, holds: 0 });
    return { fileId, signal: arrival.signal };
  }

  /** Puts the arrived file in the room taken for it and starts its wait. */
  fill(fileId: string, file: UploadedFile): void {
    const entry = this.entries.get(fileId);
    if (entry === undefined) return;
    entry.file = file;
    entry.until = this.now() + WAIT_MS;
    // The timer frees the memory when no later call does; the clock alone decides whether a file is gone.
    setTimeout(() => this.prune(), WAIT_MS + 1000).unref();
  }

  /** The person's files of these ids, in that order, held until released; null when any is unknown, gone or another person's. */
  hold(userId: number, fileIds: readonly string[]): HeldFiles | null {
    this.prune();
    const held: Waiting[] = [];
    const files: UploadedFile[] = [];
    for (const fileId of fileIds) {
      const entry = this.entries.get(fileId);
      if (entry === undefined || entry.userId !== userId || entry.file === null || entry.until <= this.now()) return null;
      held.push(entry);
      files.push(entry.file);
    }
    for (const entry of held) entry.holds += 1;
    return {
      files,
      release: (answered) => {
        for (const entry of held) {
          entry.holds -= 1;
          if (answered) entry.until = 0;
        }
        this.prune();
        return held.every((entry) => entry.until > this.now());
      },
    };
  }

  /** Ends the wait of one of the person's files; nothing happens for any other id. */
  remove(userId: number, fileId: string): void {
    const entry = this.entries.get(fileId);
    if (entry === undefined || entry.userId !== userId || entry.file === null) return;
    entry.until = 0;
    this.prune();
  }

  /** Ends the wait of all the person's files that no turn is using, those still arriving included. */
  removeAll(userId: number): void {
    for (const [fileId, entry] of this.entries) {
      if (entry.userId !== userId || entry.holds > 0) continue;
      this.entries.delete(fileId);
      entry.arrival.abort();
    }
  }

  /** Gives back room whose file never arrived or was refused. */
  cancel(fileId: string): void {
    this.entries.delete(fileId);
  }

  private prune(): void {
    const now = this.now();
    for (const [fileId, entry] of this.entries) if (entry.until <= now && entry.holds === 0) this.entries.delete(fileId);
  }
}

/** One upload as the request declares it. */
export interface UploadInput {
  contentType: string | undefined;
  contentLength: string | undefined;
  /** The file name, percent-encoded. */
  name: string | undefined;
  body: Readable;
}

/** What an uploaded file is, and all a log line may say about it. */
interface FileFacts {
  kind: CheckedFile['kind'];
  bytes: number;
  pages?: number;
}

/** What an upload came to. */
export type UploadOutcome =
  /** `undelivered` drops the file again: without this answer nobody knows its id. */
  | { kind: 'ok'; body: FileFacts & { fileId: string; name: string }; file: FileFacts; undelivered: () => void }
  | { kind: 'refused' }
  | { kind: 'details' }
  | { kind: 'limited' }
  | { kind: 'busy' }
  | { kind: 'file_refused'; refusal: FileRefusal }
  /** The person gave up their waiting files while this one was arriving. */
  | { kind: 'files_gone' }
  /** The request is malformed, or broke off before the whole file arrived. */
  | { kind: 'bad_request'; status: 400 | 411 | 415 };

export interface UploadDeps extends Pick<AnswerTurnDeps, 'access' | 'details'> {
  waiting: WaitingFiles;
  /** Counts this upload; false once the person is over the limit. */
  mayUpload: () => boolean;
}

/**
 * One file for a later question, from a user already verified from initData. Everything the headers can decide is
 * decided before the body is read: a fresh tier, the details form, the person's upload limit, the declared length and
 * the room in memory. What the file is comes from its bytes only, never from its name or content type.
 */
export async function uploadCall(deps: UploadDeps, userId: number, input: UploadInput): Promise<UploadOutcome> {
  const tier = (await deps.access.tier(userId, { fresh: true })).kind;
  if (tier === 'none') return { kind: 'refused' };
  if (await deps.details.owes(userId)) return { kind: 'details' };
  if (!deps.mayUpload()) return { kind: 'limited' };

  if (input.contentType?.split(';')[0]?.trim().toLowerCase() !== 'application/octet-stream') return { kind: 'bad_request', status: 415 };
  if (input.contentLength === undefined) return { kind: 'bad_request', status: 411 };
  const name = decodedName(input.name);
  if (name === null || !/^\d+$/.test(input.contentLength)) return { kind: 'bad_request', status: 400 };
  const length = Number(input.contentLength);
  if (length > MAX_PDF_BYTES) return { kind: 'file_refused', refusal: { reason: 'size', limit: MAX_PDF_BYTES, bytes: length } };

  const room = deps.waiting.reserve(userId, length);
  if (room === 'busy') return { kind: 'busy' };
  if ('reason' in room) return { kind: 'file_refused', refusal: room };
  const { fileId, signal } = room;
  let filled = false;
  try {
    const bytes = await readFile(input.body, length, signal);
    if (signal.aborted) return { kind: 'files_gone' };
    if (bytes === null) return { kind: 'bad_request', status: 400 };
    if ('reason' in bytes) return { kind: 'file_refused', refusal: bytes };
    const checked = checkFile(claimOf(bytes), bytes, tier === 'exec' ? 'exec' : 'member');
    if ('reason' in checked) return { kind: 'file_refused', refusal: checked };
    deps.waiting.fill(fileId, { ...checked, name, bytes });
    filled = true;
    const file: FileFacts = { kind: checked.kind, bytes: length, ...(checked.kind === 'image' || checked.pages === 0 ? {} : { pages: checked.pages }) };
    return { kind: 'ok', body: { fileId, name, ...file }, file, undelivered: () => deps.waiting.remove(userId, fileId) };
  } finally {
    if (!filled) deps.waiting.cancel(fileId);
  }
}

/** The name as it is shown and stored, '' without one; null when the header is not percent-encoded text. */
function decodedName(header: string | undefined): string | null {
  try {
    return promptLabel(decodeURIComponent(header ?? ''));
  } catch {
    return null;
  }
}

/** Bytes enough to recognise an image. */
const IMAGE_HEAD_BYTES = 12;

/**
 * Reads exactly `length` bytes into one buffer, so no second copy is made. Null when the body breaks off or the signal
 * aborts; the size refusal as soon as the first bytes show an image and the length is over an image's limit. Node's
 * HTTP parser never hands over more than the declared length. The stream itself is left open: destroying it would close
 * the connection before the answer. Every listener goes at the end, since each keeps the buffer in memory while the
 * rest of a refused body is still arriving.
 */
function readFile(body: Readable, length: number, signal: AbortSignal): Promise<Buffer | FileRefusal | null> {
  return new Promise((resolve) => {
    if (body.destroyed) return resolve(null);
    const bytes = Buffer.allocUnsafeSlow(length);
    let size = 0;
    const settle = (result: Buffer | FileRefusal | null): void => {
      body.off('data', take);
      body.off('end', ended);
      body.off('error', broken);
      body.off('close', broken);
      signal.removeEventListener('abort', broken);
      resolve(result);
    };
    const ended = (): void => settle(size === length ? bytes : null);
    const broken = (): void => settle(null);
    const take = (chunk: Buffer): void => {
      const before = size;
      size += chunk.length;
      chunk.copy(bytes, before);
      if (length > MAX_IMAGE_BYTES && before < IMAGE_HEAD_BYTES && size >= IMAGE_HEAD_BYTES && claimOf(bytes.subarray(0, IMAGE_HEAD_BYTES))?.kind === 'image') {
        settle({ reason: 'size', limit: maxFileBytes('image'), bytes: length });
      }
    };
    body.on('data', take);
    body.on('end', ended);
    body.on('error', broken);
    body.on('close', broken);
    signal.addEventListener('abort', broken);
  });
}
