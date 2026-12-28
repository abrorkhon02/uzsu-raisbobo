import type { Api } from 'grammy';
import type { ChatMember } from 'grammy/types';
import { heldRights, type AccessGroup, type AccessRegister, type ClaimLookups, type GroupCountry } from './accessRegister';
import type { Clock } from './clock';
import { withoutRetry } from './bot/rateLimitRetry';
import { errorSummary, logError, type Logger } from './logger';
import type { NamedPerson, People } from './people';
import type { AnswerRank } from './store/types';

/** How long one membership answer from Telegram is trusted. */
export const MEMBERSHIP_TTL_MS = 60 * 1000;
/** How often a chat the bot cannot see is logged again; every lookup in it fails the same way meanwhile. */
export const UNREACHABLE_LOG_MS = 60 * 60 * 1000;

/** Telegram's answer when the bot is not in the chat or the chat id is wrong. */
export function chatNotFound(error: unknown): boolean {
  const record = error as { error_code?: unknown; description?: unknown } | null;
  return record?.error_code === 400 && typeof record.description === 'string' && /chat not found/i.test(record.description);
}

/** Telegram's per-user refusals: this user is not in the chat or is no user. */
const USER_NOT_IN_CHAT = /user not found|USER_NOT_PARTICIPANT|PARTICIPANT_ID_INVALID|member not found/i;

/** Telegram's refusals of the bot itself: it does not know the chat, is no longer in it, or the chat moved to a new id. */
function botNotInChat(error: unknown): boolean {
  const record = error as { error_code?: unknown; description?: unknown } | null;
  if (record?.error_code === 403) return true;
  return chatNotFound(error) || (record?.error_code === 400 && typeof record.description === 'string' && /group chat was upgraded/i.test(record.description));
}

export function userNotInChat(error: unknown): boolean {
  const record = error as { error_code?: unknown; description?: unknown } | null;
  return record?.error_code === 400 && typeof record.description === 'string' && USER_NOT_IN_CHAT.test(record.description);
}

const MEMBER_STATUSES = new Set(['creator', 'administrator', 'member']);

/** Whether a member record says that the person is in the chat now. */
export const isInChat = (member: ChatMember): boolean => MEMBER_STATUSES.has(member.status) || (member.status === 'restricted' && member.is_member === true);

interface CachedAnswer {
  member: boolean;
  until: number;
}

/**
 * The answer of the exec rule. `unknown` is a failed membership lookup: a
 * caller that must act on a refusal treats it as no access, while the mail
 * watch only treats a real `denied` as final.
 */
export type AccessStatus = 'allowed' | 'denied' | 'unknown';

/**
 * Who a Telegram user is to RaisBobo right now. An officer is a non-exec in an
 * exec group: the member tier with Linear read tools.
 */
export type Tier = { kind: 'exec'; person: NamedPerson } | { kind: 'officer' } | { kind: 'member' } | { kind: 'none' };

/** How much a tier may see: an answer, a page or a post of one rank is open only to a tier at least as high. */
export const TIER_RANK: Readonly<Record<Tier['kind'], number>> = { none: 0, member: 1, officer: 2, exec: 3 };

/** Whether someone of the rank `held` may read what needs `needed`. */
export const rankReaches = (held: Tier['kind'], needed: AnswerRank): boolean => TIER_RANK[held] >= TIER_RANK[needed];

export const higherRank = (one: AnswerRank, other: AnswerRank): AnswerRank => (rankReaches(one, other) ? one : other);

/**
 * The membership lookups of ONE access decision, by "<chatId>:<userId>": each is asked of Telegram once, past the cache,
 * however often the decision needs it. A new decision starts a new one; answers never carry over between decisions.
 */
export type DecisionLookups = Map<string, Promise<AccessStatus>>;

/**
 * Set once a lookup of one decision fails, so that what the decision refused is not proven. A refusal that names the chat
 * or the user is an answer, as in `provenTier`. It explains a refusal only and never grants anything.
 */
export interface LookupLog {
  failed: boolean;
}

