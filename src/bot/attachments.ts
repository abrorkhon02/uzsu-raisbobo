import type { Api } from 'grammy';
import type { Message } from 'grammy/types';
import { afterChange, line, pdfTooLongLine } from '../copy';
import { endingOf, HEIC_ENDINGS, isHeic, readFileText, readFormatOf, refusedByName, type FileRefusal as ReadRefusal, type ReadOptions } from '../files';
import {
  countPdfPages,
  imageTypeOf,
  isImageType,
  looksLikePdf,
  MAX_HEIC_BYTES,
  MAX_IMAGE_BYTES,
  MAX_PDF_BYTES,
  MAX_PDF_PAGES,
  MAX_TEXT_FILE_BYTES,
  MAX_TURN_BYTES,
  type AttachedFile,
  type ImageType,
} from '../model/files';
import { logError, type Logger } from '../logger';
import type { QuestionFile, TurnQuestionFile } from '../questions/types';
import { VOICE_MARKER } from '../memory/constants';
import { truncate, truncateMiddle, type Pick as PickLine } from '../text';

/** The parts of a message that can carry a file. */
type FileBearer = Partial<Pick<Message, 'photo' | 'document' | 'animation' | 'video' | 'sticker'>>;

/** Whether a document is a HEIC photo by what the sender's device says of it, for the marker alone: its bytes decide how it is read. */
function isHeicDocument(document: { file_name?: string; mime_type?: string }): boolean {
  return /^image\/hei[cf]\b/i.test(document.mime_type ?? '') || HEIC_ENDINGS.has(endingOf(document.file_name ?? ''));
}

/** Whether a MIME type is a video: a video message or a video sent as a file. */
function isVideoType(mime: string | undefined): mime is string {
  return mime !== undefined && mime.toLowerCase().startsWith('video/');
}

/**
 * Whether a message carries an uploaded video: a video message or a video
 * sent as a file, never an animation (Telegram sends a GIF with a video/mp4
 * document next to the animation). The one owner of this rule.
 */
export function isUploadedVideo(message: Partial<Pick<Message, 'video' | 'document' | 'animation'>>): boolean {
  if (message.animation !== undefined) return false;
  return message.video !== undefined || isVideoType(message.document?.mime_type);
}

/** The still picture of a GIF or a sticker, before it is downloaded. */
interface Picture {
  fileId: string;
  size: number | undefined;
}

/** A GIF or a sticker: what Telegram says about it and the still picture, when there is one. */
export type Still = ({ kind: 'gif' } | { kind: 'sticker'; emoji: string | undefined }) & {
  picture: Picture | undefined;
  replied?: true;
};

/** A file a message carries, before it is downloaded. `size` is Telegram's own figure, when it gives one. */
export type Candidate = (
  | { kind: 'image'; fileId: string; size: number | undefined; mediaType: ImageType }
  | { kind: 'pdf'; fileId: string; size: number | undefined }
  /** Any other document: what it is shows once its bytes are here. */
  | { kind: 'text'; fileId: string; size: number | undefined; name: string }
  | Still
  /** A document its name alone refuses, so it is never downloaded. */
  | { kind: 'unsupported'; reason: ReadRefusal }
) & {
  /** The file is in the message this one replies to, not in the message itself. */
  replied?: true;
  /** The replied mark stands for a message the sender forwarded, not for one they reply to. */
  forwarded?: true;
  /** The message the file came in and the name it is listed by; `copy` when that message is a forward a bot sent. */
  origin?: { messageId: number; name: string; copy?: true };
};

export function isStill(candidate: Candidate): candidate is Still {
  return candidate.kind === 'gif' || candidate.kind === 'sticker';
}

function pictureOf(file: { file_id: string; file_size?: number } | undefined): Picture | undefined {
  return file === undefined ? undefined : { fileId: file.file_id, size: file.file_size };
}

/** A sticker's emoji; an empty one counts as none. */
function stickerEmoji(sticker: { emoji?: string }): string | undefined {
  return sticker.emoji?.trim() || undefined;
}

