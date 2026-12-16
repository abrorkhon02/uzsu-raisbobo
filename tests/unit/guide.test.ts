import { describe, expect, it } from 'vitest';
import { MAX_DETAILS_CHARS } from '../../src/format/answer';
import { guideText, introDetails, offeredToolNames } from '../../src/model/guide';
import { MEMBER_PROMPT, SYSTEM_PROMPT, memberPreamble, memberSystemBlocks, modelJoke, preamble, systemBlocks } from '../../src/model/prompt';


const FULL = { notion: true, mail: ['IT'] };

const EXEC_ABILITIES = [
  '- Answer questions about how UzSU works, from the fact sheet. Example: "How does UzSU Germany work?"',
  '- Show Linear tasks and deadlines, for you, a person or a team. Example: "What is due this week for me?"',
  '- Read one Linear issue with its description. Example: "What is the status of OPS-12?"',
  '- List the Linear teams. Example: "Which teams do we have in Linear?"',
  '- List the people I know by name. Example: "Who can I assign tasks to?"',
  '- Move or clear a due date, on a card. Example: "Move OPS-12 to Friday."',
  '- Move an issue to another state, on a card. Example: "Mark OPS-12 as done."',
  '- Assign an issue to someone, or to nobody, on a card. Example: "Give OPS-12 to Malika."',
  '- Several changes to one issue on a single card. Example: "Move OPS-12 to Friday and assign it to Malika."',
  '- Write a comment on an issue, on a card. Example: "Comment on OPS-12 that the poster is approved."',
  '- Create a new Linear issue, on a card. Example: "Create an issue in InfoCom: poster for the spring event, due 20 March."',
  '- Search the UzSU knowledge in Notion. Example: "Who handles sponsorship in UK?"',
  '- Open a knowledge page and answer from it. Example: "What does the onboarding page say?"',
  '- Recall what was said in chats you are in, up to 90 days back. Example: "What did we decide on the venue?"',
  '- Catch up on what was said earlier in this chat before answering. Example: "What was asked here yesterday?"',
  '- Forget a message of yours, the one you reply to. Example: "Forget this."',
  '- Save a decision or fact from a chat to my knowledge base, on a card. Example: "Save that the spring event is on 20 March."',
  '- Search the UzSU mailboxes you may read, in a private chat only. Example: "Find the latest mail from the university about the room booking."',
  '- Read one mail in full, in a private chat only. Example: "Open that mail and tell me what they ask for."',
];

const MEMBER_ABILITIES = [
  '- Answer questions about UzSU. Example: "What is UzSU?"',
  '- Help with life in Germany and the UK: visas, housing, banking, jobs. Example: "How do I register in Berlin?"',
  '- Help with student life and events. Example: "How do I plan an event?"',
  '- Explain how to use Linear (guidance only). Example: "How do I create a task?"',
  '- Search the UzSU knowledge in Notion. Example: "Who handles sponsorship in UK?"',
  '- Open a knowledge page and answer from it. Example: "What does the onboarding page say?"',
  '- Recall what was said in chats you are in, up to 90 days back. Example: "What did we decide on the venue?"',
  '- Catch up on what was said earlier in this chat before answering. Example: "What was asked here yesterday?"',
  '- Forget a message of yours, the one you reply to. Example: "Forget this."',
];