/** A list or a question that could not be decided, because Telegram did not say who is in a group or Notion who reads a page: try again, never "no". */
export class MembershipUnknown extends Error {
  constructor(message = 'Telegram could not say who is in a group') {
    super(message);
    this.name = 'MembershipUnknown';
  }
}

/** How one membership is looked up. */
interface LookupOptions {
  /** Past the cache. */
  fresh?: boolean;
  /** False: a 429 is passed on at once, never waited out. */
  retry?: boolean;
  /** The oldest cached answer that will do; without it, MEMBERSHIP_TTL_MS. */
  maxAgeMs?: number;
}

export interface AccessOptions {
  api: Api;
  people: People;
  register: AccessRegister;
  clock: Clock;
  logger: Logger;
}

/**
 * The one access rule. An exec is in the register's exec list and is a member
 * of an exec group right now; one by a claimed position alone, of an exec group
 * of that position's country, so in the chats of a country a claim there counts
 * through that country's group alone. Where a position was taken and nothing is left,
 * the exec groups give nothing. The positions are read again after every
 * lookup, so that one that ended meanwhile counts. A member is in any
 * configured group right now and is not an exec; that tier exists only while
 * the register turns it on. Membership answers are cached per chat and user
 * for a minute. A failed lookup denies and leaves nothing in the cache, so the
 * next message checks again.
 */
export class Access {
  private readonly cache = new Map<string, CachedAnswer>();
  /** The lookups under way that may answer everyone who takes a minute-old answer, by chat and user. */
  private readonly underWay = new Map<string, Promise<AccessStatus>>();
  /** When each unreachable chat was last logged. */
  private readonly unreachableLogged = new Map<number, number>();
  /** Until when a refusal that names the chat or the user counts as an answer for `provenTier`, by chat and user. */
  private readonly refused = new Map<string, number>();
  private readonly execGroups: readonly AccessGroup[];
  private readonly memberGroups: readonly AccessGroup[];

  constructor(private readonly options: AccessOptions) {
    this.execGroups = options.register.groups.filter((group) => group.kind === 'exec');
    this.memberGroups = options.register.groups.filter((group) => group.kind === 'members');
  }

  /** Membership answers held in memory, expired ones included until the next sweep. */
  get cacheSize(): number {
    return this.cache.size;
  }

  /** Drops every membership answer past its expiry; returns how many. The app's sweep calls it. */
  evictExpired(): number {
    const now = this.options.clock().getTime();
    let evicted = 0;
    for (const [key, answer] of this.cache) {
      if (answer.until <= now) {
        this.cache.delete(key);
        evicted += 1;
      }
    }
    for (const [key, until] of this.refused) if (until <= now) this.refused.delete(key);
    return evicted;
  }

  get register(): AccessRegister {
    return this.options.register;
  }

  /** The configured group with this chat id, if any. */
  group(chatId: number): AccessGroup | undefined {
    return this.options.register.groups.find((group) => group.chatId === chatId);
  }

  /** This rule with `log` told of every lookup that fails: a refusal under it is proven only while the log stays clear. */
  watched(log: LookupLog): Access {
    const view = Object.create(this) as Access;
    view.lookUp = async (chatId, userId, options) => {
      const answer = await this.lookUp(chatId, userId, options);
      if (answer === 'unknown' && !this.isRefused(`${chatId}:${userId}`)) log.failed = true;
      return answer;
    };
    return view;
  }

  /** The person behind a Telegram user id when they are an exec right now, otherwise null. */
  async allowedPerson(userId: number): Promise<NamedPerson | null> {
    const person = this.execPerson(userId);
    if (!person) return null;
    return (await this.membershipStatus(() => this.execGroupsOf(userId), userId)) === 'allowed' ? person : null;
  }

  /** The person when `execStatusIn` allows them in this chat, otherwise null; a failed lookup denies. */
  async execIn(userId: number, chatId: number, options: { fresh?: boolean; log?: LookupLog } = {}): Promise<NamedPerson | null> {
    if ((await this.execStatusIn(userId, chatId, options)) !== 'allowed') return null;
    return this.execPerson(userId) ?? null;
  }

