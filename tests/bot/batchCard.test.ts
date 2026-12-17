import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { CANCEL_BUTTON, CARD_NOT_POSTED, CARD_STATE_UNKNOWN, cardsPartlyPosted, DO_IT_BUTTON, SAVE_FOR_EXECS_BUTTON, SAVE_FOR_MEMBERS_BUTTON, saveStatus, toast } from '../../src/copy';
import { LinearError } from '../../src/linear/types';
import type { Store } from '../../src/store/types';
import { parseCallbackData } from '../../src/services/actions';
import { createHarness, GROUP_ID, MINUTE, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { text, tool, tools } from '../helpers/fakeModel';
import { BOT_MENTION, callback, privateText, topicText } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const TRIP = { team: 'ops', title: 'Plan the spring trip' };
const POSTER = { team: 'ops', title: 'Print the gala poster' };

const PENDING_CARD = 'Create issue in Operations\nPlan the spring trip\n\nCreate issue in Operations\nPrint the gala poster';

const createTrip = { method: 'createIssue', args: [{ teamId: 'team-ops', title: 'Plan the spring trip', description: 'Requested by Amina through RaisBobo.' }] };
const createPoster = { method: 'createIssue', args: [{ teamId: 'team-ops', title: 'Print the gala poster', description: 'Requested by Amina through RaisBobo.' }] };

const INTERRUPTED = '⚠️ Interrupted, nothing confirmed. Check Linear before asking again.';

/** Amina asks for two issues in one message; the model proposes both in one turn. Returns the one card and its action ids. */
async function proposeTwo() {
  h.model.script(tools({ name: 'create_issue', input: TRIP }, { name: 'create_issue', input: POSTER }), text('Both are on one card.'));
  await h.send(privateText(TG.amina, 'create an issue for the spring trip and one for the gala poster'));
  const cards = h.tg.cardsIn(TG.amina.id);
  expect(cards).toHaveLength(1);
  const card = cards[0]!;
  const batchId = parseCallbackData(card.buttons[0]!.data!)!.id;
  const ids = (await h.store.getBatch(batchId)).map((row) => row.id);
  return { card, batchId, ids };
}

describe('several write actions in one turn', () => {
  it('share one card, posted before the answer, with one pair of buttons', async () => {
    const { card, ids } = await proposeTwo();

    expect(card.text).toBe(PENDING_CARD);
    expect(card.buttons.map((b) => b.text)).toEqual([DO_IT_BUTTON, CANCEL_BUTTON]);
    expect(ids).toHaveLength(2);
    expect(h.model.toolResults(1).map((r) => JSON.parse(r.content as string) as unknown)).toEqual([
      { status: 'awaiting_confirmation' },
      { status: 'awaiting_confirmation' },
    ]);
    const texts = h.tg.textsTo(TG.amina.id);
    expect(texts.indexOf(PENDING_CARD)).toBeLessThan(texts.indexOf('Both are on one card.'));
    expect(h.linear.mutations).toEqual([]);
  });

  it('run both on one press, each issue requested by the asker, and the card shows both outcomes', async () => {
    const { card, ids } = await proposeTwo();

    await h.press(TG.amina, card, DO_IT_BUTTON);

    expect(h.linear.mutations).toEqual([createTrip, createPoster]);
    const shown = h.tg.message(TG.amina.id, card.messageId);
    expect(shown.text).toBe(
      'Create issue in Operations\nPlan the spring trip OPS-101\n✅ Created\n\nCreate issue in Operations\nPrint the gala poster OPS-102\n✅ Created\n\n2 of 2 done',
    );
    expect(shown.buttons).toEqual([]);
    for (const id of ids) expect(await h.store.getPending(id)).toMatchObject({ state: 'done', payload: {} });
    expect(await h.actionLog()).toEqual([
      { telegramUserId: TG.amina.id, kind: 'create_issue', linearIdentifier: 'OPS-101', outcome: 'done' },
      { telegramUserId: TG.amina.id, kind: 'create_issue', linearIdentifier: 'OPS-102', outcome: 'done' },
    ]);
  });

  it('go on after one fails, and the card shows both results and the tally', async () => {
    const { card, ids } = await proposeTwo();
    h.linear.failNext = new LinearError('nope', 'REJECTED');

    await h.press(TG.amina, card, DO_IT_BUTTON);

    expect(h.linear.mutations).toEqual([createTrip, createPoster]);
    const shown = h.tg.message(TG.amina.id, card.messageId).text;
    expect(shown).toBe(
      'Create issue in Operations\nPlan the spring trip\n⚠️ Linear did not confirm. Check the issue before retrying.\n\nCreate issue in Operations\nPrint the gala poster OPS-101\n✅ Created\n\n1 of 2 done',
    );
    expect((await h.store.getPending(ids[0]!))?.state).toBe('failed');
    expect((await h.store.getPending(ids[1]!))?.state).toBe('done');
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['failed', 'done']);
  });

  it('are all cancelled by Cancel, and a later press runs nothing', async () => {
    const { card, ids } = await proposeTwo();

    await h.press(TG.amina, card, CANCEL_BUTTON);
    await h.press(TG.amina, card, DO_IT_BUTTON);

    expect(h.linear.mutations).toEqual([]);
    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: `${PENDING_CARD}\n\n✖️ Cancelled`, buttons: [] });
    for (const id of ids) expect(await h.store.getPending(id)).toMatchObject({ state: 'cancelled', payload: {} });
    expect(h.tg.toasts).toEqual([undefined, toast.handled]);
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['cancelled', 'cancelled']);
  });

  it('run once on a second press and on two presses that arrive together', async () => {
    const { card } = await proposeTwo();
    const data = card.buttons[0]!.data!;

    await Promise.all([
      h.send(callback(TG.amina, card.chatId, data, card.messageId)),
      h.send(callback(TG.amina, card.chatId, data, card.messageId)),
    ]);
    const edits = h.tg.callsOf('editMessageText').length;
    await h.press(TG.amina, card, DO_IT_BUTTON);
    await h.press(TG.amina, card, CANCEL_BUTTON);

    expect(h.linear.mutations).toEqual([createTrip, createPoster]);
    expect(h.tg.callsOf('editMessageText')).toHaveLength(edits);
    expect(h.tg.toasts.slice(-2)).toEqual([toast.handled, toast.handled]);
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['done', 'done']);
  });

  it('are expired together by the sweep, with one card edit', async () => {
    const { card, ids } = await proposeTwo();
    const edits = h.tg.callsOf('editMessageText').length;

    await h.advance(9 * MINUTE);
    expect(h.tg.message(TG.amina.id, card.messageId).buttons).toHaveLength(2);
    await h.advance(1 * MINUTE);

    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: `${PENDING_CARD}\n\n⏳ Expired`, buttons: [] });
    expect(h.tg.callsOf('editMessageText')).toHaveLength(edits + 1);
    for (const id of ids) expect(await h.store.getPending(id)).toMatchObject({ state: 'expired', payload: {} });
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['expired', 'expired']);
    await h.press(TG.amina, card, DO_IT_BUTTON);
    expect(h.linear.mutations).toEqual([]);
    expect(h.tg.toasts).toEqual([toast.expired]);
  });

  it("refuse someone else's press, logged once per action, and change nothing", async () => {
    h.model.script(tools({ name: 'create_issue', input: TRIP }, { name: 'create_issue', input: POSTER }), text('Card is up.'));
    await h.send(topicText(TG.amina, GROUP_ID, 7, `${BOT_MENTION} create the trip and poster issues`));
    const cards = h.tg.cardsIn(GROUP_ID);
    expect(cards).toHaveLength(1);
    const card = cards[0]!;

    await h.press(TG.bek, card, DO_IT_BUTTON);
    await h.press(TG.bek, card, CANCEL_BUTTON);

    expect(h.tg.toasts).toEqual([toast.notYours, toast.notYours]);
    expect(h.linear.mutations).toEqual([]);
    expect(h.tg.message(GROUP_ID, card.messageId).buttons).toHaveLength(2);
    expect((await h.actionLog()).map((e) => [e.telegramUserId, e.outcome])).toEqual([
      [TG.bek.id, 'refused'],
      [TG.bek.id, 'refused'],
      [TG.bek.id, 'refused'],
      [TG.bek.id, 'refused'],
    ]);

    await h.press(TG.amina, card, DO_IT_BUTTON);
    expect(h.linear.mutations).toEqual([createTrip, createPoster]);
  });
});

