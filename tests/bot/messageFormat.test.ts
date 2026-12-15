import { afterAll, describe, expect, it } from 'vitest';
import { sendBrief } from '../../src/brief/send';
import type { BriefMessage, BriefProvider } from '../../src/brief/types';
import { execMenu, memberMenu, syncPrivateMenus } from '../../src/commandMenu';
import { assistantHelp, lines, toast } from '../../src/copy';
import { createLogger } from '../../src/logger';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { callback, privateText, type ShownMessage } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const COUNTS = { overdue: 1, dueToday: 0, stuck: 0, pulls: 0, failingCi: 0, healthDown: 0 };
const BUSY: BriefMessage = {
  summary: '<b>Morning, Tue 15 Dec.</b> Hello.\n\n<b>Linear</b> ⚠️ 1 overdue',
  details: '<i>Overdue</i>\n• <a href="https://linear.app/uzsu/issue/DEOP-151">DEOP-151</a> Catering quote · Odil · 2 d',
  linearUrl: 'https://linear.app/uzsu',
};
const providerOf = (message: BriefMessage): BriefProvider => ({ build: () => Promise.resolve({ message, counts: COUNTS }) });

const buttons = (message: ShownMessage): string[] => message.buttons.map((button) => button.text);

describe('the brief message', () => {
  it('sends the summary with Details and Open Linear, and Details sends the lists as a reply', async () => {
    const h: Harness = await createHarness({ brief: providerOf(BUSY), briefTelegramId: TG.amina.id });

    await h.send(privateText(TG.amina, '/brief'));

    const summary = h.tg.latestShown(TG.amina.id);
    expect(summary.html).toBe(BUSY.summary);
    expect(summary.buttons).toEqual([
      { text: 'Details', data: expect.stringMatching(/^dt:[\w-]+$/) as unknown as string },
      { text: 'Open Linear', url: 'https://linear.app/uzsu' },
    ]);
    expect(h.model.requests).toHaveLength(0);

    // Telegram sends the keyboard the message has with a press on it.
    const press = callback(TG.amina, summary.chatId, summary.buttons[0]!.data!, summary.messageId);
    Object.assign(press.callback_query!.message!, {
      reply_markup: { inline_keyboard: [[{ text: 'Details', callback_data: summary.buttons[0]!.data }, { text: 'Open Linear', url: 'https://linear.app/uzsu' }]] },
    });
    await h.send(press);

    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.payload.text).toBe(BUSY.details);
    expect(sent[1]!.payload).toMatchObject({ parse_mode: 'HTML', reply_parameters: { message_id: summary.messageId } });
    expect(h.tg.message(summary.chatId, summary.messageId).buttons).toEqual([{ text: 'Open Linear', url: 'https://linear.app/uzsu' }]);
  });

  it('has only the Open Linear button on a quiet day, and no keyboard without a workspace', async () => {
    const quiet = { summary: '<b>Linear</b> · all quiet', details: null, linearUrl: 'https://linear.app/uzsu' };
    const h = await createHarness({ brief: providerOf(quiet), briefTelegramId: TG.amina.id });
    await h.send(privateText(TG.amina, '/brief'));
    expect(buttons(h.tg.latestShown(TG.amina.id))).toEqual(['Open Linear']);

    const bare = await createHarness({ brief: providerOf({ ...quiet, linearUrl: null }), briefTelegramId: TG.amina.id });
    await bare.send(privateText(TG.amina, '/brief'));
    expect(bare.tg.latestShown(TG.amina.id).buttons).toEqual([]);
  });

  it('gives Details its own row and one link button per country when both countries have Linear data', async () => {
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
      { text: 'Details', data: expect.stringMatching(/^dt:[\w-]+$/) as unknown as string },
      { text: 'Linear DE', url: 'https://linear.app/uzsu-de' },
      { text: 'Linear UK', url: 'https://linear.app/uzsu-uk' },
    ]);

    const rows = (h.tg.messagesTo(TG.amina.id)[0]!.payload.reply_markup as { inline_keyboard: { text: string }[][] }).inline_keyboard;
    expect(rows.map((row) => row.map((button) => button.text))).toEqual([['Details'], ['Linear DE', 'Linear UK']]);

    const rowsOf = (shown: ReturnType<typeof h.tg.messagesTo>): string[][] =>
      (shown[0]!.payload.reply_markup as { inline_keyboard: { text: string }[][] }).inline_keyboard.map((row) => row.map((button) => button.text));

    const missingDe = await createHarness({
      brief: providerOf({ ...both, linearLinks: [{ label: 'Linear DE', url: 'http://linear.app/uzsu-de' }, { label: 'Linear UK', url: 'https://linear.app/uzsu-uk' }] }),
      briefTelegramId: TG.amina.id,
    });
    await missingDe.send(privateText(TG.amina, '/brief'));
    expect(rowsOf(missingDe.tg.messagesTo(TG.amina.id))).toEqual([['Details'], ['Linear UK']]);

    const none = await createHarness({
      brief: providerOf({ ...both, linearLinks: [{ label: 'Linear DE', url: 'http://linear.app/uzsu-de' }, { label: 'Linear UK', url: 'ftp://linear.app/uzsu-uk' }] }),
      briefTelegramId: TG.amina.id,
    });
    await none.send(privateText(TG.amina, '/brief'));
    expect(rowsOf(none.tg.messagesTo(TG.amina.id))).toEqual([['Details', 'Open Linear']]);
  });

  it('never makes a button of a link that is not https', async () => {
    const h = await createHarness({ brief: providerOf({ ...BUSY, linearUrl: 'http://linear.app/uzsu' }), briefTelegramId: TG.amina.id });
    await h.send(privateText(TG.amina, '/brief'));
    expect(buttons(h.tg.latestShown(TG.amina.id))).toEqual(['Details']);
  });

  it('is sent by the scheduled path the same way, and falls back to plain text when Telegram refuses the markup', async () => {
    const h = await createHarness();
    const logger = createLogger('silent');
    h.tg.failNext('sendMessage', 400, "Bad Request: can't parse entities: bad");

    await sendBrief({ api: h.app.bot.api, logger, details: h.app.details, now: () => h.now.value.getTime() }, TG.amina.id, BUSY);

    const shown = h.tg.latestShown(TG.amina.id);
    expect(shown.text).toBe('Morning, Tue 15 Dec. Hello.\n\nLinear ⚠️ 1 overdue');
    expect(buttons(shown)).toEqual(['Details', 'Open Linear']);
    expect(h.app.details.size).toBe(1);
  });

  it('keeps nothing in the details store when the send fails', async () => {
    const h = await createHarness();
    h.tg.failNext('sendMessage', 500, 'Internal Server Error');
    await expect(
      sendBrief({ api: h.app.bot.api, logger: createLogger('silent'), details: h.app.details, now: () => h.now.value.getTime() }, TG.amina.id, BUSY),
    ).rejects.toThrow();
    expect(h.app.details.size).toBe(0);
  });
});

