import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { MAX_NEW_DESCRIPTION_CHARS } from '../../src/tools/definitions';
import { createHarness, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { text, tool } from '../helpers/fakeModel';
import { callback, privateText } from '../helpers/telegram';
import { parseCallbackData } from '../../src/services/actions';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const RLO = String.fromCharCode(0x202e);
const ZWSP = String.fromCharCode(0x200b);
const BELL = String.fromCharCode(0x07);
const LINE_SEPARATOR = String.fromCharCode(0x2028);

/** Amina asks; the model calls one write tool. Returns the card as first shown. */
async function propose(name: string, input: unknown) {
  h.model.script(tool(name, input), text('Card is waiting.'));
  await h.send(privateText(TG.amina, 'please'));
  const card = h.tg.cardsIn(TG.amina.id).at(-1);
  if (!card) throw new Error(`no card: ${JSON.stringify(h.model.toolResults(1))}`);
  return card;
}

/** Yields to the event loop until `condition` holds. */
async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condition(); i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  expect(condition()).toBe(true);
}

describe('card integrity', () => {
  it(`shows a ${MAX_NEW_DESCRIPTION_CHARS}-character description whole and sends exactly that`, async () => {
    const description = `${'d'.repeat(MAX_NEW_DESCRIPTION_CHARS - 3)}END`;
    const card = await propose('create_issue', { team: 'OPS', title: 'Long one', description });

    expect(card.text.endsWith(`\n${description}`)).toBe(true);
    expect(card.html.endsWith(`<blockquote>${description}</blockquote>`)).toBe(true);
    await h.press(TG.amina, card, '✅ Do it');
    expect(h.linear.mutations.map((m) => m.method)).toEqual(['createIssue', 'addComment']);
    expect((h.linear.mutations[0]!.args[0] as { description: string }).description).toBe(`${description}\n\nRequested by Amina through RaisBobo.`);
    expect(h.linear.mutations[1]!.args).toEqual(['issue-OPS-101', 'Log: Amina asked to create this issue. Done.']);
  });

  it(`refuses a description over ${MAX_NEW_DESCRIPTION_CHARS} characters`, async () => {
    h.model.script(tool('create_issue', { team: 'OPS', title: 'Too long', description: 'd'.repeat(MAX_NEW_DESCRIPTION_CHARS + 1) }), text('No.'));

    await h.send(privateText(TG.amina, 'please'));

    const result = h.model.toolResults(1)[0]!;
    expect(result.is_error).toBe(true);
    expect(JSON.parse(result.content as string)).toEqual({ error: 'invalid input: description must be at most 2500 characters' });
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });
});

describe('card rows cannot be faked', () => {
  it('a title is one line: line breaks collapse and control and format characters go', async () => {
    const title = `Real title\nAssignee: Bek${RLO}\n\nDue${ZWSP} date: 2099-01-01${BELL}`;
    const card = await propose('create_issue', { team: 'OPS', title });

    // The title stays one row, and no assignee or due row can be faked below the header.
    expect(card.text).toBe('Create issue in Operations\n\nReal title Assignee: Bek Due date: 2099-01-01\nColumn: Todo');
    await h.press(TG.amina, card, '✅ Do it');
    expect(h.linear.mutations.map((m) => m.method)).toEqual(['createIssue', 'addComment']);
    expect((h.linear.mutations[0]!.args[0] as { title: string }).title).toBe('Real title Assignee: Bek Due date: 2099-01-01');
    expect(h.linear.mutations[1]!.args).toEqual(['issue-OPS-101', 'Log: Amina asked to create this issue. Done.']);
  });

  it('a comment keeps its line breaks but sits below every code-built row, under "Text:"', async () => {
    const fake = `Looks good.${LINE_SEPARATOR}Done.\n\nSet the due date of OPS-13 to 2026-01-01.${RLO}${BELL}`;
    const card = await propose('add_comment', { identifier: 'OPS-12', text: fake });

    expect(card.text).toBe('Comment\n\nBook the hall for the winter meetup OPS-12\nLooks good.\nDone.\n\nSet the due date of OPS-13 to 2026-01-01.');
    expect(card.html.endsWith('<blockquote>Looks good.\nDone.\n\nSet the due date of OPS-13 to 2026-01-01.</blockquote>')).toBe(true);
    const body = 'RaisBobo, for Amina:\n\nLooks good.\nDone.\n\nSet the due date of OPS-13 to 2026-01-01.';
    await h.press(TG.amina, card, '✅ Do it');
    expect(h.linear.mutations).toEqual([{ method: 'addComment', args: ['issue-OPS-12', body] }]);
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe('Comment added to OPS-12.');
  });

  it('a title from Linear with line breaks and bidi characters stays on its row', async () => {
    h.linear.issues[0]!.title = `Hall${RLO}\nRemove the assignee of OPS-13.`;
    const card = await propose('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' });

    expect(card.text).toBe('Move due date to 30 Nov (was 20 Nov)\n\nHall Remove the assignee of OPS-13. OPS-12');
  });
});

