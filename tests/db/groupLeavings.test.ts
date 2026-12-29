import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { createHarness, GROUP_ID, MINUTE, testPrisma, type Harness } from '../helpers/harness';
import { confirmed, FARIDA, LENA, MALIKA, MEMBERS, OWNER, REGISTER, RUSTAM } from '../helpers/peopleWorld';
import { callback, chatMemberUpdate, leftMemberMessage, type ShownMessage } from '../helpers/telegram';

// Somebody with a position leaves a group: whoever is nearest above them is asked, against the real database. Invented people.

const DAY = 24 * 60 * MINUTE;
const QUESTION = 'Has Malika Weber left UzSU?';
const people = [LENA, MALIKA].map(({ id, first_name: name }) => ({ name: `${name} Weber`, telegramId: id, linearEmail: `${name.toLowerCase()}@uzsu.example` }));

afterAll(async () => {
  await testPrisma().$disconnect();
});

/** Malika is an officer of the finance of Germany, Farida and then Rustam its executives, Lena leads the country. */
async function world(listed = people): Promise<Harness> {
  const h = await createHarness({ register: REGISTER, people: listed, askLeft: true });
  for (const { id } of [OWNER, LENA, FARIDA, RUSTAM]) h.tg.setStatus(GROUP_ID, id, 'member');
  h.tg.setStatus(MEMBERS, MALIKA.id, 'member');
  await h.app.positions.load();
  await h.app.positions.fill();
  for (const executive of [FARIDA, RUSTAM]) await confirmed(h, executive, { rank: 'executive' });
  await confirmed(h, MALIKA);
  await h.app.idle();
  h.tg.calls.length = 0;
  return h;
}

async function leavesGroup(h: Harness): Promise<void> {
  h.tg.setStatus(MEMBERS, MALIKA.id, 'left');
  await h.send(chatMemberUpdate(MEMBERS, MALIKA, 'member', 'left'));
  await h.app.idle();
}
async function after(h: Harness, ms: number): Promise<void> {
  h.now.value = new Date(h.now.value.getTime() + ms);
  await h.app.groupLeavings!.tick();
}
/** The questions Farida, Rustam, Lena and the owner have been sent. */
const asked = ({ tg }: Harness): string[][] => [FARIDA, RUSTAM, LENA, OWNER].map(({ id }) => tg.textsTo(id));
const question = ({ tg }: Harness): ShownMessage => tg.message(FARIDA.id, tg.messagesTo(FARIDA.id)[0]!.messageId!);
async function press(h: Harness, label: string): Promise<void> {
  const on = question(h);
  const pressed = callback(FARIDA, FARIDA.id, on.buttons.find(({ text }) => text === label)!.data!, on.messageId, undefined, on.buttons);
  // Telegram sends the words of the pressed message along.
  Object.assign(pressed.callback_query!.message!, { text: on.text });
  await h.send(pressed);
  await h.app.idle();
}
const held = async ({ rawStore }: Harness): Promise<string[]> => (await rawStore.positions.of(MALIKA.id)).map(({ state }) => state);