describe('a long brief', () => {
  it('holds the lists in parts of at most 4096 characters, each followed by More', async () => {
    const rows = Array.from({ length: 200 }, (_, i) => `• DEOP-${i} ${'t'.repeat(40)} · Odil · 2 d`);
    const long: BriefMessage = { summary: '<b>Linear</b> · all quiet', details: `<b>⚠️ Overdue · 200</b>\n${rows.join('\n')}`, linearUrl: null };
    const h = await createHarness({ brief: providerOf(long), briefTelegramId: TG.amina.id });
    await h.send(privateText(TG.amina, '/brief'));
    const summary = h.tg.latestShown(TG.amina.id);

    await h.send(callback(TG.amina, summary.chatId, summary.buttons[0]!.data!, summary.messageId));

    const parts = h.tg.messagesTo(TG.amina.id).slice(1);
    expect(parts).toHaveLength(1);
    expect(String(parts[0]!.payload.text).length).toBeLessThanOrEqual(4096);
    expect(buttons(h.tg.latestShown(TG.amina.id))).toEqual(['More']);
  });
});

describe('start, help and the fixed lines', () => {
  it('says the exec start line and the assistant help as HTML', async () => {
    const h = await createHarness({ briefTelegramId: TG.amina.id });
    await h.send(privateText(TG.amina, '/start'));
    await h.send(privateText(TG.amina, '/help'));
    await h.send(privateText(TG.bek, '/help'));
    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent[0]!.payload.text).toBe('<b>Assalomu alaykum.</b> Ask me about UzSU or your Linear tasks. I propose, you press <b>Do it</b>.');
    expect(sent[1]!.payload.text).toBe(assistantHelp(true));
    expect(h.tg.messagesTo(TG.bek.id)[0]!.payload.text).toBe(assistantHelp(false));
    expect(assistantHelp(true)).toBe(
      [
        '<b>What I can do</b>',
        'Ask me about UzSU or your Linear tasks, here or with @ in a group. I propose, you press <b>Do it</b>.',
        '',
        '/deep: think harder, slower',
        '/brief: the morning brief now',
        '/tasks: your open tasks',
        '/help: this message',
      ].join('\n'),
    );
    expect(h.model.requests).toHaveLength(0);
  });

  it('says the member start line as HTML', () => {
    expect(lines.memberStart).toEqual(["<b>Assalomu alaykum.</b> I'm the grandpa of UzSU. Ask me about UzSU, short questions get short answers."]);
  });

  it('keeps the board wording of every fixed state', () => {
    expect([lines.rateLimited, lines.memberCapped, lines.budgetReached, lines.memberBudgetReached, lines.busy, lines.budgetHeld, lines.failed, lines.cutOff]).toEqual([
      ['⏳ 30 questions this hour. Grandpa needs his tea, back soon.'],
      ["🍵 That's all your questions for today. Tomorrow, inshallah."],
      ["💤 This month's budget is spent. Back when the month turns."],
      ["💤 This month's budget is spent. Back when the month turns."],
      ['🫖 Too many questions at once. Try again in a minute.'],
      ['🫖 Too many questions at once. Try again in a minute.'],
      ['⚠️ That did not work, and it is my fault. Try again in a bit.'],
      ['✂️ I ran out of room. Ask a narrower question.'],
    ]);
  });

  it('keeps the board toasts of a card and of Details', () => {
    expect(toast.expired).toBe('Too late, this card expired.');
    expect(toast.detailsExpired).toBe('These details expired, ask again.');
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
    expect(card.text).toBe('Move due date to 30 Nov\n\nBook the hall for the winter meetup (https://linear.app/example/issue/OPS-12) OPS-12');
    expect(card.html).toBe('Move due date to 30 Nov\n\nBook the hall for the winter meetup (https://linear.app/example/issue/OPS-12) OPS-12');
    expect(card.buttons.map((b) => b.text)).toEqual(['✅ Do it', 'Cancel']);
    expect(h.logs.some((entry) => entry.includes('answer_html_rejected'))).toBe(true);
  });
});

