import type { ToolOutcome } from './runner';

// Tells the model when searching on is pointless. A lookup of a person, a team or an issue says nothing about the next
// one, so it counts only against a repeat of itself; a text search counts its different wordings together.

/** The lists of a lookup's result; the lookup found nothing when all of them are empty. */
const LOOKUP_LISTS: ReadonlyMap<string, readonly string[]> = new Map([
  ['search_knowledge', ['results', 'saved_facts']],
  ['search_chat_memory', ['messages']],
  ['list_issues', ['issues']],
  ['list_projects', ['projects']],
  ['find_people', ['people']],
  ['search_mail', ['results']],
  ['list_meetings', ['meetings', 'invited_to']],
]);
/** Text searches, where other words are another try at the same thing. */
const WORDED_SEARCHES: ReadonlySet<string> = new Set(['search_knowledge', 'search_chat_memory']);
/** Empty results for one subject, and for all wordings of one text search, after which the result carries a note. */
const EMPTY_PER_SUBJECT = 2;
const EMPTY_WORDINGS = 4;
export const NOTHING_FOUND_NOTE = 'Nothing found again. Do not search again with other words: tell the person now that you cannot find it in what they may read here, naming what was looked for and where, and never that it does not exist.';
export const SAME_LOOKUP_NOTE = 'This same lookup found nothing before. Do not repeat it: say that nothing was found for it, and still look up anything else the person asked about.';

/** What a lookup asked for, the same whatever the case, punctuation and order of its fields, and whatever number of results it wanted. */
function subjectOf(input: unknown): string {
  if (typeof input === 'string') return input.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (Array.isArray(input)) return `[${input.map(subjectOf).join(',')}]`;
  if (typeof input !== 'object' || input === null) return String(input);
  const fields = Object.entries(input).flatMap(([key, value]) => (key === 'limit' || value === undefined || value === null ? [] : [`${key}:${subjectOf(value)}`]));
  return `{${fields.sort().join(',')}}`;
}

/** Counts a lookup that found nothing in `counts`, which lives for one turn, and adds a note once it is one too often. */
export function countEmptyLookup(name: string, input: unknown, outcome: ToolOutcome, counts: Map<string, number>): ToolOutcome {
  const lists = LOOKUP_LISTS.get(name);
  if (lists === undefined || outcome.isError) return outcome;
  const value = JSON.parse(outcome.content) as Record<string, unknown>;
  const present = lists.map((key) => value[key]).filter(Array.isArray);
  // A lookup that says it could not check everything did not find nothing.
  if (present.length === 0 || present.some((list) => list.length > 0) || 'not_checked' in value) return outcome;
  const count = (key: string): number => {
    const next = (counts.get(key) ?? 0) + 1;
    counts.set(key, next);
    return next;
  };
  const same = count(`${name} ${subjectOf(input)}`);
  const worded = WORDED_SEARCHES.has(name) ? count(name) : 0;
  if (worded >= EMPTY_WORDINGS) return withNote(outcome, value, NOTHING_FOUND_NOTE);
  return same >= EMPTY_PER_SUBJECT ? withNote(outcome, value, SAME_LOOKUP_NOTE) : outcome;
}

const withNote = (outcome: ToolOutcome, value: Record<string, unknown>, note: string): ToolOutcome => ({
  ...outcome,
  content: JSON.stringify({ ...value, note: typeof value.note === 'string' ? `${value.note} ${note}` : note }),
});
