import { singleLine } from '../text';
import { LISTED_KINDS, MENTION_KINDS, type ListedKind, type MentionKind, type MentionPick } from '../store/types';

/** Things one message may name with "@". */
export const MAX_PICKS = 5;
/** The longest text the list searches for, and the longest search a pick holds. */
export const MAX_QUERY_CHARS = 100;
/** The ids a pick may carry: page and register ids, chat ids, team words, Linear issue ids with their workspace. */
const PICK_ID = /^[\p{L}\p{N}_:-]{1,80}$/u;

const isMentionKind = (value: unknown): value is MentionKind => MENTION_KINDS.some((kind) => kind === value);
/** Whether the "@" list and its searches hold things of this kind. */
export const isListedKind = (value: unknown): value is ListedKind => LISTED_KINDS.some((kind) => kind === value);

/** The words of a search as they are looked up and stored, without control or format characters; undefined when there are none, too many, or half a character. */
export function searchWords(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const words = singleLine(value);
  const wellFormed = (words as string & { isWellFormed(): boolean }).isWellFormed();
  return words === '' || words.length > MAX_QUERY_CHARS || !wellFormed ? undefined : words;
}

function parsePick(value: unknown): MentionPick | null {
  if (typeof value !== 'object' || value === null) return null;
  const { kind, id, search } = value as { kind?: unknown; id?: unknown; search?: unknown };
  if (search !== undefined) {
    if (kind !== undefined && !isListedKind(kind)) return null;
    const words = searchWords(search);
    return words === undefined || id !== undefined ? null : { ...(kind === undefined ? {} : { kind }), search: words };
  }
  return !isMentionKind(kind) || typeof id !== 'string' || !PICK_ID.test(id) ? null : { kind, id };
}

/** One text per pick, the same for equal ones; a runbook is a page. */
const pickKey = (pick: MentionPick): string => JSON.stringify('id' in pick ? [pick.kind === 'runbook' ? 'page' : pick.kind, pick.id] : [pick.kind ?? null, null, pick.search]);

/** Whether two questions name the same things, in the same order. */
export function samePicks(one: readonly MentionPick[], two: readonly MentionPick[]): boolean {
  return one.length === two.length && one.every((pick, place) => pickKey(pick) === pickKey(two[place]!));
}

/** The picks of a send, none when the field is missing; null when it is malformed. Anything but kind, id and search, a name included, is left unread. */
export function parsePicks(value: unknown): MentionPick[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_PICKS) return null;
  const picks = value.map(parsePick);
  if (!picks.every((pick) => pick !== null)) return null;
  return new Set(picks.map(pickKey)).size === picks.length ? picks : null;
}

/** The picks of a stored row; anything malformed is left out. */
export function parseStoredPicks(value: unknown): MentionPick[] {
  return Array.isArray(value) ? value.map(parsePick).filter((pick) => pick !== null) : [];
}
