import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { parseCallbackData } from '../../src/services/actions';
import { createHarness, MINUTE, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { text, tool } from '../helpers/fakeModel';
import { privateText } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const INTERRUPTED = 'Interrupted, nothing confirmed. Check Linear before asking again.';

/** Amina asks; the model proposes moving OPS-12. Returns the card, its action id and the card text above the footer. */
async function proposeDueDate() {
  h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('Card is up.'));
  await h.send(privateText(TG.amina, 'move OPS-12 to the 30th'));
  const card = h.tg.cardsIn(TG.amina.id)[0]!;
  const id = parseCallbackData(card.buttons[0]!.data!)!.id;
  const body = card.text.slice(0, card.text.length - 'Expires in 10 minutes.'.length);
  return { card, id, body };
}

describe('an action left running by a stopped process', () => {
  it('is interrupted at startup: card footer, no buttons, payload cleared, audit row', async () => {
    const { card, id, body } = await proposeDueDate();
    // The process claimed the action and stopped before Linear answered.
    expect(await h.store.claimPending(id, h.now.value)).toBe(true);

    await h.app.recover();

    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: `${body}${INTERRUPTED}`, buttons: [] });
    expect(await h.store.getPending(id)).toMatchObject({ state: 'interrupted', payload: {} });
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['interrupted']);
    expect(h.linear.mutations).toEqual([]);
  });

  it('is interrupted by the minute sweep once it has run for 5 minutes, not before', async () => {
    const { card, id, body } = await proposeDueDate();
    await h.store.claimPending(id, h.now.value);

    await h.advance(4 * MINUTE);
    expect(await h.store.getPending(id)).toMatchObject({ state: 'running' });

    await h.advance(1 * MINUTE);
    expect(await h.store.getPending(id)).toMatchObject({ state: 'interrupted', payload: {} });
    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: `${body}${INTERRUPTED}`, buttons: [] });
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['interrupted']);
  });

  it('keeps the real outcome on the card when the run edited it but could not store its final state', async () => {
    const { card, id, body } = await proposeDueDate();
    h.failStore('finishPending');

    await h.press(TG.amina, card, 'Do it');
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(`${body}Done.`);
    expect(await h.store.getPending(id)).toMatchObject({ state: 'running', payload: {} });

    await h.advance(5 * MINUTE);

    expect(await h.store.getPending(id)).toMatchObject({ state: 'interrupted', payload: {} });
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(`${body}Done.`);
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['done', 'interrupted']);
  });

  it('a press on an interrupted card changes nothing', async () => {
    const { card, id } = await proposeDueDate();
    await h.store.claimPending(id, h.now.value);
    await h.app.recover();
    const shown = h.tg.message(TG.amina.id, card.messageId).text;

    await h.press(TG.amina, card, 'Do it');

    expect(h.linear.mutations).toEqual([]);
    expect(await h.store.getPending(id)).toMatchObject({ state: 'interrupted' });
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(shown);
  });
});
