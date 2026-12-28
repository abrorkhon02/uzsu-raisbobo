import { describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { LinearError } from '../../src/linear/types';
import { MAX_MEMBER_BATCH_CARD_STEPS } from '../../src/tools/definitions';
import type { Started } from '../helpers/chatWeb';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, MINUTE, TG } from '../helpers/harness';
import { confirmLabel } from '../helpers/telegram';
import { AMINA, answered, ask, call, exchange, MAIN_ROW, outcome, register, start } from '../helpers/webConversations';

// Steps of a linear_batch card left out at the press, over the HTTP route the page calls.

const DATE = '2026-11-30';
const update = (identifier: string): object => ({ action: 'update', identifier, due_date: DATE });
const TEA = { action: 'create', team: 'OPS', title: 'Order the tea' };
const COMMENT = { action: 'comment', identifier: 'OPS-14', text: 'The kites are packed.' };
const FOUR = [update('OPS-12'), update('OPS-13'), TEA, update('OPS-14')];

interface Listed {
  id: string;
  messageId: number;
}

/** Amina asks for one card of these steps in the web chat. */
async function batch(s: Started, steps: object[]): Promise<Listed> {
  s.h.model.script(tool('linear_batch', { steps }), text('The card is ready.'));
  answered(await ask(s, 'please prepare these', { clientId: 'client-0001' }));
  const [, body] = outcome(await call(s, 'changes', {}));
  const cards = (body as { cards: Listed[] }).cards;
  expect(cards).toHaveLength(1);
  return cards[0]!;
}

const confirm = async (s: Started, body: object): Promise<[number, unknown]> => outcome(await call(s, 'confirm', body));
const writes = ({ h }: Started): unknown[] => h.linear.mutations.filter(({ method }) => method !== 'addComment').map(({ method, args }) => (method === 'updateIssue' ? args : method));
const comments = ({ h }: Started): unknown[] => h.linear.mutations.filter(({ method, args }) => method === 'addComment' && !String(args[1]).startsWith('Log:')).map(({ args }) => args[0]);
const moved = (id: string): unknown[] => [`issue-${id}`, { dueDate: DATE }];
/** The step number, the issue and the outcome of every audit row, in order. */
const audit = async (h: Started['h']): Promise<unknown[]> => {
  const numbers = await h.auditIds();
  return (await h.actionLog()).map(({ linearIdentifier, outcome: end }, index) => [numbers[index]!.step, linearIdentifier, end]);
};
const cardText = ({ h }: Started, { messageId }: Listed): string => h.tg.message(AMINA, messageId).text;
const refusedCall = [400, expect.anything()];