/** Why a document is refused by its name; Telegram's MIME type only tells a Keynote file from a key file. */
function documentRefusal(document: { file_name?: string; mime_type?: string }): ReadRefusal | null {
  const name = document.file_name ?? '';
  const isKeynote = /\.key\s*$/i.test(name) && /keynote/i.test(document.mime_type ?? '');
  return isKeynote ? 'apple' : refusedByName(name);
}

/**
 * The file of a message: a GIF's or sticker's still picture, the largest photo size within the image limit (the
 * smallest one when none fits, so the limit refuses it), an image or PDF
 * document, any other document to be read into text, or one its name refuses. Null for a message with none of these.
 */
export function candidateOf(message: Message): Candidate | null {
  const file = fileOf(message);
  if (file === null) return null;
  const name = message.document === undefined ? 'photo' : fileLabel(message.document.file_name ?? 'file');
  return { ...file, origin: { messageId: message.message_id, name, ...(isForwardedCopy(message) ? { copy: true } : {}) } };
}

/** Whether a message is a forward a bot sent: in a private chat, a copy of a group's message that Rais made for the person. */
export function isForwardedCopy(message: Message): boolean {
  return message.from?.is_bot === true && isForwarded(message);
}

function fileOf(message: FileBearer): Candidate | null {
  // Telegram sends an animation with a document field too: the animation decides.
  if (message.animation !== undefined) return { kind: 'gif', picture: pictureOf(message.animation.thumbnail) };
  const sticker = message.sticker;
  if (sticker !== undefined) {
    // An animated or video sticker is not an image the model reads; its thumbnail is.
    const moving = sticker.is_animated || sticker.is_video;
    return { kind: 'sticker', emoji: stickerEmoji(sticker), picture: pictureOf(moving ? sticker.thumbnail : sticker) };
  }
  const photo = message.photo;
  if (photo !== undefined && photo.length > 0) {
    const bySize = [...photo].sort((a, b) => a.width * a.height - b.width * b.height);
    const fitting = bySize.filter((size) => (size.file_size ?? 0) <= MAX_IMAGE_BYTES);
    const chosen = fitting.at(-1) ?? bySize[0]!;
    return { kind: 'image', fileId: chosen.file_id, size: chosen.file_size, mediaType: 'image/jpeg' };
  }
  const document = message.document;
  if (document === undefined) return null;
  // A video sent as a file is a recording, not a file for the model.
  if (isUploadedVideo(message)) return null;
  if (isImageType(document.mime_type)) return { kind: 'image', fileId: document.file_id, size: document.file_size, mediaType: document.mime_type };
  if (document.mime_type === 'application/pdf') return { kind: 'pdf', fileId: document.file_id, size: document.file_size };
  const reason = documentRefusal(document);
  if (reason !== null) return { kind: 'unsupported', reason };
  return { kind: 'text', fileId: document.file_id, size: document.file_size, name: document.file_name ?? '' };
}

/**
 * The files of a turn's messages as a question may take them along, by the id Telegram keeps them under. A GIF, a
 * sticker and a file that is never read are none. Photos have no name of their own and are told apart by number.
 */
export function questionFilesOf(candidates: readonly Candidate[]): QuestionFile[] {
  let photos = 0;
  return candidates.flatMap((candidate) => {
    if (isStill(candidate) || candidate.kind === 'unsupported' || candidate.origin === undefined) return [];
    const { name } = candidate.origin;
    const shownName = name === 'photo' ? `Photo${(photos += 1) === 1 ? '' : ` ${photos}`}.jpg` : name;
    return [{ fileId: candidate.fileId, name: shownName, kind: candidate.kind, size: candidate.size ?? 0 }];
  });
}

/** The file of a message as an answer takes it. Rais never reads it, so a PDF is known by its type or by its name. */
export function answerCandidate(message: Message): Candidate | null {
  const candidate = candidateOf(message);
  const { document } = message;
  if (candidate === null || document === undefined || isStill(candidate) || candidate.kind === 'image' || !/\.pdf\s*$/i.test(document.file_name ?? '')) return candidate;
  return { kind: 'pdf', fileId: document.file_id, size: document.file_size, origin: candidate.origin };
}