  /**
   * The same exec rule, with a failed lookup told apart from a refusal. With
   * `fresh`, every membership is asked of Telegram again, past the cached
   * answers, and the new answers replace them in the cache.
   */
  async status(userId: number, options: { fresh?: boolean; log?: LookupLog } = {}): Promise<AccessStatus> {
    return this.execStatus(userId, undefined, options);
  }

  /** `status` for the chats of `country`, or for anywhere without one. */
  private async execStatus(userId: number, country: GroupCountry | undefined, options: { fresh?: boolean; log?: LookupLog }): Promise<AccessStatus> {
    if (!this.execPerson(userId)) return 'denied';
    return this.membershipStatus(() => this.execGroupsOf(userId, country), userId, options.fresh === true, undefined, options.log);
  }

  /**
   * Whether the user may use RaisBobo at all right now, in any tier: an exec
   * in an exec group, or, while the member tier is on, anyone in a configured
   * group. `unknown` is a failed lookup that no other group made up for.
   */
  async useStatus(userId: number, options: { fresh?: boolean } = {}): Promise<AccessStatus> {
    if (this.options.register.members === null) return this.status(userId, options);
    return this.membershipStatus(() => this.groupsOf(userId), userId, options.fresh === true);
  }

  /**
   * The exec rule in one chat: a private chat (positive id) or a configured
   * group of kind `exec`, and the user an exec right now. `denied` in a
   * members group or a chat the register does not know, otherwise the answer
   * of `status`, where `unknown` is a failed lookup.
   */
  async execStatusIn(userId: number, chatId: number, options: { fresh?: boolean; log?: LookupLog } = {}): Promise<AccessStatus> {
    const group = this.group(chatId);
    if (chatId <= 0 && (group?.kind !== 'exec' || !this.execBy(userId, group))) return 'denied';
    return this.execStatus(userId, group?.country, options);
  }

  /**
   * The officer rule in one chat: the member tier is on, the user is not an
   * exec person, and they are in this configured exec group right now, or,
   * in a private chat (positive id), in any exec group. A failed lookup
   * denies. With `fresh`, Telegram is asked again past the cache.
   */
  async officerIn(userId: number, chatId: number, options: { fresh?: boolean } = {}): Promise<boolean> {
    if (this.options.register.members === null) return false;
    const fresh = options.fresh === true;
    if (chatId > 0) {
      if (this.officerGroupsOf(userId).length === 0) return false;
      // An exec through the groups of their country is no officer through the others; nobody else is asked about twice.
      if (this.execPerson(userId) !== undefined && (await this.membershipStatus(() => this.execGroupsOf(userId), userId, fresh)) === 'allowed') return false;
      return (await this.membershipStatus(() => this.officerGroupsOf(userId), userId, fresh)) === 'allowed';
    }
    return (await this.membershipStatus(() => this.officerGroupsOf(userId).filter((group) => group.chatId === chatId), userId, fresh)) === 'allowed';
  }

