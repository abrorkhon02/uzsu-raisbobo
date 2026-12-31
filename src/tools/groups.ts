import type Anthropic from '@anthropic-ai/sdk';
import type { PendingKind } from '../store/types';
import type { ToolName } from './definitions';

// Which tools stand in every request and which wait in a named group. A group's
// tools are sent with `defer_loading`, so they stay outside the cached prefix
// until a `tool_reference` names them: by the model's own `load_tools` call, or
// by code when the words of the question plainly name the group.

export const LOAD_TOOLS = 'load_tools';

/** Loads the model may ask for in one turn; none of them costs a round of the step limit. */
export const MAX_LOADS_PER_TURN = 3;

export const TOOL_GROUPS = ['linear_lists', 'linear_changes', 'status', 'meetings', 'reminders', 'routines', 'polls', 'notion_edit', 'memory', 'details', 'mail', 'google_files', 'questions', 'invites', 'leaving', 'code', 'about'] as const;
export type ToolGroup = (typeof TOOL_GROUPS)[number];

/** The rules of each group for one tier; they travel with the group's tools. */
export type GroupRules = Partial<Record<ToolGroup, string>>;

/** The place of a tool: in every request, or in one group, with what it does in the words of the group's line. */
type Place = 'always' | { group: ToolGroup; does: string };

const inGroup = (group: ToolGroup, does: string): Place => ({ group, does });

/** Every tool stands here exactly once; a tool without a place does not compile. */
export const TOOL_PLACES: Readonly<Record<ToolName, Place>> = {
  search_knowledge: 'always',
  get_knowledge_page: 'always',
  search_chat_memory: 'always',
  open_chat_file: 'always',
  ask_chat_history: 'always',
  summarize_chat: 'always',
  find_people: 'always',
  list_positions: 'always',
  list_issues: 'always',
  get_issue: 'always',
  // No word of a question tells that no tool does what is asked, so the offer to the developer never waits in a group.
  propose_idea: 'always',
  // A complaint comes in any words.
  propose_feedback: 'always',
  // Something worth a note is said in passing, in any words.
  remember: 'always',
  forget_notes: 'always',

  list_teams: inGroup('linear_lists', 'list the teams'),
  list_people: inGroup('linear_lists', 'list the Linear users'),
  list_team_members: inGroup('linear_lists', 'list the members of a team'),
  list_projects: inGroup('linear_lists', 'list projects'),
  get_project: inGroup('linear_lists', 'read one project'),
  list_views: inGroup('linear_lists', 'list saved views'),

  create_issue: inGroup('linear_changes', 'create a task'),
  linear_batch: inGroup('linear_changes', 'make several changes or tasks on one card'),
  update_issue: inGroup('linear_changes', 'change a task'),
  set_due_date: inGroup('linear_changes', 'set a deadline'),
  set_state: inGroup('linear_changes', 'set a state'),
  assign: inGroup('linear_changes', 'assign a task'),
  add_comment: inGroup('linear_changes', 'comment on a task'),
  delete_task: inGroup('linear_changes', 'delete a task'),
  linear_invite: inGroup('linear_changes', 'invite or add a person to Linear'),
  linear_remove: inGroup('linear_changes', 'take a person out of a Linear team'),
  linear_suspend: inGroup('linear_changes', 'suspend a person in Linear'),
  linear_reactivate: inGroup('linear_changes', 'let a person back into Linear'),
  linear_cancel_invite: inGroup('linear_changes', 'cancel a Linear invite'),

  status_round: inGroup('status', 'ask people about their tasks'),
  status_round_report: inGroup('status', 'see who has not answered a status round'),

  create_meeting: inGroup('meetings', 'create a meeting or call'),
  list_meetings: inGroup('meetings', 'list meetings'),
  update_meeting: inGroup('meetings', 'move or change a meeting'),
  cancel_meeting: inGroup('meetings', 'cancel a meeting'),

  set_reminder: inGroup('reminders', 'set a reminder'),
  list_reminders: inGroup('reminders', 'list reminders'),
  cancel_reminder: inGroup('reminders', 'cancel a reminder'),
  sticker_switch: inGroup('reminders', 'tell whether you send them stickers, stop them or start them again'),

  set_routine: inGroup('routines', 'answer something by itself every week or every day, and change that or the morning brief'),
  list_routines: inGroup('routines', 'list what runs by itself'),
  stop_routine: inGroup('routines', 'stop what runs by itself'),

  create_poll: inGroup('polls', 'post a poll'),
  close_poll: inGroup('polls', 'close a poll'),
  poll_results: inGroup('polls', 'read poll results'),
  poll_non_voters: inGroup('polls', 'ping who has not voted'),
  pin_message: inGroup('polls', 'pin a message'),
  unpin_message: inGroup('polls', 'unpin a message'),
  mention_people: inGroup('polls', 'ping or tag people'),

  notion_create_page: inGroup('notion_edit', 'create a Notion page'),
  notion_append: inGroup('notion_edit', 'add text to a Notion page'),
  notion_remove_text: inGroup('notion_edit', 'remove lines of text from a Notion page'),
  notion_change_text: inGroup('notion_edit', 'change words of a line on a Notion page'),
  notion_update_property: inGroup('notion_edit', 'change a property of a Notion page'),

  forget_message: inGroup('memory', 'forget a chat message'),
  save_to_knowledge: inGroup('memory', 'save a decision or fact for good'),

  open_my_details: inGroup('details', 'show or change the person\'s own name, email or position'),
  update_person: inGroup('details', 'add or change a person in the people register'),
  list_missing_details: inGroup('details', 'list people whose details are missing'),

  search_mail: inGroup('mail', 'search mail'),
  get_mail: inGroup('mail', 'read a mail'),

  ask_people: inGroup('questions', 'ask named people a question and collect their answers'),
  list_questions: inGroup('questions', 'read the questions asked through Rais and their answers'),
  change_question: inGroup('questions', 'close, send again or withdraw a question'),
  remind_about_task: inGroup('reminders', 'remind somebody of a task'),

  invite_person: inGroup('invites', 'invite somebody to UzSU in a position by a link'),
  change_invite: inGroup('invites', 'withdraw such an invite or share it again'),

  person_left: inGroup('leaving', 'remove somebody who left UzSU'),
  who_left: inGroup('leaving', 'tell who left UzSU and when'),

  read_google_file: inGroup('google_files', 'read a public Google Docs, Sheets or Slides link'),
  ask_code: inGroup('code', 'answer a question about source code'),
  whats_new: inGroup('about', 'tell what is new in Rais'),
};

