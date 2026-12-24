import type { Api } from 'grammy';
import type { AccessStatus } from '../access';
import type { Clock } from '../clock';
import { groupMessageUrl } from '../format/links';
import type { LinearIssue } from '../linear/types';
import { logError, type Logger } from '../logger';
import type { Store } from '../store/types';
import { placeOf, type DepartmentsConfig, type Place } from './departments';
import type { HonkService } from './honks';
import { snapshotOf } from './issues';
import type { ExecGate, Member } from './members';
import { sendInGroup, type SendResult } from './privateSend';
import type { HonkKind } from './types';

export interface TaskPostsOptions {
  store: Store;
  api: Pick<Api, 'sendMessage'>;
  logger: Logger;
  clock: Clock;
  config: DepartmentsConfig;
  honks: HonkService;
  /** With the access register: only an exec is posted about. */
  execGate?: ExecGate;
  /** Whether a person is in a chat right now, asked of Telegram past the cache. */
  inChat: (telegramId: number, chatId: number) => Promise<AccessStatus>;
  /** Where "Open Rais" leads, once the bot knows its own name. */
  raisUrl: () => string | undefined;
}

/** The posts about one task for one person in the place of the task, and the links to them. */
export class TaskPosts {
  constructor(private readonly options: TaskPostsOptions) {}

  placeOf(issue: LinearIssue): Place | null {
    return placeOf(this.options.config, issue);
  }

  /** Whether the person may be posted about in the place. */
  async admits({ entry }: Pick<Member, 'entry'>, { chatId }: Place): Promise<AccessStatus> {
    const { execGate } = this.options;
    return execGate === undefined ? 'allowed' : execGate(entry.telegramId, chatId);
  }

  /** Posts silently and records the message, which replaces the older ones about the task. Ask `admits` first. */
  async send({ person }: Member, issue: LinearIssue, place: Place, kind: HonkKind, text: string): Promise<SendResult> {
    const { honks, clock } = this.options;
    const snapshot = snapshotOf(issue);
    const result = await sendInGroup(this.options, place, text, snapshot);
    if (result.outcome === 'sent') {
      const { identifier, title, url } = snapshot;
      await honks.record({ chatId: place.chatId, messageId: result.messageId, personId: person.id, issueId: issue.id, kind, identifier, title, url, postedAt: clock() });
    }
    return result;
  }

  /** The links to the live posts about these tasks, by issue id, in chats the person is in right now. Never throws: without an answer there is no link. */
  async links(member: Member, issues: readonly LinearIssue[]): Promise<Map<string, string>> {
    const { store, inChat, logger } = this.options;
    const { person, entry } = member;
    const links = new Map<string, string>();
    const asked = new Map<number, Promise<AccessStatus>>();
    try {
      for (const issue of issues) {
        const place = this.placeOf(issue);
        if (place === null) continue;
        const post = (await store.listLiveHonks(person.id, issue.id)).findLast(({ chatId }) => chatId === place.chatId);
        const url = post === undefined ? null : groupMessageUrl(place.chatId, place.topicId ?? null, post.messageId);
        if (url === null) continue;
        const status = asked.get(place.chatId) ?? inChat(entry.telegramId, place.chatId);
        asked.set(place.chatId, status);
        if ((await status) === 'allowed') links.set(issue.id, url);
      }
    } catch (error) {
      logError(logger, error, 'reminder_link_failed');
    }
    return links;
  }
}
