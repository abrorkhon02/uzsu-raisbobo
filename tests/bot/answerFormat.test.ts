import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { lines, toast } from '../../src/copy';
import { DETAILS_TTL_MS } from '../../src/format/detailsStore';
import { KnowledgeIndex } from '../../src/knowledge/index';
import { knowledgePage } from '../helpers/fakeNotion';
import { text, tool, tools } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, HOUR, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, callback, groupText, privateText, user, type ShownMessage } from '../helpers/telegram';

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
const FILLER_HTML = FILLER.replace(/^- /gm, '• ');
const DETAILS = `**Team**\n- Odil: lead\n- Jasurbek: logistics & more\n\n**Open**\n- Catering <due> 16 Dec\n\n**Notes**\n${FILLER}`;
const WITH_DETAILS = `${SUMMARY}\n---details---\n${DETAILS}`;
const DETAILS_HTML = `<b>Team</b>\n• Odil: lead\n• Jasurbek: logistics &amp; more\n\n<b>Open</b>\n• Catering &lt;due&gt; 16 Dec\n\n<b>Notes</b>\n${FILLER_HTML}`;
const SUMMARY_HTML = '<b>4 people, 2 things open</b>: catering and the poster.';

function buttons(message: ShownMessage): string[] {
  return message.buttons.map((button) => button.text);
}

async function press(h: Harness, who: Parameters<Harness['press']>[0], message: ShownMessage, label: string, threadId?: number): Promise<void> {
  const data = message.buttons.find((button) => button.text === label)?.data;
  if (data === undefined) throw new Error(`no button ${label}`);
  await h.send(callback(who, message.chatId, data, message.messageId, threadId));
}

