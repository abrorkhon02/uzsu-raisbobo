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
/** The pending card as the context holds it on its own line. */
const pendingLine = chatLine('RaisBobo (bot)', `[card, waiting] Move due date to 30 Nov (was 20 Nov)\n  \n  ${HALL}`);
/** A resolved card shows only its one-line result. */
const resolvedLine = (state: string, result: string): string => chatLine('RaisBobo (bot)', `[card, ${state}] ${result}`);

describe('card outcomes in the conversation history', () => {
  it('shows the card waiting, and then done after Do it', async () => {
    const card = await propose();
    expect(await nextHistory()).toBe(`${question}\n${pendingLine}`);

    await h.press(TG.amina, card, '✅ Do it');
    const history = await nextHistory();
    expect(history).toContain(resolvedLine('done', 'Due date of OPS-12 moved to 30 Nov.'));
    expect(history).not.toContain('Move due date to 30 Nov (was 20 Nov)');
  });

  it('keeps the card in history when the model answer beside it is withheld', async () => {
    await propose();

    expect(h.tg.textsTo(TG.amina.id)).not.toContain('Card is up.');
    expect(await nextHistory()).toBe(`${question}\n${pendingLine}`);
  });

  it('marks a card found by a search of the memory with what became of it', async () => {
    /** The tool result of the search, as the model got it. */
    const found = (): string => JSON.stringify(h.model.requests.at(-1)!.messages.at(-1)!.content);
    const card = await propose();
    h.model.script(tool('search_chat_memory', { query: 'winter meetup due date' }), text('ok'));
    await h.send(privateText(TG.amina, 'find the winter meetup'));
    expect(found()).toContain('[card, waiting] Move due date to 30 Nov (was 20 Nov)');

    await h.press(TG.amina, card, '✅ Do it');
    h.model.script(tool('search_chat_memory', { query: 'OPS-12 moved' }), text('ok'));
    await h.send(privateText(TG.amina, 'was it moved'));
    expect(found()).toContain('[card, done] Due date of OPS-12 moved to 30 Nov.');
  });

  it('records a cancelled card', async () => {
    const card = await propose();
    await h.press(TG.amina, card, 'Cancel');

    expect(await nextHistory()).toBe(`${question}\n${resolvedLine('cancelled', 'OPS-12: Cancelled.')}`);
  });

  it('records a failed card when Linear refuses', async () => {
    const card = await propose();
    h.linear.updateIssue = () => Promise.reject(new LinearError('nope', 'REJECTED'));
    await h.press(TG.amina, card, '✅ Do it');

    expect(await nextHistory()).toBe(`${question}\n${resolvedLine('failed', 'OPS-12: ⚠️ Linear did not confirm. Check the issue before retrying.')}`);
  });

  it('records an expired card swept by the minute timer', async () => {
    await propose();
    await h.advance(60 * MINUTE);

    expect(await nextHistory()).toBe(`${question}\n${resolvedLine('expired', 'OPS-12: ⏳ Not confirmed in time, nothing changed.')}`);
  });

  /** Amina asks in a private chat for one card of these tasks. */
  const proposeTasks = async (tasks: object[]) => {
    h.model.script(tool('linear_batch', { steps: tasks.map((task) => ({ action: 'create', team: 'OPS', ...task })) }), text('Card is up.'));
    await h.send(privateText(TG.amina, 'make the tasks'));
    return h.tg.cardsIn(TG.amina.id)[0]!;
  };

  it('keeps what an expired list held for the model, while the chat shows one line', async () => {
    const card = await proposeTasks([{ title: 'Order the tea' }, { title: 'Write to bek@example.test' }]);
    await h.advance(60 * MINUTE);

    const line = '⏳ Not confirmed in time. 2 tasks were not created. Ask me again for a new card.';
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(line);
    expect(await nextHistory()).toContain(`[card, expired] ${line}\n  It held: Order the tea; Write to [redacted email]`);
    expect(await h.rawStore.cardShownTexts(TG.amina.id, [card.messageId])).toEqual(new Map([[card.messageId, line]]));
  });

  it('keeps no address in the names an interrupted list still shows', async () => {
    const card = await proposeTasks([{ title: 'Order the tea' }, { title: 'Write to bek@example.test' }]);
    const [row] = await h.rawStore.duePendingExpiries(new Date(h.now.value.getTime() + 60 * MINUTE));
    await h.rawStore.claimPending(row!.id, h.now.value);
    await h.app.recover();

    const line = 'Interrupted: some of these changes may already be in Linear, check them: Order the tea, Write to';
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(`${line} bek@example.test`);
    expect(await nextHistory()).toContain(`[card, interrupted] ${line} [redacted email]\n  It held: Order the tea; Write to [redacted email]`);
  });

  it.each([
    [60, '30 tasks were not created'],
    [0, 'Task number 10 and 20 more'],
  ])('keeps only the tasks of the page a long card had shown when it ends without results after %i minutes', async (minutes, says) => {
    const card = await proposeTasks(Array.from({ length: 30 }, (_, index) => ({ title: `Task number ${index + 1}`, description: 'word '.repeat(60).trim() })));
    expect(card.text).toContain('page 1 of');
    const last = Math.max(...[...card.text.matchAll(/Task number (\d+)/g)].map((match) => Number(match[1])));
    if (minutes > 0) await h.advance(minutes * MINUTE);
    else {
      const [row] = await h.rawStore.duePendingExpiries(new Date(h.now.value.getTime() + 60 * MINUTE));
      await h.rawStore.claimPending(row!.id, h.now.value);
      await h.app.recover();
    }

    const history = await nextHistory();
    expect(history).toContain(says);
    expect(history).toContain(`Task number ${last}`);
    expect(history).not.toContain(`Task number ${last + 1}`);
  });

  it('records an expired card found by a late press', async () => {
    const card = await propose();
    h.now.value = new Date(h.now.value.getTime() + 60 * MINUTE);
    await h.press(TG.amina, card, '✅ Do it');

    expect(await nextHistory()).toBe(`${question}\n${resolvedLine('expired', 'OPS-12: ⏳ Not confirmed in time, nothing changed.')}`);
  });

  it('records the outcome when Telegram refuses the edit of the card', async () => {
    const card = await propose();
    h.tg.failNext('editMessageText', 400, "Bad Request: message can't be edited");
    await h.press(TG.amina, card, '✅ Do it');

    expect(await nextHistory()).toBe(`${question}\n${resolvedLine('done', 'Due date of OPS-12 moved to 30 Nov.')}`);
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
    expect(before).toContain(pendingLine);
    expect(before).not.toContain('Done');
    expect(before).not.toContain('Cancelled');

    await h.press(TG.amina, card, '✅ Do it');
    await h.press(TG.amina, card, 'Cancel');
    h.model.script(text('ok'));
    await h.send(topicText(TG.amina, GROUP_ID, 7, `${BOT_MENTION} again?`));
    const after = contextOf(h.model.requests.at(-1)!).recent.join('\n');
    expect(after).toContain(resolvedLine('done', 'Due date of OPS-12 moved to 30 Nov.'));
    expect(after).not.toContain('Cancelled');
    expect(after.split('[card, ')).toHaveLength(2);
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
    expect(history.join('\n')).toContain(resolvedLine('done', 'Due date of OPS-12 moved to 30 Nov.'));
    expect(history.join('\n').split('[card, ')).toHaveLength(2);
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
    expect(history.join('\n')).toContain(resolvedLine('done', 'Due date of OPS-12 moved to 30 Nov.'));
  });
});
