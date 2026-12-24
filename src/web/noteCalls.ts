import type { AnswerTurnDeps } from '../bot/answerTurn';
import { noteText } from '../notes/text';
import { NOTES_MAX, type Note } from '../notes/types';
import type { ChatOutcome } from './chat';
import type { AnswerRank } from '../store/types';

export interface NoteCallDeps {
  answer: Pick<AnswerTurnDeps, 'store' | 'access'>;
  now: () => Date;
  /** Counts one change by this person; false over the limit. */
  mayChange: (userId: number) => boolean;
  /** Whether one of these texts holds the access key of a case. */
  holdsKey: (texts: readonly string[]) => Promise<boolean>;
}

export type NoteAction = 'notes' | 'noteedit' | 'notedelete' | 'noterestore' | 'notesclear' | 'noteswitch' | 'noteundo';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const isId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const REFUSED: ChatOutcome = { kind: 'refused' };

/** Runs a call for a person who holds a tier now. */
export async function admitted(access: Pick<AnswerTurnDeps['access'], 'provenTier'>, userId: number, work: (rank: AnswerRank) => Promise<ChatOutcome>): Promise<ChatOutcome> {
  const tier = await access.provenTier(userId, { fresh: true });
  if (tier === null) return { kind: 'busy' };
  return tier.kind === 'none' ? REFUSED : work(tier.kind);
}

function shownNote({ id, text, at, version, source }: Note): Record<string, unknown> {
  return { id, text, at: at.toISOString(), version, ...(source === undefined ? {} : { source }) };
}

/**
 * The calls of the Memory page and of the arrow under an answer. Each acts on the notes of the signed-in person only and
 * answers every other id, a malformed one included, with the one refusal. All of them work while the notes are off.
 */
export function noteCalls({ answer, now, mayChange, holdsKey }: NoteCallDeps): Record<NoteAction, (userId: number, body: Record<string, unknown>) => Promise<ChatOutcome>> {
  const { access, store } = answer;

  const changing = (userId: number, work: () => Promise<ChatOutcome>): Promise<ChatOutcome> => admitted(access, userId, () => (mayChange(userId) ? work() : Promise.resolve({ kind: 'limited' })));

  const listed = async (userId: number, id: string): Promise<Record<string, unknown>> => {
    const note = (await store.notes.list(userId)).notes.find((each) => each.id === id);
    return note === undefined ? {} : { note: shownNote(note) };
  };
  const notUndone = (state: 'gone' | 'full'): ChatOutcome => (state === 'gone' ? REFUSED : { kind: 'ok', body: { state: 'full' } });

  return {
    notes: (userId) =>
      admitted(access, userId, async () => {
        const { enabled, notes } = await store.notes.list(userId);
        return { kind: 'ok', count: notes.length, body: { enabled, notes: notes.map(shownNote) } };
      }),

    async noteedit(userId, { id, version, text }) {
      if (typeof version !== 'number' || !Number.isSafeInteger(version) || typeof text !== 'string') return { kind: 'bad_request' };
      const read = noteText(text);
      return changing(userId, async () => {
        if (!isId(id)) return REFUSED;
        if ('problem' in read) return { kind: 'note_refused', reason: read.problem };
        if (await holdsKey([read.text])) return { kind: 'note_refused', reason: 'secret' };
        const saved = await store.notes.edit(userId, id, version, read.text, now());
        if (saved === 'gone') return REFUSED;
        return { kind: 'ok', body: saved === 'changed' ? { state: 'changed' } : { state: 'saved', note: shownNote(saved) } };
      });
    },

    notedelete: (userId, { id }) =>
      changing(userId, async () => {
        if (!isId(id) || (await store.notes.forget(userId, [id], now())).length === 0) return REFUSED;
        return { kind: 'ok', body: { state: 'deleted' } };
      }),

    noterestore: (userId, { id }) =>
      changing(userId, async () => {
        if (!isId(id)) return REFUSED;
        const result = await store.notes.restore(userId, id, now());
        return result.state === 'undone' ? { kind: 'ok', body: { state: 'restored', ...(await listed(userId, id)) } } : notUndone(result.state);
      }),

    notesclear: (userId) => changing(userId, async () => ({ kind: 'ok', count: await store.notes.clear(userId), body: { state: 'cleared' } })),

    async noteswitch(userId, { enabled }) {
      if (typeof enabled !== 'boolean') return { kind: 'bad_request' };
      return changing(userId, async () => {
        await store.notes.setEnabled(userId, enabled);
        return { kind: 'ok', body: { enabled } };
      });
    },

    noteundo: (userId, { change, changes }) =>
      changing(userId, async () => {
        // The line that counts the notes an answer forgot names all of its changes.
        if (Array.isArray(changes)) {
          if (change !== undefined || changes.length === 0 || changes.length > NOTES_MAX || !changes.every(isId)) return REFUSED;
          const result = await store.notes.undoForgotten(userId, changes, now());
          return result.state === 'undone' ? { kind: 'ok', body: { state: 'undone', verb: 'forgot', count: result.count } } : notUndone(result.state);
        }
        if (!isId(change)) return REFUSED;
        const result = await store.notes.undo(userId, change, now());
        return result.state === 'undone' ? { kind: 'ok', body: { state: 'undone', verb: result.verb, text: result.text } } : notUndone(result.state);
      }),
  };
}
