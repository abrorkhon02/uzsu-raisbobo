import { InlineKeyboard } from 'grammy';
import { logError } from '../logger';
import { pageLink } from '../pages/answerPages';
import { placedNotes } from './answerTurn';
import { noteTail, type NoteTail } from './noteLines';
import { audienceOf, placementOf, type Turn } from './turn';

/** The start parameter that opens the app at its Memory page. */
const MEMORY_START = 'memory';

/** What the turn did to the asker's notes, on its way under the answer. */
export interface ChangedNotes {
  changes: readonly string[];
  tail: NoteTail;
  /** Whether the person was told. */
  told: boolean;
}

/**
 * The turn's changes of the asker's notes as lines, undefined when there are none. Until the answer has its message they
 * stand under the question, so an arrow pressed at once finds them.
 */
export async function changedNotes({ ctx, options, asker, isPrivate, facts }: Turn): Promise<ChangedNotes | undefined> {
  if (!isPrivate) return undefined;
  const { memory } = await placedNotes(options, asker.id, facts.messageId, facts);
  if (memory === undefined) return undefined;
  const { pages } = options;
  const url = pages && pageLink({ origin: pages.origin, shortName: pages.shortName, botUsername: ctx.me.username, id: MEMORY_START, isPrivate: false })?.url;
  return { changes: memory.map(({ id }) => id), tail: noteTail(memory, url), told: false };
}

/** Sends the lines about the notes in a message of their own. Never throws. */
export async function tellNotes(turn: Turn, { tail }: ChangedNotes): Promise<void> {
  const { delivery, logger } = turn.options;
  try {
    const result = await delivery.deliver({
      audience: audienceOf(turn),
      payload: { kind: 'html', html: tail.html, keyboard: () => (tail.rows.length === 0 ? undefined : new InlineKeyboard(tail.rows)) },
      placement: placementOf(turn),
    });
    if (result.state !== 'complete') logger.warn({ event: 'note_lines_unsent', outcome: result.state }, 'lines about the notes not sent');
  } catch (error) {
    logError(logger, error, 'note_lines_failed');
  }
}
