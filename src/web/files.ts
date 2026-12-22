import type { Readable } from 'node:stream';
import type { AnswerTurnDeps } from '../bot/answerTurn';
import { checkFile, claimOf, fileLabel, maxFileBytes, uploadedFile, type CheckedFile, type FileRefusal, type UploadedFile } from '../bot/attachments';
import { BURST_MAX_FILES } from '../bot/bursts';
import { refusedByName } from '../files';
import { imageTypeOf, MAX_IMAGE_BYTES, MAX_PDF_BYTES, MAX_TURN_BYTES } from '../model/files';

/** How long an uploaded file waits for its question. */
export const WAIT_MS = 10 * 60 * 1000;
/** Most bytes the waiting files of everyone may hold; the process shares a small server. */
export const WAITING_MAX_BYTES = 80 * 1024 * 1024;

interface Waiting {
  userId: number;
  fileId: string;
  /** Size of the file as it was sent, which counts towards the person's limit; 0 until `reserve`. */
  bytes: number;
  /** The memory it takes, which counts towards everyone's cap: all of the file until it is read, then what is kept of it. */
  room: number;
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
  /** Ends this use of the files. */
  release: (answered: boolean) => void;
}

/** The page names each file, so an id says nothing about whose it is: only the person and the id together find a file. */
const keyOf = (userId: number, fileId: string): string => `${userId}:${fileId}`;

/** Uploaded files waiting for their question: in memory only, each bound to the person who sent it, within a cap per person and one for everyone. */
export class WaitingFiles {
  private readonly entries = new Map<string, Waiting>();

  constructor(private readonly now: () => number) {}

  /** Registers an upload under the id its page gave it, so it can be given up from now on; null when the person already uses that id. */
  open(userId: number, fileId: string): Waiting | null {
    this.prune();
    const key = keyOf(userId, fileId);
    if (this.entries.has(key)) return null;
    const entry: Waiting = { userId, fileId, bytes: 0, room: 0, file: null, arrival: new AbortController(), until: Infinity, holds: 0 };
    this.entries.set(key, entry);
    return entry;
  }

  /** Takes room for the file about to arrive; why there is none, or null once it is taken. */
  reserve(upload: Waiting, bytes: number): FileRefusal | 'busy' | null {
    this.prune();
    let everyone = bytes;
    let own = bytes;
    let count = 1;
    for (const entry of this.entries.values()) {
      if (entry.bytes === 0) continue;
      everyone += entry.room;
      if (entry.userId !== upload.userId) continue;
      own += entry.bytes;
      count += 1;
    }
    if (count > BURST_MAX_FILES) return { reason: 'count', limit: BURST_MAX_FILES };
    if (own > MAX_TURN_BYTES) return { reason: 'size', limit: MAX_TURN_BYTES, bytes: own };
    if (everyone > WAITING_MAX_BYTES) return 'busy';
    upload.bytes = bytes;
    upload.room = bytes;
    return null;
  }

  /** Puts the arrived file in the room taken for it, gives back what it does not need and starts its wait. */
  fill(upload: Waiting, file: UploadedFile): void {
    upload.file = file;
    // A character of a string takes up to two bytes.
    upload.room = file.kind === 'text' ? file.text.length * 2 : file.bytes.byteLength;
    upload.until = this.now() + WAIT_MS;
    // The timer frees the memory when no later call does; the clock alone decides whether a file is gone.
    setTimeout(() => this.prune(), WAIT_MS + 1000).unref();
  }

  /** The person's files of these ids, in that order, held until released; null when any is unknown, gone or another person's. */
  hold(userId: number, fileIds: readonly string[]): HeldFiles | null {
    this.prune();
    const held: Waiting[] = [];
    const files: UploadedFile[] = [];
    for (const fileId of fileIds) {
      const entry = this.entries.get(keyOf(userId, fileId));
      if (entry === undefined || entry.file === null || entry.until <= this.now()) return null;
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
      },
    };
  }

  /** Whether all of these files of the person still wait for a question. */
  has(userId: number, fileIds: readonly string[]): boolean {
    return fileIds.every((fileId) => {
      const entry = this.entries.get(keyOf(userId, fileId));
      return entry !== undefined && entry.file !== null && entry.until > this.now();
    });
  }

  /** Gives up one of the person's files; nothing happens for any other id. */
  remove(userId: number, fileId: string): void {
    const entry = this.entries.get(keyOf(userId, fileId));
    if (entry !== undefined) this.giveUp(entry);
  }

  /** Gives up all the person's files. */
  removeAll(userId: number): void {
    for (const entry of this.entries.values()) if (entry.userId === userId) this.giveUp(entry);
  }

  /** Gives back the room of an upload whose file never arrived or was refused. */
  cancel(upload: Waiting): void {
    const key = keyOf(upload.userId, upload.fileId);
    // The id may belong to a newer upload once this one was given up.
    if (this.entries.get(key) === upload) this.entries.delete(key);
  }

  /** Ends an arriving file at once, and the wait of an arrived one: a turn that uses it keeps it, and it is gone after that. */
  private giveUp(entry: Waiting): void {
    if (entry.file === null) {
      this.cancel(entry);
      entry.arrival.abort();
      return;
    }
    entry.until = 0;
    this.prune();
  }

  private prune(): void {
    const now = this.now();
    for (const [key, entry] of this.entries) if (entry.until <= now && entry.holds === 0) this.entries.delete(key);
  }
}

