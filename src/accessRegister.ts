import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { ConfigError, describeIssues, MEMBER_MAX_TOKENS } from './config';
import type { People } from './people';
import type { DecisionLookups, LookupLog } from './access';
import { STRUCTURE_ROLE_BRANCHES, STRUCTURE_ROLE_TEAMS, type STRUCTURE_ROLE_LEVELS } from './structure/roles';
import { escapeHtml } from './text';

// The access register, from config/access.json: the one owner of who RaisBobo
// works for. The file is server-only and gitignored. A missing file keeps the
// behaviour from before the register: people.json plus the Superheroes group,
// with the member tier off.

export const ACCESS_PATH = 'config/access.json';
export const GROUP_KEY_PATTERN = /^[a-z0-9-]{1,32}$/;
const MAIL_LABEL_PATTERN = /^[A-Z0-9_]{1,20}$/;
/** Telegram group and supergroup ids are negative; anything above this is a user or a typo. */
const MAX_GROUP_CHAT_ID = -10_000;

export const DEFAULT_MEMBER_DAILY_REQUESTS = 200;
export const DEFAULT_MEMBER_MAX_ANSWER_TOKENS = MEMBER_MAX_TOKENS;

const KEY_RULE = 'key must be 1 to 32 characters of a-z, 0-9 and -';
const CHAT_RULE = 'chatId must be a group chat id (-10000 or lower)';
const COUNTRY_RULE = 'country must be DE or UK';
const KIND_RULE = 'kind must be exec or members';
const ID_RULE = 'must be a Telegram id (a positive whole number)';
const DUPLICATE_KEY_RULE = 'key is listed twice';
const DUPLICATE_CHAT_RULE = 'chatId is listed twice';
const DUPLICATE_ID_RULE = 'must not list the same person twice';
const EXEC_GROUP_RULE = 'must list at least one exec group';
const SUPERHEROES_RULE = 'GROUP_CHAT_ID must be listed as a DE exec group';
const EXEC_PERSON_RULE = 'every exec must be a person in people.json';
const MUST_BE_EXEC_RULE = 'must be an exec';
const MAIL_LABEL_RULE = 'label must be 1 to 20 characters of A-Z, 0-9 and _';
const MAIL_READERS_RULE = 'must list at least one Telegram id';
const ALERTS_GROUP_RULE = 'chatKey must name an exec group';
const TOPIC_RULE = 'topicId must be greater than 1: topic 1 is the General topic';
const DAILY_REQUESTS_RULE = `dailyRequests must be a whole number from 1 to ${DEFAULT_MEMBER_DAILY_REQUESTS}`;
const ANSWER_TOKENS_RULE = `maxAnswerTokens must be a whole number from 100 to ${DEFAULT_MEMBER_MAX_ANSWER_TOKENS}`;
const EXCLUDE_RULE = 'exclude must be a list of chat ids';
const DUPLICATE_EXCLUDE_RULE = 'exclude must not list the same chat twice';
const BRANCH_RULE = `branch must be one of ${STRUCTURE_ROLE_BRANCHES.join(', ')}`;
const TEAM_RULE = `team must be one of ${STRUCTURE_ROLE_TEAMS.join(', ')}`;
const BRANCH_TEAM_RULE = 'branch and team must be set together';
const GLOBAL_ROLE_ID_RULE = 'telegramId is required and must be a Telegram id (a positive whole number)';
const GLOBAL_LEVEL_RULE = 'level must be chairperson or executive';
export const BRIEF_ENV_RULE =
  'BRIEF_TELEGRAM_ID must be unset while config/access.json exists: list the brief recipients in its brief field';

export type GroupCountry = 'DE' | 'UK';
export type GroupKind = 'exec' | 'members';
export type GroupBranch = (typeof STRUCTURE_ROLE_BRANCHES)[number];
export type GroupTeam = (typeof STRUCTURE_ROLE_TEAMS)[number];
export type GlobalRoleLevel = 'chairperson' | 'executive';

/** One UzSU chat RaisBobo works in. */
export interface AccessGroup {
  key: string;
  chatId: number;
  country: GroupCountry;
  kind: GroupKind;
  /** The branch and team the chat covers, for chat summaries; both or neither. */
  branch?: GroupBranch;
  team?: GroupTeam;
  /** The Linear teams (keys or names) whose members, projects and views this chat may see; absent, those reads answer in a private chat only. */
  linearTeams?: string[];
}