/**
 * Whether a file is of a kind Rais takes, told without its bytes: an image or a PDF by its declared type, any other
 * document by the ending of its name. For a file Rais keeps and never reads.
 */
export function takenByName(message: Message, candidate: Candidate): boolean {
  return candidate.kind === 'image' || candidate.kind === 'pdf' || (candidate.kind === 'text' && (readFormatOf(candidate.name) !== null || isHeicDocument(message.document!)));
}

/** An uploaded file as a question may take it along, with its bytes until Telegram holds it; none when they were not kept. */
export function questionUpload(file: UploadedFile): TurnQuestionFile[] {
  if (file.bytes === undefined) return [];
  // A picture converted to JPEG goes out as one.
  const converted = file.kind === 'image' && file.source !== undefined;
  const name = converted ? `${file.name.replace(/\.[^.]*$/, '')}.jpg` : file.name;
  return [{ name: name === '' ? 'File' : name, kind: file.kind, size: file.bytes.byteLength, bytes: file.bytes }];
}

/** Whether a message carries a photo, a document, a GIF or a sticker, so its caption (none for a sticker) is the question. */
export function carriesFile(message: FileBearer): boolean {
  if (message.animation !== undefined || message.sticker !== undefined) return true;
  return (message.photo !== undefined && message.photo.length > 0) || (message.document !== undefined && !isUploadedVideo(message));
}

/**
 * The file to answer with: the one in the message itself, else the one in the
 * message it replies to, marked `replied`. Only the message's own unsupported
 * document counts as unsupported; one in the replied-to message is left alone.
 */
export function requestCandidate(message: Message): Candidate | null {
  const own = candidateOf(message);
  if (own !== null) return own;
  const replied = message.reply_to_message === undefined ? null : candidateOf(message.reply_to_message);
  return replied === null || replied.kind === 'unsupported' ? null : { ...replied, replied: true };
}

/**
 * What chat memory keeps of a message: its text or caption plus a marker for a
 * recording, a photo, an image, a PDF, another document that may be read, a GIF or a sticker, never the file. Undefined when there is nothing to keep.
 */
export function memoryText(message: Message): string | undefined {
  if (message.text !== undefined) return message.text;
  const marker = markerOf(message);
  if (marker === undefined) return message.caption;
  return message.caption === undefined || message.caption === '' ? marker : `${message.caption}\n${marker}`;
}

/** Whether a message was forwarded, by the current field or the deprecated forward_from older clients still send. */
export function isForwarded(message: Message): boolean {
  return message.forward_origin !== undefined || (message as { forward_from?: unknown }).forward_from !== undefined;
}

/** Someone else's words on one line: control characters, line separators and bidi overrides could break out of the labelled line. */
const labelLine = (text: string): string => text.replace(/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]+/gu, ' ').trim();

/** Most characters of a name that is shown. */
const MAX_LABEL_CHARS = 60;
/** What stays of the end of a longer file name: more than the longest ending. */
const FILE_NAME_TAIL_CHARS = 24;

/** Someone else's words as one short line. */
export function promptLabel(text: string): string {
  return truncate(labelLine(text), MAX_LABEL_CHARS);
}

/** A file name as one short line that keeps its ending, which tells what the file is. */
export function fileLabel(name: string): string {
  return truncateMiddle(labelLine(name), MAX_LABEL_CHARS, FILE_NAME_TAIL_CHARS);
}

