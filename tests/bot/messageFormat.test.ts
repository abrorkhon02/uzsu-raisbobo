import { afterAll, describe, expect, it } from 'vitest';
import { sendBrief } from '../../src/brief/send';
import { runBriefTick } from '../../src/brief/schedule';
import type { BriefMessage, BriefProvider } from '../../src/brief/types';
import { execMenu, memberMenu, syncPrivateMenus } from '../../src/commandMenu';
import { assistantHelp, lines, memberCappedLine, toast } from '../../src/copy';
import { createLogger } from '../../src/logger';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { htmlProblem, privateText, type ShownMessage } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const CARD = { markdown: 'brief' };
const COUNTS = { overdue: 1, dueToday: 0, dueSoon: 0, stuck: 0, pulls: 0, failingCi: 0, healthDown: 0 };
const BUSY_DETAILS =
  '<blockquote expandable><b>Operations · Germany</b>\n<i>Overdue</i>\n• <a href="https://linear.app/uzsu/issue/DEOP-151">DEOP-151</a> Catering quote · Odil · 2 d late</blockquote>';
const BUSY: BriefMessage = {
  summary: '<b>Morning, Tue 15 Dec.</b> Hello.\n\n<b>Linear</b> ⚠️ 1 overdue',
  details: [BUSY_DETAILS],
  linearUrl: 'https://linear.app/uzsu',
};
const providerOf = (message: BriefMessage): BriefProvider => ({ build: () => Promise.resolve({ message, card: CARD, counts: COUNTS, tasksRead: true }) });

const buttons = (message: ShownMessage): string[] => message.buttons.map((button) => button.text);