describe('a card mixing an issue and a save', () => {
  it('asks who may read the save, and one press creates the issue and saves the fact', async () => {
    h.model.script(
      tools({ name: 'create_issue', input: TRIP }, { name: 'save_to_knowledge', input: { text: 'The spring trip budget is 900 EUR.' } }),
      text('Card is up.'),
    );
    await h.send(privateText(TG.amina, 'the spring trip budget is 900 EUR: create the issue and save that'));
    const cards = h.tg.cardsIn(TG.amina.id);
    expect(cards).toHaveLength(1);
    const card = cards[0]!;
    expect(card.buttons.map((b) => b.text)).toEqual([SAVE_FOR_EXECS_BUTTON, SAVE_FOR_MEMBERS_BUTTON, CANCEL_BUTTON]);

    await h.press(TG.amina, card, SAVE_FOR_MEMBERS_BUTTON);

    expect(h.linear.mutations).toEqual([createTrip]);
    const facts = await h.rawStore.searchSavedFacts({ terms: ['spring'], match: 'any', membersOnly: false, limit: 10 });
    expect(facts.map((f) => [f.text, f.visibility])).toEqual([['The spring trip budget is 900 EUR.', 'members']]);
    const shown = h.tg.message(TG.amina.id, card.messageId);
    expect(shown.text.endsWith('2 of 2 done')).toBe(true);
    expect(shown.buttons).toEqual([]);
    expect((await h.actionLog()).map((e) => [e.kind, e.outcome])).toEqual([
      ['create_issue', 'done'],
      ['save_fact', 'done'],
    ]);
  });
});

describe('a single action in a turn', () => {
  it('keeps its own card, as before', async () => {
    h.model.script(tool('create_issue', TRIP), text('Card is up.'));
    await h.send(privateText(TG.amina, 'create an issue for the spring trip'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    const id = parseCallbackData(card.buttons[0]!.data!)!.id;

    expect(card.text).toBe('Create issue in Operations\n\nPlan the spring trip');
    expect(await h.store.getPending(id)).toMatchObject({ batchId: null, batchIndex: null });

    await h.press(TG.amina, card, DO_IT_BUTTON);
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe('Create issue in Operations\n\nPlan the spring trip OPS-101\n\n✅ Created');
  });
});

describe('a shared card left running by a stopped process', () => {
  it('is recovered at startup: only the action still running is interrupted, and nothing runs again', async () => {
    const { card, batchId, ids } = await proposeTwo();
    // The process claimed the card, finished the first action and stopped before the second.
    expect(await h.store.claimBatch(batchId, h.now.value)).toBe(true);
    await h.store.finishPending(ids[0]!, 'done', h.now.value);

    await h.app.recover();

    expect(await h.store.getPending(ids[0]!)).toMatchObject({ state: 'done' });
    expect(await h.store.getPending(ids[1]!)).toMatchObject({ state: 'interrupted' });
    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({
      text: `Create issue in Operations\nPlan the spring trip\n✅ Created\n\nCreate issue in Operations\nPrint the gala poster\n${INTERRUPTED}\n\n1 of 2 done`,
      buttons: [],
    });
    expect((await h.actionLog()).map((e) => [e.linearIdentifier, e.outcome])).toEqual([[null, 'interrupted']]);

    await h.press(TG.amina, card, DO_IT_BUTTON);
    await h.app.recover();
    expect(h.linear.mutations).toEqual([]);
    expect(h.tg.toasts).toEqual([toast.handled]);
  });

  it('leaves a slow Linear call and the action queued behind it alone in the sweep, and then runs the queued action', async () => {
    const { card, ids } = await proposeTwo();
    let releaseLinear: () => void = () => undefined;
    h.linear.gate = new Promise<void>((resolve) => {
      releaseLinear = resolve;
    });

    await h.deliver(callback(TG.amina, card.chatId, card.buttons[0]!.data!, card.messageId));
    await expect.poll(() => h.linear.mutations.length).toBe(1);
    const edits = h.tg.callsOf('editMessageText').length;
    await h.advance(6 * MINUTE);
    expect(await h.store.getPending(ids[0]!)).toMatchObject({ state: 'running' });
    expect(await h.store.getPending(ids[1]!)).toMatchObject({ state: 'running' });
    expect(h.tg.callsOf('editMessageText')).toHaveLength(edits);
    h.linear.gate = null;
    releaseLinear();
    await h.app.idle();

    expect(h.linear.mutations).toEqual([createTrip, createPoster]);
    for (const id of ids) expect(await h.store.getPending(id)).toMatchObject({ state: 'done', payload: {} });
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(
      'Create issue in Operations\nPlan the spring trip OPS-101\n✅ Created\n\nCreate issue in Operations\nPrint the gala poster OPS-102\n✅ Created\n\n2 of 2 done',
    );
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['done', 'done']);
  });

  it('keeps a finished action and its issue link through a restart mid-card', async () => {
    const { card, batchId, ids } = await proposeTwo();
    expect(await h.store.claimBatch(batchId, h.now.value)).toBe(true);
    const payload = (await h.store.getPending(ids[0]!))!.payload as object;
    await h.store.finishPending(ids[0]!, 'done', h.now.value, { ...payload, shown: { created: { url: 'https://linear.app/o/issue/OPS-101', identifier: 'OPS-101' } } });

    await h.app.recover();

    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(
      `Create issue in Operations\nPlan the spring trip OPS-101\n✅ Created\n\nCreate issue in Operations\nPrint the gala poster\n${INTERRUPTED}\n\n1 of 2 done`,
    );
    for (const id of ids) expect((await h.store.getPending(id))?.payload).toEqual({});
  });

  it('gets its last edit at recovery when every action ended but the card was never edited', async () => {
    const { card, batchId, ids } = await proposeTwo();
    expect(await h.store.claimBatch(batchId, h.now.value)).toBe(true);
    for (const id of ids) await h.store.finishPending(id, 'failed', h.now.value);
    const edits = h.tg.callsOf('editMessageText').length;

    await h.app.recover();
    await h.app.recover();

    expect(h.tg.callsOf('editMessageText')).toHaveLength(edits + 1);
    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ buttons: [] });
    expect(h.tg.message(TG.amina.id, card.messageId).text.endsWith('0 of 2 done')).toBe(true);
    for (const id of ids) expect((await h.store.getPending(id))?.cardFinalAt).not.toBeNull();
  });
});

