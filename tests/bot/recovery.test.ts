import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { parseCallbackData } from '../../src/services/actions';
import { createHarness, MINUTE, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { text, tool } from '../helpers/fakeModel';
import type { MemoryStore } from '../helpers/memoryStore';
import { callback, privateText, confirmLabel } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const INTERRUPTED = 'OPS-12: ⚠️ Interrupted, nothing confirmed. Check Linear before asking again.';

/** Amina asks; the model proposes moving OPS-12. Returns the card, its action id and the card text above the footer. */
async function proposeDueDate() {
  h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('Card is up.'));
  await h.send(privateText(TG.amina, 'move OPS-12 to the 30th'));
  const card = h.tg.cardsIn(TG.amina.id)[0]!;
  const id = parseCallbackData(card.buttons[0]!.data!)!.id;
  return { card, id };
}

const DUE_MUTATIONS = [
  { method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-11-30' }] },
  { method: 'addComment', args: ['issue-OPS-12', 'Log: Amina asked to update deadline from 2026-11-20 to 2026-11-30. Done.'] },
];

describe('an action left running by a stopped process', () => {
  it('is interrupted at startup: card footer, no buttons, payload cleared, audit row', async () => {
    const { card, id } = await proposeDueDate();
    // The process claimed the action and stopped before Linear answered.
    expect(await h.store.claimPending(id, h.now.value)).toBe(true);

    await h.app.recover();

    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: INTERRUPTED, buttons: [] });
    expect(await h.store.getPending(id)).toMatchObject({ state: 'interrupted', payload: {} });
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['unconfirmed']);
    expect(h.linear.mutations).toEqual([]);
  });

  it('is interrupted by the minute sweep once it has run for 5 minutes, not before', async () => {
    const { card, id } = await proposeDueDate();
    await h.store.claimPending(id, h.now.value);

    await h.advance(4 * MINUTE);
    expect(await h.store.getPending(id)).toMatchObject({ state: 'running' });

    await h.advance(1 * MINUTE);
    expect(await h.store.getPending(id)).toMatchObject({ state: 'interrupted', payload: {} });
    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: INTERRUPTED, buttons: [] });
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['unconfirmed']);
  });

  it('keeps the real outcome on the card when the run edited it but could not store its final state', async () => {
    const { card, id } = await proposeDueDate();
    h.failStore('finishWithResult');
    h.failStore('finishPending');

    await h.press(TG.amina, card, confirmLabel(card));
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe('Due date of OPS-12 moved to 30 Nov.');
    expect(await h.store.getPending(id)).toMatchObject({ state: 'running', payload: {} });

    await h.advance(5 * MINUTE);

    expect(await h.store.getPending(id)).toMatchObject({ state: 'interrupted', payload: {} });
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe('Due date of OPS-12 moved to 30 Nov.');
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['done']);
  });

  it('stays running when its end cannot be stored, and ends with its audit row at the next sweep', async () => {
    const { card, id } = await proposeDueDate();
    await h.store.claimPending(id, h.now.value);
    h.failStore('interruptPending', 1);

    await h.app.recover();
    expect(await h.store.getPending(id)).toMatchObject({ state: 'running' });
    expect(await h.actionLog()).toEqual([]);

    await h.advance(5 * MINUTE);
    expect(await h.store.getPending(id)).toMatchObject({ state: 'interrupted', payload: {} });
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['unconfirmed']);
    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: INTERRUPTED, buttons: [] });
  });

  it.each([
    ['one change', 'set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }],
    ['a batch', 'linear_batch', { steps: [{ action: 'update', identifier: 'OPS-12', due_date: '2026-11-30' }, { action: 'create', team: 'OPS', title: 'Print posters' }] }],
  ])('gets no second audit row when its run of %s ended as cancelled but could not store that', async (_, name, input) => {
    h.model.script(tool(name, input), text('Card is up.'));
    await h.send(privateText(TG.amina, 'please'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    const id = parseCallbackData(card.buttons[0]!.data!)!.id;
    // Access ends between the press and the run.
    h.onStore('claimPending', () => h.revoke(TG.amina));
    h.failStore('finishPending', 1);
    h.failStore('clearPayload', 1);
    await h.press(TG.amina, card, confirmLabel(card));
    expect(await h.store.getPending(id)).toMatchObject({ state: 'running' });

    await h.advance(5 * MINUTE);

    expect(await h.store.getPending(id)).toMatchObject({ state: 'interrupted', payload: {} });
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['cancelled']);
  });

  const ONE_CHANGE = ['set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }] as const;
  const BATCH = ['linear_batch', { steps: [{ action: 'update', identifier: 'OPS-12', due_date: '2026-11-30' }, { action: 'update', identifier: 'OPS-13', due_date: '2026-11-30' }] }] as const;
  it.each([
    ['one change', 'before the run', 'claimPending', ONE_CHANGE],
    ['a batch', 'before the run', 'claimPending', BATCH],
    ['one change', 'right before the write', 'getPending', ONE_CHANGE],
    ['a batch', 'right before the write', 'getPending', BATCH],
  ] as const)('is never logged as possibly sent when access to %s lapsed %s and neither the end nor its audit row could be stored', async (_, __, method, [name, input]) => {
    h.model.script(tool(name, input), text('Card is up.'));
    await h.send(privateText(TG.amina, 'please'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    const id = parseCallbackData(card.buttons[0]!.data!)!.id;
    let lapsed = false;
    h.onStore(method, async () => {
      if (lapsed || (method === 'getPending' && (await h.rawStore.getPending(id))?.state !== 'running')) return;
      lapsed = true;
      h.revoke(TG.amina);
    });
    h.failStore('finishPending', 1);
    h.failStore('logAction', 1);
    await h.press(TG.amina, card, confirmLabel(card));
    expect(lapsed).toBe(true);
    expect(await h.rawStore.getPending(id)).toMatchObject({ state: 'running' });
    expect(await h.actionLog()).toEqual([]);

    await h.advance(5 * MINUTE);

    expect(h.linear.mutations).toEqual([]);
    expect(await h.rawStore.getPending(id)).toMatchObject({ state: 'interrupted' });
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['interrupted']);
  });

  it('a press on an interrupted card changes nothing', async () => {
    const { card, id } = await proposeDueDate();
    await h.store.claimPending(id, h.now.value);
    await h.app.recover();
    const shown = h.tg.message(TG.amina.id, card.messageId).text;

    await h.press(TG.amina, card, confirmLabel(card));

    expect(h.linear.mutations).toEqual([]);
    expect(await h.store.getPending(id)).toMatchObject({ state: 'interrupted' });
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(shown);
  });
});

describe('an action this process is still running', () => {
  it('runs at once, without waiting for a press answer that stalls past 5 minutes', async () => {
    const { card, id } = await proposeDueDate();
    let releaseAnswer: () => void = () => undefined;
    let answerReached: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => {
      answerReached = resolve;
    });
    h.tg.onCall = (method) => {
      if (method !== 'answerCallbackQuery') return;
      answerReached();
      return new Promise<void>((resolve) => {
        releaseAnswer = resolve;
      });
    };

    const delivering = h.deliver(callback(TG.amina, card.chatId, card.buttons[0]!.data!, card.messageId));
    await reached;
    await h.app.idle();
    expect(h.linear.mutations).toEqual(DUE_MUTATIONS);

    await h.advance(5 * MINUTE);
    releaseAnswer();
    await delivering;
    await h.app.idle();

    expect(h.linear.mutations).toEqual(DUE_MUTATIONS);
    expect(await h.store.getPending(id)).toMatchObject({ state: 'done', payload: {} });
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe('Due date of OPS-12 moved to 30 Nov.');
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['done']);
  });

  /** Holds the run's last read of its row, right before the Linear call, until the returned release is called. */
  function holdBeforeDispatch(id: string) {
    let release: () => void = () => undefined;
    let reached: () => void = () => undefined;
    const atCheck = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.onStore('getPending', async () => {
      if ((await h.rawStore.getPending(id))?.state !== 'running') return;
      reached();
      await held;
    });
    return { atCheck, release: () => release() };
  }

  it('never starts the Linear call of a claim that grew older than 5 minutes before dispatch', async () => {
    const { card, id } = await proposeDueDate();
    const gate = holdBeforeDispatch(id);

    await h.deliver(callback(TG.amina, card.chatId, card.buttons[0]!.data!, card.messageId));
    await gate.atCheck;
    // The clock moves on without a sweep; the run's own check has to catch it.
    h.now.value = new Date(h.now.value.getTime() + 11 * MINUTE);
    gate.release();
    await h.app.idle();

    expect(h.linear.mutations).toEqual([]);
    expect(await h.store.getPending(id)).toMatchObject({ state: 'interrupted', payload: {} });
    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: INTERRUPTED, buttons: [] });
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['interrupted']);
  });

  it.each(['loggedSteps', 'interruptPending'] as const)('is never logged as possibly sent when its claim was too old to start and %s failed once', async (method) => {
    const { card, id } = await proposeDueDate();
    const gate = holdBeforeDispatch(id);
    await h.deliver(callback(TG.amina, card.chatId, card.buttons[0]!.data!, card.messageId));
    await gate.atCheck;
    h.now.value = new Date(h.now.value.getTime() + 11 * MINUTE);
    h.failStore(method, 1);
    gate.release();
    await h.app.idle();
    expect(await h.store.getPending(id)).toMatchObject({ state: 'running' });

    await h.advance(MINUTE);

    expect(h.linear.mutations).toEqual([]);
    expect(await h.store.getPending(id)).toMatchObject({ state: 'interrupted', payload: {} });
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['interrupted']);
  });

  it('is never logged as possibly sent when its run ended on a failed read of its row', async () => {
    const { card, id } = await proposeDueDate();
    h.onStore('getPending', async () => {
      if ((await h.rawStore.getPending(id))?.state === 'running') throw new Error('store down');
    });
    await h.press(TG.amina, card, confirmLabel(card));
    h.onStore('getPending', null);
    expect(await h.store.getPending(id)).toMatchObject({ state: 'running' });

    await h.advance(5 * MINUTE);

    expect(h.linear.mutations).toEqual([]);
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['interrupted']);
  });

  it('lets the sweep interrupt a claim that is held before dispatch, and its run then calls no Linear', async () => {
    const { card, id } = await proposeDueDate();
    const gate = holdBeforeDispatch(id);

    await h.deliver(callback(TG.amina, card.chatId, card.buttons[0]!.data!, card.messageId));
    await gate.atCheck;
    h.onStore('getPending', null);
    await h.advance(5 * MINUTE);
    expect(await h.store.getPending(id)).toMatchObject({ state: 'interrupted' });
    gate.release();
    await h.app.idle();

    expect(h.linear.mutations).toEqual([]);
    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: INTERRUPTED, buttons: [] });
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['unconfirmed']);
  });

  it('is not taken for stranded while its dispatched Linear call takes longer than 5 minutes', async () => {
    const { card, id } = await proposeDueDate();
    let releaseLinear: () => void = () => undefined;
    h.linear.gate = new Promise<void>((resolve) => {
      releaseLinear = resolve;
    });

    await h.deliver(callback(TG.amina, card.chatId, card.buttons[0]!.data!, card.messageId));
    await expect.poll(() => h.linear.mutations.length).toBe(1);
    await h.advance(5 * MINUTE);
    expect(await h.store.getPending(id)).toMatchObject({ state: 'running' });
    releaseLinear();
    await h.app.idle();

    expect(h.linear.mutations).toEqual(DUE_MUTATIONS);
    expect(await h.store.getPending(id)).toMatchObject({ state: 'done', payload: {} });
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe('Due date of OPS-12 moved to 30 Nov.');
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['done']);
  });

  it('calls no Linear and leaves the card alone when the row stopped running before the call', async () => {
    const { card, id } = await proposeDueDate();
    const shown = h.tg.message(TG.amina.id, card.messageId);
    // Another process interrupts the row between the claim and the Linear call.
    h.onStore('getPending', async () => {
      const row = await h.rawStore.getPending(id);
      if (row?.state === 'running') await h.rawStore.interruptPending(id, h.now.value);
    });

    await h.press(TG.amina, card, confirmLabel(card));

    expect(h.linear.mutations).toEqual([]);
    expect(await h.store.getPending(id)).toMatchObject({ state: 'interrupted', payload: {} });
    expect(h.tg.message(TG.amina.id, card.messageId)).toEqual(shown);
    expect(await h.actionLog()).toEqual([]);
  });
});

describe('a running row from before the claim time was stored', () => {
  it('counts as stranded: recovery interrupts it', async () => {
    const { card, id } = await proposeDueDate();
    if (usingPrisma()) {
      await testPrisma().pendingAction.update({ where: { id }, data: { state: 'running', claimedAt: null } });
    } else {
      const row = (h.rawStore as MemoryStore).pending.get(id)!;
      row.state = 'running';
      row.claimedAt = null;
    }

    await h.app.recover();

    expect(await h.store.getPending(id)).toMatchObject({ state: 'interrupted', payload: {} });
    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: INTERRUPTED, buttons: [] });
  });
});