/** A global role of the register; its branch is always Global and it is matched by Telegram id only. */
export interface GlobalRole {
  telegramId: number;
  level: GlobalRoleLevel;
  team: GroupTeam;
}

/** One of the named top leaders of a country. */
export interface Leader {
  telegramId: number;
  country: GroupCountry;
}

/** Where application alert copies go besides the routed team lead. */
export interface AlertTarget {
  chatKey: string;
  chatId: number;
  topicId?: number;
}

/** The limits of the member tier. */
export interface MemberLimits {
  dailyRequests: number;
  maxAnswerTokens: number;
}

/** The discussion memory settings. */
export interface MemorySettings {
  /** Chats whose messages are never stored. */
  exclude: readonly number[];
}

/** How the exec groups of somebody with a claimed position are asked: past the cache, within one decision, and who hears of a failed lookup. */
export interface ClaimLookups {
  fresh?: boolean;
  lookups?: DecisionLookups;
  log?: LookupLog;
}

/** What somebody has at one moment, once it is known which exec groups they are in. */
export interface HeldRights {
  /** Whether the exec list of the files makes them an exec, as opposed to a claimed position alone. */
  execByFiles: boolean;
  leads: readonly GroupBranch[];
  /** Their leading places from claims that count. */
  claimed: readonly { country: GroupBranch }[];
  globalRoles: readonly GlobalRole[];
  /** Whether what names them in this country still counts: not after a position there was ended, but for what they hold there now. */
  names: (country: GroupBranch) => boolean;
  /** Whether it still makes them an executive there: a member or officer position brings no executive right back. */
  namesExec: (country: GroupBranch) => boolean;
  /** The same for a role of a Structure page. */
  namesRole: (role: { branch: GroupBranch; team: string; level: (typeof STRUCTURE_ROLE_LEVELS)[number] }) => boolean;
}

/** What the confirmed and ended positions say beyond the lists of the register. */
export interface RegisterPositions {
  /** The countries whose exec groups make somebody an exec in `country`, or anywhere without one; null for every group, empty for none. */
  execIn(userId: number, country?: GroupCountry): readonly GroupBranch[] | null;
  /** The countries whose exec groups give them nothing any more. */
  shut(userId: number): readonly GroupCountry[];
  /** An exec of the files or of a position who is none now. */
  taken(userId: number): boolean;
  /** What they may do is not known now, because the table could not be read: they get nothing and nobody acts on them. */
  suspended(userId: number): boolean;
  /** Whether that is so for anybody now. */
  anySuspended(): boolean;
  /** The countries whose exec groups somebody with a leading position from a claim is in; asks nobody about anyone else, whose rights need none. */
  execGroups(userId: number, lookups?: ClaimLookups): Promise<readonly GroupCountry[]>;
  /** What they have now, being in the exec groups of these countries. */
  held(userId: number, inExecGroupsOf: readonly GroupCountry[]): HeldRights;
  /** What an exec whom people.json does not list is called. */
  name(userId: number): string;
}

/** What a right beyond being an exec is read from. */
export type RightsRegister = Pick<AccessRegister, 'owner' | 'exec' | 'leaders' | 'globalRoles' | 'positions'>;

/**
 * What somebody has now beyond being an exec: the lists of the register, where a right from a claimed position counts only
 * while they are in an exec group of its country. Telegram is asked first; the answer reads the positions each time it is
 * called, so that one that ended while something else was awaited counts.
 */
export async function heldRights(register: RightsRegister, userId: number, lookups?: ClaimLookups): Promise<() => HeldRights> {
  const { positions } = register;
  if (positions !== undefined) {
    const groups = await positions.execGroups(userId, lookups);
    return () => positions.held(userId, groups);
  }
  return () => ({
    execByFiles: register.exec.includes(userId),
    leads: (register.leaders ?? []).filter(({ telegramId }) => telegramId === userId).map(({ country }) => country),
    claimed: [],
    globalRoles: (register.globalRoles ?? []).filter(({ telegramId }) => telegramId === userId),
    names: () => true,
    namesExec: () => true,
    namesRole: () => true,
  });
}

