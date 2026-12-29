import type Anthropic from '@anthropic-ai/sdk';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { KnowledgeIndex } from '../../src/knowledge/index';
import { NOTION_PROMPT } from '../../src/model/prompt';
import { TOOLS } from '../../src/tools/definitions';
import { createHarness, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { knowledgePage } from '../helpers/fakeNotion';
import { text, tool } from '../helpers/fakeModel';
import { privateText } from '../helpers/telegram';

const PAGES = [
  knowledgePage({
    id: 'page-hall',
    title: 'Hall booking',
    text: 'The winter meetup hall is booked by Bek. Ask him before choosing a date.',
  }),
  knowledgePage({
    id: 'page-long',
    title: 'Long page',
    text: 'x'.repeat(7000),
  }),
];

function index(): KnowledgeIndex {
  const built = new KnowledgeIndex();
  built.load(PAGES);
  return built;
}

let h: Harness;
beforeEach(async () => {
  h = await createHarness({ notion: true, knowledgeIndex: index() });
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

function result(requestIndex: number, n = 0): { content: unknown; isError?: boolean } {
  const block = h.model.toolResults(requestIndex)[n]!;
  return { content: JSON.parse(block.content as string), isError: block.is_error };
}

describe('search_knowledge', () => {
  it('returns the matching pages with id, title, url and an excerpt', async () => {
    h.model.script(tool('search_knowledge', { query: 'hall' }), text('Bek books the hall.'));

    await h.send(privateText(TG.amina, 'who books the hall?'));

    expect(result(1)).toEqual({
      content: {
        results: [
          {
            cite: 's1',
            id: 'page-hall',
            workspace: 'DE',
            title: 'Hall booking',
            url: 'https://www.notion.so/page-hall',
            excerpt: PAGES[0]!.text,
          },
        ],
        saved_facts: [],
      },
      isError: undefined,
    });
  });

  it('returns an empty list when nothing matches', async () => {
    h.model.script(tool('search_knowledge', { query: 'zebra' }), text('Nothing in the pages.'));

    await h.send(privateText(TG.amina, 'tell me about zebras'));

    expect(result(1).content).toEqual({ results: [], saved_facts: [], note: 'Nothing found in the pages this person may read. Say it in those words, never that it does not exist.' });
  });

  it('turns invalid input into an is_error result', async () => {
    h.model.script(tool('search_knowledge', { query: 'a' }), text('My mistake.'));

    await h.send(privateText(TG.amina, 'search'));

    const outcome = result(1);
    expect(outcome.isError).toBe(true);
    expect(outcome.content).toEqual({ error: 'invalid input: query must be at least 2 characters' });
  });
});

describe('get_knowledge_page', () => {
  it('returns the page text with its link', async () => {
    h.model.script(tool('get_knowledge_page', { id: 'page-hall' }), text('Here it is.'));

    await h.send(privateText(TG.amina, 'the hall page please'));

    expect(result(1).content).toEqual({
      cite: 's1',
      workspace: 'DE',
      title: 'Hall booking',
      url: 'https://www.notion.so/page-hall',
      text: PAGES[0]!.text,
      truncated: false,
    });
  });

  it('cuts the text to 6000 characters and says it is truncated', async () => {
    h.model.script(tool('get_knowledge_page', { id: 'page-long' }), text('Long one.'));

    await h.send(privateText(TG.amina, 'the long page'));

    const content = result(1).content as { text: string; truncated: boolean };
    expect(content.text).toHaveLength(6000);
    expect(content.truncated).toBe(true);
  });

  it('rejects an id that is not stored', async () => {
    h.model.script(tool('get_knowledge_page', { id: 'page-missing' }), text('Not found.'));

    await h.send(privateText(TG.amina, 'a page that does not exist'));

    expect(result(1).isError).toBe(true);
  });
});

describe('the tool list', () => {
  it('offers the knowledge tools when Notion is configured, with their prompt paragraph', async () => {
    h.model.repeat(text('ok'));

    await h.send(privateText(TG.amina, 'hello'));

    const request = h.model.requests[0]!;
    const offered = ((request.tools ?? []) as Anthropic.Tool[]).map((entry) => entry.name);
    expect([...offered].sort()).toEqual([...TOOLS.map((entry) => entry.name), 'load_tools', 'search_knowledge', 'get_knowledge_page', 'search_chat_memory', 'open_chat_file', 'ask_chat_history', 'summarize_chat', 'forget_message', 'save_to_knowledge', 'find_people', 'list_positions', 'invite_person', 'change_invite', 'person_left', 'who_left', 'mention_people', 'update_person', 'notion_create_page', 'notion_append', 'notion_remove_text', 'notion_change_text', 'notion_update_property', 'create_poll', 'close_poll', 'poll_results', 'poll_non_voters', 'pin_message', 'unpin_message', 'set_reminder', 'list_reminders', 'cancel_reminder', 'set_routine', 'list_routines', 'stop_routine', 'ask_people', 'list_questions', 'change_question', 'remind_about_task', 'propose_idea', 'remember', 'forget_notes', 'whats_new', 'read_google_file'].sort());
    expect(((request.system ?? []) as { text?: string }[]).map((block) => block.text ?? '').join('\n\n')).toContain(NOTION_PROMPT);
  });

  it('offers only the saved-fact search_knowledge when Notion is not configured', async () => {
    const plain = await createHarness();
    plain.model.repeat(text('ok'));

    await plain.send(privateText(TG.amina, 'hello'));

    const names = ((plain.model.requests[0]!.tools ?? []) as Anthropic.Tool[]).map((entry) => entry.name);
    expect(names.filter((name) => name === 'search_knowledge')).toHaveLength(1);
    expect(names).not.toContain('get_knowledge_page');
    expect(((plain.model.requests[0]!.system ?? []) as { text?: string }[]).map((block) => block.text ?? '').join('\n\n')).not.toContain(NOTION_PROMPT);
  });
});
