// The files of questions and answers: the tile of one Telegram holds, the pictures of them read back for their
// thumbnails and the viewer, the address that opens another file outside the app, and the files chosen for an answer or
// for a card while they go up. The server keeps no bytes, and the page only as long as it shows them.

import { el, icon } from './common.js?v=d2b1d9a14eb6';
import { fileRecord, goesAlong, MAX_FILES, metaLine, refusalLine, refusalOf, TEXT_FORMATS, trayItem, uploadLine, uuid } from './files.js?v=50557ae96fa1';

const PICTURE_ENDINGS = new Map([['png', 'PNG'], ['gif', 'GIF'], ['webp', 'WebP']]);

const formatOf = ({ kind, name }) => {
  const ending = /\.([a-z0-9]{1,8})\s*$/i.exec(name)?.[1].toLowerCase() ?? '';
  if (kind === 'pdf') return 'PDF';
  if (kind === 'image') return PICTURE_ENDINGS.get(ending) ?? 'JPEG';
  return TEXT_FORMATS.get(ending) ?? (ending.toUpperCase() || 'File');
};

/** "PDF · 0.4 MB" for a file the server names by its kind, name and size. */
export const metaOf = (file) => metaLine({ format: formatOf(file), size: file.size }, false);

/** The most the server leaves behind the ellipsis of a name it shortened (FILE_NAME_TAIL_CHARS in src/bot/attachments.ts). */
const TAIL_CHARS = 24;
/** A name the server shortened in its middle gives way there again, before its ending, so that it is cut in one place. */
const nameTree = (name) => {
  const at = name.lastIndexOf('…') + 1;
  return at === 0 || name.length - at > TAIL_CHARS ? el('span', { class: 'file-n' }, name) : el('span', { class: 'file-n mid' }, el('span', null, name.slice(0, at)), el('span', null, name.slice(at)));
};

const names = (file) => el('span', { class: 'file-t' }, nameTree(file.name), el('span', { class: 'file-m' }, metaOf(file)));

const lead = (file, url) =>
  url === undefined
    ? el('span', { class: 'tile', 'aria-hidden': 'true' }, icon(file.kind === 'image' ? 'photo' : 'file'))
    : el('span', { class: 'thumbw', 'aria-hidden': 'true' }, el('img', { class: 'thumb', src: url, alt: '' }));

/** A file to open: the whole tile is the button. `url` is its picture, once read. */
export const storedTree = (file, url) => el('button', { class: url === undefined ? 'pend qfile' : 'pend pic qfile', type: 'button', 'data-action': 'q-file', 'data-id': file.key }, lead(file, url), names(file));

/** A file of a card: nothing opens it before the question is stored; its cross takes it off the card. */
export const cardFileTree = (file) =>
  el(
    'span',
    { class: 'pend', role: 'listitem', 'data-id': file.key },
    lead(file),
    names(file),
    el('button', { class: 'rm', type: 'button', 'data-action': 'q-card-remove', 'data-id': file.key, 'aria-label': `Remove ${file.name}` }, icon('close', 12, '2.5')),
  );

/**
 * The bytes of stored files, asked with the sign-in in the body. `picture` resolves to an address the page holds, or
 * null; `link` to the address that opens a file outside the app, once, or null. `drop` forgets every picture read.
 */
export function storedBytes({ initData, api }) {
  const pictures = new Map();
  const picture = (questionId, file) => {
    const held = pictures.get(file.key);
    if (held !== undefined) return held;
    const read = (async () => {
      try {
        const response = await fetch('/api/chat/question_file', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ initData, question: questionId, file: file.key }) });
        if (response.status !== 200) return null;
        return URL.createObjectURL(await response.blob());
      } catch {
        return null;
      }
    })();
    // A read that failed is tried again the next time.
    void read.then((url) => url === null && pictures.delete(file.key));
    pictures.set(file.key, read);
    return read;
  };
  const link = async (questionId, file) => {
    const reply = await api.routine('question_link', { question: questionId, file: file.key });
    return reply.status === 200 && typeof reply.body?.path === 'string' ? new URL(reply.body.path, globalThis.location?.origin ?? 'http://localhost').href : null;
  };
  const drop = () => {
    for (const read of pictures.values()) void read.then((url) => url !== null && URL.revokeObjectURL(url));
    pictures.clear();
  };
  return { picture, link, drop };
}

/**
 * The files chosen for one answer or card, each going up at once. `upload` sends one (files.js, uploadRequest), `api`
 * gives one back, and `changed()` follows every change. `held()` are the files already there, which count towards the
 * limit of five.
 */
export function chosenFiles({ upload, api, changed, held = () => [] }) {
  let files = [];
  const sending = new Map();
  const waiting = [];
  const settle = () => {
    if (!files.some((file) => file.status === 'up')) for (const done of waiting.splice(0)) done();
  };

  const start = (record) => {
    const request = upload(record.blob, record.fileId, record.sendName, (progress) => {
      record.progress = progress;
    });
    sending.set(record.key, request);
    void request.done.then(({ status, body }) => {
      sending.delete(record.key);
      if (!files.includes(record)) return;
      if (status === 200) record.status = 'ready';
      else {
        record.status = 'error';
        record.error = uploadLine(status, body, record.size);
      }
      changed();
      settle();
    });
  };

  const add = (list) => {
    for (const blob of list) {
      const record = fileRecord(blob, uuid(), false);
      const beside = [...held(), ...files.filter(goesAlong)];
      const refusal = refusalOf(record, beside);
      if (refusal !== null) {
        record.status = 'error';
        record.error = refusalLine(refusal, record.size);
      } else if (record.kind === 'image') record.url = URL.createObjectURL(blob);
      files.push(record);
      if (record.status === 'up') start(record);
    }
    changed();
  };

  const forget = (record) => {
    if (record.url !== undefined) URL.revokeObjectURL(record.url);
  };

  /** Takes one off: an upload under way ends, and one that arrived is given back to the server. */
  const remove = (key) => {
    const record = files.find((file) => file.key === key);
    if (record === undefined) return;
    files = files.filter((file) => file !== record);
    sending.get(key)?.abort();
    sending.delete(key);
    if (record.status !== 'error') void api.routine('unload', { fileId: record.fileId });
    forget(record);
    changed();
    settle();
  };

  return {
    add,
    remove,
    list: () => files,
    /** The chips of the tray. */
    trees: () => files.map(trayItem),
    /** The ids of the files the server holds. */
    ids: () => files.filter((file) => file.status === 'ready').map((file) => file.fileId),
    full: () => held().length + files.filter(goesAlong).length >= MAX_FILES,
    /** Resolves once no file is on its way. */
    arrived: () =>
      new Promise((done) => {
        waiting.push(done);
        settle();
      }),
    /** The server no longer holds them: each is to be chosen again. */
    lost: () => {
      for (const file of files) {
        if (file.status !== 'ready') continue;
        file.status = 'error';
        file.error = 'Choose it again';
      }
      changed();
    },
    clear: () => {
      for (const request of sending.values()) request.abort();
      sending.clear();
      for (const file of files) forget(file);
      files = [];
      changed();
      settle();
    },
  };
}
