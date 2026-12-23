import type { Message } from 'grammy/types';
import { capDetails, markCut } from '../format/answer';
import { isTitleLine } from '../format/quotedWords';
import type { Language } from '../language';
import { truncate } from '../text';

// A chat summary holds other people's messages: its text stands on its answer page only. This module owns what
// stands for it everywhere else (the neutral line of its row, the first part a chat shows) and how its text is
// recognised when Telegram brings it back in a reply or a forward.

/** What a summary is about, written by code and never by the model. */
export interface SummaryAbout {
  /** The title of the summarised chat. */
  title: string;
  /** The days its messages cover. */
  period: string;
}

/** The row of an answer drawn from a summary page. */
export const SUMMARY_FOLLOW_UP_LINE = 'Answer about a chat summary';
/** What memory keeps, and the model reads, in place of a summary someone forwarded. */
export const SUMMARY_FORWARD_MARKER = '[chat summary]';
/** The first line of an answer drawn from a summary page, as Telegram shows it. */
export const SUMMARY_FOLLOW_UP_HEADER = 'From a chat summary:';

/** The most characters of a page shown in the chat itself. */
const FIRST_PART_CHARS = 600;
const MAX_TITLE_CHARS = 60;

const HEADER = /^(?:Summary of [^\n]+:|Zusammenfassung von [^\n]+:|Сводка чата [^\n]+:|[^\n]+ chati xulosasi:|From a chat summary:)[ \t]*(?:\n|$)/;

const dayFormatter = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', day: 'numeric', month: 'short', year: 'numeric' });

/** The days between two messages, in Berlin time; `none` when the summary read no message. */
export function summaryPeriod(from: Date | undefined, to: Date | undefined): string {
  if (from === undefined || to === undefined) return 'no messages';
  const [first, last] = [dayFormatter.format(from), dayFormatter.format(to)];
  return first === last ? last : `${first} to ${last}`;
}

/** The one line a chat's memory keeps of a summary. */
export function summaryLine({ title, period }: SummaryAbout): string {
  return `Summary: ${truncate(title.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim(), MAX_TITLE_CHARS)}, ${period}`;
}

const LINE = /^Summary: .+, (?:no messages|\d{1,2} \p{L}+ \d{4}(?: to \d{1,2} \p{L}+ \d{4})?)$/u;

/** Whether a row's text is the neutral line of a summary, or of an answer drawn from one: what still tells it once its page is gone. */
export function isSummaryLine(text: string): boolean {
  return text === SUMMARY_FOLLOW_UP_LINE || LINE.test(text);
}

/** The first line of a summary's own text, in the language of the summary. HEADER knows each of them. */
export function summaryHeader(title: string, language: Language): string {
  const name = title.replace(/\s+/g, ' ').trim();
  switch (language) {
    case 'de':
      return `Zusammenfassung von ${name}:`;
    case 'ru':
      return `Сводка чата ${name}:`;
    case 'uz':
      return `${name} chati xulosasi:`;
    case 'en':
      return `Summary of ${name}:`;
  }
}

/** The line under the header of a summary that left older messages out: how much of the chat was read. */
export function summaryExtent(messages: number, since: string, language: Language): string {
  switch (language) {
    case 'de':
      return `Nur die neuesten ${messages} Nachrichten, seit ${since}.`;
    case 'ru':
      return `Только самые новые сообщения (${messages}), с ${since}.`;
    case 'uz':
      return `Faqat oxirgi ${messages} ta xabar, ${since} dan beri.`;
    case 'en':
      return `Only the newest ${messages} messages, since ${since}.`;
  }
}

/** The line under the header of a summary of asked days; `days` comes from `spokenDays` in the same language. */
export function summaryDays(days: string, language: Language): string {
  switch (language) {
    case 'de':
      return `Tage: ${days}`;
    case 'ru':
      return `Дни: ${days}`;
    case 'uz':
      return `Kunlar: ${days}`;
    case 'en':
      return `Days: ${days}`;
  }
}

const SUMMARY_WORD = /(?<!\p{L})(?:summary|zusammenfassung|сводка|резюме|итоги|xulosa(?:si)?)(?!\p{L})/iu;
const HEADING_WORDS = 5;

/**
 * A summary without the heading its writer gave it, since code puts one above it: a first line on its own that names a
 * summary and hardly anything besides the chat. A first line that says something, after a colon or as a sentence, stays.
 */
export function withoutOwnHeading(summary: string, title: string): string {
  const [first = '', ...rest] = summary.split('\n');
  const line = first.replace(/[*_#]/g, '').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  const body = rest.join('\n').trim();
  if (body === '' || !SUMMARY_WORD.test(line) || /[.!?]$|:\s*\S/.test(line)) return summary;
  const name = title.replace(/\s+/g, ' ').trim().toLowerCase();
  const named = name !== '' && line.toLowerCase().includes(name);
  if (!named && line.search(SUMMARY_WORD) !== 0) return summary;
  const others = line.toLowerCase().replace(named ? name : '', ' ').match(/[\p{L}\p{N}]+/gu) ?? [];
  return others.length <= HEADING_WORDS ? body : summary;
}

/** Whether a text opens with the header line of a summary, or of an answer drawn from one. */
export function hasSummaryHeader(text: string): boolean {
  return HEADER.test(text.trimStart());
}

/** Whether a forwarded message is a summary the bot sent, or an answer drawn from one. */
export function isForwardedSummary(message: Message, botId: number): boolean {
  const legacy = (message as { forward_from?: { id?: number } }).forward_from;
  const author = message.forward_origin?.type === 'user' ? message.forward_origin.sender_user.id : legacy?.id;
  return author === botId && hasSummaryHeader(message.text ?? message.caption ?? '');
}

/**
 * The first part of a long text, a page or an answer whose row holds all of it, for the chat itself: whole when short,
 * else cut at a line, or at a word when the line is long. It never ends with a heading whose text was cut off.
 */
export function firstPart(markdown: string): string {
  if (markdown.length <= FIRST_PART_CHARS) return markdown;
  const cut = capDetails(markdown, FIRST_PART_CHARS);
  // Without a line break to end at, that cut can fall inside a word.
  const atLine = markdown.slice(0, FIRST_PART_CHARS - 1).includes('\n') ? withoutLastTitle(cut) : '';
  if (atLine.length > FIRST_PART_CHARS / 3) return atLine;
  let kept = markdown.slice(0, FIRST_PART_CHARS - 1);
  do {
    kept = kept.slice(0, Math.max(0, kept.search(/\s+\S*$/)));
  } while (kept !== '' && !closed(kept));
  return kept.length > atLine.length ? markCut(kept) : atLine || cut;
}

const LEAD_IN = /^\s*TL;?DR\s*:?\s*$/i;

/** A text cut at a line without the headings it ends with; empty when it holds nothing else. */
function withoutLastTitle(cut: string): string {
  const lines = cut.replace(/…$/, '').split('\n');
  const isTitle = (line: string): boolean => isTitleLine(line) || LEAD_IN.test(line);
  if (!isTitle(lines.at(-1)!)) return cut;
  while (lines.length > 0 && (isTitle(lines.at(-1)!) || lines.at(-1)!.trim() === '')) lines.pop();
  return lines.length === 0 ? '' : markCut(lines.join('\n'));
}

/** Whether a cut text leaves no bold, code, spoiler or link open, which would show its marks. */
function closed(text: string): boolean {
  const pairs = ['**', '__', '||', '`'].every((mark) => text.split(mark).length % 2 === 1);
  return pairs && !/\[[^\]\n]*$|\]\([^)\n]*$/.test(text);
}