describe('steps left out of a card at the press', () => {
  it('runs the other two of four, under their own numbers, and ends the card as done', async () => {
    const s = await start();
    const card = await batch(s, FOUR);

    expect(await confirm(s, { cards: [card.id], without: { [card.id]: [3, 1] } })).toEqual([200, { cards: [{ id: card.id, state: 'done' }] }]);

    expect(writes(s)).toEqual([moved('OPS-13'), moved('OPS-14')]);
    expect(await audit(s.h)).toEqual([[2, 'OPS-13', 'done'], [4, 'OPS-14', 'done']]);
    expect(cardText(s, card)).toBe('Due date of OPS-13 moved to 30 Nov.\nDue date of OPS-14 moved to 30 Nov.\nLeft out: OPS-12, Order the tea');
    expect(await s.h.rawStore.getPending(card.id)).toMatchObject({ state: 'done', payload: { end: 'done' } });
  });

  it('leaves out a step of a card that is pressed on its own', async () => {
    const s = await start();
    const card = await batch(s, [update('OPS-12'), COMMENT]);

    expect(await confirm(s, { own: card.id, without: { [card.id]: [1] } })).toEqual([200, { cards: [{ id: card.id, state: 'done' }] }]);

    expect(writes(s)).toEqual([]);
    expect(comments(s)).toEqual(['issue-OPS-14']);
  });

  it('runs nothing more on a second press with another selection while the first one is at work', async () => {
    const s = await start();
    const card = await batch(s, FOUR);
    const updateIssue = s.h.linear.updateIssue.bind(s.h.linear);
    let second: Promise<void> | undefined;
    s.h.linear.updateIssue = async (...args) => {
      if (second === undefined) {
        // Linear works on the first step of the first press: "Do it" in Telegram asks for all four, and gets its answer.
        const toasted = new Promise<void>((resolve) => {
          s.h.tg.onCall = (method) => {
            if (method === 'answerCallbackQuery') resolve();
          };
        });
        second = s.h.press(TG.amina, s.h.tg.message(AMINA, card.messageId), confirmLabel(s.h.tg.message(AMINA, card.messageId)));
        await toasted;
      }
      return updateIssue(...args);
    };
    const ended = [200, { cards: [{ id: card.id, state: 'done' }] }];

    expect(await confirm(s, { cards: [card.id], without: { [card.id]: [1, 3] } })).toEqual(ended);
    expect(await confirm(s, { cards: [card.id], without: { [card.id]: [2, 4] } })).toEqual(ended);

    await second;
    expect(s.h.tg.toasts).toEqual(['Already handled.']);
    expect(writes(s)).toEqual([moved('OPS-13'), moved('OPS-14')]);
    expect(await audit(s.h)).toEqual([[2, 'OPS-13', 'done'], [4, 'OPS-14', 'done']]);
  });

  it('keeps the selection over a restart in the middle of the run', async () => {
    const s = await start();
    const card = await batch(s, [...FOUR, update('IT-7')]);
    // The process stops while Linear works on step 4, the second one to run.
    const updateIssue = s.h.linear.updateIssue.bind(s.h.linear);
    let calls = 0;
    const stopped = new Promise<void>((resolve) => {
      s.h.linear.updateIssue = (...args) => {
        if ((calls += 1) === 1) return updateIssue(...args);
        resolve();
        return new Promise(() => undefined);
      };
    });
    void confirm(s, { cards: [card.id], without: { [card.id]: [1, 3] } }).catch(() => undefined);
    await stopped;

    const after = await createHarness({ register, store: s.h.rawStore, clock: s.h.now, world: s.h.tg.world });
    await after.app.recover();

    expect(await audit(after)).toEqual([[2, 'OPS-13', 'done'], [5, 'IT-7', 'interrupted'], [4, 'OPS-14', 'unconfirmed']]);
    expect(after.linear.mutations).toEqual([]);
    expect(after.tg.message(AMINA, card.messageId).text).toBe(
      'Interrupted: some of these changes may already be in Linear, check them: OPS-13, OPS-14, IT-7',
    );
    expect(await after.rawStore.getPending(card.id)).toMatchObject({ state: 'interrupted' });
  });

  it('names the steps not reached apart from the left-out ones when Linear stops answering', async () => {
    const s = await start();
    const card = await batch(s, [...FOUR, update('IT-7')]);
    s.h.linear.failOn.updateIssue = new LinearError('socket closed', 'NETWORK');

    expect(await confirm(s, { cards: [card.id], without: { [card.id]: [1, 5] } })).toEqual([200, { cards: [{ id: card.id, state: 'failed' }] }]);

    expect(await audit(s.h)).toEqual([[2, 'OPS-13', 'failed'], [3, null, 'interrupted'], [4, 'OPS-14', 'interrupted']]);
    expect(cardText(s, card)).toBe('OPS-13: ⚠️ Linear did not confirm. Check the issue before retrying.\nNot changed: Order the tea, OPS-14\nLeft out: OPS-12, IT-7');
  });

  it('cancels the card when every step is left out', async () => {
    const s = await start();
    const card = await batch(s, FOUR);

    expect(await confirm(s, { cards: [card.id], without: { [card.id]: [1, 2, 3, 4] } })).toEqual([200, { cards: [{ id: card.id, state: 'skipped' }] }]);

    expect(s.h.linear.mutations).toEqual([]);
    expect(await audit(s.h)).toEqual([[null, null, 'cancelled']]);
    expect(cardText(s, card)).toBe('Cancelled.');
  });

  it('leaves nothing out of a card that names no steps in a call that leaves some out of another', async () => {
    const s = await start();
    const card = await batch(s, [update('OPS-12'), update('OPS-13')]);
    s.h.model.script(tool('linear_batch', { steps: [update('OPS-14'), update('IT-7')] }), text('The card is ready.'));
    answered(await ask(s, 'and these', { clientId: 'client-0002' }));
    const [, body] = outcome(await call(s, 'changes', {}));
    const second = (body as { cards: Listed[] }).cards.find(({ id }) => id !== card.id)!;

    await confirm(s, { cards: [card.id, second.id], without: { [second.id]: [1] } });

    expect(writes(s)).toEqual([moved('OPS-12'), moved('OPS-13'), moved('IT-7')]);
  });

  it.each([
    ['a number above the last step', [5]],
    ['zero', [0]],
    ['the same number twice', [2, 2]],
    ['a fraction', [1.5]],
    ['a number as text', ['1']],
    ['no number at all', []],
  ])('refuses %s and leaves the card waiting', async (_, steps) => {
    const s = await start();
    const card = await batch(s, FOUR);

    expect(await confirm(s, { cards: [card.id], without: { [card.id]: steps } })).toEqual(refusedCall);

    expect(s.h.linear.mutations).toEqual([]);
    expect(await s.h.rawStore.getPending(card.id)).toMatchObject({ state: 'pending' });
  });

  it('refuses steps left out of a card the call does not run', async () => {
    const s = await start();
    const card = await batch(s, FOUR);

    expect(await confirm(s, { skip: [card.id], without: { [card.id]: [1] } })).toEqual(refusedCall);

    expect(await s.h.rawStore.getPending(card.id)).toMatchObject({ state: 'pending' });
  });
});

