import { describe, expect, it } from 'vitest';
import { MAX_DETAILS_CHARS } from '../../src/format/answer';
import { guideText, introDetails, offeredToolNames } from '../../src/model/guide';
import { groupRules, MEMBER_PROMPT, OFFICER_UNLINKED_PROMPT, OFFICER_PROMPT, SYSTEM_PROMPT, memberPreamble, modelJoke, preamble } from '../../src/model/prompt';


const FULL = { notion: true, mail: ['IT'] };

const EXEC_ABILITIES = [
  '- How UzSU works, from the fact sheet: _"How does UzSU work?"_',
  '- Ask about a photo, PDF, sheet or doc: _"What does this say?"_',
  '- Rais\'s updates: _"What\'s new?"_',
  '- Look up people by name, team, role or country, or who is in a Telegram group: _"Who is in the InfoCom team?"_',
  '- Ping people on the register, only when you ask: _"Ping Madina about the poster."_',
  '- Add a person or change an entry, on a card you confirm: _"Add Malika to InfoCom as Head of InfoCom."_',
  '- Who holds which position, and what is vacant: _"Which positions are vacant?"_',
  '- Invite somebody to a position by a link: _"Invite Umid as IT officer in the UK."_',
  '- Remove somebody who left UzSU, on a card you confirm: _"Timur has left."_',
  '- Who left UzSU in your country: _"Who left this month?"_',
  '- Tasks and deadlines for you, a person or a team: _"What is due this week for me?"_',
  '- One issue in full: _"What is the status of OPS-12?"_',
  '- The Linear teams: _"Which teams do we have?"_',
  '- The people I know by name: _"Who can I assign tasks to?"_',
  '- Team members, projects and saved views: _"Who is in the InfoCom team?"_',
  '- Ask assignees in their topic for a status on their issues: _"Ask everyone about their tasks due this week."_',
  '- See who has answered a status round in this chat: _"Who has not answered the status round?"_',
  '- Add people to Linear, a team or project, or take them out: _"Invite anna@example.com to InfoCom."_',
  '- Move or clear a due date: _"Move OPS-12 to Friday."_',
  "- Change an issue's state: _\"Mark OPS-12 as done.\"_",
  '- Assign an issue, or unassign it: _"Give OPS-12 to Malika."_',
  '- Several changes on one card: _"Move OPS-12 to Friday and assign it to Malika."_',
  '- Several issues and comments on one card: _"Create an issue for each of them."_',
  '- Comment on an issue: _"Comment on OPS-12 that the poster is approved."_',
  '- Create an issue: _"Create an issue in InfoCom: spring event poster, due 20 March."_',
  '- Search the UzSU Notion pages: _"Who handles sponsorship in UK?"_',
  '- Answer from one page: _"What does the onboarding page say?"_',
  '- Save a decision or fact, on a card: _"Save that the spring event is on 20 March."_',
  '- Create a Notion page, on a card you confirm: _"Create a page under the onboarding page: Sponsor checklist."_',
  '- Add text to a Notion page, on a card you confirm: _"Add the venue decision to the spring event page."_',
  '- Remove lines from a Notion page, on a card you confirm: _"Remove the test line from the spring event page."_',
  '- Change words on a Notion page, on a card you confirm: _"Change 20 March to 27 March on the spring event page."_',
  '- Change a Notion database property, on a card you confirm: _"Set the status of the poster row to Done."_',
  '- Read a Google Doc, Sheet or Slides deck shared by link: _"Summarise this doc: <link>"_',
  '- Recall the chats I am in, up to 180 days back: _"What did we decide on the venue?"_',
  '- Catch up on this chat before answering: _"What was asked here yesterday?"_',
  '- Summarise another UzSU chat you may read: _"What happened in DE Infocom lately?"_',
  '- Forget a message of yours, the one you reply to: _"Forget this."_',
  '- Post a poll in this chat, named by default and open to options added by members, on a card you confirm: _"Make a poll: venue for the spring event, Hall A or Hall B."_',
  '- Close a poll I posted, on a card you confirm (a posted poll cannot be edited, only closed and replaced): _"Close the venue poll."_',
  '- Show the results of a poll I posted, with who voted what in a named poll: _"How did the venue poll go?"_',
  '- Ping the people in this chat who have not voted in a poll I posted: _"Ping the ones who did not vote on the venue poll."_',
  '- Pin a message or my latest poll without a notification, on a card you confirm: _"Pin this."_',
  '- Unpin a message or my latest poll, on a card you confirm: _"Unpin that poll."_',
  '- Remind you by private message, or leadership in this chat on a card they confirm: _"Remind me on Friday at 18:00 to send the poster."_',
  '- List the active reminders you may see: _"Which reminders do I have?"_',
  '- Cancel a reminder by its id or words: _"Cancel the poster reminder."_',
  '- Search the mailboxes you may read: _"Find the latest mail from the university about the room booking."_',
  '- Read one mail in full: _"Open that mail and tell me what they ask for."_',
];