  /**
   * The tier of a user. With `chatId` (a group message), the message proves the
   * sender is in that configured group, so no membership lookup is made for
   * the member or officer tier there; a chat the register does not list grants
   * nothing. Exec rules are unchanged: an exec is still checked against the
   * exec groups, and an exec whose check does not allow is a member in a chat
   * that has the member tier on. Without `chatId` (a private chat), the
   * membership of every allowed group is looked up: an exec is exec, a
   * non-exec in an exec group is an officer, anyone else in an allowed group
   * is a member. A user outside the exec list causes no Telegram call while
   * the member tier is off. An exec whose exec-group lookup did not allow may
   * still be a member through a members group.
   *
   * With `conclusive`, an exec-group lookup that failed (`unknown`) gives no
   * tier instead of falling through to a lower one: for a decision that must
   * not rest on a guess, such as posting into a group.
   */
  async tier(userId: number, options: { fresh?: boolean; chatId?: number; conclusive?: boolean; lookups?: DecisionLookups; log?: LookupLog } = {}): Promise<Tier> {
    const fresh = options.fresh === true;
    const conclusive = options.conclusive === true;
    const { lookups, log } = options;
    const person = this.execPerson(userId);
    const group = options.chatId === undefined ? undefined : this.group(options.chatId);
    if (options.chatId !== undefined && options.chatId < 0 && group === undefined) return { kind: 'none' };
    if (group !== undefined) {
      if (!person && this.options.register.members === null) return { kind: 'none' };
      if (group.kind === 'members') return this.options.register.members === null ? { kind: 'none' } : { kind: 'member' };
      if (person && this.execBy(userId, group)) {
        const execStatus = await this.membershipStatus(() => this.execGroupsOf(userId, group.country), userId, fresh, lookups, log);
        if (execStatus === 'allowed') return { kind: 'exec', person };
        if (conclusive && execStatus === 'unknown') return { kind: 'none' };
        return this.options.register.members === null || this.isShut(userId, group) ? { kind: 'none' } : { kind: 'member' };
      }
      return this.options.register.members === null || !this.officerGroupsOf(userId).includes(group) ? { kind: 'none' } : { kind: 'officer' };
    }
    if (person) {
      const execStatus = await this.membershipStatus(() => this.execGroupsOf(userId), userId, fresh, lookups, log);
      if (execStatus === 'allowed') return { kind: 'exec', person };
      if (conclusive && execStatus === 'unknown') return { kind: 'none' };
    }
    if (this.options.register.members === null) return { kind: 'none' };
    const officerStatus = await this.membershipStatus(() => this.officerGroupsOf(userId), userId, fresh, lookups, log);
    if (officerStatus === 'allowed') return { kind: 'officer' };
    if (conclusive && officerStatus === 'unknown') return { kind: 'none' };
    return (await this.membershipStatus(() => this.memberGroups, userId, fresh, undefined, log)) === 'allowed' ? { kind: 'member' } : { kind: 'none' };
  }

  /**
   * The private chat's tier as `tier` gives it, but null when Telegram could not be asked: for a caller that must tell
   * someone without access from someone it could not check. A group the bot is not in, or a user Telegram does not find
   * in it, is an answer and gives no access, so one such group never leaves everybody unchecked for good. With `maxAgeMs`,
   * a remembered answer older than that is asked again.
   */
  async provenTier(userId: number, options: LookupOptions = {}): Promise<Tier | null> {
    const person = this.execPerson(userId);
    const membersOn = this.options.register.members !== null;
    if (!person && !membersOn) return { kind: 'none' };
    if (person) {
      const isExec = await this.provenStatus(() => this.execGroupsOf(userId), userId, options);
      if (isExec === 'unknown') return null;
      if (isExec === 'allowed') return { kind: 'exec', person };
    }
    if (!membersOn) return { kind: 'none' };
    const isOfficer = await this.provenStatus(() => this.officerGroupsOf(userId), userId, options);
    if (isOfficer === 'unknown') return null;
    if (isOfficer === 'allowed') return { kind: 'officer' };
    const inMembersGroup = await this.provenStatus(() => this.memberGroups, userId, options);
    return inMembersGroup === 'unknown' ? null : { kind: inMembersGroup === 'allowed' ? 'member' : 'none' };
  }

  /**
   * Whether somebody leads a country, asked country by country: the register names them its leader, by a claimed position
   * only while they are in an exec group there, or they are its owner, who leads everywhere. For a leader the files name
   * it says nothing about their groups: `provenTier` does.
   */
  async leadership(userId: number, lookups?: ClaimLookups): Promise<(country: GroupCountry | null) => boolean> {
    const { register } = this.options;
    if (userId === register.owner) return () => true;
    const held = await heldRights(register, userId, lookups);
    return (country) => country !== null && held().leads.includes(country);
  }

  /** The tier of a user right now: every lookup asked of Telegram past the cache, and a failed exec-group lookup gives no tier. */
  async freshTier(userId: number): Promise<Tier> {
    return this.tier(userId, { fresh: true, conclusive: true });
  }

