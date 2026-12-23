import { InlineKeyboard } from 'grammy';
import { readableDate } from '../clock';
import { escapeHtml, TELEGRAM_MAX_TEXT, truncate, visibleLength } from '../text';
import { ACTION_LABELS, COUNTRY_LABELS, feedbackCopy as copy, KIND_LABELS, STATE_LINES } from './copy';
import type { CaseStatus, ReaderAction, ReaderCase, ReaderEvent } from './types';

/** The most characters of one line of names, so that the text, the state and the result always fit. */
const NAMES_MAX = 700;

const MOVES: Record<CaseStatus, readonly ReaderAction[]> = {
  RECEIVED: ['SEEN', 'IN_PROGRESS', 'IMPLEMENTED', 'DECLINED'],
  SEEN: ['IN_PROGRESS', 'IMPLEMENTED', 'DECLINED'],
  IN_PROGRESS: ['IMPLEMENTED', 'DECLINED'],
  IMPLEMENTED: [],
  DECLINED: [],
  WITHDRAWN: [],
};

/** What a reader can still do with a case. */
export const actionsOf = (status: CaseStatus): readonly ReaderAction[] => (status === 'WITHDRAWN' ? [] : [...MOVES[status], 'REPLY', 'NOTE']);

export interface CardNames {
  /** The persons the case is about. */
  concerned: readonly string[];
  /** The other readers, on a private card; empty in a group, which shows its members itself. */
  others: readonly string[];
}

/** The card of a case for its readers, in HTML. */
export function readerCard(shown: ReaderCase, { concerned, others }: CardNames): { text: string; keyboard: InlineKeyboard | undefined } {
  const { reference, status, sender, events } = shown;
  const from = sender === null ? copy.anonymous : `${sender.displayName}${sender.username === null ? '' : ` (@${sender.username})`}`;
  const state = events.findLast((event) => event.to === status);
  const line = (label: string, names: readonly string[]): string[] => (names.length === 0 ? [] : [`${label}${escapeHtml(truncate(names.join(', '), NAMES_MAX))}`]);
  const fixed = [
    [
      `<b>${KIND_LABELS[shown.kind]}</b> · ${COUNTRY_LABELS[shown.country]} · ${reference}`,
      ...line('Concerns: ', concerned),
      `From: ${escapeHtml(from)}, ${readableDate(shown.submittedOn)}`,
      ...line(copy.alsoWith(''), others),
    ].join('\n'),
    escapeHtml(shown.body),
    entry(STATE_LINES[status](state?.actor?.name ?? copy.unnamedReader), state?.text ?? null),
  ];
  const of = (kind: ReaderEvent['kind'], title: (event: ReaderEvent) => string): string[] => events.filter((event) => event.kind === kind).map((event) => entry(title(event), event.text));
  const additions = of('SENDER_ADDITION', ({ on }) => copy.addedOn(readableDate(on)));
  const replies = of('PUBLIC_REPLY', ({ actor }) => copy.replyBy(actor?.name ?? copy.unnamedReader));
  const notes = of('INTERNAL_NOTE', ({ actor }) => copy.noteBy(actor?.name ?? copy.unnamedReader));
  const total = events.length;
  const draw = (leftOut: number): string => [...fixed, ...(leftOut === 0 ? [] : [copy.leftOut(leftOut)]), ...additions, ...replies, ...notes].join('\n\n');

  let leftOut = 0;
  // The line that says how many are left out needs room as well.
  let over = visibleLength(draw(0)) <= TELEGRAM_MAX_TEXT ? 0 : visibleLength(draw(total)) - TELEGRAM_MAX_TEXT;
  while (over > 0) {
    const oldest = [notes, replies, additions].find((entries) => entries.length > 0)?.shift();
    if (oldest === undefined) break;
    over -= visibleLength(oldest) + 2;
    leftOut += 1;
  }
  return { text: draw(leftOut), keyboard: keyboardOf(reference, actionsOf(status)) };
}

const entry = (title: string, text: string | null): string => `<b>${escapeHtml(title)}</b>${text === null ? '' : `\n${escapeHtml(text)}`}`;

function keyboardOf(reference: string, actions: readonly ReaderAction[]): InlineKeyboard | undefined {
  const rows: ReaderAction[][] = [['SEEN', 'IN_PROGRESS'], ['IMPLEMENTED', 'DECLINED'], ['REPLY', 'NOTE']];
  const shown = rows.map((row) => row.filter((action) => actions.includes(action))).filter((row) => row.length > 0);
  return shown.length === 0 ? undefined : new InlineKeyboard(shown.map((row) => row.map((action) => InlineKeyboard.text(ACTION_LABELS[action], pressData(reference, action)))));
}

const PRESS = /^fc:(UZ-[0-9A-Z]{4}):([a-z_]+)$/;
export const pressData = (reference: string, action: ReaderAction): string => `fc:${reference}:${action.toLowerCase()}`;

/** What a press on a reader's card asks for; null when it is none of its buttons. */
export function pressOf(data: string): { reference: string; action: ReaderAction } | null {
  const [, reference, name] = PRESS.exec(data) ?? [];
  const action = (Object.keys(ACTION_LABELS) as ReaderAction[]).find((known) => known.toLowerCase() === name);
  return reference === undefined || action === undefined ? null : { reference, action };
}