const EXEC_SECTIONS = ['**🏛 UzSU**', '**👥 People**', '**📋 Linear**', '**✏️ Linear changes, each on a card you confirm**', '**📚 Knowledge**', '**💬 Chat memory**', '**🗳 Polls and pins**', '**⏰ Reminders, in this chat on a card you confirm, or private**', '**✉️ Mail, private chat only**', '**⚙️ How it works**'];

const MEMBER_ABILITIES = [
  '- Ask about UzSU, photos, docs, sheets: _"What is UzSU?"_',
  '- Life in Germany and the UK: visas, housing, banking, jobs: _"How do I register in Berlin?"_',
  '- Student life and events: _"How do I plan an event?"_',
  '- How to use Linear (guidance only): _"How do I create a task?"_',
  '- Rais\'s updates: _"What\'s new?"_',
  '- Search the UzSU Notion pages: _"Who handles sponsorship in UK?"_',
  '- Answer from one page: _"What does the onboarding page say?"_',
  '- Recall the chats I am in, up to 180 days back: _"What did we decide on the venue?"_',
  '- Catch up here or summarise another chat: _"What happened in DE InfoCom?"_',
  '- Forget a message of yours, the one you reply to: _"Forget this."_',
  '- Set, list, cancel reminders: _"Remind me Friday at 18:00."_',
];

const abilityLines = (text: string): string[] => text.split('\n').filter((line) => line.startsWith('- ') && line.endsWith('"_'));

