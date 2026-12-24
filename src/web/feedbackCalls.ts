import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AnswerTurnDeps } from '../bot/answerTurn';
import { namesPeople, type FeedbackDesk } from '../feedback/desk';
import { factsOf } from '../feedback/draftCard';
import { isReference } from '../feedback/keys';
import { NAME_MIN, type Concerned } from '../feedback/people';
import { CASE_COUNTRIES, CASE_KINDS, type CaseCountry, type CaseFacts, type CaseKind, type Readers } from '../feedback/routes';
import { stateEvent } from '../feedback/senderCard';
import { NAME_MAX, SENDER_TEXT_MAX, SUBJECTS_MAX, type Sender, type SenderCase, type SenderProof } from '../feedback/types';
import type { ChatOutcome } from './chat';
import { admitted } from './noteCalls';

export interface FeedbackCallDeps {
  answer: Pick<AnswerTurnDeps, 'access'>;
  desk: FeedbackDesk;
  now: () => Date;
  /** Counts one search for a person, one look with a key or one change by this person; false over the limit. */
  mayCall: (userId: number) => boolean;
}

type Body = Record<string, unknown>;
type Op = 'start' | 'check' | 'people' | 'readers' | 'send' | 'cases' | 'case' | 'details' | 'withdraw';

/** How long, and for how many sends, the outcome is held for the same request. */
const HELD_MS = 10 * 60 * 1000;
const HELD_MAX = 1000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const isId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const BAD_REQUEST: ChatOutcome = { kind: 'bad_request' };
const LIMITED: ChatOutcome = { kind: 'limited' };
const ok = (body: Body): ChatOutcome => ({ kind: 'ok', body });

/** What the page says of a case beside its text. */
interface Draft {
  kind: CaseKind;
  country: CaseCountry;
  globalOnly: boolean;
  /** People of the register by their id there, others by the name as it is written. */
  persons: readonly ({ id: string } | { name: string })[];
}

function personOf(value: unknown): Draft['persons'][number] | null {
  if (typeof value !== 'object' || value === null) return null;
  const { id, name } = value as { id?: unknown; name?: unknown };
  if (name === undefined) return isId(id) ? { id } : null;
  if (id !== undefined || typeof name !== 'string') return null;
  const written = name.trim();
  return written.length < NAME_MIN || written.length > NAME_MAX ? null : { name: written };
}

function draftOf({ kind, country, globalOnly, persons }: Body): Draft | null {
  const knownKind = CASE_KINDS.find((known) => known === kind);
  const knownCountry = CASE_COUNTRIES.find((known) => known === country);
  if (knownKind === undefined || knownCountry === undefined || typeof globalOnly !== 'boolean' || !Array.isArray(persons) || persons.length > SUBJECTS_MAX) return null;
  const read = persons.map(personOf);
  return read.includes(null) ? null : { kind: knownKind, country: knownCountry, globalOnly, persons: read as Draft['persons'] };
}

/** A proof that is malformed goes on as a key no case has, so that it is answered like one at every step. */
function proofOf(telegramId: number, { reference, key }: Body): SenderProof {
  if (key === undefined && typeof reference === 'string' && isReference(reference)) return { telegramId, reference };
  return { key: reference === undefined && typeof key === 'string' ? key : '' };
}

/** A case as its sender sees it: no reader, no word on whom it concerns, and nothing that says there are notes. */
function shownCase(shown: SenderCase): Body {
  const { reference, kind, country, anonymous, status, body, submittedOn, events } = shown;
  return {
    reference,
    kind,
    country,
    anonymous,
    status,
    result: stateEvent(shown)?.text ?? null,
    text: body,
    day: submittedOn,
    entries: events.flatMap((event) => (event.kind === 'SENDER_ADDITION' || event.kind === 'PUBLIC_REPLY' ? [{ by: event.kind === 'PUBLIC_REPLY' ? 'team' : 'you', text: event.text, day: event.on }] : [])),
  };
}

/** The sends of the last minutes by the id the page gave each, and never by who asked: an outcome can hold an access key. */
class HeldSends {
  private readonly held = new Map<string, { at: number; outcome: Promise<ChatOutcome> }>();

  constructor(private readonly now: () => number) {}

  /** Runs `work` once for a request. An outcome that stored no case is not held, so the same request may try again. */
  once(request: string, work: () => Promise<ChatOutcome>): Promise<ChatOutcome> {
    const at = this.now();
    for (const [id, entry] of this.held) if (at - entry.at >= HELD_MS) this.held.delete(id);
    const before = this.held.get(request);
    if (before !== undefined) return before.outcome;
    while (this.held.size >= HELD_MAX) this.held.delete(this.held.keys().next().value!);
    const entry = { at, outcome: work() };
    this.held.set(request, entry);
    const drop = (): void => {
      if (this.held.get(request) === entry) this.held.delete(request);
    };
    // Frees the memory of the key when no later send does.
    setTimeout(drop, HELD_MS).unref();
    entry.outcome.then((outcome) => {
      if (outcome.kind !== 'ok' || (outcome.body as Body).state !== 'sent') drop();
    }, drop);
    return entry.outcome;
  }
}

