import { GrammyError } from 'grammy';
import type { Api } from 'grammy';
import type { Clock } from '../clock';
import { KeyedLock } from '../keyedLock';
import type { LinearClient, LinearIssue } from '../linear/types';
import { logError, type Logger } from '../logger';
import type { People } from '../people';
import { REMINDER_POST_PREFIX, type Store } from '../store/types';
import { closedHonkText, movedHonkText, replacedHonkText } from './copy';
import { placeOf, type DepartmentsConfig } from './departments';
import { reminderDirectory } from './directory';
import type { LinearUsers } from './dueReads';
import { HTML_OPTIONS } from './html';
import { isAssignedTo, isOpen, listAssigned } from './issues';
import type { HonkRecord } from './types';

/** A handled honk stays this long after the person pressed a button. */
export const HANDLED_LIFETIME_MS = 24 * 60 * 60 * 1000;
/** Rows of removed honks are kept this long, then forgotten. */
const GONE_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The job-run key of the post about a new task, kept until the private message
 * is settled or the post is taken down because the task moved on or closed. It
 * starts like the key of a daily post, so a row left running by a stop counts
 * as sent. It ends in a colon, so it can be pruned by itself.
 */
export const newPostKey = (personId: string, issueId: string): string => `${REMINDER_POST_PREFIX}new:${personId}:${issueId}:`;

/** `moved`: the task may not be shown in the chat any more, so no word of it may stay. */
export type RemovalReason = 'handled' | 'replaced' | 'closed' | 'moved';
/** deleted: the message is gone. shrunk: Telegram refused the delete, the message was cut to one line (for a handled honk, its buttons were removed). gone: it was not there. failed: nothing worked. retry: a transient error, tried again at the next poll. */
export type Removal = 'deleted' | 'shrunk' | 'gone' | 'failed' | 'retry';

export interface HonkSweepSummary {
  deleted: number;
  shrunk: number;
  gone: number;
  failed: number;
}

export interface HonkServiceOptions {
  store: Store;
  linear: LinearClient;
  api: Pick<Api, 'deleteMessage' | 'editMessageText' | 'editMessageReplyMarkup'>;
  logger: Logger;
  clock: Clock;
  doneStateName: string;
  /** Where each task may be shown. */
  config: DepartmentsConfig;
  people: People;
  /** The Linear users, which tie a person to the assignee of their tasks. */
  users: Pick<LinearUsers, 'read'>;
}

const NOT_FOUND = /message to (delete|edit) not found|message_id_invalid|message can't be found/i;

function isNotFound(error: unknown): boolean {
  return error instanceof GrammyError && error.error_code === 400 && NOT_FOUND.test(error.description);
}

function isNotModified(error: unknown): boolean {
  return error instanceof GrammyError && error.error_code === 400 && /message is not modified/i.test(error.description);
}

/** An error Telegram answered with a 4xx other than flood control: trying again will not change it. */
function isDefinitive(error: unknown): boolean {
  return error instanceof GrammyError && error.error_code < 500 && error.error_code !== 429;
}

/** What it takes to remove a message about a task: where it is and what names the task. */
export type PostedMessage = Pick<HonkRecord, 'chatId' | 'messageId' | 'identifier' | 'title' | 'url'>;

function shrunkText(honk: PostedMessage, reason: RemovalReason): string {
  if (reason === 'moved') return movedHonkText;
  return reason === 'closed' ? closedHonkText(honk) : replacedHonkText(honk);
}

const isNewer = (a: HonkRecord, b: HonkRecord): boolean =>
  a.postedAt.getTime() === b.postedAt.getTime() ? a.messageId > b.messageId : a.postedAt.getTime() > b.postedAt.getTime();

