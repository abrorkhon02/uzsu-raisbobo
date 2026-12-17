import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { KnowledgeIndex } from '../../src/knowledge/index';
import { visibleLength } from '../../src/text';
import { knowledgePage } from '../helpers/fakeNotion';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { htmlProblem, privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const MEMBERS = -1001000000400;
const PAGES = [knowledgePage({ id: 'page-open', title: 'Member guide', text: 'Sign in at the portal.', publicUrl: 'https://uzsu.notion.site/page-open' })];

function index(): KnowledgeIndex {
  const built = new KnowledgeIndex();
  built.load(PAGES);
  built.applyListing('DE', PAGES.map((page) => ({ id: page.id, publicUrl: page.publicUrl })));
  return built;
}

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

async function harness(options: Parameters<typeof createHarness>[0] = {}): Promise<Harness> {
  const h = await createHarness({ register, ...options });
  h.tg.setStatus(MEMBERS, TG.member.id, 'member');
  return h;
}

const PADDING = Array.from({ length: 30 }, (_, i) => `- Note ${String(i).padStart(2, '0')}: padding that keeps the details long`).join('\n');
const WITH_DETAILS = `**Summary**\n---details---\n**Team**\n- Odil: lead\n${PADDING}`;

describe('a long plain fallback', () => {
  it('is split under 4096 characters with no button', async () => {
    const h = await harness();
    const links = Array.from({ length: 40 }, (_, i) => `[t${i}](https://example.com/${'x'.repeat(100)})`).join('\n');
    h.model.script(text(`${links}\n---details---\nMore.`));
    h.tg.failNext('sendMessage', 400, "Bad Request: can't parse entities: bad");

    await h.send(privateText(TG.amina, 'q'));

    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent.length).toBeGreaterThan(1);
    for (const message of sent) expect(String(message.payload.text).length).toBeLessThanOrEqual(4096);
    expect(sent.every((message) => message.payload.reply_markup === undefined)).toBe(true);
  });
});

describe('/access', () => {
  it('is split into messages of at most 4096 characters', async () => {
    const groups = Array.from({ length: 400 }, (_, i) => ({ key: `group-key-${String(i).padStart(4, '0')}`, chatId: -1002000000000 - i, country: 'DE' as const, kind: 'members' as const }));
    const h = await harness({ register: { ...register, groups: [...register.groups, ...groups] } });

    await h.send(privateText(TG.amina, '/access'));

    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent.length).toBeGreaterThan(1);
    for (const message of sent) {
      expect(visibleLength(String(message.payload.text))).toBeLessThanOrEqual(4096);
      expect(message.payload.parse_mode).toBe('HTML');
    }
  });
});

describe('member answers and Notion visibility', () => {
  it('shows the source as a URL button while the page is still member-visible, with the details in the quote', async () => {
    const h = await harness({ notion: true, knowledgeIndex: index() });
    h.model.script(tool('get_knowledge_page', { id: 'page-open' }), text(WITH_DETAILS));
    await h.send(privateText(TG.member, 'how do I sign in?'));
    const shown = h.tg.latestShown(TG.member.id);
    expect(shown.html).toContain('<blockquote expandable>');
    expect(shown.html).not.toContain('📄');
    expect(shown.buttons).toEqual([{ text: 'Member guide', url: 'https://uzsu.notion.site/page-open' }]);
  });

  it('drops a source that closed before the line was sent', async () => {
    const knowledgeIndex = index();
    const h = await harness({ notion: true, knowledgeIndex });
    // The page closes while the model is still answering, after its tool call.
    h.model.script(tool('get_knowledge_page', { id: 'page-open' }), () => {
      knowledgeIndex.forget('DE', ['page-open']);
      return text('Open the portal and sign in.');
    });
    await h.send(privateText(TG.member, 'how do I sign in?'));
    expect(h.tg.messagesTo(TG.member.id)[0]!.payload.text).toBe('Open the portal and sign in.');
  });

  it('drops a source that closes while the first part of a long summary goes out, and never sends an empty message', async () => {
    const knowledgeIndex = index();
    const h = await harness({ notion: true, knowledgeIndex });
    const summary = Array.from({ length: 120 }, (_, i) => `Summary line ${String(i).padStart(3, '0')} with enough words to fill the room`).join('\n');
    const details = Array.from({ length: 10 }, (_, i) => `- detail ${i} with enough words to pass the fold`);
    h.model.script(tool('get_knowledge_page', { id: 'page-open' }), text(`${summary}\n---details---\n${details.join('\n')}`));
    let calls = 0;
    h.tg.onCall = (method) => {
      if (method === 'sendMessage' && (calls += 1) === 1) knowledgeIndex.forget('DE', ['page-open']);
    };
    await h.send(privateText(TG.member, 'how do I sign in?'));

    const parts = h.tg.messagesTo(TG.member.id).map((message) => String(message.payload.text));
    expect(parts).toHaveLength(2);
    for (const part of parts) {
      expect(part.trim()).not.toBe('');
      expect(htmlProblem(part)).toBeNull();
      expect(part).not.toContain('notion.site');
    }
    expect(parts.at(-1)!.endsWith(`Summary line 119 with enough words to fill the room\n\n<blockquote expandable><b>Detailed answer</b>\n${details.map((item) => item.replace('- ', '• ')).join('\n')}</blockquote>`)).toBe(true);
  });
});

