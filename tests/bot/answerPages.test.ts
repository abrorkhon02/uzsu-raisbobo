import { afterAll, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { OPEN_FULL_ANSWER_BUTTON } from '../../src/copy';
import { KnowledgeIndex } from '../../src/knowledge/index';
import { knowledgePage } from '../helpers/fakeNotion';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness, type HarnessOptions } from '../helpers/harness';
import { BOT_MENTION, groupText, privateText, topicText } from '../helpers/telegram';
import { CODE_WITHHELD_NOTICE } from '../../src/code/agent';
import type { CodeSource } from '../../src/github/code';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const MEMBERS = -1001000000400;
const ORIGIN = 'rais.example.org';
const PAGES = { origin: ORIGIN, shortName: 'rais_app' };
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

async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const h = await createHarness({ register, ...options });
  h.tg.setStatus(MEMBERS, TG.member.id, 'member');
  return h;
}

const SUMMARY = '**4 people, 2 things open**: catering and the poster.';
const SUMMARY_HTML = '<b>4 people, 2 things open</b>: catering and the poster.';
const NOTES = Array.from({ length: 24 }, (_, i) => `- Note ${String(i).padStart(2, '0')}: padding that keeps the details long`).join('\n');
const DETAILS = `**Team**\n- Odil: lead\n- Jasurbek: logistics\n\n**Notes**\n${NOTES}`;
const LONG = `${SUMMARY}\n---details---\n${DETAILS}`;
// Details that run past the exec cut of 3000 characters.
const HUGE_DETAILS = Array.from({ length: 120 }, (_, i) => `Paragraph ${String(i).padStart(3, '0')} of the full account, written out so it is long.`).join('\n\n');
const HUGE = `${SUMMARY}\n---details---\n${HUGE_DETAILS}`;
const QUESTION = 'who is on the Bonn team?';

const PAGE_URL = new RegExp(`^https://${ORIGIN.replace(/\./g, '\\.')}/a/([A-Za-z0-9_-]{22})$`);
const GROUP_URL = /^https:\/\/t\.me\/raisbobo_test_bot\/rais_app\?startapp=([A-Za-z0-9_-]{22})$/;

/** What the chat shows for the last answer: its texts and the buttons of its last message. */
function shown(h: Harness, chatId: number): { texts: string[]; htmls: string[]; buttons: ReturnType<Harness['tg']['latestShown']>['buttons'] } {
  return {
    texts: h.tg.textsTo(chatId),
    htmls: h.tg.messagesTo(chatId).map((message) => message.payload.text as string),
    buttons: h.tg.latestShown(chatId).buttons,
  };
}

