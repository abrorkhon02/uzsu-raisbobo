import { escapeText } from '../format/html';
import { MEMORY_DAYS } from '../memory/constants';
import { memberLinearToolList, memberToolList, officerToolList, QUESTION_TOOL_NAMES, ROUTINE_TOOL_NAMES, toolList, type ToolName } from '../tools/definitions';

// The guide RaisBobo gives when asked to introduce himself, what he can do or
// how he works. The abilities are built from the tool lists actually offered
// in the configuration, so a tool without a line here fails at startup and in
// the guide test, and a tool that is not offered never appears.

/** The sections the guide is grouped into, in display order. */
export type GuideGroup = 'uzsu' | 'people' | 'linear' | 'changes' | 'knowledge' | 'memory' | 'polls' | 'reminders' | 'meetings' | 'mail';

/** The tiers that get a guide: executives, ordinary members, members with Linear teams and officers (members in exec groups). */
export type GuideTier = 'exec' | 'member' | 'member_linear' | 'officer';

/** One ability: its section, what it does for the person, and a request they could send. */
export interface GuideLine {
  group: GuideGroup;
  ability: string;
  example: string;
}

const GROUP_ORDER: readonly GuideGroup[] = ['uzsu', 'people', 'linear', 'changes', 'knowledge', 'memory', 'polls', 'reminders', 'meetings', 'mail'];

const OWN_TEAMS_TITLES: Record<GuideGroup, string> = {
  uzsu: '🏛 UzSU and life abroad',
  people: '👥 People',
  linear: '📋 Linear, your teams only',
  changes: '✏️ Linear changes in your teams, each on a card you confirm',
  knowledge: '📚 Knowledge',
  memory: '💬 Chat memory',
  polls: '🗳 Polls',
  reminders: '⏰ Private reminders',
  meetings: '📅 Meetings with a Meet link, each on a card you confirm',
  mail: '✉️ Mail',
};

const GROUP_TITLES: Record<GuideTier, Record<GuideGroup, string>> = {
  exec: {
    uzsu: '🏛 UzSU',
    people: '👥 People',
    linear: '📋 Linear',
    changes: '✏️ Linear changes, each on a card you confirm',
    knowledge: '📚 Knowledge',
    memory: '💬 Chat memory',
    polls: '🗳 Polls and pins',
    reminders: '⏰ Reminders, in this chat on a card you confirm, or private',
    meetings: '📅 Meetings with a Meet link, each on a card you confirm',
    mail: '✉️ Mail, private chat only',
  },
  member: {
    uzsu: '🏛 UzSU and life abroad',
    people: '👥 People',
    linear: '📋 Linear',
    changes: '✏️ Linear changes',
    knowledge: '📚 Knowledge',
    memory: '💬 Chat memory',
    polls: '🗳 Polls',
    reminders: '⏰ Private reminders',
    meetings: '📅 Meetings with a Meet link, each on a card you confirm',
    mail: '✉️ Mail',
  },
  member_linear: OWN_TEAMS_TITLES,
  officer: OWN_TEAMS_TITLES,
};