describe('a card above the step limit of a member', () => {
  const COUNT = MAX_MEMBER_BATCH_CARD_STEPS + 1;
  const LEFT = Array.from({ length: COUNT - 1 }, (_, index) => index + 2);
  const long = [update('OPS-12'), ...Array.from({ length: COUNT - 1 }, (_, index) => ({ ...TEA, title: `Task ${index + 2}` }))];

  it('runs one of its steps for an exec', async () => {
    const s = await start();
    const card = await batch(s, long);

    expect(await confirm(s, { cards: [card.id], without: { [card.id]: LEFT } })).toEqual([200, { cards: [{ id: card.id, state: 'done' }] }]);

    expect(writes(s)).toEqual([moved('OPS-12')]);
  });

  it('runs none for someone who is only an officer by then, however few steps are left', async () => {
    const demoted: AccessRegister = { ...register, exec: [TG.bek.id] };
    const s = await start({ register: demoted });
    s.h.tg.setStatus(GROUP_ID, AMINA, 'member');
    await s.h.rawStore.insertRegisterPerson({ name: 'Amina', telegramId: AMINA, linearId: 'lu-amina', source: 'card', now: s.h.now.value });
    // The card as it was stored while she was an exec.
    const id = '99999999-9999-4999-8999-000000000001';
    const steps = Array.from({ length: COUNT }, (_, index) => ({ action: 'update', issueId: 'issue-OPS-12', identifier: 'OPS-12', title: 'Book the hall', dueDate: `2026-12-${index + 10}` }));
    await exchange(s.h, null, MAIN_ROW, 'card', AMINA, { card: true, rank: 'officer' });
    await s.h.rawStore.createPending({ id, telegramUserId: AMINA, chatId: AMINA, kind: 'linear_batch', payload: { kind: 'linear_batch', askerName: 'Amina', steps }, createdAt: s.h.now.value, expiresAt: new Date(s.h.now.value.getTime() + 10 * MINUTE) });
    await s.h.rawStore.setCardMessage(id, MAIN_ROW + 1);

    expect(await confirm(s, { cards: [id], without: { [id]: LEFT } })).toEqual([200, { cards: [{ id, state: 'refused' }] }]);

    expect(s.h.linear.mutations).toEqual([]);
    expect(await audit(s.h)).toEqual([[null, null, 'cancelled']]);
    expect(await s.h.rawStore.getPending(id)).toMatchObject({ state: 'cancelled' });
  });
});

describe('a task for several people that is pressed again', () => {
  const PEOPLE = ['Nodira', 'Farrux', 'Temur'];

  it('keeps whoever was left out at the first press out, whatever the second press leaves out', async () => {
    const s = await start();
    for (const [index, name] of PEOPLE.entries()) s.h.linear.users.push({ id: `lu-part-${index}`, name, email: `part${index}@uzsu.example` });
    const card = await batch(s, PEOPLE.map((assignee) => ({ action: 'create', team: 'OPS', title: 'Prepare the hall', due_date: DATE, assignee })));
    const create = s.h.linear.createIssue.bind(s.h.linear);
    let refuse = true;
    s.h.linear.createIssue = (input, authorize) => {
      if (refuse && input.assigneeId !== undefined) s.h.linear.failNext = new LinearError('issueCreate was not successful', 'REJECTED', { notLanded: true });
      return create(input, authorize);
    };
    await confirm(s, { cards: [card.id], without: { [card.id]: [3] } });
    refuse = false;
    const before = s.h.linear.mutations.length;

    await confirm(s, { cards: [card.id], without: { [card.id]: [2] } });

    const made = s.h.linear.mutations.slice(before).flatMap((mutation) => (mutation.method === 'createIssue' ? [(mutation.args[0] as { assigneeId?: string }).assigneeId] : []));
    expect(made).toEqual(['lu-part-0']);
  });
});