/** Who a forwarded message came from, as one short line safe to put in a prompt. */
export function forwardLabel(message: Message): string {
  const origin = message.forward_origin;
  const legacy = (message as { forward_from?: { first_name?: string; last_name?: string; username?: string } }).forward_from;
  let name: string | undefined;
  if (origin?.type === 'user') name = [origin.sender_user.first_name, origin.sender_user.last_name].filter((part): part is string => part !== undefined && part !== '').join(' ');
  else if (origin?.type === 'hidden_user') name = origin.sender_user_name;
  else if (origin?.type === 'chat') name = origin.sender_chat.title;
  else if (origin?.type === 'channel') name = origin.chat.title;
  else if (legacy !== undefined) name = [legacy.first_name, legacy.last_name].filter((part): part is string => part !== undefined && part !== '').join(' ') || legacy.username;
  return promptLabel(name ?? '') || 'hidden sender';
}

const PHOTO_MARKER = '[photo]';
const MARKER_LABEL = { image: 'image', pdf: 'PDF', text: 'file' } as const;
const namedMarker = (kind: keyof typeof MARKER_LABEL, name: string): string => `[${MARKER_LABEL[kind]}: ${name}]`;

function markerOf(message: Message): string | undefined {
  if (message.voice !== undefined || message.audio !== undefined || message.video_note !== undefined || isUploadedVideo(message)) {
    return VOICE_MARKER;
  }
  if (message.animation !== undefined) return '[GIF]';
  if (message.sticker !== undefined) {
    const emoji = stickerEmoji(message.sticker);
    return emoji === undefined ? '[sticker]' : `[sticker ${emoji}]`;
  }
  if (message.photo !== undefined && message.photo.length > 0) return PHOTO_MARKER;
  const document = message.document;
  if (document === undefined) return undefined;
  const file = document.file_name ?? 'file';
  const name = fileLabel(file);
  if (document.mime_type === 'application/pdf') return namedMarker('pdf', name);
  if (isImageType(document.mime_type)) return namedMarker('image', name);
  // Only what may have been read leaves a marker. It stays when the file is refused after its download: a file was sent.
  if (documentRefusal(document) !== null) return undefined;
  if (isHeicDocument(document)) return namedMarker('image', name);
  return readFormatOf(file) !== null ? namedMarker('text', name) : undefined;
}

/** Downloads a file Telegram holds, by the path getFile gave; refuses to read more than `maxBytes`. */
export type FileFetcher = (filePath: string, maxBytes: number) => Promise<Uint8Array>;

/** A download that is larger than the limit of its kind. */
export class DownloadTooLarge extends Error {
  constructor() {
    super('file download over the size limit');
  }
}

/** How long a download may take. */
const DOWNLOAD_TIMEOUT_MS = 30_000;

/**
 * The download of a bot's files from the Telegram file server; nothing outside
 * it is ever requested (a redirect is an error). The body is read as a stream
 * and cancelled the moment it passes the limit.
 */
export function telegramFetcher(token: string): FileFetcher {
  return async (filePath, maxBytes) => {
    const response = await fetch(`https://api.telegram.org/file/bot${token}/${filePath}`, {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      redirect: 'error',
    });
    if (!response.ok) throw new Error(`file download failed with status ${response.status}`);
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel();
      throw new DownloadTooLarge();
    }
    if (response.body === null) throw new Error('file download has no body');
    const reader = response.body.getReader() as { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> };
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done || value === undefined) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new DownloadTooLarge();
      }
      chunks.push(value);
    }
    return new Uint8Array(Buffer.concat(chunks));
  };
}

export interface PrepareDeps {
  api: Pick<Api, 'getFile'>;
  fetchFile: FileFetcher;
  logger: Logger;
  pick: PickLine;
  /** Who asked: the reader serves people in turn. */
  person: number;
}

/** The file ready for the model, or the fixed line to send instead; no model call follows a line. */
export type Prepared = { file: AttachedFile; bytes: number } | { line: string; after?: string };

/** A fixed line to send instead of going on. */
export interface Refusal {
  line: string;
}

/** The fixed line for a file over its size limit, logged with the kind and size only. */
function tooBigLine(kind: FileClaim['kind'], bytes: number, deps: Pick<PrepareDeps, 'logger' | 'pick'>): Refusal {
  deps.logger.info({ event: 'file_refused', kind, reason: 'size', bytes }, 'file refused');
  return { line: line(({ image: 'imageTooBig', heic: 'fileTooBig', pdf: 'pdfTooBig', text: 'fileTooBig' } as const)[kind], deps.pick) };
}

