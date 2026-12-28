// Cross-chat summaries: resolving the chat asked about, building the
// asker's scope at request time, collecting and redacting the material, and
// removing emails and phone numbers. Access decisions stay in scope.ts.

import { heldRights, type AccessGroup, type AccessRegister, type ClaimLookups } from '../accessRegister';
import { addDays, berlinDate, berlinDateTime, berlinDayStart, type IsoDate } from '../clock';
import { logError, type Logger } from '../logger';
import { indentLaterLines, senderLabel } from '../memory/chatMemory';
import { MEMORY_DAYS, MEMORY_MS } from '../memory/constants';
import { redactEmails } from '../notion/write';
import type { People } from '../people';
import type { Store } from '../store/types';
import { truncate } from '../text';
import { summaryScope, type AskerRole, type SummaryBranch, type SummaryTarget, type SummaryTeam } from './scope';

/** The newest stored messages handed to the summary model. */
export const SUMMARY_MESSAGE_LIMIT = 200;
/** The most characters of messages a summary reads, about 20,000 tokens: long posts leave out older ones. */
export const SUMMARY_MATERIAL_CHARS = 60_000;
/** The most saved facts of the target chat handed to the summary model. */
export const SUMMARY_FACT_LIMIT = 50;
/** The saved facts of one chat read to find those of asked days, so newer ones do not crowd them out. */
const SUMMARY_FACT_SCAN = 1000;
/** The longest summary text delivered, leaving room for the first line and link defanging under Telegram's limit. */
export const SUMMARY_MAX_CHARS = 3800;

/** One plain line for any refusal: no content and no hint of what the chat holds. */
export const SUMMARY_DENIED = 'You cannot summarise that chat.';
/** The refusal for a group the asker is in: they know the group, so the line says why and what works. Everyone served in a group may ask there. */
export const SUMMARY_ASK_THERE = 'Your role does not cover summaries of that chat from outside it. Ask me in the group itself.';
/** The same line without the invitation to ask again, for a turn that changed something first. */
export const SUMMARY_ASK_THERE_AFTER = 'Your role does not cover summaries of that chat from outside it.';
/** Told to the model in place of a refusal in the named group itself, where the chat history tool reads the same chat for everyone in it. */
export const SUMMARY_OWN_CHAT = 'This is the chat you are in. Answer with ask_chat_history instead, and say which days or how much it covers.';
/** Told to the model in place of a summary once something else was looked up in the turn: the same words whatever chat was named. */
export const SUMMARY_NOT_ALONE = JSON.stringify({ notice: 'No summary was made: a chat summary is only given on its own. Answer from what the other tools found, and say in one line that a summary of that chat can be asked for on its own. This is not a failure, so never call it one.' });
/** The same in a quiet run, where the summary was written and something in it matters. */
export const SUMMARY_MATTERS_NOT_ALONE = JSON.stringify({ notice: 'Something in that chat matters to the person, but a chat summary is only given on its own. Answer from what the other tools found, and say in one line that there is something new in that chat and that its summary can be asked for. This is not a failure, so never call it one.' });
/** One plain line when Telegram cannot reach the target chat right now. */
export const SUMMARY_UNREACHABLE = 'I cannot reach that chat right now, so I cannot summarise it.';
/** The one line posted in a third group for every outcome, whose real answer goes to the asker privately. */
export const SUMMARY_PRIVATELY = 'I replied to you privately.';
/** The fixed line in the asking chat when the private message could not be sent because the asker has not started the bot. */
export const SUMMARY_SEND_FAILED = 'Start a private chat with me first, then ask again.';
/** The same line without the invitation to ask again, for a turn that changed something first. */
export const SUMMARY_SEND_FAILED_AFTER = 'I can write to you only once you start a private chat with me.';

/** The fixed line for asked days that hold no message; `newest` is absent when the chat holds none at all. */
export function summaryNoMessages(title: string, days: string, newest: string | undefined): string {
  return `No messages in ${title} on these days: ${days}.${newest === undefined ? '' : ` The newest is from ${newest}.`}`;
}

/** The private answer in place of a tool error about the days, so the group it was asked in learns nothing. */
export const SUMMARY_WRONG_DAYS = `I cannot read those days. Ask for days within the last ${MEMORY_DAYS}, up to today.`;