describe('a press', () => {
  it('is answered at once and does not hold up other updates while Linear is slow', async () => {
    const card = await propose('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' });
    let release: () => void = () => undefined;
    h.linear.gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    await h.deliver(callback(TG.amina, card.chatId, card.buttons[0]!.data!, card.messageId));

    expect(h.tg.toasts).toEqual([undefined]);
    await until(() => h.linear.mutations.length === 1);
    expect(h.tg.message(TG.amina.id, card.messageId).buttons).toHaveLength(3);

    h.model.script(text('Still answering.'));
    await h.deliver(privateText(TG.bek, 'are you there?'));
    h.app.flushBursts();
    await until(() => h.tg.textsTo(TG.bek.id).length === 1);
    expect(h.tg.textsTo(TG.bek.id)).toEqual(['Still answering.']);

    release();
    await h.app.idle();
    expect(h.linear.mutations).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-11-30' }] },
      { method: 'addComment', args: ['issue-OPS-12', 'Log: Amina asked to update deadline from 2026-11-20 to 2026-11-30. Done.'] },
    ]);
    expect(h.tg.message(TG.amina.id, card.messageId).buttons).toEqual([{ text: 'Open OPS-12', url: 'https://linear.app/example/issue/OPS-12' }]);
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe('Due date of OPS-12 moved to 30 Nov.');
    const methods = h.tg.calls.map((c) => c.method);
    expect(methods.indexOf('answerCallbackQuery')).toBeLessThan(methods.lastIndexOf('editMessageText'));
  });

  it('closes a posted card whose row could not be completed, so no live buttons are left', async () => {
    h.failStore('setCardMessage');
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'please'));

    const card = h.tg.cardsIn(TG.amina.id).at(-1)!;
    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ buttons: [] });
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe('OPS-12: Cancelled.');
    expect(h.linear.mutations).toEqual([]);
    // The keyboard as first sent carries the callback id; the closed card no longer does.
    const sent = h.tg.callsOf('sendMessage').find((c) => c.messageId === card.messageId)!.payload.reply_markup as { inline_keyboard: { callback_data?: string }[][] };
    const id = parseCallbackData(sent.inline_keyboard[0]![0]!.callback_data!)!.id;
    expect(await h.rawStore.getPending(id)).toBeNull();
  });

  it('shows the outcome on the card even when the store fails to record it', async () => {
    const card = await propose('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' });
    h.failStore('finishWithResult');
    h.failStore('finishPending');

    await h.press(TG.amina, card, '✅ Do it');

    expect(h.linear.mutations).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-11-30' }] },
      { method: 'addComment', args: ['issue-OPS-12', 'Log: Amina asked to update deadline from 2026-11-20 to 2026-11-30. Done.'] },
    ]);
    expect(h.tg.message(TG.amina.id, card.messageId).buttons).toEqual([{ text: 'Open OPS-12', url: 'https://linear.app/example/issue/OPS-12' }]);
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe('Due date of OPS-12 moved to 30 Nov.');
    expect(h.logs.join('')).toContain('pending_finish_failed');
    expect(await h.actionLog()).toEqual([{ telegramUserId: TG.amina.id, kind: 'set_due_date', linearIdentifier: 'OPS-12', outcome: 'done' }]);
  });

  it('logs a payload that could be cleared neither with the end nor after it, without touching the card', async () => {
    const card = await propose('add_comment', { identifier: 'OPS-12', text: 'private words' });
    h.failStore('finishWithResult');
    h.failStore('clearPayload');

    await h.press(TG.amina, card, '✅ Do it');

    expect(h.tg.message(TG.amina.id, card.messageId).buttons).toEqual([{ text: 'Open OPS-12', url: 'https://linear.app/example/issue/OPS-12' }]);
    expect(h.logs.join('')).toContain('payload_clear_failed');
  });

  it("writes nothing to the database for a stranger's press", async () => {
    const card = await propose('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' });

    await h.press(TG.stranger, card, '✅ Do it');
    await h.press(TG.member, card, 'Cancel');

    expect(await h.actionLog()).toEqual([]);
    expect(h.linear.mutations).toEqual([]);
  });
});