/** The line for each reason a file is not read into text. */
const READ_REFUSAL_LINES = {
  type: 'fileUnsupported',
  old_office: 'fileOldOffice',
  apple: 'fileApple',
  macros: 'fileMacros',
  secret: 'fileSecret',
  broken: 'fileBroken',
  too_big: 'fileUnpacksTooBig',
  timeout: 'fileBusy',
  busy: 'fileBusy',
  empty: 'fileEmpty',
} as const satisfies Record<ReadRefusal, string>;

/** The refusal a file earns before any download: a name that is never read, or a declared size over its limit; null when it may be downloaded. */
export function precheck(candidate: Candidate, deps: Pick<PrepareDeps, 'logger' | 'pick'>): Refusal | null {
  if (candidate.kind === 'unsupported') {
    deps.logger.info({ event: 'file_refused', kind: 'text', reason: candidate.reason }, 'file refused');
    return { line: line(READ_REFUSAL_LINES[candidate.reason], deps.pick) };
  }
  // A GIF or sticker never refuses a turn: a picture that cannot be used is left out.
  if (isStill(candidate)) return null;
  return candidate.size !== undefined && candidate.size > maxFileBytes(candidate.kind) ? tooBigLine(candidate.kind, candidate.size, deps) : null;
}

/** The size of a file as it came, from what the model gets of it: the characters of a text. */
export function attachedBytes(file: AttachedFile): number {
  return file.kind === 'text' ? file.text.length : Buffer.byteLength(file.data, 'base64');
}

/** Bytes the files of a turn declare: Telegram's size when it gives one, zero otherwise. */
export function declaredBytes(candidates: readonly Candidate[]): number {
  return candidates.reduce((sum, candidate) => {
    if (isStill(candidate)) {
      const size = candidate.picture?.size ?? 0;
      // A picture over the image limit is never downloaded, so it takes no room.
      return sum + (size > MAX_IMAGE_BYTES ? 0 : size);
    }
    return sum + ('size' in candidate ? (candidate.size ?? 0) : 0);
  }, 0);
}

/** The refusal line when the bytes of one turn's files, declared or real, add up past the turn's limit; null otherwise. */
export function totalBytesRefusal(total: number, deps: Pick<PrepareDeps, 'logger' | 'pick'>): Refusal | null {
  if (total <= MAX_TURN_BYTES) return null;
  deps.logger.info({ event: 'file_refused', reason: 'turn_size', bytes: total }, 'file refused');
  return { line: line('filesTooBig', deps.pick) };
}

/**
 * A file's bytes, fetched only while every size Telegram reports and the length
 * itself stay within the limit: `over` is the size that broke it. A failed
 * download is logged.
 */
async function downloadWithin(fileId: string, limit: number, deps: PrepareDeps): Promise<{ bytes: Uint8Array } | { over: number } | { failed: true }> {
  let bytes: Uint8Array;
  try {
    const info = await deps.api.getFile(fileId);
    if (info.file_size !== undefined && info.file_size > limit) return { over: info.file_size };
    if (info.file_path === undefined) throw new Error('getFile returned no path');
    bytes = await deps.fetchFile(info.file_path, limit);
  } catch (error) {
    if (error instanceof DownloadTooLarge) return { over: limit + 1 };
    logError(deps.logger, error, 'file_download_failed');
    return { failed: true };
  }
  return bytes.byteLength > limit ? { over: bytes.byteLength } : { bytes };
}

/** What a file is taken for. A HEIC photo becomes an image once it is a JPEG. */
export type FileClaim = { kind: 'image'; mediaType: ImageType } | { kind: 'heic' } | { kind: 'pdf' } | { kind: 'text'; name: string };

/** Why a file is not accepted, with the figures that decided it. */
export interface FileRefusal {
  reason: ReadRefusal | 'size' | 'pages' | 'pages_unknown' | 'count';
  limit?: number;
  bytes?: number;
  /** Pages counted until the limit was passed; the file may have more. */
  pages?: number;
  /** Pixels of a picture that has too many. */
  pixels?: number;
}

