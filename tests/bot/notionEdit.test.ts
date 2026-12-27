import type Anthropic from '@anthropic-ai/sdk';
import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { KnowledgeIndex } from '../../src/knowledge/index';
import { NOTION_EDIT_PROMPT } from '../../src/model/prompt';
import { NotionError, NotionPartialWriteError, type NotionBlockNode } from '../../src/notion/types';
import { memberToolList } from '../../src/tools/definitions';
import { MEMBER_TOOL_REFUSAL } from '../../src/tools/runner';
import { FakeNotion, knowledgePage, notionPage } from '../helpers/fakeNotion';
import { chatLine, contextOf, turnContent } from '../helpers/context';
import { text, tool, tools } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { ask as askApp, post, signed, startChatServer } from '../helpers/chatWeb';
import { register } from '../helpers/webConversations';
import { privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DO_IT = '✅ Do it';
const NO_EMAIL = 'Notion pages are public by link, so emails stay out of Notion. Leave the email address out and ask again.';
const SECRET = 'zebra-marker-7731';

const rt = (content: string) => [{ type: 'text', text: { content } }];
const paragraph = (content: string) => ({ object: 'block', type: 'paragraph', paragraph: { rich_text: rt(content) } });

const PAGES = [
  knowledgePage({ id: 'page-de', title: 'Spring event', text: 'The spring event is on 20 March.' }),
  knowledgePage({ id: 'row-de', title: 'Poster', text: 'Poster row.' }),
  knowledgePage({ id: 'page-uk', workspace: 'UK', title: 'UK onboarding', text: 'UK onboarding steps.' }),
];

interface World {
  h: Harness;
  de: FakeNotion;
  uk: FakeNotion;
  index: KnowledgeIndex;
}

/** The two workspaces with their pages in the index and the store; the DE row Poster has one property of every kind. */
async function world(options: { sources?: ('DE' | 'UK')[]; register?: AccessRegister } = {}): Promise<World> {
  const de = new FakeNotion();
  const uk = new FakeNotion();
  de.pages = [notionPage('page-de', '2026-11-01T10:00:00.000Z', 'Spring event'), notionPage('row-de', '2026-11-01T10:00:00.000Z', 'Poster')];
  de.texts.set('page-de', 'The spring event is on 20 March.\nVenue: Hall B');
  de.texts.set('row-de', 'Poster row.');
  uk.pages = [{ ...notionPage('page-uk', '2026-11-01T10:00:00.000Z', 'UK onboarding') }];
  uk.texts.set('page-uk', 'UK onboarding steps.\nNew line');
  de.properties.set('row-de', [
    { name: 'Name', type: 'title', current: 'Poster', options: [] },
    { name: 'Status', type: 'status', current: 'Doing', options: ['Todo', 'Doing', 'Done'] },
    { name: 'Area', type: 'select', current: null, options: ['Events', 'Media'] },
    { name: 'Due', type: 'date', current: '2026-12-01', options: [] },
    { name: 'Approved', type: 'checkbox', current: 'unchecked', options: [] },
    { name: 'Budget', type: 'number', current: '250', options: [] },
    { name: 'Notes', type: 'rich_text', current: 'Draft', options: [] },
    { name: 'Owner', type: 'relation', current: null, options: [] },
  ]);
  const index = new KnowledgeIndex(['DE', 'UK']);
  index.load(PAGES);
  const wanted = options.sources ?? ['DE', 'UK'];
  const notionSources = [
    ...(wanted.includes('DE') ? [{ workspace: 'DE' as const, notion: de }] : []),
    ...(wanted.includes('UK') ? [{ workspace: 'UK' as const, notion: uk }] : []),
  ];
  const h = await createHarness({ notion: true, knowledgeIndex: index, notionSources, ...(options.register ? { register: options.register } : {}) });
  for (const page of PAGES) await h.rawStore.upsertKnowledgePage(page);
  return { h, de, uk, index };
}

/** Amina asks in a private chat and the model calls one tool; returns that tool's result. */
async function ask(h: Harness, name: string, input: unknown) {
  h.model.script(tool(name, input), text('Nothing to add.'));
  await h.send(privateText(TG.amina, 'please change Notion'));
  return h.model.toolResults(h.model.requests.length - 1)[0]!;
}

const errorOf = (result: { content?: unknown }): string => (JSON.parse(result.content as string) as { error: string }).error;
const lastCard = (h: Harness) => h.tg.cardsIn(TG.amina.id).at(-1)!;
const logLines = (h: Harness, event: string) => h.logs.map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => line.event === event);

describe('notion_create_page', () => {
  it('posts a card with the exact text, writes nothing before the press, then writes the exact blocks once', async () => {
    const { h, de, uk } = await world();
    de.createdPage = { id: 'created-page', url: 'https://www.notion.so/created-page' };

    const result = await ask(h, 'notion_create_page', { parent: 'page-de', title: 'Sponsor checklist', text: '# Agenda\n- Venue\n[ ] Book hall\n\nClosing words.' });

    expect(JSON.parse(result.content as string)).toEqual({ status: 'awaiting_confirmation' });
    const card = lastCard(h);
    expect(card.text).toBe('Create a Notion page\n\nSponsor checklist\nIn Spring event · DE\n# Agenda\n- Venue\n[ ] Book hall\n\nClosing words.');
    expect(card.html).toContain('<a href="https://www.notion.so/page-de">Spring event</a>');
    expect(card.buttons.map((b) => b.text)).toEqual([DO_IT, 'Cancel']);
    expect(de.writes).toEqual([]);
    expect(uk.writes).toEqual([]);

    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toEqual([
      {
        kind: 'create',
        parentId: 'page-de',
        title: 'Sponsor checklist',
        blocks: [
          { object: 'block', type: 'heading_1', heading_1: { rich_text: rt('Agenda') } },
          { object: 'block', type: 'bulleted_list_item', bulleted_list_item: { rich_text: rt('Venue') } },
          { object: 'block', type: 'to_do', to_do: { rich_text: rt('Book hall'), checked: false } },
          paragraph('Closing words.'),
        ],
      },
    ]);
    expect(uk.writes).toEqual([]);
    expect(h.tg.message(card.chatId, card.messageId).text).toBe('Created Notion page "Sponsor checklist".');
    expect(h.tg.message(card.chatId, card.messageId).buttons).toEqual([{ text: 'Open page', url: 'https://www.notion.so/created-page' }]);
  });

  it('creates a page with no body from a card that shows no text', async () => {
    const { h, de } = await world();

    await ask(h, 'notion_create_page', { parent: 'page-de', title: 'Empty page' });

    const card = lastCard(h);
    expect(card.text).toBe('Create a Notion page\n\nEmpty page\nIn Spring event · DE');
    await h.press(TG.amina, card, DO_IT);
    expect(de.writes).toEqual([{ kind: 'create', parentId: 'page-de', title: 'Empty page', blocks: [] }]);
  });

  it('writes once on a double press', async () => {
    const { h, de } = await world();
    await ask(h, 'notion_create_page', { parent: 'page-de', title: 'Once', text: 'Body' });
    const card = lastCard(h);

    await h.press(TG.amina, card, DO_IT);
    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toHaveLength(1);
  });

  it('writes nothing when the card is cancelled', async () => {
    const { h, de } = await world();
    await ask(h, 'notion_create_page', { parent: 'page-de', title: 'Never', text: 'Body' });

    await h.press(TG.amina, lastCard(h), 'Cancel');

    expect(de.writes).toEqual([]);
  });

  it('creates below a UK page with the UK client only', async () => {
    const { h, de, uk } = await world();
    await ask(h, 'notion_create_page', { parent: 'page-uk', title: 'UK checklist', text: 'Body' });
    const card = lastCard(h);
    expect(card.text).toBe('Create a Notion page\n\nUK checklist\nIn UK onboarding · UK\nBody');

    await h.press(TG.amina, card, DO_IT);

    expect(uk.writes).toEqual([{ kind: 'create', parentId: 'page-uk', title: 'UK checklist', blocks: [paragraph('Body')] }]);
    expect(de.writes).toEqual([]);
  });
});

describe('notion_append', () => {
  it('posts a card, writes nothing before the press, then appends the exact blocks once', async () => {
    const { h, de, uk } = await world();

    const result = await ask(h, 'notion_append', { page: 'page-de', text: '## Decisions\n1. Book Hall B\nPlain note' });

    expect(JSON.parse(result.content as string)).toEqual({ status: 'awaiting_confirmation' });
    const card = lastCard(h);
    expect(card.text).toBe('Add to a Notion page\n\nSpring event\nDE\n## Decisions\n1. Book Hall B\nPlain note');
    expect(card.html).toContain('<a href="https://www.notion.so/page-de">Spring event</a>');
    expect(de.writes).toEqual([]);

    await h.press(TG.amina, card, DO_IT);
    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toEqual([
      {
        kind: 'append',
        pageId: 'page-de',
        blocks: [
          { object: 'block', type: 'heading_2', heading_2: { rich_text: rt('Decisions') } },
          { object: 'block', type: 'numbered_list_item', numbered_list_item: { rich_text: rt('Book Hall B') } },
          paragraph('Plain note'),
        ],
      },
    ]);
    expect(uk.writes).toEqual([]);
  });

  it('gives the next question the line the card added to a long page', async () => {
    const { h, de } = await world();
    await ask(h, 'notion_append', { page: 'page-de', text: 'Bring paper cups.' });
    // What Notion returns for the page once the line is in it.
    de.texts.set('page-de', `The spring event is on 20 March. Order food for the sign-ups.\n${'Two people stand at the door.\n'.repeat(30)}Bring paper cups.`);
    await h.press(TG.amina, lastCard(h), DO_IT);

    h.model.script(text('ok'));
    await h.send(privateText(TG.amina, 'what food for the spring event sign-ups, and cups?'));
    const looked = JSON.parse((turnContent(h.model.requests.at(-1)!) as { type: string; text?: string }[])
      .find((block) => block.text?.startsWith('UzSU pages that may answer'))!.text!.split('\n').at(-1)!) as { results: { excerpt: string }[] };
    expect(looked.results[0]!.excerpt.endsWith('\n…\nBring paper cups.')).toBe(true);
  });

  it('tells the next question that the pressed card ran and what it added', async () => {
    const { h } = await world();
    await ask(h, 'notion_append', { page: 'page-de', text: 'Bring water.' });
    const card = lastCard(h);
    await h.press(TG.amina, card, DO_IT);
    expect(h.tg.message(card.chatId, card.messageId).text).toBe('Added text to Notion page "Spring event".');

    h.model.script(text('ok'));
    await h.send(privateText(TG.amina, 'is it on the page now?'));
    expect(contextOf(h.model.requests.at(-1)!).recent.join('\n')).toContain(`${chatLine('RaisBobo (bot)', '[card, done] Added text to Notion page "Spring event".')}\n  The text added: Bring water.`);
  });

  it('appends to a UK page with the UK client only', async () => {
    const { h, de, uk } = await world();
    await ask(h, 'notion_append', { page: 'page-uk', text: 'Welcome pack sent.' });
    const card = lastCard(h);
    expect(card.text).toBe('Add to a Notion page\n\nUK onboarding\nUK\nWelcome pack sent.');

    await h.press(TG.amina, card, DO_IT);

    expect(uk.writes).toEqual([{ kind: 'append', pageId: 'page-uk', blocks: [paragraph('Welcome pack sent.')] }]);
    expect(de.writes).toEqual([]);
  });

  it('accepts the page as a Notion link carrying its id', async () => {
    const id = '01234567-89ab-cdef-0123-456789abcdef';
    const de = new FakeNotion();
    const index = new KnowledgeIndex(['DE']);
    index.load([knowledgePage({ id, title: 'Linked page' })]);
    const h = await createHarness({ notion: true, knowledgeIndex: index, notionSources: [{ workspace: 'DE', notion: de }] });

    await ask(h, 'notion_append', { page: 'https://www.notion.so/Linked-page-0123456789abcdef0123456789abcdef', text: 'Via link.' });
    const card = lastCard(h);
    expect(card.text).toBe('Add to a Notion page\n\nLinked page\nDE\nVia link.');
    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toEqual([{ kind: 'append', pageId: id, blocks: [paragraph('Via link.')] }]);
  });
});

