import type { Readable } from 'node:stream';
import type { AnswerTurnDeps } from '../bot/answerTurn';
import { checkFile, claimOf, fileLabel, maxFileBytes, uploadedFile, type CheckedFile, type FileRefusal, type UploadedFile } from '../bot/attachments';
import { BURST_MAX_FILES } from '../bot/bursts';
import { MAX_JPEG_BYTES, refusedByName } from '../files';
import { imageTypeOf, MAX_IMAGE_BYTES, MAX_PDF_BYTES, MAX_TURN_BYTES } from '../model/files';
import { coverCodes } from '../positions/inviteTelegram';
import type { ConversationId } from '../store/types';
import type { Closed } from './conversations';
import { readBody } from './rawBody';

/** How long an uploaded file waits for its question. */
export const WAIT_MS = 10 * 60 * 1000;
/** Most bytes the waiting files of everyone may hold; the process shares a small server. */
export const WAITING_MAX_BYTES = 80 * 1024 * 1024;

interface Waiting {
  userId: number;
  fileId: string;
  /** The conversation it was sent for: only a question of that one takes it. Null for the main chat and for a conversation not started yet. */
  conversationId: ConversationId;
  /** Size of the file as it was sent, or as the model gets it when a picture grew; counts towards the person's limit; 0 until `reserve`. */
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
  /** Leaves the files to a conversation the send has started, so they can be sent again there. */
  moveTo: (conversationId: ConversationId) => void;
}

/** The page names each file, so an id says nothing about whose it is: only the person and the id together find a file. */
const keyOf = (userId: number, fileId: string): string => `${userId}:${fileId}`;

/** Uploaded files waiting for their question: in memory only, each bound to the person who sent it, within a cap per person and one for everyone. */
export class WaitingFiles {
  private readonly entries = new Map<string, Waiting>();

  constructor(private readonly now: () => number) {}

  /** Registers an upload under the id its page gave it, so it can be given up from now on; null when the person already uses that id. */
  open(userId: number, fileId: string, conversationId: ConversationId): Waiting | null {
    this.prune();
    const key = keyOf(userId, fileId);
    if (this.entries.has(key)) return null;
    const entry: Waiting = { userId, fileId, conversationId, bytes: 0, room: 0, file: null, arrival: new AbortController(), until: Infinity, holds: 0 };
    this.entries.set(key, entry);
    return entry;
  }

