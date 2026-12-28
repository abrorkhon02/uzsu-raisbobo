// Files in the chat: the limits the page knows before asking the server, the record of one chosen file, the tray chip
// and bubble tiles it is drawn as, and the one upload request. Names reach the page through the mount, as text only.

import { el, icon } from './common.js?v=4c34d4c7f64a';

/** The server's limits (src/model/files.ts, BURST_MAX_FILES), checked here first so a refused file is never sent. */
export const MAX_FILES = 5;
const MB = 1024 * 1024;
export const MAX_IMAGE_BYTES = 5 * MB;
export const MAX_PDF_BYTES = 20 * MB;
export const MAX_TOGETHER_BYTES = 20 * MB;

const IMAGE_TYPES = new Map([['image/png', 'PNG'], ['image/jpeg', 'JPEG'], ['image/gif', 'GIF'], ['image/webp', 'WebP']]);
const IMAGE_NAME = /\.(png|jpe?g|gif|webp)$/i;
/** Photos of an iPhone. The server turns them into JPEG, so they may be as large as a document. */
const HEIC_TYPE = /^image\/hei[cf]$/i;
const HEIC_NAME = /\.hei[cf]$/i;
const PDF_NAME = /\.pdf$/i;
/** The kinds the server reads into text, by ending (src/files/names.ts): a browser gives many of them no type or an odd one. */
export const TEXT_FORMATS = new Map([
  ...['xlsx', 'docx', 'pptx', 'ods', 'odt', 'odp', 'csv', 'tsv', 'txt', 'md', 'log', 'json', 'xml', 'yaml', 'ics', 'vcf', 'html', 'rtf', 'eml'].map((ending) => [ending, ending.toUpperCase()]),
  ['xltx', 'XLSX'],
  ['dotx', 'DOCX'],
  ['potx', 'PPTX'],
  ['ppsx', 'PPTX'],
  ['yml', 'YAML'],
  ['htm', 'HTML'],
]);
/** The names the server never reads (src/files/names.ts), so such a file stays on the device. Programs need no line: their endings are no kind that is read. */
const REFUSED_NAMES = [
  ['secret', /^\.env(?:$|\.)|^id_(?:rsa|dsa|ecdsa|ed25519)(?:$|\.)|\.(?:env|pem|key|ppk|p12|pfx|jks|keystore)$/i],
  ['old_office', /\.(?:doc|dot|xls|xlt|ppt|pot|pps)$/i],
  ['macros', /\.(?:xlsm|xlsb|xltm|xlam|docm|dotm|pptm|potm|ppsm|ppam)$/i],
  ['apple', /\.(?:pages|numbers)$/i],
  ['archive', /\.(?:zip|rar|7z|tar|gz|tgz|bz2|xz|zst|iso|dmg|jar)$/i],
];
/** The name a browser gives a pasted picture, which says nothing about it. */
const PASTED_NAME = /^image\.(png|jpe?g|gif|webp|hei[cf])$/i;
/** The format of a photo that not every browser can draw. */
export const HEIC = 'HEIC';
const RING_LENGTH = 2 * Math.PI * 16;

/** The ending of a name in lower case, '' without one; a name cut by the server has none. */
const endingOf = (name) => /\.([a-z0-9]{1,8})\s*$/i.exec(name)?.[1].toLowerCase() ?? '';

/** Why a file of this name is never read, null when only its content can tell. Keynote and key files share an ending, which the type tells apart. */
function refusedName({ name, type }) {
  if (/\.key\s*$/i.test(name) && /keynote/i.test(type)) return 'apple';
  return REFUSED_NAMES.find(([, pattern]) => pattern.test(name.trim()))?.[0] ?? null;
}

/** By the type or the ending: many browsers give a HEIC photo no type. */
const isHeic = (file) => !IMAGE_TYPES.has(file.type) && (HEIC_TYPE.test(file.type) || HEIC_NAME.test(file.name));

/** 'image', 'pdf', 'text' or null, by the declared type, then the ending of a HEIC photo or a kind read into text, then, without a type, the name; the server decides by the bytes. */
function kindOf(file) {
  if (IMAGE_TYPES.has(file.type) || isHeic(file)) return 'image';
  if (file.type === 'application/pdf') return 'pdf';
  if (TEXT_FORMATS.has(endingOf(file.name))) return 'text';
  if (file.type !== '') return null;
  if (IMAGE_NAME.test(file.name)) return 'image';
  return PDF_NAME.test(file.name) ? 'pdf' : null;
}