/** One upload as the request declares it. */
export interface UploadInput {
  contentType: string | undefined;
  contentLength: string | undefined;
  /** The id the page gave the file, a UUID. */
  fileId: string | undefined;
  /** The file name, percent-encoded. */
  name: string | undefined;
  body: Readable;
}

/** What an uploaded file is, and all a log line may say about it. */
interface FileFacts {
  kind: CheckedFile['kind'];
  bytes: number;
  pages?: number;
  /** What a file read into text is, such as XLSX. */
  format?: string;
}

/** What an upload came to. */
export type UploadOutcome =
  | { kind: 'ok'; body: FileFacts & { fileId: string; name: string }; file: FileFacts & { characters?: number } }
  | { kind: 'refused' }
  | { kind: 'details' }
  | { kind: 'limited' }
  | { kind: 'busy' }
  | { kind: 'file_refused'; refusal: FileRefusal }
  /** The person gave the file up while it was arriving. */
  | { kind: 'files_gone' }
  /** The request is malformed, or broke off before the whole file arrived. */
  | { kind: 'bad_request'; status: 400 | 411 | 415 };

export interface UploadDeps extends Pick<AnswerTurnDeps, 'access' | 'details' | 'logger'> {
  waiting: WaitingFiles;
  /** Counts this upload; false once the person is over the limit. */
  mayUpload: () => boolean;
}

const FILE_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/**
 * One file for a later question, from a user already verified from initData. Everything the headers can decide is
 * decided before the body is read: a fresh tier, the details form, the person's upload limit, a name that is
 * never read, the declared length and the room in memory. Images and PDFs are told by their bytes only; the name says
 * which kind of text any other file is.
 */
export async function uploadCall(deps: UploadDeps, userId: number, input: UploadInput): Promise<UploadOutcome> {
  const { waiting } = deps;
  // Registered before the first await: a page that gives the file up must find it, however far the checks have come.
  const upload = input.fileId !== undefined && FILE_ID.test(input.fileId) ? waiting.open(userId, input.fileId) : null;
  try {
    return await admitUpload(deps, userId, input, upload);
  } finally {
    if (upload !== null && upload.file === null) waiting.cancel(upload);
  }
}

async function admitUpload(deps: UploadDeps, userId: number, input: UploadInput, upload: Waiting | null): Promise<UploadOutcome> {
  const tier = (await deps.access.tier(userId, { fresh: true })).kind;
  if (tier === 'none') return { kind: 'refused' };
  if (await deps.details.owes(userId)) return { kind: 'details' };
  if (!deps.mayUpload()) return { kind: 'limited' };

  if (input.contentType?.split(';')[0]?.trim().toLowerCase() !== 'application/octet-stream') return { kind: 'bad_request', status: 415 };
  if (input.contentLength === undefined) return { kind: 'bad_request', status: 411 };
  const sentName = decodedName(input.name);
  if (upload === null || sentName === null || !/^\d+$/.test(input.contentLength)) return { kind: 'bad_request', status: 400 };
  // The whole name: the shown one may be cut before its ending.
  const byName = refusedByName(sentName);
  if (byName !== null) return { kind: 'file_refused', refusal: { reason: byName } };
  const length = Number(input.contentLength);
  if (length > MAX_PDF_BYTES) return { kind: 'file_refused', refusal: { reason: 'size', limit: MAX_PDF_BYTES, bytes: length } };

  const { signal } = upload.arrival;
  if (signal.aborted) return { kind: 'files_gone' };
  const noRoom = deps.waiting.reserve(upload, length);
  if (noRoom === 'busy') return { kind: 'busy' };
  if (noRoom !== null) return { kind: 'file_refused', refusal: noRoom };
  const bytes = await readFile(input.body, length, signal);
  if (signal.aborted) return { kind: 'files_gone' };
  if (bytes === null) return { kind: 'bad_request', status: 400 };
  if ('reason' in bytes) return { kind: 'file_refused', refusal: bytes };
  const claim = claimOf(bytes, sentName);
  const checked = await checkFile(claim, bytes, tier === 'exec' ? 'exec' : 'member', { person: userId, logger: deps.logger, signal });
  if (signal.aborted) return { kind: 'files_gone' };
  if ('reason' in checked) {
    deps.logger.info({ event: 'file_refused', kind: claim.kind, reason: checked.reason, bytes: bytes.length }, 'file refused');
    return { kind: 'file_refused', refusal: checked };
  }
  const found = checked.kind === 'text' ? { format: checked.format, characters: checked.text.length, truncated: checked.truncated } : {};
  deps.logger.info({ event: 'file_read', kind: checked.kind, bytes: bytes.length, ...found }, 'file read');
  const name = fileLabel(sentName);
  deps.waiting.fill(upload, uploadedFile(checked, name, bytes));
  const file: FileFacts = {
    kind: checked.kind,
    bytes: length,
    ...(checked.kind === 'pdf' && checked.pages > 0 ? { pages: checked.pages } : {}),
    ...(checked.kind === 'text' ? { format: checked.format } : {}),
  };
  const logged = checked.kind === 'text' ? { ...file, characters: checked.text.length } : file;
  return { kind: 'ok', body: { fileId: upload.fileId, name, ...file }, file: logged };
}

/** The name as the page sent it, '' without one; null when the header is not percent-encoded text. */
function decodedName(header: string | undefined): string | null {
  try {
    return decodeURIComponent(header ?? '');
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
      if (length > MAX_IMAGE_BYTES && before < IMAGE_HEAD_BYTES && size >= IMAGE_HEAD_BYTES && imageTypeOf(bytes.subarray(0, IMAGE_HEAD_BYTES)) !== null) {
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
