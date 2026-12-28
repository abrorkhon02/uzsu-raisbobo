import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { ConfigError, describeIssues } from './config';

// The people allowed to talk to the bot, from config/people.json, the
// optional exec fact sheet from config/knowledge.md and the optional member
// fact sheet from config/knowledge.members.md. All three are server-only.

export const PEOPLE_PATH = 'config/people.json';
export const KNOWLEDGE_PATH = 'config/knowledge.md';
/** The fact sheet of the member tier; members never get the exec one. */
export const MEMBER_KNOWLEDGE_PATH = 'config/knowledge.members.md';
/** Longest fact sheet accepted, so the system prompt stays small. */
export const MAX_KNOWLEDGE_CHARS = 20_000;

export interface Person {
  name: string;
  telegramId: number;
  telegramUsername?: string;
  linearEmail: string;
}

/** What Rais may call an exec: the name and never an address, which only people.json proves. */
export type NamedPerson = Omit<Person, 'linearEmail'>;

/** A Telegram username, with or without the leading @. */
export const TELEGRAM_USERNAME_PATTERN = /^@?[A-Za-z0-9_]{4,32}$/;

const personSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'name is required')
    .max(64, 'name is longer than 64 characters')
    .regex(/^[^(),"[\]{}\uFF08\uFF09]+$/u, 'name must not contain brackets, commas or quotes')
    .refine((name) => !/^(unregistered|raisbobo)\b/iu.test(name), 'name must not start with "unregistered" or the bot name'),
  telegramId: z.number({ error: 'telegramId must be a number' }).int('telegramId must be a whole number').positive('telegramId must be positive'),
  telegramUsername: z
    .string()
    .regex(TELEGRAM_USERNAME_PATTERN, 'telegramUsername must be a Telegram username')
    .optional(),
  linearEmail: z.email('linearEmail must be an email address'),
});

const peopleSchema = z
  .array(personSchema, { error: 'must be a JSON array of people' })
  .min(1, 'must list at least one person')
  .superRefine((people, ctx) => {
    const ids = new Set<number>();
    const names = new Set<string>();
    people.forEach((person, index) => {
      if (ids.has(person.telegramId)) ctx.addIssue({ code: 'custom', path: [index, 'telegramId'], message: 'is listed twice' });
      ids.add(person.telegramId);
      const key = normalizeName(person.name);
      if (names.has(key)) ctx.addIssue({ code: 'custom', path: [index, 'name'], message: 'is listed twice' });
      names.add(key);
    });
  });

/** Whether a name from elsewhere keeps the rules people.json holds its names to; names go into prompts. */
export const isPersonName = (name: string): boolean => personSchema.shape.name.safeParse(name).success;

export function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Lookup over the allowlist. */
export class People {
  private readonly byId = new Map<number, Person>();
  private readonly byName = new Map<string, Person>();

  constructor(readonly all: readonly Person[]) {
    for (const person of all) {
      this.byId.set(person.telegramId, person);
      this.byName.set(normalizeName(person.name), person);
    }
  }

  byTelegramId(id: number): Person | undefined {
    return this.byId.get(id);
  }

  byPersonName(name: string): Person | undefined {
    return this.byName.get(normalizeName(name));
  }

  byEmail(email: string): Person | undefined {
    const wanted = email.toLowerCase();
    return this.all.find((p) => p.linearEmail.toLowerCase() === wanted);
  }
}

/** Parses the contents of people.json; errors name the rule, never a value. */
export function parsePeople(json: string): People {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new ConfigError(`${PEOPLE_PATH}: is not valid JSON`);
  }
  const result = peopleSchema.safeParse(raw);
  if (!result.success) throw new ConfigError(`${PEOPLE_PATH}: ${describeIssues(result.error)}`);
  return new People(result.data.map((p) => ({ ...p, name: p.name.trim().replace(/\s+/g, ' ') })));
}

export function loadPeople(path = PEOPLE_PATH): People {
  if (!existsSync(path)) throw new ConfigError(`${PEOPLE_PATH}: is missing`);
  return parsePeople(readFileSync(path, 'utf8'));
}

/** The exec fact sheet, or null when the file does not exist or is empty. */
export function loadKnowledge(path = KNOWLEDGE_PATH): string | null {
  return loadFactSheet(path, KNOWLEDGE_PATH);
}

/** The member fact sheet, or null when the file does not exist or is empty. */
export function loadMemberKnowledge(path = MEMBER_KNOWLEDGE_PATH): string | null {
  return loadFactSheet(path, MEMBER_KNOWLEDGE_PATH);
}

function loadFactSheet(path: string, name: string): string | null {
  if (!existsSync(path)) return null;
  const text = readFileSync(path, 'utf8').trim();
  if (text.length === 0) return null;
  if (text.length > MAX_KNOWLEDGE_CHARS) throw new ConfigError(`${name}: is longer than ${MAX_KNOWLEDGE_CHARS} characters`);
  return text;
}