function formatOf(file, kind) {
  if (kind === 'pdf') return 'PDF';
  if (kind === 'text') return TEXT_FORMATS.get(endingOf(file.name));
  if (isHeic(file)) return HEIC;
  return IMAGE_TYPES.get(file.type) ?? (IMAGE_NAME.exec(file.name)?.[1]?.toUpperCase() ?? 'Image');
}

/** One decimal of megabytes, or whole kilobytes under a tenth of one; `up` keeps a size over a limit from reading as it. */
export function sizeText(bytes, up = false) {
  if (bytes < MB / 10) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const tenths = (bytes / MB) * 10;
  return `${(up ? Math.ceil(tenths) : Math.round(tenths)) / 10} MB`;
}

/** A version 4 UUID, which the server asks for; older webviews have no `randomUUID`. */
export function uuid() {
  if (typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The record of one chosen file; `status` is up, ready, error or gone, and only the chat changes it. */
export function fileRecord(file, key, pasted) {
  const kind = kindOf(file);
  const unnamed = pasted && (PASTED_NAME.test(file.name) || (file.name === '' && kind === 'image'));
  return {
    key,
    // The page names the file for the server, so it can give up an upload whose answer never came.
    fileId: uuid(),
    // A pasted picture is stored as a photo without a name.
    name: unnamed ? 'Pasted image' : file.name || 'File',
    sendName: unnamed ? '' : file.name,
    kind: kind ?? 'other',
    refused: refusedName(file),
    format: kind === null ? '' : formatOf(file, kind),
    size: file.size,
    blob: file,
    status: 'up',
    progress: 0,
  };
}

/** Why the page will not take this file next to `held`, in the server's shape of a refusal; null when it may go up. */
export function refusalOf(record, held) {
  const { kind, format, size, refused } = record;
  if (refused !== null) return { reason: refused };
  if (size === 0) return { reason: 'empty' };
  if (kind === 'other') return { reason: 'type' };
  const limit = kind === 'image' && format !== HEIC ? MAX_IMAGE_BYTES : MAX_PDF_BYTES;
  if (size > limit) return { reason: 'size', limit, bytes: size };
  if (held.length >= MAX_FILES) return { reason: 'count', limit: MAX_FILES };
  const together = held.reduce((sum, item) => sum + item.size, size);
  return together > MAX_TOGETHER_BYTES ? { reason: 'size', limit: MAX_TOGETHER_BYTES, bytes: together } : null;
}

/** Whether a file of the tray goes with the next question: one still going up or waiting, not a refused one. */
export const goesAlong = (file) => file.status === 'up' || file.status === 'ready';

export const UPLOAD_FAILED_LINE = 'Couldn’t upload';

const REFUSAL_LINES = new Map([
  ['type', 'Can’t read this kind of file'],
  ['old_office', 'Old or locked. Save as a PDF'],
  ['apple', 'Export it as a PDF'],
  ['macros', 'Has macros. Save as a PDF'],
  ['secret', 'Key files are never read'],
  ['archive', 'Can’t open archives'],
  ['broken', 'Damaged. Save it again'],
  ['too_big', 'Too big once unpacked'],
  ['timeout', 'Couldn’t read it. Try again'],
  ['busy', 'Couldn’t read it. Try again'],
  ['pages_unknown', 'Page count unreadable'],
  ['count', `Up to ${MAX_FILES} files at once`],
]);

/** The line of an error row. `pages` is where counting stopped, so the page limit is named rather than a count. */
export function refusalLine(refusal, size) {
  const { reason, limit, bytes } = refusal;
  if (reason === 'size' && Number.isFinite(limit) && Number.isFinite(bytes)) return `${sizeText(bytes, true)}${bytes > size ? ' together' : ''} · limit ${sizeText(limit)}`;
  if (reason === 'pages' && Number.isFinite(limit)) return `More than ${limit} pages`;
  // The server names the size of a file that has bytes and no text.
  if (reason === 'empty') return bytes > 0 ? 'No text in it' : 'Empty file';
  return REFUSAL_LINES.get(reason) ?? UPLOAD_FAILED_LINE;
}

/** The line of an upload the server did not take; an answer that is not JSON has no reason to read. */
export function uploadLine(status, body, size) {
  if (status === 422 && body?.state === 'file_refused') return refusalLine(body, size);
  if (status === 429 && body !== null) return 'Too many uploads. Try again later';
  if (status === 503 && body !== null) return 'No room right now. Try again soon';
  return UPLOAD_FAILED_LINE;
}

/** One line per file of a stored question, as the server writes them (uploadMarker and memoryText). */
const MARKER = /^\[(?:(PDF|image|file): (.+)|photo)\]$/;

function storedFile(line) {
  const match = MARKER.exec(line);
  if (match === null) return null;
  if (match[1] === 'file') {
    const ending = endingOf(match[2]);
    return { kind: 'text', name: match[2], format: TEXT_FORMATS.get(ending) ?? (ending.toUpperCase() || 'File'), status: 'stored' };
  }
  return match[1] === 'PDF' ? { kind: 'pdf', name: match[2], format: 'PDF', status: 'stored' } : { kind: 'image', name: match[2] ?? 'Photo', format: 'Image', status: 'stored' };
}

/**
 * The files a stored question names and the rest of it. The web chat writes their lines in front of the text, the
 * private chat after the caption; a look-alike between other lines stays text.
 */
export function splitStored(markdown) {
  const lines = markdown.split('\n');
  const front = [];
  const back = [];
  let file;
  while (front.length < MAX_FILES && lines.length > 0 && (file = storedFile(lines[0])) !== null) {
    front.push(file);
    lines.shift();
  }
  while (front.length + back.length < MAX_FILES && lines.length > 0 && (file = storedFile(lines.at(-1))) !== null) {
    back.unshift(file);
    lines.pop();
  }
  return { files: [...front, ...back], text: lines.join('\n') };
}

/** "PDF · 3.4 MB · 12 pages", with the upload's percentage in place of the pages while a sent bubble waits for it. */
export function metaLine(file, uploading) {
  const parts = [file.format];
  if (file.size !== undefined) parts.push(sizeText(file.size));
  if (uploading && file.status === 'up') parts.push(`Uploading ${percentOf(file)}%`);
  else if (file.pages !== undefined) parts.push(file.pages === 1 ? '1 page' : `${file.pages} pages`);
  return parts.join(' · ');
}

/** Whole percent of the bytes sent; 100 is kept for the server's answer. */
const percentOf = (file) => Math.min(99, Math.floor(file.progress * 100));

const circle = (cls) => ({ tag: 'circle', attrs: { class: cls, cx: '20', cy: '20', r: '16', fill: 'none', 'stroke-width': '3', ...(cls === 'rv' ? { 'stroke-linecap': 'round' } : {}) } });

/** The ring with its cancel cross, and the progress bar a screen reader meets beside it. */
function ring(file) {
  return [
    el('span', { class: 'vh', role: 'progressbar', 'aria-label': `Uploading ${file.name}` }),
    el(
      'button',
      { class: 'tile up', type: 'button', 'data-action': 'file-cancel', 'data-id': file.key, 'aria-label': `Cancel upload of ${file.name}` },
      { tag: 'svg', attrs: { class: 'ring', width: '40', height: '40', viewBox: '0 0 40 40', 'aria-hidden': 'true' }, children: [circle('rt'), circle('rv')] },
      el('span', { class: 'tx' }, icon('close', 16, '2')),
    ),
  ];
}

const kindTile = (file) => el('span', { class: 'tile', 'aria-hidden': 'true' }, icon(file.kind === 'image' ? 'photo' : 'file'));

const names = (file) => el('span', { class: 'file-t' }, el('span', { class: 'file-n' }, file.name), el('span', { class: 'file-m' }, metaLine(file, false)));

const thumb = (file) => el('img', { class: 'thumb', src: file.url, alt: '' });

/** A picture the page holds opens in full on a tap. */
const openable = (file, image) => el('button', { class: 'seepic', type: 'button', 'data-action': 'photo-open', 'data-id': file.key, 'aria-label': `Open ${file.name}` }, image);

const removeButton = (file) => el('button', { class: 'rm', type: 'button', 'data-action': 'file-remove', 'data-id': file.key, 'aria-label': `Remove ${file.name}` }, icon('close', 12, '2.5'));

/** A chip of the composer's tray: a file going up or waiting for its question, or why one was not taken. */
export function trayItem(file) {
  if (file.status === 'error') {
    return el(
      'span',
      { class: file.allow === true ? 'pend err wide' : 'pend err', role: 'listitem', 'data-id': file.key },
      el('span', { class: 'tile err', 'aria-hidden': 'true' }, icon('alert')),
      el('span', { class: 'file-t' }, el('span', { class: 'file-n' }, file.name), el('span', { class: 'file-m' }, file.error)),
      ...(file.allow === true ? [el('button', { class: 'allow', type: 'button', 'data-action': 'mic-allow', 'aria-label': 'Allow microphone' }, 'Allow')] : []),
      removeButton(file),
    );
  }
  const up = file.status === 'up';
  const picture = file.url !== undefined;
  let lead;
  if (picture) lead = el('span', { class: 'thumbw' }, openable(file, thumb(file)), ...(up ? ring(file) : []));
  else lead = up ? el('span', { class: 'ringw' }, ...ring(file)) : kindTile(file);
  return el('span', { class: picture ? 'pend pic' : 'pend', role: 'listitem', 'data-id': file.key }, lead, names(file), ...(up ? [] : [removeButton(file)]));
}

/** The files of a sent question: pictures the page still holds, and a tile for any other file or one of which only the name is left. */
export function bubbleFiles(files) {
  const nodes = [];
  let pictures = [];
  const flush = () => {
    if (pictures.length > 0) nodes.push(pictures.length === 1 ? pictures[0] : el('div', { class: 'photos' }, ...pictures));
    pictures = [];
  };
  for (const file of files) {
    const up = file.status === 'up';
    if (file.url !== undefined) {
      const image = el('img', { class: 'shot', src: file.url, alt: file.name });
      pictures.push(el('div', { class: 'photo fx', ...(up ? { 'data-id': file.key } : {}) }, openable(file, image), ...(up ? ring(file) : [])));
      continue;
    }
    flush();
    const lead = up ? el('span', { class: 'ringw' }, ...ring(file)) : kindTile(file);
    nodes.push(el('div', { class: 'fchip fx', ...(up ? { 'data-id': file.key } : {}) }, lead, el('span', { class: 'file-t' }, el('span', { class: 'file-n' }, file.name), el('span', { class: 'file-m' }, metaLine(file, true)))));
  }
  flush();
  return nodes;
}

/** Writes how far a file has come into whatever shows it, without drawing anything again. */
export function paintProgress(root, file) {
  const percent = percentOf(file);
  for (const node of root.querySelectorAll(`[data-id="${file.key}"]`)) {
    node.querySelector('.rv')?.setAttribute('stroke-dasharray', `${((percent / 100) * RING_LENGTH).toFixed(1)} ${RING_LENGTH.toFixed(1)}`);
    const bar = node.querySelector('[role="progressbar"]');
    if (bar === null) continue;
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    bar.setAttribute('aria-valuenow', String(percent));
    // Only a sent bubble counts in its meta line; the tray keeps the file's facts.
    const meta = node.classList.contains('fchip') ? node.querySelector('.file-m') : null;
    if (meta !== null) meta.textContent = metaLine(file, true);
  }
}

function headerName(name) {
  try {
    return encodeURIComponent(name);
  } catch {
    return '';
  }
}

/**
 * The upload of one file as raw bytes under the id the page gave it, through XMLHttpRequest for its progress: `done` resolves to { status, body },
 * status 0 for a network failure or an abort and body null when the answer is not JSON.
 */
export function uploadRequest(initData) {
  return (blob, fileId, name, onProgress, conversation = null) => {
    const request = new globalThis.XMLHttpRequest();
    const done = new Promise((resolve) => {
      const lost = () => resolve({ status: 0, body: null });
      request.onload = () => {
        let body = null;
        try {
          body = JSON.parse(request.responseText);
        } catch {
          body = null;
        }
        resolve({ status: request.status, body });
      };
      request.onerror = lost;
      request.onabort = lost;
      request.ontimeout = lost;
      request.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
      };
      try {
        request.open('POST', '/api/chat/upload');
        request.setRequestHeader('content-type', 'application/octet-stream');
        request.setRequestHeader('x-init-data', initData);
        request.setRequestHeader('x-file-id', fileId);
        request.setRequestHeader('x-file-name', headerName(name));
        if (conversation !== null) request.setRequestHeader('x-conversation', conversation);
        request.send(blob);
      } catch {
        lost();
      }
    });
    return { done, abort: () => request.abort() };
  };
}
