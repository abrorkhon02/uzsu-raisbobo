import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { ACCESS_PATH } from '../accessRegister';
import { ConfigError, describeIssues } from '../config';
import type { People } from '../people';

// The mailboxes RaisBobo may read, from config/mailboxes.json. The file is
// server-only and gitignored; a missing file turns mail off. A mailbox never
// carries its password: only the name of the environment variable that holds
// it is stored here, and the password is read where the connection is made.

export const MAILBOXES_PATH = 'config/mailboxes.json';
export const MAILBOX_LABEL_PATTERN = /^[A-Z0-9_]{1,20}$/;
export const MAILBOX_LABEL_RULE = 'label must be 1 to 20 characters of A-Z, 0-9 and _';
export const MAIL_PASSWORD_ENV_PATTERN = /^MAIL_PASSWORD_[A-Z0-9_]+$/;
export const MAIL_PASSWORD_ENV_RULE = 'must name a MAIL_PASSWORD_<LABEL> variable that is set';
const ADDRESS_RULE = 'must be an email address';
const HOST_RULE = 'must be a host name without spaces';
const PORT_RULE = 'must be a whole number from 1 to 65535';
const USER_RULE = 'must be a login name without spaces';
const READERS_RULE = 'must list at least one Telegram id';
const READER_RULE = 'every reader must be a person in people.json';
const DUPLICATE_READER_RULE = 'must not list the same person twice';
const DUPLICATE_LABEL_RULE = 'is listed twice';
const GROUP_TOPIC_RULE = 'is not allowed on a confidential mailbox';
const ALERTS_CHAT_RULE = 'must be a supergroup chat id starting with -100';
const ALERTS_TOPIC_RULE = 'must be a whole number greater than 1: topic 1 is the General topic';
const GROUP_TOPIC_ID_RULE = 'must be greater than 1: topic 1 is the General topic';
const REGISTER_READERS_RULE = 'readers must not be set while config/access.json exists: list them in its mail field';
const REGISTER_MAILBOX_RULE = 'needs readers in the mail field of config/access.json';
const REGISTER_LABEL_RULE = 'names no mailbox in config/mailboxes.json';

/** One server-side mailbox: where it is reached and who may read it. */
export interface Mailbox {
  label: string;
  address: string;
  imap: {
    host: string;
    port: number;
    user: string;
    /** Name of the environment variable with the password; never the password. */
    passwordEnv: string;
  };
  /** Telegram ids of the people who may read this mailbox: the access register's list when it exists, otherwise the file's. */
  readers: readonly number[];
  /**
   * Confidential (the default) mailboxes get no Superheroes digest topic. It does not limit `alerts`: pointing a
   * confidential mailbox's alerts at a chat (the HR example) is the owner's deliberate choice.
   */
  confidential: boolean;
  /** Forum topic (2 or higher) of the Superheroes group that also receives the summary. */
  groupTopicId?: number;
  /** When set, important mail is posted to this chat every 15 minutes, instead of the twice-daily digest. */
  alerts?: MailAlerts;
}

/** Where a mailbox posts its important mail: a chat and optionally one forum topic of it. */
export interface MailAlerts {
  chatId: number;
  /** Forum topic (2 or higher) of the chat. */
  topicId?: number;
}

const imapSchema = z.object({
  host: z
    .string({ error: `host ${HOST_RULE}` })
    .min(1, `host ${HOST_RULE}`)
    .max(253, `host ${HOST_RULE}`)
    .regex(/^\S+$/, `host ${HOST_RULE}`),
  port: z
    .number({ error: `port ${PORT_RULE}` })
    .int(`port ${PORT_RULE}`)
    .min(1, `port ${PORT_RULE}`)
    .max(65_535, `port ${PORT_RULE}`)
    .default(993),
  user: z
    .string({ error: `user ${USER_RULE}` })
    .min(1, `user ${USER_RULE}`)
    .max(320, `user ${USER_RULE}`)
    .regex(/^\S+$/, `user ${USER_RULE}`),
  passwordEnv: z.string({ error: `passwordEnv ${MAIL_PASSWORD_ENV_RULE}` }).regex(MAIL_PASSWORD_ENV_PATTERN, MAIL_PASSWORD_ENV_RULE),
});

const alertsSchema = z.object({
  chatId: z
    .number({ error: `chatId ${ALERTS_CHAT_RULE}` })
    .int(`chatId ${ALERTS_CHAT_RULE}`)
    .refine((id) => /^-100\d{6,}$/.test(String(id)), `chatId ${ALERTS_CHAT_RULE}`),
  topicId: z
    .number({ error: `topicId ${ALERTS_TOPIC_RULE}` })
    .int(`topicId ${ALERTS_TOPIC_RULE}`)
    .gt(1, `topicId ${ALERTS_TOPIC_RULE}`)
    .optional(),
});

const mailboxSchema = z.object({
  label: z.string({ error: MAILBOX_LABEL_RULE }).regex(MAILBOX_LABEL_PATTERN, MAILBOX_LABEL_RULE),
  address: z.email(ADDRESS_RULE),
  imap: imapSchema,
  // Required without the access register; rejected with it, which owns the readers then.
  readers: z.array(z.number({ error: READERS_RULE }).int(READERS_RULE).positive(READERS_RULE)).min(1, READERS_RULE).optional(),
  // A mailbox is private unless the file says otherwise: its summary goes to
  // its readers only.
  confidential: z.boolean({ error: 'must be true or false' }).optional().default(true),
  groupTopicId: z
    .number({ error: 'must be a positive whole number' })
    .int('must be a positive whole number')
    .gt(1, GROUP_TOPIC_ID_RULE)
    .optional(),
  alerts: alertsSchema.optional(),
});