/** The guide is built without the idea inbox and the details form: their tools have no line. open_chat_file, delete_task, the routines and Rais's notes about the person have none either: the introduction is full. */
export const GUIDE_LINES: Record<Exclude<ToolName, 'propose_idea' | 'propose_feedback' | 'open_my_details' | 'list_missing_details' | 'ask_people' | 'list_questions' | 'change_question' | 'remind_about_task' | 'open_chat_file' | 'delete_task' | 'remember' | 'forget_notes' | 'set_routine' | 'list_routines' | 'stop_routine' | 'sticker_switch'>, GuideLine> = {
  list_issues: { group: 'linear', ability: 'Tasks and deadlines for you, a person or a team', example: 'What is due this week for me?' },
  get_issue: { group: 'linear', ability: 'One issue in full', example: 'What is the status of OPS-12?' },
  list_teams: { group: 'linear', ability: 'The Linear teams', example: 'Which teams do we have?' },
  list_people: { group: 'linear', ability: 'The people I know by name', example: 'Who can I assign tasks to?' },
  list_team_members: { group: 'linear', ability: 'Team members, projects and saved views', example: 'Who is in the InfoCom team?' },
  list_projects: { group: 'linear', ability: 'Team members, projects and saved views', example: 'Which projects are running?' },
  get_project: { group: 'linear', ability: 'Team members, projects and saved views', example: 'Who works on the spring event project?' },
  list_views: { group: 'linear', ability: 'Team members, projects and saved views', example: 'Which saved views do we have?' },
  linear_invite: { group: 'changes', ability: 'Add people to Linear, a team or project, or take them out', example: 'Invite anna@example.com to InfoCom.' },
  linear_remove: { group: 'changes', ability: 'Add people to Linear, a team or project, or take them out', example: 'Take Anna out of InfoCom.' },
  linear_suspend: { group: 'changes', ability: 'Add people to Linear, a team or project, or take them out', example: 'Suspend Anna in Linear.' },
  linear_reactivate: { group: 'changes', ability: 'Add people to Linear, a team or project, or take them out', example: 'Let Anna back into Linear.' },
  linear_cancel_invite: { group: 'changes', ability: 'Add people to Linear, a team or project, or take them out', example: 'Cancel the invite of Anna.' },
  status_round: { group: 'linear', ability: 'Ask assignees in their topic for a status on their issues', example: 'Ask everyone about their tasks due this week.' },
  status_round_report: { group: 'linear', ability: 'See who has answered a status round in this chat', example: 'Who has not answered the status round?' },
  set_due_date: { group: 'changes', ability: 'Move or clear a due date', example: 'Move OPS-12 to Friday.' },
  set_state: { group: 'changes', ability: "Change an issue's state", example: 'Mark OPS-12 as done.' },
  assign: { group: 'changes', ability: 'Assign an issue, or unassign it', example: 'Give OPS-12 to Malika.' },
  update_issue: { group: 'changes', ability: 'Several changes on one card', example: 'Move OPS-12 to Friday and assign it to Malika.' },
  linear_batch: { group: 'changes', ability: 'Several issues and comments on one card', example: 'Create an issue for each of them.' },
  add_comment: { group: 'changes', ability: 'Comment on an issue', example: 'Comment on OPS-12 that the poster is approved.' },
  create_issue: { group: 'changes', ability: 'Create an issue', example: 'Create an issue in InfoCom: spring event poster, due 20 March.' },
  search_knowledge: { group: 'knowledge', ability: 'Search the UzSU Notion pages', example: 'Who handles sponsorship in UK?' },
  get_knowledge_page: { group: 'knowledge', ability: 'Answer from one page', example: 'What does the onboarding page say?' },
  save_to_knowledge: { group: 'knowledge', ability: 'Save a decision or fact, on a card', example: 'Save that the spring event is on 20 March.' },
  notion_create_page: { group: 'knowledge', ability: 'Create a Notion page, on a card you confirm', example: 'Create a page under the onboarding page: Sponsor checklist.' },
  notion_append: { group: 'knowledge', ability: 'Add text to a Notion page, on a card you confirm', example: 'Add the venue decision to the spring event page.' },
  notion_remove_text: { group: 'knowledge', ability: 'Remove lines from a Notion page, on a card you confirm', example: 'Remove the test line from the spring event page.' },
  notion_change_text: { group: 'knowledge', ability: 'Change words on a Notion page, on a card you confirm', example: 'Change 20 March to 27 March on the spring event page.' },
  notion_update_property: { group: 'knowledge', ability: 'Change a Notion database property, on a card you confirm', example: 'Set the status of the poster row to Done.' },
  search_mail: { group: 'mail', ability: 'Search the mailboxes you may read', example: 'Find the latest mail from the university about the room booking.' },
  get_mail: { group: 'mail', ability: 'Read one mail in full', example: 'Open that mail and tell me what they ask for.' },
  search_chat_memory: { group: 'memory', ability: `Recall the chats I am in, up to ${MEMORY_DAYS} days back`, example: 'What did we decide on the venue?' },
  ask_chat_history: { group: 'memory', ability: 'Catch up on this chat before answering', example: 'What was asked here yesterday?' },
  summarize_chat: { group: 'memory', ability: 'Summarise another UzSU chat you may read', example: 'What happened in DE Infocom lately?' },
  forget_message: { group: 'memory', ability: 'Forget a message of yours, the one you reply to', example: 'Forget this.' },
  create_poll: { group: 'polls', ability: 'Post a poll in this chat, named by default and open to options added by members, on a card you confirm', example: 'Make a poll: venue for the spring event, Hall A or Hall B.' },
  close_poll: { group: 'polls', ability: 'Close a poll I posted, on a card you confirm (a posted poll cannot be edited, only closed and replaced)', example: 'Close the venue poll.' },
  poll_results: { group: 'polls', ability: 'Show the results of a poll I posted, with who voted what in a named poll', example: 'How did the venue poll go?' },
  whats_new: { group: 'uzsu', ability: "Rais's updates", example: "What's new?" },
  read_google_file: { group: 'knowledge', ability: 'Read a Google Doc, Sheet or Slides deck shared by link', example: 'Summarise this doc: <link>' },
  ask_code: { group: 'uzsu', ability: 'Explain in plain words how the UzSU products work, from their code (never the code itself)', example: 'How does Verify check a membership?' },
  mention_people: { group: 'people', ability: 'Ping people on the register, only when you ask', example: 'Ping Madina about the poster.' },
  poll_non_voters: { group: 'polls', ability: 'Ping the people in this chat who have not voted in a poll I posted', example: 'Ping the ones who did not vote on the venue poll.' },
  pin_message: { group: 'polls', ability: 'Pin a message or my latest poll without a notification, on a card you confirm', example: 'Pin this.' },
  unpin_message: { group: 'polls', ability: 'Unpin a message or my latest poll, on a card you confirm', example: 'Unpin that poll.' },
  set_reminder: { group: 'reminders', ability: 'Remind you by private message, or leadership in this chat on a card they confirm', example: 'Remind me on Friday at 18:00 to send the poster.' },
  list_reminders: { group: 'reminders', ability: 'List the active reminders you may see', example: 'Which reminders do I have?' },
  cancel_reminder: { group: 'reminders', ability: 'Cancel a reminder by its id or words', example: 'Cancel the poster reminder.' },
  create_meeting: { group: 'meetings', ability: 'Schedule a meeting with a Google Meet link and invite people by email', example: 'Schedule a meeting on Friday at 18:00 with anna@example.com.' },
  list_meetings: { group: 'meetings', ability: 'List the upcoming meetings you asked for', example: 'Which meetings do I have?' },
  update_meeting: { group: 'meetings', ability: 'Move a meeting or change its invitees', example: 'Move the planning meeting to 19:00.' },
  cancel_meeting: { group: 'meetings', ability: 'Cancel a meeting', example: 'Cancel the planning meeting.' },
  find_people: { group: 'people', ability: 'Look up people by name, team, role or country, or who is in a Telegram group', example: 'Who is in the InfoCom team?' },
  update_person: { group: 'people', ability: 'Add a person or change an entry, on a card you confirm', example: 'Add Malika to InfoCom as Head of InfoCom.' },
  list_positions: { group: 'people', ability: 'Who holds which position, and what is vacant', example: 'Which positions are vacant?' },
  invite_person: { group: 'people', ability: 'Invite somebody to a position by a link', example: 'Invite Umid as IT officer in the UK.' },
  change_invite: { group: 'people', ability: 'Invite somebody to a position by a link', example: "Withdraw Umid's invite." },
  person_left: { group: 'people', ability: 'Remove somebody who left UzSU, on a card you confirm', example: 'Timur has left.' },
  who_left: { group: 'people', ability: 'Who left UzSU in your country', example: 'Who left this month?' },
};

