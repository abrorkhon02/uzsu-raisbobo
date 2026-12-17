import type { Clock } from './clock';
import type { LinearClient, LinearIssue } from './linear/types';
import type { Logger } from './logger';
import type { People } from './people';
import type { ForumTopic, RegisterPerson, StatusAsk, StructureRole, Store } from './store/types';
import { encodeIdentifier } from './linear/identifier';
import { STRUCTURE_ROLE_LEVELS } from './structure/levels';
import { STATUS_ASK_REPLY_DAYS, STATUS_REPLY_BLOCK, STATUS_ROUND_REPORT_DAYS } from './statusRoundRules';
import { escapeHtml, truncate } from './text';

// Status rounds: one plain message per assignee in their team's topic, and
// the reply context that turns their answer into one confirmation card.

export const STATUS_ASK_FOOTER = 'Reply to this message: done, in progress or blocked, and a new date if it moves.';
export const MAX_DESCRIPTION_LINE_CHARS = 120;
/** One status ask message stays under this many characters; a person with more issues gets several messages. */
export const MAX_STATUS_ASK_CHARS = 3500;

/** Team word matching for structure teams and register team text. */
export type TeamKey = 'leadership' | 'operations' | 'infocom' | 'finance-coop' | 'it' | 'strategy';

const TEAM_PATTERNS: readonly { key: TeamKey; pattern: RegExp }[] = [
  { key: 'finance-coop', pattern: /fin\s*&\s*coop|finance|fin-?coop/i },
  { key: 'operations', pattern: /operations/i },
  { key: 'infocom', pattern: /infocom/i },
  { key: 'leadership', pattern: /leadership/i },
  { key: 'strategy', pattern: /strategy/i },
  { key: 'it', pattern: /(^|[^a-z0-9])it([^a-z0-9]|$)/i },
];

/** The team key a team value or topic name names, or null when it names none. */
export function teamKeyOf(value: string | null | undefined): TeamKey | null {
  if (value === null || value === undefined) return null;
  const text = value.trim();
  if (text === '') return null;
  return TEAM_PATTERNS.find((entry) => entry.pattern.test(text))?.key ?? null;
}

/** The topic of this chat whose name matches the team, or null when none matches. */
export function topicForTeam(topics: readonly ForumTopic[], team: TeamKey | null): ForumTopic | null {
  if (team === null) return null;
  return topics.find((topic) => teamKeyOf(topic.name) === team) ?? null;
}

/**
 * The team key of a register person: their structure roles first, the role of
 * the highest level (STRUCTURE_ROLE_LEVELS order, chairperson first, listing
 * order on a tie) deciding when they hold roles in several teams; their
 * register team text second.
 */
export function teamOfPerson(person: RegisterPerson, roles: readonly StructureRole[]): TeamKey | null {
  const held = roles
    .filter((role) => role.registerPersonId === person.id && role.team !== 'other')
    .map((role, order) => ({ role, order }))
    .sort((a, b) => STRUCTURE_ROLE_LEVELS.indexOf(a.role.level) - STRUCTURE_ROLE_LEVELS.indexOf(b.role.level) || a.order - b.order);
  return held.length > 0 ? teamKeyOf(held[0]!.role.team) : teamKeyOf(person.team);
}

/** The identifier shown to people: a stored WORKSPACE: prefix removed. */
export function displayIdentifier(identifier: string): string {
  return identifier.slice(identifier.lastIndexOf(':') + 1);
}

/**
 * The identifier stored for an asked issue: WORKSPACE:IDENT when the issue's
 * team id carries a configured workspace label (the composite client's scheme),
 * so linear.getIssue resolves it even when two workspaces share a team key.
 */
export function storedIdentifier(issue: Pick<LinearIssue, 'identifier' | 'team'>, workspaceLabels: readonly string[]): string {
  return encodeIdentifier(issue.identifier, issue.team.id, workspaceLabels);
}

/** The first sentence of an issue description, whitespace collapsed and cut to the line limit; null when empty. */
export function firstSentence(description: string | null): string | null {
  if (description === null) return null;
  const clean = description.replace(/\s+/g, ' ').trim();
  if (clean.length === 0) return null;
  const match = /^(.+?[.!?])(?:\s|$)/.exec(clean);
  return truncate(match === null ? clean : match[1]!, MAX_DESCRIPTION_LINE_CHARS);
}