describe('a long answer becomes a page', () => {
  it('in a private chat sends the summary and a Mini App button, and stores the whole answer under the id of the button', async () => {
    const h = await harness({ pages: PAGES });
    h.model.script(text(LONG));

    await h.send(privateText(TG.amina, QUESTION));

    const { htmls, buttons } = shown(h, TG.amina.id);
    expect(htmls).toEqual([SUMMARY_HTML]);
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toMatchObject({ text: OPEN_FULL_ANSWER_BUTTON });
    const id = PAGE_URL.exec(buttons[0]!.webApp ?? '')?.[1];
    expect(id).toBeDefined();
    const page = await h.rawStore.getAnswerPage(id!);
    expect(page).toMatchObject({
      id,
      chatId: TG.amina.id,
      askerId: TG.amina.id,
      threadId: null,
      requiredTier: 'exec',
      question: QUESTION,
      markdown: `${SUMMARY}\n\n${DETAILS}`,
    });
  });

  it('keeps a web link and only the label of a refused one on a page stored from a private chat', async () => {
    const h = await harness({ pages: PAGES });
    const links = '**Links**\n- Book with [the form](https://forms.example.com/book) or [the old one](https://rais:pw@evil.example.com/steal)\n- See [the issue](https://linear.app/uzsu/issue/OPS-1)';
    h.model.script(text(`${SUMMARY}\n---details---\n${links}\n\n**Notes**\n${NOTES}`));

    await h.send(privateText(TG.amina, `${QUESTION} And OPS-1?`));

    const id = PAGE_URL.exec(h.tg.latestShown(TG.amina.id).buttons[0]!.webApp!)![1]!;
    expect((await h.rawStore.getAnswerPage(id))!.markdown).toBe(
      `${SUMMARY}\n\n**Links**\n- Book with [the form](https://forms.example.com/book) or the old one\n- See [the issue](https://linear.app/uzsu/issue/OPS-1)\n\n**Notes**\n${NOTES}`,
    );
  });

  it('in a private chat records the page id on the row of the answer message', async () => {
    const h = await harness({ pages: PAGES });
    h.model.script(text(LONG));

    await h.send(privateText(TG.amina, QUESTION));

    const sent = h.tg.latestShown(TG.amina.id);
    const id = PAGE_URL.exec(sent.buttons[0]!.webApp!)![1]!;
    const rows = await h.app.memory.dmHistory(TG.amina.id, null, 'exec');
    expect(rows.filter((row) => row.pageId !== undefined).map((row) => ({ messageId: row.messageId, pageId: row.pageId }))).toEqual([
      { messageId: sent.messageId, pageId: id },
    ]);
  });

  it('in a private chat records the page id only on the row of the message that carried the button, when the markup of that message is refused and it goes out plain', async () => {
    const h = await harness({ pages: PAGES });
    const longSummary = Array.from({ length: 70 }, (_, i) => `Item ${String(i).padStart(2, '0')} of the summary keeps this first part of the answer long.`).join('\n\n');
    h.model.script(text(`${longSummary}\n---details---\n${DETAILS}`));
    let sends = 0;
    h.tg.onCall = (method) => {
      if (method !== 'sendMessage') return;
      sends += 1;
      if (sends === 2) h.tg.failNext('sendMessage', 400, "Bad Request: can't parse entities: Unsupported start tag");
    };

    await h.send(privateText(TG.amina, QUESTION));

    const sent = h.tg.latestShown(TG.amina.id);
    const id = PAGE_URL.exec(sent.buttons[0]!.webApp!)![1]!;
    const rows = await h.app.memory.dmHistory(TG.amina.id, null, 'exec');
    const answers = rows.filter((row) => row.bot);
    expect(answers.length).toBeGreaterThan(1);
    expect(h.logs.filter((line) => line.includes('answer_html_rejected'))).toHaveLength(1);
    expect(answers.filter((row) => row.pageId !== undefined).map((row) => ({ messageId: row.messageId, pageId: row.pageId }))).toEqual([
      { messageId: sent.messageId, pageId: id },
    ]);
  });

  it('stores details past the chat cut whole, and the chat gets the summary only', async () => {
    const h = await harness({ pages: PAGES });
    h.model.script(text(HUGE));

    await h.send(privateText(TG.amina, QUESTION));

    expect(shown(h, TG.amina.id).htmls).toEqual([SUMMARY_HTML]);
    const id = PAGE_URL.exec(h.tg.latestShown(TG.amina.id).buttons[0]!.webApp!)![1]!;
    const page = await h.rawStore.getAnswerPage(id);
    expect(page!.markdown).toBe(`${SUMMARY}\n\n${HUGE_DETAILS}`);
    expect(page!.markdown.length).toBeGreaterThan(3000);
  });

  it('in an exec group sends a url button that opens the Mini App, and records the group, the asker and the exec tier', async () => {
    const h = await harness({ pages: PAGES });
    h.model.script(text(LONG));

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} ${QUESTION}`));

    const { htmls, buttons } = shown(h, GROUP_ID);
    expect(htmls).toEqual([SUMMARY_HTML]);
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.text).toBe(OPEN_FULL_ANSWER_BUTTON);
    const id = GROUP_URL.exec(buttons[0]!.url ?? '')?.[1];
    expect(id).toBeDefined();
    expect(await h.rawStore.getAnswerPage(id!)).toMatchObject({ chatId: GROUP_ID, askerId: TG.amina.id, requiredTier: 'exec', posted: false });
  });

  it('records the topic the question was asked in', async () => {
    const h = await harness({ pages: PAGES });
    h.model.script(text(LONG));

    await h.send(topicText(TG.amina, GROUP_ID, 77, `${BOT_MENTION} ${QUESTION}`));

    const id = GROUP_URL.exec(h.tg.latestShown(GROUP_ID).buttons[0]!.url!)![1]!;
    expect(await h.rawStore.getAnswerPage(id)).toMatchObject({ chatId: GROUP_ID, threadId: 77 });
  });

  it('keeps the tier of the asker: member for a member and officer for an officer in the exec group', async () => {
    const member = await harness({ pages: PAGES });
    member.model.script(text(LONG));
    await member.send(groupText(TG.member, MEMBERS, `${BOT_MENTION} ${QUESTION}`));
    const memberId = GROUP_URL.exec(shown(member, MEMBERS).buttons[0]!.url!)![1]!;
    expect(await member.rawStore.getAnswerPage(memberId)).toMatchObject({ chatId: MEMBERS, askerId: TG.member.id, requiredTier: 'member' });

    // Olim sits in the exec group without being an exec, which makes the officer tier.
    const officer = await harness({ pages: PAGES });
    officer.model.script(text(LONG));
    await officer.send(groupText(TG.member, GROUP_ID, `${BOT_MENTION} ${QUESTION}`));
    const officerId = GROUP_URL.exec(shown(officer, GROUP_ID).buttons[0]!.url!)![1]!;
    expect(await officer.rawStore.getAnswerPage(officerId)).toMatchObject({ chatId: GROUP_ID, askerId: TG.member.id, requiredTier: 'officer' });
  });

  it('puts the page button above the source buttons', async () => {
    const pages = [knowledgePage({ id: 'page-open', title: 'Member guide', text: 'Sign in at the portal.', publicUrl: 'https://uzsu.notion.site/page-open' })];
    const index = new KnowledgeIndex();
    index.load(pages);
    index.applyListing('DE', pages.map((page) => ({ id: page.id, publicUrl: page.publicUrl })));
    const h = await harness({ pages: PAGES, notion: true, knowledgeIndex: index });
    h.model.script(tool('get_knowledge_page', { id: 'page-open' }), text(LONG));

    await h.send(privateText(TG.amina, QUESTION));

    const buttons = h.tg.latestShown(TG.amina.id).buttons;
    expect(buttons.map((button) => button.text)).toEqual([OPEN_FULL_ANSWER_BUTTON, 'Member guide']);
    expect(buttons[0]!.webApp).toMatch(PAGE_URL);
    expect(buttons[1]!.url).toBe('https://www.notion.so/page-open');
  });

  it('stays a normal chat answer when it is short, even with the pages on', async () => {
    const h = await harness({ pages: PAGES });
    h.model.script(text('Two things are open: catering and the poster.'));
    const stored = vi.spyOn(h.rawStore, 'createAnswerPage');

    await h.send(privateText(TG.amina, QUESTION));

    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Two things are open: catering and the poster.']);
    expect(h.tg.latestShown(TG.amina.id).buttons).toEqual([]);
    expect(stored).not.toHaveBeenCalled();
  });
});

describe('answers that do not need a page', () => {
  it('keeps short details in the chat quote, with the pages on and nothing stored', async () => {
    const h = await harness({ pages: PAGES });
    const details = '**Team**\n- Odil: lead\n- Jasurbek: logistics\n\nBoth are based in Bonn and answer to the same coordinator, so questions go to one place. ' + 'They meet every Monday to plan the week, share open items and decide who covers the weekend rota. '.repeat(3);
    h.model.script(text(`${SUMMARY}\n---details---\n${details}`));
    const stored = vi.spyOn(h.rawStore, 'createAnswerPage');

    await h.send(privateText(TG.amina, QUESTION));

    const html = h.tg.messagesTo(TG.amina.id).map((message) => message.payload.text as string);
    expect(html).toHaveLength(1);
    expect(html[0]).toContain('<blockquote expandable><b>Details:</b>\n<b>Team</b>');
    expect(h.tg.latestShown(TG.amina.id).buttons).toEqual([]);
    expect(stored).not.toHaveBeenCalled();
  });
});

describe('the stored question', () => {
  it('is cut to 300 characters', async () => {
    const h = await harness({ pages: PAGES });
    h.model.script(text(LONG));
    const question = `${'who is on the Bonn team and what do they do? '.repeat(10)}end`;

    await h.send(privateText(TG.amina, question));

    const id = PAGE_URL.exec(h.tg.latestShown(TG.amina.id).buttons[0]!.webApp!)![1]!;
    const stored = (await h.rawStore.getAnswerPage(id))!.question;
    expect(stored.length).toBeLessThanOrEqual(300);
    expect(stored.startsWith('who is on the Bonn team and what do they do?')).toBe(true);
    expect(stored).not.toContain('end');
  });
});

describe('a long answer that cannot be a page goes out as before', () => {
  async function plain(options: HarnessOptions, ask: (h: Harness) => Promise<void>): Promise<{ htmls: string[]; buttons: string[] }> {
    const h = await harness(options);
    h.model.script(text(LONG));
    await ask(h);
    return { htmls: shown(h, TG.amina.id).htmls, buttons: h.tg.latestShown(TG.amina.id).buttons.map((button) => button.text) };
  }
  const askPrivately = (h: Harness): Promise<void> => h.send(privateText(TG.amina, QUESTION));

  it('with no pages host set: the answer, details in the quote, and no button', async () => {
    const h = await harness();
    h.model.script(text(LONG));
    const stored = vi.spyOn(h.rawStore, 'createAnswerPage');

    await h.send(privateText(TG.amina, QUESTION));

    const html = h.tg.messagesTo(TG.amina.id).map((message) => message.payload.text as string);
    expect(html).toHaveLength(1);
    expect(html[0]).toContain('<blockquote expandable><b>Details:</b>\n<b>Team</b>');
    expect(html[0]!.startsWith(SUMMARY_HTML)).toBe(true);
    expect(h.tg.latestShown(TG.amina.id).buttons).toEqual([]);
    expect(stored).not.toHaveBeenCalled();
  });

  it('in a group without the Mini App short name: the same answer as with the pages off, and nothing stored', async () => {
    const off = await harness();
    off.model.script(text(LONG));
    await off.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} ${QUESTION}`));

    const h = await harness({ pages: { origin: ORIGIN } });
    h.model.script(text(LONG));
    const stored = vi.spyOn(h.rawStore, 'createAnswerPage');
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} ${QUESTION}`));

    expect(shown(h, GROUP_ID).htmls).toEqual(shown(off, GROUP_ID).htmls);
    expect(shown(h, GROUP_ID).htmls[0]).toContain('<blockquote expandable>');
    expect(h.tg.latestShown(GROUP_ID).buttons).toEqual([]);
    expect(stored).not.toHaveBeenCalled();
  });

  it('when the store throws: the same answer as with the pages off, logged without the question or the answer', async () => {
    const off = await plain({}, askPrivately);

    const h = await harness({ pages: PAGES });
    h.model.script(text(LONG));
    h.failStore('createAnswerPage');
    await h.send(privateText(TG.amina, QUESTION));

    expect({ htmls: shown(h, TG.amina.id).htmls, buttons: h.tg.latestShown(TG.amina.id).buttons.map((button) => button.text) }).toEqual(off);
    const events = h.logs.filter((line) => line.includes('answer_page_fallback'));
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0]!)).toMatchObject({ event: 'answer_page_fallback', reason: 'store_failed' });
    const all = h.logs.join('');
    expect(all).not.toContain('Bonn team');
    expect(all).not.toContain('catering');
    expect(all).not.toContain('Jasurbek');
  });
});

describe('a code answer is never a page', () => {
  it('goes out in the chat as the model wrote it, with no page and no button, even when long', async () => {
    const source: CodeSource = {
      tree: () => Promise.resolve({ paths: ['src/scan.ts'], truncated: false }),
      read: () => Promise.resolve({ text: 'export function scan() {}', fromLine: 1, toLine: 1, totalLines: 1, truncated: false }),
      search: () => Promise.resolve({ hits: [], fallback: false }),
      recent: () => Promise.resolve([]),
    };
    const h = await harness({ pages: PAGES, code: { source, repos: ['example-org/verifier-app'] } });
    h.model.script(tool('ask_code', { question: 'How does the scan work?' }), tool('code_read', { repo: 'verifier-app', path: 'src/scan.ts' }), text(LONG));
    const stored = vi.spyOn(h.rawStore, 'createAnswerPage');

    await h.send(privateText(TG.amina, 'how does the scan work?'));

    const html = h.tg.messagesTo(TG.amina.id).map((message) => message.payload.text as string);
    expect(html).toHaveLength(1);
    expect(html[0]).toContain('<blockquote expandable><b>Details:</b>');
    expect(html[0]).not.toContain(CODE_WITHHELD_NOTICE);
    expect(h.tg.latestShown(TG.amina.id).buttons).toEqual([]);
    expect(stored).not.toHaveBeenCalled();
  });
});