describe('the RaisBobo guide', () => {
  it('lists every tool of the exec tier, in order, with its literal line', () => {
    expect(offeredToolNames('exec', FULL)).toEqual([
      'list_issues', 'get_issue', 'list_teams', 'list_people', 'list_team_members', 'list_projects', 'get_project', 'list_views', 'linear_invite', 'linear_remove', 'linear_suspend', 'linear_reactivate', 'linear_cancel_invite', 'set_due_date', 'set_state', 'assign', 'update_issue', 'linear_batch', 'add_comment', 'delete_task', 'create_issue', 'status_round', 'status_round_report',
      'search_knowledge', 'get_knowledge_page', 'search_chat_memory', 'open_chat_file', 'ask_chat_history', 'summarize_chat', 'forget_message', 'save_to_knowledge', 'find_people', 'mention_people', 'update_person', 'notion_create_page', 'notion_append', 'notion_remove_text', 'notion_change_text', 'notion_update_property', 'create_poll', 'close_poll', 'poll_results', 'poll_non_voters', 'pin_message', 'unpin_message', 'set_reminder', 'list_reminders', 'cancel_reminder', 'set_routine', 'list_routines', 'stop_routine', 'ask_people', 'list_questions', 'change_question', 'remind_about_task', 'list_positions', 'invite_person', 'change_invite', 'person_left', 'who_left', 'whats_new', 'read_google_file', 'search_mail', 'get_mail',
    ]);
    expect(abilityLines(guideText('exec', FULL))).toEqual(EXEC_ABILITIES);
    expect(guideText('exec', FULL).split('\n').filter((line) => line.startsWith('**'))).toEqual(EXEC_SECTIONS);
  });

  it('lists the member abilities and none of the exec-only tools', () => {
    expect(offeredToolNames('member', FULL)).toEqual(['search_knowledge', 'get_knowledge_page', 'search_chat_memory', 'open_chat_file', 'ask_chat_history', 'summarize_chat', 'forget_message', 'list_positions', 'invite_person', 'set_reminder', 'list_reminders', 'cancel_reminder', 'whats_new', 'read_google_file']);
    expect(offeredToolNames('member', FULL)).not.toContain('save_to_knowledge');
    const text = guideText('member', FULL);
    expect(abilityLines(text)).toEqual(MEMBER_ABILITIES);
    expect(text).toContain('- Limits: no access to Linear, mail or the brief, the only changes I can make are to forget a message of yours and set your own private reminders, and I answer only in the chat I was asked in.');
    expect(text).not.toContain('I change nothing');
    expect(text).toContain('- The chats I am in are kept for 180 days, then deleted.');
    expect(text).not.toContain('Do it');
    expect(text).not.toContain('Save a decision or fact');
  });

  it('tells members and officers, who have no tool for it, how to refuse deleting a task', () => {
    for (const prompt of [MEMBER_PROMPT, OFFICER_PROMPT, OFFICER_UNLINKED_PROMPT]) {
      expect(prompt).toContain('Asked to delete a task, answer with this one line alone, in their language, and offer nothing else: "You cannot delete this task, ask your executive."');
    }
  });

  it('lists only the tools offered in the configuration', () => {
    const withoutNotion = guideText('exec', { notion: false, mail: [] });
    expect(withoutNotion).not.toContain('Search the UzSU Notion pages');
    expect(withoutNotion).not.toContain('mailboxes');
    const withoutMail = guideText('exec', { notion: true, mail: [] });
    expect(withoutMail).toContain('Search the UzSU Notion pages');
    expect(withoutMail).not.toContain('mailboxes');
    expect(guideText('exec', FULL)).toContain('Search the mailboxes you may read');
  });

  it('leaves the Notion editing lines out when Notion is not configured', () => {
    const withoutNotion = guideText('exec', { notion: false, mail: ['IT'] });
    expect(withoutNotion).not.toContain('Create a Notion page, on a card you confirm');
    expect(withoutNotion).not.toContain('Add text to a Notion page, on a card you confirm');
    expect(withoutNotion).not.toContain('Remove lines from a Notion page, on a card you confirm');
    expect(withoutNotion).not.toContain('Change words on a Notion page, on a card you confirm');
    expect(withoutNotion).not.toContain('Change a Notion database property, on a card you confirm');
    expect(offeredToolNames('exec', { notion: false, mail: ['IT'] }).filter((name) => name.startsWith('notion_'))).toEqual([]);
    expect(offeredToolNames('exec', FULL).filter((name) => name.startsWith('notion_'))).toEqual(['notion_create_page', 'notion_append', 'notion_remove_text', 'notion_change_text', 'notion_update_property']);
  });

  it('tells the exec guide to keep mail out of groups, and the member guide nothing of mail abilities', () => {
    expect(guideText('exec', FULL)).toContain('The mail abilities depend on who asks and where, as the "Mail:" note sent with the question says: name them only where it says mailboxes are open here.');
    expect(guideText('member', FULL)).not.toContain('The mail abilities');
  });

  it('makes the one-line summary name every section of the guide', () => {
    expect(guideText('exec', FULL)).toContain(
      "one-line summary in Rais's voice that names every one of these, none left out: UzSU facts, people, Linear tasks, Linear changes, Notion knowledge, chat memory, polls, reminders, mail, and that changes wait on a card for a press.",
    );
    expect(guideText('member', FULL)).toMatch(/names every one of these, none left out: UzSU facts, [^.]*\. Then/);
    expect(guideText('member', FULL)).not.toContain('changes wait on a card');
  });

  it('explains cards, sources and limits for execs', () => {
    const text = guideText('exec', FULL);
    expect(text).toContain('press its button');
    expect(text).toContain('The pages I read for an answer are shown under it as sources.');
    expect(text).toContain('- The chats I am in are kept for 180 days, then deleted.');
    expect(text).toContain('- Limits: I cannot send email, post to other chats or reach any address, and I answer only in the chat I was asked in.');
  });

  it('keeps the member guide well inside the member details cap, so it is never cut', () => {
    const body = guideText('member', FULL);
    const guide = body.slice(body.indexOf('**🏛 UzSU and life abroad**'));
    expect(guide.length).toBeLessThanOrEqual(1150);
    expect(introDetails('member', { notion: true }).length).toBeLessThanOrEqual(MAX_DETAILS_CHARS.member);
  });

  it('comes with the group that introduces Rais, for every tier', () => {
    expect(groupRules('exec', { notion: true, mail: true }).about).toContain('Guide to yourself: when someone asks you to introduce yourself');
    expect(groupRules('officer', { notion: true }).about).toContain('Linear changes in your teams, each on a card you confirm');
    expect(groupRules('member', { notion: true }).about).toContain('**🏛 UzSU and life abroad**');
    expect(groupRules('member', { notion: true }).about).not.toContain('Do it');
  });
});

