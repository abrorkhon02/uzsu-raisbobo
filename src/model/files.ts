import type Anthropic from '@anthropic-ai/sdk';

// Files a person sends with a question: one photo, image or PDF, handed to
// the model as a content block. Nothing is stored; the bytes live only for
// the model call.

export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_PDF_BYTES = 20 * 1024 * 1024;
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

/** A file ready for the model: base64 bytes and what they are. */
export type AttachedFile =
  | { kind: 'image'; mediaType: ImageType; data: string }
  /** `pages` is 0 when the count could not be trusted. */
  | { kind: 'pdf'; data: string; pages: number };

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
  return file.kind === 'image'
    ? { type: 'image', source: { type: 'base64', media_type: file.mediaType, data: file.data } }
    : { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: file.data } };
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
 * Input tokens a file can cost, as a bound for the spend guard. The base64
 * text is not counted as tokens: an image costs by its pixels and a PDF by
 * its pages, with an unknown page count (0) priced as the API maximum.
 */
export function fileTokenBound(file: AttachedFile): number {
  if (file.kind === 'image') return IMAGE_TOKEN_BOUND;
  return Math.min(file.pages > 0 ? file.pages : PDF_API_PAGES, PDF_API_PAGES) * PDF_PAGE_TOKEN_BOUND;
}