describe('notion_update_property', () => {
  it('posts a card with the current value, writes nothing before the press, then writes the exact body once', async () => {
    const { h, de } = await world();

    const result = await ask(h, 'notion_update_property', { page: 'row-de', property: 'status', value: 'done' });

    expect(JSON.parse(result.content as string)).toEqual({ status: 'awaiting_confirmation' });
    const card = lastCard(h);
    expect(card.text).toBe('Change a Notion page property\n\nPoster\nDE\nStatus: "Doing" → "Done"');
    expect(de.writes).toEqual([]);

    await h.press(TG.amina, card, DO_IT);
    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toEqual([{ kind: 'update', pageId: 'row-de', properties: { Status: { status: { name: 'Done' } } } }]);
  });

  it.each([
    ['title', { property: 'Name', value: 'Poster v2' }, 'Name: "Poster" → "Poster v2"', { Name: { title: rt('Poster v2') } }],
    ['rich_text', { property: 'Notes', value: 'Final copy' }, 'Notes: "Draft" → "Final copy"', { Notes: { rich_text: rt('Final copy') } }],
    ['select', { property: 'Area', value: 'media' }, 'Area: (empty) → "Media"', { Area: { select: { name: 'Media' } } }],
    ['status', { property: 'Status', value: 'Todo' }, 'Status: "Doing" → "Todo"', { Status: { status: { name: 'Todo' } } }],
    ['date', { property: 'Due', value: '2026-12-24' }, 'Due: "2026-12-01" → "2026-12-24"', { Due: { date: { start: '2026-12-24' } } }],
    ['checkbox', { property: 'Approved', value: true }, 'Approved: "unchecked" → "checked"', { Approved: { checkbox: true } }],
    ['number', { property: 'Budget', value: 300 }, 'Budget: "250" → "300"', { Budget: { number: 300 } }],
  ])('changes a %s property with the exact request body', async (_type, input, line, body) => {
    const { h, de } = await world();

    await ask(h, 'notion_update_property', { page: 'row-de', ...input });
    const card = lastCard(h);
    expect(card.text).toBe(`Change a Notion page property\n\nPoster\nDE\n${line}`);
    expect(de.writes).toEqual([]);
    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toEqual([{ kind: 'update', pageId: 'row-de', properties: body }]);
  });
});

describe('refusals at proposal time', () => {
  async function refused(name: string, input: unknown, expected: string): Promise<void> {
    const { h, de, uk } = await world();
    const result = await ask(h, name, input);
    expect(result.is_error).toBe(true);
    expect(errorOf(result)).toBe(expected);
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(de.writes).toEqual([]);
    expect(uk.writes).toEqual([]);
  }

  it('refuses an unknown page for every tool', async () => {
    const message = 'No indexed Notion page with that id. Call search_knowledge to find the page. Nothing was proposed.';
    await refused('notion_create_page', { parent: 'page-missing', title: 'T' }, message);
    await refused('notion_append', { page: 'page-missing', text: 'Body' }, message);
    await refused('notion_remove_text', { page: 'page-missing', lines: ['Body'] }, message);
    await refused('notion_change_text', { page: 'page-missing', old: 'Body', new: 'Text' }, message);
    await refused('notion_update_property', { page: 'page-missing', property: 'Status', value: 'Done' }, message);
  });

  it('refuses an email in the title, the text and the value, whatever the page', async () => {
    await refused('notion_create_page', { parent: 'page-de', title: 'Mail malika@example.com' }, NO_EMAIL);
    await refused('notion_create_page', { parent: 'page-de', title: 'Fine', text: 'Write to malika@example.com' }, NO_EMAIL);
    await refused('notion_append', { page: 'page-de', text: 'Ask a.b+c@sub.example.co.uk' }, NO_EMAIL);
    await refused('notion_update_property', { page: 'row-de', property: 'Notes', value: 'by malika@example.com' }, NO_EMAIL);
  });

  it('logs a refusal with the reason and never the text', async () => {
    const { h } = await world();
    await ask(h, 'notion_append', { page: 'page-de', text: `${SECRET} malika@example.com` });

    expect(logLines(h, 'notion_write_refused')).toMatchObject([{ kind: 'notion_append', reason: 'email' }]);
    expect(h.logs.join('')).not.toContain(SECRET);
  });

  it('refuses a property of a type that cannot be changed', async () => {
    await refused('notion_update_property', { page: 'row-de', property: 'Owner', value: 'Amina' }, 'The property "Owner" is of type relation, which cannot be changed here. Supported: title, rich_text, select, status, date, checkbox, number.');
  });

  it('refuses an unknown property and lists the ones the page has', async () => {
    await refused('notion_update_property', { page: 'row-de', property: 'Nope', value: 'x' }, 'The page has no property "Nope". Its properties: Name, Status, Area, Due, Approved, Budget, Notes, Owner.');
  });

  it('refuses a select or status option the database does not have', async () => {
    await refused('notion_update_property', { page: 'row-de', property: 'Status', value: 'Blocked' }, '"Status" has no option "Blocked". Its options: Todo, Doing, Done.');
    await refused('notion_update_property', { page: 'row-de', property: 'Area', value: 'Sports' }, '"Area" has no option "Sports". Its options: Events, Media.');
  });

  it('refuses a date that is not a real YYYY-MM-DD calendar date', async () => {
    const message = '"Due" is a date: write it as YYYY-MM-DD, a real calendar date.';
    await refused('notion_update_property', { page: 'row-de', property: 'Due', value: '2026-02-30' }, message);
    await refused('notion_update_property', { page: 'row-de', property: 'Due', value: '24 December' }, message);
  });

  it('refuses a checkbox value that is not true or false and a number that is not a number', async () => {
    await refused('notion_update_property', { page: 'row-de', property: 'Approved', value: 'yes' }, '"Approved" is a checkbox: the value must be true or false.');
    await refused('notion_update_property', { page: 'row-de', property: 'Budget', value: 'ten' }, '"Budget" is a number: the value must be a finite number.');
    await refused('notion_update_property', { page: 'row-de', property: 'Name', value: true }, '"Name" needs a non-empty text value.');
  });

  it('refuses a change that would change nothing', async () => {
    await refused('notion_update_property', { page: 'row-de', property: 'Status', value: 'doing' }, 'Nothing would change: "Status" already holds that value.');
    await refused('notion_update_property', { page: 'row-de', property: 'Budget', value: 250 }, 'Nothing would change: "Budget" already holds that value.');
    await refused('notion_update_property', { page: 'row-de', property: 'Approved', value: false }, 'Nothing would change: "Approved" already holds that value.');
  });

  it('refuses text over 3000 characters and a value over 2000, and accepts exactly 3000', async () => {
    const over = 'invalid input: text must be at most 3000 characters';
    await refused('notion_create_page', { parent: 'page-de', title: 'T', text: 'a'.repeat(3001) }, over);
    await refused('notion_append', { page: 'page-de', text: 'a'.repeat(3001) }, over);
    await refused('notion_update_property', { page: 'row-de', property: 'Notes', value: 'a'.repeat(2001) }, 'invalid input: value must be at most 2000 characters');

    const { h } = await world();
    const result = await ask(h, 'notion_append', { page: 'page-de', text: 'a'.repeat(3000) });
    expect(JSON.parse(result.content as string)).toEqual({ status: 'awaiting_confirmation' });
  });

  it('refuses a page whose workspace has no Notion source', async () => {
    const { h, de, uk } = await world({ sources: ['DE'] });

    const result = await ask(h, 'notion_append', { page: 'page-uk', text: 'Body' });

    expect(result.is_error).toBe(true);
    expect(errorOf(result)).toBe('Notion editing is not set up for the UK workspace. Nothing was proposed.');
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(de.writes).toEqual([]);
    expect(uk.writes).toEqual([]);
  });

  it('refuses with a plain error when Notion cannot be read for the property check', async () => {
    const { h, de } = await world();
    de.readErrors.set('row-de', new NotionError('Notion answered HTTP 403', 403, 'restricted_resource'));

    const result = await ask(h, 'notion_update_property', { page: 'row-de', property: 'Status', value: 'Done' });

    expect(result.is_error).toBe(true);
    expect(errorOf(result)).toBe('Notion could not be read (HTTP 403), so nothing was proposed. Tell the person to try again later.');
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(de.writes).toEqual([]);
  });
});