export interface GuideConfig {
  /** The Notion knowledge tools are offered. */
  notion: boolean;
  /** Mailbox labels offered in a private chat; empty without mail. */
  mail: readonly string[];
}

/** The tool names offered to a tier in a configuration. */
export function offeredToolNames(tier: GuideTier, config: GuideConfig): string[] {
  const features = { knowledge: config.notion };
  const tools = tier === 'exec' ? toolList({ ...features, mail: config.mail }) : tier === 'officer' ? officerToolList(features) : tier === 'member_linear' ? memberLinearToolList(features) : memberToolList(features);
  return tools.map((tool) => tool.name);
}

/** search_knowledge without Notion: it searches only the facts saved from chats. */
const SAVED_FACTS_LINE: GuideLine = { group: 'knowledge', ability: 'Search the facts saved from chats', example: 'What did we save about the spring event?' };

/** The member guide names the three reminder tools in one line, to stay inside the member details cap. */
const MEMBER_REMINDER_LINE: GuideLine = { group: 'reminders', ability: 'Set, list, cancel reminders', example: 'Remind me Friday at 18:00.' };
const MEMBER_REMINDER_TOOLS: readonly string[] = ['set_reminder', 'list_reminders', 'cancel_reminder'];

/** The member guide names the history and summary tools in one line, to stay inside the member details cap. */
const MEMBER_HISTORY_LINE: GuideLine = {
  group: 'memory',
  ability: 'Catch up here or summarise another chat',
  example: 'What happened in DE InfoCom?',
};
const MEMBER_HISTORY_TOOLS: readonly string[] = ['ask_chat_history', 'summarize_chat'];

