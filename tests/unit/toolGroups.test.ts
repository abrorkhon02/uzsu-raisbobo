import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { groupRules } from '../../src/model/prompt';
import { maxRequestCostMicroUsd } from '../../src/model/spend';
import { FOLLOW_UP_TOOLS, isToolName, memberToolList, toolList } from '../../src/tools/definitions';
import { groupedTools, groupsNamedIn, TurnGroups } from '../../src/tools/groups';

const EVERYTHING = toolList({ knowledge: true, calendar: true, code: true, ideas: true, details: true, stickers: true, mail: ['IT'] });

const call = (group: string, id = 'toolu_1'): Anthropic.ToolUseBlock => ({ type: 'tool_use', id, name: 'load_tools', input: { group }, caller: { type: 'direct' } });

const loader = (tools: readonly Anthropic.Tool[]): string => tools.find((tool) => tool.name === 'load_tools')!.description!;
const lines = (tools: readonly Anthropic.Tool[]): string[] => loader(tools).split('\n').filter((line) => line.startsWith('- '));

const references = (tools: readonly Anthropic.Tool[], group: string): string[] => {
  const { content } = new TurnGroups(tools, {}).load(call(group)).result;
  return Array.isArray(content) ? content.flatMap((part) => (part.type === 'tool_reference' ? [part.tool_name] : [])) : [];
};

describe('where every tool stands', () => {
  it('sends each tool of the full list once, always loaded or given by exactly one group', () => {
    const always = groupedTools(EVERYTHING).filter((tool) => tool.defer_loading !== true).map((tool) => tool.name);
    const groups = {
      linear_lists: ['list_teams', 'list_people', 'list_team_members', 'list_projects', 'get_project', 'list_views'],
      linear_changes: ['linear_invite', 'linear_remove', 'linear_suspend', 'linear_reactivate', 'linear_cancel_invite', 'set_due_date', 'set_state', 'assign', 'update_issue', 'linear_batch', 'add_comment', 'delete_task', 'create_issue'],
      status: ['status_round', 'status_round_report'],
      meetings: ['create_meeting', 'list_meetings', 'update_meeting', 'cancel_meeting'],
      reminders: ['set_reminder', 'list_reminders', 'cancel_reminder', 'remind_about_task', 'sticker_switch'],
      routines: ['set_routine', 'list_routines', 'stop_routine'],
      polls: ['mention_people', 'create_poll', 'close_poll', 'poll_results', 'poll_non_voters', 'pin_message', 'unpin_message'],
      notion_edit: ['notion_create_page', 'notion_append', 'notion_remove_text', 'notion_change_text', 'notion_update_property'],
      memory: ['forget_message', 'save_to_knowledge'],
      details: ['update_person', 'open_my_details', 'list_missing_details'],
      mail: ['search_mail', 'get_mail'],
      google_files: ['read_google_file'],
      questions: ['ask_people', 'list_questions', 'change_question'],
      invites: ['invite_person', 'change_invite'],
      leaving: ['person_left', 'who_left'],
      code: ['ask_code'],
      about: ['whats_new'],
    };

    expect(always).toEqual(['list_issues', 'get_issue', 'search_knowledge', 'get_knowledge_page', 'search_chat_memory', 'open_chat_file', 'ask_chat_history', 'summarize_chat', 'find_people', 'list_positions', 'propose_idea', 'load_tools']);
    expect(Object.fromEntries(Object.keys(groups).map((group) => [group, references(EVERYTHING, group)]))).toEqual(groups);
    expect([...always.filter((name) => name !== 'load_tools'), ...Object.values(groups).flat()].sort()).toEqual(EVERYTHING.map((tool) => tool.name).sort());
  });
});

