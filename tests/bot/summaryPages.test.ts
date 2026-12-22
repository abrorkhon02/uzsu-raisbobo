import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import type { AnswerPage, StructureRoleInput } from '../../src/store/types';
import { purgeAnswerPages } from '../../src/pages/answerPages';
import { startWebServer } from '../../src/web/server';
import { send, type Raw } from '../helpers/answerPageWeb';
import { post, signed, TOKEN } from '../helpers/chatWeb';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_INFOCOM = -1001000000701;
const DE_OPS = -1001000000703;
const PAGE_ID = 'summary-page-000000001';
const BODY = 'Amina agreed on the **spring poster**.';
/** What every refused page answers, whatever the reason. */
const REFUSED = '{"state":"not_available"}';

const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec', branch: 'DE', team: 'leadership' },
    { key: 'de-infocom', chatId: DE_INFOCOM, country: 'DE', kind: 'exec', branch: 'DE', team: 'infocom' },
    { key: 'de-ops', chatId: DE_OPS, country: 'DE', kind: 'exec', branch: 'DE', team: 'operations' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 200, maxAnswerTokens: 400 },
};

const role = (team: StructureRoleInput['team'], name = 'Amina'): StructureRoleInput => ({ name, branch: 'DE', team, role: 'Head of team', level: 'executive', toConfirm: false });

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

interface World {
  h: Harness;
  setRoles: (...roles: StructureRoleInput[]) => Promise<void>;
  open: (userId?: number) => Promise<Raw>;
  chat: (action: string, body: Record<string, unknown>) => Promise<Raw>;
}

/** A harness with Amina in the register and a server for its answer pages. */
async function world(): Promise<World> {
  const h = await createHarness({ register });
  if ((await h.rawStore.insertRegisterPerson({ name: 'Amina', telegramId: TG.amina.id, source: 'card', now: h.now.value })) === null) throw new Error('no register entry');
  const server = await startWebServer({
    port: 0,
    logger: h.logger,
    calendar: null,
    chat: { answer: { ...h.app.answerDeps, botUsername: () => h.app.bot.botInfo.username }, delivery: h.app.delivery, botToken: TOKEN, now: () => h.now.value },
    pages: { store: h.app.answerDeps.store, access: h.app.access, reads: h.app.answerDeps.memory, botToken: TOKEN, now: () => h.now.value },
  });
  closers.push(() => server.close());
  return {
    h,
    setRoles: (...roles) => h.rawStore.replaceStructureRoles('DE', roles, h.now.value, h.now.value).then(() => undefined),
    open: (userId = TG.amina.id) => send(server.port, 'POST', `/api/answers/${PAGE_ID}`, JSON.stringify({ initData: signed(h, userId) }), { 'content-type': 'application/json' }),
    chat: (action, body) => post(server.port, action, { initData: signed(h, TG.amina.id), ...body }),
  };
}

function summaryPage(h: Harness, over: Partial<AnswerPage> = {}): AnswerPage {
  return {
    id: PAGE_ID,
    chatId: TG.amina.id,
    askerId: TG.amina.id,
    threadId: null,
    requiredTier: 'exec',
    posted: false,
    question: 'What happened in InfoCom?',
    markdown: BODY,
    kind: 'summary',
    sourceChatIds: [DE_INFOCOM],
    createdAt: h.now.value,
    ...over,
  };
}