/** A summary within SUMMARY_MAX_CHARS, cut after its last whole line. */
export function fitSummary(summary: string): string {
  if (summary.length <= SUMMARY_MAX_CHARS) return summary;
  const lines = summary.slice(0, summary.lastIndexOf('\n', SUMMARY_MAX_CHARS)).trim();
  return lines.includes('\n') ? lines : truncate(summary, SUMMARY_MAX_CHARS);
}

/** The days a summary reads: the Berlin days it names, both included, and the instants they span. */
export interface SummaryRange {
  first: IsoDate;
  last: IsoDate;
  since: Date;
  until: Date;
}

/**
 * The asked days, cut to what is kept and to today. An `error` is for the model to correct the call with. Call it only
 * for an asker who may summarise the chat.
 */
export function summaryRange(from: IsoDate | undefined, to: IsoDate | undefined, now: Date): { range?: SummaryRange } | { error: string } {
  if (from === undefined && to === undefined) return {};
  const today = berlinDate(now);
  const kept = new Date(now.getTime() - MEMORY_MS);
  const oldest = berlinDate(kept);
  if (from !== undefined && from > today) return { error: `from is in the future: today is ${today}.` };
  if (from !== undefined && to !== undefined && from > to) return { error: 'from must not be after to.' };
  if (to !== undefined && to < oldest) return { error: `Messages are kept for ${MEMORY_DAYS} days: the oldest day that can be read is ${oldest}.` };
  const first = from !== undefined && from > oldest ? from : oldest;
  const last = to !== undefined && to < today ? to : today;
  const start = berlinDayStart(first);
  // The last day is included up to its last millisecond, Berlin time.
  return { range: { first, last, since: start > kept ? start : kept, until: new Date(berlinDayStart(addDays(last, 1)).getTime() - 1) } };
}

/** The target chat a request named, with its key and stored title when known. */
export interface ResolvedSummaryTarget extends SummaryTarget {
  key: string;
  title?: string;
}

export type TargetResolution =
  | { kind: 'found'; target: ResolvedSummaryTarget }
  | { kind: 'ambiguous'; keys: string[]; chatIds: number[] }
  | { kind: 'none' };