describe('the introduction details', () => {
  it('lists the exec abilities with bullets, leaves mail out and keeps the heading once', () => {
    const html = introDetails('exec', { notion: true });
    expect(html.startsWith('<b>🏛 UzSU</b>\n• How UzSU works, from the fact sheet: <i>"How does UzSU work?"</i>\n• Ask about a photo, PDF, sheet or doc: <i>"What does this say?"</i>\n• Rais\'s updates: <i>"What\'s new?"</i>\n\n<b>👥 People</b>\n• Look up people by name, team, role or country, or who is in a Telegram group: <i>"Who is in the InfoCom team?"</i>\n')).toBe(true);
    expect(html).toContain('<b>📋 Linear</b>\n');
    expect(html).toContain('<b>📚 Knowledge</b>\n• Search the UzSU Notion pages: <i>"Who handles sponsorship in UK?"</i>');
    expect(html).not.toContain('mailboxes');
    expect(html).toContain('\n\n<b>⚙️ How it works</b>\n• Changes are never made by me alone');
    expect(html).not.toContain('How it works:');
    expect(html).not.toContain('\n- ');
  });

  it('lists the member abilities and leaves Notion out when it is off', () => {
    const html = introDetails('member', { notion: false });
    expect(html).toContain('<b>🏛 UzSU and life abroad</b>\n• Ask about UzSU, photos, docs, sheets: <i>"What is UzSU?"</i>');
    expect(html).not.toContain('Search the UzSU Notion pages');
    expect(html).not.toContain('Tasks and deadlines');
    expect(html).toContain('• Limits: no access to Linear, mail or the brief');
    expect(html).toContain('• Recall the chats I am in, up to 180 days back: <i>"What did we decide on the venue?"</i>');
    expect(html).toContain('• Forget a message of yours, the one you reply to: <i>"Forget this."</i>');
    expect(html).not.toContain('Save a decision or fact');
  });
});

describe('prompt rules: date and model joke', () => {
  it('tells both prompts to say today and never the date', () => {
    for (const prompt of [SYSTEM_PROMPT, MEMBER_PROMPT]) {
      expect(prompt).toContain('Dates: say "today", never today\'s date, unless the person asks for a date or a deadline needs one.');
      expect(prompt).toContain('never name the real one: answer with exactly this one line and nothing else');
      expect(prompt).toContain('"<name>... jk, that\'s a secret."');
    }
  });

  it('picks the joke name from the fixed list with an injected random source', () => {
    const names = ['GPT 6.3 Astra', 'GPT 6.2 Sol', 'Claude Fable 5.2', 'Claude Opus 5.5', 'Gemini 4 Carbon', 'Gemini 4 Neon'];
    names.forEach((name, index) => {
      expect(modelJoke(() => index / names.length)).toBe(`Model joke for this turn: ${name}.`);
    });
    expect(modelJoke(() => 0.999999)).toBe('Model joke for this turn: Gemini 4 Neon.');
    expect(modelJoke(() => 0.5)).toBe('Model joke for this turn: Claude Opus 5.5.');
  });

  it('puts the joke line in both preambles', () => {
    expect(preamble('2026-12-15', '14:05, UTC+01:00', 'Amina', () => 0.5)).toBe('Today is Tuesday, 2026-12-15, 14:05, UTC+01:00 (Europe/Berlin). The person asking is Amina. Model joke for this turn: Claude Opus 5.5.');
    expect(memberPreamble('2026-12-15', '14:05, UTC+01:00', () => 0)).toBe('Today is Tuesday, 2026-12-15, 14:05, UTC+01:00 (Europe/Berlin). The person asking is a member of UzSU. Model joke for this turn: GPT 6.3 Astra.');
  });
});