/** The one call of the feedback form and of "My cases"; `op` in its body says what is asked. */
export function feedbackCalls({ answer, desk, now, mayCall }: FeedbackCallDeps): (sender: Sender, body: Body) => Promise<ChatOutcome> {
  const secret = randomBytes(32);
  const sends = new HeldSends(() => now().getTime());

  /** Stands for the readers this person was shown, so the page holds no id and cannot claim to have shown somebody else. */
  const sealOf = (person: number, readers: readonly number[]): string =>
    createHmac('sha256', secret).update(`${person}:${readers.toSorted((a, b) => a - b).join()}`).digest('base64url');
  const fits = (shown: string, seal: string): boolean => Buffer.byteLength(shown) === seal.length && timingSafeEqual(Buffer.from(shown), Buffer.from(seal));

  /** The case as the store takes it, with each person read again; null when one is not in the register any more. */
  const factsFor = async ({ persons, ...draft }: Draft, text: string) => {
    const found: Concerned[] = [];
    for (const person of persons) {
      const read = 'id' in person ? await desk.registered(person.id) : await desk.written(person.name);
      if (read === null) return null;
      found.push(read);
    }
    return factsOf({ ...draft, body: text, concerned: found });
  };

  const seenBy = async (person: number, facts: CaseFacts, readers: Readers): Promise<Body> => {
    const names = await desk.readerNames(person, facts, readers);
    return { readers: names, named: namesPeople(names), shown: sealOf(person, readers.readers) };
  };

  const sendOnce = async (sender: Sender, draft: Draft, text: string, anonymous: boolean, shown: string): Promise<ChatOutcome> => {
    const { telegramId } = sender;
    // The readers would read the key.
    if (await desk.holdsKey([text, ...draft.persons.flatMap((person) => ('name' in person ? [person.name] : []))])) return ok({ state: 'holds_key' });
    const facts = await factsFor(draft, text);
    if (facts === null) return BAD_REQUEST;
    const routing = await desk.routing(facts);
    if (routing.state === 'no_reader') return ok({ state: 'no_reader' });
    if (!fits(shown, sealOf(telegramId, routing.readers))) return ok({ state: 'readers_changed', ...(await seenBy(telegramId, facts, routing)) });
    const result = await desk.submit(facts, sender, anonymous, routing.readers);
    if (result.state === 'readers_changed') return ok({ state: 'readers_changed', ...(await seenBy(telegramId, facts, result.routing)) });
    if (result.state !== 'sent') return ok({ state: result.state });
    return ok(result.key === null ? { state: 'sent', reference: result.reference } : { state: 'sent', key: result.key });
  };

  const ops: Record<Op, (sender: Sender, body: Body) => Promise<ChatOutcome>> = {
    start: async ({ telegramId }) => ok({ country: await desk.countryOf(telegramId), kinds: CASE_KINDS, textMax: SENDER_TEXT_MAX, subjectsMax: SUBJECTS_MAX }),

    /** Whether a text holds an access key, for a page that hands words on through storage. Counted, since it tells whether a key is one. */
    async check({ telegramId }, { text }) {
      if (typeof text !== 'string') return BAD_REQUEST;
      if (!mayCall(telegramId)) return LIMITED;
      return ok({ holds: await desk.holdsKey([text]) });
    },

    async people({ telegramId }, { name }) {
      if (typeof name !== 'string' || name.length > NAME_MAX) return BAD_REQUEST;
      if (!mayCall(telegramId)) return LIMITED;
      return ok({ people: ((await desk.matches(telegramId, name)) ?? []).map((person) => ({ id: person.id, name: person.name })) });
    },

    async readers({ telegramId }, body) {
      const draft = draftOf(body);
      const facts = draft === null ? null : await factsFor(draft, '');
      if (facts === null) return BAD_REQUEST;
      const routing = await desk.routing(facts);
      return ok(routing.state === 'no_reader' ? { state: 'no_reader' } : await seenBy(telegramId, facts, routing));
    },

    async send(sender, body) {
      const { request, text, anonymous, shown } = body;
      const draft = draftOf(body);
      if (draft === null || !isId(request) || typeof text !== 'string' || typeof anonymous !== 'boolean' || typeof shown !== 'string') return BAD_REQUEST;
      return sends.once(request, () => sendOnce(sender, draft, text, anonymous, shown));
    },

    async cases({ telegramId }) {
      const cases = await desk.casesOf(telegramId);
      return ok({ cases: cases.map(({ reference, kind, status, body, submittedOn }) => ({ reference, kind, status, text: body, day: submittedOn })) });
    },

    async case({ telegramId }, body) {
      const proof = proofOf(telegramId, body);
      if ('key' in proof && !mayCall(telegramId)) return LIMITED;
      const result = await desk.ofSender(proof);
      return ok(result.state === 'done' ? { state: 'done', case: shownCase(result.case) } : { state: result.state });
    },

    async details({ telegramId }, body) {
      const { text } = body;
      if (typeof text !== 'string') return BAD_REQUEST;
      if (!mayCall(telegramId)) return LIMITED;
      if (await desk.holdsKey([text])) return ok({ state: 'holds_key' });
      const result = await desk.addDetails(proofOf(telegramId, body), text);
      return ok(result.state === 'done' ? { state: 'done', case: shownCase(result.case) } : { state: result.state });
    },

    async withdraw({ telegramId }, body) {
      if (!mayCall(telegramId)) return LIMITED;
      const result = await desk.withdraw(proofOf(telegramId, body));
      return ok(result.state === 'done' ? { state: 'done', case: shownCase(result.case) } : { state: result.state });
    },
  };

  return (sender, body) =>
    admitted(answer.access, sender.telegramId, async () => {
      const { op } = body;
      return typeof op === 'string' && Object.hasOwn(ops, op) ? ops[op as Op](sender, body) : BAD_REQUEST;
    });
}