/** The four Linear people, project and view reads share one guide line, to keep the introduction inside one message. */
const LINEAR_PEOPLE_TOOLS: readonly string[] = ['list_team_members', 'list_projects', 'get_project', 'list_views'];

/** The tools on a person's Linear access share one guide line, for the same reason. */
const LINEAR_ACCESS_TOOLS: readonly string[] = ['linear_invite', 'linear_remove', 'linear_suspend', 'linear_reactivate', 'linear_cancel_invite'];

/** The guide lines of the offered tool names; a tool with no line throws. */
function linesOf(tier: GuideTier, names: readonly string[], notion: boolean): GuideLine[] {
  const lines: GuideLine[] = [];
  for (const name of names) {
    // The model calls it unprompted; the introduction does not list it.
    if (name === 'propose_idea' || name === 'propose_feedback' || name === 'open_my_details' || name === 'list_missing_details') continue;
    // The introduction is at the length of one message.
    if (QUESTION_TOOL_NAMES.has(name) || name === 'open_chat_file' || name === 'delete_task' || name === 'sticker_switch' || ROUTINE_TOOL_NAMES.has(name)) continue;
    if (name === 'search_knowledge' && !notion) {
      lines.push(SAVED_FACTS_LINE);
      continue;
    }
    if (tier !== 'exec' && MEMBER_REMINDER_TOOLS.includes(name)) {
      if (name === 'set_reminder') lines.push(MEMBER_REMINDER_LINE);
      continue;
    }
    // The member and officer guides leave these lines out: the member details cap has no room for them.
    if (tier !== 'exec' && (name === 'read_google_file' || name === 'list_positions')) continue;
    if (tier !== 'exec' && MEMBER_HISTORY_TOOLS.includes(name)) {
      if (name === 'ask_chat_history') lines.push(MEMBER_HISTORY_LINE);
      continue;
    }
    // Inviting is for leadership and executives; its two tools share one line.
    if (name === 'change_invite' || (name === 'invite_person' && tier !== 'exec')) continue;
    if (LINEAR_PEOPLE_TOOLS.includes(name)) {
      if (name === 'list_team_members') lines.push(GUIDE_LINES.list_team_members);
      continue;
    }
    if (LINEAR_ACCESS_TOOLS.includes(name)) {
      if (name === 'linear_invite') lines.push(GUIDE_LINES.linear_invite);
      continue;
    }
    const entry = (GUIDE_LINES as Record<string, GuideLine | undefined>)[name];
    if (entry === undefined) throw new Error(`The RaisBobo guide has no line for the tool ${name}`);
    lines.push(entry);
  }
  return lines;
}