describe('who may open the page of a chat summary', () => {
  it('opens for an asker whose role allows the summary, without membership of the summarised chat', async () => {
    const { h, setRoles, open } = await world();
    await setRoles(role('infocom'));
    h.tg.setStatus(DE_INFOCOM, TG.amina.id, 'left');
    await h.rawStore.createAnswerPage(summaryPage(h));

    const reply = await open();

    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.body)).toMatchObject({ markdown: 'Amina agreed on the **spring poster**.' });
  });

  it('lists no sources, also when its row holds some', async () => {
    const { h, setRoles, open } = await world();
    await setRoles(role('infocom'));
    await h.rawStore.createAnswerPage(summaryPage(h));
    await h.rawStore.recordChatMessage({
      chatId: TG.amina.id,
      messageId: 5,
      conversationId: null,
      threadId: null,
      senderId: null,
      senderName: 'RaisBobo',
      chatTitle: null,
      date: h.now.value,
      text: 'Summary of Infocom.',
      answer: { replyTo: 4, askerId: TG.amina.id, tier: 'exec', rank: 'exec', card: false, pageId: PAGE_ID, sources: [{ title: 'Board budget', url: 'https://www.notion.so/page-closed', pageId: 'page-closed' }] },
    });

    const reply = await open();

    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.body)).not.toHaveProperty('sources');
  });

  it('closes when the asker loses the role that allowed the summary after it was made', async () => {
    const { h, setRoles, open } = await world();
    await setRoles(role('infocom'));
    h.tg.setStatus(DE_INFOCOM, TG.amina.id, 'left');
    await h.rawStore.createAnswerPage(summaryPage(h));
    expect((await open()).status).toBe(200);

    await setRoles();

    expect(await open()).toMatchObject({ status: 403, body: REFUSED });
  });

  it('closes when an asker allowed by membership alone leaves the summarised chat', async () => {
    const { h, setRoles, open } = await world();
    await setRoles(role('operations'));
    h.tg.setStatus(DE_INFOCOM, TG.amina.id, 'member');
    await h.rawStore.createAnswerPage(summaryPage(h));
    expect((await open()).status).toBe(200);

    h.tg.setStatus(DE_INFOCOM, TG.amina.id, 'left');

    expect(await open()).toMatchObject({ status: 403, body: REFUSED });
  });

  it('stays closed to a member of the summarised chat who has no role, as the summary itself would be', async () => {
    const { h, open } = await world();
    h.tg.setStatus(DE_INFOCOM, TG.amina.id, 'member');
    await h.rawStore.createAnswerPage(summaryPage(h));

    expect(await open()).toMatchObject({ status: 403, body: REFUSED });
  });

  it('closes a summary of several chats when one of them is lost', async () => {
    const { h, setRoles, open } = await world();
    h.tg.setStatus(DE_INFOCOM, TG.amina.id, 'left');
    h.tg.setStatus(DE_OPS, TG.amina.id, 'left');
    await h.rawStore.createAnswerPage(summaryPage(h, { sourceChatIds: [DE_INFOCOM, DE_OPS] }));
    await setRoles(role('infocom'), role('operations'));
    expect((await open()).status).toBe(200);

    await setRoles(role('infocom'));

    expect(await open()).toMatchObject({ status: 403, body: REFUSED });
  });

  it('stays closed to everyone but its asker, an exec who may summarise the chat included', async () => {
    const { h, setRoles, open } = await world();
    await h.rawStore.insertRegisterPerson({ name: 'Bek', telegramId: TG.bek.id, source: 'card', now: h.now.value });
    await setRoles(role('infocom'), role('infocom', 'Bek'));
    await h.rawStore.createAnswerPage(summaryPage(h));
    expect((await open()).status).toBe(200);

    expect(await open(TG.bek.id)).toMatchObject({ status: 403, body: REFUSED });
  });

  it('closes when the summarised chat is excluded from memory after it was made', async () => {
    const { h, setRoles, open } = await world();
    await setRoles(role('infocom'));
    await h.rawStore.createAnswerPage(summaryPage(h));
    expect((await open()).status).toBe(200);

    vi.spyOn(h.app.access, 'register', 'get').mockReturnValue({ ...register, memory: { exclude: [DE_INFOCOM] } });

    expect(await open()).toMatchObject({ status: 403, body: REFUSED });
  });

  it('closes when the asker no longer holds the rank it was made in', async () => {
    const { h, setRoles, open } = await world();
    await setRoles(role('infocom'));
    await h.rawStore.createAnswerPage(summaryPage(h));
    expect((await open()).status).toBe(200);

    for (const { chatId } of register.groups) h.tg.setStatus(chatId, TG.amina.id, 'left');

    expect(await open()).toMatchObject({ status: 403, body: REFUSED });
  });

  it('stays closed while the asker’s roles cannot be read', async () => {
    const { h, setRoles, open } = await world();
    await setRoles(role('infocom'));
    h.tg.setStatus(DE_INFOCOM, TG.amina.id, 'member');
    await h.rawStore.createAnswerPage(summaryPage(h));

    const broken = vi.spyOn(h.app.answerDeps.store, 'listStructureRoles').mockRejectedValue(new Error('database down'));
    const refused = await open();
    broken.mockRestore();

    expect(refused).toMatchObject({ status: 403, body: REFUSED });
    expect((await open()).status).toBe(200);
  });

  it('stays closed while Telegram cannot confirm the membership that allows it, even just after it could', async () => {
    const { h, setRoles, open } = await world();
    await setRoles(role('operations'));
    h.tg.setStatus(DE_INFOCOM, TG.amina.id, 'member');
    await h.rawStore.createAnswerPage(summaryPage(h));
    expect((await open()).status).toBe(200);

    h.tg.failNext('getChatMember', 500, 'Internal Server Error', DE_INFOCOM);

    expect(await open()).toMatchObject({ status: 403, body: REFUSED });
  });

  it('of a summary asked in a group opens for its asker there, not for another member, and closes when the asker leaves that group', async () => {
    const { h, setRoles, open } = await world();
    await h.rawStore.insertRegisterPerson({ name: 'Bek', telegramId: TG.bek.id, source: 'card', now: h.now.value });
    await setRoles(role('infocom'), role('infocom', 'Bek'));
    h.tg.setStatus(DE_INFOCOM, TG.amina.id, 'member');
    h.tg.setStatus(DE_INFOCOM, TG.bek.id, 'member');
    await h.rawStore.createAnswerPage(summaryPage(h, { chatId: DE_INFOCOM }));

    expect((await open()).status).toBe(200);
    expect(await open(TG.bek.id)).toMatchObject({ status: 403, body: REFUSED });
    h.tg.setStatus(DE_INFOCOM, TG.amina.id, 'left');
    expect(await open()).toMatchObject({ status: 403, body: REFUSED });
  });

  it('opens on its last instant of 30 days and is gone with its text once purged', async () => {
    const { h, setRoles, open } = await world();
    await setRoles(role('infocom'));
    const made = h.now.value;
    await h.rawStore.createAnswerPage(summaryPage(h));

    h.now.value = new Date(made.getTime() + 30 * 24 * 60 * 60 * 1000);
    expect((await open()).status).toBe(200);
    h.now.value = new Date(h.now.value.getTime() + 1);
    expect((await open()).status).toBe(410);
    await purgeAnswerPages({ store: h.rawStore, logger: h.logger, clock: () => h.now.value });

    expect(await h.rawStore.getAnswerPage(PAGE_ID)).toBeNull();
    const after = await open();
    expect(after.status).toBe(410);
    expect(after.body).not.toContain('spring poster');
  });
});