describe('what a person is not offered', () => {
  it('is in no group line, no reference and no error', () => {
    const member = memberToolList();
    expect(lines(groupedTools(member))).toEqual([
      '- reminders: set a reminder, list reminders, cancel a reminder',
      '- memory: forget a chat message',
      '- google_files: read a public Google Docs, Sheets or Slides link',
      '- invites: invite somebody to UzSU in a position by a link',
      '- about: tell what is new in Rais',
    ]);
    expect(references(member, 'memory')).toEqual(['forget_message']);
    expect(new TurnGroups(member, {}).load(call('polls')).result).toEqual({
      type: 'tool_result',
      tool_use_id: 'toolu_1',
      content: '{"error":"There is no such group. The groups are: reminders, memory, google_files, invites, about."}',
      is_error: true,
    });
  });

  it('leaves a narrowed follow-up list with the reads alone', () => {
    const narrowed = EVERYTHING.filter((tool) => isToolName(tool.name) && FOLLOW_UP_TOOLS.has(tool.name));
    expect(lines(groupedTools(narrowed))).toEqual(['- reminders: list reminders', '- about: tell what is new in Rais']);
    expect(references(narrowed, 'reminders')).toEqual(['list_reminders']);
  });

  it('is not loaded by the words of the question either', () => {
    expect(new TurnGroups(memberToolList(), {}).preload(['polls', 'mail'])).toEqual([]);
  });
});

describe('the cached part of a request', () => {
  it('is the same for a person with mailboxes and one without', () => {
    const sent = (mail: string[]) => groupedTools(toolList({ mail })).filter((tool) => tool.defer_loading !== true);
    expect(sent(['IT', 'Board'])).toEqual(sent([]));
    expect(sent(['IT'])).toHaveLength(10);
  });

  it('names mail in the note of the person who has it', () => {
    expect(new TurnGroups(toolList({ mail: ['IT'] }), {}).personalNote()).toBe('load_tools has these groups for this person too:\n- mail: search mail, read a mail');
    expect(new TurnGroups(toolList(), {}).personalNote()).toBeNull();
  });
});

describe('the rules of a group', () => {
  it('come beside the references, never inside the tool result', () => {
    const loaded = new TurnGroups(EVERYTHING, groupRules('exec', { notion: true })).load(call('reminders'));
    expect(loaded.result.content).toEqual(['set_reminder', 'list_reminders', 'cancel_reminder', 'remind_about_task', 'sticker_switch'].map((name) => ({ type: 'tool_reference', tool_name: name })));
    expect(loaded.rules).toHaveLength(1);
    expect(loaded.rules[0]).toContain('Reminders: set_reminder with target "me" sends a private message');
  });

  it('are given once: a second load of a group repeats nothing', () => {
    const groups = new TurnGroups(EVERYTHING, groupRules('exec'));
    groups.preload(['polls']);
    expect(groups.load(call('polls'))).toEqual({ result: { type: 'tool_result', tool_use_id: 'toolu_1', content: 'These tools are loaded already.' }, rules: [] });
  });
});

describe('the cost guard', () => {
  const tools: Anthropic.Tool[] = [
    { name: 'load_tools', input_schema: { type: 'object' } },
    { name: 'far', description: 'x'.repeat(10_000), input_schema: { type: 'object' }, defer_loading: true },
  ];
  const cost = (messages: Anthropic.MessageParam[]): number => maxRequestCostMicroUsd({ model: 'claude-haiku-5-5', max_tokens: 1, messages, tools });

  it('counts a deferred tool only once a message has loaded it', () => {
    const question: Anthropic.MessageParam = { role: 'user', content: 'hi' };
    const load = (tool_name: string): Anthropic.MessageParam => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: [{ type: 'tool_reference', tool_name }] }] });
    // Two requests of the same length, apart from the definition the first one loads.
    const perByte = (cost([{ role: 'user', content: `hi${'y'.repeat(10_000)}` }]) - cost([question])) / 10_000;
    expect((cost([question, load('far')]) - cost([question, load('fur')])) / perByte).toBeGreaterThan(10_000);
    expect(cost([question, load('far')])).toBeGreaterThan(cost([question, load('fur')]) * 2);
  });
});