describe('summary and Details', () => {
  it('sends the summary as HTML with a Details button and holds the details back', async () => {
    const h = await harness();
    h.model.script(text(WITH_DETAILS));

    await h.send(privateText(TG.amina, 'who is on the Bonn team?'));

    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.text).toBe(SUMMARY_HTML);
    expect(sent[0]!.payload).toMatchObject({ parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
    expect(buttons(h.tg.latestShown(TG.amina.id))).toEqual(['Details']);
    expect(h.tg.latestShown(TG.amina.id).buttons[0]!.data).toMatch(/^dt:[\w-]+$/);
  });

  it('sends the details as a reply and takes the Details button off the summary', async () => {
    const h = await harness();
    h.model.script(text(WITH_DETAILS));
    await h.send(privateText(TG.amina, 'who is on the Bonn team?'));
    const summary = h.tg.latestShown(TG.amina.id);

    await press(h, TG.amina, summary, 'Details');

    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.payload).toMatchObject({
      text: DETAILS_HTML,
      parse_mode: 'HTML',
      reply_parameters: { message_id: summary.messageId, allow_sending_without_reply: true },
    });
    expect(sent[1]!.payload.reply_markup).toBeUndefined();
    expect(buttons(h.tg.message(TG.amina.id, summary.messageId))).toEqual([]);
    expect(h.tg.toasts).toEqual([undefined]);
  });

  it('sends nothing twice for a second press', async () => {
    const h = await harness();
    h.model.script(text(WITH_DETAILS));
    await h.send(privateText(TG.amina, 'q'));
    const summary = h.tg.latestShown(TG.amina.id);
    await press(h, TG.amina, summary, 'Details');
    await press(h, TG.amina, summary, 'Details');
    expect(h.tg.messagesTo(TG.amina.id)).toHaveLength(2);
  });

  it('gives a short answer no button and no details', async () => {
    const h = await harness();
    h.model.script(text('**Welcome Evening, 19 Dec**, 18:00 at Haus der Jugend.\nOdil leads it.'));
    await h.send(privateText(TG.amina, 'when?'));
    expect(h.tg.messagesTo(TG.amina.id)).toHaveLength(1);
    expect(buttons(h.tg.latestShown(TG.amina.id))).toEqual([]);
    expect(h.app.details.size).toBe(0);
  });

  it('splits a long answer without a marker into its first paragraph and details', async () => {
    const h = await harness();
    h.model.script(text(`First paragraph.\n\n${'Second paragraph. '.repeat(80)}`));
    await h.send(privateText(TG.amina, 'q'));
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['First paragraph.']);
    expect(buttons(h.tg.latestShown(TG.amina.id))).toEqual(['Details']);
  });

  it('sends a short marker answer whole in one message with no Details button and nothing stored', async () => {
    const h = await harness();
    h.model.script(text('**Summary**\n---details---\n- one\n- two'));
    await h.send(privateText(TG.amina, 'q'));
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Summary\n\n• one\n• two']);
    expect(buttons(h.tg.latestShown(TG.amina.id))).toEqual([]);
    expect(h.app.details.size).toBe(0);
  });

  it('keeps the full answer in the history for follow-up questions', async () => {
    const h = await harness();
    h.model.script(text(WITH_DETAILS), text('Yes.'));
    await h.send(privateText(TG.amina, 'who is on the team?'));
    await h.send(privateText(TG.amina, 'and the budget?'));
    const history = h.model.requests[1]!.messages;
    expect(history[1]).toEqual({ role: 'assistant', content: WITH_DETAILS });
  });

  it('keeps fixed lines as plain text without a button', async () => {
    const h = await harness();
    h.model.script({ ...text('cut'), stop_reason: 'max_tokens' });
    await h.send(privateText(TG.amina, 'q'));
    const sent = h.tg.messagesTo(TG.amina.id);
    expect(lines.cutOff).toContain(sent[0]!.payload.text);
    expect(sent[0]!.payload.parse_mode).toBeUndefined();
  });

  it('shows the toast of an expired entry after 24 hours and for an unknown id', async () => {
    const h = await harness();
    h.model.script(text(WITH_DETAILS));
    await h.send(privateText(TG.amina, 'q'));
    const summary = h.tg.latestShown(TG.amina.id);
    h.now.value = new Date(h.now.value.getTime() + DETAILS_TTL_MS + HOUR);

    await press(h, TG.amina, summary, 'Details');
    await h.send(callback(TG.amina, TG.amina.id, 'dt:nosuchid', summary.messageId));

    expect(h.tg.toasts).toEqual([toast.detailsExpired, toast.detailsExpired]);
    expect(h.tg.messagesTo(TG.amina.id)).toHaveLength(1);
  });
});

