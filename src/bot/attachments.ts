import type { Api } from 'grammy';
import type { Message } from 'grammy/types';
import { line, pdfTooLongLine } from '../copy';
import {
  countPdfPages,
  isImageType,
  looksLikePdf,
  MAX_IMAGE_BYTES,
  MAX_PDF_BYTES,
  MAX_PDF_PAGES,
  type AttachedFile,
  type ImageType,
} from '../model/files';
import { logError, type Logger } from '../logger';
import type { Pick as PickLine } from '../text';

/** The parts of a message that can carry a file. */
type FileBearer = Partial<Pick<Message, 'photo' | 'document'>>;

/** A file a message carries, before it is downloaded. `size` is Telegram's own figure, when it gives one. */
export type Candidate =
  | { kind: 'image'; fileId: string; size: number | undefined; mediaType: ImageType }
  | { kind: 'pdf'; fileId: string; size: number | undefined }
  | { kind: 'unsupported' };

/**
 * The file of a message: the largest photo size within the image limit (the
 * smallest one when none fits, so the limit refuses it), an image or PDF
 * document, or an unsupported document. Null for a message with no file.
 */
export function candidateOf(message: FileBearer): Candidate | null {
  const photo = message.photo;
  if (photo !== undefined && photo.length > 0) {
    const bySize = [...photo].sort((a, b) => a.width * a.height - b.width * b.height);
    const fitting = bySize.filter((size) => (size.file_size ?? 0) <= MAX_IMAGE_BYTES);
    const chosen = fitting.at(-1) ?? bySize[0]!;
    return { kind: 'image', fileId: chosen.file_id, size: chosen.file_size, mediaType: 'image/jpeg' };
  }
  const document = message.document;
  if (document === undefined) return null;
  if (isImageType(document.mime_type)) return { kind: 'image', fileId: document.file_id, size: document.file_size, mediaType: document.mime_type };
  if (document.mime_type === 'application/pdf') return { kind: 'pdf', fileId: document.file_id, size: document.file_size };
  return { kind: 'unsupported' };
}

/** Whether a message carries a photo or a document, so its caption is the question. */
export function carriesFile(message: FileBearer): boolean {
  return (message.photo !== undefined && message.photo.length > 0) || message.document !== undefined;
}

/**
 * The file to answer with: the one in the message itself, else the one in the
 * message it replies to. Only the message's own unsupported document counts as
 * unsupported; one in the replied-to message is left alone.
 */
export function requestCandidate(message: Message): Candidate | null {
  const own = candidateOf(message);
  if (own !== null) return own;
  const replied = message.reply_to_message === undefined ? null : candidateOf(message.reply_to_message);
  return replied?.kind === 'unsupported' ? null : replied;
}

/**
 * What chat memory keeps of a message: its text or caption plus a marker for a
 * photo, an image or a PDF, never the file. Undefined when there is nothing to keep.
 */
export function memoryText(message: Message): string | undefined {
  if (message.text !== undefined) return message.text;
  const marker = markerOf(message);
  if (marker === undefined) return message.caption;
  return message.caption === undefined || message.caption === '' ? marker : `${message.caption}\n${marker}`;
}

function markerOf(message: Message): string | undefined {
  if (message.photo !== undefined && message.photo.length > 0) return '[photo]';
  const document = message.document;
  if (document === undefined) return undefined;
  const name = document.file_name ?? 'file';
  if (document.mime_type === 'application/pdf') return `[PDF: ${name}]`;
  if (isImageType(document.mime_type)) return `[image: ${name}]`;
  return undefined;
}

/** Downloads a file Telegram holds, by the path getFile gave. */
export type FileFetcher = (filePath: string) => Promise<Uint8Array>;

/** How long a download may take. */
const DOWNLOAD_TIMEOUT_MS = 30_000;

/** The download of a bot's files from the Telegram file server; nothing outside it is ever requested. */
export function telegramFetcher(token: string): FileFetcher {
  return async (filePath) => {
    const response = await fetch(`https://api.telegram.org/file/bot${token}/${filePath}`, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`file download failed with status ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  };
}

export interface PrepareDeps {
  api: Pick<Api, 'getFile'>;
  fetchFile: FileFetcher;
  logger: Logger;
  pick: PickLine;
}

/** The file ready for the model, or the fixed line to send instead; no model call follows a line. */
export type Prepared = { file: AttachedFile } | { line: string };

/**
 * Checks the limits, downloads the file and checks them again on the real
 * bytes. Logs carry the kind, size and pages only, never a name or a caption.
 */
export async function prepareFile(candidate: Candidate, tier: 'exec' | 'member', deps: PrepareDeps): Promise<Prepared> {
  const { logger, pick } = deps;
  if (candidate.kind === 'unsupported') return { line: line('fileUnsupported', pick) };
  const limit = candidate.kind === 'image' ? MAX_IMAGE_BYTES : MAX_PDF_BYTES;
  const tooBig = (bytes: number): Prepared => {
    logger.info({ event: 'file_refused', kind: candidate.kind, reason: 'size', bytes }, 'file refused');
    return { line: line(candidate.kind === 'image' ? 'imageTooBig' : 'pdfTooBig', pick) };
  };
  if (candidate.size !== undefined && candidate.size > limit) return tooBig(candidate.size);

  let bytes: Uint8Array;
  try {
    const info = await deps.api.getFile(candidate.fileId);
    if (info.file_size !== undefined && info.file_size > limit) return tooBig(info.file_size);
    if (info.file_path === undefined) throw new Error('getFile returned no path');
    bytes = await deps.fetchFile(info.file_path);
  } catch (error) {
    logError(logger, error, 'file_download_failed');
    return { line: line('fileFailed', pick) };
  }
  if (bytes.byteLength > limit) return tooBig(bytes.byteLength);
  if (bytes.byteLength === 0) return { line: line('fileFailed', pick) };

  if (candidate.kind === 'image') {
    logger.info({ event: 'file_read', kind: 'image', bytes: bytes.byteLength }, 'file read');
    return { file: { kind: 'image', mediaType: candidate.mediaType, data: Buffer.from(bytes).toString('base64') } };
  }
  if (!looksLikePdf(bytes)) return { line: line('fileUnsupported', pick) };
  const pages = countPdfPages(bytes);
  const maxPages = MAX_PDF_PAGES[tier];
  if (pages > maxPages) {
    logger.info({ event: 'file_refused', kind: 'pdf', reason: 'pages', bytes: bytes.byteLength, pages }, 'file refused');
    return { line: pdfTooLongLine(maxPages) };
  }
  logger.info({ event: 'file_read', kind: 'pdf', bytes: bytes.byteLength, pages }, 'file read');
  return { file: { kind: 'pdf', data: Buffer.from(bytes).toString('base64') } };
}