/** The resolved register: validated, with defaults applied. */
export interface AccessRegister {
  /** True when config/access.json exists; false for the fallback. */
  on: boolean;
  groups: readonly AccessGroup[];
  /** Telegram ids of the executives; each is in people.json. */
  exec: readonly number[];
  /** Telegram ids that receive the morning brief; each is an exec. */
  brief: readonly number[];
  /** Mailbox label to the Telegram ids that may read it; each is an exec. */
  mail: ReadonlyMap<string, readonly number[]>;
  alerts?: AlertTarget;
  /** The Telegram id that may run /access. */
  owner?: number;
  /** The member tier; null means it is off. */
  members: MemberLimits | null;
  /** The discussion memory; absent means nothing is excluded. */
  memory?: MemorySettings;
  /** The top leadership of each country, by Telegram id; each is an exec. No title or team name makes a leader. */
  leaders?: readonly Leader[];
  /** Global roles for chat summaries, matched by Telegram id at request time. */
  globalRoles?: readonly GlobalRole[];
  /** Absent in the register of the files alone. */
  positions?: RegisterPositions;
}

export interface AccessRegisterOptions {
  people: People;
  /** GROUP_CHAT_ID: the Superheroes group. */
  groupChatId: number;
  /** BRIEF_TELEGRAM_ID, when set. */
  briefTelegramId?: number;
}

const telegramId = z.number({ error: ID_RULE }).int(ID_RULE).positive(ID_RULE);
const idList = z.array(telegramId, { error: `must be a list of Telegram ids` });

const groupSchema = z.strictObject({
  key: z.string({ error: KEY_RULE }).regex(GROUP_KEY_PATTERN, KEY_RULE),
  chatId: z.number({ error: CHAT_RULE }).int(CHAT_RULE).max(MAX_GROUP_CHAT_ID, CHAT_RULE),
  country: z.enum(['DE', 'UK'], { error: COUNTRY_RULE }),
  kind: z.enum(['exec', 'members'], { error: KIND_RULE }),
  branch: z.enum(STRUCTURE_ROLE_BRANCHES, { error: BRANCH_RULE }).optional(),
  team: z.enum(STRUCTURE_ROLE_TEAMS, { error: TEAM_RULE }).optional(),
  linearTeams: z.array(z.string().trim().min(1).max(64), { error: 'linearTeams must be a list of Linear team keys or names' }).max(20).optional(),
});

const globalRoleSchema = z.strictObject({
  telegramId: z.number({ error: GLOBAL_ROLE_ID_RULE }).int(GLOBAL_ROLE_ID_RULE).positive(GLOBAL_ROLE_ID_RULE),
  level: z.enum(['chairperson', 'executive'], { error: GLOBAL_LEVEL_RULE }),
  team: z.enum(STRUCTURE_ROLE_TEAMS, { error: TEAM_RULE }),
});

const leaderSchema = z.strictObject({
  telegramId,
  country: z.enum(['DE', 'UK'], { error: COUNTRY_RULE }),
});

const registerSchema = z.strictObject({
  groups: z.array(groupSchema, { error: 'must be a list of groups' }).min(1, EXEC_GROUP_RULE),
  exec: idList.min(1, 'must list at least one Telegram id'),
  brief: idList.default([]),
  mail: z
    .record(z.string().regex(MAIL_LABEL_PATTERN, MAIL_LABEL_RULE), idList.min(1, MAIL_READERS_RULE), {
      error: 'must map mailbox labels to lists of Telegram ids',
    })
    .default({}),
  alerts: z
    .strictObject({
      chatKey: z.string({ error: ALERTS_GROUP_RULE }),
      topicId: z.number({ error: TOPIC_RULE }).int(TOPIC_RULE).gt(1, TOPIC_RULE).optional(),
    })
    .optional(),
  owner: telegramId.optional(),
  members: z
    .strictObject({
      dailyRequests: z
        .number({ error: DAILY_REQUESTS_RULE })
        .int(DAILY_REQUESTS_RULE)
        .min(1, DAILY_REQUESTS_RULE)
        .max(DEFAULT_MEMBER_DAILY_REQUESTS, DAILY_REQUESTS_RULE)
        .default(DEFAULT_MEMBER_DAILY_REQUESTS),
      maxAnswerTokens: z
        .number({ error: ANSWER_TOKENS_RULE })
        .int(ANSWER_TOKENS_RULE)
        .min(100, ANSWER_TOKENS_RULE)
        .max(DEFAULT_MEMBER_MAX_ANSWER_TOKENS, ANSWER_TOKENS_RULE)
        .default(DEFAULT_MEMBER_MAX_ANSWER_TOKENS),
    })
    .default({ dailyRequests: DEFAULT_MEMBER_DAILY_REQUESTS, maxAnswerTokens: DEFAULT_MEMBER_MAX_ANSWER_TOKENS }),
  memory: z
    .strictObject({
      exclude: z.array(z.number({ error: EXCLUDE_RULE }).int(EXCLUDE_RULE), { error: EXCLUDE_RULE }).default([]),
    })
    .default({ exclude: [] }),
  globalRoles: z.array(globalRoleSchema, { error: 'must be a list of global roles' }).default([]),
  leaders: z.array(leaderSchema, { error: 'must be a list of leaders' }).default([]),
});