const mailboxesSchema = z
  .array(mailboxSchema, { error: 'must be a JSON array of mailboxes' })
  .min(1, 'must list at least one mailbox')
  .superRefine((mailboxes, ctx) => {
    const labels = new Set<string>();
    mailboxes.forEach((mailbox, index) => {
      if (labels.has(mailbox.label)) {
        ctx.addIssue({ code: 'custom', path: [index, 'label'], message: `mailbox ${mailbox.label}: ${DUPLICATE_LABEL_RULE}` });
      }
      labels.add(mailbox.label);
      if (mailbox.readers && new Set(mailbox.readers).size !== mailbox.readers.length) {
        ctx.addIssue({ code: 'custom', path: [index, 'readers'], message: `mailbox ${mailbox.label}.readers: ${DUPLICATE_READER_RULE}` });
      }
      if (mailbox.confidential && mailbox.groupTopicId !== undefined) {
        ctx.addIssue({ code: 'custom', path: [index, 'groupTopicId'], message: `mailbox ${mailbox.label}: groupTopicId ${GROUP_TOPIC_RULE}` });
      }
    });
  });

export interface MailboxLoadOptions {
  people: People;
  /** The environment holding the passwords; only the variable names are read here. */
  env: Record<string, string | undefined>;
  /**
   * The readers per mailbox label from the access register, present only
   * while config/access.json exists. Every mailbox then takes its readers from
   * here, and readers in mailboxes.json are refused.
   */
  registerReaders?: ReadonlyMap<string, readonly number[]>;
}

/**
 * Parses the contents of mailboxes.json. Errors name the mailbox label and
 * the rule, never a password, an address or any other value.
 */
export function parseMailboxes(json: string, options: MailboxLoadOptions): Mailbox[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new ConfigError(`${MAILBOXES_PATH}: is not valid JSON`);
  }
  const result = mailboxesSchema.safeParse(raw);
  if (!result.success) throw new ConfigError(`${MAILBOXES_PATH}: ${describeIssues(result.error)}`);

  const known = new Set(options.people.all.map((person) => person.telegramId));
  const register = options.registerReaders;
  const readersOf = new Map<string, readonly number[]>();
  for (const mailbox of result.data) {
    let readers: readonly number[];
    if (register) {
      if (mailbox.readers !== undefined) throw new ConfigError(`${MAILBOXES_PATH}: mailbox ${mailbox.label}: ${REGISTER_READERS_RULE}`);
      const listed = register.get(mailbox.label);
      if (listed === undefined || listed.length === 0) {
        throw new ConfigError(`${MAILBOXES_PATH}: mailbox ${mailbox.label}: ${REGISTER_MAILBOX_RULE}`);
      }
      readers = listed;
    } else {
      if (mailbox.readers === undefined) throw new ConfigError(`${MAILBOXES_PATH}: mailbox ${mailbox.label}.readers: ${READERS_RULE}`);
      readers = mailbox.readers;
    }
    if (!readers.every((id) => known.has(id))) throw new ConfigError(`${MAILBOXES_PATH}: mailbox ${mailbox.label}.readers: ${READER_RULE}`);
    readersOf.set(mailbox.label, readers);
    const password = options.env[mailbox.imap.passwordEnv];
    if (password === undefined || password.trim() === '') {
      throw new ConfigError(`${MAILBOXES_PATH}: mailbox ${mailbox.label}.imap.passwordEnv: ${MAIL_PASSWORD_ENV_RULE}`);
    }
  }
  for (const label of register?.keys() ?? []) {
    if (!readersOf.has(label)) throw new ConfigError(`${ACCESS_PATH}: mail.${label}: ${REGISTER_LABEL_RULE}`);
  }
  return result.data.map((mailbox) => ({
    label: mailbox.label,
    address: mailbox.address,
    imap: { ...mailbox.imap },
    readers: [...readersOf.get(mailbox.label)!],
    confidential: mailbox.confidential,
    ...(mailbox.groupTopicId === undefined ? {} : { groupTopicId: mailbox.groupTopicId }),
    ...(mailbox.alerts === undefined
      ? {}
      : {
          alerts: {
            chatId: mailbox.alerts.chatId,
            ...(mailbox.alerts.topicId === undefined ? {} : { topicId: mailbox.alerts.topicId }),
          },
        }),
  }));
}

/**
 * The mailboxes, or null when the file is missing (mail is off then). A
 * register that names a mailbox while the file is missing stops the start.
 */
export function loadMailboxes(path = MAILBOXES_PATH, options: MailboxLoadOptions): Mailbox[] | null {
  if (!existsSync(path)) {
    const [label] = options.registerReaders?.keys() ?? [];
    if (label !== undefined) throw new ConfigError(`${ACCESS_PATH}: mail.${label}: ${REGISTER_LABEL_RULE}`);
    return null;
  }
  return parseMailboxes(readFileSync(path, 'utf8'), options);
}

/** The password of one mailbox, read at connection time and never stored. */
export function mailboxPassword(mailbox: Mailbox, env: Record<string, string | undefined>): string {
  const password = env[mailbox.imap.passwordEnv];
  if (password === undefined || password.trim() === '') {
    throw new ConfigError(`${MAILBOXES_PATH}: mailbox ${mailbox.label}.imap.passwordEnv: ${MAIL_PASSWORD_ENV_RULE}`);
  }
  return password;
}
