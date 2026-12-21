import type { AnswerTurnDeps } from '../bot/answerTurn';
import { checkEmails } from '../calendar/meetings';
import { hasNoAt } from '../register/fields';

export type DetailsAction = 'get' | 'save';

const FIELDS = ['name', 'email', 'position'] as const;
type DetailsField = (typeof FIELDS)[number];

/** The result of one details form call: a body to send, a refusal that answers the one 403 body, or the fields that do not pass. */
export type DetailsOutcome = { kind: 'ok'; body: unknown } | { kind: 'refused' } | { kind: 'invalid'; fields: DetailsField[] };

/** The shortest and longest name and position, in characters. */
const MIN_CHARS = 2;
const MAX_CHARS = 64;
/** Control characters, line separators, lone surrogates, and format characters (bidi overrides, zero-width spaces) except the joiners that scripts and emoji need. */
const UNPRINTABLE = /(?![\u200C\u200D])[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

/** The value as it is stored, or null when it does not pass. */
function accepted(field: DetailsField, value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (UNPRINTABLE.test(text)) return null;
  if (field === 'email') return checkEmails([text]).ok ? text : null;
  const chars = [...text].length;
  return chars >= MIN_CHARS && chars <= MAX_CHARS && hasNoAt(text) ? text : null;
}

/**
 * One call of the details form, for a user already verified from initData. The tier is read fresh and only a person with
 * one passes. The form opens with what the person typed before, else with their register entry; an entry tied to the
 * account by its username alone keeps its email back, since it may be another person's. A saved form resumes the
 * question that waited for it.
 */
export async function detailsCall(deps: Pick<AnswerTurnDeps, 'access' | 'details' | 'store' | 'clock'>, action: DetailsAction, userId: number, body: Record<string, unknown>): Promise<DetailsOutcome> {
  if ((await deps.access.tier(userId, { fresh: true })).kind === 'none') return { kind: 'refused' };
  if (action === 'get') {
    const typed = await deps.store.getMemberDetails(userId);
    if (typed !== null) return { kind: 'ok', body: { name: typed.fullName, email: typed.email, position: typed.position, saved: true } };
    const entry = await deps.store.findRegisterPersonByContact({ telegramId: userId });
    const email = entry === null || entry.telegramIdByUsername ? null : entry.email;
    return { kind: 'ok', body: { name: entry?.name ?? '', email: email ?? '', position: entry?.role ?? '', saved: false } };
  }
  const [name, email, position] = [accepted('name', body.name), accepted('email', body.email), accepted('position', body.position)];
  if (name === null || email === null || position === null) {
    const values = { name, email, position };
    return { kind: 'invalid', fields: FIELDS.filter((field) => values[field] === null) };
  }
  await deps.store.saveMemberDetails({ telegramId: userId, fullName: name, email, position, now: deps.clock() });
  return { kind: 'ok', body: { state: 'saved', waiting: deps.details.submitted(userId) } };
}