describe('member tier', () => {
  const DE_MEMBERS = -1001000000400;
  const register: AccessRegister = {
    on: true,
    groups: [
      { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
      { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
    ],
    exec: [TG.amina.id, TG.bek.id],
    brief: [],
    mail: new Map(),
    owner: TG.amina.id,
    members: { dailyRequests: 3, maxAnswerTokens: 400 },
  };

  it('offers a member none of the tools nor the editing prompt, and refuses a call', async () => {
    const { h, de, uk } = await world({ register });
    h.tg.setStatus(GROUP_ID, TG.member.id, 'left');
    h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
    h.model.script(
      tools(
        { name: 'notion_create_page', input: { parent: 'page-de', title: 'T' } },
        { name: 'notion_append', input: { page: 'page-de', text: 'Body' } },
        { name: 'notion_remove_text', input: { page: 'page-de', lines: ['Venue: Hall B'] } },
      ),
      tools(
        { name: 'notion_change_text', input: { page: 'page-de', old: 'Hall B', new: 'Hall C' } },
        { name: 'notion_update_property', input: { page: 'row-de', property: 'Status', value: 'Done' } },
      ),
      text('No.'),
    );

    await h.send(privateText(TG.member, 'add this to the Notion page'));

    expect(JSON.stringify(h.model.requests[0]!)).not.toContain('Notion editing');
    const refusal = JSON.stringify({ error: MEMBER_TOOL_REFUSAL });
    expect(h.model.toolResults(1).map((r) => r.content)).toEqual([refusal, refusal, refusal]);
    expect(h.model.toolResults(2).map((r) => r.content)).toEqual([refusal, refusal]);
    const offered = ((h.model.requests[0]!.tools ?? []) as Anthropic.Tool[]).map((entry) => entry.name);
    expect(offered.filter((name) => name.startsWith('notion_'))).toEqual([]);
    expect(memberToolList({ knowledge: true }).map((t) => t.name).filter((name) => name.startsWith('notion_'))).toEqual([]);
    expect(h.tg.cardsIn(TG.member.id)).toEqual([]);
    expect(de.writes).toEqual([]);
    expect(uk.writes).toEqual([]);
  });

  it('offers an exec the five tools and the editing prompt', async () => {
    const { h } = await world();
    h.model.repeat(text('ok'));

    await h.send(privateText(TG.amina, 'add this to the Notion page'));

    const offered = ((h.model.requests[0]!.tools ?? []) as Anthropic.Tool[]).map((entry) => entry.name);
    expect(offered.filter((name) => name.startsWith('notion_'))).toEqual(['notion_create_page', 'notion_append', 'notion_remove_text', 'notion_change_text', 'notion_update_property']);
    expect(JSON.stringify(h.model.requests[0]!.messages)).toContain(JSON.stringify(NOTION_EDIT_PROMPT).slice(1, -1));
  });
});

describe('who may press', () => {
  it('writes nothing for a non-exec, another exec or a revoked exec, and still writes once for the asker', async () => {
    const { h, de } = await world();
    await ask(h, 'notion_append', { page: 'page-de', text: 'Body' });
    const card = lastCard(h);

    await h.press(TG.stranger, card, DO_IT);
    expect(de.writes).toEqual([]);
    await h.press(TG.member, card, DO_IT);
    expect(de.writes).toEqual([]);
    await h.press(TG.bek, card, DO_IT);
    expect(de.writes).toEqual([]);

    await h.press(TG.amina, card, DO_IT);
    expect(de.writes).toHaveLength(1);
  });

  it('writes nothing when the asker has lost exec access before the press', async () => {
    const { h, de } = await world();
    await ask(h, 'notion_update_property', { page: 'row-de', property: 'Status', value: 'Done' });
    const card = lastCard(h);

    h.revoke(TG.amina);
    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toEqual([]);
    expect(await h.actionLog()).toEqual([]);
  });
});

describe('a Notion refusal on the press', () => {
  it('ends the card as failed, writes nothing, logs the outcome and does not crash', async () => {
    const { h, de } = await world();
    de.writeErrors.set('page-de', new NotionError('Notion answered HTTP 403', 403, 'restricted_resource'));
    await ask(h, 'notion_append', { page: 'page-de', text: `Body ${SECRET}` });
    const card = lastCard(h);

    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toEqual([]);
    expect(h.tg.message(card.chatId, card.messageId).text).toBe('Spring event: ⚠️ Notion did not confirm. Check the page before retrying.');
    expect(h.tg.message(card.chatId, card.messageId).buttons).toEqual([]);
    expect(logLines(h, 'notion_write')).toMatchObject([{ kind: 'notion_append', pageId: 'page-de', outcome: 'failed' }]);
    expect(await h.actionLog()).toEqual([{ telegramUserId: TG.amina.id, kind: 'notion_append', linearIdentifier: null, outcome: 'failed' }]);
    expect(h.logs.join('')).not.toContain(SECRET);
  });

  it('ends the card as failed on a 404 for a new page', async () => {
    const { h, de } = await world();
    de.writeErrors.set('page-de', new NotionError('Notion answered HTTP 404', 404, 'object_not_found'));
    await ask(h, 'notion_create_page', { parent: 'page-de', title: 'Lost' });
    const card = lastCard(h);

    await h.press(TG.amina, card, DO_IT);

    expect(h.tg.message(card.chatId, card.messageId).text).toBe('Lost: ⚠️ Notion did not confirm. Check the page before retrying.');
    expect(h.tg.message(card.chatId, card.messageId).buttons).toEqual([]);
  });
});

describe('after a write', () => {
  it('shows the new text in the stored page and in the index after an append', async () => {
    const { h, de, index } = await world();
    de.pages = [notionPage('page-de', '2026-12-02T09:00:00.000Z', 'Spring event renamed')];
    de.texts.set('page-de', 'The spring event is on 20 March.\nVenue: Hall B');
    await ask(h, 'notion_append', { page: 'page-de', text: 'Venue: Hall B' });

    await h.press(TG.amina, lastCard(h), DO_IT);

    const stored = (await h.rawStore.listKnowledgePages()).find((page) => page.id === 'page-de')!;
    expect(stored).toMatchObject({ workspace: 'DE', title: 'Spring event renamed', url: 'https://www.notion.so/page-de', text: 'The spring event is on 20 March.\nVenue: Hall B' });
    expect(stored.editedAt).toEqual(new Date('2026-12-02T09:00:00.000Z'));
    expect(index.page('page-de', 'all')).toMatchObject({ title: 'Spring event renamed', text: 'The spring event is on 20 March.\nVenue: Hall B' });
    expect(index.search('Hall B', 'all').map((hit) => hit.id)).toContain('page-de');
  });

  it('refreshes a UK page with the UK client', async () => {
    const { h, de, uk, index } = await world();
    await ask(h, 'notion_append', { page: 'page-uk', text: 'New line' });

    await h.press(TG.amina, lastCard(h), DO_IT);

    expect(uk.pageReads).toEqual(['page-uk']);
    expect(de.pageReads).toEqual([]);
    expect(index.page('page-uk', 'all')).toMatchObject({ workspace: 'UK', text: 'UK onboarding steps.\nNew line' });
  });

  it('adds a created page to the store and the index in its workspace', async () => {
    const { h, de, index } = await world();
    de.createdPage = { id: 'created-page', url: 'https://www.notion.so/created-page' };
    de.unlisted.set('created-page', notionPage('created-page', '2026-12-02T09:00:00.000Z', 'Sponsor checklist'));
    de.texts.set('created-page', 'Intro');
    await ask(h, 'notion_create_page', { parent: 'page-de', title: 'Sponsor checklist', text: 'Intro' });

    await h.press(TG.amina, lastCard(h), DO_IT);

    const stored = (await h.rawStore.listKnowledgePages()).find((page) => page.id === 'created-page')!;
    expect(stored).toMatchObject({ workspace: 'DE', title: 'Sponsor checklist', text: 'Intro', url: 'https://www.notion.so/created-page' });
    expect(index.page('created-page', 'all')).toMatchObject({ title: 'Sponsor checklist', text: 'Intro' });
    expect(logLines(h, 'notion_write')).toMatchObject([{ kind: 'notion_create_page', pageId: 'created-page', outcome: 'done' }]);
  });

  it('shows a question the line that was just added at the end of a long page', async () => {
    const { h, uk } = await world();
    const handbook = `Every UK event has a lead.\n${'Book the room and tell the team. '.repeat(60)}`;
    uk.texts.set('page-uk', `${handbook}\nThree days before: order water`);
    await ask(h, 'notion_append', { page: 'page-uk', text: 'Three days before: order water' });
    await h.press(TG.amina, lastCard(h), DO_IT);

    const found = await ask(h, 'search_knowledge', { query: 'order water before UK event' });

    expect(found.content).toContain('Three days before: order water');
  });

  it('logs a failed refresh, says done and adds the text to the stored page and the index', async () => {
    const { h, de, index } = await world();
    de.pages = [];
    await ask(h, 'notion_append', { page: 'page-de', text: SECRET });
    const card = lastCard(h);

    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toHaveLength(1);
    expect(h.tg.message(card.chatId, card.messageId).text).toBe('Added text to Notion page "Spring event".');
    expect(h.tg.message(card.chatId, card.messageId).buttons).toEqual([{ text: 'Open page', url: 'https://www.notion.so/page-de' }]);
    const failures = h.logs.map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => line.msg === 'notion_refresh_failed');
    expect(failures).toMatchObject([{ level: 50, err: { name: 'NotionError', status: 404, code: 'object_not_found' } }]);
    // The old edit time stays, so the next sync reads the page again.
    expect((await h.rawStore.listKnowledgePages()).find((page) => page.id === 'page-de')).toMatchObject({ text: `The spring event is on 20 March.\n${SECRET}`, editedAt: PAGES[0]!.editedAt });
    const found = await ask(h, 'search_knowledge', { query: SECRET });
    expect(found.content).toContain(SECRET);
    expect(index.page('page-de', 'all')!.text).toBe(`The spring event is on 20 March.\n${SECRET}`);
    expect(await h.actionLog()).toEqual([{ telegramUserId: TG.amina.id, kind: 'notion_append', linearIdentifier: null, outcome: 'done' }]);
  });

  it('logs notion_write with the kind, page and outcome, never the asker or the written text', async () => {
    const { h } = await world();
    await ask(h, 'notion_append', { page: 'page-de', text: `Note ${SECRET}` });
    await h.press(TG.amina, lastCard(h), DO_IT);
    await ask(h, 'notion_update_property', { page: 'row-de', property: 'Notes', value: `Value ${SECRET}` });
    await h.press(TG.amina, lastCard(h), DO_IT);

    expect(logLines(h, 'notion_write')).toMatchObject([
      { level: 30, kind: 'notion_append', pageId: 'page-de', outcome: 'done' },
      { level: 30, kind: 'notion_update_property', pageId: 'row-de', outcome: 'done' },
    ]);
    expect(h.logs.join('')).not.toContain(SECRET);
    for (const event of ['notion_write', 'notion_write_refused']) {
      for (const line of logLines(h, event)) expect(line).not.toHaveProperty('askerId');
    }
    expect(await h.actionLog()).toEqual([
      { telegramUserId: TG.amina.id, kind: 'notion_append', linearIdentifier: null, outcome: 'done' },
      { telegramUserId: TG.amina.id, kind: 'notion_update_property', linearIdentifier: null, outcome: 'done' },
    ]);
  });
});

describe('encoded emails', () => {
  it.each([
    'Mail person%40example.org',
    'Mail person&#64;example.org',
    'Mail person&commat;example.org',
    'Mail person\uFF20example\uFF0Eorg',
    'Mail per\u200Bson@example.org',
    'Mail person (at) example (dot) org',
  ])('refuses %j in the text of every tool and in a value', async (text) => {
    const { h, de } = await world();
    for (const [name, input] of [
      ['notion_create_page', { parent: 'page-de', title: 'T', text }],
      ['notion_create_page', { parent: 'page-de', title: text }],
      ['notion_append', { page: 'page-de', text }],
      ['notion_update_property', { page: 'row-de', property: 'Notes', value: text }],
      ['notion_update_property', { page: 'row-de', property: text, value: 'x' }],
    ] as const) {
      const result = await ask(h, name, input);
      expect(result.is_error).toBe(true);
      expect(errorOf(result)).toBe(NO_EMAIL);
    }
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(de.writes).toEqual([]);
  });

  it('refuses a resolved property name or option name that holds an address, though the asked text has none', async () => {
    const { h, de } = await world();
    de.properties.set('row-de', [
      { name: 'Contact%40example.org', type: 'rich_text', current: null, options: [] },
      { name: 'Area', type: 'select', current: null, options: ['Sponsor@Example.org', 'Media'] },
    ]);

    const byName = await ask(h, 'notion_update_property', { page: 'row-de', property: 'contact%40example.org', value: 'x' });
    expect(errorOf(byName)).toBe(NO_EMAIL);
    const byOption = await ask(h, 'notion_update_property', { page: 'row-de', property: 'Area', value: 'sponsor@example.org' });
    expect(errorOf(byOption)).toBe(NO_EMAIL);
    const clean = await ask(h, 'notion_update_property', { page: 'row-de', property: 'Area', value: 'media' });
    expect(JSON.parse(clean.content as string)).toEqual({ status: 'awaiting_confirmation' });
    expect(de.writes).toEqual([]);
  });

  it('lets handles and ordinary sentences through', async () => {
    const { h } = await world();
    const result = await ask(h, 'notion_append', { page: 'page-de', text: 'Ping @channel: meet at the venue.' });
    expect(JSON.parse(result.content as string)).toEqual({ status: 'awaiting_confirmation' });
  });
});

describe('a fresh exec check at proposal', () => {
  it('refuses and posts no card when access was revoked inside the membership cache window', async () => {
    const { h, de } = await world();
    h.model.script(
      () => {
        h.tg.setStatus(GROUP_ID, TG.amina.id, 'left');
        return tool('notion_append', { page: 'page-de', text: 'Body' });
      },
      text('Done.'),
    );

    await h.send(privateText(TG.amina, 'please change Notion'));

    // The turn guard then ends the turn as access lost, so the model never sees the refusal.
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(de.writes).toEqual([]);
    expect(logLines(h, 'notion_write_refused')).toMatchObject([{ kind: 'notion_append', reason: 'not_exec' }]);
  });
});

describe('exec access during the property read', () => {
  it('posts no card when access is revoked while the property is read', async () => {
    const { h, de } = await world();
    de.onReadProperties = () => h.tg.setStatus(GROUP_ID, TG.amina.id, 'left');
    h.model.script(tool('notion_update_property', { page: 'row-de', property: 'Status', value: 'Done' }), text('Done.'));

    await h.send(privateText(TG.amina, 'please change Notion'));

    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(de.writes).toEqual([]);
    expect(logLines(h, 'notion_write_refused')).toMatchObject([{ kind: 'notion_update_property', reason: 'not_exec' }]);
  });
});

describe('the target at the press', () => {
  it('writes nothing when the page left the index during the property re-read', async () => {
    const { h, de, index } = await world();
    await ask(h, 'notion_update_property', { page: 'row-de', property: 'Status', value: 'Done' });
    const card = lastCard(h);
    de.onReadProperties = () => index.load(PAGES.filter((page) => page.id !== 'row-de'));

    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toEqual([]);
    expect(h.tg.message(card.chatId, card.messageId).text).toBe('Poster: ⚠️ Not written: the page is no longer in the knowledge index for that workspace. Nothing changed.');
  });

  it('writes nothing when the page left the knowledge index', async () => {
    const { h, de, index } = await world();
    await ask(h, 'notion_append', { page: 'page-de', text: 'Body' });
    const card = lastCard(h);
    index.load(PAGES.filter((page) => page.id !== 'page-de'));

    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toEqual([]);
    expect(h.tg.message(card.chatId, card.messageId).text).toBe('Spring event: ⚠️ Not written: the page is no longer in the knowledge index for that workspace. Nothing changed.');
    expect(await h.actionLog()).toEqual([{ telegramUserId: TG.amina.id, kind: 'notion_append', linearIdentifier: null, outcome: 'failed' }]);
    expect(logLines(h, 'notion_write')).toMatchObject([{ kind: 'notion_append', pageId: 'page-de', outcome: 'failed', reason: 'page' }]);
  });

  it('writes nothing when the page is now indexed in another workspace, for the parent of a new page too', async () => {
    const { h, de, uk, index } = await world();
    await ask(h, 'notion_create_page', { parent: 'page-de', title: 'Moved' });
    const card = lastCard(h);
    index.load(PAGES.map((page) => (page.id === 'page-de' ? { ...page, workspace: 'UK' as const } : page)));

    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toEqual([]);
    expect(uk.writes).toEqual([]);
    expect(h.tg.message(card.chatId, card.messageId).text).toContain('Moved: ⚠️ Not written: the page is no longer in the knowledge index');
  });
});

describe('the complete write on the card', () => {
  it('shows a title of 200 characters and a value past the old 200 character cut, whole', async () => {
    const { h } = await world();
    const title = `T${'x'.repeat(199)}`;
    await ask(h, 'notion_create_page', { parent: 'page-de', title });
    expect(lastCard(h).text).toContain(`\n${title}\n`);

    const value = `${'v'.repeat(1500)}END`;
    await ask(h, 'notion_update_property', { page: 'row-de', property: 'Notes', value });
    expect(lastCard(h).text).toBe(`Change a Notion page property\n\nPoster\nDE\nNotes: "Draft" → ${JSON.stringify(value)}`);
  });

  it('shows a long current value whole as the before side', async () => {
    const { h, de } = await world();
    const before = `${'b'.repeat(900)}TAIL`;
    de.properties.set('row-de', [{ name: 'Notes', type: 'rich_text', current: before, options: [] }]);
    await ask(h, 'notion_update_property', { page: 'row-de', property: 'Notes', value: 'short' });
    expect(lastCard(h).text).toBe(`Change a Notion page property\n\nPoster\nDE\nNotes: ${JSON.stringify(before)} → "short"`);
  });

  it('refuses at proposal a write whose full card would pass the Telegram limit, and posts nothing', async () => {
    const { h, de } = await world();
    // Every ampersand becomes "&amp;" in the card, so the card is far longer than the text.
    const result = await ask(h, 'notion_create_page', { parent: 'page-de', title: '&'.repeat(200), text: '&'.repeat(3000) });

    expect(result.is_error).toBe(true);
    expect(errorOf(result)).toBe('That write is too long to show on a card, and a card must show the complete write. Shorten the text and ask again. Nothing was proposed.');
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(de.writes).toEqual([]);
    expect(logLines(h, 'notion_write_refused')).toMatchObject([{ kind: 'notion_create_page', reason: 'too_long' }]);
  });
});

describe('the plain fallback of the card', () => {
  it('refuses a multiline text whose plain form passes the limit while the HTML stays under it', async () => {
    const { h, de } = await world();
    const text = Array.from({ length: 1500 }, () => 'x').join('\n');

    const result = await ask(h, 'notion_append', { page: 'page-de', text });

    expect(result.is_error).toBe(true);
    expect(errorOf(result)).toContain('too long to show on a card');
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(de.writes).toEqual([]);
    expect(logLines(h, 'notion_write_refused')).toMatchObject([{ kind: 'notion_append', reason: 'too_long' }]);
  });
});

describe('a property that changed since the card', () => {
  async function pressAfter(change: (de: FakeNotion) => void) {
    const { h, de } = await world();
    await ask(h, 'notion_update_property', { page: 'row-de', property: 'Status', value: 'Done' });
    const card = lastCard(h);
    change(de);
    await h.press(TG.amina, card, DO_IT);
    return { h, de, card };
  }
  const expectRejected = ({ h, de, card }: { h: Harness; de: FakeNotion; card: ReturnType<typeof lastCard> }) => {
    expect(de.writes).toEqual([]);
    expect(h.tg.message(card.chatId, card.messageId).text).toBe('Poster: ⚠️ Not written: the field changed since this card was posted. Ask again.');
  };

  it('writes nothing when the current value differs from the one on the card', async () => {
    expectRejected(await pressAfter((de) => de.properties.set('row-de', [{ name: 'Status', type: 'status', current: 'Todo', options: ['Todo', 'Doing', 'Done'] }])));
  });

  it('writes nothing when the type changed', async () => {
    expectRejected(await pressAfter((de) => de.properties.set('row-de', [{ name: 'Status', type: 'select', current: 'Doing', options: ['Todo', 'Doing', 'Done'] }])));
  });

  it('writes nothing when the option no longer exists', async () => {
    expectRejected(await pressAfter((de) => de.properties.set('row-de', [{ name: 'Status', type: 'status', current: 'Doing', options: ['Todo', 'Doing'] }])));
  });

  it('writes nothing when the property is gone', async () => {
    expectRejected(await pressAfter((de) => de.properties.set('row-de', [])));
  });

  it('still writes when nothing changed', async () => {
    const { de } = await pressAfter(() => undefined);
    expect(de.writes).toEqual([{ kind: 'update', pageId: 'row-de', properties: { Status: { status: { name: 'Done' } } } }]);
  });
});

describe('a write that landed in part', () => {
  const PARTIAL = 'Notion answered HTTP 500';

  it('says a created page is partly written with its link, logs partial and refreshes the index', async () => {
    const { h, de, index } = await world();
    de.createdPage = { id: 'created-page', url: 'https://www.notion.so/created-page' };
    de.partialErrors.set('page-de', new NotionPartialWriteError(PARTIAL, { id: 'created-page', url: 'https://www.notion.so/created-page' }, 500));
    de.unlisted.set('created-page', notionPage('created-page', '2026-12-02T09:00:00.000Z', 'Big page'));
    de.texts.set('created-page', 'First batch only');
    await ask(h, 'notion_create_page', { parent: 'page-de', title: 'Big page', text: 'Body' });
    const card = lastCard(h);

    await h.press(TG.amina, card, DO_IT);

    const shown = h.tg.message(card.chatId, card.messageId);
    expect(shown.text).toBe('Big page: ⚠️ Partly written to Notion: a later part failed. Check the page before retrying.');
    expect(shown.html).not.toContain('Open the page');
    expect(shown.buttons).toEqual([{ text: 'Open page', url: 'https://www.notion.so/created-page' }]);
    expect(logLines(h, 'notion_write')).toMatchObject([{ kind: 'notion_create_page', pageId: 'created-page', outcome: 'partial' }]);
    expect(index.page('created-page', 'all')).toMatchObject({ title: 'Big page', text: 'First batch only' });
    expect(await h.actionLog()).toEqual([{ telegramUserId: TG.amina.id, kind: 'notion_create_page', linearIdentifier: null, outcome: 'done' }]);
  });

  it('links the target of an append that failed after earlier batches, and refreshes it', async () => {
    const { h, de, index } = await world();
    de.partialErrors.set('page-de', new NotionPartialWriteError(PARTIAL, null, 500));
    de.pages = [notionPage('page-de', '2026-12-02T09:00:00.000Z', 'Spring event')];
    de.texts.set('page-de', 'Half of the text');
    await ask(h, 'notion_append', { page: 'page-de', text: 'Whole text' });
    const card = lastCard(h);

    await h.press(TG.amina, card, DO_IT);

    expect(h.tg.message(card.chatId, card.messageId).html).not.toContain('Open the page');
    expect(h.tg.message(card.chatId, card.messageId).buttons).toEqual([{ text: 'Open page', url: 'https://www.notion.so/page-de' }]);
    expect(h.tg.message(card.chatId, card.messageId).text).toContain('Spring event: ⚠️ Partly written to Notion');
    expect(logLines(h, 'notion_write')).toMatchObject([{ kind: 'notion_append', pageId: 'page-de', outcome: 'partial' }]);
    expect(index.page('page-de', 'all')!.text).toBe('Half of the text');
    h.model.script(text('ok'));
    await h.send(privateText(TG.amina, 'what is on the page?'));
    const recent = contextOf(h.model.requests.at(-1)!).recent.join('\n');
    expect(recent).toContain('Partly written to Notion');
    expect(recent).not.toContain('The text added');
  });
});

/** One rich-text item as Notion returns it. */
const run = (content: string, { bold = false, url = null as string | null } = {}) => ({
  type: 'text',
  text: { content, link: url === null ? null : { url } },
  annotations: { bold },
  plain_text: content,
  href: url,
});
const node = (id: string, type: string, words: string | object[], children: NotionBlockNode[] = []): NotionBlockNode => ({
  block: { id, type, has_children: children.length > 0, [type]: { rich_text: typeof words === 'string' ? [run(words)] : words } },
  children,
});

const PLAN = 'https://www.notion.so/plan';
const agenda = (): NotionBlockNode[] => [
  node('h-topics', 'heading_2', 'Topics to discuss'),
  node('b-budget', 'bulleted_list_item', 'Budget'),
  node('b-test', 'bulleted_list_item', '[TEST] line'),
  node('h-done', 'heading_2', 'Done'),
  node('t-hall', 'to_do', 'Book the hall'),
  node('p-date', 'paragraph', [run('Spring event', { bold: true }), run(' is on 20 March, see '), run('the plan', { url: PLAN })]),
];

/** The world with these blocks on the DE page Spring event. */
async function pageWith(nodes: NotionBlockNode[] = agenda()): Promise<World> {
  const made = await world();
  made.de.blocks.set('page-de', nodes);
  return made;
}

const CHANGED = 'Spring event: ⚠️ Not written: the page changed meanwhile. Nothing changed. Ask again.';
const KEPT = 'Spring event: ⚠️ Not removed: the page changed meanwhile. Nothing changed. Ask again.';
const DATE_CHANGE = { page: 'page-de', old: '20 March', new: '27 March' };
const shownCard = (h: Harness, card: ReturnType<typeof lastCard>) => h.tg.message(card.chatId, card.messageId);

/** Proposes, changes the page as `meanwhile` says, then presses. */
async function pressedAfter(name: string, input: unknown, meanwhile: (nodes: NotionBlockNode[]) => NotionBlockNode[]) {
  const made = await pageWith();
  await ask(made.h, name, input);
  const card = lastCard(made.h);
  made.de.blocks.set('page-de', meanwhile(agenda()));
  await made.h.press(TG.amina, card, DO_IT);
  return { ...made, card };
}

const swap = (nodes: NotionBlockNode[], id: string, next: NotionBlockNode): NotionBlockNode[] => nodes.map((entry) => (entry.block.id === id ? next : entry));

/** What the next question's model is given of the chat so far. */
async function remembered(h: Harness): Promise<string> {
  h.model.script(text('ok'));
  await h.send(privateText(TG.amina, 'what happened?'));
  return contextOf(h.model.requests.at(-1)!).recent.join('\n');
}

/** Asks in the app for this call, confirms the card, and returns the card's bubble as the app's history gives it. */
async function bubbleOfPressed(name: string, input: unknown): Promise<string | undefined> {
  const de = new FakeNotion();
  de.blocks.set('page-de', agenda());
  const index = new KnowledgeIndex(['DE']);
  index.load(PAGES);
  const { h, port, close } = await startChatServer({ register, knowledgeIndex: index, notionSources: [{ workspace: 'DE', notion: de }] });
  try {
    await h.rawStore.upsertKnowledgePage(PAGES[0]!);
    h.model.script(tool(name, input), text('Nothing to add.'));
    const initData = signed(h, TG.amina.id);
    await askApp(port, initData, 'please change Notion');
    const card = lastCard(h);
    await h.press(TG.amina, card, DO_IT);
    const history = JSON.parse((await post(port, 'history', { initData })).body) as { rows: { id: number; markdown: string }[] };
    return history.rows.find((row) => row.id === card.messageId)?.markdown;
  } finally {
    await close();
  }
}

/** Stores the next card with these fields in place of its own, as a card that holds them would be pressed. */
function storedWith(h: Harness, changes: Record<string, unknown>): void {
  const store = h.rawStore.createPending.bind(h.rawStore);
  h.rawStore.createPending = (action) => store({ ...action, payload: { ...(action.payload as Record<string, unknown>), ...changes } });
}

/** A block with other words, more below it, another place or in the trash, as a read of it alone would give it. */
const block = (id: string, type: string, words: string | object[], more: Record<string, unknown> = {}) => ({ ...node(id, type, words).block, ...more });

/** Proposes and expects no card, with these words to the model and this reason in the log. */
async function refusedOn(nodes: NotionBlockNode[], name: string, input: unknown, reason: string, message: string): Promise<void> {
  const { h, de } = await pageWith(nodes);
  const result = await ask(h, name, input);
  expect(result.is_error).toBe(true);
  expect(errorOf(result)).toBe(message);
  expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  expect(de.writes).toEqual([]);
  expect(logLines(h, 'notion_write_refused')).toMatchObject([{ kind: name, reason }]);
}

describe('notion_remove_text', () => {
  it('posts a card with the page and the line, then removes that block alone and says Notion keeps it', async () => {
    const { h, de, uk } = await pageWith();

    const result = await ask(h, 'notion_remove_text', { page: 'page-de', lines: ['[TEST] line'] });

    expect(JSON.parse(result.content as string)).toEqual({ status: 'awaiting_confirmation' });
    const card = lastCard(h);
    expect(card.text).toBe('Remove from a Notion page\n\nSpring event\nDE\n[TEST] line');
    expect(de.writes).toEqual([]);

    await h.press(TG.amina, card, DO_IT);
    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toEqual([{ kind: 'remove', blockId: 'b-test' }]);
    expect(uk.writes).toEqual([]);
    expect(shownCard(h, card).text).toBe('Removed. Notion keeps it in the page history.');
    expect(shownCard(h, card).buttons).toEqual([{ text: 'Open page', url: 'https://www.notion.so/page-de' }]);
  });

  it.each([
    ['with its bullet mark', '- [TEST] line', 'b-test'],
    ['with other spaces and a line end', '[TEST]\u00a0 \nline', 'b-test'],
    ['with the to-do box of the page text', '[ ] Book the hall', 't-hall'],
  ])('finds a line asked for %s', async (_how, line, blockId) => {
    const { h, de } = await pageWith();

    await ask(h, 'notion_remove_text', { page: 'page-de', lines: [line] });
    await h.press(TG.amina, lastCard(h), DO_IT);

    expect(de.writes).toEqual([{ kind: 'remove', blockId }]);
  });

  it('refuses two equal lines and names the heading above each', async () => {
    await refusedOn(
      [node('b-early', 'paragraph', '[TEST] line'), ...agenda(), node('b-again', 'paragraph', '[TEST] line'), node('b-more', 'paragraph', '[TEST] line')],
      'notion_remove_text',
      { page: 'page-de', lines: ['[TEST] line'] },
      'several',
      '"[TEST] line" stands 4 times on the page: above the first heading, under "Topics to discuss", under "Done". Ask which one is meant, then pass the heading above it as under. A line above the first heading, or under one of several headings that read the same, cannot be named so, and the person removes it in Notion. Nothing was proposed.',
    );
  });

  it('takes the equal line under the heading named', async () => {
    const { h, de } = await pageWith([...agenda(), node('b-again', 'paragraph', '[TEST] line')]);

    await ask(h, 'notion_remove_text', { page: 'page-de', lines: ['[TEST] line'], under: '## Done' });
    await h.press(TG.amina, lastCard(h), DO_IT);

    expect(de.writes).toEqual([{ kind: 'remove', blockId: 'b-again' }]);
  });

  it.each([
    ['Archive', 'b-inside'],
    ['Topics to discuss', 'b-after'],
  ])('ends a heading inside a toggle with the toggle: the equal line under %s', async (under, blockId) => {
    const inside = [node('h-archive', 'heading_3', 'Archive'), node('b-inside', 'paragraph', 'Send invoice')];
    const { h, de } = await pageWith([node('h-topics', 'heading_2', 'Topics to discuss'), node('t', 'toggle', 'Older', inside), node('b-after', 'paragraph', 'Send invoice')]);

    await ask(h, 'notion_remove_text', { page: 'page-de', lines: ['Send invoice'], under });
    await h.press(TG.amina, lastCard(h), DO_IT);

    expect(de.writes).toEqual([{ kind: 'remove', blockId }]);
  });

  it('refuses equal lines under two headings that read the same', async () => {
    const section = (id: string) => [node(`h-${id}`, 'heading_2', 'Agenda'), node(`b-${id}`, 'paragraph', 'Send invoice')];
    const { h, de } = await pageWith([...section('may'), ...section('june')]);

    const refusal = errorOf(await ask(h, 'notion_remove_text', { page: 'page-de', lines: ['Send invoice'], under: 'Agenda' }));

    expect(refusal).toContain('"Send invoice" stands 2 times on the page');
    expect([h.tg.cardsIn(TG.amina.id), de.writes]).toEqual([[], []]);
  });

  it('takes the last of equal lines under one heading and says so on the card', async () => {
    const { h, de } = await pageWith([...agenda(), node('b-one', 'paragraph', 'Buy kites'), node('b-two', 'paragraph', 'Buy kites')]);

    await ask(h, 'notion_remove_text', { page: 'page-de', lines: ['Buy kites'], under: 'Done' });
    const card = lastCard(h);
    expect(card.text).toBe('Remove from a Notion page\n\nSpring event\nDE\nBuy kites (the last of 2 equal lines)');
    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toEqual([{ kind: 'remove', blockId: 'b-two' }]);
  });

  it('refuses a line that does not stand under the heading named', async () => {
    await refusedOn(agenda(), 'notion_remove_text', { page: 'page-de', lines: ['[TEST] line'], under: 'Done' }, 'not_under', '"[TEST] line" does not stand under "Done". It stands under "Topics to discuss". Nothing was proposed.');
  });

  it.each<[string, string, string]>([
    ['the number of a date for a numbered item', '3. März', 'heading_2'],
    ['a bullet for a paragraph', '- März', 'paragraph'],
    ['the mark of another heading level', '## März', 'heading_1'],
  ])('does not take off %s', async (_what, line, type) => {
    await refusedOn([node('m', type, 'März')], 'notion_remove_text', { page: 'page-de', lines: [line] }, 'not_found', `No line on the page reads "${line}". Read the page with get_knowledge_page and pass the words as they stand, or ask which line is meant. Nothing was proposed.`);
  });

  it('takes the number off a line asked of a numbered item', async () => {
    const { h, de } = await pageWith([node('n', 'numbered_list_item', 'März')]);

    await ask(h, 'notion_remove_text', { page: 'page-de', lines: ['3. März'] });
    await h.press(TG.amina, lastCard(h), DO_IT);

    expect(de.writes).toEqual([{ kind: 'remove', blockId: 'n' }]);
  });

  it('refuses a page of which Notion does not show a part', async () => {
    const { h, de } = await pageWith();
    de.skippedPages.add('page-de');

    const result = await ask(h, 'notion_remove_text', { page: 'page-de', lines: ['[TEST] line'] });

    expect(errorOf(result)).toBe('Notion does not let Rais read a part of that page, so a line cannot be picked safely. The person edits it in Notion. Nothing was proposed.');
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });

  it('refuses a block with blocks below it', async () => {
    await refusedOn(
      [node('tg', 'toggle', 'Old plans', [node('tg-1', 'paragraph', 'Rent a boat')])],
      'notion_remove_text',
      { page: 'page-de', lines: ['Old plans'] },
      'has_blocks_below',
      '"Old plans" has blocks below it, which would be removed with it, so it stays. The person removes it in Notion. Nothing was proposed.',
    );
  });

  it('refuses a line that is only part of a block and names the other tool', async () => {
    await refusedOn(
      agenda(),
      'notion_remove_text',
      { page: 'page-de', lines: ['the hall'] },
      'part_of_block',
      '"the hall" is only part of a block on the page, so it is not removed. Change that block with notion_change_text instead: old is those words with the words around them, new is the words around them alone. Nothing was proposed.',
    );
  });

  const NOT_TEXT = (line: string) => `"${line}" stands on the page in a table, a code block, a synced block or a page entry, which Rais does not change. The person does that in Notion. Nothing was proposed.`;
  it.each<[string, NotionBlockNode, string]>([
    ['a row of a table', { block: { id: 'tb', type: 'table', has_children: true, table: {} }, children: [{ block: { id: 'tr', type: 'table_row', table_row: { cells: [[run('Hall')], [run('200')]] } }, children: [] }] }, 'Hall | 200'],
    ['a sub page', { block: { id: 'cp', type: 'child_page', child_page: { title: 'Archive' } }, children: [] }, 'Page: Archive'],
    ['a code block', node('cd', 'code', 'npm start'), 'npm start'],
    ['a line of a synced block', node('sy', 'synced_block', [], [node('sy-1', 'paragraph', 'Shared footer')]), 'Shared footer'],
  ])('never removes %s', async (_what, block, line) => {
    await refusedOn([block], 'notion_remove_text', { page: 'page-de', lines: [line] }, 'not_text', NOT_TEXT(line));
  });

  it('refuses a line the page does not hold', async () => {
    await refusedOn(agenda(), 'notion_remove_text', { page: 'page-de', lines: ['Buy kites'] }, 'not_found', 'No line on the page reads "Buy kites". Read the page with get_knowledge_page and pass the words as they stand, or ask which line is meant. Nothing was proposed.');
  });

  it('refuses a page too large to be read whole, where a second equal line could go unseen', async () => {
    await refusedOn(
      [...agenda(), ...Array.from({ length: 2000 }, (_, at) => node(`n-${at}`, 'paragraph', `Note ${at}`))],
      'notion_remove_text',
      { page: 'page-de', lines: ['[TEST] line'] },
      'page_too_large',
      'That page is too long or too deeply nested to be read whole, so a line cannot be picked safely. The person edits it in Notion. Nothing was proposed.',
    );
  });

  it('removes a line with an address, which the card, the memory and the logs show masked', async () => {
    const { h, de } = await pageWith([node('p-mail', 'paragraph', 'Write to malika@example.com')]);

    await ask(h, 'notion_remove_text', { page: 'page-de', lines: ['Write to malika@example.com'] });
    const card = lastCard(h);
    expect(card.text).toBe('Remove from a Notion page\n\nSpring event\nDE\nWrite to [redacted email]');
    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toEqual([{ kind: 'remove', blockId: 'p-mail' }]);
    const recent = await remembered(h);
    expect(recent).toContain('The text removed: Write to [redacted email]');
    expect(recent).not.toContain('malika@example.com');
    expect(h.logs.join('')).not.toContain('malika@example.com');
  });

  it.each<[string, (nodes: NotionBlockNode[]) => NotionBlockNode[]]>([
    ['was reworded', (nodes) => swap(nodes, 'b-test', node('b-test', 'bulleted_list_item', '[TEST] line, keep'))],
    ['is gone', (nodes) => nodes.filter((entry) => entry.block.id !== 'b-test')],
    ['is in the trash', (nodes) => swap(nodes, 'b-test', { block: { ...node('b-test', 'bulleted_list_item', '[TEST] line').block, in_trash: true }, children: [] })],
    ['is another kind of block', (nodes) => swap(nodes, 'b-test', node('b-test', 'paragraph', '[TEST] line'))],
    ['got a block below it', (nodes) => swap(nodes, 'b-test', node('b-test', 'bulleted_list_item', '[TEST] line', [node('new', 'paragraph', 'Details')]))],
    ['is on a page grown past what is read whole', (nodes) => [...nodes, ...Array.from({ length: 2000 }, (_, at) => node(`n-${at}`, 'paragraph', `Note ${at}`))]],
  ])('writes nothing when the line %s since the card', async (_what, meanwhile) => {
    const { h, de, card } = await pressedAfter('notion_remove_text', { page: 'page-de', lines: ['[TEST] line'] }, meanwhile);

    expect(de.writes).toEqual([]);
    expect(shownCard(h, card).text).toBe(KEPT);
    expect(logLines(h, 'notion_write')).toMatchObject([{ kind: 'notion_remove_text', pageId: 'page-de', outcome: 'failed', reason: 'changed' }]);
  });

  it.each<[string, ReturnType<typeof block> | Error]>([
    ['was reworded', block('b-test', 'bulleted_list_item', '[TEST] line, keep')],
    ['got a block below it', block('b-test', 'bulleted_list_item', '[TEST] line', { has_children: true })],
    ['went to the trash', block('b-test', 'bulleted_list_item', '[TEST] line', { in_trash: true })],
    ['was moved under another block', block('b-test', 'bulleted_list_item', '[TEST] line', { parent: { type: 'block_id', block_id: 'h-done' } })],
    ['is no longer known', new NotionError('Notion answered HTTP 404', 404, 'object_not_found')],
  ])('writes nothing when the read right before the write finds the line %s', async (_what, now) => {
    const { h, de } = await pageWith();
    await ask(h, 'notion_remove_text', { page: 'page-de', lines: ['[TEST] line'] });
    const card = lastCard(h);
    de.fresh.set('b-test', now);

    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toEqual([]);
    expect(shownCard(h, card).text).toBe(KEPT);
  });

  it('says nothing was removed when Notion cannot be read at the press', async () => {
    const { h, de } = await pageWith();
    await ask(h, 'notion_remove_text', { page: 'page-de', lines: ['[TEST] line'] });
    const card = lastCard(h);
    de.fresh.set('b-test', new NotionError('Notion could not be reached'));

    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toEqual([]);
    expect(shownCard(h, card).text).toBe('Spring event: ⚠️ Not removed: Notion could not be read. Nothing changed. Ask again.');
  });

  it('writes nothing when Notion no longer shows a part of the page at the press', async () => {
    const { h, de } = await pageWith();
    await ask(h, 'notion_remove_text', { page: 'page-de', lines: ['[TEST] line'] });
    const card = lastCard(h);
    de.skippedPages.add('page-de');

    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toEqual([]);
    expect(shownCard(h, card).text).toBe('Spring event: ⚠️ Not removed: Notion could not be read. Nothing changed. Ask again.');
  });

  it('writes nothing when the page left the index while its line was read', async () => {
    const { h, de, index } = await pageWith();
    await ask(h, 'notion_remove_text', { page: 'page-de', lines: ['[TEST] line'] });
    const card = lastCard(h);
    const read = de.getBlock.bind(de);
    de.getBlock = (id) => {
      index.load(PAGES.filter((page) => page.id !== 'page-de'));
      return read(id);
    };

    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toEqual([]);
    expect(shownCard(h, card).text).toBe('Spring event: ⚠️ Not removed: the page is no longer in the knowledge index for that workspace. Nothing changed.');
  });

  const THREE = { page: 'page-de', lines: ['Budget', '[TEST] line', 'Book the hall'] };

  it('removes none of three lines when the last one changed meanwhile', async () => {
    const { h, de, card } = await pressedAfter('notion_remove_text', THREE, (nodes) => swap(nodes, 't-hall', node('t-hall', 'to_do', 'Book the big hall')));

    expect(de.writes).toEqual([]);
    expect(shownCard(h, card).text).toBe(KEPT);
  });

  it('reads each line alone before the first delete, the first one last, and a later one again before its own', async () => {
    const { h, de } = await pageWith();
    await ask(h, 'notion_remove_text', THREE);

    await h.press(TG.amina, lastCard(h), DO_IT);

    expect(de.blockCalls).toEqual(['read t-hall', 'read b-test', 'read b-budget', 'delete b-budget', 'read b-test', 'delete b-test', 'read t-hall', 'delete t-hall']);
  });

  const IN_PART = 'Spring event: ⚠️ Only part was removed. Check the page before asking again.\nGone from the page:';

  it('stops before a line that changed after the one before it went, and names what is gone and what stayed', async () => {
    const { h, de } = await pageWith();
    await ask(h, 'notion_remove_text', THREE);
    const card = lastCard(h);
    de.onDelete = () => de.fresh.set('b-test', block('b-test', 'bulleted_list_item', '[TEST] line, keep'));

    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toEqual([{ kind: 'remove', blockId: 'b-budget' }]);
    expect(shownCard(h, card).text).toBe(`${IN_PART}\nBudget\nNot removed:\n[TEST] line\nBook the hall`);
    expect(logLines(h, 'notion_write')).toMatchObject([{ kind: 'notion_remove_text', pageId: 'page-de', outcome: 'partial' }]);
  });

  it.each<[string, number, string]>([
    ['refuses', 400, 'Not removed:\nBook the hall'],
    ['does not answer for', 500, 'Notion did not confirm:\nBook the hall'],
  ])('ends as partly done when Notion %s a later line, and remembers only the removed ones', async (_how, status, rest) => {
    const { h, de, index } = await pageWith();
    de.pages = [];
    de.blockErrors.set('t-hall', new NotionError(`Notion answered HTTP ${status}`, status));
    await ask(h, 'notion_remove_text', THREE);
    const card = lastCard(h);
    expect(card.text).toBe('Remove from a Notion page\n\nSpring event\nDE\nBudget\n[TEST] line\nBook the hall');

    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toEqual([{ kind: 'remove', blockId: 'b-budget' }, { kind: 'remove', blockId: 'b-test' }]);
    expect(shownCard(h, card).text).toBe(`${IN_PART}\nBudget\n[TEST] line\n${rest}`);
    expect(logLines(h, 'notion_write')).toMatchObject([{ kind: 'notion_remove_text', pageId: 'page-de', outcome: 'partial' }]);
    expect(index.page('page-de', 'all')!.text).toBe('Topics to discuss\n\nDone\n[ ] Book the hall\nSpring event is on 20 March, see the plan');
    const recent = await remembered(h);
    expect(recent.slice(recent.indexOf('The text removed:'))).toContain('[TEST] line');
    expect(recent.slice(recent.indexOf('The text removed:'))).not.toContain('Book the hall');
  });

  it('reads the page again when the answer to a delete is lost, and says Notion did not confirm', async () => {
    const { h, de, index } = await pageWith();
    await ask(h, 'notion_remove_text', { page: 'page-de', lines: ['[TEST] line'] });
    const card = lastCard(h);
    de.blockErrors.set('b-test', new NotionError('Notion could not be reached'));
    de.texts.set('page-de', 'Budget only');

    await h.press(TG.amina, card, DO_IT);

    expect(index.page('page-de', 'all')!.text).toBe('Budget only');
    expect(shownCard(h, card).text).toBe('Spring event: ⚠️ Notion did not confirm. Check the page before retrying.');
  });

  it.each<[string, unknown, string]>([
    ['notion_remove_text', { page: 'page-de', lines: ['[TEST] line'] }, 'Removed. Notion keeps it in the page history.'],
    ['notion_change_text', DATE_CHANGE, 'Changed the text on Notion page "Spring event".'],
    ['notion_append', { page: 'page-de', text: 'Bring kites.' }, 'Added text to Notion page "Spring event".'],
  ])('shows nothing kept for memory under a done %s card in the app', async (name, input, shown) => {
    expect(await bubbleOfPressed(name, input)).toBe(shown);
  });
});

describe('notion_change_text', () => {
  it('shows the line before and after, then writes it with its bold words and its link as they were', async () => {
    const { h, de } = await pageWith();

    await ask(h, 'notion_change_text', DATE_CHANGE);

    const card = lastCard(h);
    expect(card.text).toBe('Change text on a Notion page\n\nSpring event\nDE\nBefore: Spring event is on 20 March, see the plan\nAfter: Spring event is on 27 March, see the plan');
    expect(de.writes).toEqual([]);

    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toEqual([
      {
        kind: 'change',
        blockId: 'p-date',
        type: 'paragraph',
        richText: [
          { type: 'text', text: { content: 'Spring event', link: null }, annotations: { bold: true } },
          { type: 'text', text: { content: ' is on 27 March, see ', link: null }, annotations: { bold: false } },
          { type: 'text', text: { content: 'the plan', link: { url: PLAN } }, annotations: { bold: false } },
        ],
      },
    ]);
    expect(shownCard(h, card).text).toBe('Changed the text on Notion page "Spring event".');
  });

  it('keeps the link of the words it changes and names a mentioned person by id alone', async () => {
    const mention = { type: 'mention', mention: { type: 'user', user: { object: 'user', id: 'u-1', person: { email: 'bek@example.org' } } }, annotations: { bold: false }, plain_text: '@Bek', href: null };
    const { h, de } = await pageWith([node('p', 'paragraph', [mention, run(' wrote '), run('the plan', { url: PLAN })])]);

    await ask(h, 'notion_change_text', { page: 'page-de', old: 'the plan', new: 'the new plan' });
    await h.press(TG.amina, lastCard(h), DO_IT);

    expect((de.writes[0] as { richText: unknown }).richText).toEqual([
      { type: 'mention', mention: { type: 'user', user: { id: 'u-1' } }, annotations: { bold: false } },
      { type: 'text', text: { content: ' wrote ', link: null }, annotations: { bold: false } },
      { type: 'text', text: { content: 'the new plan', link: { url: PLAN } }, annotations: { bold: false } },
    ]);
  });

  it('takes no date for the mark of a numbered item that names the month further on', async () => {
    const { h, de } = await pageWith([node('n', 'numbered_list_item', 'Treffen im Oktober')]);

    const refusal = errorOf(await ask(h, 'notion_change_text', { page: 'page-de', old: '3. Oktober', new: '5. November' }));

    expect(refusal).toContain('No line on the page reads "3. Oktober"');
    expect([h.tg.cardsIn(TG.amina.id), de.writes]).toEqual([[], []]);
  });

  it('takes the list mark off old and new alike', async () => {
    const { h } = await pageWith();

    await ask(h, 'notion_change_text', { page: 'page-de', old: '- Budget', new: '- Money' });

    expect(lastCard(h).text).toBe('Change text on a Notion page\n\nSpring event\nDE\nBefore: Budget\nAfter: Money');
  });

  it.each<[string, NotionBlockNode[], string, string, string]>([
    ['that stand in two blocks', agenda(), 'the', 'several', '"the" stands in 2 blocks of the page: under "Done". Ask which one is meant, then pass more of that line in old and new. Nothing was proposed.'],
    ['that stand twice in one block', [node('p', 'paragraph', 'Hall A or Hall B')], 'Hall', 'twice_in_line', '"Hall" stands 2 times in that line. Pass more of the words around the one meant, in old and new. Nothing was proposed.'],
    ['that cross bold and plain words', agenda(), 'event is', 'formatting', '"event is" crosses a change of formatting, a link or a mention, which a change would lose. Pass only words that are formatted alike, or the person changes it in Notion. Nothing was proposed.'],
    ['beside something Notion does not take back', [node('p', 'paragraph', [run('See '), { type: 'mention', mention: { type: 'link_preview', link_preview: { url: PLAN } }, plain_text: PLAN }])], 'See', 'unwritable', 'That line holds something Notion does not let Rais write back, so a change would lose it. The person changes it in Notion. Nothing was proposed.'],
    ['inside a mention', [node('p', 'paragraph', [{ type: 'mention', mention: { type: 'user', user: { id: 'u-1' } }, plain_text: '@Bek' }, run(' leads')])], 'Bek', 'formatting', '"Bek" crosses a change of formatting, a link or a mention, which a change would lose. Pass only words that are formatted alike, or the person changes it in Notion. Nothing was proposed.'],
    ['inside an equation', [node('p', 'paragraph', [run('Area '), { type: 'equation', equation: { expression: 'a*b' }, plain_text: 'a*b' }])], 'a*b', 'formatting', '"a*b" crosses a change of formatting, a link or a mention, which a change would lose. Pass only words that are formatted alike, or the person changes it in Notion. Nothing was proposed.'],
  ])('refuses words %s', async (_what, nodes, old, reason, message) => {
    await refusedOn(nodes, 'notion_change_text', { page: 'page-de', old, new: 'them' }, reason, message);
  });

  it('refuses a change that changes nothing', async () => {
    await refusedOn(agenda(), 'notion_change_text', { page: 'page-de', old: '20 March', new: '20 March' }, 'unchanged', 'Nothing would change: the line already reads that way.');
  });

  it('refuses new words with an address, even one the line already holds', async () => {
    await refusedOn([node('p', 'paragraph', 'Write to amina@example.org')], 'notion_change_text', { page: 'page-de', old: 'Write to', new: 'Tell amina@example.org about' }, 'email', NO_EMAIL);
  });

  it('refuses new words that make an address with the words around them', async () => {
    await refusedOn([node('p', 'paragraph', 'Ask malika [at] the desk')], 'notion_change_text', { page: 'page-de', old: 'the desk', new: 'example.org' }, 'email', NO_EMAIL);
  });

  it('refuses a second copy of an address on the line, though it is written encoded', async () => {
    await refusedOn([node('p', 'paragraph', 'Mail bob@example.org or bob.desk')], 'notion_change_text', { page: 'page-de', old: '.desk', new: '%40example.org' }, 'email', NO_EMAIL);
  });

  it('holds new words alone to the stricter rule, where "at" before a domain is an address', async () => {
    await refusedOn(agenda(), 'notion_change_text', { page: 'page-de', old: 'Budget', new: 'bob at example.org' }, 'email', NO_EMAIL);
  });

  const HIDDEN = 'That change touches an email address on the line, which a card shows masked, so the card could not show what happens. The person changes it in Notion. Nothing was proposed.';
  it.each<[string, string, string, string]>([
    ['an address is shortened into a part of itself', 'Contact anna.schmidt@uzsu.de today', 'anna.schmidt@uzsu.de today', 'today'],
    ['only the name before the dot of an address goes', 'Contact anna.schmidt@uzsu.de today', 'anna.', 'x '],
    ['the line would look the same on the card', 'Ｈall, ask amina@example.org', 'Ｈall', 'Hall'],
  ])('proposes nothing when %s', async (_what, line, old, next) => {
    await refusedOn([node('p', 'paragraph', line)], 'notion_change_text', { page: 'page-de', old, new: next }, 'hidden_change', HIDDEN);
  });

  it('takes "at eventbrite.com" for ordinary words, on the card and in memory', async () => {
    const { h, de } = await pageWith([node('p', 'paragraph', 'Register at eventbrite.com by 20 March')]);

    await ask(h, 'notion_change_text', DATE_CHANGE);
    const card = lastCard(h);
    // The "[.]" is the link rule of every card: no address is masked.
    expect(card.text).toBe('Change text on a Notion page\n\nSpring event\nDE\nBefore: Register at eventbrite[.]com by 20 March\nAfter: Register at eventbrite[.]com by 27 March');
    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toHaveLength(1);
    expect(await remembered(h)).toContain('The line now reads: Register at eventbrite.com by 27 March');
  });

  it.each<[string, string, string, string]>([
    ['a year', 'Budget 2026', '20', '21'],
    ['a day before a month', 'Treffen am 13. März', '3. März', '10. März'],
    ['the end of a room number', 'Room: Hall 12', 'Hall 1', 'Hall 2'],
    ['the start of a longer word', 'Hallway only', 'Hall', 'Room'],
    ['a decimal, after its point', 'Fee 3.5 EUR', '5', '6'],
    ['a decimal, before its point', 'Fee 3.5 EUR', '3', '4'],
    ['an amount with a decimal comma', 'Fee 12,50 EUR', '50', '60'],
    ['a date written with dots', 'Due 13.10.2026', '10', '11'],
    ['a date, which is no list mark in a paragraph', 'Start März', '3. März', '3. April'],
  ])('never replaces words inside %s', async (_what, line, old, next) => {
    await refusedOn([node('p', 'paragraph', line)], 'notion_change_text', { page: 'page-de', old, new: next }, 'not_found', `No line on the page reads "${old}". Read the page with get_knowledge_page and pass the words as they stand, or ask which line is meant. Nothing was proposed.`);
  });

  it('replaces a number that a full stop follows', async () => {
    const { h } = await pageWith([node('p', 'paragraph', 'Meet in room 2. Bring kites')]);

    await ask(h, 'notion_change_text', { page: 'page-de', old: '2', new: '3' });

    expect(lastCard(h).text).toBe('Change text on a Notion page\n\nSpring event\nDE\nBefore: Meet in room 2. Bring kites\nAfter: Meet in room 3. Bring kites');
  });

  it('keeps the list mark when the words with it stand on the page', async () => {
    const { h, de } = await pageWith([node('b', 'bulleted_list_item', 'Budget'), node('p', 'paragraph', '- Budget')]);

    await ask(h, 'notion_change_text', { page: 'page-de', old: '- Budget', new: '- Money' });
    await h.press(TG.amina, lastCard(h), DO_IT);

    expect(de.writes).toMatchObject([{ kind: 'change', blockId: 'p' }]);
  });

  it('keeps the joiners of an emoji and of a word in what is written, and an emoji joined on the card', async () => {
    const { h, de } = await pageWith([node('p', 'paragraph', '\u{1F469}\u200D\u{1F4BB} Dev meetup 20 March')]);

    await ask(h, 'notion_change_text', { page: 'page-de', old: '\u{1F469}\u200D\u{1F4BB} Dev meetup 20 March', new: '\u{1F469}\u200D\u{1F4BB} می\u200Cشود 27 March' });
    const card = lastCard(h);
    expect(card.text).toContain('After: \u{1F469}\u200D\u{1F4BB} ');
    await h.press(TG.amina, card, DO_IT);

    expect((de.writes[0] as unknown as { richText: { text: { content: string } }[] }).richText[0]!.text.content).toBe('\u{1F469}\u200D\u{1F4BB} می\u200Cشود 27 March');
  });

  it('writes nothing when the read right before the write finds other words', async () => {
    const { h, de } = await pageWith();
    await ask(h, 'notion_change_text', DATE_CHANGE);
    const card = lastCard(h);
    de.fresh.set('p-date', block('p-date', 'paragraph', 'Spring event is on 20 March in Hall C'));

    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toEqual([]);
    expect(shownCard(h, card).text).toBe(CHANGED);
  });

  it('builds what it writes from the block read right before the write', async () => {
    const { h, de } = await pageWith([node('p', 'paragraph', 'Meet on 20 March')]);
    await ask(h, 'notion_change_text', DATE_CHANGE);
    const card = lastCard(h);
    de.fresh.set('p', block('p', 'paragraph', [run('Meet on 20 March', { bold: true })]));

    await h.press(TG.amina, card, DO_IT);

    expect(de.writes).toMatchObject([{ richText: [{ text: { content: 'Meet on 27 March' }, annotations: { bold: true } }] }]);
  });

  it.each<[string, Record<string, unknown>]>([
    ['new words that are an address', { new: 'bob@example.org' }],
    ['a line that would hold a new address', { after: 'Meet bob@example.org' }],
  ])('writes nothing at the press from a card with %s', async (_what, held) => {
    const { h, de } = await pageWith([node('p', 'paragraph', 'Meet on 20 March')]);
    storedWith(h, held);
    await ask(h, 'notion_change_text', DATE_CHANGE);

    await h.press(TG.amina, lastCard(h), DO_IT);

    expect(de.writes).toEqual([]);
  });

  it('changes a line that already holds an address, masked on the card', async () => {
    const { h, de } = await pageWith([node('p', 'paragraph', 'Write to amina@example.org by 20 March')]);

    await ask(h, 'notion_change_text', DATE_CHANGE);
    const card = lastCard(h);
    expect(card.text).toBe('Change text on a Notion page\n\nSpring event\nDE\nBefore: Write to [redacted email] by 20 March\nAfter: Write to [redacted email] by 27 March');
    await h.press(TG.amina, card, DO_IT);
    const recent = await remembered(h);
    expect(recent).toContain('The line now reads: Write to [redacted email] by 27 March');
    expect(recent).not.toContain('amina@example.org');

    expect((de.writes[0] as unknown as { richText: { text: { content: string } }[] }).richText.map((item) => item.text.content)).toEqual(['Write to amina@example.org by 27 March']);
  });

  it.each<[string, NotionBlockNode]>([
    ['the line was reworded elsewhere', node('p-date', 'paragraph', 'Spring event is on 20 March, see the old plan')],
    ['the words became two formats', node('p-date', 'paragraph', [run('Spring event is on 20 '), run('March, see the plan', { bold: true })])],
  ])('writes nothing when %s since the card', async (_what, next) => {
    const { h, de, card } = await pressedAfter('notion_change_text', DATE_CHANGE, (nodes) => swap(nodes, 'p-date', next));

    expect(de.writes).toEqual([]);
    expect(shownCard(h, card).text).toBe(CHANGED);
  });
});

describe('the stored copy after a removal or a change whose re-read fails', () => {
  it.each<[string, unknown, string]>([
    ['notion_remove_text', { page: 'page-de', lines: [`${SECRET} on 20 March`] }, 'Venue: Hall B'],
    ['notion_change_text', { page: 'page-de', old: `${SECRET} on 20 March`, new: 'Party on 27 March' }, 'Venue: Hall B\nParty on 27 March'],
  ])('%s: the words taken away are not found any more', async (name, input, left) => {
    const { h, de, index } = await pageWith([node('v', 'paragraph', 'Venue: Hall B'), node('s', 'paragraph', `${SECRET} on 20 March`)]);
    await h.rawStore.upsertKnowledgePage({ ...PAGES[0]!, text: `Venue: Hall B\n${SECRET} on 20 March` });
    index.load(await h.rawStore.listKnowledgePages());
    de.pages = [];
    await ask(h, name, input);

    await h.press(TG.amina, lastCard(h), DO_IT);

    expect(de.writes).toHaveLength(1);
    expect(index.page('page-de', 'all')!.text).toBe(left);
    expect(index.search(SECRET, 'all')).toEqual([]);
    expect((await h.rawStore.listKnowledgePages()).find((page) => page.id === 'page-de')).toMatchObject({ text: left, editedAt: PAGES[0]!.editedAt });
    expect(logLines(h, 'notion_write')).toMatchObject([{ kind: name, pageId: 'page-de', outcome: 'done' }]);
    expect(h.logs.join('')).not.toContain(SECRET);
  });
});

describe('a waiting removal or change that a new card corrects', () => {
  const live = (h: Harness) => h.tg.cardsIn(TG.amina.id).filter((card) => shownCard(h, card).buttons.length > 0).map((card) => card.text.split('\n').slice(4).join('\n'));

  it('replaces a waiting change of the same words', async () => {
    const { h } = await pageWith();

    await ask(h, 'notion_change_text', DATE_CHANGE);
    await ask(h, 'notion_change_text', { ...DATE_CHANGE, new: '28 March' });

    expect(live(h)).toEqual(['Before: Spring event is on 20 March, see the plan\nAfter: Spring event is on 28 March, see the plan']);
  });

  it('replaces a waiting removal only when it takes all of its lines', async () => {
    const { h } = await pageWith();

    await ask(h, 'notion_remove_text', { page: 'page-de', lines: ['Budget'] });
    await ask(h, 'notion_remove_text', { page: 'page-de', lines: ['[TEST] line'] });
    expect(live(h)).toEqual(['Budget', '[TEST] line']);

    await ask(h, 'notion_remove_text', { page: 'page-de', lines: ['[TEST] line', 'Book the hall'] });
    expect(live(h)).toEqual(['Budget', '[TEST] line\nBook the hall']);
  });
});
