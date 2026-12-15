import { loadApplicationRoutes, type ApplicationRoute } from './applications/routes';
import { fallbackRegister, loadAccessRegister, type AccessRegister } from './accessRegister';
import type { Env } from './config';
import { loadMailboxes, MAILBOXES_PATH, type Mailbox } from './mail/config';
import { loadKnowledge, loadMemberKnowledge, loadPeople, type People } from './people';

/** The server-side config files, loaded and cross-checked once. Startup and the smoke check both read them through here. */
export interface RuntimeConfig {
  people: People;
  /** The exec fact sheet; null when the file is missing or empty. */
  knowledge: string | null;
  /** The member fact sheet; null when the file is missing or empty, and always null without the access register (the member tier needs it). */
  memberKnowledge: string | null;
  /** The register from config/access.json; null when the file is missing and the fallback applies. */
  accessRegister: AccessRegister | null;
  /** The register in force: the file's, or the fallback built from people.json and the mailboxes file. */
  register: AccessRegister;
  /** The mailboxes; null when the file is missing and mail is off. */
  mailboxes: Mailbox[] | null;
  /** The application alert routes; null when the file is missing and alerts are off. */
  applicationRoutes: ApplicationRoute[] | null;
}

/**
 * A missing access register keeps people.json plus Superheroes; an invalid
 * one throws. A missing mailboxes file turns mail off; a malformed one
 * throws. With the register, the mailbox readers come from it, every
 * application route recipient must be an exec of the register, and the member
 * fact sheet is read; without it the member tier is off and the sheet is not
 * read, so an invalid one does not stop the start.
 */
export function loadRuntimeConfig(env: Pick<Env, 'GROUP_CHAT_ID' | 'BRIEF_TELEGRAM_ID'>, processEnv: Record<string, string | undefined>): RuntimeConfig {
  const people = loadPeople();
  const knowledge = loadKnowledge();
  const briefOption = env.BRIEF_TELEGRAM_ID === undefined ? {} : { briefTelegramId: env.BRIEF_TELEGRAM_ID };
  const accessRegister = loadAccessRegister({ people, groupChatId: env.GROUP_CHAT_ID, ...briefOption });
  const memberKnowledge = accessRegister === null ? null : loadMemberKnowledge();
  const applicationRoutes = loadApplicationRoutes({ people, ...(accessRegister === null ? {} : { exec: accessRegister.exec }) });
  const mailboxes = loadMailboxes(MAILBOXES_PATH, {
    people,
    env: processEnv,
    ...(accessRegister === null ? {} : { registerReaders: accessRegister.mail }),
  });
  const register = accessRegister ?? fallbackRegister({ people, groupChatId: env.GROUP_CHAT_ID, ...briefOption, mailboxes });
  return { people, knowledge, memberKnowledge, accessRegister, register, mailboxes, applicationRoutes };
}