  /**
   * The tier a Telegram turn answers under, resolved inside its conversation lock. A private origin (positive id) takes the asker's fresh
   * tier, where a failed exec-group lookup lowers the rank and never refuses the turn. A group origin is decided by ONE fresh lookup of the asker in that group, never the cache and never
   * another group: denied or failed admits nothing; allowed gives the rank of that group's audience, exec for a registered
   * exec in an exec group.
   */
  async admitTurn(userId: number, originId: number, lookups?: DecisionLookups, log?: LookupLog): Promise<Tier> {
    if (originId > 0) return this.tier(userId, { fresh: true, ...(lookups === undefined ? {} : { lookups }), ...(log === undefined ? {} : { log }) });
    const group = this.group(originId);
    if (group === undefined) return { kind: 'none' };
    const person = this.execPerson(userId);
    const membersOn = this.options.register.members !== null;
    if (!membersOn && (group.kind === 'members' || !person)) return { kind: 'none' };
    if (group.kind === 'members') return (await this.memberOf(group.chatId, userId, true, lookups, log)) === 'allowed' ? { kind: 'member' } : { kind: 'none' };
    const isExec = (): boolean => this.execGroupsOf(userId).includes(group);
    const isOfficer = (): boolean => membersOn && this.officerGroupsOf(userId).includes(group);
    if (!isExec() && !isOfficer()) return { kind: 'none' };
    if ((await this.memberOf(group.chatId, userId, true, lookups, log)) !== 'allowed') return { kind: 'none' };
    if (person !== undefined && isExec()) return { kind: 'exec', person };
    return isOfficer() ? { kind: 'officer' } : { kind: 'none' };
  }

  /** Whether the user is in this chat right now; `fresh` asks Telegram again past the cache, as `lookups` always does. */
  async inGroup(userId: number, chatId: number, options: { fresh?: boolean; lookups?: DecisionLookups; log?: LookupLog } = {}): Promise<boolean> {
    return (await this.memberOf(chatId, userId, options.fresh === true, options.lookups, options.log)) === 'allowed';
  }

  /**
   * `inGroup` for a list that is read while someone types, where the minute's answer is good enough: a refusal that names
   * the chat or the user counts for the minute too, equal lookups under way are one, and a 429 fails at once.
   */
  async inGroupLately(userId: number, chatId: number, log: LookupLog): Promise<boolean> {
    const key = `${chatId}:${userId}`;
    if (this.isRefused(key)) return false;
    const status = await this.lookUp(chatId, userId, { retry: false });
    if (status === 'unknown' && !this.isRefused(key)) log.failed = true;
    return status === 'allowed';
  }

  /**
   * Whether fresh lookups prove the user holds at least `rank` now: an allowed answer of a group that grants that rank.
   * A failed lookup proves nothing, and only the rank asked for needs proof, so a member-rank answer rests on member
   * standing alone, whatever an exec-group lookup did.
   */
  async provesRank(userId: number, rank: AnswerRank, lookups: DecisionLookups, log?: LookupLog): Promise<boolean> {
    const person = this.execPerson(userId);
    const membersOn = this.options.register.members !== null;
    const isIn = async (groups: () => readonly AccessGroup[]): Promise<boolean> => (await this.membershipStatus(groups, userId, true, lookups, log)) === 'allowed';
    if (person !== undefined && (await isIn(() => this.execGroupsOf(userId)))) return true;
    if (!membersOn || rank === 'exec') return false;
    if (await isIn(() => this.officerGroupsOf(userId))) return true;
    return rank === 'member' && (await isIn(() => this.memberGroups));
  }

  /**
   * One membership probe of a bulk check: no cache, and a 429 is passed on at once, never waited out. A refusal that names
   * this user (not found, not a participant, invalid id) is `denied`; anything else that fails, such as the bot lacking the
   * rights to see members, is `unknown`. Never feeds the tier rule.
   */
  async probeMember(userId: number, chatId: number): Promise<AccessStatus> {
    try {
      const signal = withoutRetry(new AbortController().signal) as unknown as Parameters<Api['getChatMember']>[2];
      const answer = await this.options.api.getChatMember(chatId, userId, signal);
      return isInChat(answer) ? 'allowed' : 'denied';
    } catch (error) {
      if (userNotInChat(error)) return 'denied';
      if (chatNotFound(error)) return 'unknown';
      logError(this.options.logger, error, 'membership_probe_failed');
      return 'unknown';
    }
  }

