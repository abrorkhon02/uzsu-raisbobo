import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import type { Clock } from '../clock';
import { ConfigError, describeIssues } from '../config';
import { logError, type Logger } from '../logger';
import type { Circle, Circles, GroupKind } from './routes';

// config/feedback.json: who reads feedback. Server-only. The file names groups and people; who is in a group is asked
// of Telegram, never written down.

export const FEEDBACK_PATH = 'config/feedback.json';

/** How long the members of a group may be reused. */
export const MEMBERS_FRESH_MS = 60 * 1000;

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

/**
 * Everyone who is in the chat now, bots left out. Must reject when it cannot be sure that nobody is missing: a member
 * it leaves out would read feedback about themselves in that group.
 */
export type MembersOf = (chatId: number) => Promise<readonly number[]>;

/** The circles as they are now. Members are reused for less than MEMBERS_FRESH_MS; a failed read is never reused and leaves the members unknown. */
export function liveCircles({ config, membersOf, clock, logger }: { config: FeedbackConfig; membersOf: MembersOf; clock: Clock; logger: Logger }): () => Promise<Circles> {
  // The age counts from the question, not from the answer.
  const asked = new Map<number, { at: number; members: Promise<ReadonlySet<number> | null> }>();

  function membersNow(chat: number): Promise<ReadonlySet<number> | null> {
    const now = clock().getTime();
    const known = asked.get(chat);
    if (known !== undefined && now - known.at < MEMBERS_FRESH_MS) return known.members;
    const entry = { at: now, members: read(chat) };
    asked.set(chat, entry);
    void entry.members.then((members) => {
      if (members === null && asked.get(chat) === entry) asked.delete(chat);
    });
    return entry.members;
  }

  async function read(chat: number): Promise<ReadonlySet<number> | null> {
    try {
      return new Set(await membersOf(chat));
    } catch (error) {
      logError(logger, error, 'feedback_members_unread');
      return null;
    }
  }

  const group = async (kind: GroupKind, place: { chatId: number; topicId?: number }): Promise<Circle> => ({
    place: { kind, chatId: place.chatId, topicId: place.topicId ?? null },
    members: await membersNow(place.chatId),
  });

  async function countryNow({ team, confidential }: FeedbackConfig['countries']['DE']): Promise<Circles['countries']['DE']> {
    const [open, closed] = await Promise.all([
      group('TEAM', team),
      confidential === undefined ? null : Array.isArray(confidential) ? { place: null, members: new Set(confidential) } : group('CONFIDENTIAL', confidential),
    ]);
    return { team: open, confidential: closed };
  }

  return async () => {
    const [starChamber, DE, UK] = await Promise.all([group('STAR', config.starChamber), countryNow(config.countries.DE), countryNow(config.countries.UK)]);
    const { global, aboutGlobal, globalOnlyAbout } = config;
    return { global, aboutGlobal, globalOnlyAbout, starChamber, countries: { DE, UK } };
  };
}