describe('the private command menus', () => {
  it('lists the member menu for every private chat and the exec menu in each exec chat', async () => {
    const h = await createHarness();
    const written = await syncPrivateMenus(h.app.bot.api, createLogger('silent'), { exec: [TG.amina.id, TG.bek.id], brief: [TG.amina.id], reminders: true });

    expect(written).toBe(true);
    expect(h.tg.commands.all_private_chats).toEqual([{ command: 'start', description: 'Meet RaisBobo' }]);
    expect(h.tg.commands[`chat:${TG.amina.id}`]!.map((c) => c.command)).toEqual(['start', 'deep', 'brief', 'tasks', 'help']);
    expect(h.tg.commands[`chat:${TG.bek.id}`]!.map((c) => c.command)).toEqual(['start', 'deep', 'tasks', 'help']);
    expect(h.tg.commands[`chat:${TG.amina.id}`]).toEqual([
      { command: 'start', description: 'Meet RaisBobo' },
      { command: 'deep', description: 'Think harder, slower' },
      { command: 'brief', description: 'Morning brief now' },
      { command: 'tasks', description: 'Your open tasks' },
      { command: 'help', description: 'What I can do' },
    ]);
    expect(await syncPrivateMenus(h.app.bot.api, createLogger('silent'), { exec: [TG.amina.id, TG.bek.id], brief: [TG.amina.id], reminders: true })).toBe(false);
    expect(memberMenu).toHaveLength(1);
    expect(execMenu(false, true)).toHaveLength(4);
  });

  it('leaves /tasks out of the exec menu when reminders are not configured', () => {
    expect(execMenu(true, false).map((c) => c.command)).toEqual(['start', 'deep', 'brief', 'help']);
  });

  it('logs an exec chat it cannot set and goes on with the rest', async () => {
    const h = await createHarness();
    h.tg.failNext('setMyCommands', 400, 'Bad Request: chat not found');
    await syncPrivateMenus(h.app.bot.api, h.logger, { exec: [TG.amina.id, TG.bek.id], brief: [], reminders: true });
    expect(h.logs.join('')).toContain('command_menu_failed');
    expect(Object.keys(h.tg.commands).sort()).toEqual([`chat:${TG.amina.id}`, `chat:${TG.bek.id}`].sort());
  });
});
