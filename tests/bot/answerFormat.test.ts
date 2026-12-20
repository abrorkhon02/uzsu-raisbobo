import { afterAll, describe, expect, it } from 'vitest';
import { chatLine, contextOf } from '../helpers/context';
import type { AccessRegister } from '../../src/accessRegister';
import { lines, toast } from '../../src/copy';
import { KnowledgeIndex } from '../../src/knowledge/index';
import { knowledgePage } from '../helpers/fakeNotion';
import { text, tool, tools } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, callback, groupText, htmlProblem, privateText, type ShownMessage } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const MEMBERS = -1001000000400;
const PAGES = [
  knowledgePage({ id: 'page-open', title: 'Member guide', text: 'Sign in at the portal and open My card.', publicUrl: 'https://uzsu.notion.site/page-open' }),
  knowledgePage({ id: 'page-closed', title: 'Board budget', text: 'Sign in budget: 900 EUR for the board.' }),
];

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

const SUMMARY = '**4 people, 2 things open**: catering and the poster.';
const FILLER = Array.from({ length: 24 }, (_, i) => `- Note ${String(i).padStart(2, '0')}: padding that keeps the details long`).join('\n');
const FILLER_HTML = FILLER.replace(/^- (Note \d\d:)/gm, '• <b>$1</b>');
const DETAILS = `**Team**\n- Odil: lead\n- Jasurbek: logistics & more\n\n**Open**\n- Catering <due> 16 Dec\n\n**Notes**\n${FILLER}`;
const WITH_DETAILS = `${SUMMARY}\n---details---\n${DETAILS}`;
const DETAILS_HTML = `<b>Team</b>\n• <b>Odil:</b> lead\n• <b>Jasurbek:</b> logistics &amp; more\n\n<b>Open</b>\n• Catering &lt;due&gt; 16 Dec\n\n<b>Notes</b>\n${FILLER_HTML}`;
const SUMMARY_HTML = '<b>4 people, 2 things open</b>: catering and the poster.';

function buttons(message: ShownMessage): string[] {
  return message.buttons.map((button) => button.text);
}

const QUOTE_HTML = `${SUMMARY_HTML}\n\n<blockquote expandable><b>Details:</b>\n${DETAILS_HTML}</blockquote>`;

