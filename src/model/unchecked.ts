/**
 * Claims an answer may make only when something was looked up in the same turn. The chat history shows the model its own
 * earlier answers, and what they say about meetings, tasks and lists may no longer be true.
 */

/** "I checked", "I looked it up", in English, German, Russian and Uzbek; a denial is no claim. */
const SAYS_CHECKED =
  /(?<!\p{L})(?:I(?:['’]ve| have)?(?: just| also)? (?:checked|verified|searched|looked (?:[^.!?\n]{0,40} )?up)|ich habe (?:(?!nicht)[^.!?\n]){0,60}(?:geprüft|überprüft|nachgesehen|nachgeschaut)|я (?:(?!не )[^.!?\n]){0,30}(?:проверил|проверила|посмотрел|посмотрела)|tekshirdim|tekshirib (?:ko['’‘ʻ]rdim|chiqdim))(?!\p{L})/iu;

/** The state of a meeting or a task, in the same languages: something that changes without the chat. */
const LIVE_STATE =
  /(?<!\p{L})(?:invited|invitees?|overdue|unassigned|still open|eingeladen\p{L}*|überfällig\p{L}*|приглаш[её]н\p{L}*|просрочен\p{L}*|taklif qilin\p{L}*|muddati o['’‘ʻ]t\p{L}*)(?!\p{L})/iu;

/** A Linear issue key (not a standard such as UTF-8) or the short id of a meeting. */
const RECORD_ID = /\b(?:(?!(?:UTF|SHA|GPT|ISO|RFC|COVID|HTTP|PDF)-)[A-Z]{2,10}-\d+|(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{8})\b/g;

/**
 * True when an answer written without any tool claims a lookup, or states something live. `asked` is the person's own
 * text: an id in it is theirs. A quoted earlier answer vouches for nothing. With a member list looked up in code
 * (`rosterGiven`), saying so is true.
 */
export function claimsUnchecked(answer: string, asked: string, rosterGiven: boolean): boolean {
  if (LIVE_STATE.test(answer) || (!rosterGiven && SAYS_CHECKED.test(answer))) return true;
  return (answer.match(RECORD_ID) ?? []).some((id) => !asked.includes(id));
}

/** Sent once in place of an unchecked answer; the person never sees that answer. */
export const CHECK_FIRST = `The person has not seen that answer: it states something as current, or says you checked it, but no tool ran in this turn. Look it up now with the fitting tool and answer from the result, or answer without that claim. Do not mention this note.`;
