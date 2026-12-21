/**
 * Claims an answer may make only when something was looked up in the same turn. The chat history shows the model its own
 * earlier answers, and what they say about meetings, tasks and lists may no longer be true.
 */

/** "I checked", "I looked it up", in English, German and Russian. */
const SAYS_CHECKED = /\bI(?:['’]ve| have)?(?: just| also)? (?:checked|looked|verified|searched)\b|\bich habe [^.!?\n]{0,60}(?:geprüft|nachgesehen|nachgeschaut)\b|(?<!\p{L})я [^.!?\n]{0,30}провери(?:л|ла)(?!\p{L})/iu;

/** The state of a meeting or a task: something that changes without the chat. */
const LIVE_STATE = /\b(?:invitees?|overdue|unassigned|in progress|still open|eingeladen|überfällig)\b|(?<!\p{L})(?:приглаш[её]нн\p{L}*|просрочен\p{L}*)(?!\p{L})/iu;

/** A Linear issue key or the short id of a meeting. */
const RECORD_ID = /\b(?:[A-Z]{2,10}-\d+|(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{8})\b/g;

/** True when an answer written without any lookup claims one, or states a live record the turn's own text did not give. */
export function claimsUnchecked(answer: string, given: string): boolean {
  if (SAYS_CHECKED.test(answer)) return true;
  if (LIVE_STATE.test(answer) && !LIVE_STATE.test(given)) return true;
  return (answer.match(RECORD_ID) ?? []).some((id) => !given.includes(id));
}

/** Sent once in place of an unchecked answer; the person never sees that answer. */
export const CHECK_FIRST = `The person has not seen that answer: it states something as current, or says you checked it, but no tool ran in this turn. Look it up now with the fitting tool and answer from the result, or answer without that claim. Do not mention this note.`;