describe('summary and expandable details', () => {
  it('sends the summary and the details in one message, the details in an expandable quote, with no button', async () => {
    const h = await harness();
    h.model.script(text(WITH_DETAILS));

    await h.send(privateText(TG.amina, 'who is on the Bonn team?'));

    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.text).toBe(QUOTE_HTML);
    expect(sent[0]!.payload).toMatchObject({ parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
    expect(buttons(h.tg.latestShown(TG.amina.id))).toEqual([]);
  });

  it('puts the sources as URL buttons under the answer, with no sources text', async () => {
    const h = await harness({ notion: true, knowledgeIndex: index() });
    h.model.script(tool('get_knowledge_page', { id: 'page-closed' }), text(WITH_DETAILS));
    await h.send(privateText(TG.amina, 'q'));
    expect(h.tg.messagesTo(TG.amina.id)[0]!.payload.text).toBe(
      `${SUMMARY_HTML}\n\n<blockquote expandable><b>Details:</b>\n${DETAILS_HTML}</blockquote>`,
    );
    expect(h.tg.latestShown(TG.amina.id).buttons).toEqual([{ text: 'Board budget', url: 'https://www.notion.so/page-closed' }]);
  });

  it('sends an answer of 300 characters or less whole, with no quote', async () => {
    const h = await harness();
    h.model.script(text(`**Summary**\n---details---\n${'x'.repeat(270)}`));
    await h.send(privateText(TG.amina, 'q'));
    const html = h.tg.messagesTo(TG.amina.id)[0]!.payload.text as string;
    expect(html).not.toContain('blockquote');
    expect(html).toContain('x'.repeat(270));
  });

  it('splits a long answer without a marker into its first paragraph and a quote', async () => {
    const h = await harness();
    h.model.script(text(`First paragraph.\n\n${'Second paragraph. '.repeat(80)}`));
    await h.send(privateText(TG.amina, 'q'));
    const html = h.tg.messagesTo(TG.amina.id)[0]!.payload.text as string;
    expect(html.startsWith('First paragraph.\n\n<blockquote expandable><b>Details:</b>\nSecond paragraph.')).toBe(true);
    expect(html.endsWith('</blockquote>')).toBe(true);
  });

  it('closes and reopens the quote at every cut of a message past the limit, so each part is valid HTML', async () => {
    const h = await harness();
    const summary = Array.from({ length: 30 }, (_, i) => `Summary line ${i} with enough words to fill the room`).join('\n');
    const details = Array.from({ length: 40 }, (_, i) => `- Detail ${String(i).padStart(2, '0')}: ${'padding '.repeat(10)}`).join('\n');
    h.model.script(text(`${summary}\n---details---\n${details}`));

    await h.send(privateText(TG.amina, 'q'));

    const parts = h.tg.messagesTo(TG.amina.id).map((message) => message.payload.text as string);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.replace(/<[^>]*>/g, '').length).toBeLessThanOrEqual(4096);
      expect(htmlProblem(part)).toBeNull();
    }
    // The quote spans at least two parts, each opened and closed on its own.
    expect(parts.filter((part) => part.includes('<blockquote expandable>')).length).toBeGreaterThan(1);
    expect(parts[0]!.startsWith('Summary line 0 with enough words to fill the room\nSummary line 1')).toBe(true);
    expect(parts.slice(1).every((part) => part.startsWith('<blockquote expandable>') || !part.includes('<blockquote'))).toBe(true);
    expect(parts.at(-1)!.endsWith('</blockquote>')).toBe(true);
    expect(parts.join('')).toContain('Detail 00');
    expect(parts.join('')).toContain('Detail 20');
  });

  it('keeps a fenced chart in the details as one pre inside the collapsed quote', async () => {
    const h = await harness();
    const chart = ['  Root', '  ├─ DE | Amina', '  └─ UK | Bek', '', '  Key: | = lead'].join('\n');
    const details = ['**Org chart**', '```', chart, '```', '', ...Array.from({ length: 40 }, () => 'Note line.')].join('\n');
    h.model.script(text(`**Structure**\n---details---\n${details}`));

    await h.send(privateText(TG.amina, 'org chart?'));

    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent).toHaveLength(1);
    const html = sent[0]!.payload.text as string;
    expect(htmlProblem(html)).toBeNull();
    expect(html).toContain(`<blockquote expandable><b>Details:</b>\n<b>Org chart</b>\n<pre>${chart}</pre>`);
    expect(html.endsWith('</blockquote>')).toBe(true);
  });

  it('keeps a long fenced block in capped details valid, closing the pre before the ellipsis', async () => {
    const h = await harness();
    const rows = Array.from({ length: 400 }, (_, i) => `row ${String(i).padStart(3, '0')} ${'x'.repeat(20)}`).join('\n');
    h.model.script(text(`**Long**\n---details---\n\`\`\`\n${rows}\n\`\`\``));

    await h.send(privateText(TG.amina, 'the long chart'));

    const html = h.tg.messagesTo(TG.amina.id)[0]!.payload.text as string;
    expect(htmlProblem(html)).toBeNull();
    expect(html).toContain('<pre>row 000');
    expect(html).toMatch(/<\/pre>\n…<\/blockquote>$/);
  });

  it('keeps the full text in the plain resend when Telegram refuses the markup', async () => {
    const h = await harness();
    h.model.script(text(WITH_DETAILS));
    h.tg.failNext('sendMessage', 400, "Bad Request: can't parse entities: bad");
    await h.send(privateText(TG.amina, 'q'));
    const sent = h.tg.messagesTo(TG.amina.id);
    const plain = sent.map((message) => message.payload.text as string).join('\n');
    expect(sent[0]!.payload.parse_mode).toBeUndefined();
    expect(plain).toContain('4 people, 2 things open: catering and the poster.');
    expect(plain).toContain('Note 00');
    expect(plain).toContain('Note 23');
    expect(plain).not.toContain('<blockquote');
  });

  it('keeps the answer as people saw it in the history for follow-up questions', async () => {
    const h = await harness();
    h.model.script(text(WITH_DETAILS), text('Yes.'));
    await h.send(privateText(TG.amina, 'who is on the team?'));
    await h.send(privateText(TG.amina, 'and the budget?'));
    const recent = contextOf(h.model.requests[1]!).recent;
    expect(recent[0]).toBe(chatLine('Amina', 'who is on the team?'));
    expect(recent[1]).toBe(chatLine('RaisBobo (bot)', '4 people, 2 things open: catering and the poster.'));
    const answer = recent.join('\n');
    expect(answer).toContain('4 people, 2 things open: catering and the poster.');
    expect(answer).toContain('Note 23');
    expect(answer).not.toMatch(/<\/?(b|blockquote)/);
  });

  it('keeps fixed lines as plain text without a button', async () => {
    const h = await harness();
    h.model.script({ ...text('cut'), stop_reason: 'max_tokens' });
    await h.send(privateText(TG.amina, 'q'));
    const sent = h.tg.messagesTo(TG.amina.id);
    expect(lines.cutOff).toContain(sent[0]!.payload.text);
    expect(sent[0]!.payload.parse_mode).toBeUndefined();
  });
});

