import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from '../../src/copy';
import { parseCallbackData } from '../../src/services/actions';
import { createHarness, MINUTE, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { text, tool } from '../helpers/fakeModel';
import { callback, privateText } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

/** Amina asks; the model proposes moving OPS-12. Returns the card. */
async function proposeDueDate() {
  h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('Card is up.'));
  await h.send(privateText(TG.amina, 'move OPS-12 to the 30th'));
  return h.tg.cardsIn(TG.amina.id)[0]!;
}

const sentTo = (chatId: number) => h.tg.calls.filter((c) => c.method === 'sendMessage' && c.payload.chat_id === chatId);

describe('access is checked again at every step of an answer', () => {
  it('a question waiting for the conversation lock is dropped silently once the asker lost access', async () => {
    let release: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.model.script(async () => {
      await slow;
      return text('first answer');
    });

    await h.deliver(privateText(TG.amina, 'first'));
    h.app.flushBursts();
    await h.deliver(privateText(TG.amina, 'second'));
    h.app.flushBursts();
    await vi.waitFor(() => expect(h.model.requests).toHaveLength(1));
    // Both passed the entry check; access is lost while the first is being answered.
    h.revoke(TG.amina);
    release();
    await h.app.idle();

    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.calls.filter((c) => c.method === 'sendChatAction')).toHaveLength(1);
    expect(sentTo(TG.amina.id)).toEqual([]);
  });

  it('no further model call, typing or reply once access is lost in the middle of a tool loop', async () => {
    h.model.script(() => {
      h.revoke(TG.amina);
      return tool('list_teams', {});
    }, text('never sent'));

    await h.send(privateText(TG.amina, 'teams?'));

    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.calls.filter((c) => c.method === 'sendChatAction')).toHaveLength(1);
    expect(sentTo(TG.amina.id)).toEqual([]);
  });

  it('no card is posted or stored when access is lost before the write tool runs', async () => {
    h.model.script(() => {
      h.revoke(TG.amina);
      return tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' });
    }, text('never sent'));

    await h.send(privateText(TG.amina, 'move it'));

    expect(sentTo(TG.amina.id)).toEqual([]);
    expect(h.storeCalls).not.toContain('createPending');
    expect(h.linear.mutations).toEqual([]);
  });

  it('a claimed action whose asker lost access before the run calls no Linear, ends cancelled with the payload cleared, and leaves the card alone', async () => {
    const card = await proposeDueDate();
    const id = parseCallbackData(card.buttons[0]!.data!)!.id;
    // Access is lost right as the action is claimed, before its run starts.
    h.onStore('claimPending', () => h.revoke(TG.amina));
    const editsBefore = h.tg.calls.filter((c) => c.method === 'editMessageText').length;

    await h.press(TG.amina, card, '✅ Do it');

    expect(h.linear.mutations).toEqual([]);
    expect(await h.store.getPending(id)).toMatchObject({ state: 'cancelled', payload: {} });
    expect(h.tg.calls.filter((c) => c.method === 'editMessageText')).toHaveLength(editsBefore);
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['cancelled']);
  });

  it('the expiry sweep expires the card of a person who lost access without editing it', async () => {
    const card = await proposeDueDate();
    const id = parseCallbackData(card.buttons[0]!.data!)!.id;
    h.revoke(TG.amina);

    await h.advance(60 * MINUTE);

    expect(await h.store.getPending(id)).toMatchObject({ state: 'expired' });
    expect(h.tg.calls.filter((c) => c.method === 'editMessageText')).toEqual([]);
    expect(h.tg.message(TG.amina.id, card.messageId).buttons).toHaveLength(3);
  });
});

describe('a press by someone who is not allowed', () => {
  it('gets an empty answer and nothing else: no lookup, no toast, no audit row', async () => {
    const card = await proposeDueDate();
    h.tg.reset();
    h.storeCalls.length = 0;

    await h.press(TG.stranger, card, '✅ Do it');
    await h.send(callback(TG.stranger, card.chatId, 'garbage', card.messageId));

    expect(h.tg.calls.map((c) => [c.method, c.payload.text])).toEqual([
      ['answerCallbackQuery', undefined],
      ['answerCallbackQuery', undefined],
    ]);
    expect(h.storeCalls).toEqual([]);
    expect(await h.actionLog()).toEqual([]);
  });

  it('includes a listed person who left the group: an empty answer, no audit row', async () => {
    const card = await proposeDueDate();
    h.storeCalls.length = 0;

    await h.press(TG.dilnoza, card, 'Cancel');

    expect(h.tg.toasts.at(-1)).toBeUndefined();
    expect(h.storeCalls).toEqual([]);
    expect(await h.actionLog()).toEqual([]);
    expect(h.tg.message(TG.amina.id, card.messageId).buttons).toHaveLength(3);
  });

  it('differs from an allowed non-asker, who gets the toast and an audit row', async () => {
    const card = await proposeDueDate();

    await h.press(TG.bek, card, '✅ Do it');

    expect(h.tg.toasts).toEqual([toast.notYours]);
    expect(await h.actionLog()).toEqual([{ telegramUserId: TG.bek.id, kind: 'set_due_date', linearIdentifier: 'OPS-12', outcome: 'refused' }]);
  });
});
