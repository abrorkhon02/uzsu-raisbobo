import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { statusIntro } from '../../src/copy';
import { createHarness, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { text, tool, tools } from '../helpers/fakeModel';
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

const POLL_CARD = 'Post a poll\n\nLunch?\n1. Pizza\n2. Sushi\nMembers can add options';
const DUE_CARD = 'Move due date to 30 Nov\n\nBook the hall for the winter meetup OPS-12';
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
async function slowTurn(first: ReturnType<typeof tool>, answer: string): Promise<void> {
  const one = gated(first);
  const two = gated(text(answer));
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
  it('a poll request sends the card only, and removes the status message', async () => {
    await slowTurn(tool('create_poll', { question: 'Lunch?', options: ['Pizza', 'Sushi'] }), 'Poll card is up. Press it. Pizza or sushi, such is life.');

    expect(sentTexts()).toHaveLength(2);
    expect(sentTexts()[0]).toBe(statusIntro[0]);
    expect(h.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual([POLL_CARD]);
    const statusId = h.tg.callsOf('sendMessage')[0]!.messageId;
    expect(h.tg.callsOf('deleteMessage').map((c) => c.payload.message_id)).toEqual([statusId]);
  });

  it('a Linear write sends the card only, and removes the status message', async () => {
    await slowTurn(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), 'The card is waiting for your press.');

    expect(sentTexts()).toHaveLength(2);
    expect(sentTexts()[0]).toBe(statusIntro[0]);
    expect(h.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual([DUE_CARD]);
    const statusId = h.tg.callsOf('sendMessage')[0]!.messageId;
    expect(h.tg.callsOf('deleteMessage').map((c) => c.payload.message_id)).toEqual([statusId]);
  });

  it('a card that fails to post still gets the text answer', async () => {
    h.tg.failNext('sendMessage', 400, 'Bad Request: chat not found');
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('The card could not be posted, try again.'));

    await h.send(privateText(TG.amina, 'move OPS-12 to the 30th'));

    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(sentTexts()).toContain('The card could not be posted, try again.');
  });

  it('a turn with one posted card and one refused tool call still gets the text answer', async () => {
    h.model.script(
      tools(
        { name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-11-30' } },
        { name: 'set_due_date', input: { identifier: 'NOPE-999', due_date: '2026-11-30' } },
      ),
      text('One card is up; NOPE-999 does not exist.'),
    );

    await h.send(privateText(TG.amina, 'move OPS-12 and NOPE-999 to the 30th'));

    expect(h.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual([DUE_CARD]);
    expect(sentTexts()).toHaveLength(2);
    expect(sentTexts()[1]).toBe('One card is up; NOPE-999 does not exist.');
  });

  it('a normal question is answered with text as before', async () => {
    h.model.script(text('Friday.'));

    await h.send(privateText(TG.amina, 'when is the gala?'));

    expect(sentTexts()).toEqual(['Friday.']);
  });
});
