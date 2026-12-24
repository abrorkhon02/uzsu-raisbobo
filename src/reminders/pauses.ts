import type { Api } from 'grammy';
import type { Person } from '../people';
import { logError, type Logger } from '../logger';
import type { Store } from '../store/types';
import { mention, resumedPost } from './copy';
import { homesOf, type DepartmentsConfig } from './departments';
import { HTML_OPTIONS } from './html';
import type { PersonRecord } from './types';

/** How long the pause and resume lines stay in the topic. */
export const NOTICE_LIFETIME_MS = 20 * 1000;

export interface PauseDeps {
  store: Store;
  api: Pick<Api, 'sendMessage' | 'deleteMessage'>;
  departments: DepartmentsConfig;
  logger: Logger;
}

/** Whether a person's reminders and new-task messages are off at an instant. */
export function isPaused(person: Pick<PersonRecord, 'pausedUntil'>, now: Date): boolean {
  return person.pausedUntil !== null && now < person.pausedUntil;
}

/** The mention of a person as the group sees it: a tg://user link by Telegram id with the first name. */
export function mentionOf(entry: Person): string {
  return mention(entry.name, entry.telegramId);
}

/** Where a line about a person was posted. */
export interface PostedLine {
  chatId: number;
  topicId?: number | undefined;
}

/**
 * Posts a line about the person in their own topic of each group, silently,
 * and removes it after NOTICE_LIFETIME_MS by an in-memory timer (a restart in
 * between leaves it there). `login` is the person's email in Linear where the
 * caller knows it. For a person with no such topic nothing is
 * posted. A failure is logged, never thrown: the pause itself stands. Returns
 * where the line went.
 */
export async function postInHomes({ departments, api, logger }: PauseDeps, entry: Person, text: string, login = entry.linearEmail): Promise<PostedLine[]> {
  const lines: PostedLine[] = [];
  for (const { chatId, topicId } of homesOf(departments, login)) {
    try {
      const sent = await api.sendMessage(chatId, text, { ...HTML_OPTIONS, ...(topicId === undefined ? {} : { message_thread_id: topicId }), disable_notification: true });
      const timer = setTimeout(() => {
        api.deleteMessage(chatId, sent.message_id).catch(() => undefined);
      }, NOTICE_LIFETIME_MS);
      timer.unref();
      lines.push({ chatId, topicId });
    } catch (error) {
      logError(logger, error, 'pause_post_failed');
    }
  }
  return lines;
}

/**
 * Ends a pause whose time has come and announces that the reminders are
 * back. The daily run and the new-task poll both call this; the conditional
 * clear lets only one of them announce. The record is updated in place.
 */
export async function endExpiredPause(deps: PauseDeps, person: PersonRecord, entry: Person, now: Date, login?: string): Promise<void> {
  const until = person.pausedUntil;
  if (until === null || now < until) return;
  const ended = await deps.store.clearPause(person.id, until);
  person.pausedUntil = null;
  if (ended) {
    await postInHomes(deps, entry, resumedPost(mentionOf(entry)), login);
  }
}