function hasDuplicates(values: readonly number[]): boolean {
  return new Set(values).size !== values.length;
}

/**
 * Parses the contents of access.json. Errors name the field and the rule,
 * never a Telegram id or any other value.
 */
export function parseAccessRegister(json: string, options: AccessRegisterOptions): AccessRegister {
  const fail = (message: string): never => {
    throw new ConfigError(`${ACCESS_PATH}: ${message}`);
  };
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return fail('is not valid JSON');
  }
  const result = registerSchema.safeParse(raw);
  if (!result.success) return fail(describeIssues(result.error));
  const data = result.data;

  // Every problem of the register is collected, so one start attempt names them all.
  const problems: string[] = [];
  const problem = (message: string): void => {
    problems.push(message);
  };

  const keys = new Set<string>();
  const chats = new Set<number>();
  data.groups.forEach((group, index) => {
    if (keys.has(group.key)) problem(`groups.${index}: ${DUPLICATE_KEY_RULE}`);
    if (chats.has(group.chatId)) problem(`groups.${index}: ${DUPLICATE_CHAT_RULE}`);
    if ((group.branch === undefined) !== (group.team === undefined)) problem(`groups.${index}: ${BRANCH_TEAM_RULE}`);
    keys.add(group.key);
    chats.add(group.chatId);
  });

  const globalRoles: GlobalRole[] = data.globalRoles.map((entry) => ({
    telegramId: entry.telegramId,
    level: entry.level,
    team: entry.team,
  }));
  if (!data.groups.some((group) => group.kind === 'exec')) problem(`groups: ${EXEC_GROUP_RULE}`);
  const superheroes = data.groups.find((group) => group.chatId === options.groupChatId);
  if (!superheroes || superheroes.kind !== 'exec' || superheroes.country !== 'DE') problem(`groups: ${SUPERHEROES_RULE}`);

  if (hasDuplicates(data.exec)) problem(`exec: ${DUPLICATE_ID_RULE}`);
  if (!data.exec.every((id) => options.people.byTelegramId(id) !== undefined)) problem(`exec: ${EXEC_PERSON_RULE}`);
  const exec = new Set(data.exec);

  if (hasDuplicates(data.brief)) problem(`brief: ${DUPLICATE_ID_RULE}`);
  if (!data.brief.every((id) => exec.has(id))) problem(`brief: every recipient ${MUST_BE_EXEC_RULE}`);

  const mail = new Map<string, readonly number[]>();
  for (const [label, readers] of Object.entries(data.mail)) {
    if (hasDuplicates(readers)) problem(`mail.${label}: ${DUPLICATE_ID_RULE}`);
    if (!readers.every((id) => exec.has(id))) problem(`mail.${label}: every reader ${MUST_BE_EXEC_RULE}`);
    mail.set(label, [...readers]);
  }

  let alerts: AlertTarget | undefined;
  if (data.alerts) {
    const target = data.groups.find((group) => group.key === data.alerts!.chatKey);
    if (!target || target.kind !== 'exec') {
      problem(`alerts: ${ALERTS_GROUP_RULE}`);
    } else {
      alerts = {
        chatKey: target.key,
        chatId: target.chatId,
        ...(data.alerts.topicId === undefined ? {} : { topicId: data.alerts.topicId }),
      };
    }
  }

  if (data.owner !== undefined && !exec.has(data.owner)) problem(`owner: ${MUST_BE_EXEC_RULE}`);
  if (hasDuplicates(data.leaders.map((leader) => leader.telegramId))) problem(`leaders: ${DUPLICATE_ID_RULE}`);
  if (!data.leaders.every((leader) => exec.has(leader.telegramId))) problem(`leaders: every leader ${MUST_BE_EXEC_RULE}`);
  if (hasDuplicates(data.memory.exclude)) problem(`memory: ${DUPLICATE_EXCLUDE_RULE}`);
  if (options.briefTelegramId !== undefined) problem(BRIEF_ENV_RULE);
  if (problems.length > 0) fail(problems.join('; '));

  return {
    on: true,
    groups: data.groups.map((group) => ({ ...group, ...(group.linearTeams === undefined ? {} : { linearTeams: [...group.linearTeams] }) })),
    exec: [...data.exec],
    brief: [...data.brief],
    mail,
    ...(alerts ? { alerts } : {}),
    ...(data.owner === undefined ? {} : { owner: data.owner }),
    members: { ...data.members },
    memory: { exclude: [...data.memory.exclude] },
    globalRoles,
    leaders: data.leaders.map((leader) => ({ ...leader })),
  };
}

