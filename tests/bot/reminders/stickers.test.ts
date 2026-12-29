import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { StickerConfig } from '../../../src/stickers/config';
import { createHarness, GROUP, LINEAR_IDS, makeIssue, press, qid, testPrisma, TG, usingPrisma, type Harness, type HarnessOptions } from '../../helpers/reminderHarness';
import { privateText, type ShownMessage } from '../../helpers/telegram';
import { text } from '../../helpers/fakeModel';

// Wednesday 28 October 2026, 09:00 in Berlin. The week ends on Sunday 1 November.
const PACK: StickerConfig = { pack: 'rais_by_test_bot', stickers: { done: 'F-done', tea: 'F-tea', peek: 'F-peek' } };
const SATURDAY = '2026-10-31';

let h: Harness;
/** Where each message with a Done button went. */
let posted: { chatId: number; messageId: number; data: string[] }[] = [];
const start = async (options: HarnessOptions = {}): Promise<void> => {
  h = await createHarness({ stickers: PACK, ...options });
  h.tg.reset();
};
beforeEach(() => start());
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

function assign(id: string, dueDate: string | null, to: string = LINEAR_IDS.amina, more: Partial<Parameters<typeof makeIssue>[0]> = {}): void {
  h.linear.setIssue(makeIssue({ id, identifier: `OPS-${id}`, title: `Task ${id}`, assigneeId: to, dueDate, ...more }));
}

function collect(): void {
  posted = h.tg.callsOf('sendMessage').flatMap((call) => {
    const rows = (call.payload.reply_markup as { inline_keyboard?: { callback_data?: string }[][] } | undefined)?.inline_keyboard ?? [];
    return [{ chatId: call.payload.chat_id as number, messageId: call.messageId!, data: rows.flat().flatMap((button) => button.callback_data ?? []) }];
  });
  h.tg.reset();
}

/** The morning run posts what is due soon, and the poll reads what each person holds. */
async function morning(): Promise<void> {
  await h.app.reminders.run();
  await h.app.poll();
  collect();
}

/** The message in the group, or in a private chat, that carries the Done button of a task. */
function post(id: string, chatId: number = GROUP.chatId): ShownMessage {
  const found = posted.findLast((each) => each.chatId === chatId && each.data.includes(`d:${qid(id)}`));
  if (found === undefined) throw new Error(`no message with Done for ${id}`);
  return h.tg.message(found.chatId, found.messageId);
}

const done = (id: string, on: ShownMessage = post(id), who = TG.amina): Promise<void> => press(h, who, on, `d:${qid(id)}`);
const stickers = (): unknown[] => h.tg.callsOf('sendSticker').map((call) => call.payload);
const sent = (): unknown[] => h.tg.callsOf('sendSticker').map((call) => call.payload.sticker);

describe('the sticker for the last open task of the week', () => {
  it('follows the result, silently, in the topic of the post', async () => {
    assign('1', SATURDAY);
    assign('2', '2026-11-02'); // next Monday: not this week
    await morning();
    const message = post('1');

    await done('1', message);

    expect(stickers()).toEqual([{ chat_id: GROUP.chatId, sticker: 'F-done', disable_notification: true, message_thread_id: GROUP.opsTopic }]);
    const methods = h.tg.calls.map((call) => call.method);
    expect(methods.indexOf('sendSticker')).toBeGreaterThan(methods.indexOf('editMessageText'));
  });

  it.each([
    ['another task is due on Sunday', '2026-11-01'],
    ['another task is overdue', '2026-10-27'],
  ])('does not come while %s', async (_, due) => {
    assign('1', SATURDAY);
    assign('2', due);
    await morning();

    await done('1');

    expect(sent()).toEqual([]);
  });

  it('does not come for a task that was overdue, as the last of the week or the third of a day', async () => {
    assign('1', SATURDAY);
    assign('2', SATURDAY);
    assign('3', '2026-10-27');
    await morning();
    await done('1');
    await done('2');

    await done('3');

    expect(sent()).toEqual([]);
  });

  it('does not come for a task due only next week', async () => {
    assign('1', SATURDAY);
    await morning();
    assign('1', '2026-11-02');
    await h.app.poll();

    await done('1');

    expect(sent()).toEqual([]);
  });

  it('does not come once the list of open tasks is over 15 minutes old', async () => {
    assign('1', SATURDAY);
    await morning();
    h.now.value = new Date(h.now.value.getTime() + 15 * 60_000 + 1);

    await done('1');

    expect(sent()).toEqual([]);
  });

  it('comes with a list exactly 15 minutes old, and in the private chat for a press there', async () => {
    await start({ started: [TG.amina] });
    assign('1', SATURDAY);
    await morning();
    h.now.value = new Date(h.now.value.getTime() + 15 * 60_000);
    await done('1', post('1', TG.amina.id));

    expect(stickers()).toEqual([{ chat_id: TG.amina.id, sticker: 'F-done', disable_notification: true }]);
  });

  it('sends one for two presses of the same button, and none a second time that day after a restart', async () => {
    assign('1', SATURDAY);
    await morning();
    const message = post('1');

    await done('1', message);
    await done('1', message);
    const { store, linear, now } = h;
    expect(sent()).toEqual(['F-done']);
    await start({ store, linear, now: now.value });
    assign('3', SATURDAY);
    await morning();
    await done('3');

    expect(sent()).toEqual([]);
  });

  it('is left out when the person switched stickers off', async () => {
    assign('1', SATURDAY);
    await morning();
    await h.store.stickers.setOff(TG.amina.id, true);

    await done('1');

    expect(sent()).toEqual([]);
  });

  it.each([
    ['the group forbids stickers', 400, 'Bad Request: not enough rights to send stickers to the chat', 'forbidden'],
    ['the person blocked Rais', 403, 'Forbidden: bot was blocked by the user', 'blocked'],
    ['the file is gone', 400, 'Bad Request: wrong file identifier/HTTP URL specified', 'unknown_file'],
  ])('is logged once and not tried again when %s', async (_, code, description, reason) => {
    assign('1', SATURDAY);
    await morning();
    h.tg.failNext('sendSticker', code, description);

    await done('1');

    expect(h.tg.calls.filter((call) => call.method === 'sendSticker')).toHaveLength(1);
    expect(h.logs.filter((line) => line.includes('sticker_left_out')).map((line) => (JSON.parse(line) as { reason: string }).reason)).toEqual([reason]);
    expect(h.tg.answers.map((answer) => answer.text)).toEqual(['Marked as done in Linear.']);
  });

  it('sends nothing without a pack, or without that moment in it', async () => {
    for (const config of [undefined, { stickers: {} }, { stickers: { tea: 'F-tea' } }] satisfies (StickerConfig | undefined)[]) {
      await start({ stickers: config });
      assign('1', SATURDAY);
      await morning();

      await done('1');

      expect(sent()).toEqual([]);
    }
  });
});