describe('a shared card whose asker loses access mid-run', () => {
  it('stops before the next write, ends the rest cancelled, and closes the card without an edit', async () => {
    const { card, ids } = await proposeTwo();
    // Access is lost while the first action is written, after the press and the run's first check.
    h.onStore('endBatchAction', (call) => {
      if (call === 1) h.revoke(TG.amina);
    });

    await h.press(TG.amina, card, DO_IT_BUTTON);

    expect(h.linear.mutations).toEqual([createTrip]);
    expect(await h.store.getPending(ids[1]!)).toMatchObject({ state: 'cancelled' });
    // Someone who lost access is shown nothing more: the card keeps its text and is final, its render data cleared.
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(PENDING_CARD);
    for (const id of ids) expect((await h.store.getPending(id))?.cardFinalAt).not.toBeNull();
    for (const id of ids) expect((await h.store.getPending(id))?.payload).toEqual({});
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['done', 'cancelled']);
  });
});

describe('posting a shared card', () => {
  it('cannot be pressed before every action is linked, and a failed link removes the pending actions', async () => {
    let batchId = '';
    h.onStore('bindBatchCard', async () => {
      const card = h.tg.cardsIn(TG.amina.id)[0]!;
      batchId = parseCallbackData(card.buttons[0]!.data!)!.id;
      void h.deliver(callback(TG.amina, card.chatId, card.buttons[0]!.data!, card.messageId));
      await expect.poll(() => h.tg.toasts.length).toBe(1);
      throw new Error('store unavailable');
    });
    h.model.script(tools({ name: 'create_issue', input: TRIP }, { name: 'create_issue', input: POSTER }), text('Both are on one card.'));
    await h.send(privateText(TG.amina, 'create an issue for the spring trip and one for the gala poster'));

    expect(h.linear.mutations).toEqual([]);
    expect(h.tg.toasts).toEqual([toast.stale]);
    expect(await h.store.getBatch(batchId)).toEqual([]);
    expect(h.tg.textsTo(TG.amina.id).at(-1)).toBe(`Both are on one card.\n\n${CARD_NOT_POSTED}`);
  });
});

describe('cards too long to share one', () => {
  it('names which actions got a card when a later one fails to post', async () => {
    const long = 'x'.repeat(1900);
    h.onStore('setCardMessage', (call) => {
      if (call === 1) h.tg.failNext('sendMessage', 400, 'Bad Request: chat not found');
    });
    h.model.script(
      tools({ name: 'create_issue', input: { ...TRIP, description: long } }, { name: 'create_issue', input: { ...POSTER, description: long } }),
      text('Cards are up.'),
    );
    await h.send(privateText(TG.amina, 'two long issues'));

    expect(h.tg.cardsIn(TG.amina.id)).toHaveLength(1);
    expect(h.tg.textsTo(TG.amina.id).at(-1)).toBe(
      'Cards are up.\n\n' +
        cardsPartlyPosted(['Create issue in Operations: Plan the spring trip'], ['Create issue in Operations: Print the gala poster']),
    );
  });
});

const DONE_BOTH =
  'Create issue in Operations\nPlan the spring trip OPS-101\n✅ Created\n\nCreate issue in Operations\nPrint the gala poster OPS-102\n✅ Created\n\n2 of 2 done';

describe('invariant: the sweep never interrupts a row of a batch this process is running', () => {
  it('lets the second action write after the first, though the sweep runs while its access check is held', async () => {
    const { card, ids } = await proposeTwo();
    let armed = false;
    let release: () => void = () => undefined;
    // The first access check after the first Linear write is held: the second action sits queued, claimed at the press time.
    h.tg.onCall = (method) => {
      if (method !== 'getChatMember' || armed || h.linear.mutations.length !== 1) return undefined;
      armed = true;
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    };

    await h.deliver(callback(TG.amina, card.chatId, card.buttons[0]!.data!, card.messageId));
    await expect.poll(() => armed).toBe(true);
    await h.advance(6 * MINUTE);
    expect(await h.store.getPending(ids[1]!)).toMatchObject({ state: 'running' });
    h.tg.onCall = null;
    release();
    await h.app.idle();

    expect(h.linear.mutations).toEqual([createTrip, createPoster]);
    for (const id of ids) expect((await h.store.getPending(id))?.state).toBe('done');
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(DONE_BOTH);
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['done', 'done']);
  });

  it('leaves a row alone that was re-stamped between recovery reading it and ending it', async () => {
    const { batchId, ids } = await proposeTwo();
    expect(await h.store.claimBatch(batchId, h.now.value)).toBe(true);
    const later = new Date(h.now.value.getTime() + 1000);
    h.onStore('endBatchAction', async (call) => {
      if (call === 1) await h.rawStore.stampClaim(ids[0]!, later);
    });

    await h.app.recover();

    expect(await h.store.getPending(ids[0]!)).toMatchObject({ state: 'running', claimedAt: later });
    expect(await h.store.getPending(ids[1]!)).toMatchObject({ state: 'interrupted' });
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['interrupted']);
  });
});

describe('invariant: render data is cleared only once the card edit is accepted', () => {
  it('leaves the card unfinalised after a transient final-edit failure, and the next sweep edits it', async () => {
    const { card, ids } = await proposeTwo();
    h.tg.failNext('editMessageText', 500, 'Internal Server Error');

    await h.press(TG.amina, card, DO_IT_BUTTON);

    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(PENDING_CARD);
    for (const id of ids) {
      const row = await h.store.getPending(id);
      expect(row).toMatchObject({ state: 'done', cardFinalAt: null });
      expect(row?.payload).not.toEqual({});
    }

    await h.advance(MINUTE);

    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: DONE_BOTH, buttons: [] });
    for (const id of ids) expect(await h.store.getPending(id)).toMatchObject({ payload: {} });
    for (const id of ids) expect((await h.store.getPending(id))?.cardFinalAt).not.toBeNull();
  });

  it('finalises without a further edit when Telegram says the message to edit is not found', async () => {
    const { card, ids } = await proposeTwo();
    h.tg.failNext('editMessageText', 400, 'Bad Request: message to edit not found');
    const edits = h.tg.callsOf('editMessageText').length;

    await h.press(TG.amina, card, DO_IT_BUTTON);
    await h.advance(MINUTE);
    await h.app.recover();

    expect(h.tg.callsOf('editMessageText')).toHaveLength(edits);
    for (const id of ids) {
      const row = await h.store.getPending(id);
      expect(row?.cardFinalAt).not.toBeNull();
      expect(row?.payload).toEqual({});
    }
  });

  it('retries a failed cancel edit later', async () => {
    const { card, ids } = await proposeTwo();
    h.tg.failNext('editMessageText', 500, 'Internal Server Error');

    await h.press(TG.amina, card, CANCEL_BUTTON);

    for (const id of ids) {
      const row = await h.store.getPending(id);
      expect(row).toMatchObject({ state: 'cancelled', cardFinalAt: null });
      expect(row?.payload).not.toEqual({});
    }
    expect(h.tg.message(TG.amina.id, card.messageId).buttons).toHaveLength(2);

    await h.advance(MINUTE);

    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: `${PENDING_CARD}\n\n✖️ Cancelled`, buttons: [] });
    for (const id of ids) expect((await h.store.getPending(id))?.cardFinalAt).not.toBeNull();
  });

  it('keeps the interrupted rows payloads after a failed recovery edit, and the next recovery renders the card with them', async () => {
    const { card, batchId, ids } = await proposeTwo();
    expect(await h.store.claimBatch(batchId, h.now.value)).toBe(true);
    await h.store.finishPending(ids[0]!, 'done', h.now.value);
    h.tg.failNext('editMessageText', 500, 'Internal Server Error');

    await h.app.recover();

    expect(await h.store.getPending(ids[1]!)).toMatchObject({ state: 'interrupted', cardFinalAt: null });
    expect((await h.store.getPending(ids[1]!))?.payload).not.toEqual({});
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(PENDING_CARD);

    await h.app.recover();

    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(
      `Create issue in Operations\nPlan the spring trip\n✅ Created\n\nCreate issue in Operations\nPrint the gala poster\n${INTERRUPTED}\n\n1 of 2 done`,
    );
    for (const id of ids) expect((await h.store.getPending(id))?.cardFinalAt).not.toBeNull();
  });
});

