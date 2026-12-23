import { TIER_RANK, type Access, type LookupLog, type Tier } from '../access';
import type { AnswerRank } from '../store/types';

// The access policy of discussion memory: which chats one asker may read
// from, whether exec-tier rows are among them, and which chats may be stored
// at all. ChatMemory owns one and sends every read, store and forget through
// it, so the rule lives in one place.

/** Who asks, and the tier the request is answered in. */
export interface MemoryAsker {
  id: number;
  tier: 'exec' | 'member';
  /** A member-tier request on the officer path: the bot's officer answers are readable while the asker is an officer or an exec. */
  officer?: boolean;
}

/** `fresh` asks Telegram again past the membership cache. */
export interface AccessCheck {
  fresh: boolean;
  /** The request came from a message in the group it is asked in: its sender is proven to be in that configured group. */
  inChat?: boolean;
  /** Only these chats matter to the caller: Telegram is not asked about the other groups. Narrows the scope, never widens it. */
  only?: readonly number[];
  /** Told of a lookup that fails. */
  log?: LookupLog;
}

/** What one asker may read, asked in one chat. */
export interface ReadScope {
  /** The chats whose messages may be read. */
  chats: number[];
  /** Whether the bot's answers stored under the exec tier may be read. */
  execRows: boolean;
  /** Whether the bot's answers of the officer rank may be read: on the exec path, or on the officer path while the asker is an officer or an exec. */
  officerRows: boolean;
}

/** Whether a reader of this rank may read what needs `needed`. */
export const rankReaches = (reader: AnswerRank, needed: AnswerRank): boolean => TIER_RANK[reader] >= TIER_RANK[needed];

export const higherRank = (one: AnswerRank, other: AnswerRank): AnswerRank => (rankReaches(one, other) ? one : other);

/** The one check of the chats an answer or a page was drawn from. */
export type SourceReads = Pick<MemoryAccess, 'readsAll'>;

/** The asker as memory sees someone answered at `rank`. */
export function askerAt(id: number, rank: AnswerRank): MemoryAsker {
  return rank === 'exec' ? { id, tier: 'exec' } : { id, tier: 'member', ...(rank === 'officer' ? { officer: true } : {}) };
}

export interface MemoryAccessOptions {
  access: Access;
  /** The door's member chat, read and stored like a configured group. */
  doorChatId?: number;
}

export class MemoryAccess {
  constructor(private readonly options: MemoryAccessOptions) {}

  /** Chats whose messages are never stored or read. */
  excluded(chatId: number): boolean {
    return (this.options.access.register.memory?.exclude ?? []).includes(chatId);
  }

  /** A configured group of kind `exec`. */
  isExecGroup(chatId: number): boolean {
    return chatId < 0 && this.options.access.group(chatId)?.kind === 'exec';
  }

  /** The configured groups and the door chat, each once. */
  knownGroups(): number[] {
    const ids = this.options.access.register.groups.map((group) => group.chatId);
    if (this.options.doorChatId !== undefined) ids.push(this.options.doorChatId);
    return [...new Set(ids)];
  }

  /**
   * The chats the asker may read, asked in `askedIn`.
   *
   * In a group: that group alone, never an excluded or unknown one. An exec
   * group needs a request at the exec tier, the exec tier right now and
   * membership right now; any other group needs membership right now.
   *
   * In the asker's own private chat, while the asker has a tier right now:
   * that chat unless excluded, plus every known group the asker is in right
   * now. Exec groups count only when the request and the live tier are both
   * exec. Any other private chat gives nothing.
   */
  async readableChats(asker: MemoryAsker, askedIn: number, opts: AccessCheck): Promise<number[]> {
    return (await this.scope(asker, askedIn, opts)).chats;
  }

  /** The readable chats and whether exec-tier rows are among what may be read. */
  async scope(asker: MemoryAsker, askedIn: number, opts: AccessCheck): Promise<ReadScope> {
    const { access } = this.options;
    const options = { fresh: opts.fresh, ...(opts.log === undefined ? {} : { log: opts.log }) };
    const none: ReadScope = { chats: [], execRows: false, officerRows: false };
    const officerRows = async (execRows: boolean, live?: Tier['kind']): Promise<boolean> => {
      if (execRows) return true;
      if (asker.officer !== true) return false;
      const kind = live ?? (await access.tier(asker.id, options)).kind;
      return kind === 'officer' || kind === 'exec';
    };
    if (askedIn < 0) {
      if (this.excluded(askedIn) || !this.knownGroups().includes(askedIn)) return none;
      const liveExec = asker.tier === 'exec' && (await access.tier(asker.id, options)).kind === 'exec';
      if (this.isExecGroup(askedIn) && !liveExec) return none;
      if (opts.inChat === true && access.group(askedIn)?.kind === 'members') {
        if ((await access.tier(asker.id, { ...options, chatId: askedIn })).kind === 'none') return none;
      } else if (!(await access.inGroup(asker.id, askedIn, options))) return none;
      return { chats: [askedIn], execRows: liveExec, officerRows: await officerRows(liveExec) };
    }
    if (askedIn !== asker.id) return none;
    const live = (await access.tier(asker.id, options)).kind;
    if (live === 'none') return none;
    const execRows = asker.tier === 'exec' && live === 'exec';
    const groups = this.knownGroups().filter((id) => (opts.only === undefined || opts.only.includes(id)) && !this.excluded(id) && (execRows || !this.isExecGroup(id)));
    const member = await Promise.all(groups.map((id) => access.inGroup(asker.id, id, options)));
    return {
      chats: [...(this.excluded(asker.id) ? [] : [asker.id]), ...groups.filter((_, index) => member[index])],
      execRows,
      officerRows: await officerRows(execRows, live),
    };
  }

  /**
   * Whether this person, at the rank an answer was given under, may read every one of these chats from their private chat
   * right now. What an answer or a page drew from a file of a chat is shown only while this holds.
   */
  async readsAll(personId: number, rank: AnswerRank, chatIds: readonly number[], log?: LookupLog): Promise<boolean> {
    if (chatIds.length === 0) return true;
    const { chats } = await this.scope(askerAt(personId, rank), personId, { fresh: true, only: chatIds, ...(log === undefined ? {} : { log }) });
    return chatIds.every((id) => chats.includes(id));
  }

  /**
   * Whether a message of this chat may be stored: never for an excluded chat;
   * a group only when it is known; a private chat only when the person has a
   * tier right now, asked of Telegram past the cache.
   */
  async storable(chatId: number): Promise<boolean> {
    if (this.excluded(chatId)) return false;
    if (chatId < 0) return this.knownGroups().includes(chatId);
    return (await this.options.access.tier(chatId, { fresh: true })).kind !== 'none';
  }
}
