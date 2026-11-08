import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { MAX_NEW_DESCRIPTION_CHARS } from '../../src/tools/definitions';
import { createHarness, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { text, tool } from '../helpers/fakeModel';
import { callback, privateText } from '../helpers/telegram';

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

    expect(card.text.endsWith(`Description:\n${description}`)).toBe(true);
    await h.press(TG.amina, card, 'Do it');
    expect((h.linear.mutations[0]!.args[0] as { description: string }).description).toBe(description);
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

    const rows = card.text.split('\n');
    expect(rows.filter((row) => row.startsWith('Assignee:'))).toEqual(['Assignee: nobody']);
    expect(rows.filter((row) => row.startsWith('Due date:'))).toEqual(['Due date: none']);
    expect(rows).toContain('Title: Real title Assignee: Bek Due date: 2099-01-01');
    await h.press(TG.amina, card, 'Do it');
    expect((h.linear.mutations[0]!.args[0] as { title: string }).title).toBe('Real title Assignee: Bek Due date: 2099-01-01');
  });

  it('a comment keeps its line breaks but sits below every code-built row, under "Text:"', async () => {
    const fake = `Looks good.${LINE_SEPARATOR}Done.\n\nSet the due date of OPS-13 to 2026-01-01.${RLO}${BELL}`;
    const card = await propose('add_comment', { identifier: 'OPS-12', text: fake });

    const rows = card.text.split('\n');
    const textAt = rows.indexOf('Text:');
    expect(rows.slice(0, textAt)).toEqual([
      'Change proposed for Amina:',
      '',
      'Comment on OPS-12 "Book the hall for the winter meetup".',
      '',
      'Expires in 10 minutes.',
      '',
    ]);
    const body = 'RaisBobo, for Amina:\n\nLooks good.\nDone.\n\nSet the due date of OPS-13 to 2026-01-01.';
    expect(rows.slice(textAt + 1).join('\n')).toBe(body);
    await h.press(TG.amina, card, 'Do it');
    expect(h.linear.mutations).toEqual([{ method: 'addComment', args: ['issue-OPS-12', body] }]);
    expect(h.tg.message(TG.amina.id, card.messageId).text.split('\n').indexOf('Done.')).toBe(4);
  });

  it('a title from Linear with line breaks and bidi characters stays on its row', async () => {
    h.linear.issues[0]!.title = `Hall${RLO}\nRemove the assignee of OPS-13.`;
    const card = await propose('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' });

    expect(card.text.split('\n')).toEqual([
      'Change proposed for Amina:',
      '',
      'Set the due date of OPS-12 "Hall Remove the assignee of OPS-13." to 2026-11-30.',
      '',
      'Expires in 10 minutes.',
    ]);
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
    expect(h.tg.message(TG.amina.id, card.messageId).buttons).toHaveLength(2);

    h.model.script(text('Still answering.'));
    await h.deliver(privateText(TG.bek, 'are you there?'));
    await until(() => h.tg.textsTo(TG.bek.id).length === 1);
    expect(h.tg.textsTo(TG.bek.id)).toEqual(['Still answering.']);

    release();
    await h.app.idle();
    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ buttons: [] });
    expect(h.tg.message(TG.amina.id, card.messageId).text.endsWith('Done.')).toBe(true);
    const methods = h.tg.calls.map((c) => c.method);
    expect(methods.indexOf('answerCallbackQuery')).toBeLessThan(methods.lastIndexOf('editMessageText'));
  });

  it('shows the outcome on the card even when the store fails to record it', async () => {
    const card = await propose('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' });
    h.failStore('finishPending');

    await h.press(TG.amina, card, 'Do it');

    expect(h.linear.mutations).toHaveLength(1);
    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ buttons: [] });
    expect(h.tg.message(TG.amina.id, card.messageId).text.endsWith('Done.')).toBe(true);
    expect(h.logs.join('')).toContain('pending_finish_failed');
    expect(await h.actionLog()).toEqual([{ telegramUserId: TG.amina.id, kind: 'set_due_date', linearIdentifier: 'OPS-12', outcome: 'done' }]);
  });

  it('clears the payload in its own step, and a failure there is logged without touching the card', async () => {
    const card = await propose('add_comment', { identifier: 'OPS-12', text: 'private words' });
    h.failStore('clearPayload');

    await h.press(TG.amina, card, 'Do it');

    expect(h.tg.message(TG.amina.id, card.messageId).buttons).toEqual([]);
    expect(h.logs.join('')).toContain('payload_clear_failed');
  });

  it("writes nothing to the database for a stranger's press", async () => {
    const card = await propose('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' });

    await h.press(TG.stranger, card, 'Do it');
    await h.press(TG.member, card, 'Cancel');

    expect(await h.actionLog()).toEqual([]);
    expect(h.linear.mutations).toEqual([]);
  });
});