/** Every live honk except the newest of its person and task, with the reason it goes: one in another chat than the newest has moved. */
function supersededHonks(live: readonly HonkRecord[]): { honk: HonkRecord; reason: RemovalReason }[] {
  const newest = new Map<string, HonkRecord>();
  for (const honk of live) {
    const key = `${honk.personId}:${honk.issueId}`;
    const current = newest.get(key);
    if (!current || isNewer(honk, current)) newest.set(key, honk);
  }
  return live.flatMap((honk) => {
    const latest = newest.get(`${honk.personId}:${honk.issueId}`)!;
    return latest === honk ? [] : [{ honk, reason: latest.chatId === honk.chatId ? 'replaced' : 'moved' }];
  });
}

/**
 * The life of the messages the bot posts in the department topics about one
 * task for one person (reminders, snoozed reminders, new-task notices).
 * Every such message is a row. A message lives until it is handled (the
 * person pressed a button: removed 24 hours later), replaced (a newer message
 * about the same task for the same person is posted: removed at once), or its
 * task leaves the person's open work or may no longer be shown in the chat
 * (removed at the next poll). Removing is
 * a delete; when Telegram refuses (for example past 48 hours) the message is
 * cut to one line instead. Everything is rows with due times, so a restart
 * loses nothing.
 */
export class HonkService {
  /** Records for one person and task run one after another, so each sees the one before. */
  private readonly recording = new KeyedLock();

  constructor(private readonly options: HonkServiceOptions) {}

  /**
   * Records a message just posted and removes the older live ones about the
   * same task for the same person. Never throws: a message that was posted
   * stays posted. A removal that has to wait is finished by the next sweep.
   */
  async record(honk: Omit<HonkRecord, 'state' | 'removeAfter'>): Promise<void> {
    const { logger } = this.options;
    try {
      await this.recording.run(`${honk.personId}:${honk.issueId}`, () => this.recordAndReplace(honk));
    } catch (error) {
      logError(logger, error, 'honk_record_failed');
    }
  }

  private async recordAndReplace(honk: Omit<HonkRecord, 'state' | 'removeAfter'>): Promise<void> {
    const { store } = this.options;
    await store.recordHonk(honk);
    for (const { honk: previous, reason } of supersededHonks(await store.listLiveHonks(honk.personId, honk.issueId))) {
      await this.remove(previous, reason);
    }
  }

  /**
   * Removes one message by delete, else by cutting it to one line. Marks it
   * gone when the outcome is final.
   */
  async remove(honk: PostedMessage, reason: RemovalReason): Promise<Removal> {
    const { store } = this.options;
    const result = await this.takeDown(honk, reason);
    if (result === 'retry') return result;
    await store.markHonkGone(honk.chatId, honk.messageId);
    return result;
  }

  private async takeDown(honk: PostedMessage, reason: RemovalReason): Promise<Removal> {
    const { api, logger } = this.options;
    try {
      await api.deleteMessage(honk.chatId, honk.messageId);
      return 'deleted';
    } catch (error) {
      if (isNotFound(error)) return 'gone';
      if (!isDefinitive(error)) {
        logError(logger, error, 'honk_delete_failed');
        return 'retry';
      }
    }
    // Telegram refuses the delete (older than 48 hours, or no right to delete): cut the message down instead.
    try {
      if (reason === 'handled') await api.editMessageReplyMarkup(honk.chatId, honk.messageId, {});
      else await api.editMessageText(honk.chatId, honk.messageId, shrunkText(honk, reason), HTML_OPTIONS);
      return 'shrunk';
    } catch (editError) {
      if (isNotModified(editError)) return 'shrunk';
      if (isNotFound(editError)) return 'gone';
      logError(logger, editError, 'honk_shrink_failed');
      return isDefinitive(editError) ? 'failed' : 'retry';
    }
  }

  /** The assignee email of each person by the email of their state, where the register ties them to one; null when Linear does not answer. */
  private async assigneeEmails(): Promise<Map<string, string> | null> {
    const { store, people, users, linear, logger } = this.options;
    try {
      const { recipients } = await reminderDirectory({ store, people, users: await users.read(), linear });
      return new Map(recipients.map(({ entry, assigneeEmail }) => [entry.linearEmail.toLowerCase(), assigneeEmail]));
    } catch (error) {
      logError(logger, error, 'honk_users_failed');
      return null;
    }
  }