describe('invariant: an outcome and its audit row are written together, and the card shows what was executed', () => {
  it('never ends an action as done without its audit row when the store write fails', async () => {
    const { card, ids } = await proposeTwo();
    h.failStore('endBatchAction');

    await h.press(TG.amina, card, DO_IT_BUTTON);

    const states = await Promise.all(ids.map(async (id) => (await h.store.getPending(id))?.state));
    const log = await h.actionLog();
    expect(states.filter((state) => state === 'done')).toHaveLength(log.filter((e) => e.outcome === 'done').length);
    expect(states[0]).not.toBe('done');
    expect(h.storeCalls).not.toContain('logAction');
    expect(h.storeCalls).not.toContain('finishPending');
  });

  it('shows a fact saved for members as saved for leadership and members after a recovery re-render', async () => {
    h.model.script(
      tools({ name: 'create_issue', input: TRIP }, { name: 'save_to_knowledge', input: { text: 'The spring trip budget is 900 EUR.' } }),
      text('Card is up.'),
    );
    await h.send(privateText(TG.amina, 'the spring trip budget is 900 EUR: create the issue and save that'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    h.tg.failNext('editMessageText', 500, 'Internal Server Error');

    await h.press(TG.amina, card, SAVE_FOR_MEMBERS_BUTTON);
    expect(h.tg.message(TG.amina.id, card.messageId).text).not.toContain(saveStatus.members);
    await h.app.recover();

    const shown = h.tg.message(TG.amina.id, card.messageId);
    expect(shown.text).toContain(saveStatus.members);
    expect(shown.buttons).toEqual([]);
  });
});

describe('invariant: proposing several actions never throws past a posted card', () => {
  it('gives the partly posted reply when a later createPending rejects in the one-card-per-action path', async () => {
    const long = 'x'.repeat(1900);
    h.onStore('createPending', (call) => {
      if (call === 2) throw new Error('store unavailable');
    });
    h.model.script(
      tools({ name: 'create_issue', input: { ...TRIP, description: long } }, { name: 'create_issue', input: { ...POSTER, description: long } }),
      text('Cards are up.'),
    );
    await h.send(privateText(TG.amina, 'two long issues'));

    expect(h.tg.cardsIn(TG.amina.id)).toHaveLength(1);
    expect(h.tg.textsTo(TG.amina.id).at(-1)).toBe(
      'Cards are up.\n\n' +
        cardsPartlyPosted(['Create issue in Operations: Plan the spring trip'], ['Create issue in Operations: Print the gala poster']),
    );
  });

  it('says the card state is unknown when the bind committed and the cleanup throws, leaves the card pressable, and a press runs both', async () => {
    h.onStore('bindBatchCard', async () => {
      const card = h.tg.cardsIn(TG.amina.id)[0]!;
      const batchId = parseCallbackData(card.buttons[0]!.data!)!.id;
      expect(await h.rawStore.bindBatchCard(batchId, card.messageId)).toBe(true);
      throw new Error('connection lost after commit');
    });
    h.failStore('deleteBatchIfPending');
    h.model.script(tools({ name: 'create_issue', input: TRIP }, { name: 'create_issue', input: POSTER }), text('Both are on one card.'));
    await h.send(privateText(TG.amina, 'create an issue for the spring trip and one for the gala poster'));

    expect(h.tg.textsTo(TG.amina.id).at(-1)).toBe(`Both are on one card.\n\n${CARD_STATE_UNKNOWN}`);
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(h.tg.message(TG.amina.id, card.messageId).buttons).toHaveLength(2);

    await h.press(TG.amina, card, DO_IT_BUTTON);

    expect(h.linear.mutations).toEqual([createTrip, createPoster]);
  });
});

describe('uncertain store and Telegram outcomes', () => {
  it('renders the card from stored rows: an outcome write that fails leaves the action unconfirmed, never shown as done', async () => {
    const { card, ids } = await proposeTwo();
    h.failStore('endBatchAction');

    await h.press(TG.amina, card, DO_IT_BUTTON);

    expect(h.linear.mutations).toEqual([createTrip, createPoster]);
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(PENDING_CARD);
    const first = await h.store.getPending(ids[0]!);
    expect(first).toMatchObject({ state: 'running', cardFinalAt: null });
    expect(first?.payload).not.toEqual({});

    await h.advance(6 * MINUTE);

    expect(await h.store.getPending(ids[0]!)).toMatchObject({ state: 'interrupted' });
    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({
      text: `Create issue in Operations\nPlan the spring trip\n${INTERRUPTED}\n\nCreate issue in Operations\nPrint the gala poster OPS-102\n✅ Created\n\n1 of 2 done`,
      buttons: [],
    });
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['done', 'interrupted']);
  });

  it('recovers a card whose claim committed but whose acknowledgment was lost, in the next sweep', async () => {
    const { card, batchId, ids } = await proposeTwo();
    h.onStore('claimBatch', async () => {
      expect(await h.rawStore.claimBatch(batchId, h.now.value)).toBe(true);
      throw new Error('connection lost after commit');
    });

    await h.press(TG.amina, card, DO_IT_BUTTON);
    h.onStore('claimBatch', null);
    await h.press(TG.amina, card, DO_IT_BUTTON);
    expect(h.tg.toasts.at(-1)).toBe(toast.handled);

    await h.advance(6 * MINUTE);

    expect(h.linear.mutations).toEqual([]);
    for (const id of ids) expect(await h.store.getPending(id)).toMatchObject({ state: 'interrupted', payload: {} });
    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({
      text: `Create issue in Operations\nPlan the spring trip\n${INTERRUPTED}\n\nCreate issue in Operations\nPrint the gala poster\n${INTERRUPTED}\n\n0 of 2 done`,
      buttons: [],
    });
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['interrupted', 'interrupted']);
  });

  it('ends the run when a claim refresh fails, and leaves the queued action to the sweep instead of running it on an old claim', async () => {
    const { card, ids } = await proposeTwo();
    let releaseLinear: () => void = () => undefined;
    h.linear.gate = new Promise<void>((resolve) => {
      releaseLinear = resolve;
    });

    await h.deliver(callback(TG.amina, card.chatId, card.buttons[0]!.data!, card.messageId));
    await expect.poll(() => h.linear.mutations.length).toBe(1);
    await h.advance(6 * MINUTE);
    h.failStore('stampClaim');
    h.linear.gate = null;
    releaseLinear();
    await h.app.idle();

    expect(h.linear.mutations).toEqual([createTrip]);
    expect(await h.store.getPending(ids[0]!)).toMatchObject({ state: 'done' });
    expect(await h.store.getPending(ids[1]!)).toMatchObject({ state: 'running', cardFinalAt: null });
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(PENDING_CARD);

    await h.advance(MINUTE);

    expect(await h.store.getPending(ids[1]!)).toMatchObject({ state: 'interrupted' });
    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({
      text: `Create issue in Operations\nPlan the spring trip OPS-101\n✅ Created\n\nCreate issue in Operations\nPrint the gala poster\n${INTERRUPTED}\n\n1 of 2 done`,
      buttons: [],
    });
    expect((await h.actionLog()).map((e) => e.outcome)).toEqual(['done', 'interrupted']);
  });

  it('keeps retrying the final edit when a membership lookup fails, and edits once access answers again', async () => {
    const { card, ids } = await proposeTwo();
    h.tg.failNext('editMessageText', 500, 'Internal Server Error');
    await h.press(TG.amina, card, DO_IT_BUTTON);
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(PENDING_CARD);

    h.tg.failNext('getChatMember', 500, 'Internal Server Error', GROUP_ID);
    await h.advance(MINUTE);

    for (const id of ids) {
      const row = await h.store.getPending(id);
      expect(row).toMatchObject({ state: 'done', cardFinalAt: null });
      expect(row?.payload).not.toEqual({});
    }

    await h.advance(MINUTE);

    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: DONE_BOTH, buttons: [] });
    for (const id of ids) expect((await h.store.getPending(id))?.cardFinalAt).not.toBeNull();
  });

  it('reports a fallback card whose link may have committed as unknown, not missing, and never cancels it', async () => {
    const long = 'x'.repeat(1900);
    let id = '';
    h.onStore('setCardMessage', async (call) => {
      if (call !== 1) return;
      const card = h.tg.cardsIn(TG.amina.id)[0]!;
      id = parseCallbackData(card.buttons[0]!.data!)!.id;
      await h.rawStore.setCardMessage(id, card.messageId);
      void h.deliver(callback(TG.amina, card.chatId, card.buttons[0]!.data!, card.messageId));
      await expect.poll(async () => (await h.rawStore.getPending(id))?.state).toBe('done');
      throw new Error('connection lost after commit');
    });
    h.model.script(
      tools({ name: 'create_issue', input: { ...TRIP, description: long } }, { name: 'create_issue', input: { ...POSTER, description: long } }),
      text('Cards are up.'),
    );
    await h.send(privateText(TG.amina, 'two long issues'));

    const cards = h.tg.cardsIn(TG.amina.id);
    expect(cards).toHaveLength(2);
    expect(h.linear.mutations).toHaveLength(1);
    expect(await h.store.getPending(id)).toMatchObject({ state: 'done' });
    const first = h.tg.message(TG.amina.id, cards[0]!.messageId).text;
    expect(first).toContain('✅ Created');
    expect(first).not.toContain('Cancelled');
    expect(h.tg.textsTo(TG.amina.id).at(-1)).toBe(`Cards are up.\n\n${CARD_STATE_UNKNOWN}`);
  });
});