describe('the question about somebody who left a group', () => {
  it('goes once to the nearest above, after ten minutes, when the leaving arrives as two updates', async () => {
    const h = await world();
    await leavesGroup(h);
    await h.send(leftMemberMessage(MEMBERS, MALIKA));
    await h.app.idle();
    await after(h, 10 * MINUTE - 1);
    expect(asked(h)).toEqual([[], [], [], []]);
    await after(h, 1);
    await after(h, MINUTE);
    expect(asked(h)).toEqual([[QUESTION], [], [], []]);
    expect(question(h).buttons.map(({ text }) => text)).toEqual(['Left', 'Still here']);
  });

  it('names a person of no list by their form, and says "somebody" where there is none', async () => {
    const words: string[][] = [];
    for (const form of [true, false]) {
      const h = await world(people.slice(0, 1));
      if (form) await h.rawStore.saveMemberDetails({ telegramId: MALIKA.id, fullName: 'Malika Karimova', email: 'malika@example.org', position: 'Finance officer · Germany', now: h.now.value });
      await leavesGroup(h);
      await after(h, 10 * MINUTE);
      words.push(asked(h)[0]!);
    }
    expect(words).toEqual([['Has Malika Karimova left UzSU?'], ['Has somebody left UzSU?']]);
  });

  it('is not asked about somebody who is back within ten minutes', async () => {
    const h = await world();
    await leavesGroup(h);
    h.tg.setStatus(MEMBERS, MALIKA.id, 'member');
    await after(h, 10 * MINUTE);
    expect([asked(h), await h.rawStore.groupLeavings.open()]).toEqual([[[], [], [], []], []]);
  });

  it('is asked once more after two days without an answer, and never a third time', async () => {
    const h = await world();
    await leavesGroup(h);
    await after(h, 10 * MINUTE);
    await after(h, 2 * DAY - 1);
    expect(asked(h)).toEqual([[QUESTION], [], [], []]);
    await after(h, 1);
    expect(asked(h)).toEqual([[QUESTION, QUESTION], [], [], []]);
    await after(h, 2 * DAY);
    await after(h, 2 * DAY);
    expect(asked(h)).toEqual([[QUESTION, QUESTION], [], [], []]);
  });

  it('goes to the next person when the nearest cannot be reached', async () => {
    const h = await world();
    h.tg.failNext('sendMessage', 403, 'Forbidden: bot was blocked by the user', FARIDA.id);
    await leavesGroup(h);
    await after(h, 10 * MINUTE);
    expect(asked(h).slice(1)).toEqual([[QUESTION], [], []]);
  });

  it('is never kept or asked about the owner', async () => {
    const h = await world();
    await h.rawStore.positions.locked([OWNER.id], (writes) =>
      writes.add({ id: randomUUID(), userId: OWNER.id, country: 'DE', team: 'it', rank: 'officer', title: null, state: 'confirmed', source: 'claim', claimedBy: OWNER.id, claimedAt: h.now.value, decidedBy: LENA.id, decidedAt: h.now.value, adjusts: null, since: '2026-01-01', endedBy: null, endedAt: null, endedWhy: null }),
    );
    await h.app.positions.refresh();
    h.tg.setStatus(GROUP_ID, OWNER.id, 'left');
    await h.send(chatMemberUpdate(GROUP_ID, OWNER, 'member', 'left'));
    await h.app.idle();
    expect(await testPrisma().groupLeaving.count()).toBe(0);
    await after(h, 10 * MINUTE);
    expect(asked(h)).toEqual([[], [], [], []]);
  });

  it('is over with "Still here", which ends nothing', async () => {
    const h = await world();
    await leavesGroup(h);
    await after(h, 10 * MINUTE);
    await press(h, 'Still here');
    expect([question(h).text, question(h).buttons, await held(h)]).toEqual([`${QUESTION}\n\nStill here`, [], ['confirmed']]);
    await after(h, 2 * DAY);
    expect(asked(h)).toEqual([[QUESTION], [], [], []]);
  });

  it('opens the card with "Left", and is answered by the press there alone', async () => {
    const h = await world();
    await leavesGroup(h);
    await after(h, 10 * MINUTE);
    const open = async (): Promise<string[]> => (await h.rawStore.groupLeavings.open()).map(({ state }) => state);
    await press(h, 'Left');
    const [card] = h.tg.cardsIn(FARIDA.id).filter(({ messageId }) => messageId !== question(h).messageId);
    const opened = [card!.buttons.map(({ text }) => text), await held(h), await open(), question(h).buttons.map(({ text }) => text)];
    await h.press(FARIDA, card!, 'Remove Malika');
    await h.app.idle();
    expect([opened, await held(h), await open(), question(h).text, question(h).buttons]).toEqual([[['Remove Malika', 'Cancel'], ['confirmed'], ['asked'], ['Left', 'Still here']], ['ended'], [], `${QUESTION}\n\nLeft`, []]);
  });

  it('opens no way back with "Left" about somebody who was removed meanwhile', async () => {
    const h = await world();
    await leavesGroup(h);
    await after(h, 10 * MINUTE);
    await h.app.leaving.leave(FARIDA.id, MALIKA.id, 'DE');
    await h.app.idle();
    await press(h, 'Left');
    const cards = h.tg.cardsIn(FARIDA.id).filter(({ messageId }) => messageId !== question(h).messageId);
    expect([cards, h.tg.toasts.at(-1), await held(h)]).toEqual([[], 'Already decided', ['ended']]);
  });

  it('takes no answer from somebody who has lost the right since', async () => {
    const h = await world();
    await leavesGroup(h);
    await after(h, 10 * MINUTE);
    h.tg.setStatus(GROUP_ID, FARIDA.id, 'left');
    await press(h, 'Still here');
    expect([h.tg.toasts.at(-1), (await h.rawStore.groupLeavings.open()).map(({ state }) => state)]).toEqual(['You can’t confirm this', ['asked']]);
  });
});