describe('the sticker for the third task of a day', () => {
  it('comes with the third and not with the second', async () => {
    for (const id of ['1', '2', '3']) assign(id, SATURDAY);
    assign('4', SATURDAY); // stays open, so no week is finished
    await morning();

    await done('1');
    await done('2');
    expect(sent()).toEqual([]);
    await done('3');

    expect(sent()).toEqual(['F-tea']);
  });

  it('counts each day on its own', async () => {
    for (const id of ['1', '2', '3', '4']) assign(id, SATURDAY);
    await morning();
    await done('1');
    await done('2');
    h.now.value = new Date(h.now.value.getTime() + 24 * 60 * 60_000);

    await done('3');

    expect(sent()).toEqual([]);
  });
});

describe('the sticker for the last part of a task for several people', () => {
  beforeEach(async () => {
    await h.store.addSharedTask({ issueId: qid('main'), askerId: TG.dilnoza.id, identifier: 'OPS-20', title: 'Prepare the hall', url: 'https://linear.app/example/issue/OPS-20', passed: { title: 'Prepare the hall', dueDate: '2026-11-03', labelIds: [] }, createdAt: h.now.value });
    h.linear.setIssue(makeIssue({ id: 'main', identifier: 'OPS-20', title: 'Prepare the hall', assigneeId: null, dueDate: '2026-11-03' }));
    assign('part0', '2026-11-03', LINEAR_IDS.amina, { parentId: 'main' });
    assign('part1', '2026-11-03', LINEAR_IDS.bek, { parentId: 'main' });
    await h.app.poll();
    collect();
  });

  it('comes in the chat of the post with the last part and not before', async () => {
    const message = post('main');

    await done('main', message, TG.amina);
    expect(sent()).toEqual([]);
    await done('main', message, TG.bek);

    expect(stickers()).toEqual([{ chat_id: GROUP.chatId, sticker: 'F-done', disable_notification: true, message_thread_id: GROUP.opsTopic }]);
  });

  it('does not come when the main task was overdue, also when the parts have dates of their own', async () => {
    h.linear.setIssue(makeIssue({ id: 'main', identifier: 'OPS-20', title: 'Prepare the hall', assigneeId: null, dueDate: '2026-10-27' }));
    assign('part0', null, LINEAR_IDS.amina, { parentId: 'main' });
    assign('part1', null, LINEAR_IDS.bek, { parentId: 'main' });
    const message = post('main');

    await done('main', message, TG.amina);
    await done('main', message, TG.bek);

    expect(sent()).toEqual([]);
  });

  it('does not come when the post could not be rewritten', async () => {
    const message = post('main');
    await done('main', message, TG.amina);
    h.tg.failNext('editMessageText', 400, 'Bad Request: message to edit not found');

    await done('main', message, TG.bek);

    expect(sent()).toEqual([]);
  });
});

describe('where the stickers are', () => {
  it('is told to Rais with a pack and not without one', async () => {
    const asked = async (config: StickerConfig | undefined): Promise<boolean> => {
      await start({ stickers: config, started: [TG.amina] });
      h.model.script(text('Here.'));
      await h.send(privateText(TG.amina, 'Where are your stickers?'));
      return JSON.stringify(h.model.requests[0]?.system).includes('https://t.me/addstickers/rais_by_test_bot');
    };

    expect([await asked(PACK), await asked(undefined)]).toEqual([true, false]);
  });
});