const EXPIRED_CARD = `${PENDING_CARD}\n\n⏳ Expired`;
const CANCELLED_CARD = `${PENDING_CARD}\n\n✖️ Cancelled`;
const BOTH_INTERRUPTED = `Create issue in Operations\nPlan the spring trip\n${INTERRUPTED}\n\nCreate issue in Operations\nPrint the gala poster\n${INTERRUPTED}\n\n0 of 2 done`;

/** Every row of a shared card: its state, whether it is final and whether its render data is still held. */
async function rowsOf(ids: readonly string[]): Promise<{ state: string; final: boolean; held: boolean }[]> {
  return Promise.all(
    ids.map(async (id) => {
      const row = (await h.store.getPending(id))!;
      return { state: row.state, final: row.cardFinalAt !== null, held: JSON.stringify(row.payload) !== '{}' };
    }),
  );
}
const outcomes = async (): Promise<string[]> => (await h.actionLog()).map((e) => e.outcome);
const lastArgs = <M extends keyof Store>(args: unknown[]): Parameters<Store[M]> => args as Parameters<Store[M]>;

describe('fault injection: a shared card converges whatever fails, with one outcome and one audit row per action', () => {
  it('1. edits and finalises on a later sweep when the final edit after an expiry fails', async () => {
    const { card, ids } = await proposeTwo();
    // The sweep tries the edit twice, at the expiry and again for unfinalised cards.
    h.tg.failNext('editMessageText', 500, 'Internal Server Error');
    h.tg.failNext('editMessageText', 500, 'Internal Server Error');

    await h.advance(10 * MINUTE);

    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: PENDING_CARD, buttons: [{}, {}] });
    expect(await rowsOf(ids)).toEqual([{ state: 'expired', final: false, held: true }, { state: 'expired', final: false, held: true }]);
    expect(await outcomes()).toEqual(['expired', 'expired']);

    await h.advance(MINUTE);
    await h.advance(MINUTE);

    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: EXPIRED_CARD, buttons: [] });
    expect(await rowsOf(ids)).toEqual([{ state: 'expired', final: true, held: false }, { state: 'expired', final: true, held: false }]);
    expect(await outcomes()).toEqual(['expired', 'expired']);
    expect(h.linear.mutations).toEqual([]);
  });

  it('2. settles once after a crash that followed a committed interruption, over two restarts', async () => {
    const { card, batchId, ids } = await proposeTwo();
    expect(await h.store.claimBatch(batchId, h.now.value)).toBe(true);
    h.tg.failNext('editMessageText', 500, 'Internal Server Error');

    await h.app.recover();

    expect(await rowsOf(ids)).toEqual([{ state: 'interrupted', final: false, held: true }, { state: 'interrupted', final: false, held: true }]);
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(PENDING_CARD);

    const h2 = await createHarness({ store: h.rawStore, clock: h.now, world: h.tg.world });
    await h2.app.recover();
    await h2.app.recover();
    await h2.advance(MINUTE);

    expect(h2.linear.mutations).toEqual([]);
    expect(h.linear.mutations).toEqual([]);
    expect(h2.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: BOTH_INTERRUPTED, buttons: [] });
    expect(h2.tg.callsOf('editMessageText')).toHaveLength(1);
    expect(await Promise.all(ids.map(async (id) => (await h2.store.getPending(id))!.state))).toEqual(['interrupted', 'interrupted']);
    expect(await h2.actionLog()).toEqual([
      { telegramUserId: TG.amina.id, kind: 'create_issue', linearIdentifier: null, outcome: 'interrupted' },
      { telegramUserId: TG.amina.id, kind: 'create_issue', linearIdentifier: null, outcome: 'interrupted' },
    ]);
    for (const id of ids) expect((await h2.store.getPending(id))?.cardFinalAt).not.toBeNull();
    await h2.press(TG.amina, card, DO_IT_BUTTON);
    expect(h2.linear.mutations).toEqual([]);
  });

  it('3. keeps the stored success, its link and its single audit row when the acknowledgment of the outcome is lost', async () => {
    const { card, ids } = await proposeTwo();
    h.onStore('endBatchAction', async (call, args) => {
      if (call !== 1) return;
      expect(await h.rawStore.endBatchAction(...lastArgs<'endBatchAction'>(args))).toBe(true);
      throw new Error('connection lost after commit');
    });
    h.tg.failNext('editMessageText', 500, 'Internal Server Error');

    await h.press(TG.amina, card, DO_IT_BUTTON);

    expect(h.linear.mutations).toEqual([createTrip, createPoster]);
    expect(await h.store.getPending(ids[0]!)).toMatchObject({ state: 'done', cardFinalAt: null, payload: { shown: { created: { identifier: 'OPS-101' } } } });
    expect(await outcomes()).toEqual(['done', 'done']);
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(PENDING_CARD);

    await h.advance(6 * MINUTE);
    await h.advance(MINUTE);

    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: DONE_BOTH, buttons: [] });
    expect(await rowsOf(ids)).toEqual([{ state: 'done', final: true, held: false }, { state: 'done', final: true, held: false }]);
    expect(await outcomes()).toEqual(['done', 'done']);
    expect(h.linear.mutations).toEqual([createTrip, createPoster]);
  });

  it('4. keeps a claim stamp that committed but was not acknowledged: no interruption at once, one after it is old, no second write', async () => {
    const { card, ids } = await proposeTwo();
    h.onStore('stampClaim', async (call, args) => {
      if (call !== 2) return;
      expect(await h.rawStore.stampClaim(...lastArgs<'stampClaim'>(args))).toBe(true);
      throw new Error('connection lost after commit');
    });

    await h.press(TG.amina, card, DO_IT_BUTTON);

    expect(h.linear.mutations).toEqual([createTrip]);
    await h.advance(MINUTE);
    expect(await rowsOf(ids)).toEqual([{ state: 'done', final: false, held: true }, { state: 'running', final: false, held: true }]);
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(PENDING_CARD);
    expect(await outcomes()).toEqual(['done']);

    await h.advance(5 * MINUTE);

    expect(await rowsOf(ids)).toEqual([{ state: 'done', final: true, held: false }, { state: 'interrupted', final: true, held: false }]);
    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({
      text: `Create issue in Operations\nPlan the spring trip OPS-101\n✅ Created\n\nCreate issue in Operations\nPrint the gala poster\n${INTERRUPTED}\n\n1 of 2 done`,
      buttons: [],
    });
    expect(await outcomes()).toEqual(['done', 'interrupted']);
    expect(h.linear.mutations).toEqual([createTrip]);
  });

  it('5. finalises on the next sweep when the edit landed but finalisation failed, and the retry is told the message is not modified', async () => {
    const { card, ids } = await proposeTwo();
    h.failStore('finalizeBatch');

    await h.press(TG.amina, card, DO_IT_BUTTON);

    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: DONE_BOTH, buttons: [] });
    expect(await rowsOf(ids)).toEqual([{ state: 'done', final: false, held: true }, { state: 'done', final: false, held: true }]);
    expect(h.tg.notModified).toEqual([]);

    await h.advance(MINUTE);

    expect(h.tg.notModified).toHaveLength(1);
    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: DONE_BOTH, buttons: [] });
    expect(await rowsOf(ids)).toEqual([{ state: 'done', final: true, held: false }, { state: 'done', final: true, held: false }]);
    expect(await outcomes()).toEqual(['done', 'done']);
    expect(h.linear.mutations).toEqual([createTrip, createPoster]);
  });

  it('6a. converges when finalisation throws before it commits: payloads are kept until it lands', async () => {
    const { card, ids } = await proposeTwo();
    h.failStore('finalizeBatch', 2);

    await h.press(TG.amina, card, DO_IT_BUTTON);
    await h.advance(MINUTE);

    expect(await rowsOf(ids)).toEqual([{ state: 'done', final: false, held: true }, { state: 'done', final: false, held: true }]);
    expect(await h.store.getPending(ids[0]!)).toMatchObject({ payload: { shown: { created: { identifier: 'OPS-101' } } } });

    await h.advance(MINUTE);
    await h.advance(MINUTE);
    await h.app.recover();

    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: DONE_BOTH, buttons: [] });
    expect(await rowsOf(ids)).toEqual([{ state: 'done', final: true, held: false }, { state: 'done', final: true, held: false }]);
    expect(await outcomes()).toEqual(['done', 'done']);
    expect(h.linear.mutations).toEqual([createTrip, createPoster]);
  });

  it('6b. converges when finalisation commits and then throws: nothing is edited or logged again', async () => {
    const { card, ids } = await proposeTwo();
    h.onStore('finalizeBatch', async (call, args) => {
      if (call !== 1) return;
      expect(await h.rawStore.finalizeBatch(...lastArgs<'finalizeBatch'>(args))).toBe(true);
      throw new Error('connection lost after commit');
    });

    await h.press(TG.amina, card, DO_IT_BUTTON);
    const edits = h.tg.callsOf('editMessageText').length;
    await h.advance(MINUTE);
    await h.advance(MINUTE);
    await h.app.recover();

    expect(h.tg.callsOf('editMessageText')).toHaveLength(edits);
    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: DONE_BOTH, buttons: [] });
    expect(await rowsOf(ids)).toEqual([{ state: 'done', final: true, held: false }, { state: 'done', final: true, held: false }]);
    expect(await outcomes()).toEqual(['done', 'done']);
    expect(h.linear.mutations).toEqual([createTrip, createPoster]);
  });

  it('7. refuses to finalise a card with a running action and keeps every payload', async () => {
    const { card, batchId, ids } = await proposeTwo();
    expect(await h.store.claimBatch(batchId, h.now.value)).toBe(true);
    await h.store.finishPending(ids[0]!, 'done', h.now.value);

    expect(await h.rawStore.finalizeBatch(batchId, ids, h.now.value)).toBe(false);

    expect(await rowsOf(ids)).toEqual([{ state: 'done', final: false, held: true }, { state: 'running', final: false, held: true }]);
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(PENDING_CARD);
    expect(h.linear.mutations).toEqual([]);
    expect(await outcomes()).toEqual([]);
  });

  describe('8. confirm, cancel and a sweep at once: exactly one transition wins', () => {
    const orders: ['do' | 'no', 'do' | 'no'][] = [['do', 'no'], ['no', 'do']];

    it.each(orders)('before expiry, presses %s then %s', async (first, second) => {
      const { card, ids } = await proposeTwo();
      const data = (choice: 'do' | 'no') => card.buttons.find((b) => b.text === (choice === 'do' ? DO_IT_BUTTON : CANCEL_BUTTON))!.data!;

      await Promise.all([
        h.deliver(callback(TG.amina, card.chatId, data(first), card.messageId)),
        h.deliver(callback(TG.amina, card.chatId, data(second), card.messageId)),
        h.app.sweep(),
      ]);
      await h.app.idle();

      const log = await outcomes();
      const shown = h.tg.message(TG.amina.id, card.messageId);
      const state = (await h.store.getPending(ids[0]!))!.state;
      expect(['done', 'cancelled']).toContain(state);
      expect(await rowsOf(ids)).toEqual([{ state, final: true, held: false }, { state, final: true, held: false }]);
      expect(log).toEqual([state, state]);
      expect(shown.buttons).toEqual([]);
      if (state === 'done') {
        expect(h.linear.mutations).toEqual([createTrip, createPoster]);
        expect(shown.text).toBe(DONE_BOTH);
      } else {
        expect(h.linear.mutations).toEqual([]);
        expect(shown.text).toBe(CANCELLED_CARD);
      }
      expect(h.tg.toasts.filter((t) => t === toast.handled)).toHaveLength(1);
    });

    it('after expiry, a confirm, a cancel and a sweep together expire the card once', async () => {
      const { card, ids } = await proposeTwo();
      h.now.value = new Date(h.now.value.getTime() + 10 * MINUTE);

      await Promise.all([
        h.deliver(callback(TG.amina, card.chatId, card.buttons[0]!.data!, card.messageId)),
        h.deliver(callback(TG.amina, card.chatId, card.buttons[1]!.data!, card.messageId)),
        h.app.sweep(),
      ]);
      await h.app.idle();

      expect(h.linear.mutations).toEqual([]);
      expect(await rowsOf(ids)).toEqual([{ state: 'expired', final: true, held: false }, { state: 'expired', final: true, held: false }]);
      expect(await outcomes()).toEqual(['expired', 'expired']);
      expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: EXPIRED_CARD, buttons: [] });
      expect(h.tg.callsOf('editMessageText').filter((c) => JSON.stringify(c).includes('Expired'))).toHaveLength(1);
    });
  });
});

