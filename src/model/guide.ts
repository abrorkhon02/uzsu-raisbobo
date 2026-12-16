import { escapeText } from '../format/html';
import { memberToolList, toolList, type ToolName } from '../tools/definitions';

// The guide RaisBobo gives when asked to introduce himself, what he can do or
// how he works. The abilities are built from the tool lists actually offered
// in the configuration, so a tool without a line here fails at startup and in
// the guide test, and a tool that is not offered never appears.

/** One ability: what it does for the person, and a request they could send. */
export interface GuideLine {
  ability: string;
  example: string;
}

export const GUIDE_LINES: Record<ToolName, GuideLine> = {
  list_issues: { ability: 'Show Linear tasks and deadlines, for you, a person or a team', example: 'What is due this week for me?' },
  get_issue: { ability: 'Read one Linear issue with its description', example: 'What is the status of OPS-12?' },
  list_teams: { ability: 'List the Linear teams', example: 'Which teams do we have in Linear?' },
  list_people: { ability: 'List the people I know by name', example: 'Who can I assign tasks to?' },
  set_due_date: { ability: 'Move or clear a due date, on a card', example: 'Move OPS-12 to Friday.' },
  set_state: { ability: 'Move an issue to another state, on a card', example: 'Mark OPS-12 as done.' },
  assign: { ability: 'Assign an issue to someone, or to nobody, on a card', example: 'Give OPS-12 to Malika.' },
  update_issue: { ability: 'Several changes to one issue on a single card', example: 'Move OPS-12 to Friday and assign it to Malika.' },
  add_comment: { ability: 'Write a comment on an issue, on a card', example: 'Comment on OPS-12 that the poster is approved.' },
  create_issue: { ability: 'Create a new Linear issue, on a card', example: 'Create an issue in InfoCom: poster for the spring event, due 20 March.' },
  search_knowledge: { ability: 'Search the UzSU knowledge in Notion', example: 'Who handles sponsorship in UK?' },
  get_knowledge_page: { ability: 'Open a knowledge page and answer from it', example: 'What does the onboarding page say?' },
  search_mail: { ability: 'Search the UzSU mailboxes you may read, in a private chat only', example: 'Find the latest mail from the university about the room booking.' },
  get_mail: { ability: 'Read one mail in full, in a private chat only', example: 'Open that mail and tell me what they ask for.' },
  search_chat_memory: { ability: 'Recall what was said in chats you are in, up to 90 days back', example: 'What did we decide on the venue?' },
  ask_chat_history: { ability: 'Catch up on what was said earlier in this chat before answering', example: 'What was asked here yesterday?' },
  forget_message: { ability: 'Forget a message of yours, the one you reply to', example: 'Forget this.' },
  save_to_knowledge: { ability: 'Save a decision or fact from a chat to my knowledge base, on a card', example: 'Save that the spring event is on 20 March.' },
};

export interface GuideConfig {
  /** The Notion knowledge tools are offered. */
  notion: boolean;
  /** Mailbox labels offered in a private chat; empty without mail. */
  mail: readonly string[];
}

/** The tool names offered to a tier in a configuration. */
export function offeredToolNames(tier: 'exec' | 'member', config: GuideConfig): string[] {
  const tools = tier === 'exec' ? toolList(config.notion, config.mail) : memberToolList(config.notion);
  return tools.map((tool) => tool.name);
}

/** search_knowledge without Notion: it searches only the facts saved from chats. */
const SAVED_FACTS_LINE: GuideLine = { ability: 'Search the facts saved from chats', example: 'What did we save about the spring event?' };

/** The guide lines of a tier, one per offered tool; a tool with no line throws. */
export function guideLines(tier: 'exec' | 'member', config: GuideConfig): GuideLine[] {
  return offeredToolNames(tier, config).map((name) => {
    if (name === 'search_knowledge' && !config.notion) return SAVED_FACTS_LINE;
    const entry = (GUIDE_LINES as Record<string, GuideLine | undefined>)[name];
    if (entry === undefined) throw new Error(`The RaisBobo guide has no line for the tool ${name}`);
    return entry;
  });
}

const EXEC_BASE: GuideLine = { ability: 'Answer questions about how UzSU works, from the fact sheet', example: 'How does UzSU Germany work?' };
const MEMBER_BASE: GuideLine[] = [
  { ability: 'Answer questions about UzSU', example: 'What is UzSU?' },
  { ability: 'Help with life in Germany and the UK: visas, housing, banking, jobs', example: 'How do I register in Berlin?' },
  { ability: 'Help with student life and events', example: 'How do I plan an event?' },
  { ability: 'Explain how to use Linear (guidance only)', example: 'How do I create a task?' },
];

const render = (lines: readonly GuideLine[]): string => lines.map((line) => `- ${line.ability}. Example: "${line.example}"`).join('\n');

const HOW_EXEC = `- Changes are never made by me alone: a request to change Linear posts a card, and the change happens only when you press "Do it" on it. Replying "yes" in text does not count.
- The pages I read for an answer are shown under it as sources.
- The chats I am in are kept for 90 days, then deleted.
- Limits: I cannot send email, post to other chats or reach any address, and I answer only in the chat I was asked in.`;

const HOW_MEMBER = `- The pages I read are shown under the answer as sources.
- The chats I am in are kept for 90 days, then deleted.
- Limits: no access to Linear, mail or the brief, the only change I can make is to forget a message of yours, and I answer only in the chat I was asked in.`;

/** The guide text for the system prompt of a tier. */
export function guideText(tier: 'exec' | 'member', config: GuideConfig): string {
  const abilities = tier === 'exec' ? [EXEC_BASE, ...guideLines('exec', config)] : [...MEMBER_BASE, ...guideLines('member', config)];
  const mailRule = tier === 'exec' && config.mail.length > 0 ? ' The mail abilities are for a private chat only: asked in a group, leave them out and say mail stays in private chats.' : '';
  const lead = `Guide to yourself: when someone asks you to introduce yourself, what you can do or how you work, answer with this full guide in Rais's voice: a one-line summary, then the line ---details--- and below it the guide, every ability with its example request and the "How it works" part, never shortened.${mailRule} The abilities and limits are exact; only the wording around them is yours. Offer nothing that is not in the guide.`;
  return `${lead}\n\nWhat I can do for you:\n${render(abilities)}\n\nHow it works:\n${tier === 'exec' ? HOW_EXEC : HOW_MEMBER}`;
}

/**
 * The abilities and "How it works" part of a tier as Telegram HTML, the same
 * source as the prompt guide. The mail abilities are for a private chat only,
 * so a group introduction never lists them.
 */
export function introDetails(tier: 'exec' | 'member', config: Pick<GuideConfig, 'notion'>): string {
  const groupConfig: GuideConfig = { notion: config.notion, mail: [] };
  const abilities = tier === 'exec' ? [EXEC_BASE, ...guideLines('exec', groupConfig)] : [...MEMBER_BASE, ...guideLines('member', groupConfig)];
  const list = abilities.map((line) => `• ${escapeText(line.ability)}. Example: "${escapeText(line.example)}"`).join('\n');
  const how = (tier === 'exec' ? HOW_EXEC : HOW_MEMBER).replace(/^- /gm, '• ');
  return `<b>What I can do</b>\n${list}\n\n<b>How it works</b>\n${escapeText(how)}`;
}