  /**
   * This rule for one decision made of several checks: every fresh lookup is asked of Telegram once and its answer
   * serves all of them. A later decision takes a new one. With `retry` false none of them waits out a rate limit.
   */
  forDecision({ retry }: Pick<LookupOptions, 'retry'> = {}): Access {
    const asked: DecisionLookups = new Map();
    const view = Object.create(this) as Access;
    view.lookUp = (chatId, userId, options) => {
      if (options.fresh !== true) return this.lookUp(chatId, userId, options);
      const key = `${chatId}:${userId}`;
      const answer = asked.get(key) ?? this.lookUp(chatId, userId, retry === false ? { ...options, retry } : options);
      asked.set(key, answer);
      return answer;
    };
    let logged = false;
    view.authorizeFailed = (error, chats) => {
      if (!logged) this.authorizeFailed(error, chats);
      logged = true;
    };
    return view;
  }

  /** Logs that a check of who may see an answer drawn from `chats` chats threw; the rule of one decision (`forDecision`) logs it once. */
  authorizeFailed(error: unknown, chats: number): void {
    this.options.logger.error({ err: errorSummary(error), chats }, 'answer_authorize_failed');
  }

  private execPerson(userId: number): NamedPerson | undefined {
    const { register, people } = this.options;
    if (!register.exec.includes(userId)) return undefined;
    const listed = people.byTelegramId(userId);
    if (listed !== undefined || register.positions === undefined) return listed;
    return { telegramId: userId, name: register.positions.name(userId) };
  }

  /** Whether being in this exec group makes this person an exec. */
  private execBy(userId: number, group: AccessGroup): boolean {
    return this.execGroupsOf(userId).includes(group);
  }

  /**
   * Where somebody is an exec now, asked by every question about it: the exec groups whose membership makes them one in
   * the chats of `country`, or anywhere without one; none for somebody who is no exec.
   */
  private execGroupsOf(userId: number, country?: GroupCountry): readonly AccessGroup[] {
    const { exec, positions } = this.options.register;
    if (!exec.includes(userId)) return [];
    const countries = positions?.execIn(userId, country) ?? null;
    return this.execGroups.filter((group) => countries === null || countries.includes(group.country));
  }

  /** Whether this exec group gives this person nothing any more. */
  private isShut(userId: number, { country }: AccessGroup): boolean {
    return this.options.register.positions?.shut(userId).includes(country) === true;
  }

  /** The exec groups that make this person an officer: all for somebody who is no exec, and those that do not make an exec one, but for those shut to them. */
  private officerGroupsOf(userId: number): readonly AccessGroup[] {
    const isExec = this.execPerson(userId) !== undefined;
    return this.execGroups.filter((group) => !this.isShut(userId, group) && !(isExec && this.execBy(userId, group)));
  }

  /** Whether being in this exec group makes this person an officer or an exec. */
  countsIn(userId: number, group: AccessGroup): boolean {
    return this.execGroups.includes(group) && !this.isShut(userId, group);
  }

  /** The groups that give this person anything at all. */
  private groupsOf(userId: number): readonly AccessGroup[] {
    return this.options.register.groups.filter((group) => group.kind === 'members' || !this.isShut(userId, group));
  }

  /** The countries whose exec groups the person is in, asked of Telegram now unless `fresh` is false; a group that could not be asked is left out. */
  async execGroupCountries(userId: number, { fresh = true, lookups, log }: ClaimLookups = {}): Promise<GroupCountry[]> {
    const found = new Set<GroupCountry>();
    for (const { chatId, country } of this.execGroups) if ((await this.memberOf(chatId, userId, fresh, lookups, log)) === 'allowed') found.add(country);
    return [...found];
  }

  /** Allowed when any group says member and still counts then; unknown when none does and a lookup failed. */
  private async membershipStatus(groups: () => readonly AccessGroup[], userId: number, fresh = false, lookups?: DecisionLookups, log?: LookupLog): Promise<AccessStatus> {
    let failed = false;
    for (const group of groups()) {
      const answer = await this.memberOf(group.chatId, userId, fresh, lookups, log);
      if (answer === 'allowed' && groups().includes(group)) return 'allowed';
      if (answer === 'unknown') failed = true;
    }
    return failed ? 'unknown' : 'denied';
  }

