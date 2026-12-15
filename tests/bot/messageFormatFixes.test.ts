import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { sendBrief } from '../../src/brief/send';
import { toast } from '../../src/copy';
import { KnowledgeIndex } from '../../src/knowledge/index';
import { visibleLength } from '../../src/text';
import { knowledgePage } from '../helpers/fakeNotion';
import { text, tool, tools } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { detailsData } from '../../src/format/detailsStore';
import { BOT_MENTION, callback, groupText, privateText, type ShownMessage } from '../helpers/telegram';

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

async function press(h: Harness, who: Parameters<Harness['press']>[0], message: ShownMessage, label: string): Promise<void> {
  const data = message.buttons.find((button) => button.text === label)?.data;
  if (data === undefined) throw new Error(`no button ${label}`);
  await h.send(callback(who, message.chatId, data, message.messageId));
}

describe('a long plain fallback', () => {
  it('is split under 4096 characters with the Details button on the last part only', async () => {
    const h = await harness();
    const links = Array.from({ length: 40 }, (_, i) => `[t${i}](https://example.com/${'x'.repeat(100)})`).join('\n');
    h.model.script(text(`${links}\n---details---\nMore.`));
    h.tg.failNext('sendMessage', 400, "Bad Request: can't parse entities: bad");

    await h.send(privateText(TG.amina, 'q'));

    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent.length).toBeGreaterThan(1);
    for (const message of sent) expect(String(message.payload.text).length).toBeLessThanOrEqual(4096);
    expect(sent.slice(0, -1).every((message) => message.payload.reply_markup === undefined)).toBe(true);
    expect(sent.at(-1)!.payload.reply_markup).toBeDefined();
    expect(h.tg.latestShown(TG.amina.id).buttons.map((b) => b.text)).toEqual(['Details']);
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

describe('More', () => {
  it('works only on the message it was sent on', async () => {
    const h = await harness();
    h.model.script(text(WITH_DETAILS));
    await h.send(privateText(TG.amina, 'q'));
    const summary = h.tg.latestShown(TG.amina.id);
    const [id, entry] = [...h.app.details.entries()][0]!;
    entry.parts = ['One', 'Two'];
    await press(h, TG.amina, summary, 'Details');
    const first = h.tg.latestShown(TG.amina.id);
    const before = h.tg.messagesTo(TG.amina.id).length;

    await h.send(callback(TG.amina, first.chatId, `dm:${id}:1`, first.messageId + 500));
    expect(h.tg.toasts.at(-1)).toBe(toast.detailsExpired);
    expect(h.tg.messagesTo(TG.amina.id)).toHaveLength(before);

    await press(h, TG.amina, first, 'More');
    expect(h.tg.latestShown(TG.amina.id).html).toBe('Two');
  });
});

describe('access at the press', () => {
  it('uses a fresh membership answer, not the cached one', async () => {
    const h = await harness();
    h.model.script(text(WITH_DETAILS));
    await h.send(privateText(TG.amina, 'q'));
    const summary = h.tg.latestShown(TG.amina.id);
    // The cache still says exec; Telegram says she left.
    h.tg.setStatus(GROUP_ID, TG.amina.id, 'left');
    const before = h.tg.messagesTo(TG.amina.id).length;

    await press(h, TG.amina, summary, 'Details');

    expect(h.tg.toasts).toEqual([undefined]);
    expect(h.tg.messagesTo(TG.amina.id)).toHaveLength(before);
  });

  it('keeps exec details from a private-chat owner who is now only a member', async () => {
    const h = await harness();
    h.model.script(text(WITH_DETAILS));
    await h.send(privateText(TG.amina, 'q'));
    const summary = h.tg.latestShown(TG.amina.id);
    h.tg.setStatus(GROUP_ID, TG.amina.id, 'left');
    h.tg.setStatus(MEMBERS, TG.amina.id, 'member');
    const before = h.tg.messagesTo(TG.amina.id).length;

    await press(h, TG.amina, summary, 'Details');

    expect(h.tg.toasts).toEqual([undefined]);
    expect(h.tg.messagesTo(TG.amina.id)).toHaveLength(before);
  });

  it('asks again whether the presser is still in the group', async () => {
    const h = await harness();
    h.tg.setStatus(MEMBERS, TG.bek.id, 'member');
    h.model.script(text(WITH_DETAILS));
    await h.send(groupText(TG.member, MEMBERS, `${BOT_MENTION} q`));
    const summary = h.tg.latestShown(MEMBERS);
    h.tg.setStatus(MEMBERS, TG.bek.id, 'left');

    await press(h, TG.bek, summary, 'Details');

    expect(h.tg.toasts).toEqual([undefined]);
    expect(h.tg.messagesTo(MEMBERS)).toHaveLength(1);
  });
});

describe('member details and Notion visibility', () => {
  async function memberAnswer(h: Harness): Promise<ShownMessage> {
    h.model.script(tool('get_knowledge_page', { id: 'page-open' }), text(WITH_DETAILS));
    await h.send(privateText(TG.member, 'how do I sign in?'));
    return h.tg.latestShown(TG.member.id);
  }

  it('opens the details while the page is still member-visible', async () => {
    const h = await harness({ notion: true, knowledgeIndex: index() });
    const summary = await memberAnswer(h);
    expect(summary.html).toContain('📄 <a href="https://uzsu.notion.site/page-open">Member guide</a>');
    await press(h, TG.member, summary, 'Details');
    expect(h.tg.messagesTo(TG.member.id)).toHaveLength(2);
  });

  it('answers with the expiry toast and drops the entry once a page closed', async () => {
    const knowledgeIndex = index();
    const h = await harness({ notion: true, knowledgeIndex });
    const summary = await memberAnswer(h);
    knowledgeIndex.forget('DE', ['page-open']);

    await press(h, TG.member, summary, 'Details');

    expect(h.tg.toasts).toEqual([toast.detailsExpired]);
    expect(h.tg.messagesTo(TG.member.id)).toHaveLength(1);
    expect(h.app.details.size).toBe(0);
  });

  it('expires the details when a page the model read but did not cite closed', async () => {
    const ids = ['p1', 'p2', 'p3', 'p4'];
    const pages = ids.map((id) => knowledgePage({ id, title: `Guide ${id}`, text: 'Sign in at the portal.', publicUrl: `https://uzsu.notion.site/${id}` }));
    const built = new KnowledgeIndex();
    built.load(pages);
    built.applyListing('DE', pages.map((page) => ({ id: page.id, publicUrl: page.publicUrl })));
    const h = await harness({ notion: true, knowledgeIndex: built });
    // The runner takes three calls a round, so the fourth page is read in a second round.
    h.model.script(tools(...ids.slice(0, 3).map((id) => ({ name: 'get_knowledge_page', input: { id } }))), tool('get_knowledge_page', { id: 'p4' }), text(WITH_DETAILS));
    await h.send(privateText(TG.member, 'how do I sign in?'));
    const summary = h.tg.latestShown(TG.member.id);
    expect(summary.html).not.toContain('Guide p4');
    built.forget('DE', ['p4']);

    await press(h, TG.member, summary, 'Details');

    expect(h.tg.toasts).toEqual([toast.detailsExpired]);
    expect(h.tg.messagesTo(TG.member.id)).toHaveLength(1);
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
});

describe('the brief without the access register', () => {
  it('lets its recipient open the Details in their private chat', async () => {
    const h = await createHarness({ briefTelegramId: TG.dilnoza.id });
    await sendBrief(
      { api: h.app.bot.api, logger: h.logger, details: h.app.details, now: () => h.now.value.getTime() },
      TG.dilnoza.id,
      { summary: '<b>Brief</b>', details: '<b>Teams</b>\n• Ops', linearUrl: null },
    );
    const summary = h.tg.latestShown(TG.dilnoza.id);

    await press(h, TG.dilnoza, summary, 'Details');

    expect(h.tg.latestShown(TG.dilnoza.id).html).toBe('<b>Teams</b>\n• Ops');
  });

  it('does not extend to the Details of an earlier private assistant answer', async () => {
    const h = await createHarness({ briefTelegramId: TG.dilnoza.id });
    const id = h.app.details.add({ chatId: TG.dilnoza.id, askerId: TG.dilnoza.id, tier: 'exec', origin: 'answer', parts: ['Secret details'] }, h.now.value.getTime());
    const posted = await h.app.bot.api.sendMessage(TG.dilnoza.id, 'Earlier answer', { reply_markup: { inline_keyboard: [[{ text: 'Details', callback_data: detailsData(id) }]] } });
    h.app.details.get(id, h.now.value.getTime())!.summaryMessageId = posted.message_id;

    await press(h, TG.dilnoza, h.tg.latestShown(TG.dilnoza.id), 'Details');

    expect(h.tg.messagesTo(TG.dilnoza.id)).toHaveLength(1);
  });

  it('keeps it from anyone else', async () => {
    const h = await createHarness({ briefTelegramId: TG.dilnoza.id });
    await sendBrief(
      { api: h.app.bot.api, logger: h.logger, details: h.app.details, now: () => h.now.value.getTime() },
      TG.dilnoza.id,
      { summary: '<b>Brief</b>', details: '<b>Teams</b>', linearUrl: null },
    );
    const summary = h.tg.latestShown(TG.dilnoza.id);
    await press(h, TG.stranger, summary, 'Details');
    expect(h.tg.messagesTo(TG.dilnoza.id)).toHaveLength(1);
  });
});
