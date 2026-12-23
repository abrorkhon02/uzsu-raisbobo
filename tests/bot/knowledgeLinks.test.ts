import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { KnowledgeIndex } from '../../src/knowledge/index';
import { NotionError } from '../../src/notion/types';
import { FakeNotion, knowledgePage, notionPage } from '../helpers/fakeNotion';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const MEMBERS = -1001000000400;
const OPEN = '11111111-1111-4111-8111-111111111111';
const CLOSED = '22222222-2222-4222-8222-222222222222';
const NEW = '33333333-3333-4333-8333-333333333333';
const compact = (id: string): string => id.replaceAll('-', '');

const PAGES = [
  knowledgePage({ id: OPEN, title: 'Member guide', text: 'Sign in at the portal.', url: `https://www.notion.so/${compact(OPEN)}`, publicUrl: 'https://uzsu.notion.site/guide' }),
  knowledgePage({ id: CLOSED, title: 'Board budget', text: 'The board budget is 900 EUR.', url: `https://www.notion.so/${compact(CLOSED)}` }),
];

const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 20, maxAnswerTokens: 400 },
};

let de: FakeNotion;
let uk: FakeNotion;
let h: Harness;

beforeEach(async () => {
  de = new FakeNotion();
  uk = new FakeNotion();
  const index = new KnowledgeIndex(['DE', 'UK']);
  index.load(PAGES);
  index.applyListing('DE', PAGES.map((page) => ({ id: page.id, publicUrl: page.publicUrl })));
  h = await createHarness({
    register,
    notion: true,
    knowledgeIndex: index,
    notionSources: [
      { workspace: 'DE', notion: de },
      { workspace: 'UK', notion: uk },
    ],
  });
  h.tg.setStatus(MEMBERS, TG.member.id, 'member');
});

const lastResult = (): { content: Record<string, unknown>; isError: boolean } => {
  const block = h.model.toolResults(h.model.requests.length - 1)[0]!;
  return { content: JSON.parse(block.content as string) as Record<string, unknown>, isError: block.is_error === true };
};

describe('get_knowledge_page with a pasted Notion link', () => {
  it('opens an indexed page for an exec, with the workspace link', async () => {
    h.model.script(tool('get_knowledge_page', { id: `https://www.notion.so/uzsu/Board-budget-${compact(CLOSED)}?pvs=4` }), text('900 EUR.'));

    await h.send(privateText(TG.amina, 'what does this say?'));

    expect(lastResult()).toEqual({
      content: { cite: 's1', workspace: 'DE', title: 'Board budget', url: `https://www.notion.so/${compact(CLOSED)}`, text: 'The board budget is 900 EUR.', truncated: false },
      isError: false,
    });
    expect(de.pageReads).toEqual([]);
    expect(uk.pageReads).toEqual([]);
  });

  it('opens a member-visible page for a member, with the published link', async () => {
    h.model.script(tool('get_knowledge_page', { id: `https://www.notion.so/${compact(OPEN)}` }), text('Sign in.'));

    await h.send(privateText(TG.member, 'what does this say?'));

    expect(lastResult().content).toMatchObject({ title: 'Member guide', url: 'https://uzsu.notion.site/guide' });
    expect(h.tg.messagesTo(TG.member.id)[0]!.payload.text).not.toContain('📄');
    expect(h.tg.latestShown(TG.member.id).buttons).toEqual([{ text: 'DE · Member guide', url: 'https://uzsu.notion.site/guide' }]);
    expect(de.pageReads).toEqual([]);
  });

  it('refuses a page that is not member-visible for a member without reading Notion', async () => {
    h.model.script(tool('get_knowledge_page', { id: `https://www.notion.so/${compact(CLOSED)}` }), text('Not available.'));

    await h.send(privateText(TG.member, 'what does this say?'));

    expect(lastResult().isError).toBe(true);
    expect(lastResult().content).toEqual({ error: 'no knowledge page with that id among those this person may read; call search_knowledge to find pages' });
    expect(de.pageReads).toEqual([]);
    expect(uk.pageReads).toEqual([]);
  });

  it('refuses a page missing from the index for a member without reading Notion', async () => {
    de.unlisted.set(NEW, notionPage(NEW, '2026-12-16T10:00:00.000Z', 'Fresh page'));
    h.model.script(tool('get_knowledge_page', { id: `https://www.notion.so/${compact(NEW)}` }), text('Not available.'));

    await h.send(privateText(TG.member, 'what does this say?'));

    expect(lastResult().isError).toBe(true);
    expect(de.pageReads).toEqual([]);
    expect(de.reads).toEqual([]);
    expect(uk.pageReads).toEqual([]);
  });

  it('opens a page created since the last sync live for an exec, shows its link and stores nothing', async () => {
    const created = { ...notionPage(NEW, '2026-12-16T10:00:00.000Z', 'Fresh page'), url: `https://www.notion.so/Fresh-page-${compact(NEW)}` };
    de.unlisted.set(NEW, created);
    de.texts.set(NEW, 'Written this morning.');
    h.model.script(tool('get_knowledge_page', { id: `https://www.notion.so/Fresh-page-${compact(NEW)}` }), text('It says it was written this morning.'));

    await h.send(privateText(TG.amina, 'open this'));

    expect(lastResult()).toEqual({
      content: { cite: 's1', workspace: 'DE', title: 'Fresh page', url: created.url, text: 'Written this morning.', truncated: false },
      isError: false,
    });
    expect(h.tg.messagesTo(TG.amina.id)[0]!.payload.text).not.toContain('📄');
    expect(h.tg.latestShown(TG.amina.id).buttons).toEqual([{ text: 'DE · Fresh page', url: created.url }]);
    expect(await h.store.listKnowledgePages()).toEqual([]);
  });

  it('tries the workspaces in order and labels the page with the one that read it', async () => {
    de.unlisted.clear();
    uk.unlisted.set(NEW, notionPage(NEW, '2026-12-16T10:00:00.000Z', 'UK page'));
    uk.texts.set(NEW, 'x'.repeat(7000));
    h.model.script(tool('get_knowledge_page', { id: `https://www.notion.so/${compact(NEW)}` }), text('Long.'));

    await h.send(privateText(TG.amina, 'open this'));

    expect(de.pageReads).toEqual([NEW]);
    expect(uk.pageReads).toEqual([NEW]);
    const { content } = lastResult();
    expect(content).toMatchObject({ workspace: 'UK', title: 'UK page', truncated: true });
    expect((content.text as string).length).toBe(6000);
  });

  it('refuses a link no workspace can read', async () => {
    de.readErrors.set(NEW, new NotionError('gone', 404));
    h.model.script(tool('get_knowledge_page', { id: `https://www.notion.so/${compact(NEW)}` }), text('Not found.'));

    await h.send(privateText(TG.amina, 'open this'));

    expect(lastResult().isError).toBe(true);
  });

  it('refuses text that is neither a stored id nor a Notion link, without reading Notion', async () => {
    h.model.script(tool('get_knowledge_page', { id: `https://example.com/${compact(NEW)}` }), text('Not found.'));

    await h.send(privateText(TG.amina, 'open this'));

    expect(lastResult().isError).toBe(true);
    expect(de.pageReads).toEqual([]);
  });

  it('still opens a page by its stored id', async () => {
    h.model.script(tool('get_knowledge_page', { id: CLOSED }), text('900 EUR.'));

    await h.send(privateText(TG.amina, 'open it'));

    expect(lastResult().content).toMatchObject({ title: 'Board budget' });
  });
});