describe('the brief message', () => {
  it('sends the summary with the lists in an expandable quote and an Open Linear button, and no Details button', async () => {
    const h: Harness = await createHarness({ brief: providerOf(BUSY), briefTelegramId: TG.amina.id });

    await h.send(privateText(TG.amina, '/brief'));

    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent).toHaveLength(1);
    const shown = h.tg.latestShown(TG.amina.id);
    expect(shown.html).toBe(`${BUSY.summary}\n\n${BUSY_DETAILS}`);
    expect(shown.buttons).toEqual([{ text: 'Open Linear', url: 'https://linear.app/uzsu' }]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('has only the Open Linear button on a quiet day, and no keyboard without a workspace', async () => {
    const quiet = { summary: '<b>Linear</b> · all quiet', details: [], linearUrl: 'https://linear.app/uzsu' };
    const h = await createHarness({ brief: providerOf(quiet), briefTelegramId: TG.amina.id });
    await h.send(privateText(TG.amina, '/brief'));
    expect(buttons(h.tg.latestShown(TG.amina.id))).toEqual(['Open Linear']);

    const bare = await createHarness({ brief: providerOf({ ...quiet, linearUrl: null }), briefTelegramId: TG.amina.id });
    await bare.send(privateText(TG.amina, '/brief'));
    expect(bare.tg.latestShown(TG.amina.id).buttons).toEqual([]);
  });

  it('gives one link button per country when both countries have Linear data', async () => {
    const both: BriefMessage = {
      ...BUSY,
      linearLinks: [
        { label: 'Linear DE', url: 'https://linear.app/uzsu-de' },
        { label: 'Linear UK', url: 'https://linear.app/uzsu-uk' },
      ],
    };
    const h = await createHarness({ brief: providerOf(both), briefTelegramId: TG.amina.id });
    await h.send(privateText(TG.amina, '/brief'));
    expect(h.tg.latestShown(TG.amina.id).buttons).toEqual([
      { text: 'Linear DE', url: 'https://linear.app/uzsu-de' },
      { text: 'Linear UK', url: 'https://linear.app/uzsu-uk' },
    ]);

    const missingDe = await createHarness({
      brief: providerOf({ ...both, linearLinks: [{ label: 'Linear DE', url: 'http://linear.app/uzsu-de' }, { label: 'Linear UK', url: 'https://linear.app/uzsu-uk' }] }),
      briefTelegramId: TG.amina.id,
    });
    await missingDe.send(privateText(TG.amina, '/brief'));
    expect(buttons(missingDe.tg.latestShown(TG.amina.id))).toEqual(['Linear UK']);

    const none = await createHarness({
      brief: providerOf({ ...both, linearLinks: [{ label: 'Linear DE', url: 'http://linear.app/uzsu-de' }, { label: 'Linear UK', url: 'ftp://linear.app/uzsu-uk' }] }),
      briefTelegramId: TG.amina.id,
    });
    await none.send(privateText(TG.amina, '/brief'));
    expect(buttons(none.tg.latestShown(TG.amina.id))).toEqual(['Open Linear']);
  });

  it('never makes a button of a link that is not https', async () => {
    const h = await createHarness({ brief: providerOf({ ...BUSY, linearUrl: 'http://linear.app/uzsu' }), briefTelegramId: TG.amina.id });
    await h.send(privateText(TG.amina, '/brief'));
    expect(buttons(h.tg.latestShown(TG.amina.id))).toEqual([]);
  });

  it('is sent by the scheduled tick the same way, and falls back to plain text when Telegram refuses the markup', async () => {
    const h = await createHarness();
    h.tg.failNext('sendMessage', 400, "Bad Request: can't parse entities: bad");

    const ran = await runBriefTick({
      store: h.store,
      clock: () => h.now.value,
      logger: h.logger,
      hour: 8,
      recipients: [TG.amina.id],
      build: () => Promise.resolve({ message: BUSY, card: CARD, counts: COUNTS, tasksRead: true }),
      send: (recipientId, message) => sendBrief({ api: h.app.bot.api, logger: h.logger }, recipientId, message),
    });

    expect(ran).toBe(true);
    const shown = h.tg.latestShown(TG.amina.id);
    expect(shown.text).toBe(
      'Morning, Tue 15 Dec. Hello.\n\nLinear ⚠️ 1 overdue\n\n> Operations · Germany\n> Overdue\n> • DEOP-151 (https://linear.app/uzsu/issue/DEOP-151) Catering quote · Odil · 2 d late',
    );
    expect(buttons(shown)).toEqual(['Open Linear']);
  });

  it('leaves out the quote when the details are blank', async () => {
    const h = await createHarness();
    await sendBrief({ api: h.app.bot.api, logger: h.logger }, TG.amina.id, { ...BUSY, details: ['  \n '] });
    expect(h.tg.messagesTo(TG.amina.id).map((message) => message.payload.text)).toEqual([BUSY.summary]);
  });
});

describe('a long brief', () => {
  const teamBlock = (team: number): string =>
    [
      `<blockquote expandable><b>Team ${team} · Germany</b>`,
      '<i>Overdue</i>',
      ...Array.from({ length: 10 }, (_, i) => `• <a href="https://linear.app/uzsu/issue/DEOP-${team}-${i}">DEOP-${team}-${i}</a> ${'t'.repeat(40)} · Odil · 2 d late`),
      '</blockquote>',
    ].join('\n');
  const blocks = Array.from({ length: 30 }, (_, i) => teamBlock(i));
  const long: BriefMessage = { summary: '<b>Linear</b> · all quiet', details: blocks, linearUrl: 'https://linear.app/uzsu' };

  it('packs whole team blocks per message, never cutting inside one, with the link button on the last', async () => {
    const h = await createHarness({ brief: providerOf(long), briefTelegramId: TG.amina.id });
    await h.send(privateText(TG.amina, '/brief'));

    const parts = h.tg.messagesTo(TG.amina.id);
    expect(parts.length).toBeGreaterThan(2);
    for (const [index, part] of parts.entries()) {
      const html = String(part.payload.text);
      expect(htmlProblem(html)).toBeNull();
      expect(html.replace(/<[^>]*>/g, '').length).toBeLessThanOrEqual(4096);
      if (index === 0) expect(html.startsWith('<b>Linear</b> · all quiet\n\n<blockquote expandable><b>Team 0 · Germany</b>')).toBe(true);
      else expect(html.startsWith('<blockquote expandable><b>Team ')).toBe(true);
      expect(html.endsWith('</blockquote>')).toBe(true);
      expect(html.split('<blockquote').length).toBe(html.split('</blockquote>').length);
      // Every message holds only whole blocks: splitting it on the blank line gives back known blocks.
      const pieces = index === 0 ? html.slice('<b>Linear</b> · all quiet\n\n'.length).split('\n\n') : html.split('\n\n');
      for (const piece of pieces) expect(blocks).toContain(piece);
    }
    expect(parts.slice(0, -1).every((part) => part.payload.reply_markup === undefined)).toBe(true);
    expect(buttons(h.tg.latestShown(TG.amina.id))).toEqual(['Open Linear']);
  });

  it('splits a single team block only when it alone is larger than the message limit', async () => {
    const huge = `<blockquote expandable><b>Huge</b>\n${Array.from({ length: 400 }, (_, i) => `• DEOP-${i} ${'t'.repeat(50)}`).join('\n')}</blockquote>`;
    const h = await createHarness();
    await sendBrief({ api: h.app.bot.api, logger: h.logger }, TG.amina.id, { summary: '<b>Linear</b> · all quiet', details: [huge], linearUrl: null });
    const parts = h.tg.messagesTo(TG.amina.id);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      const html = String(part.payload.text);
      expect(htmlProblem(html)).toBeNull();
      expect(html.replace(/<[^>]*>/g, '').length).toBeLessThanOrEqual(4096);
    }
  });

  it('is not sent again by the next tick when a later part failed after the first went out', async () => {
    const h = await createHarness();
    let calls = 0;
    h.tg.onCall = (method) => {
      if (method === 'sendMessage' && (calls += 1) === 2) h.tg.failNext('sendMessage', 500, 'Internal Server Error');
    };
    const tick = (): Promise<boolean> =>
      runBriefTick({
        store: h.store,
        clock: () => h.now.value,
        logger: h.logger,
        hour: 8,
        recipients: [TG.amina.id],
        build: () => Promise.resolve({ message: long, card: CARD, counts: COUNTS, tasksRead: true }),
        send: (recipientId, message) => sendBrief({ api: h.app.bot.api, logger: h.logger }, recipientId, message),
      });

    expect(await tick()).toBe(true);
    const delivered = h.tg.messagesTo(TG.amina.id).length;
    expect(delivered).toBe(1);
    expect(await tick()).toBe(false);
    expect(h.tg.messagesTo(TG.amina.id)).toHaveLength(delivered);
    expect(h.logs.some((entry) => entry.includes('brief_part_failed'))).toBe(true);
  });

  it('is not sent again by the next tick when the first part went out as plain text and its next chunk failed', async () => {
    const h = await createHarness();
    const linked = Array.from({ length: 150 }, (_, i) => `<a href="https://linear.app/uzsu/issue/DEOP-${1000 + i}">DEOP-${1000 + i}</a> Catering quote`).join('\n');
    const message: BriefMessage = { summary: linked, details: [], linearUrl: null };
    h.tg.failNext('sendMessage', 400, "Bad Request: can't parse entities: bad");
    let calls = 0;
    h.tg.onCall = (method) => {
      if (method === 'sendMessage' && (calls += 1) === 3) h.tg.failNext('sendMessage', 500, 'Internal Server Error');
    };
    const tick = (): Promise<boolean> =>
      runBriefTick({
        store: h.store,
        clock: () => h.now.value,
        logger: h.logger,
        hour: 8,
        recipients: [TG.amina.id],
        build: () => Promise.resolve({ message, card: CARD, counts: COUNTS, tasksRead: true }),
        send: (recipientId, sent) => sendBrief({ api: h.app.bot.api, logger: h.logger }, recipientId, sent),
      });

    expect(await tick()).toBe(true);
    expect(h.tg.messagesTo(TG.amina.id)).toHaveLength(1);
    expect(await tick()).toBe(false);
    expect(h.tg.messagesTo(TG.amina.id)).toHaveLength(1);
    expect(h.logs.some((entry) => entry.includes('brief_part_failed'))).toBe(true);
  });

  it('stops /brief after the first part once the asker has left the exec group', async () => {
    const h = await createHarness({ brief: providerOf(long), briefTelegramId: TG.amina.id });
    h.tg.onCall = (method) => {
      if (method === 'sendMessage') h.tg.setStatus(GROUP_ID, TG.amina.id, 'left');
    };

    await h.send(privateText(TG.amina, '/brief'));

    expect(h.tg.messagesTo(TG.amina.id)).toHaveLength(1);
  });
});

describe('start, help and the fixed lines', () => {
  it('says the exec start line and the assistant help as HTML', async () => {
    const h = await createHarness({ briefTelegramId: TG.amina.id });
    await h.send(privateText(TG.amina, '/start'));
    await h.send(privateText(TG.amina, '/help'));
    await h.send(privateText(TG.bek, '/help'));
    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent[0]!.payload.text).toBe('<b>Assalomu alaykum.</b> Ask me about UzSU or your Linear tasks. I propose, you confirm.');
    expect(sent[1]!.payload.text).toBe(assistantHelp(true));
    expect(h.tg.messagesTo(TG.bek.id)[0]!.payload.text).toBe(assistantHelp(false));
    expect(assistantHelp(true)).toBe(
      [
        '<b>What I can do</b>',
        'Ask me about UzSU or your Linear tasks, here or with @ in a group. I propose, you confirm.',
        '',
        '/deep: think harder, slower',
        '/brief: the morning brief now',
        '/tasks: your open tasks',
        '/skills: everything you can send',
        '/whatsnew: what is new in Rais (or a version such as 0.1)',
        '/help: this message',
      ].join('\n'),
    );
    expect(h.model.requests).toHaveLength(0);
  });

  it('says the member start line as HTML', () => {
    expect(lines.memberStart).toEqual(["<b>Assalomu alaykum.</b> I'm Rais, the elder of UzSU. Ask me about UzSU, short questions get short answers."]);
  });

  it('keeps the board wording of every fixed state', () => {
    expect([lines.rateLimited, lines.budgetReached, lines.memberBudgetReached, lines.busy, lines.budgetHeld, lines.failed, lines.cutOff]).toEqual([
      ['⏳ 30 questions this hour. Rais needs his tea, back soon.'],
      ["💤 This month's budget is spent. Back when the month turns."],
      [
        '🧾 Rais is doing his taxes. Come back later, and bring a calculator.',
        '🧾 Rais is buried in receipts doing his taxes. Ask me again later.',
        '🧾 Doing my taxes. Every answer this month is already declared. Come back later.',
      ],
      ['🫖 Too many questions at once. Try again in a minute.'],
      ['🫖 Too many questions at once. Try again in a minute.'],
      ['⚠️ That did not work, and it is my fault. Try again in a bit.'],
      ['✂️ I ran out of room. Ask a narrower question.'],
    ]);
  });

  it('puts the configured limit in every variant of the member cap line', () => {
    const variants = [0, 1, 2].map((index) => memberCappedLine(7, (options) => options[index]!));
    expect(variants).toEqual([
      "🍵 That's your 7 questions for today. Even my doctor asks fewer. Tomorrow, inshallah.",
      "🍵 7 questions. I admire the curiosity, and I'll admire it again tomorrow.",
      "🍵 You've used all 7 for today. I'd answer more, but my tea went cold three questions ago. Tomorrow.",
    ]);
  });

  it('keeps the board toast of a card', () => {
    expect(toast.expired).toBe('Too late, this card expired.');
  });
});