/** A picture as the model takes it. `source` says what it was made from, when it did not come as it is. */
interface CheckedImage {
  kind: 'image';
  mediaType: ImageType;
  bytes: Uint8Array;
  source?: { format: string; pixels: number };
}

/** A file that passed the check: the picture, a PDF's pages, 0 when the count cannot be trusted, and the text read out of any other file. */
export type CheckedFile =
  | CheckedImage
  | { kind: 'pdf'; pages: number }
  | { kind: 'text'; format: string; text: string; truncated: boolean };

/** The size limit of one file of a kind, as it was sent. */
export const maxFileBytes = (kind: FileClaim['kind']): number => ({ image: MAX_IMAGE_BYTES, heic: MAX_HEIC_BYTES, pdf: MAX_PDF_BYTES, text: MAX_TEXT_FILE_BYTES })[kind];

/**
 * What a file without a declared kind is taken for, by its first bytes. A PDF may have other bytes before its mark, but
 * only a file named as one: a text that mentions the mark stays a text.
 */
export function claimOf(bytes: Uint8Array, name: string): FileClaim {
  const mediaType = imageTypeOf(bytes);
  if (mediaType !== null) return { kind: 'image', mediaType };
  if (isHeic(bytes)) return { kind: 'heic' };
  const isPdf = endingOf(name) === 'pdf' ? looksLikePdf(bytes) : Buffer.from(bytes.subarray(0, 5)).toString('latin1') === '%PDF-';
  return isPdf ? { kind: 'pdf' } : { kind: 'text', name };
}

/** Whether PDFs of these page counts may be asked about together in a tier; a count of 0 is unknown. */
export function pagesRefusal(counts: readonly number[], tier: 'exec' | 'member'): FileRefusal | null {
  if (tier === 'member' && counts.includes(0)) return { reason: 'pages_unknown' };
  const pages = counts.reduce((sum, count) => sum + count, 0);
  const limit = MAX_PDF_PAGES[tier];
  return pages > limit ? { reason: 'pages', limit, pages } : null;
}

/** The one check of a whole file, sent in Telegram or uploaded in the web chat. A file claimed as text is read here and a HEIC photo converted, as `read` says. */
export async function checkFile(claim: FileClaim, bytes: Uint8Array, tier: 'exec' | 'member', read: Pick<ReadOptions, 'person' | 'logger' | 'signal'>): Promise<CheckedFile | FileRefusal> {
  const size = bytes.byteLength;
  if (size === 0) return { reason: 'empty' };
  const limit = maxFileBytes(claim.kind);
  if (size > limit) return { reason: 'size', limit, bytes: size };
  if (claim.kind === 'image') return { kind: 'image', mediaType: claim.mediaType, bytes };
  if (claim.kind !== 'pdf') {
    const result = await readFileText({ bytes, name: claim.kind === 'text' ? claim.name : '' }, read);
    if (!result.ok) return { reason: result.reason, bytes: size, ...(result.pixels === undefined ? {} : { pixels: result.pixels }) };
    if ('jpeg' in result) return { kind: 'image', mediaType: 'image/jpeg', bytes: result.jpeg, source: { format: result.format, pixels: result.pixels } };
    return { kind: 'text', format: result.format, text: result.text, truncated: result.truncated };
  }
  if (!looksLikePdf(bytes)) return { reason: 'type' };
  const pages = countPdfPages(bytes, MAX_PDF_PAGES[tier]);
  const refused = pagesRefusal([pages], tier);
  return refused === null ? { kind: 'pdf', pages } : { ...refused, bytes: size };
}

/**
 * A file uploaded in the web chat, checked. `name` is cleaned and cut, '' when the page sent none. Of a file read into
 * text only the text is kept, and the file itself for somebody who may send it with a question.
 */
