import type { InlineKeyboardButton, MessageEntity } from 'grammy/types';
import { noteLine } from '../copy';
import { escapeAttribute, escapeText } from '../format/html';
import { noteLines, type ShownNoteLine } from '../notes/shown';
import { NOTE_MAX_CHARS } from '../notes/text';
import type { NoteVerb, ShownNoteChange } from '../notes/types';

// The lines at the end of a Telegram answer that changed the notes about its asker: how they read, the arrow button that
// takes a change back, and the same message once it was pressed.

/** The lines and buttons as the delivery sets them under an answer. */
export interface NoteTail {
  html: string;
  /** The longest the lines can become, in Telegram's characters: a pressed button may make one longer. */
  widest: number;
  rows: InlineKeyboardButton[][];
}

/** The most characters of a note its button shows. */
const BUTTON_WORDS_CHARS = 24;
const PRESS = /^(mn|mns):([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

/** The change a press takes back; `all`: with every other note its answer forgot. */
export function parseNotePress(data: string): { change: string; all: boolean } | null {
  const match = PRESS.exec(data);
  return match === null ? null : { change: match[2]!, all: match[1] === 'mns' };
}

const doneLine = (verb: NoteVerb, text: string): string => `${noteLine.sign} ${noteLine.done[verb]}: ${text}`;
const undoneLine = (verb: NoteVerb, text: string): string => `${noteLine.sign} ${noteLine.undone[verb]}: ${text}`;

const textOf = (line: ShownNoteLine): string => ('count' in line ? noteLine.many(line.count) : line.text);

/** The lines of an answer's changes; `memoryUrl` opens the Memory page of the app. */
export function noteTail(changes: readonly ShownNoteChange[], memoryUrl: string | undefined): NoteTail {
  const lines = noteLines(changes);
  const html = lines.map((line) => {
    const word = noteLine.done[line.verb];
    const shown = line.verb === 'remembered' && memoryUrl !== undefined ? `<a href="${escapeAttribute(memoryUrl)}">${word}</a>` : word;
    return `${noteLine.sign} ${shown}: ${escapeText(textOf(line))}`;
  });
  const widths = lines.map((line) =>
    // The note an updated one goes back to is not known here, so it counts with the most a note may hold.
    Math.max(doneLine(line.verb, textOf(line)).length, line.verb === 'updated' ? undoneLine('updated', '').length + 2 * NOTE_MAX_CHARS : undoneLine(line.verb, textOf(line)).length),
  );
  const rows = lines.flatMap((line): InlineKeyboardButton[][] => {
    if (!('count' in line) && !line.undoable) return [];
    const label = lines.length === 1 ? noteLine.undo : `${noteLine.undo} ${firstWords(textOf(line))}`;
    return [[{ text: label, callback_data: 'count' in line ? `mns:${line.changes[0]}` : `mn:${line.change}` }]];
  });
  return { html: html.join('\n'), widest: widths.reduce((sum, width) => sum + width + 1, -1), rows };
}

/** The first whole words of a note that fit its button; a longer first word is cut. */
function firstWords(text: string): string {
  if (text.length <= BUTTON_WORDS_CHARS) return text;
  const cut = text.slice(0, BUTTON_WORDS_CHARS + 1).lastIndexOf(' ');
  if (cut > 0) return text.slice(0, cut);
  const word = text.slice(0, BUTTON_WORDS_CHARS);
  return /[\uD800-\uDBFF]$/.test(word) ? word.slice(0, -1) : word;
}

/** What a sent message shows. */
export interface ShownMessage {
  text: string;
  entities: readonly MessageEntity[];
  rows: readonly InlineKeyboardButton[][];
}

/** The message after the undo of one change: its line says so and its button is gone, the rest stands as it was. */
export function afterUndo(message: ShownMessage, data: string, verb: NoteVerb, before: string, after: string): ShownMessage {
  const rows = message.rows.map((row) => row.filter((button) => !('callback_data' in button) || button.callback_data !== data)).filter((row) => row.length > 0);
  const line = doneLine(verb, before);
  const start = lastLine(message.text, line);
  if (start < 0) return { ...message, rows };
  const end = start + line.length;
  const next = undoneLine(verb, after);
  const entities = message.entities.flatMap((entity): MessageEntity[] => {
    if (entity.offset + entity.length <= start) return [entity];
    return entity.offset >= end ? [{ ...entity, offset: entity.offset + next.length - line.length }] : [];
  });
  return { text: message.text.slice(0, start) + next + message.text.slice(end), entities, rows };
}

/** Where the last whole line that reads like this begins, or -1: the answer above may quote one. */
function lastLine(text: string, line: string): number {
  for (let at = text.lastIndexOf(line); at >= 0; at = at === 0 ? -1 : text.lastIndexOf(line, at - 1)) {
    const end = at + line.length;
    if ((at === 0 || text[at - 1] === '\n') && (end === text.length || text[end] === '\n')) return at;
  }
  return -1;
}
