import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { LinearError } from '../../src/linear/types';
import { createHarness, GROUP_ID, MINUTE, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { chatLine, contextOf } from '../helpers/context';
import { text, tool } from '../helpers/fakeModel';
import { BOT_MENTION, privateText, topicText } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

/** Amina asks in private chat and the model proposes a due date change. */
async function propose() {
  h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('Card is up.'));
  await h.send(privateText(TG.amina, 'move OPS-12 to the 30th'));
  return h.tg.cardsIn(TG.amina.id)[0]!;
}

/** The stored history the next model call receives: everything before the new question. */
async function nextHistory(who = TG.amina): Promise<string> {
  h.model.script(text('ok'));
  await h.send(privateText(who, 'and now?'));
  return contextOf(h.model.requests.at(-1)!).recent.join('\n');
}

const HALL = 'Book the hall for the winter meetup (https://linear.app/example/issue/OPS-12) OPS-12';
const question = chatLine('Amina', 'move OPS-12 to the 30th');
/** The card as the context holds it, with its outcome line when it has one, then the bot's own line. */
const cardLines = (status?: string): string =>
  `${chatLine('RaisBobo (bot)', `[card] Move due date to 30 Nov\n\n${status === undefined ? '' : `${status}\n\n`}${HALL}`)}\n${chatLine('RaisBobo (bot)', 'Card is up.')}`;
const waiting = cardLines();

describe('card outcomes in the conversation history', () => {
  it('shows the card waiting, and then done after Do it', async () => {
    const card = await propose();
    expect(await nextHistory()).toBe(`${question}\n${waiting}`);

    await h.press(TG.amina, card, '✅ Do it');
    expect(await nextHistory()).toContain(cardLines('✅ Done'));
  });

  it('records a cancelled card', async () => {
    const card = await propose();
    await h.press(TG.amina, card, 'Cancel');

    expect(await nextHistory()).toBe(`${question}\n${cardLines('✖️ Cancelled')}`);
  });

  it('records a failed card when Linear refuses', async () => {
    const card = await propose();
    h.linear.updateIssue = () => Promise.reject(new LinearError('nope', 'REJECTED'));
    await h.press(TG.amina, card, '✅ Do it');

    expect(await nextHistory()).toBe(`${question}\n${cardLines('⚠️ Linear did not confirm. Check the issue before retrying.')}`);
  });

  it('records an expired card swept by the minute timer', async () => {
    await propose();
    await h.advance(10 * MINUTE);

    expect(await nextHistory()).toBe(`${question}\n${cardLines('⏳ Expired')}`);
  });

  it('records an expired card found by a late press', async () => {
    const card = await propose();
    h.now.value = new Date(h.now.value.getTime() + 10 * MINUTE);
    await h.press(TG.amina, card, '✅ Do it');

    expect(await nextHistory()).toBe(`${question}\n${cardLines('⏳ Expired')}`);
  });

  it('adds nothing for a press by another person or a second press', async () => {
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('Card is up.'));
    await h.send(topicText(TG.amina, GROUP_ID, 7, `${BOT_MENTION} move OPS-12 to the 30th`));
    const card = h.tg.cardsIn(GROUP_ID)[0]!;
    await h.press(TG.bek, card, '✅ Do it');
    await h.press(TG.stranger, card, 'Cancel');

    h.model.script(text('ok'));
    await h.send(topicText(TG.amina, GROUP_ID, 7, `${BOT_MENTION} and now?`));
    const before = contextOf(h.model.requests.at(-1)!).recent.join('\n');
    expect(before).toContain(cardLines());
    expect(before).not.toContain('Done');
    expect(before).not.toContain('Cancelled');

    await h.press(TG.amina, card, '✅ Do it');
    await h.press(TG.amina, card, 'Cancel');
    h.model.script(text('ok'));
    await h.send(topicText(TG.amina, GROUP_ID, 7, `${BOT_MENTION} again?`));
    const after = contextOf(h.model.requests.at(-1)!).recent.join('\n');
    expect(after).toContain(cardLines('✅ Done'));
    expect(after).not.toContain('Cancelled');
    expect(after.split('[card]')).toHaveLength(2);
  });

  it("leaves another person's history in the same topic unchanged", async () => {
    h.model.script(text('Bek answer.'));
    await h.send(topicText(TG.bek, GROUP_ID, 7, `${BOT_MENTION} hello`));
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('Card is up.'));
    await h.send(topicText(TG.amina, GROUP_ID, 7, `${BOT_MENTION} move OPS-12 to the 30th`));
    await h.press(TG.amina, h.tg.cardsIn(GROUP_ID)[0]!, '✅ Do it');

    h.model.script(text('ok'));
    await h.send(topicText(TG.bek, GROUP_ID, 7, `${BOT_MENTION} again`));
    const history = contextOf(h.model.requests.at(-1)!).recent;
    expect(history).toContain(chatLine('Bek', `${BOT_MENTION} hello`));
    expect(history).toContain(chatLine('RaisBobo (bot)', 'Bek answer.'));
    expect(history).toContain(chatLine('Amina', `${BOT_MENTION} move OPS-12 to the 30th`));
    expect(history.join('\n')).toContain(cardLines('✅ Done'));
    expect(history.join('\n').split('[card]')).toHaveLength(2);
  });

  it('keeps a card proposed before a restart, and shows its outcome after the restart', async () => {
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('Card is up.'));
    await h.send(topicText(TG.amina, GROUP_ID, 7, `${BOT_MENTION} move OPS-12 to the 30th`));
    const card = h.tg.cardsIn(GROUP_ID)[0]!;

    const after = await createHarness({ store: h.rawStore, clock: h.now, world: h.tg.world });
    after.model.script(text('Plain answer.'));
    await after.send(topicText(TG.amina, GROUP_ID, 7, `${BOT_MENTION} hello`));
    await after.press(TG.amina, card, '✅ Do it');

    after.model.script(text('ok'));
    await after.send(topicText(TG.amina, GROUP_ID, 7, `${BOT_MENTION} again`));
    const history = contextOf(after.model.requests.at(-1)!).recent;
    expect(history).toContain(chatLine('Amina', `${BOT_MENTION} move OPS-12 to the 30th`));
    expect(history).toContain(chatLine('Amina', `${BOT_MENTION} hello`));
    expect(history).toContain(chatLine('RaisBobo (bot)', 'Plain answer.'));
    expect(history.join('\n')).toContain(cardLines('✅ Done'));
  });
});