/** What a group does by its rules alone, whichever of its tools are offered. */
const RULES_ONLY: GroupRules = { about: 'introduce yourself and say what you can do' };

/** Groups only some people of a tier have: their line goes into the person's own message, never into the shared prefix. */
const PERSONAL: ReadonlySet<ToolGroup> = new Set(['mail']);

const placeOf = (name: string): Place | undefined => (Object.hasOwn(TOOL_PLACES, name) ? TOOL_PLACES[name as ToolName] : undefined);

const words = (pattern: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])(?:${pattern})`, 'iu');

/** An issue key such as OPS-12, but not a word of the same shape such as covid-19, and the verbs that ask for a change of the issue they stand near; every gap is bounded, since a question may be long. */
const ISSUE_KEY = '(?<![\\p{L}\\p{N}])(?!(?:covid|sars|top|mid|utf|iso|din|gpt|win|sha)-)[a-z][a-z0-9]{1,9}-\\d';
const CHANGE_VERB =
  '(?:(?:move|set|change|push|postpone|assign|reassign|mark|close|reopen|rename|cancel|add|put|give(?! (?:me|us|an?|the)(?!\\p{L}))|update(?! (?:on|about|for)(?!\\p{L})))(?!\\p{L})|verschieb|verleg|setz|änder|schließ|markier|gib(?! (?:mir|uns)(?!\\p{L}))|перенес|передвин|сдвин|передай|назнач|измени|поменяй|закрой|поставь|ko[\'ʻ’‘`]?chir|o[\'ʻ’‘`]?zgartir|кўчир|ўзгартир|\\p{L}{2,30}(?<!men|biz)ga ber)';

/** Words that plainly name a group, in English, German, Russian and Uzbek; what they miss the model loads itself. */
const GROUP_WORDS: Partial<Record<ToolGroup, RegExp>> = {
  linear_changes: words(
    `${CHANGE_VERB}.{0,60}${ISSUE_KEY}|${ISSUE_KEY}.{0,60}(?<![\\p{L}\\p{N}])${CHANGE_VERB}|` +
      '(?:create|make|add|open|file) (?:an? |the |this |new |it )*(?:linear )?(?:task|issue|ticket)|(?:delete|remove) (?:an? |the |this |that |my )*(?:linear )?(?:task|issue|ticket)|lösch\\p{L}* .{0,30}(?:aufgabe|ticket)|удал\\p{L}* .{0,30}(?:задач|тикет)|(?:vazifa|task|topshiriq)\\p{L}* .{0,30}o[\'ʻ’‘`]?chir|assign (?!ed)|mark .{1,60} (?:as )?(?:done|canceled)|(?:move|set|change|push) (?:the |its )?(?:deadline|due date)|erstell\\p{L}* .{0,30}(?:aufgabe|ticket|issue)|mach\\p{L}* (?:daraus|das|dies\\p{L}*) .{0,30}(?:aufgabe|ticket|issue)|(?:созда|постав|заве)\\p{L}* .{0,30}(?:задач|тикет)|сделай(?:те)? (?:из )?это\\p{L}* .{0,30}(?:задач|тикет)|(?:vazifa|task|topshiriq)\\p{L}* .{0,30}(?:yarat|qo[\'ʻ’‘`]?sh|och)|(?:bundan|shundan) .{0,20}(?:vazifa|task|topshiriq)|вазифа\\p{L}* .{0,30}(?:ярат|қўш)|(?:бундан|шундан) .{0,20}вазифа',
  ),
  invites: words(
    'invite .{1,80}(?<!\\p{L})as (?:an? |the |our |new )*(?:\\p{L}+ )?(?:officer|executive|exec|member|leader|leadership|deputy|secretary|head)(?!\\p{L})|invite links?(?!\\p{L})|(?:withdraw|revoke|cancel|share) .{0,40}invite(?! .{0,20}linear)|einladungslink|lade .{1,60} als .{0,40}(?:officer|executive|mitglied|leitung) .{0,20}ein(?!\\p{L})|пригласи\\p{L}* .{0,60}(?:офицер|экзек|руководител|участник)|ссылк\\p{L}*.{0,20}приглаш|taklif (?:havola|link)',
  ),
  leaving: words(
    "(?:has|have|[\\p{L}]+['’]s) left(?= *(?:us|uzsu|the (?:union|organi[sz]ation|team))?(?: *[.,!?\n]| *$))|(?:left|leaves|leaving|quit) uzsu|who (?:has |have )?left(?!\\p{L})|(?:remove|take) .{1,60} (?:from|out of) uzsu|(?:hat|haben) .{0,30}(?:uzsu|uns) verlassen|wer (?:hat|ist) .{0,40}(?:verlassen|gegangen|ausgeschieden)|(?:ушел|ушёл|ушла|ушли|вышел|вышла) из uzsu|покину\\p{L}* uzsu|кто (?:ушел|ушёл|ушли|покинул)|uzsu(?:dan|ni) .{0,20}(?:ket|chiq|tark)|kim(?:lar)? ketdi",
  ),
  status: words('status rounds?|statusrunde|статус[- ]?раунд|(?:who|wer) .{0,30}(?:status round|statusrunde)|ask .{1,60} about (?:their|his|her) (?:tasks?|issues?)|status so[\'ʻ’‘`]?rov'),
  meetings: words(
    '(?:schedule|set up|book|create|plan|arrange|cancel|move|reschedule) (?:an? |the |our |my )?(?:\\p{L}+ )?(?:call|meeting|meet)(?!\\p{L})|meetings?(?!\\p{L})|besprechung|(?:termin|treffen|anruf) .{0,40}(?:planen|ansetzen|erstellen|verschieben|absagen)|созвон|встреч[уиае](?!\\p{L})|uchrashuv|yig[\'ʻ’‘`]?ilish|учрашув|йиғилиш',
  ),
  reminders: words('sticker[ns]?(?!\\p{L})|стикер|наклейк|stiker|remind (?:me|us|my|them|him|her|the|every)|remind \\p{L}+ (?:of|about) |reminders?(?!\\p{L})|erinner\\p{L}* (?:mich|uns|sie|ihn|das)|erinnerung|напомн|напомина|eslat(?!ma)|эслат'),
  routines: words(
    '(?:morning )?brief(?:ing)?(?!\\p{L})|only when it matters|every (?:day|morning|evening|week|weekday|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:daily|weekly|routines?)(?!\\p{L})|on schedule|(?:stop|pause|schedule) /|jede[nrs]? (?:tag|morgen|abend|woche|werktag|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)|täglich|wöchentlich|кажд\\p{L}* (?:день|утро|вечер|недел|понедельник|вторник|сред|четверг|пятниц|суббот|воскресень)|ежедневн|еженедельн|har (?:kuni|hafta|dushanba|seshanba|chorshanba|payshanba|juma|shanba|yakshanba)|ҳар (?:куни|ҳафта)',
  ),
  polls: words('polls?(?!\\p{L})|(?:un)?pin (?:this|it|that|the)|umfrage|abstimmung|(?:pinn|hefte)\\p{L}* .{0,30}(?:nachricht|an(?!\\p{L}))|опрос|голосовани|закреп|открепи|so[\'ʻ’‘`]?rovnoma|сўровнома|ovoz berish|qadab qo[\'ʻ’‘`]?y|ping (?!(?:me|is|was|pong|time|means?|meaning|stands?)(?!\\p{L}))\\p{L}|(?:ping|tag) (?:everyone|them|him|her|those|the|@)'),
  notion_edit: words('(?:create|add|write|append|update|change|edit|put|remove|delete) .{0,60}(?:notion)|(?:schreib|erstell|änder|ergänz|lösch|entfern)\\p{L}* .{0,60}notion|(?:созда|добав|запиш|измен|удал|убер)\\p{L}* .{0,60}(?:notion|ноушен)|notion\\p{L}* .{0,40}(?:qo[\'ʻ’‘`]?sh|yoz|yarat|o[\'ʻ’‘`]?zgartir|o[\'ʻ’‘`]?chir)'),
  memory: words('forget (?:this|that|my) (?:message)|(?<!(?:n[\'’]t|not|never) )forget (?:this|that)(?= *(?:please *)?(?:[.,!?\n]|$))|save (?:this|that|it) (?:to|in|for|as)|vergiss (?:diese|meine) nachricht|забудь (?:это |моё |мое )?сообщени|сохрани (?:это|в)|(?:bu |shu )?xabarni unut|bilimlar bazasiga'),
  details: words('(?:change|update|correct|show|see) my (?:name|e-?mail|position|details)|my (?:(?:first |last |sur)?name|e-?mail(?: address)?|position|details) (?:is|are) .{0,30}(?:wrong|incorrect|outdated|out of date|misspel|not (?:right|correct))|i(?:[\'’]ve)? (?:got|have) a new (?:e-?mail address|(?:last |sur)?name|position)(?!\\p{L})|(?:ändere|zeig\\p{L}*) (?:mir )?(?:meine[nr]? )(?:namen?|e-?mail|position|daten)|(?:измени|покажи|обнови|поменяй)\\p{L}* (?:мо[йиюеё]\\p{L}* )(?:имя|почт|должност|данны)|(?:ismim|emailim|lavozimim|ma[\'ʻ’‘`]?lumotlarim)\\p{L}* .{0,30}(?:o[\'ʻ’‘`]?zgartir|ko[\'ʻ’‘`]?rsat)'),
  mail: words('(?:e-?mails?|inbox|mailbox|posteingang|postfach)(?!\\p{L})|mails?(?!\\p{L})|почт[уеаы](?!\\p{L})|(?:письм[оаe]|письма)(?!\\p{L})|pochta'),
  google_files: /docs\.google\.com|drive\.google\.com/iu,
  code: words('source code|codebase|quellcode|исходн\\p{L}* код|(?:in|of) (?:the |your )?(?:code|repo|repository)(?!\\p{L})|dastur kodi'),
  about: words(
    'what can you do|who are you|introduce yourself|what(?:\'|’)?s new (?:in|with) (?:you|rais)|release notes|was kannst du|wer bist du|stell dich vor|что (?:ты )?умеешь|кто ты(?!\\p{L})|что нового (?:у тебя|в rais)|nima qila olasan|nimalar qila olasan|kimsan|o[\'ʻ’‘`]?zingni tanishtir',
  ),
};

/** The groups the words of a question plainly name, in the fixed order of the groups. */
export function groupsNamedIn(question: string): ToolGroup[] {
  return TOOL_GROUPS.filter((group) => GROUP_WORDS[group]?.test(question) === true);
}

/** The group that made a card, so that a word on the card finds the tools that can change it; null for a tool of every request. */
export const CARD_GROUPS: Readonly<Record<PendingKind, ToolGroup | null>> = {
  set_due_date: 'linear_changes',
  set_state: 'linear_changes',
  assign: 'linear_changes',
  add_comment: 'linear_changes',
  create_issue: 'linear_changes',
  linear_invite: 'linear_changes',
  linear_remove: 'linear_changes',
  linear_suspend: 'linear_changes',
  linear_reactivate: 'linear_changes',
  linear_cancel_invite: 'linear_changes',
  update_issue: 'linear_changes',
  update_issues: 'linear_changes',
  linear_batch: 'linear_changes',
  save_fact: 'memory',
  forget_message: 'memory',
  update_person: 'details',
  notion_create_page: 'notion_edit',
  notion_append: 'notion_edit',
  notion_remove_text: 'notion_edit',
  notion_change_text: 'notion_edit',
  notion_update_property: 'notion_edit',
  create_poll: 'polls',
  close_poll: 'polls',
  pin_message: 'polls',
  unpin_message: 'polls',
  chat_reminder: 'reminders',
  save_routine: 'routines',
  ask_people: 'questions',
  remind_task: 'reminders',
  withdraw_question: 'questions',
  status_round: 'status',
  invite_person: 'invites',
  change_invite: 'invites',
  person_left: 'leaving',
  send_idea: null,
  meeting_create: 'meetings',
  meeting_update: 'meetings',
  meeting_cancel: 'meetings',
  delete_tasks: 'linear_changes',
};

/** The tools of a group, offered or not. */
const toolsIn = (group: ToolGroup): ToolName[] => (Object.keys(TOOL_PLACES) as ToolName[]).filter((name) => (TOOL_PLACES[name] as { group?: ToolGroup }).group === group);

/** The groups of an offered list, each with its offered tools; a group with nothing to give is absent. */
function groupsOf(tools: readonly { name: string }[], rules: GroupRules): Map<ToolGroup, { names: string[]; does: string[] }> {
  const groups = new Map<ToolGroup, { names: string[]; does: string[] }>();
  for (const group of TOOL_GROUPS) {
    const found = { names: [] as string[], does: RULES_ONLY[group] !== undefined && rules[group] !== undefined ? [RULES_ONLY[group]] : [] };
    for (const { name } of tools) {
      const place = placeOf(name);
      if (place === undefined || place === 'always' || place.group !== group) continue;
      found.names.push(name);
      found.does.push(place.does);
    }
    if (found.does.length > 0) groups.set(group, found);
  }
  return groups;
}

/** The loader, with one line for each group everybody of the tier has. */
function loaderTool(lines: readonly string[]): Anthropic.Tool {
  return {
    name: LOAD_TOOLS,
    description: `Loads a group of further tools with their rules; they can be called right after. A tool your instructions name that is not among your tools is in one of these groups. Load the fitting group before you say that you cannot do something, and never mention loading or groups to the person. Groups:\n${lines.join('\n')}`,
    input_schema: {
      type: 'object',
      properties: { group: { type: 'string', description: 'The name of one group.' } },
      required: ['group'],
    },
  };
}

/**
 * The tool list as it is sent: the tools of every request, the loader, then the
 * tools of the groups, deferred. The part before the deferred tools depends on
 * the tier's list alone, never on the person or on what is loaded.
 */
export function groupedTools(tools: readonly Anthropic.Tool[], rules: GroupRules = {}): Anthropic.Tool[] {
  const groups = groupsOf(tools, rules);
  const shared = [...groups].filter(([group]) => !PERSONAL.has(group));
  if (groups.size === 0) return [...tools];
  const deferred = (tool: Anthropic.Tool): boolean => typeof placeOf(tool.name) === 'object';
  return [
    ...tools.filter((tool) => !deferred(tool)),
    loaderTool(shared.map(([group, { does }]) => `- ${group}: ${does.join(', ')}`)),
    ...tools.filter(deferred).map((tool) => ({ ...tool, defer_loading: true })),
  ];
}

/** What one load gives back: the result of the call, and the rules that follow in a system message. */
interface Loaded {
  result: Anthropic.ToolResultBlockParam;
  rules: string[];
}

/** The groups of one turn: what may be loaded, and what is. */
export class TurnGroups {
  private readonly groups: ReturnType<typeof groupsOf>;
  private readonly loaded = new Set<ToolGroup>();
  private loads = 0;

  /**
   * `tools` is the list this turn offers, already narrowed: nothing outside it is ever named here. `whyNot` gives the
   * reason a tool is missing when this person may hear it, and null otherwise.
   */
  constructor(
    tools: readonly Anthropic.Tool[],
    private readonly rules: GroupRules,
    private readonly whyNot: (tool: ToolName) => string | null = () => null,
  ) {
    this.groups = groupsOf(tools, rules);
  }

  /** The line on the groups only this person has, for their own message; null without one. */
  personalNote(): string | null {
    const lines = [...this.groups].filter(([group]) => PERSONAL.has(group)).map(([group, { does }]) => `- ${group}: ${does.join(', ')}`);
    return lines.length === 0 ? null : `${LOAD_TOOLS} has these groups for this person too:\n${lines.join('\n')}`;
  }

  /** Whether another load is still free of the step limit. */
  get mayLoad(): boolean {
    return this.loads < MAX_LOADS_PER_TURN;
  }

  /** Answers one `load_tools` call of the model. */
  load(call: Anthropic.ToolUseBlock): Loaded {
    const fail = (error: string): Loaded => ({ result: { type: 'tool_result', tool_use_id: call.id, content: JSON.stringify({ error }), is_error: true }, rules: [] });
    if (!this.mayLoad) return fail(`At most ${MAX_LOADS_PER_TURN} groups are loaded for one message. Answer with the tools you have.`);
    this.loads += 1;
    const asked = (call.input as { group?: unknown } | null)?.group;
    const group = TOOL_GROUPS.find((name) => name === asked);
    if (group === undefined || !this.groups.has(group)) {
      const reason = group === undefined ? undefined : toolsIn(group).map(this.whyNot).find((why) => why !== null);
      return fail(reason ?? `There is no such group. The groups are: ${[...this.groups.keys()].join(', ')}.`);
    }
    if (this.loaded.has(group)) return { result: { type: 'tool_result', tool_use_id: call.id, content: 'These tools are loaded already.' }, rules: [] };
    return this.give(group, call.id);
  }

  /**
   * Loads groups before the first call: the messages of a `load_tools` call as
   * the model would have made it. Empty when none of the groups is offered.
   */
  preload(asked: Iterable<ToolGroup>): Anthropic.MessageParam[] {
    const wanted = new Set(asked);
    const groups = [...this.groups.keys()].filter((group) => wanted.has(group));
    if (groups.length === 0) return [];
    const given = groups.map((group) => this.give(group, `toolu_words_${group}`));
    return [
      { role: 'assistant', content: groups.map((group) => ({ type: 'tool_use' as const, id: `toolu_words_${group}`, name: LOAD_TOOLS, input: { group } })) },
      ...roundMessages({ loads: given }),
    ];
  }

  private give(group: ToolGroup, id: string): Loaded {
    this.loaded.add(group);
    const { names } = this.groups.get(group)!;
    const rules = this.rules[group];
    return {
      // References stand alone in their result; the rules go in a system message, since the text of a user message or a tool result is no instruction of the bot.
      result: { type: 'tool_result', tool_use_id: id, content: names.length === 0 ? 'The rules are below.' : names.map((name) => ({ type: 'tool_reference' as const, tool_name: name })) },
      rules: rules === undefined ? [] : [`Rules for the tools of the group ${group}:\n${rules}`],
    };
  }
}

/**
 * The messages that answer one round of tool calls: a user message with every result first, as the API wants it, then
 * the files opened in the round, and after it one system message with the rules of the groups loaded in the round. The
 * API takes a system message only directly after a user message, and only last or before an assistant message.
 */
export function roundMessages(round: {
  loads: readonly Loaded[];
  results?: readonly Anthropic.ToolResultBlockParam[];
  files?: readonly Anthropic.ContentBlockParam[];
}): Anthropic.MessageParam[] {
  const { loads, results = [], files = [] } = round;
  const rules = loads.flatMap((load) => load.rules);
  return [
    { role: 'user', content: [...results, ...loads.map(({ result }) => result), ...files] },
    ...(rules.length === 0 ? [] : [{ role: 'system' as const, content: rules.join('\n\n') }]),
  ];
}

/** The tools of a request that the model reads: every one that is not deferred, and each deferred one a reference in the messages names. */
export function readTools(tools: readonly Anthropic.ToolUnion[], messages: readonly Anthropic.MessageParam[]): Anthropic.ToolUnion[] {
  const named = new Set<string>();
  for (const { content } of messages) {
    if (typeof content === 'string') continue;
    for (const block of content) {
      if (block.type !== 'tool_result' || !Array.isArray(block.content)) continue;
      for (const part of block.content) if (part.type === 'tool_reference') named.add(part.tool_name);
    }
  }
  return tools.filter((tool) => !('defer_loading' in tool && tool.defer_loading === true) || ('name' in tool && named.has(tool.name)));
}