/** The guide lines of a tier, one per offered tool; a tool with no line throws. */
export function guideLines(tier: GuideTier, config: GuideConfig): GuideLine[] {
  return linesOf(tier, offeredToolNames(tier, config), config.notion);
}

/** One example of what Rais can do, under the section it belongs to. */
export interface GuideExample {
  group: GuideGroup;
  example: string;
}

/** The examples of the abilities a tier has with the tools offered now, in sections and in display order. */
export function guideExamples(tier: GuideTier, offered: ReadonlySet<string>): GuideExample[] {
  const abilities = [...baseAbilities(tier), ...linesOf(tier, [...offered], offered.has('get_knowledge_page'))];
  return sections(tier, abilities).flatMap((section) => section.lines.map((line) => ({ group: section.group, example: line.example })));
}

const EXEC_BASE: GuideLine = { group: 'uzsu', ability: 'How UzSU works, from the fact sheet', example: 'How does UzSU work?' };
const FILE_LINE: GuideLine = { group: 'uzsu', ability: 'Ask about a photo, PDF, sheet or doc', example: 'What does this say?' };
const MEMBER_BASE: GuideLine[] = [
  { group: 'uzsu', ability: 'Ask about UzSU, photos, docs, sheets', example: 'What is UzSU?' },
  { group: 'uzsu', ability: 'Life in Germany and the UK: visas, housing, banking, jobs', example: 'How do I register in Berlin?' },
  { group: 'uzsu', ability: 'Student life and events', example: 'How do I plan an event?' },
  { group: 'uzsu', ability: 'How to use Linear (guidance only)', example: 'How do I create a task?' },
];

/** Whoever has the Linear tools gets the lines of those, so the guidance-only line is left out. */
const OFFICER_BASE: GuideLine[] = MEMBER_BASE.filter((line) => !line.ability.startsWith('How to use Linear'));

/** What each section is called inside the one-line summary of the guide. */
const SUMMARY_NAMES: Record<GuideGroup, string> = {
  uzsu: 'UzSU facts',
  people: 'people',
  linear: 'Linear tasks',
  changes: 'Linear changes',
  knowledge: 'Notion knowledge',
  memory: 'chat memory',
  polls: 'polls',
  reminders: 'reminders',
  meetings: 'meetings',
  mail: 'mail',
};

/** The abilities in their sections, in display order; empty sections are left out. */
function sections(tier: GuideTier, abilities: readonly GuideLine[]): { group: GuideGroup; title: string; lines: GuideLine[] }[] {
  return GROUP_ORDER.map((group) => ({ group, title: GROUP_TITLES[tier][group], lines: abilities.filter((line) => line.group === group) })).filter(
    (section) => section.lines.length > 0,
  );
}

/** The abilities in the Markdown subset the model writes: a bold title per section, the example in italics. */
const render = (tier: GuideTier, abilities: readonly GuideLine[]): string =>
  sections(tier, abilities)
    .map((section) => `**${section.title}**\n${section.lines.map((line) => `- ${line.ability}: _"${line.example}"_`).join('\n')}`)
    .join('\n\n');