describe('a confirmation card that Telegram refuses as HTML', () => {
  it('is resent as plain text with its buttons, and the failure is logged', async () => {
    const h = await createHarness();
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('Card is waiting.'));
    // The next send is the card: the model's answer follows it.
    h.tg.failNext('sendMessage', 400, "Bad Request: can't parse entities: bad");
    await h.send(privateText(TG.amina, 'please'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(card.text).toBe('Move due date to 30 Nov (was 20 Nov)\n\nBook the hall for the winter meetup (https://linear.app/example/issue/OPS-12) OPS-12');
    expect(card.html).toBe('Move due date to 30 Nov (was 20 Nov)\n\nBook the hall for the winter meetup (https://linear.app/example/issue/OPS-12) OPS-12');
    expect(card.buttons.map((b) => b.text)).toEqual(['✅ Do it', 'Cancel', 'Open OPS-12']);
    expect(h.logs.some((entry) => entry.includes('answer_html_rejected'))).toBe(true);
  });
});

describe('the private command menus', () => {
  it('lists the member menu for every private chat and the exec menu in each exec chat', async () => {
    const h = await createHarness();
    const written = await syncPrivateMenus(h.app.bot.api, createLogger('silent'), { exec: [TG.amina.id, TG.bek.id], brief: [TG.amina.id], reminders: true });

    expect(written).toBe(true);
    expect(h.tg.commands.all_private_chats).toEqual([
      { command: 'start', description: 'Meet RaisBobo' },
      { command: 'skills', description: 'Everything Rais can do' },
      { command: 'whatsnew', description: 'What is new in Rais' },
    ]);
    expect(h.tg.commands.all_group_chats).toEqual([{ command: 'whatsnew', description: 'What is new in Rais' }]);
    expect(h.tg.commands[`chat:${TG.amina.id}`]!.map((c) => c.command)).toEqual(['start', 'deep', 'brief', 'tasks', 'skills', 'whatsnew', 'help']);
    expect(h.tg.commands[`chat:${TG.bek.id}`]!.map((c) => c.command)).toEqual(['start', 'deep', 'tasks', 'skills', 'whatsnew', 'help']);
    expect(h.tg.commands[`chat:${TG.amina.id}`]).toEqual([
      { command: 'start', description: 'Meet RaisBobo' },
      { command: 'deep', description: 'Think harder, slower' },
      { command: 'brief', description: 'Morning brief now' },
      { command: 'tasks', description: 'Your open tasks' },
      { command: 'skills', description: 'Everything Rais can do' },
      { command: 'whatsnew', description: 'What is new in Rais' },
      { command: 'help', description: 'What I can do' },
    ]);
    expect(await syncPrivateMenus(h.app.bot.api, createLogger('silent'), { exec: [TG.amina.id, TG.bek.id], brief: [TG.amina.id], reminders: true })).toBe(false);
    expect(memberMenu).toHaveLength(3);
    expect(execMenu(false, true)).toHaveLength(6);
  });

  it('leaves /tasks out of the exec menu when reminders are not configured', () => {
    expect(execMenu(true, false).map((c) => c.command)).toEqual(['start', 'deep', 'brief', 'skills', 'whatsnew', 'help']);
  });

  it('logs an exec chat it cannot set and goes on with the rest', async () => {
    const h = await createHarness();
    h.tg.failNext('setMyCommands', 400, 'Bad Request: chat not found');
    await syncPrivateMenus(h.app.bot.api, h.logger, { exec: [TG.amina.id, TG.bek.id], brief: [], reminders: true });
    expect(h.logs.join('')).toContain('command_menu_failed');
    expect(Object.keys(h.tg.commands).sort()).toEqual(['all_group_chats', `chat:${TG.amina.id}`, `chat:${TG.bek.id}`].sort());
  });
});