/** How a person is mentioned in the posted HTML: a tg://user link with their name (never a stored @handle, which may be stale); the bare name without a Telegram id. */
export function htmlMention(person: Pick<RegisterPerson, 'name' | 'telegramId'>): string {
  if (person.telegramId !== null) return `<a href="tg://user?id=${person.telegramId}">${escapeHtml(person.name)}</a>`;
  return escapeHtml(person.name);
}

function issueBlock(issue: LinearIssue): string {
  const line = firstSentence(issue.description);
  return [
    `• <a href="${escapeHtml(issue.url)}">${escapeHtml(issue.identifier)}</a> ${escapeHtml(issue.title)}`,
    ...(line === null ? [] : [escapeHtml(line)]),
  ].join('\n');
}

/** The one plain message posted for one person: mention and short ask, one block per issue, the reply line. */
export function statusAskHtml(person: Pick<RegisterPerson, 'name' | 'telegramId'>, issues: readonly LinearIssue[]): string {
  return [`${htmlMention(person)}, quick status check on your tasks:`, ...issues.map(issueBlock), STATUS_ASK_FOOTER].join('\n\n');
}

/** One person's issues cut into messages that each stay under MAX_STATUS_ASK_CHARS; every issue lands in exactly one message. */
export function statusAskMessages(
  person: Pick<RegisterPerson, 'name' | 'telegramId'>,
  issues: readonly LinearIssue[],
): { html: string; issues: LinearIssue[] }[] {
  const chunks: LinearIssue[][] = [];
  let current: LinearIssue[] = [];
  for (const issue of issues) {
    if (current.length > 0 && statusAskHtml(person, [...current, issue]).length > MAX_STATUS_ASK_CHARS) {
      chunks.push(current);
      current = [];
    }
    current.push(issue);
  }
  if (current.length > 0) chunks.push(current);
  return chunks.map((chunk) => ({ html: statusAskHtml(person, chunk), issues: chunk }));
}

/** Who is replying: an exec sees every asked issue, a linked officer only those of their own teams, anyone else none. */
export type StatusAudience = { kind: 'exec' } | { kind: 'officer'; teamIds: ReadonlySet<string> } | { kind: 'member' };

export interface StatusReplyInput {
  chatId: number;
  threadId: number;
  repliedMessageId: number | undefined;
  repliedFromBot: boolean;
  replierId: number;
  replierFallbackName: string;
  now: Date;
  /** Read only once an ask was found, so a turn that replies to no ask never resolves it. */
  audience: () => Promise<StatusAudience>;
}

export interface StatusReplyDeps {
  store: Pick<Store, 'findStatusAskByMessage' | 'listStatusAsksInThread' | 'findRegisterPersonByContact' | 'markStatusAskAnswered'>;
  linear: Pick<LinearClient, 'getIssue'>;
  people: People;
  logger: Logger;
}

/** The result of reading a reply: the context block for the turn (null for none) and the mark to run once the turn is admitted. */
export interface StatusReply {
  context: string | null;
  /** Marks the ask answered; set only for a reply by the asked person. Never throws. */
  markAnswered: (() => Promise<void>) | null;
}

const NO_STATUS_REPLY: StatusReply = { context: null, markAnswered: null };

/**
 * The asks of one round: all of one person's asks in a thread with the same
 * askedAt (one round can be split across several messages), by message order.
 */
function roundOf(asks: readonly StatusAsk[], of: StatusAsk): StatusAsk[] {
  return asks
    .filter((ask) => ask.personTelegramId === of.personTelegramId && ask.askedAt.getTime() === of.askedAt.getTime())
    .sort((a, b) => a.messageId - b.messageId);
}

/**
 * The context of a message replying to a status ask. A direct reply to an ask
 * message resolves that message's whole round; a reply to a later Rais message
 * in the topic resolves the replier's most recent round before that message
 * within STATUS_ASK_REPLY_DAYS, answered or not (an older round is never
 * reached). Context and marking apply only while the round has an unanswered
 * ask: the context covers the union of the round's issues and the returned
 * callback marks every unanswered ask of the round, for the asked person
 * only. The block is built for execs and linked officers (officers see only
 * the issues of their own teams); members get none.
 */