/** The register, or null when the file is missing (the fallback applies then). */
export function loadAccessRegister(options: AccessRegisterOptions, path = ACCESS_PATH): AccessRegister | null {
  if (!existsSync(path)) return null;
  return parseAccessRegister(readFileSync(path, 'utf8'), options);
}

/** The key of the Superheroes group in the fallback register. */
export const FALLBACK_GROUP_KEY = 'superheroes';

export interface FallbackRegisterOptions {
  people: People;
  groupChatId: number;
  briefTelegramId?: number;
  /** The validated mailboxes, whose own readers stand; null or absent when mail is off. */
  mailboxes?: readonly { label: string; readers: readonly number[] }[] | null;
}

/**
 * The register without config/access.json: the Superheroes group as the one
 * DE exec group, everyone in people.json as exec, BRIEF_TELEGRAM_ID as the
 * brief recipient, the readers of mailboxes.json, no owner and the member
 * tier off. This is the behaviour from before the register.
 */
export function fallbackRegister(options: FallbackRegisterOptions): AccessRegister {
  return {
    on: false,
    groups: [{ key: FALLBACK_GROUP_KEY, chatId: options.groupChatId, country: 'DE', kind: 'exec' }],
    exec: options.people.all.map((person) => person.telegramId),
    brief: options.briefTelegramId === undefined ? [] : [options.briefTelegramId],
    mail: new Map((options.mailboxes ?? []).map((mailbox) => [mailbox.label, [...mailbox.readers]])),
    members: null,
    memory: { exclude: [] },
  };
}

const FLAG = { DE: '🇩🇪', UK: '🇬🇧' } as const;

/**
 * The summary /access shows the owner, as Telegram HTML: groups by country
 * and kind, exec names, brief recipients, mail readers per label, the member
 * limits and how many members used RaisBobo today, and the alert copy target.
 * Names and keys only; no message content and no tokens. Every name and key
 * is escaped.
 */
export function accessSummary(register: AccessRegister, people: People, membersToday: number | null): string {
  const name = (id: number): string => escapeHtml(people.byTelegramId(id)?.name ?? register.positions?.name(id) ?? 'unknown');
  const names = (ids: readonly number[]): string => (ids.length === 0 ? 'none' : ids.map(name).join(', '));
  const groups: string[] = [];
  for (const country of ['DE', 'UK'] as const) {
    for (const kind of ['exec', 'members'] as const) {
      const keys = register.groups.filter((group) => group.country === country && group.kind === kind).map((group) => `<code>${escapeHtml(group.key)}</code>`);
      if (keys.length > 0) groups.push(`${FLAG[country]} ${kind}: ${keys.join(', ')}`);
    }
  }
  const mail = [...register.mail.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([label, readers]) => `Mail · ${escapeHtml(label)}: ${names(readers)}`);
  const alerts = register.alerts;
  const members =
    register.members === null
      ? '<b>Members</b> · off'
      : `<b>Members</b> · ${register.members.dailyRequests} a day · ${membersToday === null ? 'today unknown' : `${membersToday} today`}`;
  return [
    `<b>Access</b> · ${register.on ? 'on' : 'off (people.json and Superheroes only)'}`,
    ['<b>Groups</b>', ...groups].join('\n'),
    ['<b>People</b>', `Exec · ${names(register.exec)}`, `Brief · ${names(register.brief)}`, ...(mail.length === 0 ? ['Mail · none'] : mail)].join('\n'),
    [
      members,
      `<b>Alert copies</b> · ${alerts ? `<code>${escapeHtml(alerts.chatKey)}</code>${alerts.topicId === undefined ? '' : ` · topic ${alerts.topicId}`}` : 'none'}`,
    ].join('\n'),
  ].join('\n\n');
}