describe('Post to chat', () => {
  it('refuses an answer whose page is a summary and posts an ordinary one of the same person', async () => {
    const { h, setRoles, chat } = await world();
    await setRoles(role('infocom'));
    h.tg.setStatus(DE_OPS, TG.amina.id, 'member');
    h.tg.setStatus(DE_INFOCOM, TG.amina.id, 'member');
    const row = { chatId: TG.amina.id, threadId: null, conversationId: null, chatTitle: null, date: h.now.value };
    await h.rawStore.recordChatMessage({ ...row, messageId: 900, senderId: TG.amina.id, senderName: 'Amina', text: 'What happened?' });
    await h.rawStore.createAnswerPage(summaryPage(h));
    await h.rawStore.recordChatMessage({ ...row, messageId: 901, senderId: null, senderName: 'RaisBobo', text: 'Summary: de-infocom', answer: { replyTo: 900, askerId: TG.amina.id, tier: 'exec', rank: 'exec', card: false, pageId: PAGE_ID } });
    await h.rawStore.recordChatMessage({ ...row, messageId: 902, senderId: null, senderName: 'RaisBobo', text: 'The ladder is in the cellar.', answer: { replyTo: 900, askerId: TG.amina.id, tier: 'exec', rank: 'exec', card: false } });

    const refused = await chat('post', { answerId: 901, targetChatId: DE_OPS });
    const posted = await chat('post', { answerId: 902, targetChatId: DE_OPS });

    expect(refused).toMatchObject({ status: 403, body: REFUSED });
    expect(posted.status).toBe(200);
    expect(h.tg.textsTo(DE_OPS)).toEqual(['The ladder is in the cellar.']);
  });
});
