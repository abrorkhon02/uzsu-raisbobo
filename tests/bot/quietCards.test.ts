import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { statusIntro } from '../../src/copy';
import { createHarness, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { message, text, tool } from '../helpers/fakeModel';
import { privateText } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  h = await createHarness();
  h.tg.reset();
});
afterEach(() => {
  vi.useRealTimers();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const POLL_CARD = 'Post a poll\n\nLunch?\n1. Pizza\n2. Sushi';
const DUE_CARD = 'Move due date to 30 Nov (was 20 Nov)\n\nBook the hall for the winter meetup OPS-12';
const sentTexts = (): string[] => h.tg.textsTo(TG.amina.id);

/** A model step that reports when the bot reached it and answers once released. */
function gated<T>(message: T): { step: () => Promise<T>; release: () => void; entered: Promise<void> } {
  let release: () => void = () => undefined;
  let enter: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  return {
    step: async () => {
      enter();
      await wait;
      return message;
    },
    release,
    entered,
  };
}

/** A slow turn: the status message is posted before the second model step answers. */
async function slowTurn(first: ReturnType<typeof tool>, last: ReturnType<typeof text>): Promise<void> {
  const one = gated(first);
  const two = gated(last);
  h.model.script(one.step, two.step);
  const done = h.send(privateText(TG.amina, 'please'));
  await one.entered;
  await vi.advanceTimersByTimeAsync(4100);
  one.release();
  await two.entered;
  two.release();
  await done;
}

describe('a turn that posts a confirmation card', () => {
  it('an empty final text sends the card only, no fixed line, and removes the status message', async () => {
    await slowTurn(tool('create_poll', { question: 'Lunch?', options: ['Pizza', 'Sushi'] }), message([], 'end_turn'));

    expect(sentTexts()).toHaveLength(2);
    expect(sentTexts()[0]).toBe(statusIntro[0]);
    expect(h.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual([POLL_CARD]);
    const statusId = h.tg.callsOf('sendMessage')[0]!.messageId;
    expect(h.tg.callsOf('deleteMessage').map((c) => c.payload.message_id)).toEqual([statusId]);
  });

  it('a Linear write with an empty final text sends the card only', async () => {
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), message([], 'end_turn'));

    await h.send(privateText(TG.amina, 'move OPS-12 to the 30th'));

    expect(sentTexts()).toHaveLength(1);
    expect(h.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual([DUE_CARD]);
  });

  it('a question after the card is sent', async () => {
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('What time tomorrow?'));

    await h.send(privateText(TG.amina, 'move OPS-12 to the 30th and remind me tomorrow'));

    expect(h.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual([DUE_CARD]);
    expect(sentTexts()).toHaveLength(2);
    expect(sentTexts()[1]).toBe('What time tomorrow?');
  });

  const TWO_TASKS = ['Tea', 'Hall'].map((title) => ({ action: 'create', team: 'OPS', title, no_due_date: true }));
  const NOT_DONE = 'Not done: the budget, it has no team.';
  it.each([
    ['the card has no note on it', [tool('linear_batch', { steps: TWO_TASKS, not_included: ' ' }), text(NOT_DONE)], NOT_DONE],
    ['the turn posted another card too', [tool('linear_batch', { steps: TWO_TASKS, not_included: 'the budget' }), tool('create_poll', { question: 'Lunch?', options: ['Pizza', 'Sushi'] }), text(NOT_DONE)], NOT_DONE],
    [
      'another tool failed in the turn',
      [tool('linear_batch', { steps: TWO_TASKS, not_included: 'the budget' }), tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text(`${NOT_DONE}\nNot done: the due date of OPS-12, it needs a message of its own.`)],
      `${NOT_DONE}\nNot done: the due date of OPS-12, it needs a message of its own.`,
    ],
    ['a question stands beside it', [tool('linear_batch', { steps: TWO_TASKS, not_included: 'the budget' }), text(`Which team pays?\n${NOT_DONE}`)], `Which team pays?\n${NOT_DONE}`],
  ])('a "Not done:" line is sent when %s', async (_when, script, sent) => {
    h.model.script(...script);

    await h.send(privateText(TG.amina, 'tea, hall and the budget'));

    expect(sentTexts().at(-1)).toBe(sent);
  });

  it('a card that fails to post still gets the text answer', async () => {
    h.tg.failNext('sendMessage', 400, 'Bad Request: chat not found');
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('The card could not be posted, try again.'));

    await h.send(privateText(TG.amina, 'move OPS-12 to the 30th'));

    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(sentTexts()).toContain('The card could not be posted, try again.');
  });

  it('an empty final text without a card still gets the no-answer line', async () => {
    h.model.script(message([], 'end_turn'));

    await h.send(privateText(TG.amina, 'hello'));

    expect(sentTexts()).toHaveLength(1);
  });

  it('a normal question is answered with text as before', async () => {
    h.model.script(text('Friday.'));

    await h.send(privateText(TG.amina, 'when is the gala?'));

    expect(sentTexts()).toEqual(['Friday.']);
  });
});
