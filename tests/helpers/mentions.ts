import type { Api } from 'grammy';
import { Access } from '../../src/access';
import type { AccessGroup, AccessRegister } from '../../src/accessRegister';
import { KnowledgeIndex } from '../../src/knowledge/index';
import { createLogger } from '../../src/logger';
import { Mentions, type Reader } from '../../src/mentions/mentions';
import { People } from '../../src/people';
import type { KnowledgePage, KnowledgeWorkspace, NewRegisterPerson } from '../../src/store/types';
import { FakeLinear, USERS } from './fakeLinear';
import { MemoryStore } from './memoryStore';

/** Every person, page, group and team here is invented. */
export const EXEC: Reader = { userId: 501, rank: 'exec' };
export const OFFICER: Reader = { userId: 502, rank: 'officer' };
export const MEMBER: Reader = { userId: 503, rank: 'member' };
export const DE_LEADS = -1001;
export const UK_LEADS = -1002;
export const DE_MEMBERS = -1003;
/** A group no access list knows. */
export const BOOK_CLUB = -1004;
export const AT = new Date('2026-12-22T12:00:00.000Z');

const GROUPS: readonly AccessGroup[] = [
  { key: 'de-leads', chatId: DE_LEADS, country: 'DE', kind: 'exec' },
  { key: 'uk-leads', chatId: UK_LEADS, country: 'UK', kind: 'exec' },
  { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
];

/** A store, the pages and Telegram's answers behind a list of things to name. */
export class MentionRig {
  readonly store = new MemoryStore();
  readonly knowledge = new KnowledgeIndex(['DE', 'UK']);
  readonly linear = new FakeLinear();
  /** Who Telegram says is in a group now, as "<chat>:<user>"; a chat in `down` cannot be asked. */
  readonly inside = new Set<string>();
  readonly down = new Set<number>();
  /** The chats the bot was removed from. */
  readonly removed = new Set<number>();
  /** Every chat Telegram was asked about, in order, and the most asked about at the same time. */
  readonly asked: number[] = [];
  most = 0;
  private open = 0;
  now = AT;
  /** How often the people of Linear were read. */
  peopleReads = 0;
  private readonly pages: KnowledgePage[] = [];
  readonly access: Access;
  readonly mentions: Mentions;

  constructor(register: Partial<AccessRegister> = {}) {
    const getChatMember = async (chatId: number, userId: number): Promise<{ status: string }> => {
      this.asked.push(chatId);
      this.open += 1;
      this.most = Math.max(this.most, this.open);
      await Promise.resolve();
      this.open -= 1;
      if (this.down.has(chatId)) throw new Error('Telegram is down');
      if (this.removed.has(chatId)) throw Object.assign(new Error('Call to getChatMember failed'), { error_code: 403, description: 'Forbidden: bot was kicked from the supergroup chat' });
      return { status: this.inside.has(`${chatId}:${userId}`) ? 'member' : 'left' };
    };
    this.access = new Access({
      api: { getChatMember } as unknown as Api,
      people: new People([]),
      register: { on: true, groups: GROUPS, exec: [EXEC.userId], brief: [], mail: new Map(), members: { dailyRequests: 10, maxAnswerTokens: 400 }, ...register },
      clock: () => this.now,
      logger: createLogger('silent'),
    });
    const tasks = { linear: this.linear, users: { read: () => Promise.resolve(USERS).finally(() => (this.peopleReads += 1)) }, people: new People([]) };
    this.mentions = new Mentions({ store: this.store, access: this.access, knowledge: this.knowledge, tasks, clock: () => this.now });
  }

  /** Adds a register entry and returns its id. */
  async person(name: string, fields: Partial<NewRegisterPerson> = {}): Promise<string> {
    const added = await this.store.insertRegisterPerson({ name, source: 'people', now: AT, ...fields });
    if (added === null) throw new Error('The entry clashes with another one');
    return added.id;
  }

  /** Adds pages; a published one is open to members. */
  page(id: string, title: string, options: { published?: boolean; workspace?: KnowledgeWorkspace; text?: string } = {}): void {
    const publicUrl = options.published === true ? `https://public.example/${id}` : null;
    this.pages.push({ id, title, workspace: options.workspace ?? 'DE', url: `https://notion.example/${id}`, text: options.text ?? 'Some text', editedAt: AT, syncedAt: AT, publicUrl });
    this.knowledge.load(this.pages);
    for (const workspace of ['DE', 'UK'] as const) this.knowledge.applyListing(workspace, this.pages.filter((page) => page.workspace === workspace));
  }

  /** Stores a group title and that this person was seen in it, and has Telegram say they are in it now. */
  async group(chatId: number, title: string, userId: number): Promise<void> {
    await this.store.recordChatMessage({ chatId, conversationId: null, messageId: 1, threadId: null, senderId: 900, senderName: 'Someone', chatTitle: title, date: AT, text: 'hello' });
    await this.seen(chatId, userId);
  }

  async seen(chatId: number, userId: number): Promise<void> {
    await this.store.recordGroupMembership({ chatId, telegramId: userId, status: 'member', source: 'import', at: AT, allowNewPerson: false });
    this.inside.add(`${chatId}:${userId}`);
  }

  /** The names of the rows, in order. */
  async names(reader: Reader, query: string, ...kind: Parameters<Mentions['list']> extends [Reader, string, ...infer Rest] ? Rest : never): Promise<string[]> {
    return (await this.mentions.list(reader, query, ...kind))!.rows.map((row) => row.name);
  }
}