  /** Takes room for the file about to arrive, in place of what the upload had before; why there is none, or null once it is taken. */
  reserve(upload: Waiting, bytes: number): FileRefusal | 'busy' | null {
    this.prune();
    let everyone = bytes;
    let own = bytes;
    let count = 1;
    for (const entry of this.entries.values()) {
      if (entry === upload || entry.bytes === 0) continue;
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

  /** Puts the arrived file, `sent` bytes as it came, in the room taken for it, gives back what it does not need and starts its wait. */
  fill(upload: Waiting, file: UploadedFile, sent: number): void {
    upload.file = file;
    upload.bytes = file.kind === 'image' ? Math.max(sent, file.bytes.byteLength) : sent;
    // A character of a string takes up to two bytes.
    upload.room = (file.bytes?.byteLength ?? 0) + (file.kind === 'text' ? file.text.length * 2 : 0);
    upload.until = this.now() + WAIT_MS;
    // The timer frees the memory when no later call does; the clock alone decides whether a file is gone.
    setTimeout(() => this.prune(), WAIT_MS + 1000).unref();
  }

  /** The person's files of these ids, in that order, held until released; null when any is unknown, gone, another person's or sent for another conversation. */
  hold(userId: number, conversationId: ConversationId, fileIds: readonly string[]): HeldFiles | null {
    this.prune();
    const held: Waiting[] = [];
    const files: UploadedFile[] = [];
    for (const fileId of fileIds) {
      const entry = this.entries.get(keyOf(userId, fileId));
      if (entry === undefined || entry.file === null || entry.until <= this.now() || entry.conversationId !== conversationId) return null;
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
      moveTo: (started) => {
        for (const entry of held) entry.conversationId = started;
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

  /** Gives up all the person's files sent for one conversation. */
  removeAll(userId: number, conversationId: ConversationId): void {
    for (const entry of this.entries.values()) if (entry.userId === userId && entry.conversationId === conversationId) this.giveUp(entry);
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
  /** The conversation the file is for; absent for the main chat and for a conversation not started yet. */
  conversation?: string | undefined;
  body: Readable;
}

/** What an uploaded file is, and all a log line may say about it. */
interface FileFacts {
  kind: CheckedFile['kind'];
  bytes: number;
  pages?: number;
  /** What a file read into text is, such as XLSX, or what a picture was made from. */
  format?: string;
}

/** What an upload came to. */
export type UploadOutcome =
  | { kind: 'ok'; body: FileFacts & { fileId: string; name: string }; file: FileFacts & { characters?: number; pixels?: number } }
  | Closed
  | { kind: 'details' }
  | { kind: 'limited' }
  | { kind: 'file_refused'; refusal: FileRefusal }
  /** The person gave the file up while it was arriving. */
  | { kind: 'files_gone' }
  /** The request is malformed, or broke off before the whole file arrived. */
  | { kind: 'bad_request'; status: 400 | 411 | 415 };

export interface UploadDeps extends Pick<AnswerTurnDeps, 'access' | 'details' | 'logger'> {
  waiting: WaitingFiles;
  /** The conversation the file is for; `closed` tells why the person may not write in it, or null when they may. */
  conversation: { id: ConversationId; closed: () => Promise<Closed | null> };
  /** Counts this upload; false once the person is over the limit. */
  mayUpload: () => boolean;
}

const FILE_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/**
 * One file for a later question, from a user already verified from initData. Everything the headers can decide is
 * decided before the body is read: a fresh tier, the conversation, the details form, the person's upload limit, a name that is
 * never read, the declared length and the room in memory. Images and PDFs are told by their bytes only; the name says
 * which kind of text any other file is.
 */
export async function uploadCall(deps: UploadDeps, userId: number, input: UploadInput): Promise<UploadOutcome> {
  const { waiting } = deps;
  // Registered before the first await: a page that gives the file up must find it, however far the checks have come.
  const upload = input.fileId !== undefined && FILE_ID.test(input.fileId) ? waiting.open(userId, input.fileId, deps.conversation.id) : null;
  try {
    return await admitUpload(deps, userId, input, upload);
  } finally {
    if (upload !== null && upload.file === null) waiting.cancel(upload);
  }
}

async function admitUpload(deps: UploadDeps, userId: number, input: UploadInput, upload: Waiting | null): Promise<UploadOutcome> {
  const tier = (await deps.access.tier(userId, { fresh: true })).kind;
  if (tier === 'none') return { kind: 'refused' };
  const closed = await deps.conversation.closed();
  if (closed !== null) return closed;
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
  // An image over its limit is refused on its first bytes.
  const largeImage = (head: Buffer): FileRefusal | null => (length > MAX_IMAGE_BYTES && imageTypeOf(head) !== null ? { reason: 'size', limit: maxFileBytes('image'), bytes: length } : null);
  const bytes = await readBody(input.body, length, largeImage, signal);
  if (signal.aborted) return { kind: 'files_gone' };
  if (bytes === null) return { kind: 'bad_request', status: 400 };
  if ('reason' in bytes) return { kind: 'file_refused', refusal: bytes };
  const claim = claimOf(bytes, sentName);
  // The JPEG of a small HEIC photo may be larger than the photo, and only the bytes tell that it is one.
  const noRoomToGrow = claim.kind === 'heic' ? deps.waiting.reserve(upload, Math.max(length, MAX_JPEG_BYTES)) : null;
  if (noRoomToGrow === 'busy') return { kind: 'busy' };
  if (noRoomToGrow !== null) return { kind: 'file_refused', refusal: noRoomToGrow };
  // The reader takes the buffer of a file it reads into text, so the file itself is kept in a copy, and only for
  // somebody who may send it with a question: members ask none.
  const kept = claim.kind !== 'text' ? bytes : tier === 'member' ? null : Buffer.from(bytes);
  const checked = await checkFile(claim, bytes, tier === 'exec' ? 'exec' : 'member', { person: userId, logger: deps.logger, signal });
  if (signal.aborted) return { kind: 'files_gone' };
  if ('reason' in checked) return { kind: 'file_refused', refusal: checked };
  const name = fileLabel(sentName);
  deps.waiting.fill(upload, uploadedFile(checked, name, kept), length);
  const file: FileFacts = {
    kind: checked.kind,
    bytes: length,
    ...(checked.kind === 'pdf' && checked.pages > 0 ? { pages: checked.pages } : {}),
    ...(checked.kind === 'text' ? { format: checked.format } : {}),
    ...(checked.kind === 'image' && checked.source !== undefined ? { format: checked.source.format } : {}),
  };
  const logged = {
    ...file,
    ...(checked.kind === 'text' ? { characters: checked.text.length } : {}),
    ...(checked.kind === 'image' && checked.source !== undefined ? { pixels: checked.source.pixels } : {}),
  };
  return { kind: 'ok', body: { fileId: upload.fileId, name, ...file }, file: logged };
}

/** The name as the page sent it but for the code of an invite, '' without one; null when the header is not percent-encoded text. */
function decodedName(header: string | undefined): string | null {
  try {
    return coverCodes(decodeURIComponent(header ?? ''));
  } catch {
    return null;
  }
}
