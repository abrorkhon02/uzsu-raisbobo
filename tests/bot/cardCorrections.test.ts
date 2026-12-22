import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { ask as askWeb, signed, startChatServer } from '../helpers/chatWeb';
import { FakeLinear, USERS } from '../helpers/fakeLinear';
import { text, tool, tools } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, groupText, privateText, topicText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DO_IT = '✅ Do it';
const REPLACED = 'Replaced by the card below.';

/** Amina writes `words` in her private chat and the model proposes one card; the card as it was posted. */
async function propose(h: Harness, words: string, name: string, input: unknown) {
  h.model.script(tool(name, input), text(''));
  await h.send(privateText(TG.amina, words));
  return h.tg.cardsIn(TG.amina.id).at(-1)!;
}
/** What stands in Amina's private chat, and whether each message still has buttons. */
const shown = (h: Harness) => h.tg.cardsIn(TG.amina.id).map((card) => ({ text: card.text.split('\n')[0], buttons: card.buttons.length }));
const teamOf = async (h: Harness, name: string) => (await h.rawStore.findRegisterPeople({ limit: 50 })).filter((person) => person.name === name).map((person) => person.team);

describe('a card that corrects a waiting one', () => {
  it('replaces the register card, refuses a press on it and lets the corrected card run', async () => {
    const h = await createHarness();
    const old = await propose(h, 'add Zilola Karimova, uk, team events, role volunteer', 'update_person', { name: 'Zilola Karimova', country: 'UK', team: 'Events', role: 'Volunteer' });
    const corrected = await propose(h, 'no, infocom not events', 'update_person', { name: 'Zilola Karimova', country: 'UK', team: 'InfoCom', role: 'Volunteer' });
    expect(shown(h)).toEqual([
      { text: REPLACED, buttons: 0 },
      { text: 'Add to the people register', buttons: 2 },
    ]);

    await h.press(TG.amina, old, DO_IT);
    expect(h.tg.toasts).toEqual(['Already handled.']);
    expect(await teamOf(h, 'Zilola Karimova')).toEqual([]);

    await h.press(TG.amina, corrected, DO_IT);
    expect(await teamOf(h, 'Zilola Karimova')).toEqual(['InfoCom']);
  });

  it('replaces a card for another target when the next message is worded as a correction', async () => {
    const h = await createHarness();
    await propose(h, 'move OPS-12 to the 30th', 'set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' });
    await propose(h, 'no, I meant OPS-13', 'set_due_date', { identifier: 'OPS-13', due_date: '2026-11-30' });
    expect(shown(h).map((card) => card.buttons > 0)).toEqual([false, true]);
  });

  it('reads the correction of an officer, who is on the member tier', async () => {
    const linearClient = new FakeLinear({
      users: [...USERS, { id: 'lu-olim', name: 'Olim Linear', email: 'olim@uzsu.example' }],
      members: { 'team-ops': ['lu-amina', 'lu-olim'] },
    });
    const register: AccessRegister = {
      on: true,
      groups: [{ key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' }],
      exec: [TG.amina.id],
      brief: [],
      mail: new Map(),
      owner: TG.amina.id,
      members: { dailyRequests: 200, maxAnswerTokens: 400 },
    };
    const h = await createHarness({ register, linearClient });
    await h.rawStore.insertRegisterPerson({ name: 'Olim', telegramId: TG.member.id, linearId: 'lu-olim', source: 'card', now: h.now.value });
    const move = async (words: string, identifier: string) => {
      h.model.script(tool('set_due_date', { identifier, due_date: '2026-11-30' }), text(''));
      await h.send(groupText(TG.member, GROUP_ID, `${BOT_MENTION} ${words}`));
    };
    await move('move OPS-12 to the 30th', 'OPS-12');
    await move('no, I meant OPS-13', 'OPS-13');
    expect(h.tg.cardsIn(GROUP_ID).map((card) => card.buttons.length > 0)).toEqual([false, true]);
  });

  it('keeps two unrelated cards alive', async () => {
    const h = await createHarness();
    await propose(h, 'add Zilola Karimova to events', 'update_person', { name: 'Zilola Karimova', team: 'Events' });
    await propose(h, 'add Aziz Karimov to events', 'update_person', { name: 'Aziz Karimov', team: 'Events' });
    expect(shown(h).map((card) => card.buttons)).toEqual([2, 2]);
  });

  it('keeps a card alive when the next one changes another part of the same issue', async () => {
    const h = await createHarness();
    await propose(h, 'move OPS-12 to the 30th', 'set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' });
    await propose(h, 'assign OPS-12 to Bek', 'assign', { identifier: 'OPS-12', person: 'Bek' });
    expect(shown(h).map((card) => card.buttons > 1)).toEqual([true, true]);
  });

  it('keeps both cards of one message alive', async () => {
    const h = await createHarness();
    h.model.script(
      tools(
        { name: 'update_person', input: { name: 'Zilola Karimova', team: 'Events' } },
        { name: 'update_person', input: { name: 'Zilola Karimova', team: 'InfoCom' } },
      ),
      text(''),
    );
    await h.send(privateText(TG.amina, 'no, put her in both'));
    expect(shown(h).map((card) => card.buttons)).toEqual([2, 2]);
  });

  it('leaves the card of another person and of another topic alone', async () => {
    const h = await createHarness();
    const add = (team: string) => h.model.script(tool('update_person', { name: 'Zilola Karimova', team }), text(''));
    add('Events');
    await h.send(topicText(TG.amina, GROUP_ID, 7, `${BOT_MENTION} add Zilola Karimova to events`));
    add('InfoCom');
    await h.send(topicText(TG.bek, GROUP_ID, 7, `${BOT_MENTION} no, infocom not events`));
    add('Culture');
    await h.send(topicText(TG.amina, GROUP_ID, 8, `${BOT_MENTION} no, culture not events`));
    expect(h.tg.cardsIn(GROUP_ID).map((card) => card.buttons.length)).toEqual([2, 2, 2]);
  });

  it('replaces a card posted from Telegram when the correction is written in the web chat', async () => {
    const register: AccessRegister = {
      on: true,
      groups: [{ key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' }],
      exec: [TG.amina.id],
      brief: [],
      mail: new Map(),
      owner: TG.amina.id,
      members: { dailyRequests: 5, maxAnswerTokens: 400 },
    };
    const server = await startChatServer({ register });
    try {
      const { h } = server;
      await propose(h, 'add Zilola Karimova to events', 'update_person', { name: 'Zilola Karimova', team: 'Events' });
      h.model.script(tool('update_person', { name: 'Zilola Karimova', team: 'InfoCom' }), text(''));
      expect((await askWeb(server.port, signed(h, TG.amina.id), 'no, infocom not events')).status).toBe(200);
      expect(shown(h)).toEqual([
        { text: REPLACED, buttons: 0 },
        { text: 'Add to the people register', buttons: 2 },
      ]);
    } finally {
      await server.close();
    }
  });
});
