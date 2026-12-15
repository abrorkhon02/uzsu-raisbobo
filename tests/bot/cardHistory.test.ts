import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { LinearError } from '../../src/linear/types';
import { createHarness, GROUP_ID, MINUTE, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { text, tool } from '../helpers/fakeModel';
import { BOT_MENTION, groupText, privateText, topicText } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const SUMMARY = 'set_due_date OPS-12';

/** Amina asks in private chat and the model proposes a due date change. */
async function propose() {
  h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('Card is up.'));
  await h.send(privateText(TG.amina, 'move OPS-12 to the 30th'));
  return h.tg.cardsIn(TG.amina.id)[0]!;
}

/** The stored history the next model call receives: everything before the new question. */
async function nextHistory(who = TG.amina): Promise<{ role: string; content: unknown }[]> {
  h.model.script(text('ok'));
  await h.send(privateText(who, 'and now?'));
  const messages = h.model.requests.at(-1)!.messages;
  return messages.slice(0, -1).map((m) => ({ role: m.role, content: m.content }));
}

const proposed = { role: 'assistant', content: `Card is up.\n[card proposed: ${SUMMARY}]` };
const question = { role: 'user', content: 'move OPS-12 to the 30th' };

describe('card outcomes in the conversation history', () => {
  it('records the proposal and then the done outcome after Do it', async () => {
    const card = await propose();
    await h.press(TG.amina, card, '✅ Do it');

    expect(await nextHistory()).toEqual([question, { role: 'assistant', content: `${proposed.content}\n[card done: ${SUMMARY}]` }]);
  });

  it('records a cancelled card', async () => {
    const card = await propose();
    await h.press(TG.amina, card, 'Cancel');

    expect(await nextHistory()).toEqual([question, { role: 'assistant', content: `${proposed.content}\n[card cancelled: ${SUMMARY}]` }]);
  });

  it('records a failed card when Linear refuses', async () => {
    const card = await propose();
    h.linear.failNext = new LinearError('nope', 'REJECTED');
    await h.press(TG.amina, card, '✅ Do it');

    expect(await nextHistory()).toEqual([question, { role: 'assistant', content: `${proposed.content}\n[card failed: ${SUMMARY}]` }]);
  });

  it('records an expired card swept by the minute timer', async () => {
    await propose();
    await h.advance(10 * MINUTE);

    expect(await nextHistory()).toEqual([question, { role: 'assistant', content: `${proposed.content}\n[card expired: ${SUMMARY}]` }]);
  });

  it('records an expired card found by a late press', async () => {
    const card = await propose();
    h.now.value = new Date(h.now.value.getTime() + 10 * MINUTE);
    await h.press(TG.amina, card, '✅ Do it');

    expect(await nextHistory()).toEqual([question, { role: 'assistant', content: `${proposed.content}\n[card expired: ${SUMMARY}]` }]);
  });

  it('adds nothing for a press by another person or a second press', async () => {
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('Card is up.'));
    await h.send(topicText(TG.amina, GROUP_ID, 7, `${BOT_MENTION} move OPS-12 to the 30th`));
    const card = h.tg.cardsIn(GROUP_ID)[0]!;
    await h.press(TG.bek, card, '✅ Do it');
    await h.press(TG.stranger, card, 'Cancel');

    h.model.script(text('ok'));
    await h.send(topicText(TG.amina, GROUP_ID, 7, `${BOT_MENTION} and now?`));
    const before = h.model.requests.at(-1)!.messages.slice(0, -1).map((m) => m.content);
    expect(before).toEqual([expect.stringContaining('move OPS-12'), `Card is up.\n[card proposed: ${SUMMARY}]`]);

    await h.press(TG.amina, card, '✅ Do it');
    await h.press(TG.amina, card, 'Cancel');
    h.model.script(text('ok'));
    await h.send(topicText(TG.amina, GROUP_ID, 7, `${BOT_MENTION} again?`));
    const after = h.model.requests.at(-1)!.messages.slice(0, -1).map((m) => m.content);
    // The note joins the most recent stored answer; the second press and the other presses add none.
    expect(after).toEqual([
      expect.stringContaining('move OPS-12'),
      `Card is up.\n[card proposed: ${SUMMARY}]`,
      expect.stringContaining('and now?'),
      `ok\n[card done: ${SUMMARY}]`,
    ]);
  });

  it("leaves another person's history in the same topic unchanged", async () => {
    h.model.script(text('Bek answer.'));
    await h.send(topicText(TG.bek, GROUP_ID, 7, `${BOT_MENTION} hello`));
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('Card is up.'));
    await h.send(topicText(TG.amina, GROUP_ID, 7, `${BOT_MENTION} move OPS-12 to the 30th`));
    await h.press(TG.amina, h.tg.cardsIn(GROUP_ID)[0]!, '✅ Do it');

    h.model.script(text('ok'));
    await h.send(topicText(TG.bek, GROUP_ID, 7, `${BOT_MENTION} again`));
    const history = h.model.requests.at(-1)!.messages.slice(0, -1).map((m) => m.content);
    expect(history).toEqual([expect.stringContaining('hello'), 'Bek answer.']);
  });
  it('adds no note for a card proposed before a restart', async () => {
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('Card is up.'));
    await h.send(topicText(TG.amina, GROUP_ID, 7, `${BOT_MENTION} move OPS-12 to the 30th`));
    const card = h.tg.cardsIn(GROUP_ID)[0]!;

    const after = await createHarness({ store: h.rawStore, clock: h.now, world: h.tg.world });
    after.model.script(text('Plain answer.'));
    await after.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} hello`));
    await after.press(TG.amina, card, '✅ Do it');

    after.model.script(text('ok'));
    await after.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} again`));
    const history = after.model.requests.at(-1)!.messages.slice(0, -1).map((m) => m.content);
    expect(history).toEqual([expect.stringContaining('hello'), 'Plain answer.']);
  });
});
