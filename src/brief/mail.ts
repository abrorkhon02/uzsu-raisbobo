import type { Mailbox } from '../mail/config';
import type { MailClient } from '../mail/types';
import type { BriefMailboxLine, BriefMailSection } from './types';

// The MAIL section of the morning brief: unread counts of the mailboxes
// whose readers name the brief recipient. Counts only, never a subject,
// sender or piece of mail text. A mailbox that cannot be read says so on
// its own line and never stops the rest of the brief.

export const MAIL_BRIEF_DAYS = 7;
export const MAIL_BRIEF_WAITING_HOURS = 48;

export interface BriefMailOptions {
  mailboxes: readonly Mailbox[];
  /** BRIEF_TELEGRAM_ID: the person the brief is sent to. */
  recipientId: number;
  clientFor: (mailbox: Mailbox) => MailClient;
}

/** The section for one recipient; null when no mailbox names them. */
export async function readMail(options: BriefMailOptions): Promise<BriefMailSection | null> {
  const mine = options.mailboxes.filter((mailbox) => mailbox.readers.includes(options.recipientId));
  if (mine.length === 0) return null;
  const lines = await Promise.all(
    mine.map(async (mailbox): Promise<BriefMailboxLine> => {
      try {
        const counts = await options.clientFor(mailbox).unreadSummary(MAIL_BRIEF_DAYS, MAIL_BRIEF_WAITING_HOURS);
        return { label: mailbox.label, unread: { unread: counts.unread, waiting: counts.waiting } };
      } catch {
        return { label: mailbox.label, unread: null };
      }
    }),
  );
  return { mailboxes: lines };
}
