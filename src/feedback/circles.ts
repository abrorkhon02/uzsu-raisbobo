import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import type { Clock } from '../clock';
import { ConfigError, describeIssues } from '../config';
import { logError, type Logger } from '../logger';
import type { Circle, Circles, GroupKind } from './routes';

// config/feedback.json: who reads feedback. Server-only. The file names groups and people; who is in a group is asked
// of Telegram, never written down.

export const FEEDBACK_PATH = 'config/feedback.json';

/** How long the members of a group may be reused, and also how long it counts as unreadable after a read that failed. */
export const MEMBERS_FRESH_MS = 60 * 1000;
/** How long one reading of all groups may take: whoever draws a card holds the update loop meanwhile. */
export const MEMBERS_READ_MS = 5 * 1000;

const PERSON_RULE = 'must be a Telegram id (a positive whole number)';
const PEOPLE_RULE = 'must be a list of Telegram ids';
const CHAT_RULE = 'must be a group chat id (a negative whole number)';
const TOPIC_RULE = 'must be a topic id (a positive whole number)';
const CONFIDENTIAL_RULE = 'must be a chatId with a topicId, or a list of at least one Telegram id';

const people = z.array(z.number({ error: PERSON_RULE }).int(PERSON_RULE).positive(PERSON_RULE), { error: PEOPLE_RULE });
const chatId = z.number({ error: CHAT_RULE }).int(CHAT_RULE).negative(CHAT_RULE);
const topicId = z.number({ error: TOPIC_RULE }).int(TOPIC_RULE).positive(TOPIC_RULE);
const topic = z.strictObject({ chatId, topicId });
const country = z.strictObject({ team: topic, confidential: z.union([topic, people.min(1)], { error: CONFIDENTIAL_RULE }).optional() });

const feedbackSchema = z
  .strictObject({
    /** UzSU Global. */
    global: people.min(1, 'must list at least one Telegram id'),
    /** Who reads feedback about UzSU Global itself, by the country of the case; with nobody such a case cannot be sent. */
    aboutGlobal: z.strictObject({ DE: people.default([]), UK: people.default([]), Global: people.default([]) }).default({ DE: [], UK: [], Global: [] }),
    /** People feedback about whom goes to UzSU Global only. */
    globalOnlyAbout: people.default([]),
    /** The bots other than Rais that may be in these groups. Telegram counts them among the members. */
    bots: people.default([]),
    starChamber: z.strictObject({ chatId, topicId: topicId.optional() }),
    countries: z.strictObject({ DE: country, UK: country }),
  })
  .superRefine(({ global, aboutGlobal, starChamber, countries }, ctx) => {
    for (const key of ['DE', 'UK', 'Global'] as const) {
      aboutGlobal[key].forEach((person, index) => {
        if (global.includes(person)) ctx.addIssue({ code: 'custom', path: ['aboutGlobal', key, index], message: 'must not be a person listed in global' });
      });
    }
    // One chat has one audience: a confidential topic inside a leadership group would be open to all of it.
    const seen = new Set([starChamber.chatId]);
    for (const key of ['DE', 'UK'] as const) {
      for (const field of ['team', 'confidential'] as const) {
        const place = countries[key][field];
        if (place === undefined || Array.isArray(place)) continue;
        if (seen.has(place.chatId)) ctx.addIssue({ code: 'custom', path: ['countries', key, field, 'chatId'], message: 'must not be a chat that is listed before' });
        seen.add(place.chatId);
      }
    }
  });

export type FeedbackConfig = z.infer<typeof feedbackSchema>;

/** Names the wrong field, never its value. */
export function parseFeedback(raw: unknown): FeedbackConfig {
  const result = feedbackSchema.safeParse(raw);
  if (!result.success) throw new ConfigError(`${FEEDBACK_PATH}: ${describeIssues(result.error)}`);
  return result.data;
}

/** The settings, or null without the file, which turns feedback off. A file that is present but wrong stops the start. */
export function loadFeedback(path = FEEDBACK_PATH): FeedbackConfig | null {
  if (!existsSync(path)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new ConfigError(`${FEEDBACK_PATH}: is not valid JSON`);
  }
  return parseFeedback(raw);
}

/** The groups that get cards. */
export function groupsOf({ starChamber, countries }: FeedbackConfig): { chatId: number; topicId: number | null }[] {
  const places = [starChamber, ...[countries.DE, countries.UK].flatMap(({ team, confidential }) => [team, confidential])];
  return places.flatMap((place) => (place === undefined || Array.isArray(place) ? [] : [{ chatId: place.chatId, topicId: place.topicId ?? null }]));
}

/**
 * Everyone who is in the chat now, bots left out. Must reject when it cannot be sure that nobody is missing: a member
 * it leaves out would read feedback about themselves in that group. Nobody waits for the answer once `signal` is aborted.
 */
export type MembersOf = (chatId: number, signal: AbortSignal) => Promise<readonly number[]>;

/**
 * The circles as they are now. What a read gave is reused for less than MEMBERS_FRESH_MS, a failed one too: it leaves the
 * members unknown, which only narrows the readers. `limit` starts the time one read may take.
 */
export function liveCircles({
  config,
  membersOf,
  clock,
  logger,
  limit = () => AbortSignal.timeout(MEMBERS_READ_MS),
}: {
  config: FeedbackConfig;
  membersOf: MembersOf;
  clock: Clock;
  logger: Logger;
  limit?: () => AbortSignal;
}): () => Promise<Circles> {
  // The age counts from the question, not from the answer.
  const asked = new Map<number, { at: number; members: Promise<ReadonlySet<number> | null> }>();

  function membersNow(chat: number, signal: AbortSignal): Promise<ReadonlySet<number> | null> {
    const now = clock().getTime();
    const known = asked.get(chat);
    if (known !== undefined && now - known.at < MEMBERS_FRESH_MS) return known.members;
    const members = read(chat, signal);
    asked.set(chat, { at: now, members });
    return members;
  }

  async function read(chat: number, signal: AbortSignal): Promise<ReadonlySet<number> | null> {
    const late = new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true }));
    try {
      return new Set(await Promise.race([membersOf(chat, signal), late]));
    } catch (error) {
      logError(logger, error, 'feedback_members_unread');
      return null;
    }
  }

  const group = async (kind: GroupKind, place: { chatId: number; topicId?: number }, signal: AbortSignal): Promise<Circle> => ({
    place: { kind, chatId: place.chatId, topicId: place.topicId ?? null },
    members: await membersNow(place.chatId, signal),
  });

  async function countryNow({ team, confidential }: FeedbackConfig['countries']['DE'], signal: AbortSignal): Promise<Circles['countries']['DE']> {
    const [open, closed] = await Promise.all([
      group('TEAM', team, signal),
      confidential === undefined ? null : Array.isArray(confidential) ? { place: null, members: new Set(confidential) } : group('CONFIDENTIAL', confidential, signal),
    ]);
    return { team: open, confidential: closed };
  }

  return async () => {
    // One limit for all groups together.
    const signal = limit();
    const [starChamber, DE, UK] = await Promise.all([group('STAR', config.starChamber, signal), countryNow(config.countries.DE, signal), countryNow(config.countries.UK, signal)]);
    const { global, aboutGlobal, globalOnlyAbout } = config;
    return { global, aboutGlobal, globalOnlyAbout, starChamber, countries: { DE, UK } };
  };
}
