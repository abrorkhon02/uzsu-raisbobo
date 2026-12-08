import type { Access, AccessStatus } from '../access';
import type { Mailbox } from './config';

// The one rule every mail path uses: a person reaches a mailbox only in the
// private chat with that person, only when their Telegram id is in the
// mailbox's readers, and only while the ordinary access check (people.json
// and current Superheroes membership) allows them. Any group chat is always
// empty, whoever asks.

export interface MailChat {
  id: number;
  type: string;
}

export interface MailAccessOptions {
  /** The bot's access check: people.json plus live Superheroes membership. */
  access: Pick<Access, 'allowedPerson' | 'status'>;
  mailboxes: readonly Mailbox[];
}

export class MailAccess {
  constructor(private readonly options: MailAccessOptions) {}

  /** The mailboxes this person may read in this chat right now; empty everywhere else. */
  async mailboxesFor(askerId: number, chat: MailChat): Promise<readonly Mailbox[]> {
    if (chat.type !== 'private' || chat.id !== askerId) return [];
    const candidates = this.options.mailboxes.filter((mailbox) => mailbox.readers.includes(askerId));
    if (candidates.length === 0) return [];
    const person = await this.options.access.allowedPerson(askerId);
    return person === null ? [] : candidates;
  }

  /**
   * Whether a reader may read at all right now. `unknown` is a failed
   * membership lookup: the interactive paths fail closed, while the watch
   * must tell it apart from `denied` and retry later instead of skipping.
   */
  async readerStatus(askerId: number): Promise<AccessStatus> {
    if (!this.options.mailboxes.some((mailbox) => mailbox.readers.includes(askerId))) return 'denied';
    return this.options.access.status(askerId);
  }
}