export type UploadedFile = { name: string } & (CheckedImage | (Extract<CheckedFile, { kind: 'pdf' }> & { bytes: Uint8Array }) | (Extract<CheckedFile, { kind: 'text' }> & { bytes?: Uint8Array }));

export function uploadedFile(checked: CheckedFile, name: string, bytes: Buffer | null): UploadedFile {
  if (checked.kind === 'image') return { ...checked, name };
  if (checked.kind === 'pdf') return { ...checked, name, bytes: bytes! };
  return { ...checked, name, ...(bytes === null ? {} : { bytes }) };
}

/** Base64 of bytes, read where they are. */
const base64 = (bytes: Uint8Array): string => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');

/** An uploaded file as the model takes it: a second copy, a third larger, so it is made only for the model call. */
export function attachUpload(file: UploadedFile): AttachedFile {
  if (file.kind === 'text') return { kind: 'text', name: fileLabel(file.name), format: file.format, text: file.text, truncated: file.truncated };
  const data = base64(file.bytes);
  return file.kind === 'image' ? { kind: 'image', mediaType: file.mediaType, data } : { kind: 'pdf', pages: file.pages, data };
}

/** What chat memory keeps of an uploaded file: the placeholder a Telegram file of its kind and name gets. */
export function uploadMarker(file: UploadedFile): string {
  if (file.kind === 'image' && file.name === '') return PHOTO_MARKER;
  return namedMarker(file.kind, file.name || 'file');
}

/** What the model is told about uploaded GIFs, of which it sees one frame only, as about a GIF sent in Telegram. */
export function uploadNotes(files: readonly UploadedFile[]): string[] {
  return files.flatMap((file) => (file.kind === 'image' && file.mediaType === 'image/gif' ? [stillNote({ kind: 'gif', picture: undefined }, true)] : []));
}

/**
 * Checks the limits, downloads the file and checks them again on the real
 * bytes. Logs carry the kind, size, pages, format, pixels and characters only, never a name or a caption.
 */
export async function prepareFile(candidate: Exclude<Candidate, Still>, tier: 'exec' | 'member', deps: PrepareDeps): Promise<Prepared> {
  const { logger, pick } = deps;
  const refused = precheck(candidate, deps);
  if (refused !== null) return refused;
  // The precheck refuses an unsupported file; this narrows the type for the rest.
  if (candidate.kind === 'unsupported') throw new Error('unsupported file reached download');

  const download = await downloadWithin(candidate.fileId, maxFileBytes(candidate.kind), deps);
  if ('over' in download) return tooBigLine(candidate.kind, download.over, deps);
  if ('failed' in download) return { line: line('fileFailed', pick), ...afterChange('fileFailed') };
  const { bytes } = download;
  const size = bytes.byteLength;
  // An image or a PDF sent under another MIME type is taken as what it is, and so is a HEIC photo named as another image.
  const isMislabelled = candidate.kind === 'image' && isHeic(bytes);
  const claim: FileClaim = candidate.kind === 'text' ? claimOf(bytes, candidate.name) : isMislabelled ? { kind: 'heic' } : candidate;
  const checked = await checkFile(claim, bytes, tier, deps);
  if ('reason' in checked) {
    if (size === 0) {
      logger.info({ event: 'file_refused', kind: claim.kind, reason: 'empty', bytes: 0 }, 'file refused');
      return { line: line('fileFailed', pick), ...afterChange('fileFailed') };
    }
    switch (checked.reason) {
      case 'size':
        return tooBigLine(claim.kind, size, deps);
      case 'pages_unknown':
        logger.info({ event: 'file_refused', kind: 'pdf', reason: 'pages_unknown', bytes: size }, 'file refused');
        return { line: line('pdfPagesUnknown', pick) };
      case 'pages':
        logger.info({ event: 'file_refused', kind: 'pdf', reason: 'pages', bytes: size, pages: checked.pages }, 'file refused');
        return { line: pdfTooLongLine(MAX_PDF_PAGES[tier]) };
      case 'count':
        throw new Error('the check of one file counted files');
      default:
        logger.info({ event: 'file_refused', kind: claim.kind, reason: checked.reason, bytes: size, ...(checked.pixels === undefined ? {} : { pixels: checked.pixels }) }, 'file refused');
        return { line: line(READ_REFUSAL_LINES[checked.reason], pick), ...afterChange(READ_REFUSAL_LINES[checked.reason]) };
    }
  }
  if (checked.kind === 'text') {
    const { format, text, truncated } = checked;
    logger.info({ event: 'file_read', kind: 'text', format, bytes: size, characters: text.length, truncated }, 'file read');
    const name = candidate.kind === 'text' ? fileLabel(candidate.name) : '';
    return { file: { kind: 'text', name, format, text, truncated }, bytes: size };
  }
  if (checked.kind === 'image') {
    logger.info({ event: 'file_read', kind: 'image', bytes: size, ...checked.source }, 'file read');
    return { file: { kind: 'image', mediaType: checked.mediaType, data: base64(checked.bytes) }, bytes: checked.bytes.byteLength };
  }
  logger.info({ event: 'file_read', kind: 'pdf', bytes: size, pages: checked.pages }, 'file read');
  return { file: { kind: 'pdf', data: base64(bytes), pages: checked.pages }, bytes: size };
}