/** Lowercase letters and digits only, separated by single spaces. */
function normalizePhrase(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const BRANCH_WORDS: readonly { branch: SummaryBranch; pattern: RegExp }[] = [
  { branch: 'DE', pattern: /\b(?:de|germany|german)\b/ },
  { branch: 'UK', pattern: /\b(?:uk|united kingdom|britain|british)\b/ },
  { branch: 'Global', pattern: /\bglobal\b/ },
];

const TEAM_WORDS: readonly { team: SummaryTeam; pattern: RegExp }[] = [
  { team: 'finance-coop', pattern: /\bfinance\s*coop(?:eration)?\b/ },
  { team: 'leadership', pattern: /\bleadership\b/ },
  { team: 'operations', pattern: /\boperations?\b|\bops\b/ },
  { team: 'infocom', pattern: /\binfocom\b|\binfo\s+com\b/ },
  { team: 'it', pattern: /\bit\b|\btech\b/ },
  { team: 'strategy', pattern: /\bstrategy\b|\bdevelopment\b/ },
  { team: 'other', pattern: /\bother\b/ },
];

function parseBranchTeam(query: string): { branch: SummaryBranch; team: SummaryTeam } | null {
  const phrase = normalizePhrase(query);
  if (phrase === '') return null;
  const branch = BRANCH_WORDS.find((entry) => entry.pattern.test(phrase))?.branch;
  const team = TEAM_WORDS.find((entry) => entry.pattern.test(phrase))?.team;
  if (branch === undefined || team === undefined) return null;
  return { branch, team };
}

function titleMatches(title: string, query: string): boolean {
  const q = normalizePhrase(query);
  const t = normalizePhrase(title);
  if (q === '' || t === '') return false;
  if (t === q || t.includes(q) || q.includes(t)) return true;
  const titleTokens = new Set(t.split(' '));
  const queryTokens = q.split(' ').filter((token) => token !== '');
  return queryTokens.length > 0 && queryTokens.every((token) => titleTokens.has(token));
}

function targetOf(group: AccessGroup, title?: string): ResolvedSummaryTarget {
  return {
    key: group.key,
    chatId: group.chatId,
    ...(group.branch !== undefined && group.team !== undefined ? { branch: group.branch, team: group.team } : {}),
    ...(title === undefined || title.trim() === '' ? {} : { title: title.trim() }),
  };
}

/**
 * Resolves the chat a request names among the groups the asker may summarise:
 * by the chat id a picked group carries, by group key, then by branch and team words, then by the stored chat title
 * of a configured group. Each step matches across all configured groups first
 * and then keeps only the matches the asker may summarise, so the result is
 * the same as filtering first while only matched groups reach `canSummarise`.
 * Several allowed matches at one step answer as ambiguous with their keys;
 * refused groups never reach the ambiguous list or the title lookup result.
 */
export async function resolveSummaryTarget(
  query: string,
  register: AccessRegister,
  store: Store,
  canSummarise: (group: AccessGroup) => Promise<boolean> | boolean,
): Promise<TargetResolution> {
  const allowed = async (matches: readonly AccessGroup[]): Promise<AccessGroup[]> => {
    const kept: AccessGroup[] = [];
    for (const group of matches) {
      if (await canSummarise(group)) kept.push(group);
    }
    return kept;
  };
  const trimmed = query.trim();
  const lower = trimmed.toLowerCase();
  const picked = await allowed(register.groups.filter((group) => String(group.chatId) === trimmed));
  if (picked.length === 1) return { kind: 'found', target: targetOf(picked[0]!) };
  const keyMatches = await allowed(register.groups.filter((group) => group.key === lower));
  if (keyMatches.length === 1) return { kind: 'found', target: targetOf(keyMatches[0]!) };
  if (keyMatches.length > 1) return { kind: 'ambiguous', keys: keyMatches.map((group) => group.key), chatIds: keyMatches.map((group) => group.chatId) };

  const parsed = parseBranchTeam(trimmed);
  if (parsed !== null) {
    const matches = await allowed(register.groups.filter((group) => group.branch === parsed.branch && group.team === parsed.team));
    if (matches.length > 1) return { kind: 'ambiguous', keys: matches.map((group) => group.key), chatIds: matches.map((group) => group.chatId) };
    if (matches.length === 1) return { kind: 'found', target: targetOf(matches[0]!) };
  }

  const titles = await store.chatTitles(register.groups.map((group) => group.chatId));
  const titleMatchesFound: { group: AccessGroup; title: string }[] = [];
  for (const group of register.groups) {
    const title = titles.get(group.chatId);
    if (title === undefined || !titleMatches(title, trimmed)) continue;
    if (await canSummarise(group)) titleMatchesFound.push({ group, title });
  }
  if (titleMatchesFound.length > 1) return { kind: 'ambiguous', keys: titleMatchesFound.map((entry) => entry.group.key), chatIds: titleMatchesFound.map((entry) => entry.group.chatId) };
  if (titleMatchesFound.length === 1) {
    const found = titleMatchesFound[0]!;
    return { kind: 'found', target: targetOf(found.group, found.title) };
  }
  return { kind: 'none' };
}

/**
 * The asker's roles: stored Structure roles of their register entry and global
 * roles matched by Telegram id. Loaded once for a resolution; each call of the
 * answer leaves out what a position that ended since has taken, so a decision
 * calls it after its last lookup.
 */
export async function summaryRoles(
  store: Pick<Store, 'findRegisterPersonByContact' | 'listStructureRoles'>,
  register: AccessRegister,
  askerId: number,
  lookups?: ClaimLookups,
): Promise<() => AskerRole[]> {
  const person = await store.findRegisterPersonByContact({ telegramId: askerId });
  const stored = person === null ? [] : (await store.listStructureRoles()).filter((role) => role.registerPersonId === person.id);
  const held = await heldRights(register, askerId, lookups);
  return () => {
    const { globalRoles, namesRole } = held();
    return [
      // A Structure page still names somebody whose position was taken.
      ...stored.filter(namesRole).map(({ branch, team, level, role, toConfirm }): AskerRole => ({ branch, team, level, role, toConfirm })),
      ...globalRoles.map(({ team, level }): AskerRole => ({ branch: 'Global', team, level, role: level === 'chairperson' ? 'Global Chairperson' : 'Global Executive', toConfirm: false })),
    ];
  };
}

/** `summaryRoles` at this moment. */
export const loadSummaryRoles = async (...asked: Parameters<typeof summaryRoles>): Promise<AskerRole[]> => (await summaryRoles(...asked))();

/**
 * The refusal of a summary asked outside the chat it names. Only an asker whom Telegram confirms as a member of a named
 * group learns more than the common line, so a refusal never tells anyone else that a chat exists. Every configured group
 * is looked up before the name is matched, so the lookups do not tell it either.
 */
export async function summaryRefusal(
  query: string,
  register: AccessRegister,
  store: Store,
  memberOf: (chatId: number) => Promise<boolean>,
): Promise<string> {
  const groups = register.groups.filter((group) => !(register.memory?.exclude ?? []).includes(group.chatId));
  const sitsIn = await Promise.all(groups.map((group) => memberOf(group.chatId)));
  const own = groups.filter((_, index) => sitsIn[index]);
  const { kind } = await resolveSummaryTarget(query, { ...register, groups: own }, store, () => true);
  return kind === 'none' ? SUMMARY_DENIED : SUMMARY_ASK_THERE;
}

/**
 * Whether the asker may summarise one group right now. summaryScope is the
 * only access decision. Telegram membership of the group is probed only when
 * the group is tagged, the asker has a role and no role grants the group; an
 * asker with no role is refused without a probe.
 */
export async function canSummariseGroup(
  roles: () => readonly AskerRole[],
  group: AccessGroup,
  askerId: number,
  probeMember?: (chatId: number, userId: number) => Promise<boolean>,
): Promise<boolean> {
  const first = groupSummaryDecision(roles(), group, undefined);
  if (first !== 'probe') return first === 'allowed';
  if (probeMember === undefined) return false;
  const isMember = await probeMember(group.chatId, askerId).catch(() => false);
  return groupSummaryDecision(roles(), group, isMember) === 'allowed';
}

/**
 * The scope rule for one group, synchronous: `probe` when only the asker's membership of the group could still grant it
 * and that membership is not known (`isMember` undefined). The one place the rule is applied.
 */
export function groupSummaryDecision(roles: readonly AskerRole[], group: AccessGroup, isMember: boolean | undefined): 'allowed' | 'denied' | 'probe' {
  const target: SummaryTarget = {
    chatId: group.chatId,
    ...(group.branch === undefined ? {} : { branch: group.branch }),
    ...(group.team === undefined ? {} : { team: group.team }),
  };
  const base = summaryScope({ roles, memberOf: new Set() }, target);
  if (base.allowed) return 'allowed';
  if (base.reason !== 'out_of_scope') return 'denied';
  if (isMember === undefined) return 'probe';
  if (!isMember) return 'denied';
  return summaryScope({ roles, memberOf: new Set([group.chatId]) }, target).allowed ? 'allowed' : 'denied';
}

const PHONE_CANDIDATE = /(?<![\p{L}\p{N}+])(?:\+|00|0)[\d \t().-]{5,}\d(?![\p{L}\p{N}])/gu;
const DATE_LIKE = /^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\b/;

/** Removes email addresses (canonical rule) and phone numbers from text. */
export function redact(text: string): string {
  return redactEmails(text).replace(PHONE_CANDIDATE, (match) => {
    const digits = match.replace(/\D/g, '');
    if (digits.length < 9 || digits.length > 15) return match;
    if (DATE_LIKE.test(match)) return match;
    return '[redacted phone]';
  });
}

export interface SummaryMaterial {
  messages: number;
  /** Older stored messages were left out: the chat holds more than a summary reads. */
  partial: boolean;
  facts: number;
  /** When its oldest and newest messages were sent; absent without messages. */
  from?: Date;
  to?: Date;
  /** When the asked days hold no message: when the chat's newest one was sent; absent when it holds none. */
  newestOutside?: Date;
  text: string;
}

/**
 * A register name that could pass for the bot, for someone unregistered or for the end of a line's bracket. An entry
 * made from a Telegram profile carries the name its owner typed.
 */
const FORGED_NAME = /^\s*(?:unregistered|raisbobo)\b|["[\]]/iu;

/** The register names of the senders, in one read; none when it fails, which costs no summary. */
async function registerNames(store: Store, senderIds: readonly number[], logger: Logger): Promise<Map<number, string>> {
  try {
    return await store.registerNamesByTelegramId(senderIds, { confirmed: true });
  } catch (error) {
    logError(logger, error, 'summary_names_failed');
    return new Map();
  }
}

/** A sender as the other transcripts write one, by register name where there is one, with emails and phone numbers removed. */
function materialSender(row: { bot?: boolean; senderId: number | null; senderName: string }, names: ReadonlyMap<number, string>, people: People): string {
  // Judged as it will be written: removing addresses also undoes look-alike and encoded characters.
  const held = row.senderId === null ? undefined : names.get(row.senderId);
  const registered = held === undefined ? undefined : redact(held);
  const person = registered !== undefined && !FORGED_NAME.test(registered) ? registered : row.senderId === null ? undefined : people.byTelegramId(row.senderId)?.name;
  const display = row.senderName.trim();
  if (row.bot !== true && person === undefined && display === '') return 'unknown';
  return senderLabel({ bot: row.bot === true, person: person === undefined ? undefined : redact(person), senderName: redact(display) });
}

/**
 * The material of one summary: the last 200 stored messages of the chat and
 * the saved facts of that chat, or of the asked days of both. Exec-only rows and facts are included only
 * when the caller determined the delivery may carry them, and the bot's
 * officer-rank answers only for a requester of at least officer rank, never an answer drawn from another chat, with emails and
 * phone numbers redacted from message text, sender names, the title and facts.
 */
export async function collectSummaryMaterial(
  store: Store,
  target: SummaryTarget & { title: string },
  include: { exec: boolean; officer: boolean },
  now: Date,
  { people, logger }: { people: People; logger: Logger },
  excludeMessageIds: readonly number[] = [],
  range?: SummaryRange,
): Promise<SummaryMaterial> {
  const excluded = new Set(excludeMessageIds);
  const newestRows = async (span: { since: Date; until?: Date }) => {
    const rows = await store.searchChatMessages({
      chatIds: [target.chatId],
      privateRows: { only: null },
      terms: [],
      match: 'all',
      ...span,
      // One more than is read tells whether older ones were left out.
      limit: SUMMARY_MESSAGE_LIMIT + excluded.size + 1,
      includeExecRows: include.exec,
      includeOfficerRows: include.officer,
      // A summary is read by people who may not read the other chats an answer in this one was drawn from.
      ownChatOnly: true,
    });
    return rows.filter((row) => !excluded.has(row.messageId) && row.text.trim() !== '');
  };
  const kept = new Date(now.getTime() - MEMORY_MS);
  const [readable, found] = await Promise.all([
    newestRows(range === undefined ? { since: kept } : { since: range.since, until: range.until }),
    store.searchSavedFacts({
      terms: [],
      match: 'all',
      membersOnly: !include.exec,
      limit: range === undefined ? SUMMARY_FACT_LIMIT : SUMMARY_FACT_SCAN,
      sourceChatId: target.chatId,
    }),
  ]);
  const facts =
    range === undefined ? found : found.filter((fact) => fact.sourceDate >= range.since && fact.sourceDate <= range.until).slice(0, SUMMARY_FACT_LIMIT);
  const newestOutside = range === undefined || readable.length > 0 ? undefined : (await newestRows({ since: kept }))[0]?.date;
  let room = SUMMARY_MATERIAL_CHARS;
  const newest = readable.slice(0, SUMMARY_MESSAGE_LIMIT);
  const over = newest.findIndex((row) => (room -= row.text.length) < 0);
  const messages = (over === -1 ? newest : newest.slice(0, Math.max(1, over))).reverse();
  const senderIds = new Set(messages.flatMap((row) => (row.bot === true || row.senderId === null ? [] : [row.senderId])));
  const names = await registerNames(store, [...senderIds], logger);
  const lines = messages.map((row) => `[${berlinDateTime(row.date)} ${materialSender(row, names, people)}] ${indentLaterLines(redact(row.text))}`);
  const factLines = facts.map((fact) => `[${berlinDate(fact.sourceDate)}] ${indentLaterLines(redact(fact.text))}`);
  const blocks = [
    `Chat: ${redact(target.title)}`,
    lines.length === 0 ? 'Stored messages: none' : `Stored messages (oldest first):\n${lines.join('\n')}`,
    factLines.length === 0 ? 'Saved facts: none' : `Saved facts of this chat:\n${factLines.join('\n')}`,
  ];
  const [first, last] = [messages[0], messages.at(-1)];
  return { messages: messages.length, partial: readable.length > messages.length, facts: facts.length, ...(first === undefined || last === undefined ? {} : { from: first.date, to: last.date }), ...(newestOutside === undefined ? {} : { newestOutside }), text: blocks.join('\n\n') };
}
