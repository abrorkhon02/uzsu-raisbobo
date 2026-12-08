import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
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
const GROUP_TOPIC_ID_RULE = 'must be greater than 1: topic 1 is the General topic';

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
  /** Telegram ids of the people who may read this mailbox. */
  readers: readonly number[];
  /** Confidential (the default) mailboxes are never posted to the group. */
  confidential: boolean;
  /** Forum topic (2 or higher) of the Superheroes group that also receives the summary. */
  groupTopicId?: number;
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

const mailboxSchema = z.object({
  label: z.string({ error: MAILBOX_LABEL_RULE }).regex(MAILBOX_LABEL_PATTERN, MAILBOX_LABEL_RULE),
  address: z.email(ADDRESS_RULE),
  imap: imapSchema,
  readers: z.array(z.number({ error: READERS_RULE }).int(READERS_RULE).positive(READERS_RULE)).min(1, READERS_RULE),
  // A mailbox is private unless the file says otherwise: its summary goes to
  // its readers only.
  confidential: z.boolean({ error: 'must be true or false' }).optional().default(true),
  groupTopicId: z
    .number({ error: 'must be a positive whole number' })
    .int('must be a positive whole number')
    .gt(1, GROUP_TOPIC_ID_RULE)
    .optional(),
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
      if (new Set(mailbox.readers).size !== mailbox.readers.length) {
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
  for (const mailbox of result.data) {
    const person = mailbox.readers.every((id) => known.has(id));
    if (!person) throw new ConfigError(`${MAILBOXES_PATH}: mailbox ${mailbox.label}.readers: ${READER_RULE}`);
    const password = options.env[mailbox.imap.passwordEnv];
    if (password === undefined || password.trim() === '') {
      throw new ConfigError(`${MAILBOXES_PATH}: mailbox ${mailbox.label}.imap.passwordEnv: ${MAIL_PASSWORD_ENV_RULE}`);
    }
  }
  return result.data.map((mailbox) => ({
    label: mailbox.label,
    address: mailbox.address,
    imap: { ...mailbox.imap },
    readers: [...mailbox.readers],
    confidential: mailbox.confidential,
    ...(mailbox.groupTopicId === undefined ? {} : { groupTopicId: mailbox.groupTopicId }),
  }));
}

/** The mailboxes, or null when the file is missing (mail is off then). */
export function loadMailboxes(path = MAILBOXES_PATH, options: MailboxLoadOptions): Mailbox[] | null {
  if (!existsSync(path)) return null;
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
