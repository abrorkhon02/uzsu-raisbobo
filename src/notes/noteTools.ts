// The tools `remember` and `forget_notes`: when a turn may change the notes about its asker, and what the model hears back.

import { drawnFromChats } from '../pages/pageAccess';
import type { Store } from '../store/types';
import { actsAtOnce } from '../tools/atOnce';
import type { ToolInput } from '../tools/definitions';
import type { ToolContext } from '../tools/runner';
import { restsOn } from './said';
import { NOTE_MAX_CHARS, noteText, type NoteTextProblem } from './text';
import { NOTES_MAX, type Note } from './types';
import { asksToForgetAll } from './words';

/** The most notes one turn may add or replace. */
export const MAX_TURN_NOTES = 3;

/** How much of a note's id the model is shown and gives back. */
const SHORT_ID_CHARS = 8;
export const shortNoteId = (note: Pick<Note, 'id'>): string => note.id.slice(0, SHORT_ID_CHARS);

const NOTHING = 'Nothing was noted or forgotten.';
/** What the model hears back where no note may be changed. */
export const NOTE_TURN_REFUSAL = `Notes change only in the person's own private chat with you, outside threads, in a turn without a file, search results or words of other people. ${NOTHING} Mention it only if they asked for it; they can send it as a plain message.`;
/** What the model hears back while the notes are switched off, or could not be read when the turn began. */
export const NOTES_CLOSED = `The notes are switched off or cannot be read right now. ${NOTHING}`;
export const NOTES_FAILED = `The notes could not be reached. ${NOTHING} Mention it only if they asked for it.`;
const TURN_FULL = `${MAX_TURN_NOTES} notes were made in this turn, which is the most. Nothing more was noted.`;
const NOTES_FULL = `There are ${NOTES_MAX} notes, which is the most. Merge this into one of them with replaces, or leave it. ${NOTHING}`;
const UNKNOWN_ID = `None of your notes has that id. ${NOTHING}`;
const AMBIGUOUS_ID = `That id fits more than one note. ${NOTHING}`;
const NOT_SAID = `A note must rest on words the person typed to you themselves, copied exactly in said. ${NOTHING}`;
const ALL_NOT_ASKED = `They did not ask in their own words to forget everything. Give the ids of the notes they mean, or ask them. ${NOTHING}`;

const TEXT_REFUSALS: Record<NoteTextProblem, string> = {
  empty: 'a note needs a text',
  long: `a note has at most ${NOTE_MAX_CHARS} characters`,
  link: 'a note holds no link',
  email: 'a note holds no e-mail address',
  phone: 'a note holds no phone number',
  secret: 'a note holds no password or key',
};

/** What a call came to: `done` for the model's result, `refused` for its error. */
export type NoteOutcome = { done: { status: string; count?: number } } | { refused: string };

export const askerOf = (context: ToolContext): number => (context.tier === 'exec' ? context.asker.telegramId : context.askerId);

/** Whether the chat is the asker's own private one: nowhere else are their notes shown or changed. */
export const inOwnPrivateChat = (context: ToolContext): boolean =>
  context.chat.type === 'private' && context.chat.id === askerOf(context) && context.placement.chatId === askerOf(context);

/** Whether this turn may change notes: only the asker's own words may lead to one. A turn that brought no facts proves nothing. */
export function mayChangeNotes(context: ToolContext): boolean {
  const { turn, fileTurn } = context;
  return (
    inOwnPrivateChat(context) &&
    turn !== undefined &&
    turn.thread !== true &&
    turn.followUpContext === undefined &&
    fileTurn === undefined &&
    turn.untrusted !== true &&
    turn.pings?.closed !== true &&
    turn.othersText !== true &&
    !drawnFromChats(turn.quoted ?? {})
  );
}

/** Runs a note tool in a turn that `mayChangeNotes`; what it changed joins the turn's `notes`. */
export async function changeNotes(store: Store, call: { name: 'remember'; input: ToolInput<'remember'> } | { name: 'forget_notes'; input: ToolInput<'forget_notes'> }, context: ToolContext, now: Date): Promise<NoteOutcome> {
  const { turn, conversationId } = context;
  if (turn === undefined) return { refused: NOTE_TURN_REFUSAL };
  const userId = askerOf(context);
  const changes = (turn.notes ??= []);
  // Only forgetting everything has a check of the person's own words; after a list the other changes wait for a message of their own.
  const forgetsAll = call.name === 'forget_notes' && call.input.all === true;
  if (!actsAtOnce(turn, forgetsAll ? asksToForgetAll : undefined)) return { refused: NOTE_TURN_REFUSAL };
  const { enabled, notes } = await store.notes.list(userId);
  if (!enabled) return { refused: NOTES_CLOSED };
  if (call.name === 'forget_notes') {
    if (call.input.all === true && !asksToForgetAll(turn.askerText ?? '')) return { refused: ALL_NOT_ASKED };
    const ids = call.input.ids?.map((id) => noteOf(notes, id));
    const wrong = ids?.find((found) => 'refused' in found);
    if (wrong !== undefined) return wrong;
    const forgotten = await store.notes.forget(userId, ids?.flatMap((found) => ('id' in found ? found.id : [])) ?? 'all', now);
    changes.push(...forgotten);
    return { done: { status: 'forgotten', count: forgotten.length } };
  }
  if (changes.filter(({ verb }) => verb !== 'forgot').length >= MAX_TURN_NOTES) return { refused: TURN_FULL };
  if (!restsOn(call.input.said, [turn.askerText ?? '', ...(turn.typedBefore ?? [])])) return { refused: NOT_SAID };
  const read = noteText(call.input.text);
  if ('problem' in read) return { refused: `Not noted: ${TEXT_REFUSALS[read.problem]}.` };
  const replaced = call.input.replaces === undefined ? undefined : noteOf(notes, call.input.replaces);
  if (replaced !== undefined && 'refused' in replaced) return replaced;
  const old = notes.find((note) => note.id === replaced?.id);
  // Unless the turn itself wrote it: the person may have edited the note since the turn began, or since its last change.
  if (old !== undefined && !changes.some(({ verb, text }) => verb !== 'forgot' && text === old.text)) {
    turn.notesBefore = [...(turn.notesBefore ?? []).filter(({ id }) => id !== old.id), old];
  }
  const result = await store.notes.remember(userId, { text: read.text, ...(replaced === undefined ? {} : { replaces: replaced.id }), conversationId, now });
  switch (result.state) {
    case 'done':
      changes.push(result.change);
      return { done: { status: result.change.verb } };
    case 'same':
      return { done: { status: 'already noted' } };
    case 'full':
      return { refused: NOTES_FULL };
    case 'gone':
      return { refused: UNKNOWN_ID };
    case 'off':
      return { refused: NOTES_CLOSED };
    case 'closed':
      return { refused: NOTE_TURN_REFUSAL };
  }
}

/** Undoes every change the turn made to the notes, for words that turned out to be meant for a feedback case. No line tells of them. */
export async function takeBackNotes(store: Store, context: ToolContext): Promise<void> {
  const { notes = [], notesBefore = [] } = context.turn ?? {};
  if (notes.length === 0) return;
  await store.notes.revert(askerOf(context), notes.map(({ id }) => id), notesBefore);
  notes.length = 0;
}

/** The one note whose id begins as given. */
function noteOf(notes: readonly Note[], given: string): { id: string } | { refused: string } {
  const [note, second] = notes.filter(({ id }) => id.startsWith(given.toLowerCase()));
  if (note === undefined) return { refused: UNKNOWN_ID };
  return second === undefined ? { id: note.id } : { refused: AMBIGUOUS_ID };
}
