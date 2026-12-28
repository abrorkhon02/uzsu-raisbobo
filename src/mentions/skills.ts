import type { BriefProvider } from '../brief/types';
import { MembershipUnknown, type Access, type LookupLog } from '../access';
import type { MentionKind, Store } from '../store/types';
import { canSummariseGroup, summaryRoles } from '../summaries/chatSummaries';
import type { BuiltInName } from '../skills/names';
import type { ToolName } from '../tools/definitions';
import { opensKind, type Reader } from './mentions';

/**
 * One built-in row of the "/" list, sent as "/name": `run` is the question it asks, `start` a question to be finished,
 * with a `hint` of what is missing or the kind of thing to `pick` next.
 */
export type Skill = { id: string; name: BuiltInName; title: string; line: string } & ({ run: string } | { start: string; hint?: string; pick?: MentionKind });

export interface BuiltIn {
  /** The tool that does it; null for the brief, which is built without a model. */
  tool: ToolName | null;
  skill: Skill;
}

/** Every built-in skill. */
const SKILLS: readonly BuiltIn[] = [
  { tool: null, skill: { id: 'brief', name: 'brief', title: 'Your day', line: 'Your day', run: '/brief' } },
  { tool: 'list_issues', skill: { id: 'tasks', name: 'tasks', title: 'My tasks', line: 'Your open tasks', run: 'What are my open tasks?' } },
  { tool: 'summarize_chat', skill: { id: 'summary', name: 'summary', title: 'Summarize a chat', line: 'Sum up a chat', start: 'Summarize the chat ' } },
  { tool: 'search_knowledge', skill: { id: 'search', name: 'search', title: 'Search UzSU documents', line: 'Search UzSU documents', start: 'Search the UzSU documents for ', hint: 'topic' } },
  { tool: 'create_meeting', skill: { id: 'meeting', name: 'meeting', title: 'Schedule a meeting', line: 'Plan a meeting', start: 'Schedule a meeting with ', hint: 'who and when' } },
  { tool: 'list_meetings', skill: { id: 'meetings', name: 'meetings', title: 'Coming meetings', line: 'Coming meetings', run: 'What meetings are coming up?' } },
  { tool: 'search_mail', skill: { id: 'mail', name: 'mail', title: 'Search the mail', line: 'Search the mail', start: 'Search the mail for ', hint: 'sender or topic' } },
  { tool: 'set_reminder', skill: { id: 'reminder', name: 'remind', title: 'Set a reminder', line: 'Set a reminder', start: 'Remind me to ', hint: 'what and when' } },
  { tool: 'list_reminders', skill: { id: 'reminders', name: 'reminders', title: 'My reminders', line: 'Your reminders', run: 'What are my reminders?' } },
  { tool: 'find_people', skill: { id: 'person', name: 'find', title: 'Find a person', line: 'Find a person', start: 'Who is ', hint: 'name' } },
  { tool: 'create_issue', skill: { id: 'issue', name: 'issue', title: 'Create a Linear issue', line: 'New Linear task', start: 'Create a Linear issue: ', hint: 'what needs doing' } },
  { tool: 'list_projects', skill: { id: 'projects', name: 'projects', title: 'Linear projects', line: 'Linear projects', run: 'Which Linear projects are there?' } },
  { tool: 'propose_idea', skill: { id: 'idea', name: 'idea', title: 'Suggest an idea for Rais', line: 'Idea for Rais', start: 'I have an idea for Rais: ', hint: 'your idea' } },
  { tool: 'open_my_details', skill: { id: 'details', name: 'details', title: 'My details', line: 'Your details', run: 'I want to change my details' } },
  { tool: 'whats_new', skill: { id: 'news', name: 'new', title: "What's new", line: "What's new", run: "What's new?" } },
];

export const builtInNamed = (name: string): BuiltIn | undefined => SKILLS.find(({ skill }) => skill.name === name);

/** The question of a built-in skill with the words typed behind its name; without them, one that needs words asks by its title. */
export function commandQuestion(skill: Skill, rest: string): string {
  if ('run' in skill) return rest === '' ? skill.run : `${skill.run} ${rest}`;
  return rest === '' ? skill.title : `${skill.start}${rest}`;
}

export interface BriefOptions {
  brief?: BriefProvider;
  /** The people /brief answers in Telegram. */
  briefRecipients?: readonly number[];
}

/** The brief of whoever /brief answers, undefined for everyone else. */
export const briefOf = ({ brief, briefRecipients = [] }: BriefOptions, { userId, rank }: Reader): BriefProvider | undefined =>
  rank === 'exec' && briefRecipients.includes(userId) ? brief : undefined;

/** "Summarize a chat" for a person who may name groups: the group is picked, not typed. */
const PICKED_SUMMARY = { start: 'Summarize ', pick: 'group' } as const;

export interface SkillOptions extends BriefOptions {
  store: Pick<Store, 'findRegisterPersonByContact' | 'listStructureRoles'>;
  access: Pick<Access, 'register' | 'inGroupLately'>;
}

/** The "/" list of one person: the built-in skills whose tool their question would be given now; `offered` holds the names of those tools. */
export async function skillsOf(options: SkillOptions, { userId, rank }: Reader, offered: ReadonlySet<string>): Promise<Skill[]> {
  const summary = offered.has('summarize_chat') && (await maySummarise(options, userId));
  const brief = briefOf(options, { userId, rank }) !== undefined;
  return SKILLS.filter(({ tool }) => (tool === null ? brief : tool === 'summarize_chat' ? summary : offered.has(tool))).map(({ tool, skill }) =>
    tool === 'summarize_chat' && opensKind(rank, 'group') ? { ...skill, ...PICKED_SUMMARY } : skill,
  );
}

/** Everyone is given summarize_chat, which then refuses by scope: whether any group is open to this person. Throws when only a group that could not be checked might be. */
async function maySummarise({ store, access }: SkillOptions, userId: number): Promise<boolean> {
  const log: LookupLog = { failed: false };
  const roles = await summaryRoles(store, access.register, userId, { fresh: false, log });
  const excluded = access.register.memory?.exclude ?? [];
  for (const group of access.register.groups) {
    if (excluded.includes(group.chatId)) continue;
    if (await canSummariseGroup(roles, group, userId, (chatId, id) => access.inGroupLately(id, chatId, log))) return true;
  }
  if (log.failed) throw new MembershipUnknown();
  return false;
}