  /**
   * Removes the handled messages whose 24 hours are up, every live message
   * but the newest about one task for one person, and the live ones whose
   * task is completed, canceled, in the done state, deleted, no longer
   * assigned to the person or no longer to be shown in the chat. Handled ones
   * go early for the last two reasons only. Run at startup and with every poll.
   */
  async sweep(): Promise<HonkSweepSummary> {
    const { store, linear, logger, clock, doneStateName, config } = this.options;
    const now = clock();
    const summary: HonkSweepSummary = { deleted: 0, shrunk: 0, gone: 0, failed: 0 };
    const tally = (result: Removal): void => {
      if (result === 'deleted') summary.deleted += 1;
      if (result === 'shrunk') summary.shrunk += 1;
      if (result === 'gone') summary.gone += 1;
      if (result === 'failed' || result === 'retry') summary.failed += 1;
    };

    for (const honk of await store.listHandledHonksDue(now)) tally(await this.remove(honk, 'handled'));

    let live = await store.listAllLiveHonks();
    const superseded = supersededHonks(live);
    for (const { honk, reason } of superseded) tally(await this.remove(honk, reason));
    const dropped = new Set(superseded.map(({ honk }) => honk));
    live = live.filter((honk) => !dropped.has(honk));
    // Handled and not yet due: still to be seen, so the rule of places holds for them too.
    const pressed = await store.listHandledHonksDue(new Date(now.getTime() + HANDLED_LIFETIME_MS));
    if (live.length + pressed.length > 0) {
      const people = new Map((await store.listPeople()).map((person) => [person.id, person]));
      const byPerson = new Map<string, HonkRecord[]>();
      for (const honk of [...live, ...pressed]) byPerson.set(honk.personId, [...(byPerson.get(honk.personId) ?? []), honk]);
      const assignees = await this.assigneeEmails();
      for (const [personId, honks] of byPerson) {
        const person = people.get(personId);
        if (!person) {
          for (const honk of honks) await store.markHonkGone(honk.chatId, honk.messageId);
          continue;
        }
        if (assignees === null) continue;
        const assignee = assignees.get(person.email) ?? person.email;
        const shownIn = (issue: LinearIssue, { chatId }: HonkRecord): boolean => placeOf(config, issue)?.chatId === chatId;
        let assigned: Map<string, LinearIssue>;
        try {
          assigned = new Map((await listAssigned(linear, assignee)).map((issue) => [issue.id, issue]));
        } catch (error) {
          logError(logger, error, 'honk_issue_fetch_failed');
          continue;
        }
        for (const honk of honks) {
          let issue = assigned.get(honk.issueId) ?? null;
          if (issue === null || !isOpen(issue, doneStateName)) {
            // Not in the person's open work: make sure with the issue itself before a message is removed.
            try {
              issue = await linear.getIssue(honk.issueId);
            } catch (error) {
              logError(logger, error, 'honk_issue_fetch_failed');
              continue;
            }
          }
          const moved = issue !== null && !(isAssignedTo(issue, assignee) && shownIn(issue, honk));
          if (!moved && issue !== null && isOpen(issue, doneStateName)) continue;
          // Its announcement as a new task is over too: a task that comes back is posted again. A newer post keeps its claim.
          await store.pruneJobRuns(newPostKey(honk.personId, honk.issueId), new Date(honk.postedAt.getTime() + 1));
          // A pressed post of a closed task still shows who did it until it is due.
          if (moved || honk.state !== 'handled') tally(await this.remove(honk, moved ? 'moved' : 'closed'));
        }
      }
    }

    await store.purgeGoneHonks(new Date(now.getTime() - GONE_KEEP_MS));
    if (summary.deleted + summary.shrunk + summary.gone + summary.failed > 0) {
      logger.info({ event: 'honk_sweep', ...summary }, 'honk sweep finished');
    }
    return summary;
  }
}
