import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { TOOL_LIMIT_NOTICE } from '../../src/assistant';
import { KnowledgeIndex } from '../../src/knowledge/index';
import { MEMBER_TOOL_REFUSAL, OFFICER_TOOL_REFUSAL } from '../../src/tools/runner';
import { aMailbox, FakeMailClient } from '../helpers/fakeMail';
import { knowledgePage } from '../helpers/fakeNotion';
import { text, tool, tools } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, groupText, privateText, user } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_MEMBERS = -1001000000400;
const OWNER = TG.amina.id;
const CAP = 3;

function register(over: Partial<AccessRegister> = {}): AccessRegister {
  return {
    on: true,
    groups: [
      { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
      { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
    ],
    exec: [TG.amina.id, TG.bek.id],
    brief: [],
    mail: new Map(),
    owner: OWNER,
    members: { dailyRequests: CAP, maxAnswerTokens: 400 },
    ...over,
  };
}

async function memberHarness(over: Partial<AccessRegister> = {}, extra: Parameters<typeof createHarness>[0] = {}): Promise<Harness> {
  const h = await createHarness({ register: register(over), ...extra });
  h.tg.setStatus(GROUP_ID, TG.member.id, 'left');
  h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
  h.tg.setStatus(DE_MEMBERS, TG.bek.id, 'member');
  return h;
}

const SUMMARY_MARK = 'Access · on';
const REFUSED = JSON.stringify({ error: MEMBER_TOOL_REFUSAL });

describe('member tool boundary (invariant 2)', () => {
  it('refuses every non-knowledge tool without touching Linear or mail, on the default model', async () => {
    const mailbox = aMailbox({ label: 'IT', readers: [TG.member.id] });
    const client = new FakeMailClient();
    const h = await memberHarness({ mail: new Map([['IT', [TG.member.id]]]) }, { mailboxes: [mailbox], mailClientFor: () => client });
    h.model.script(
      tools({ name: 'list_issues', input: {} }, { name: 'search_mail', input: { mailbox: 'IT', query: 'x' } }, { name: 'set_due_date', input: { identifier: 'OPS-1', dueDate: '2026-12-31' } }),
      text('Nothing I can use.'),
    );

    await h.send(privateText(TG.member, 'show me everything'));

    const results = h.model.toolResults(1);
    expect(results).toHaveLength(3);
    for (const result of results) expect(result.content).toBe(REFUSED);
    expect(h.linear.reads).toEqual([]);
    expect(h.linear.mutations).toEqual([]);
    expect(client.searches).toEqual([]);
    expect(client.fetchCalls).toEqual([]);
    expect(h.tg.textsTo(TG.member.id)).toEqual(['Nothing I can use.']);
  });

  it('tells a member that no mailbox is open to them, and an exec reader in a members group that this is a group', async () => {
    const mailbox = aMailbox({ label: 'IT', readers: [TG.bek.id] });
    const h = await memberHarness({ mail: new Map([['IT', [TG.bek.id]]]) }, { mailboxes: [mailbox], mailClientFor: () => new FakeMailClient() });
    const note = (): string[] =>
      (h.model.requests.at(-1)!.messages[0]!.content as { text?: string }[]).flatMap((block) => (block.text?.startsWith('Mail:') ? [block.text] : []));

    h.model.script(text('ok'));
    await h.send(privateText(TG.member, 'check my mail about the embassy event'));
    expect(note()).toEqual(['Mail: no UzSU mailbox is open to this person, here or in any other chat. When mail is asked for, give that as the reason and never send them to a private chat; this is one already.']);

    h.model.script(text('ok'));
    await h.send(groupText(TG.bek, DE_MEMBERS, `${BOT_MENTION} any mail for me?`));
    expect(note()).toEqual(["Mail: this is a group chat, where mail is never read. When mail is asked for, give that as the reason: you read this person's mail only in their private chat with you."]);
  });

  it('runs at most three tool calls of one response and answers the rest with a limit notice', async () => {
    const h = await memberHarness();
    h.model.script(
      tools(
        { name: 'list_issues', input: {} },
        { name: 'list_issues', input: {} },
        { name: 'list_issues', input: {} },
        { name: 'list_issues', input: {} },
        { name: 'list_issues', input: {} },
      ),
      text('Done.'),
    );

    await h.send(privateText(TG.member, 'check five things'));

    const results = h.model.toolResults(1);
    expect(results.map((result) => result.content)).toEqual([REFUSED, REFUSED, REFUSED, TOOL_LIMIT_NOTICE, TOOL_LIMIT_NOTICE]);
    expect(h.tg.textsTo(TG.member.id)).toEqual(['Done.']);
  });

  it('sends the default model, max_tokens 400, the saved-fact search and the member memory tools while Notion is off', async () => {
    const h = await memberHarness();
    h.model.script(text('Short answer.'));

    await h.send(privateText(TG.member, 'what is UzSU?'));

    const request = h.model.requests[0]!;
    expect(request.max_tokens).toBe(400);
    expect(((request.tools ?? []) as { name: string }[]).map((entry) => entry.name)).toEqual(['search_knowledge', 'search_chat_memory', 'open_chat_file', 'ask_chat_history', 'summarize_chat', 'list_positions', 'propose_idea', 'remember', 'forget_notes', 'load_tools', 'forget_message', 'invite_person', 'set_reminder', 'list_reminders', 'cancel_reminder', 'whats_new', 'read_google_file']);
    expect(request.model).not.toBe('');
    const exec = await memberHarness();
    exec.model.script(text('Full answer.'));
    await exec.send(privateText(TG.amina, 'hello'));
    expect(request.model).toBe(exec.model.requests[0]!.model);
    expect((exec.model.requests[0]!.tools ?? []).length).toBeGreaterThan(0);
  });
});

describe('member knowledge: published pages only', () => {
  const PAGES = [
    knowledgePage({ id: 'page-open', title: 'Hall booking', text: 'The hall is booked by the events team.', publicUrl: 'https://uzsu.notion.site/page-open' }),
    knowledgePage({ id: 'page-closed', title: 'Hall budget', text: 'The hall costs 900 EUR from the board budget.' }),
  ];
  /** The pages loaded and a listing that shows exactly the stored links. */
  const indexed = (): KnowledgeIndex => {
    const built = new KnowledgeIndex();
    built.load(PAGES);
    built.applyListing('DE', PAGES.map((page) => ({ id: page.id, publicUrl: page.publicUrl })));
    return built;
  };
  const lastResults = (h: Harness) => h.model.toolResults(h.model.requests.length - 1).map((block) => ({ content: JSON.parse(block.content as string) as unknown, isError: block.is_error === true }));

  it('searches only the published pages for a member, with the published link, while an exec finds both with workspace links', async () => {
    const h = await memberHarness({}, { notion: true, knowledgeIndex: indexed() });
    h.model.script(tool('search_knowledge', { query: 'hall' }), text('One page.'));
    await h.send(privateText(TG.member, 'what about the hall?'));
    expect(lastResults(h)).toEqual([
      { content: { results: [{ cite: 's1', id: 'page-open', workspace: 'DE', title: 'Hall booking', url: 'https://uzsu.notion.site/page-open', excerpt: PAGES[0]!.text }], saved_facts: [] }, isError: false },
    ]);

    h.model.script(tool('search_knowledge', { query: 'hall' }), text('Two pages.'));
    await h.send(privateText(TG.amina, 'what about the hall?'));
    const exec = lastResults(h)[0]!.content as { results: { id: string; url: string }[] };
    expect(exec.results.map((hit) => [hit.id, hit.url]).sort()).toEqual([
      ['page-closed', 'https://www.notion.so/page-closed'],
      ['page-open', 'https://www.notion.so/page-open'],
    ]);
  });

  it('answers a member read of an unpublished page exactly as a page that does not exist', async () => {
    const h = await memberHarness({}, { notion: true, knowledgeIndex: indexed() });
    h.model.script(
      tools(
        { name: 'get_knowledge_page', input: { id: 'page-closed' } },
        { name: 'get_knowledge_page', input: { id: 'page-missing' } },
        { name: 'get_knowledge_page', input: { id: 'page-open' } },
      ),
      text('Here.'),
    );
    await h.send(privateText(TG.member, 'show me the pages'));
    const [closed, missing, open] = lastResults(h);
    expect(closed).toEqual({ content: { error: 'no knowledge page with that id among those this person may read; call search_knowledge to find pages' }, isError: true });
    expect(closed).toEqual(missing);
    expect(open).toEqual({ content: { cite: 's1', workspace: 'DE', title: 'Hall booking', url: 'https://uzsu.notion.site/page-open', text: PAGES[0]!.text, truncated: false }, isError: false });

    h.model.script(
      tools({ name: 'get_knowledge_page', input: { id: 'page-closed' } }, { name: 'get_knowledge_page', input: { id: 'page-open' } }),
      text('Here.'),
    );
    await h.send(privateText(TG.amina, 'the budget page'));
    expect(lastResults(h)).toEqual([
      { content: { cite: 's1', workspace: 'DE', title: 'Hall budget', url: 'https://www.notion.so/page-closed', text: PAGES[1]!.text, truncated: false }, isError: false },
      { content: { cite: 's2', workspace: 'DE', title: 'Hall booking', url: 'https://www.notion.so/page-open', text: PAGES[0]!.text, truncated: false }, isError: false },
    ]);
  });

  /** Every member path of the runner: a search for the hall, then a read of each page id. */
  async function memberReads(h: Harness) {
    h.model.script(tool('search_knowledge', { query: 'hall' }), text('Searched.'));
    await h.send(privateText(TG.member, 'what about the hall?'));
    const search = lastResults(h);
    h.model.script(
      tools({ name: 'get_knowledge_page', input: { id: 'page-open' } }, { name: 'get_knowledge_page', input: { id: 'page-closed' } }),
      text('Read.'),
    );
    await h.send(privateText(TG.member, 'show me the pages'));
    return { search, reads: lastResults(h) };
  }
  const NOT_FOUND = { content: { error: 'no knowledge page with that id among those this person may read; call search_knowledge to find pages' }, isError: true };

  it('gives a member no page, by search or by id, before the first listing, while an exec reads them all', async () => {
    const built = new KnowledgeIndex();
    built.load(PAGES);
    const h = await memberHarness({}, { notion: true, knowledgeIndex: built });

    expect(await memberReads(h)).toEqual({ search: [{ content: { results: [], saved_facts: [], note: 'Nothing found in the pages this person may read. Say it in those words, never that it does not exist.' }, isError: false }], reads: [NOT_FOUND, NOT_FOUND] });

    h.model.script(tool('search_knowledge', { query: 'hall' }), text('Two pages.'));
    await h.send(privateText(TG.amina, 'what about the hall?'));
    const exec = lastResults(h)[0]!.content as { results: { id: string }[] };
    expect(exec.results.map((hit) => hit.id).sort()).toEqual(['page-closed', 'page-open']);
  });

  it('hides a page from a member, by search and by id, while the listing carries a link the stored row does not', async () => {
    const built = new KnowledgeIndex();
    built.load(PAGES);
    built.applyListing('DE', [
      { id: 'page-open', publicUrl: 'https://uzsu.notion.site/page-open-moved' },
      { id: 'page-closed', publicUrl: null },
    ]);
    // Four member messages: the daily cap is raised above them.
    const h = await memberHarness({ members: { dailyRequests: 10, maxAnswerTokens: 400 } }, { notion: true, knowledgeIndex: built });

    expect(await memberReads(h)).toEqual({ search: [{ content: { results: [], saved_facts: [], note: 'Nothing found in the pages this person may read. Say it in those words, never that it does not exist.' }, isError: false }], reads: [NOT_FOUND, NOT_FOUND] });

    built.load([{ ...PAGES[0]!, publicUrl: 'https://uzsu.notion.site/page-open-moved' }, PAGES[1]!]);
    const { search, reads } = await memberReads(h);
    expect(search).toEqual([
      { content: { results: [{ cite: 's1', id: 'page-open', workspace: 'DE', title: 'Hall booking', url: 'https://uzsu.notion.site/page-open-moved', excerpt: PAGES[0]!.text }], saved_facts: [] }, isError: false },
    ]);
    expect(reads).toEqual([
      { content: { cite: 's1', workspace: 'DE', title: 'Hall booking', url: 'https://uzsu.notion.site/page-open-moved', text: PAGES[0]!.text, truncated: false }, isError: false },
      NOT_FOUND,
    ]);
  });

  it('gives a member the member fact sheet and never the exec one', async () => {
    const h = await memberHarness({}, { knowledge: 'EXEC-SHEET: the board budget is 900 EUR.', memberKnowledge: 'MEMBER-SHEET: UzSU Germany was founded in Berlin.' });
    h.model.script(text('Founded in Berlin.'), text('The budget.'));

    await h.send(privateText(TG.member, 'when was UzSU founded?'));
    await h.send(privateText(TG.amina, 'what is the budget?'));

    const member = JSON.stringify(h.model.requests[0]!.system);
    expect(member).toContain('MEMBER-SHEET: UzSU Germany was founded in Berlin.');
    expect(member).not.toContain('EXEC-SHEET');
    const exec = JSON.stringify(h.model.requests[1]!.system);
    expect(exec).toContain('EXEC-SHEET: the board budget is 900 EUR.');
    expect(exec).not.toContain('MEMBER-SHEET');
  });
});

describe('member daily cap in the bot (invariant 4)', () => {
  it('sends the capped line once over the cap, then stays silent', async () => {
    const h = await memberHarness();
    h.model.repeat(text('ok'));

    for (let i = 0; i < CAP; i += 1) await h.send(privateText(TG.member, `question ${i}`));
    expect(h.tg.textsTo(TG.member.id)).toEqual(Array(CAP).fill('ok'));

    await h.send(privateText(TG.member, 'one more'));
    await h.send(privateText(TG.member, 'and another'));
    await h.send(privateText(TG.member, 'and again'));

    const texts = h.tg.textsTo(TG.member.id);
    expect(texts).toHaveLength(CAP + 1);
    expect(texts.at(-1)).toBe(`🍵 That's your ${CAP} questions for today. Even my doctor asks fewer. Tomorrow, inshallah.`);
    expect(h.model.requests).toHaveLength(CAP);
  });

  it('counts again on the next Berlin day', async () => {
    const h = await memberHarness();
    h.model.repeat(text('ok'));
    for (let i = 0; i < CAP + 1; i += 1) await h.send(privateText(TG.member, `q${i}`));
    expect(h.model.requests).toHaveLength(CAP);

    h.now.value = new Date(h.now.value.getTime() + 24 * 60 * 60 * 1000);
    await h.send(privateText(TG.member, 'a new day'));
    expect(h.model.requests).toHaveLength(CAP + 1);
  });
});

describe('/access (invariant 7)', () => {
  it('answers the owner in private chat', async () => {
    const h = await memberHarness();
    await h.send(privateText(TG.amina, '/access'));
    const texts = h.tg.textsTo(TG.amina.id);
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain(SUMMARY_MARK);
    expect(h.model.requests).toHaveLength(0);
  });

  it('gives a non-owner exec the ordinary assistant and a member the member tier', async () => {
    const h = await memberHarness();
    h.model.script(text('exec says hi'), text('member says hi'));

    await h.send(privateText(TG.bek, '/access'));
    await h.send(privateText(TG.member, '/access'));

    expect(h.tg.textsTo(TG.bek.id)).toEqual(['exec says hi']);
    expect(h.tg.textsTo(TG.member.id)).toEqual(['member says hi']);
    expect(h.model.requests).toHaveLength(2);
  });

  it('never answers in a group, even for the owner', async () => {
    const h = await memberHarness();
    h.model.script(text('no summary here'));

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} /access`));

    expect(h.tg.textsTo(GROUP_ID)).toEqual(['no summary here']);
    expect(h.model.requests).toHaveLength(1);
  });
});

describe('who is answered where', () => {
  it('answers a member in a private chat and on a mention in a configured group', async () => {
    const h = await memberHarness();
    h.model.script(text('private answer'), text('group answer'));

    await h.send(privateText(TG.member, 'hello'));
    await h.send(groupText(TG.member, DE_MEMBERS, `${BOT_MENTION} hello`));

    expect(h.tg.textsTo(TG.member.id)).toEqual(['private answer']);
    expect(h.tg.textsTo(DE_MEMBERS)).toEqual(['group answer']);
  });

  it('stays silent for a group message without a mention', async () => {
    const h = await memberHarness();
    h.model.script(text('should not be sent'));
    await h.send(groupText(TG.member, DE_MEMBERS, 'just chatting'));
    expect(h.tg.textsTo(DE_MEMBERS)).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('sends a user in no group writing in private the greeting and no answer', async () => {
    const h = await memberHarness();
    h.model.script(text('should not be sent'));
    const outsider = user(8555, 'Outsider', 'outsider');

    await h.send(privateText(outsider, 'hello'));

    expect(h.tg.calls.filter((call) => call.method !== 'getChatMember').map((call) => call.method)).toEqual(['sendMessage']);
    expect(h.tg.textsTo(outsider.id).map((sent) => sent.split('\n')[0])).toEqual(["Hey! I don't think we know each other yet."]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('serves an exec in a members group at member level: no Linear tool is reached', async () => {
    const h = await memberHarness();
    h.model.script(tools({ name: 'list_issues', input: {} }), text('member level'));

    await h.send(groupText(TG.bek, DE_MEMBERS, `${BOT_MENTION} what is open?`));

    expect(h.model.toolResults(1)[0]!.content).toBe(REFUSED);
    expect(h.linear.reads).toEqual([]);
    expect(h.model.requests[0]!.max_tokens).toBe(400);
    expect(h.tg.textsTo(DE_MEMBERS)).toEqual(['member level']);
  });
});

describe('in-chat access and officers', () => {
  const toolNames = (h: Harness, index: number): string[] =>
    ((h.model.requests[index]!.tools ?? []) as { name?: string }[]).map((entry) => entry.name ?? '');

  it('answers a non-exec writing in a members-kind group as a member', async () => {
    const h = await createHarness({ register: register() });
    h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
    h.model.script(text('Group member answer.'));

    await h.send(groupText(TG.member, DE_MEMBERS, `${BOT_MENTION} hello`));

    expect(h.tg.textsTo(DE_MEMBERS)).toEqual(['Group member answer.']);
    expect(h.model.requests).toHaveLength(1);
    expect(toolNames(h, 0)).toEqual(['search_knowledge', 'search_chat_memory', 'open_chat_file', 'ask_chat_history', 'summarize_chat', 'list_positions', 'propose_idea', 'load_tools', 'forget_message', 'invite_person', 'set_reminder', 'list_reminders', 'cancel_reminder', 'whats_new', 'read_google_file']);
    expect(h.model.requests[0]!.max_tokens).toBe(400);
    expect(await h.store.memberRequestsUsed(TG.member.id, '2026-11-08')).toBe(1);
  });

  it('answers nothing to a sender in a members-kind group when the membership lookup fails', async () => {
    const h = await createHarness({ register: register() });
    h.tg.failNext('getChatMember', 400, 'Bad Request: user not found');
    h.model.script(text('should not be sent'));

    await h.send(groupText(TG.member, DE_MEMBERS, `${BOT_MENTION} hello`));

    expect(h.tg.calls.filter((call) => call.method === 'getChatMember' && call.failed === true)).toHaveLength(1);
    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.textsTo(DE_MEMBERS)).toEqual([]);
  });

  it('refuses the same sender in a private chat when the membership lookup fails', async () => {
    const h = await createHarness({ register: register() });
    h.tg.failNext('getChatMember', 400, 'Bad Request: user not found');

    await h.send(privateText(TG.member, 'hello'));

    expect(h.tg.callsOf('getChatMember').length).toBeGreaterThan(0);
    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.textsTo(TG.member.id)).toEqual([]);
  });

  it('makes a non-exec writing in an exec-kind group an officer: without a Linear link no Linear tools, a forbidden tool refused, no web search', async () => {
    const h = await memberHarness({}, { webSearchDailyPerUser: 5 });
    h.tg.setStatus(GROUP_ID, TG.member.id, 'member');
    h.model.script(tools({ name: 'list_teams', input: {} }, { name: 'create_poll', input: { question: 'Tea?', options: ['Yes', 'No'] } }), text('No Linear.'));

    await h.send(groupText(TG.member, GROUP_ID, `${BOT_MENTION} what teams are there?`));

    expect(toolNames(h, 0)).toEqual(['search_knowledge', 'search_chat_memory', 'open_chat_file', 'ask_chat_history', 'summarize_chat', 'list_positions', 'propose_idea', 'load_tools', 'forget_message', 'invite_person', 'set_reminder', 'list_reminders', 'cancel_reminder', 'whats_new', 'read_google_file']);
    expect((h.model.requests[0]!.tools ?? []).some((entry) => (entry as { type?: string }).type === 'web_search_20250305')).toBe(false);
    expect(JSON.stringify(h.model.requests[0]!.system)).toContain('you can tell the person who looks after it');
    const results = h.model.toolResults(1);
    expect(results[0]).toMatchObject({ is_error: true, content: '{"error":"This person\'s Linear account is not connected yet, so you cannot read Linear for them. Say so in one sentence and that you can tell the person who looks after it; when they agree, call propose_idea with kind report. Nothing was read or changed."}' });
    expect(results[1]).toMatchObject({ is_error: true, content: JSON.stringify({ error: OFFICER_TOOL_REFUSAL }) });
    expect(h.linear.reads).toEqual([]);
    expect(h.linear.mutations).toEqual([]);
    expect(h.tg.textsTo(GROUP_ID)).toEqual(['No Linear.']);
    expect(h.model.requests[0]!.max_tokens).toBe(400);
    expect(await h.store.memberRequestsUsed(TG.member.id, '2026-11-08')).toBe(1);
  });

  it('offers a plain member in a members-kind group no Linear tools', async () => {
    const h = await createHarness({ register: register() });
    h.model.script(text('Member answer.'));
    h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');

    await h.send(groupText(TG.member, DE_MEMBERS, `${BOT_MENTION} hello`));

    const names = toolNames(h, 0);
    expect(names).not.toEqual(expect.arrayContaining(['list_issues']));
    expect(names).not.toContain('get_issue');
    expect(names).not.toContain('list_teams');
    expect(names).not.toContain('list_people');
    expect(names).toEqual(['search_knowledge', 'search_chat_memory', 'open_chat_file', 'ask_chat_history', 'summarize_chat', 'list_positions', 'propose_idea', 'load_tools', 'forget_message', 'invite_person', 'set_reminder', 'list_reminders', 'cancel_reminder', 'whats_new', 'read_google_file']);
  });

  it('answers nothing for a message in a chat the register does not list', async () => {
    const h = await memberHarness();
    const NOT_ALLOWED = -1001000000999;
    h.model.script(text('should not be sent'));

    await h.send(groupText(TG.member, NOT_ALLOWED, `${BOT_MENTION} hello`));

    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.textsTo(NOT_ALLOWED)).toEqual([]);
  });
});