const HOW_EXEC = `- Changes are never made by me alone: a request to change Linear or Notion, post a poll, pin a message or set a reminder in this chat posts a card, and the change happens only when you press its button. Replying "yes" in text does not count.
- The pages I read for an answer are shown under it as sources.
- The chats I am in are kept for ${MEMORY_DAYS} days, then deleted.
- Limits: I cannot send email, post to other chats or reach any address, and I answer only in the chat I was asked in.`;

const HOW_MEMBER = `- The pages I read are shown as sources.
- The chats I am in are kept for ${MEMORY_DAYS} days, then deleted.
- Limits: no access to Linear, mail or the brief, the only changes I can make are to forget a message of yours and set your own private reminders, and I answer only in the chat I was asked in.`;

const HOW_OFFICER = `- A Linear change posts a card and happens only when you press its button.
- I see and change only issues of the Linear teams you are a member of.
- The pages I read are shown as sources.
- The chats I am in are kept for ${MEMORY_DAYS} days, then deleted.
- Limits: no access to mail or the brief, no archiving, polls, pins or Notion edits, and I answer only in the chat I was asked in.`;

function baseAbilities(tier: GuideTier): GuideLine[] {
  if (tier === 'exec') return [EXEC_BASE, FILE_LINE];
  return tier === 'member' ? MEMBER_BASE : OFFICER_BASE;
}

function howText(tier: GuideTier): string {
  return tier === 'exec' ? HOW_EXEC : tier === 'member' ? HOW_MEMBER : HOW_OFFICER;
}

/** The guide text for the system prompt of a tier. */
export function guideText(tier: GuideTier, config: GuideConfig): string {
  const abilities = [...baseAbilities(tier), ...guideLines(tier, config)];
  const mailRule = tier === 'exec' && config.mail.length > 0 ? ' The mail abilities depend on who asks and where, as the "Mail:" note sent with the question says: name them only where it says mailboxes are open here. In a group chat of a person who reads mail, leave them out and say mail stays in private chats; for a person with no mailbox, leave them out without a word about mail.' : '';
  const topics = sections(tier, abilities).map((section) => SUMMARY_NAMES[section.group]);
  const lead = `Guide to yourself: when someone asks you to introduce yourself, what you can do or how you work, answer with a one-line summary in Rais's voice that names every one of these, none left out: ${topics.join(', ')}${tier === 'exec' ? ', and that changes wait on a card for a press' : ''}. Then the line ---details---, then the guide below copied as written: every bold section title, one "- " line per ability with its example in italics, a blank line between sections, then the How it works section. Never shortened, never merged into paragraphs.${mailRule} The abilities and limits are exact; only the wording around them is yours. Offer nothing that is not in the guide.`;
  return `${lead}\n\n${render(tier, abilities)}\n\n**⚙️ How it works**\n${howText(tier)}`;
}

/**
 * The abilities and "How it works" part of a tier as Telegram HTML, the same
 * source as the prompt guide. The mail abilities are for a private chat only,
 * so a group introduction never lists them.
 */
export function introDetails(tier: GuideTier, config: Pick<GuideConfig, 'notion'>): string {
  const groupConfig: GuideConfig = { notion: config.notion, mail: [] };
  // Positions, invites and leaving are left out: the posted introduction is one message and has no room for them.
  const leftOut: readonly GuideLine[] = [GUIDE_LINES.list_positions, GUIDE_LINES.invite_person, GUIDE_LINES.person_left, GUIDE_LINES.who_left];
  const lines = guideLines(tier, groupConfig).filter((line) => !leftOut.includes(line));
  const abilities = [...baseAbilities(tier), ...lines];
  const list = sections(tier, abilities)
    .map((section) => `<b>${escapeText(section.title)}</b>\n${section.lines.map((line) => `• ${escapeText(line.ability)}: <i>"${escapeText(line.example)}"</i>`).join('\n')}`)
    .join('\n\n');
  const how = howText(tier).replace(/^- /gm, '• ');
  return `${list}\n\n<b>⚙️ How it works</b>\n${escapeText(how)}`;
}
