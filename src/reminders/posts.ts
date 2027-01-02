import type { Api } from 'grammy';
import type { AccessStatus } from '../access';
import type { Clock } from '../clock';
import { groupMessageUrl } from '../format/links';
import type { LinearIssue } from '../linear/types';
import { logError, type Logger } from '../logger';
import type { Store } from '../store/types';
import { placeOf, type DepartmentsConfig, type Place } from './departments';
import { HANDLED_LIFETIME_MS, type HonkService } from './honks';
import { snapshotOf } from './issues';
import type { AppLink } from './keyboards';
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
  /** Whether the post of a task for several people, by its main task, still stands in a chat that may show it. */
  postStands: (mainId: string) => Promise<boolean>;
  /** Where "Open in Rais App" under a group post leads: the app at the task, else the app; once the bot knows its own name. */
  raisUrl: (taskUrl: string) => string | undefined;
  /** The address that opens the app at a task from a private message; undefined while the app is not set up. */
  inApp: (taskUrl: string) => string | undefined;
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

  /** Whether there may be a post for the person in the place: `admits`, and they are in that group right now. */
  async inGroup(member: Pick<Member, 'entry'>, place: Place): Promise<AccessStatus> {
    const status = await this.admits(member, place);
    return status === 'allowed' ? this.options.inChat(member.entry.telegramId, place.chatId) : status;
  }

  /** The link to the post about the task that already stands in the group of the place, pressed or not; null when there is none. */
  async urlOf({ person }: Pick<Member, 'person'>, issueId: string, { chatId, topicId }: Place): Promise<string | null> {
    const { store, clock } = this.options;
    const pressed = await store.listHandledHonksDue(new Date(clock().getTime() + HANDLED_LIFETIME_MS));
    const posts = [...pressed.filter((honk) => honk.personId === person.id && honk.issueId === issueId), ...(await store.listLiveHonks(person.id, issueId))];
    const post = posts.findLast((honk) => honk.chatId === chatId);
    return post === undefined ? null : groupMessageUrl(chatId, topicId ?? null, post.messageId);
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

  /** The way into the app for the one task a private message shows; none while the app has no address. */
  appLink(issue: LinearIssue): AppLink[] {
    const url = this.options.inApp(issue.url);
    return url === undefined ? [] : [{ identifier: issue.identifier, url }];
  }

  /**
   * For the parts of tasks for several people among these that the person is given no link to a post of: the way into
   * the app, where the part can be marked done. Never throws.
   */
  async appLinks(issues: readonly LinearIssue[], links: ReadonlyMap<string, string> = new Map()): Promise<AppLink[]> {
    const { store, inApp, logger } = this.options;
    const found: AppLink[] = [];
    try {
      for (const issue of issues) {
        if (issue.parentId == null || links.has(issue.id) || (await store.getSharedTask(issue.parentId)) === null) continue;
        const url = inApp(issue.url);
        if (url !== undefined) found.push({ identifier: issue.identifier, url });
      }
    } catch (error) {
      logError(logger, error, 'reminder_app_link_failed');
    }
    return found;
  }

  /**
   * The links to the live posts about these tasks, by issue id, in chats the person is in right now; a part of a task for
   * several people links the one post of all of them, while that still stands where the task may be shown. Never throws:
   * without an answer there is no link.
   */
  async links(member: Member, issues: readonly LinearIssue[]): Promise<Map<string, string>> {
    const { store, inChat, postStands, logger } = this.options;
    const { person, entry } = member;
    const links = new Map<string, string>();
    const asked = new Map<number, Promise<AccessStatus>>();
    try {
      for (const issue of issues) {
        const main = issue.parentId == null ? null : await store.getSharedTask(issue.parentId);
        let chatId: number;
        let url: string | null;
        if (main === null) {
          const place = this.placeOf(issue);
          if (place === null) continue;
          const post = (await store.listLiveHonks(person.id, issue.id)).findLast((honk) => honk.chatId === place.chatId);
          chatId = place.chatId;
          url = post === undefined ? null : groupMessageUrl(chatId, place.topicId ?? null, post.messageId);
        } else {
          if (main.chatId === null || main.messageId === null) continue;
          chatId = main.chatId;
          url = groupMessageUrl(chatId, null, main.messageId);
        }
        if (url === null) continue;
        const status = asked.get(chatId) ?? inChat(entry.telegramId, chatId);
        asked.set(chatId, status);
        // The one post of several people may have been emptied, since the task moved.
        if ((await status) === 'allowed' && (main === null || (await postStands(main.issueId)))) links.set(issue.id, url);
      }
    } catch (error) {
      logError(logger, error, 'reminder_link_failed');
    }
    return links;
  }
}
