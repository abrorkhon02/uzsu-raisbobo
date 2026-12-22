import type Anthropic from '@anthropic-ai/sdk';

// Files a person sends with a question: a photo, an image, a PDF, or a file
// read into text, handed to the model as a content block. Nothing is stored;
// the bytes and the text live only for the model call.

export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** Size of a HEIC photo as it was sent, before it is converted. */
export const MAX_HEIC_BYTES = 20 * 1024 * 1024;
export const MAX_PDF_BYTES = 20 * 1024 * 1024;
/** Size of a file that is read into text, before it is read. */
export const MAX_TEXT_FILE_BYTES = 20 * 1024 * 1024;
/** Most characters the text files of one turn may add up to. */
export const MAX_TURN_TEXT_CHARS = 100_000;
/**
 * Most bytes the files of one turn may add up to, declared before the downloads and real after them. Files go to the
 * model inline as base64 (about +33%) and the Claude API refuses requests over 32 MB, so 20 MiB leaves room for the
 * prompt, history and tool rounds.
 */
export const MAX_TURN_BYTES = 20 * 1024 * 1024;
/** Pages of one PDF, by tier. */
export const MAX_PDF_PAGES = { exec: 30, member: 30 } as const;

/** The question asked when a file arrives without text; the prompt tells the model to answer in the asker's language. */
export const FILE_QUESTION = 'What is this?';

/** A file ready for the model: base64 bytes or text, and what they are. */
export type AttachedFile =
  | { kind: 'image'; mediaType: ImageType; data: string }
  /** `pages` is 0 when the count could not be trusted. */
  | { kind: 'pdf'; data: string; pages: number }
  /** `name` is one short clean line, '' when the file has none; `truncated` when only the first part of the text is here. */
  | { kind: 'text'; name: string; format: string; text: string; truncated: boolean };

export function isImageType(mime: string | undefined): mime is ImageType {
  return mime !== undefined && (IMAGE_TYPES as readonly string[]).includes(mime);
}

/** The image type the first bytes show, or null when they show none the model reads. */
export function imageTypeOf(bytes: Uint8Array): ImageType | null {
  const head = Buffer.from(bytes.subarray(0, 12)).toString('latin1');
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (head.startsWith('GIF87a') || head.startsWith('GIF89a')) return 'image/gif';
  if (head.startsWith('RIFF') && head.slice(8) === 'WEBP') return 'image/webp';
  return null;
}

/** The content block of a file. */
export function fileBlock(file: AttachedFile): Anthropic.ImageBlockParam | Anthropic.DocumentBlockParam {
  switch (file.kind) {
    case 'image':
      return { type: 'image', source: { type: 'base64', media_type: file.mediaType, data: file.data } };
    case 'pdf':
      return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: file.data } };
    case 'text':
      return {
        type: 'document',
        source: { type: 'text', media_type: 'text/plain', data: file.text },
        title: file.name === '' ? file.format : `${file.name} (${file.format})`,
      };
  }
}

/**
 * The files of one turn with their texts cut to MAX_TURN_TEXT_CHARS together, in the order given. The asker's own files
 * get room first, then replied-to or forwarded ones, each group in order. A text that does not fit whole ends at the
 * last line end within the room left and counts as truncated; null stands for a file with nothing left.
 */
export function fitTexts<T extends { file?: AttachedFile; replied?: boolean }>(entries: readonly T[]): (T | null)[] {
  let room = MAX_TURN_TEXT_CHARS;
  const fit = (entry: T): T | null => {
    const { file } = entry;
    if (file?.kind !== 'text') return entry;
    if (file.text.length <= room) {
      room -= file.text.length;
      return entry;
    }
    const text = file.text.slice(0, Math.max(0, file.text.lastIndexOf('\n', room)));
    if (text.trim() === '') return null;
    room -= text.length;
    return { ...entry, file: { ...file, text, truncated: true } };
  };
  const own = entries.map((entry) => (entry.replied === true ? null : fit(entry)));
  return entries.map((entry, at) => (entry.replied === true ? fit(entry) : own[at]!));
}

/**
 * Pages of a PDF, 0 when the count cannot be trusted. A PDF with compressed
 * object streams (/ObjStm) hides page objects, so no count is trusted there.
 * Otherwise the larger of the largest /Count of a /Type /Pages object and the
 * number of /Type /Page objects, so neither a stale page tree nor a short tally
 * understates the PDF. Counting stops past `limit`: a result over it means only that the PDF has more pages than that.
 * A /Count that is not a safe integer is no count, so the answer is 0.
 */
export function countPdfPages(bytes: Uint8Array, limit: number): number {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
  if (/\/ObjStm/.test(text)) return 0;
  let counted = 0;
  let from = 0;
  for (const end of text.matchAll(/\bendobj\b|$/g)) {
    const object = text.slice(from, end.index);
    from = end.index + end[0].length;
    if (!/\/Type\s*\/Pages(?![A-Za-z])/.test(object)) continue;
    const count = /\/Count\s+(\d+)/.exec(object);
    if (count === null) continue;
    const pages = Number(count[1]);
    if (!Number.isSafeInteger(pages)) return 0;
    counted = Math.max(counted, pages);
    if (counted > limit) return counted;
  }
  const page = /\/Type\s*\/Page(?![A-Za-z])/g;
  let tally = 0;
  while (tally <= limit && page.test(text)) tally += 1;
  return Math.max(counted, tally);
}

/** Whether the bytes start like a PDF. */
export function looksLikePdf(bytes: Uint8Array): boolean {
  return Buffer.from(bytes.subarray(0, 1024)).toString('latin1').includes('%PDF-');
}

/** Upper bound of the input tokens of one image, whatever its size (the API scales it down). */
export const IMAGE_TOKEN_BOUND = 6000;
/** Upper bound of the input tokens of one PDF page: its text plus its rendered image. */
export const PDF_PAGE_TOKEN_BOUND = 6000;
/** Most pages the API reads from one PDF. */
export const PDF_API_PAGES = 100;

/**
 * Input tokens a file is priced at by the spend guard. The base64
 * text is not counted as tokens: an image costs by its pixels and a PDF by
 * its pages, with an unknown page count (0) priced as the API maximum. A text
 * file is priced at one token a character, more than ordinary text takes.
 */
export function fileTokenBound(file: AttachedFile): number {
  if (file.kind === 'image') return IMAGE_TOKEN_BOUND;
  if (file.kind === 'text') return file.text.length;
  return Math.min(file.pages > 0 ? file.pages : PDF_API_PAGES, PDF_API_PAGES) * PDF_PAGE_TOKEN_BOUND;
}