describe('old Details and More buttons', () => {
  it('answer a press as stale for an exec in private, an exec group, a member group, a member in private and a stranger, sending nothing', async () => {
    const h = await harness();
    h.model.repeat(text('ok'));
    await h.send(privateText(TG.amina, 'q'));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} q`));
    await h.send(groupText(TG.member, MEMBERS, `${BOT_MENTION} q`));
    await h.send(privateText(TG.member, 'q'));
    const presses = [
      callback(TG.amina, TG.amina.id, 'dt:oldentry1', h.tg.latestShown(TG.amina.id).messageId),
      callback(TG.amina, TG.amina.id, 'dm:oldentry1:1', h.tg.latestShown(TG.amina.id).messageId),
      callback(TG.bek, GROUP_ID, 'dt:oldentry1', h.tg.latestShown(GROUP_ID).messageId),
      callback(TG.member, MEMBERS, 'dt:oldentry1', h.tg.latestShown(MEMBERS).messageId),
      callback(TG.member, TG.member.id, 'dm:oldentry1:2', h.tg.latestShown(TG.member.id).messageId),
      callback(TG.stranger, TG.amina.id, 'dt:oldentry1', h.tg.latestShown(TG.amina.id).messageId),
    ];
    const shown = [TG.amina.id, GROUP_ID, MEMBERS, TG.member.id].map((id) => h.tg.messagesTo(id).length);

    for (const press of presses) await h.send(press);

    expect(h.tg.toasts).toEqual(Array(6).fill(toast.stale));
    expect([TG.amina.id, GROUP_ID, MEMBERS, TG.member.id].map((id) => h.tg.messagesTo(id).length)).toEqual(shown);
  });
});

describe('sources', () => {
  it('shows the opened pages as URL buttons under the summary, with the exec link and no sources text', async () => {
    const h = await harness({ notion: true, knowledgeIndex: index() });
    h.model.script(tool('get_knowledge_page', { id: 'page-closed' }), text('**900 EUR** for the board.'));

    await h.send(privateText(TG.amina, 'board budget?'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual(['900 EUR for the board.']);
    expect(h.tg.messagesTo(TG.amina.id)[0]!.payload.text).toBe('<b>900 EUR</b> for the board.');
    expect(h.tg.messagesTo(TG.amina.id)[0]!.payload.reply_markup).toEqual({
      inline_keyboard: [[{ text: 'Board budget', url: 'https://www.notion.so/page-closed' }]],
    });
  });

  it('falls back to the top search hits as buttons, keeping the model link in the text', async () => {
    const h = await harness({ notion: true, knowledgeIndex: index() });
    h.model.script(tool('search_knowledge', { query: 'sign in' }), text('Open [Member guide](https://www.notion.so/page-open).'));

    await h.send(privateText(TG.amina, 'how do I sign in?'));

    expect(h.tg.messagesTo(TG.amina.id)[0]!.payload.text).toBe(
      'Open <a href="https://www.notion.so/page-open">Member guide</a>.',
    );
    expect(h.tg.latestShown(TG.amina.id).buttons).toEqual([
      { text: 'Board budget', url: 'https://www.notion.so/page-closed' },
      { text: 'Member guide', url: 'https://www.notion.so/page-open' },
    ]);
  });

  it('gives a member only a page the member could read, with its published link as a button', async () => {
    const h = await harness({ notion: true, knowledgeIndex: index() });
    h.model.script(tools({ name: 'get_knowledge_page', input: { id: 'page-closed' } }, { name: 'get_knowledge_page', input: { id: 'page-open' } }), text('Sign in and open **My card**.'));

    await h.send(privateText(TG.member, 'how do I sign in?'));

    expect(h.tg.messagesTo(TG.member.id)[0]!.payload.text).toBe('Sign in and open <b>My card</b>.');
    expect(h.tg.messagesTo(TG.member.id)[0]!.payload.reply_markup).toEqual({
      inline_keyboard: [[{ text: 'Member guide', url: 'https://uzsu.notion.site/page-open' }]],
    });
  });

  it('shows no buttons when a member only reached a closed page', async () => {
    const h = await harness({ notion: true, knowledgeIndex: index() });
    h.model.script(tool('get_knowledge_page', { id: 'page-closed' }), text('I do not have that.'));
    await h.send(privateText(TG.member, 'board budget?'));
    expect(h.tg.messagesTo(TG.member.id)[0]!.payload.text).toBe('I do not have that.');
    expect(h.tg.messagesTo(TG.member.id)[0]!.payload.reply_markup).toBeUndefined();
  });

  it('keeps the source buttons when Telegram refuses the markup and the answer goes out as plain text', async () => {
    const h = await harness({ notion: true, knowledgeIndex: index() });
    h.model.script(tool('get_knowledge_page', { id: 'page-closed' }), text('**Bold** answer.'));
    h.tg.failNext('sendMessage', 400, "Bad Request: can't parse entities: bad");
    await h.send(privateText(TG.amina, 'q'));
    const shown = h.tg.latestShown(TG.amina.id);
    expect(shown.text).toBe('Bold answer.');
    expect(shown.html).not.toContain('<b>');
    expect(shown.buttons).toEqual([{ text: 'Board budget', url: 'https://www.notion.so/page-closed' }]);
  });

  it('leaves a confirmation card with its own buttons and adds no source buttons to it', async () => {
    const h = await harness({ notion: true, knowledgeIndex: index() });
    h.model.script(
      tool('get_knowledge_page', { id: 'page-closed' }),
      tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }),
      text('Done?'),
    );
    await h.send(privateText(TG.amina, 'move it'));
    const sent = h.tg.messagesTo(TG.amina.id);
    const card = sent.find((message) => String(message.payload.text).includes('Move due date to 30 Nov'))!;
    expect(h.tg.message(TG.amina.id, card.messageId!).buttons.map((button) => button.text)).toEqual(['✅ Do it', 'Cancel', 'Open OPS-12']);
    const answer = sent.find((message) => message.payload.text === 'Done?')!;
    expect(h.tg.message(TG.amina.id, answer.messageId!).buttons).toEqual([{ text: 'Board budget', url: 'https://www.notion.so/page-closed' }]);
  });

  it('puts three source buttons, one per row, on a long answer only on its last part', async () => {
    const pages = [
      knowledgePage({ id: 'p1', title: 'One', text: 'one', publicUrl: 'https://uzsu.notion.site/p1' }),
      knowledgePage({ id: 'p2', title: 'Two', text: 'two', publicUrl: 'https://uzsu.notion.site/p2' }),
      knowledgePage({ id: 'p3', title: 'Three', text: 'three', publicUrl: 'https://uzsu.notion.site/p3' }),
    ];
    const built = new KnowledgeIndex();
    built.load(pages);
    built.applyListing('DE', pages.map((page) => ({ id: page.id, publicUrl: page.publicUrl })));
    const h = await harness({ notion: true, knowledgeIndex: built });
    const summary = Array.from({ length: 40 }, (_, i) => `Summary line ${String(i).padStart(2, '0')} with enough words to fill the room`).join('\n');
    const details = Array.from({ length: 40 }, (_, i) => `- Detail ${String(i).padStart(2, '0')}: ${'padding '.repeat(10)}`).join('\n');
    h.model.script(
      tools(
        { name: 'get_knowledge_page', input: { id: 'p1' } },
        { name: 'get_knowledge_page', input: { id: 'p2' } },
        { name: 'get_knowledge_page', input: { id: 'p3' } },
      ),
      text(`${summary}\n---details---\n${details}`),
    );

    await h.send(privateText(TG.amina, 'q'));

    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent.length).toBeGreaterThan(1);
    expect(sent.slice(0, -1).every((message) => message.payload.reply_markup === undefined)).toBe(true);
    const keyboard = (sent.at(-1)!.payload.reply_markup as { inline_keyboard: unknown[][] }).inline_keyboard;
    expect(keyboard).toHaveLength(3);
    expect(keyboard.map((row) => row[0])).toEqual([
      { text: 'One', url: 'https://www.notion.so/p1' },
      { text: 'Two', url: 'https://www.notion.so/p2' },
      { text: 'Three', url: 'https://www.notion.so/p3' },
    ]);
    for (const message of sent) expect(String(message.payload.text)).not.toContain('📄');
  });
});

describe('markup Telegram refuses', () => {
  it('resends the part as plain text without markers and logs it', async () => {
    const h = await harness();
    h.model.script(text('**Bold** [Events](https://linear.app/a) here.'));
    h.tg.failNext('sendMessage', 400, "Bad Request: can't parse entities: Unsupported start tag");

    await h.send(privateText(TG.amina, 'q'));

    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.text).toBe('Bold [Events](https://linear.app/a) here.'.replace('[Events](https://linear.app/a)', 'Events (https://linear.app/a)'));
    expect(sent[0]!.payload.parse_mode).toBeUndefined();
    expect(h.logs.some((entry) => entry.includes('answer_html_rejected'))).toBe(true);
  });
});

describe('long details', () => {
  it('caps exec details at 3000 characters and member details at 1200', async () => {
    const h = await harness();
    const body = Array.from({ length: 300 }, (_, i) => `- line ${i}`).join('\n');
    h.model.script(text(`s\n---details---\n${body}`), text(`s\n---details---\n${body}`));
    await h.send(privateText(TG.amina, 'q'));
    await h.send(privateText(TG.member, 'q'));
    const quoted = (id: number): string => /<blockquote expandable>([\s\S]*)<\/blockquote>/.exec(h.tg.messagesTo(id)[0]!.payload.text as string)![1]!;
    expect(quoted(TG.amina.id).length).toBeLessThanOrEqual(3100);
    expect(quoted(TG.member.id).length).toBeLessThanOrEqual(1300);
    expect(quoted(TG.amina.id).endsWith('…')).toBe(true);
  });
});