/**
 * The still picture of a GIF or sticker, under the image limit, its type read
 * from the bytes. Null when there is none that can be used: the turn goes on
 * without it.
 */
export async function prepareStill(still: Still, deps: PrepareDeps): Promise<{ file: AttachedFile; bytes: number } | null> {
  const { logger } = deps;
  const { kind, picture } = still;
  if (picture === undefined) return null;
  const refused = (reason: 'size' | 'format', bytes: number): null => {
    logger.info({ event: 'file_refused', kind, reason, bytes }, 'file refused');
    return null;
  };
  if (picture.size !== undefined && picture.size > MAX_IMAGE_BYTES) return refused('size', picture.size);

  const download = await downloadWithin(picture.fileId, MAX_IMAGE_BYTES, deps);
  if ('over' in download) return refused('size', download.over);
  if ('failed' in download) return null;
  const { bytes } = download;
  // A wrong media type makes the model API refuse the whole turn.
  const mediaType = imageTypeOf(bytes);
  if (mediaType === null) return refused('format', bytes.byteLength);
  logger.info({ event: 'file_read', kind, bytes: bytes.byteLength }, 'file read');
  return { file: { kind: 'image', mediaType, data: Buffer.from(bytes).toString('base64') }, bytes: bytes.byteLength };
}

/** What the model is told about a GIF or sticker: `seen` when its picture is attached. */
export function stillNote(still: Still, seen: boolean): string {
  const source = still.replied === true ? 'Replied-to or forwarded message: ' : '';
  if (still.kind === 'gif') {
    return source + (seen
      ? 'A GIF was sent. The attached image is one still frame of it; the movement was not seen, so say nothing about what moves or happens in it.'
      : 'A GIF was sent. No picture of it is available, so what it shows is unknown.');
  }
  const sticker = still.emoji === undefined ? 'A sticker' : `A sticker ${still.emoji}`;
  return source + (seen ? `${sticker} was sent. The attached image is a still picture of it.` : `${sticker} was sent.`);
}

/** What the model is told about files of which it has only the first part, one line each. A file is named by its place among the attached ones: its name is free text and stays in the title of its block. */
export function cutNotes(files: readonly AttachedFile[]): string[] {
  return files.flatMap((file, at) =>
    file.kind === 'text' && file.truncated
      ? [`Only the first part of attached file ${at + 1} (${file.format}) was read, the rest was too long. Say so, and draw no count or conclusion over the whole file from it.`]
      : [],
  );
}

/** What the model is told when files were left out, so it never answers as if it read them all. */
export function leftOutLine(count: number): string {
  const [files, them] = count === 1 ? ['file was', 'it'] : ['files were', 'them'];
  return `${count} ${files} left out of this request (too big, too long or unreadable). Say so if the question is about ${them}.`;
}