describe('words that load a group before the first call', () => {
  it.each([
    ['Remind me on Friday at 18:00 to call the venue', ['reminders']],
    ['Erinnere mich morgen um 9 an die Rechnung', ['reminders']],
    ['Напомни мне завтра про отчёт', ['reminders']],
    ['Ertaga soat 9 da menga eslat', ['reminders']],
    ['Эртага менга эслатиб қўй', ['reminders']],
    ['No more stickers', ['reminders']],
    ['Больше не присылай стикеры', ['reminders']],
    ['Run /monday every Monday at 9', ['routines']],
    ['Schick mir jeden Freitag, was überfällig ist', ['routines']],
    ['Каждый понедельник присылай мне сводку', ['routines']],
    ['Har dushanba menga hisobot yubor', ['routines']],
    ['Schedule a call with the InfoCom team on Monday', ['meetings']],
    ['Bitte einen Termin für Dienstag erstellen', ['meetings']],
    ['Поставь созвон на среду в 19:00', ['meetings']],
    ['Juma kuni uchrashuv belgila', ['meetings']],
    ['Cancel the meeting on Thursday', ['meetings']],
    ['Make a poll about the picnic date', ['polls']],
    ['Starte eine Umfrage zum Sommerfest', ['polls']],
    ['Создай опрос про дату пикника', ['polls']],
    ["Piknik haqida so'rovnoma tuz", ['polls']],
    ['Pin this message', ['polls']],
    ['Create a task for Bek to print the banners', ['linear_changes']],
    ['Erstelle eine Aufgabe für das Plakat', ['linear_changes']],
    ['Создай задачу по баннерам', ['linear_changes']],
    ['Banner uchun vazifa yarat', ['linear_changes']],
    ['Move the deadline to Friday', ['linear_changes']],
    ['move OPS-12 to Friday', ['linear_changes']],
    ['give OPS-12 to Malika', ['linear_changes']],
    ['OPS-12 bitte auf Freitag verschieben', ['linear_changes']],
    ['Перенеси OPS-12 на пятницу', ['linear_changes']],
    ['OPS-12 ni Malikaga ber', ['linear_changes']],
    ['Mach daraus eine Aufgabe', ['linear_changes']],
    ['сделай из этого задачу', ['linear_changes']],
    ['bundan vazifa qil', ['linear_changes']],
    ['ping Malika', ['polls']],
    ['forget this', ['memory']],
    ['Please forget this, it was a typo', ['memory']],
    ['my surname is spelled wrong', ['details']],
    ['my position is outdated', ['details']],
    ['I got a new email address', ['details', 'mail']],
    ['Add a paragraph to the Notion page on visas', ['notion_edit']],
    ['Schreib das bitte in Notion', ['notion_edit']],
    ['Добавь это в Notion', ['notion_edit']],
    ['Remove the test line from the Notion page', ['notion_edit']],
    ['Lösch die Testzeile in Notion', ['notion_edit']],
    ['Удали эту строку в Notion', ['notion_edit']],
    ['Any new emails from the bank?', ['mail']],
    ['Что там на почте?', ['mail']],
    ['Change my email', ['details', 'mail']],
    ['Измени моё имя', ['details']],
    ['Что ты умеешь?', ['about']],
    ['Nima qila olasan?', ['about']],
    ['Read https://docs.google.com/document/d/abc/edit', ['google_files']],
    ['Timur has left', ['leaving']],
    ['Remove Timur from UzSU', ['leaving']],
    ['Who left this month?', ['leaving']],
    ['Timur hat UzSU verlassen', ['leaving']],
    ['Тимур ушёл из UzSU', ['leaving']],
    ['Timur UzSUdan chiqib ketdi', ['leaving']],
  ])('%s', (question, groups) => {
    expect(groupsNamedIn(question)).toEqual(groups);
  });

  it.each([
    ['Who is the head of InfoCom?'],
    ['What are my tasks this week?'],
    ['Wie melde ich mich in Berlin an?'],
    ['Wer kümmert sich um Sponsoren?'],
    ['Что решили про площадку?'],
    ['Какие задачи у Бека?'],
    ['Germaniyada viza qanday olinadi?'],
    ['Bugun ob-havo qanday?'],
    ['Who wins the league this year?'],
    ['What happened in the UK group yesterday?'],
    ['what is OPS-12 about?'],
    ['Give me the details of OPS-12'],
    ['OPS-12 ni menga ber'],
    ["Don't forget this"],
    ['Where is the ping pong table?'],
    ['What does ping mean?'],
    ['Did the rules change for covid-19?'],
    ['Put it on the top-10 list'],
    ['How many days are left until the event?'],
    ['Has Timur left the venue key with somebody?'],
  ])('loads nothing for: %s', (question) => {
    expect(groupsNamedIn(question)).toEqual([]);
  });
});