export async function resolveStatusReply(input: StatusReplyInput, deps: StatusReplyDeps): Promise<StatusReply> {
  if (input.repliedMessageId === undefined) return NO_STATUS_REPLY;
  const { store, linear, people, logger } = deps;
  let round: StatusAsk[] = [];
  try {
    const direct = await store.findStatusAskByMessage(input.chatId, input.repliedMessageId);
    if (direct !== null) {
      // The thread listing only widens a split round; the matched ask alone still answers the reply when it fails.
      try {
        round = roundOf(await store.listStatusAsksInThread(direct.chatId, direct.threadId), direct);
      } catch (error) {
        logger.warn({ event: 'status_reply_round_failed', err: { name: (error as Error).name } }, 'status round lookup failed');
      }
      if (round.length === 0) round = [direct];
    } else if (input.repliedFromBot) {
      const since = input.now.getTime() - STATUS_ASK_REPLY_DAYS * 24 * 60 * 60 * 1000;
      const mine = (await store.listStatusAsksInThread(input.chatId, input.threadId)).filter(
        (candidate) => candidate.personTelegramId === input.replierId && candidate.askedAt.getTime() >= since,
      );
      const latest = mine
        .filter((candidate) => candidate.messageId < input.repliedMessageId!)
        .reduce<StatusAsk | null>((best, candidate) => (best === null || candidate.askedAt.getTime() > best.askedAt.getTime() ? candidate : best), null);
      if (latest !== null) round = roundOf(mine, latest);
    }
  } catch (error) {
    logger.warn({ event: 'status_reply_lookup_failed', err: { name: (error as Error).name } }, 'status ask lookup failed');
    return NO_STATUS_REPLY;
  }
  const open = round.filter((ask) => ask.answeredAt === null);
  if (open.length === 0) return NO_STATUS_REPLY;
  const found = round[0]!;
  const isAskedPerson = input.replierId === found.personTelegramId;
  const markAnswered = isAskedPerson
    ? async (): Promise<void> => {
        for (const ask of open) {
          try {
            await store.markStatusAskAnswered(ask.chatId, ask.messageId, input.replierId, input.now);
          } catch (error) {
            logger.warn({ event: 'status_ask_answer_failed', err: { name: (error as Error).name } }, 'status ask answer not marked');
          }
        }
      }
    : null;
  const audience = await input.audience();
  if (audience.kind === 'member') return { context: null, markAnswered };

  const states: string[] = [];
  const shown: string[] = [];
  for (const identifier of [...new Set(round.flatMap((ask) => ask.issueIdentifiers))]) {
    let issue: LinearIssue | null = null;
    try {
      issue = await linear.getIssue(identifier);
    } catch (error) {
      logger.warn({ event: 'status_reply_issue_failed', err: { name: (error as Error).name } }, 'status ask issue unreadable');
    }
    if (audience.kind === 'officer' && (issue === null || !audience.teamIds.has(issue.team.id))) continue;
    shown.push(displayIdentifier(identifier));
    if (issue === null) {
      states.push(`- ${displayIdentifier(identifier)}: could not be read from Linear now`);
    } else {
      const assignee = (issue.assigneeEmail ? people.byEmail(issue.assigneeEmail)?.name : undefined) ?? issue.assigneeName ?? 'unassigned';
      states.push(`- ${issue.identifier} ${issue.title}: state ${issue.state.name}, due ${issue.dueDate ?? 'none'}, assignee ${assignee}, url ${issue.url}`);
    }
  }
  if (shown.length === 0) return { context: null, markAnswered };
  const askedName = await registerName(store, people, found.personTelegramId, 'the asked person');
  const replierName = await registerName(store, people, input.replierId, input.replierFallbackName);
  const lines = [
    STATUS_REPLY_BLOCK,
    `Asked person: ${askedName}.`,
    `Replier now: ${replierName} (${isAskedPerson ? 'the asked person' : 'not the asked person'}).`,
    `Asked issues: ${shown.join(', ')}.`,
    'Current state in Linear:',
    ...states,
  ];
  return { context: lines.join('\n'), markAnswered };
}

async function registerName(
  store: Pick<Store, 'findRegisterPersonByContact'>,
  people: People,
  telegramId: number,
  fallback: string,
): Promise<string> {
  try {
    const person = await store.findRegisterPersonByContact({ telegramId });
    if (person !== null) return person.name;
  } catch {
    // A register read failure falls back to the known names.
  }
  return people.byTelegramId(telegramId)?.name ?? fallback;
}

/** The start of the window a status report covers. */
export function statusReportSince(clock: Clock): Date {
  return new Date(clock().getTime() - STATUS_ROUND_REPORT_DAYS * 24 * 60 * 60 * 1000);
}