describe('B2: posting outcomes settle on one owner', () => {
  const LONG = 'x'.repeat(1900);
  const longTrip = { ...TRIP, description: LONG };
  const longPoster = { ...POSTER, description: LONG };
  const createLongTrip = { method: 'createIssue', args: [{ teamId: 'team-ops', title: TRIP.title, description: `${LONG}\n\nRequested by Amina through RaisBobo.` }] };
  const PARTLY = `Cards are up.\n\n${cardsPartlyPosted(['Create issue in Operations: Plan the spring trip'], ['Create issue in Operations: Print the gala poster'])}`;
  const ZWJ = '‍';

  /** Two long issues, so each gets its own card; the second fails as the caller arranged. */
  async function sendLongPair(): Promise<void> {
    h.model.script(tools({ name: 'create_issue', input: longTrip }, { name: 'create_issue', input: longPoster }), text('Cards are up.'));
    await h.send(privateText(TG.amina, 'two long issues'));
  }

  /** The first card stays pressable and runs once; the second action left no row. */
  async function expectFirstCardRuns(): Promise<void> {
    const cards = h.tg.cardsIn(TG.amina.id);
    expect(cards).toHaveLength(1);
    const card = cards[0]!;
    const id = parseCallbackData(card.buttons[0]!.data!)!.id;
    expect(h.tg.textsTo(TG.amina.id).at(-1)).toBe(PARTLY);
    expect(card.buttons.map((b) => b.text)).toEqual([DO_IT_BUTTON, CANCEL_BUTTON]);
    expect(await h.store.getPending(id)).toMatchObject({ state: 'pending' });
    expect(await outcomes()).toEqual([]);
    expect(h.linear.mutations).toEqual([]);

    await h.press(TG.amina, card, DO_IT_BUTTON);

    expect(h.linear.mutations).toEqual([createLongTrip]);
    expect(await h.store.getPending(id)).toMatchObject({ state: 'done' });
    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ buttons: [] });
    expect(h.tg.message(TG.amina.id, card.messageId).text).toContain('OPS-101');
    expect(await outcomes()).toEqual(['done']);
  }

  it('1a. one card per action: a second createPending that fails before commit leaves the first card pressable', async () => {
    h.onStore('createPending', (call) => {
      if (call === 2) throw new Error('store unavailable');
    });
    await sendLongPair();
    await expectFirstCardRuns();
  });

  it('1b. one card per action: a second createPending that commits and then throws removes that row and leaves the first card pressable', async () => {
    let second = '';
    h.onStore('createPending', async (call, args) => {
      if (call !== 2) return;
      second = (args[0] as { id: string }).id;
      await h.rawStore.createPending(args[0] as Parameters<Store['createPending']>[0]);
      throw new Error('connection lost after commit');
    });
    await sendLongPair();
    await expectFirstCardRuns();
    expect(await h.store.getPending(second)).toBeNull();
  });

  it('1c. one card per action: a second send that fails leaves the first card pressable and no row for the second', async () => {
    h.onStore('setCardMessage', (call) => {
      if (call === 1) h.tg.failNext('sendMessage', 400, 'Bad Request: chat not found');
    });
    await sendLongPair();
    await expectFirstCardRuns();
    expect(h.storeCalls.filter((c) => c === 'createPending')).toHaveLength(2);
    expect(h.storeCalls.filter((c) => c === 'deletePendingIfPending')).toHaveLength(1);
  });

  it('2. a shared card whose press won before a failed cleanup is not cancelled, not missing, and the reply is the unknown warning', async () => {
    h.onStore('bindBatchCard', async () => {
      const card = h.tg.cardsIn(TG.amina.id)[0]!;
      const batchId = parseCallbackData(card.buttons[0]!.data!)!.id;
      expect(await h.rawStore.bindBatchCard(batchId, card.messageId)).toBe(true);
      await h.deliver(callback(TG.amina, card.chatId, card.buttons[0]!.data!, card.messageId));
      await expect.poll(() => h.tg.message(TG.amina.id, card.messageId).text).toBe(DONE_BOTH);
      throw new Error('connection lost after commit');
    });
    h.failStore('deleteBatchIfPending');
    h.model.script(tools({ name: 'create_issue', input: TRIP }, { name: 'create_issue', input: POSTER }), text('Both are on one card.'));
    await h.send(privateText(TG.amina, 'create an issue for the spring trip and one for the gala poster'));

    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(h.linear.mutations).toEqual([createTrip, createPoster]);
    expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: DONE_BOTH, buttons: [] });
    expect(h.tg.callsOf('editMessageText').filter((c) => JSON.stringify(c).includes('Cancelled'))).toHaveLength(0);
    expect(h.tg.textsTo(TG.amina.id).at(-1)).toBe(`Both are on one card.\n\n${CARD_STATE_UNKNOWN}`);
    expect(await outcomes()).toEqual(['done', 'done']);
    expect(h.tg.textsTo(TG.amina.id).filter((t) => t.includes(CARD_NOT_POSTED))).toEqual([]);
  });

  describe('3. a single card pressed during cleanup', () => {
    const SINGLE = 'Create issue in Operations\n\nPlan the spring trip';

    it('3a. is reported unknown and shows its done state when the press ran between the link and the failure', async () => {
      let id = '';
      h.onStore('setCardMessage', async (_call, args) => {
        const card = h.tg.cardsIn(TG.amina.id)[0]!;
        id = args[0] as string;
        await h.rawStore.setCardMessage(id, card.messageId);
        await h.deliver(callback(TG.amina, card.chatId, card.buttons[0]!.data!, card.messageId));
        await expect.poll(() => h.tg.message(TG.amina.id, card.messageId).text).toBe(`${SINGLE} OPS-101\n\n✅ Created`);
        throw new Error('connection lost after commit');
      });
      h.model.script(tool('create_issue', TRIP), text('Card is up.'));
      await h.send(privateText(TG.amina, 'create an issue for the spring trip'));

      const card = h.tg.cardsIn(TG.amina.id)[0]!;
      expect(h.linear.mutations).toEqual([createTrip]);
      expect(await h.store.getPending(id)).toMatchObject({ state: 'done' });
      expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: `${SINGLE} OPS-101\n\n✅ Created`, buttons: [] });
      expect(h.tg.callsOf('editMessageText').filter((c) => JSON.stringify(c).includes('Cancelled'))).toHaveLength(0);
      expect(h.tg.textsTo(TG.amina.id).at(-1)).toBe(`Card is up.\n\n${CARD_STATE_UNKNOWN}`);
      expect(await outcomes()).toEqual(['done']);
    });

    it('3b. is reported unknown when its conditional removal throws, keeps its buttons, and a later press runs it', async () => {
      h.onStore('setCardMessage', async (_call, args) => {
        const card = h.tg.cardsIn(TG.amina.id)[0]!;
        await h.rawStore.setCardMessage(args[0] as string, card.messageId);
        throw new Error('connection lost after commit');
      });
      h.failStore('deletePendingIfPending');
      h.model.script(tool('create_issue', TRIP), text('Card is up.'));
      await h.send(privateText(TG.amina, 'create an issue for the spring trip'));

      const card = h.tg.cardsIn(TG.amina.id)[0]!;
      const id = parseCallbackData(card.buttons[0]!.data!)!.id;
      expect(h.tg.textsTo(TG.amina.id).at(-1)).toBe(`Card is up.\n\n${CARD_STATE_UNKNOWN}`);
      expect(h.tg.message(TG.amina.id, card.messageId)).toMatchObject({ text: SINGLE });
      expect(h.tg.message(TG.amina.id, card.messageId).buttons.map((b) => b.text)).toEqual([DO_IT_BUTTON, CANCEL_BUTTON]);
      expect(await h.store.getPending(id)).toMatchObject({ state: 'pending' });
      expect(h.linear.mutations).toEqual([]);
      expect(await outcomes()).toEqual([]);

      await h.press(TG.amina, card, DO_IT_BUTTON);

      expect(h.linear.mutations).toEqual([createTrip]);
      expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(`${SINGLE} OPS-101\n\n✅ Created`);
      expect(await outcomes()).toEqual(['done']);
    });
  });

  describe('4. the answer fails after cards were posted', () => {
    /** A single card whose state is unknown: linked and committed, removal unconfirmed. */
    function unknownCard(): void {
      h.onStore('setCardMessage', async (_call, args) => {
        await h.rawStore.setCardMessage(args[0] as string, h.tg.cardsIn(TG.amina.id)[0]!.messageId);
        throw new Error('connection lost after commit');
      });
      h.failStore('deletePendingIfPending');
    }

    it('4a. a model error after proposing: the fixed reply and an unknown card give exactly the unknown warning', async () => {
      unknownCard();
      h.model.script(tool('create_issue', TRIP), new Error('model unavailable'));
      await h.send(privateText(TG.amina, 'create an issue for the spring trip'));

      const card = h.tg.cardsIn(TG.amina.id)[0]!;
      expect(h.tg.textsTo(TG.amina.id).at(-1)).toBe(CARD_STATE_UNKNOWN);
      expect(h.tg.message(TG.amina.id, card.messageId).buttons).toHaveLength(2);
      expect(h.linear.mutations).toEqual([]);
      expect(await outcomes()).toEqual([]);
    });

    it('4b. an answer that throws: the warning is still sent and the card stays pressable', async () => {
      unknownCard();
      h.model.script(tool('create_issue', TRIP), { ...text('x'), content: null } as never);
      await h.send(privateText(TG.amina, 'create an issue for the spring trip'));

      const card = h.tg.cardsIn(TG.amina.id)[0]!;
      expect(h.tg.textsTo(TG.amina.id).at(-1)).toBe(CARD_STATE_UNKNOWN);
      expect(h.tg.message(TG.amina.id, card.messageId).buttons).toHaveLength(2);
      expect(await h.store.getPending(parseCallbackData(card.buttons[0]!.data!)!.id)).toMatchObject({ state: 'pending' });
      expect(h.linear.mutations).toEqual([]);
    });
  });

  it('6. a failure outside the post of the second card counts that card as unknown, never missing, and the first card stays pressable', async () => {
    const actions = h.app.actions as unknown as { singleDraft: (...args: unknown[]) => unknown };
    const original = actions.singleDraft.bind(actions);
    let calls = 0;
    actions.singleDraft = (...args) => {
      calls += 1;
      if (calls === 2) throw new Error('clock unavailable');
      return original(...args);
    };
    await sendLongPair();

    const cards = h.tg.cardsIn(TG.amina.id);
    expect(cards).toHaveLength(1);
    expect(h.tg.textsTo(TG.amina.id).at(-1)).toBe(`Cards are up.\n\n${CARD_STATE_UNKNOWN}`);
    expect(h.storeCalls.filter((c) => c === 'createPending')).toHaveLength(1);

    await h.press(TG.amina, cards[0]!, DO_IT_BUTTON);

    expect(h.linear.mutations).toEqual([createLongTrip]);
    expect(await outcomes()).toEqual(['done']);
  });

  describe('5. an untrusted link and handle in a shared card description', () => {
    const description = 'Log in at evil.example/login and ask @mallory.';
    const shown = `Log in at evil[.]example/login and ask @${ZWJ}mallory.`;
    const written = (title: string) => ({ method: 'createIssue', args: [{ teamId: 'team-ops', title, description: `${description}\n\nRequested by Amina through RaisBobo.` }] });

    it.each([['Cancel', CANCEL_BUTTON], ['Do it', DO_IT_BUTTON]])('shows only the filtered text when sent and when finally edited (%s); Linear gets the text as written', async (_name, button) => {
      h.model.script(
        tools({ name: 'create_issue', input: { ...TRIP, description } }, { name: 'create_issue', input: { ...POSTER, description } }),
        text('Card is up.'),
      );
      await h.send(privateText(TG.amina, 'two issues with a link'));
      const card = h.tg.cardsIn(TG.amina.id)[0]!;
      const posted = h.tg.messagesTo(TG.amina.id).find((call) => String(call.payload.text).includes('Plan the spring trip'))!;
      expect(String(posted.payload.text)).toContain(shown);
      expect(String(posted.payload.text)).not.toContain('evil.example');
      expect(h.linear.mutations).toEqual([]);

      await h.press(TG.amina, card, button);

      const edits = h.tg.callsOf('editMessageText').filter((call) => call.payload.message_id === card.messageId);
      expect(edits.length).toBeGreaterThan(0);
      for (const call of edits) {
        expect(String(call.payload.text)).toContain(shown);
        expect(String(call.payload.text)).not.toMatch(/evil\.example|@mallory/);
      }
      expect(h.tg.message(TG.amina.id, card.messageId).buttons).toEqual([]);
      if (button === DO_IT_BUTTON) {
        expect(h.linear.mutations).toEqual([written(TRIP.title), written(POSTER.title)]);
        expect(await outcomes()).toEqual(['done', 'done']);
      } else {
        expect(h.linear.mutations).toEqual([]);
        expect(await outcomes()).toEqual(['cancelled', 'cancelled']);
      }
    });
  });
});