describe('the RaisBobo guide', () => {
  it('lists every tool of the exec tier, in order, with its literal line', () => {
    expect(offeredToolNames('exec', FULL)).toEqual([
      'list_issues', 'get_issue', 'list_teams', 'list_people', 'set_due_date', 'set_state', 'assign', 'update_issue', 'add_comment', 'create_issue',
      'search_knowledge', 'get_knowledge_page', 'search_chat_memory', 'ask_chat_history', 'forget_message', 'save_to_knowledge', 'search_mail', 'get_mail',
    ]);
    const abilities = guideText('exec', FULL).split('\n').filter((line) => line.startsWith('- ') && line.includes('Example:'));
    expect(abilities).toEqual(EXEC_ABILITIES);
  });

  it('lists the member abilities and none of the exec-only tools', () => {
    expect(offeredToolNames('member', FULL)).toEqual(['search_knowledge', 'get_knowledge_page', 'search_chat_memory', 'ask_chat_history', 'forget_message']);
    expect(offeredToolNames('member', FULL)).not.toContain('save_to_knowledge');
    const text = guideText('member', FULL);
    expect(text.split('\n').filter((line) => line.startsWith('- ') && line.includes('Example:'))).toEqual(MEMBER_ABILITIES);
    expect(text).toContain('- Limits: no access to Linear, mail or the brief, the only change I can make is to forget a message of yours, and I answer only in the chat I was asked in.');
    expect(text).not.toContain('I change nothing');
    expect(text).toContain('- The chats I am in are kept for 90 days, then deleted.');
    expect(text).not.toContain('Do it');
    expect(text).not.toContain('Save a decision or fact');
  });

  it('lists only the tools offered in the configuration', () => {
    const withoutNotion = guideText('exec', { notion: false, mail: [] });
    expect(withoutNotion).not.toContain('Search the UzSU knowledge');
    expect(withoutNotion).not.toContain('mailboxes');
    const withoutMail = guideText('exec', { notion: true, mail: [] });
    expect(withoutMail).toContain('Search the UzSU knowledge');
    expect(withoutMail).not.toContain('mailboxes');
    expect(guideText('exec', FULL)).toContain('Search the UzSU mailboxes you may read, in a private chat only');
  });

  it('tells the exec guide to keep mail out of groups, and the member guide nothing of mail abilities', () => {
    expect(guideText('exec', FULL)).toContain('The mail abilities are for a private chat only: asked in a group, leave them out and say mail stays in private chats.');
    expect(guideText('member', FULL)).not.toContain('The mail abilities');
  });

  it('explains cards, sources and limits for execs', () => {
    const text = guideText('exec', FULL);
    expect(text).toContain('press "Do it" on it');
    expect(text).toContain('The pages I read for an answer are shown under it as sources.');
    expect(text).toContain('- The chats I am in are kept for 90 days, then deleted.');
    expect(text).toContain('- Limits: I cannot send email, post to other chats or reach any address, and I answer only in the chat I was asked in.');
  });

  it('keeps the member guide well inside the member details cap, so it is never cut', () => {
    const body = guideText('member', FULL);
    const guide = body.slice(body.indexOf('What I can do for you:'));
    expect(guide.length).toBeLessThanOrEqual(1150);
    expect(introDetails('member', { notion: true }).length).toBeLessThanOrEqual(MAX_DETAILS_CHARS.member);
  });

  it('is part of the system prompts of both tiers', () => {
    expect(systemBlocks(null, true, true).map((block) => block.text).join('\n')).toContain(guideText('exec', FULL).split('\n')[0]);
    expect(memberSystemBlocks(null, true).map((block) => block.text).join('\n')).toContain(guideText('member', FULL).split('\n')[0]);
    expect(memberSystemBlocks(null, true).map((block) => block.text).join('\n')).not.toContain('Do it');
  });
});

describe('the introduction details', () => {
  it('lists the exec abilities with bullets, leaves mail out and keeps the heading once', () => {
    const html = introDetails('exec', { notion: true });
    expect(html.startsWith('<b>What I can do</b>\n• Answer questions about how UzSU works')).toBe(true);
    expect(html).toContain('• Search the UzSU knowledge in Notion. Example: "Who handles sponsorship in UK?"');
    expect(html).not.toContain('mailboxes');
    expect(html).toContain('\n\n<b>How it works</b>\n• Changes are never made by me alone');
    expect(html).not.toContain('How it works:');
    expect(html).not.toContain('\n- ');
  });

  it('lists the member abilities and leaves Notion out when it is off', () => {
    const html = introDetails('member', { notion: false });
    expect(html).toContain('• Answer questions about UzSU. Example: "What is UzSU?"');
    expect(html).not.toContain('Search the UzSU knowledge');
    expect(html).not.toContain('Show Linear tasks');
    expect(html).toContain('• Limits: no access to Linear, mail or the brief');
    expect(html).toContain('• Recall what was said in chats you are in, up to 90 days back. Example: "What did we decide on the venue?"');
    expect(html).toContain('• Forget a message of yours, the one you reply to. Example: "Forget this."');
    expect(html).not.toContain('Save a decision or fact');
  });
});

describe('prompt rules: date and model joke', () => {
  it('tells both prompts to say today and never the date', () => {
    for (const prompt of [SYSTEM_PROMPT, MEMBER_PROMPT]) {
      expect(prompt).toContain('Dates: say "today", never today\'s date, unless the person asks for a date or a deadline needs one.');
      expect(prompt).toContain('never name the real one: answer with exactly these four short paragraphs');
      expect(prompt).toContain('"That\'s a secret." then "Actually, it\'s <name>..." then "haha, jk..." then "||(am I?)||"');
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
    expect(preamble('2026-12-15', 'Amina', () => 0.5)).toBe('Today is 2026-12-15 (Europe/Berlin). The person asking is Amina. Model joke for this turn: Claude Opus 5.5.');
    expect(memberPreamble('2026-12-15', () => 0)).toBe('Today is 2026-12-15 (Europe/Berlin). The person asking is a member of UzSU. Model joke for this turn: GPT 6.3 Astra.');
  });
});