  /** `membershipStatus` for `provenTier`: a refusal counts as denied, and is not asked again for as long as an answer is cached. */
  private async provenStatus(groups: () => readonly AccessGroup[], userId: number, options: LookupOptions): Promise<AccessStatus> {
    const isRefused = (chatId: number): boolean => this.isRefused(`${chatId}:${userId}`);
    let failed = false;
    for (const group of groups()) {
      const { chatId } = group;
      if (options.fresh !== true && isRefused(chatId)) continue;
      const answer = await this.lookUp(chatId, userId, options);
      if (answer === 'allowed' && groups().includes(group)) return 'allowed';
      if (answer === 'unknown' && !isRefused(chatId)) failed = true;
    }
    return failed ? 'unknown' : 'denied';
  }

  private isRefused(key: string): boolean {
    return (this.refused.get(key) ?? 0) > this.options.clock().getTime();
  }

  /** With `lookups`, the answer of this decision's own fresh lookup, made once; never the cache. */
  private async memberOf(chatId: number, userId: number, fresh: boolean, lookups?: DecisionLookups, log?: LookupLog): Promise<AccessStatus> {
    const key = `${chatId}:${userId}`;
    const status = await (lookups === undefined ? this.lookUp(chatId, userId, { fresh }) : this.askedOnce(key, chatId, userId, lookups));
    if (log !== undefined && status === 'unknown' && !this.isRefused(key)) log.failed = true;
    return status;
  }

  private askedOnce(key: string, chatId: number, userId: number, lookups: DecisionLookups): Promise<AccessStatus> {
    let answer = lookups.get(key);
    if (answer === undefined) {
      answer = this.lookUp(chatId, userId, { fresh: true });
      lookups.set(key, answer);
    }
    return answer;
  }

  /** Lookups that are neither fresh nor waited out on a 429 share the one under way. */
  private async lookUp(chatId: number, userId: number, options: LookupOptions): Promise<AccessStatus> {
    const { fresh = false, retry = true, maxAgeMs = MEMBERSHIP_TTL_MS } = options;
    const key = `${chatId}:${userId}`;
    const cached = this.cache.get(key);
    const now = this.options.clock().getTime();
    if (!fresh && cached && cached.until > now && now - (cached.until - MEMBERSHIP_TTL_MS) <= maxAgeMs) return cached.member ? 'allowed' : 'denied';
    if (fresh || retry) return this.ask(chatId, userId, retry);
    let answer = this.underWay.get(key);
    if (answer === undefined) {
      answer = this.ask(chatId, userId, retry).finally(() => this.underWay.delete(key));
      this.underWay.set(key, answer);
    }
    return answer;
  }

  /** Asks Telegram and remembers the answer. */
  private async ask(chatId: number, userId: number, retry: boolean): Promise<AccessStatus> {
    const key = `${chatId}:${userId}`;
    const now = this.options.clock().getTime();
    let member: boolean;
    try {
      const signal = retry ? undefined : (withoutRetry(new AbortController().signal) as unknown as Parameters<Api['getChatMember']>[2]);
      const answer = await this.options.api.getChatMember(chatId, userId, signal);
      member = isInChat(answer);
    } catch (error) {
      this.cache.delete(key);
      if (botNotInChat(error) || userNotInChat(error)) this.refused.set(key, now + MEMBERSHIP_TTL_MS);
      else this.refused.delete(key);
      if (botNotInChat(error)) {
        const last = this.unreachableLogged.get(chatId);
        if (last === undefined || now - last >= UNREACHABLE_LOG_MS) {
          this.unreachableLogged.set(chatId, now);
          const group = this.options.register.groups.find((entry) => entry.chatId === chatId)?.key ?? 'unregistered';
          this.options.logger.warn({ event: 'membership_chat_unreachable', group }, 'bot cannot see an access chat');
        }
      } else {
        logError(this.options.logger, error, 'membership_check_failed');
      }
      return 'unknown';
    }
    this.refused.delete(key);
    this.cache.set(key, { member, until: now + MEMBERSHIP_TTL_MS });
    return member ? 'allowed' : 'denied';
  }
}