describe('who may open the details', () => {
  async function inGroup(): Promise<{ h: Harness; summary: ShownMessage }> {
    const h = await harness();
    h.model.script(text(WITH_DETAILS));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} who is on the team?`, { message_thread_id: 42, is_topic_message: true }));
    return { h, summary: h.tg.latestShown(GROUP_ID) };
  }

  it('lets the asker and any other exec open them in a group, in the same topic', async () => {
    const { h, summary } = await inGroup();
    expect(summary.threadId).toBe(42);

    await press(h, TG.bek, summary, 'Details', 42);

    const sent = h.tg.messagesTo(GROUP_ID);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.payload).toMatchObject({ text: DETAILS_HTML, message_thread_id: 42, reply_parameters: { message_id: summary.messageId } });
  });

  it('opens the details for another member of the group', async () => {
    const h = await harness();
    h.model.script(text(WITH_DETAILS));
    await h.send(groupText(TG.member, MEMBERS, `${BOT_MENTION} who is on the team?`));
    const summary = h.tg.latestShown(MEMBERS);
    h.tg.setStatus(MEMBERS, TG.bek.id, 'member');
    const other = TG.dilnoza;
    h.tg.setStatus(MEMBERS, other.id, 'member');
    // Dilnoza is an exec in the people list but not in the register; she is a plain member here.
    await press(h, other, summary, 'Details');
    expect(h.tg.toasts).toEqual([undefined]);
    expect(h.tg.messagesTo(MEMBERS)).toHaveLength(2);
    expect(buttons(h.tg.message(MEMBERS, summary.messageId))).toEqual([]);
  });

  it('answers a person without any access with nothing at all', async () => {
    const { h, summary } = await inGroup();
    await press(h, TG.stranger, summary, 'Details', 42);
    expect(h.tg.toasts).toEqual([undefined]);
    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(1);
  });

  it('lets the asking member open member details, and an exec too, and checks access at the press', async () => {
    const h = await harness();
    h.model.script(text(WITH_DETAILS), text(WITH_DETAILS));
    await h.send(groupText(TG.member, MEMBERS, `${BOT_MENTION} q`));
    const first = h.tg.latestShown(MEMBERS);
    await h.send(groupText(TG.member, MEMBERS, `${BOT_MENTION} again`));
    const second = h.tg.latestShown(MEMBERS);

    await press(h, TG.member, first, 'Details');
    expect(h.tg.messagesTo(MEMBERS)).toHaveLength(3);

    h.tg.setStatus(MEMBERS, TG.bek.id, 'member');
    await press(h, TG.bek, second, 'Details');
    expect(h.tg.messagesTo(MEMBERS)).toHaveLength(4);
  });

  it('sends nothing to a member who left the group before pressing', async () => {
    const h = await harness();
    const leaver = user(8002, 'Leaver');
    h.tg.setStatus(MEMBERS, leaver.id, 'member');
    h.model.script(text(WITH_DETAILS));
    await h.send(groupText(leaver, MEMBERS, `${BOT_MENTION} q`));
    const summary = h.tg.latestShown(MEMBERS);
    h.tg.setStatus(MEMBERS, leaver.id, 'left');
    h.now.value = new Date(h.now.value.getTime() + 2 * 60 * 1000);

    await press(h, leaver, summary, 'Details');

    expect(h.tg.toasts).toEqual([undefined]);
    expect(h.tg.messagesTo(MEMBERS)).toHaveLength(1);
  });

  it('opens exec details for anyone in the exec group', async () => {
    const { h, summary } = await inGroup();
    h.tg.setStatus(GROUP_ID, TG.member.id, 'member');
    await press(h, TG.member, summary, 'Details', 42);
    expect(h.tg.toasts).toEqual([undefined]);
    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(2);
  });
});

describe('More', () => {
  it('sends the next part as a reply with a More button until the last', async () => {
    const h = await harness();
    h.model.script(text(WITH_DETAILS));
    await h.send(privateText(TG.amina, 'q'));
    const summary = h.tg.latestShown(TG.amina.id);
    // The caps keep real details under one message; a stored entry of three parts exercises the paging.
    const [id, entry] = [...h.app.details.entries()][0]!;
    entry.parts = ['<b>One</b>', 'Two', 'Three'];

    await press(h, TG.amina, summary, 'Details');
    const first = h.tg.latestShown(TG.amina.id);
    expect(first.html).toBe('<b>One</b>');
    expect(buttons(first)).toEqual(['More']);

    await press(h, TG.amina, first, 'More');
    const second = h.tg.latestShown(TG.amina.id);
    expect(second.html).toBe('Two');
    expect(buttons(second)).toEqual(['More']);
    expect(buttons(h.tg.message(TG.amina.id, first.messageId))).toEqual([]);
    expect(h.tg.messagesTo(TG.amina.id)[2]!.payload).toMatchObject({ reply_parameters: { message_id: first.messageId } });

    await press(h, TG.amina, second, 'More');
    const third = h.tg.latestShown(TG.amina.id);
    expect(third.html).toBe('Three');
    expect(buttons(third)).toEqual([]);

    await h.send(callback(TG.amina, TG.amina.id, `dm:${id}:9`, third.messageId));
    expect(h.tg.toasts.at(-1)).toBe(toast.stale);
  });
});

describe('sources', () => {
  it('shows the opened pages as one quiet line under the summary, with the exec link', async () => {
    const h = await harness({ notion: true, knowledgeIndex: index() });
    h.model.script(tool('get_knowledge_page', { id: 'page-closed' }), text('**900 EUR** for the board.'));

    await h.send(privateText(TG.amina, 'board budget?'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual(['900 EUR for the board.\n\n📄 Board budget']);
    expect(h.tg.messagesTo(TG.amina.id)[0]!.payload.text).toBe(
      '<b>900 EUR</b> for the board.\n\n📄 <a href="https://www.notion.so/page-closed">Board budget</a>',
    );
  });

  it('falls back to the top search hits and keeps the line when the model linked the page itself', async () => {
    const h = await harness({ notion: true, knowledgeIndex: index() });
    h.model.script(tool('search_knowledge', { query: 'sign in' }), text('Open [Member guide](https://www.notion.so/page-open).'));

    await h.send(privateText(TG.amina, 'how do I sign in?'));

    expect(h.tg.messagesTo(TG.amina.id)[0]!.payload.text).toBe(
      'Open <a href="https://www.notion.so/page-open">Member guide</a>.\n\n📄 <a href="https://www.notion.so/page-closed">Board budget</a> · 📄 <a href="https://www.notion.so/page-open">Member guide</a>',
    );
  });

  it('gives a member only a page the member could read, with its published link', async () => {
    const h = await harness({ notion: true, knowledgeIndex: index() });
    h.model.script(tools({ name: 'get_knowledge_page', input: { id: 'page-closed' } }, { name: 'get_knowledge_page', input: { id: 'page-open' } }), text('Sign in and open **My card**.'));

    await h.send(privateText(TG.member, 'how do I sign in?'));

    expect(h.tg.messagesTo(TG.member.id)[0]!.payload.text).toBe(
      'Sign in and open <b>My card</b>.\n\n📄 <a href="https://uzsu.notion.site/page-open">Member guide</a>',
    );
  });

  it('shows no line when a member only reached a closed page', async () => {
    const h = await harness({ notion: true, knowledgeIndex: index() });
    h.model.script(tool('get_knowledge_page', { id: 'page-closed' }), text('I do not have that.'));
    await h.send(privateText(TG.member, 'board budget?'));
    expect(h.tg.messagesTo(TG.member.id)[0]!.payload.text).toBe('I do not have that.');
  });
});

describe('markup Telegram refuses', () => {
  it('resends the part as plain text without markers and logs it', async () => {
    const h = await harness();
    h.model.script(text('**Bold** [Events](https://a.example) here.'));
    h.tg.failNext('sendMessage', 400, "Bad Request: can't parse entities: Unsupported start tag");

    await h.send(privateText(TG.amina, 'q'));

    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.text).toBe('Bold [Events](https://a.example) here.'.replace('[Events](https://a.example)', 'Events (https://a.example)'));
    expect(sent[0]!.payload.parse_mode).toBeUndefined();
    expect(h.logs.some((entry) => entry.includes('answer_html_rejected'))).toBe(true);
  });

  it('keeps the Details button on a plain resend', async () => {
    const h = await harness();
    h.model.script(text(WITH_DETAILS));
    h.tg.failNext('sendMessage', 400, "Bad Request: can't parse entities: bad");
    await h.send(privateText(TG.amina, 'q'));
    expect(h.tg.latestShown(TG.amina.id).text).toBe('4 people, 2 things open: catering and the poster.');
    expect(buttons(h.tg.latestShown(TG.amina.id))).toEqual(['Details']);
  });
});

describe('long details', () => {
  it('caps exec details at 3000 characters and member details at 800', async () => {
    const h = await harness();
    const body = Array.from({ length: 300 }, (_, i) => `- line ${i}`).join('\n');
    h.model.script(text(`s\n---details---\n${body}`), text(`s\n---details---\n${body}`));
    await h.send(privateText(TG.amina, 'q'));
    await h.send(privateText(TG.member, 'q'));
    const [exec, member] = [...h.app.details.entries()].map(([, entry]) => entry);
    expect(exec!.parts.join('').length).toBeLessThanOrEqual(3100);
    expect(member!.parts.join('').length).toBeLessThanOrEqual(900);
    expect(exec!.parts.join('').endsWith('…')).toBe(true);
  });
});
