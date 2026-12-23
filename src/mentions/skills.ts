import { MembershipUnknown, type Access, type LookupLog } from '../access';
import type { MentionKind, Store } from '../store/types';
import { canSummariseGroup, loadSummaryRoles } from '../summaries/chatSummaries';
import type { ToolName } from '../tools/definitions';
import { opensKind, type Reader } from './mentions';

/**
 * One row of the "/" list: `run` is a message sent as it is, `start` a text put into the field to be finished, with a
 * `hint` of what is missing or the kind of thing to `pick` next.
 */
export type Skill = { id: string; title: string; line: string } & ({ run: string } | { start: string; hint?: string; pick?: MentionKind });

/** Every skill with the tool that does it. */
const SKILLS: readonly { tool: ToolName; skill: Skill }[] = [
  { tool: 'list_issues', skill: { id: 'tasks', title: 'My tasks', line: 'Your open Linear issues', run: 'What are my open tasks?' } },
  { tool: 'summarize_chat', skill: { id: 'summary', title: 'Summarize a chat', line: 'What happened in a UzSU group', start: 'Summarize the chat ' } },
  { tool: 'create_meeting', skill: { id: 'meeting', title: 'Schedule a meeting', line: 'With a Google Meet link', start: 'Schedule a meeting with ', hint: 'who and when' } },
  { tool: 'set_reminder', skill: { id: 'reminder', title: 'Set a reminder', line: 'A private message at the right time', start: 'Remind me to ', hint: 'what and when' } },
  { tool: 'find_people', skill: { id: 'person', title: 'Find a person', line: 'By name, team or role', start: 'Who is ', hint: 'name' } },
  { tool: 'create_issue', skill: { id: 'issue', title: 'Create a Linear issue', line: 'On a card you confirm', start: 'Create a Linear issue: ', hint: 'what needs doing' } },
  { tool: 'whats_new', skill: { id: 'news', title: "What's new", line: 'The latest changes to Rais', run: "What's new?" } },
];

/** "Summarize a chat" for a person who may name groups: the group is picked, not typed. */
const PICKED_SUMMARY = { start: 'Summarize ', pick: 'group' } as const;

export interface SkillOptions {
  store: Pick<Store, 'findRegisterPersonByContact' | 'listStructureRoles'>;
  access: Pick<Access, 'register' | 'inGroupLately'>;
}

/** The "/" list of one person: the skills whose tool their question would be given now; `offered` holds the names of those tools. */
export async function skillsOf(options: SkillOptions, { userId, rank }: Reader, offered: ReadonlySet<string>): Promise<Skill[]> {
  const summary = offered.has('summarize_chat') && (await maySummarise(options, userId));
  return SKILLS.filter(({ tool }) => (tool === 'summarize_chat' ? summary : offered.has(tool))).map(({ tool, skill }) =>
    tool === 'summarize_chat' && opensKind(rank, 'group') ? { ...skill, ...PICKED_SUMMARY } : skill,
  );
}

/** Everyone is given summarize_chat, which then refuses by scope: whether any group is open to this person. Throws when only a group that could not be checked might be. */
async function maySummarise({ store, access }: SkillOptions, userId: number): Promise<boolean> {
  const roles = await loadSummaryRoles(store, access.register, userId);
  const excluded = access.register.memory?.exclude ?? [];
  const log: LookupLog = { failed: false };
  for (const group of access.register.groups) {
    if (excluded.includes(group.chatId)) continue;
    if (await canSummariseGroup(roles, group, userId, (chatId, id) => access.inGroupLately(id, chatId, log))) return true;
  }
  if (log.failed) throw new MembershipUnknown();
  return false;
}
