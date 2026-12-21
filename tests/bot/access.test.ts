import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { lines } from '../../src/copy';
import { createHarness, GROUP_ID, MINUTE, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { text } from '../helpers/fakeModel';
import { botMembership, BOT_MENTION, groupText, privateText } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const OTHER_GROUP = -1002000000001;
const CHANNEL = -1002000000002;

describe('strangers in a private chat', () => {
  it('get no Telegram call at all: no message, no typing, no membership check', async () => {
    await h.send(privateText(TG.stranger, 'hello, who are you?'));

    expect(h.tg.calls).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('get nothing for /start either', async () => {
    await h.send(privateText(TG.stranger, '/start'));

    expect(h.tg.calls).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('get nothing when they are in the group but not on the list', async () => {
    await h.send(privateText(TG.member, 'hello'));

    expect(h.tg.calls).toEqual([]);
  });
});

describe('allowlisted people', () => {
  it('get an answer in private chat after the membership check', async () => {
    h.model.script(text('Salom, Amina.'));

    await h.send(privateText(TG.amina, 'salom'));

    // The gate asks once, the turn reads the tier again inside its lock, storing the private question asks afresh, the delivery authority asks once more right before the answer goes out, and storing the answer asks again.
    const methods = h.tg.calls.map((c) => c.method);
    expect(methods).toEqual(['getChatMember', 'getChatMember', 'getChatMember', 'sendChatAction', 'getChatMember', 'sendMessage', 'getChatMember']);
    expect(h.tg.calls[0]!.payload).toMatchObject({ chat_id: GROUP_ID, user_id: TG.amina.id });
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Salom, Amina.']);
  });

  it('get the fixed start line for /start, without a model call', async () => {
    await h.send(privateText(TG.amina, '/start'));

    expect(h.tg.messagesTo(TG.amina.id).map((c) => [c.payload.text, c.payload.parse_mode])).toEqual([[lines.start[0], 'HTML']]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('get silence after they left the Superheroes group', async () => {
    await h.send(privateText(TG.dilnoza, 'are you there?'));

    // The gate asks, and so does the fresh check before the question is stored; neither lets anything through.
    expect(h.tg.calls.map((c) => c.method)).toEqual(['getChatMember', 'getChatMember']);
    expect(h.tg.visibleCalls()).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('are allowed while restricted but still a member, and refused once restricted out', async () => {
    h.tg.setStatus(GROUP_ID, TG.amina.id, 'restricted-in');
    h.model.script(text('Here.'));
    await h.send(privateText(TG.amina, 'hi'));
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Here.']);

    h.tg.setStatus(GROUP_ID, TG.bek.id, 'restricted-out');
    await h.send(privateText(TG.bek, 'hi'));
    expect(h.tg.textsTo(TG.bek.id)).toEqual([]);
  });

  it('get silence when the membership check fails with a network error, and an answer once it passes again', async () => {
    h.tg.throwNext('getChatMember');
    await h.send(privateText(TG.amina, 'first try'));
    expect(h.tg.visibleCalls()).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
    expect(h.logs.join('')).toContain('membership_check_failed');

    h.model.script(text('Second time lucky.'));
    await h.send(privateText(TG.amina, 'second try'));
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Second time lucky.']);
  });

  it('get silence when the membership check is refused with 400, and an answer once it passes again', async () => {
    h.tg.failNext('getChatMember', 400, 'Bad Request: user not found');
    await h.send(privateText(TG.amina, 'first try'));
    expect(h.tg.visibleCalls()).toEqual([]);

    h.model.script(text('Now I see you.'));
    await h.send(privateText(TG.amina, 'second try'));
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Now I see you.']);
    // Counted without the failed call: the fresh check that stored the first question (it also filled the cache for the
    // gate), then the in-lock tier read, the fresh checks before the second question is stored and before its answer goes out, and the check before the answer is stored.
    expect(h.tg.callsOf('getChatMember')).toHaveLength(5);
  });

  it('have their membership cached for a minute, then checked again', async () => {
    h.model.repeat(text('ok'));
    const asked = () => h.tg.calls.filter((c) => c.method === 'getChatMember').length;
    await h.send(privateText(TG.amina, 'one'));
    // The gate asks once, the turn reads the tier again inside its lock, and storing the question, sending the answer and storing the answer each ask afresh, past the cache.
    expect(asked()).toBe(5);
    await h.send(privateText(TG.amina, 'two'));
    // The gate answers from the cache; the in-lock tier read, the fresh checks of storing and the one before the send remain.
    expect(asked()).toBe(9);

    h.tg.setStatus(GROUP_ID, TG.amina.id, 'left');
    h.now.value = new Date(h.now.value.getTime() + MINUTE + 1);
    await h.send(privateText(TG.amina, 'three'));
    // The gate asks again once the minute is up and finds Amina gone; the fresh check before storing the question runs too.
    expect(asked()).toBe(11);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['ok', 'ok']);
  });
});

describe('other chats', () => {
  it('are left at once when the bot is added to another group, without posting', async () => {
    await h.send(botMembership({ id: OTHER_GROUP, type: 'supergroup' }, 'member', TG.amina));

    expect(h.tg.calls.map((c) => [c.method, c.payload.chat_id])).toEqual([['leaveChat', OTHER_GROUP]]);
  });

  it('are left when the bot is added to a channel, without posting', async () => {
    await h.send(botMembership({ id: CHANNEL, type: 'channel' }, 'administrator', TG.amina));

    expect(h.tg.calls.map((c) => [c.method, c.payload.chat_id])).toEqual([['leaveChat', CHANNEL]]);
  });

  it('are left on any message there, even a mention by an allowlisted person', async () => {
    await h.send(groupText(TG.amina, OTHER_GROUP, `${BOT_MENTION} hello`));

    expect(h.tg.calls.map((c) => c.method)).toEqual(['leaveChat']);
    expect(h.model.requests).toHaveLength(0);
  });

  it('are not touched again when the bot was removed from them', async () => {
    await h.send(botMembership({ id: OTHER_GROUP, type: 'supergroup' }, 'kicked', TG.amina));

    expect(h.tg.calls).toEqual([]);
  });
});

describe('the membership cache', () => {
  it('is cleared of expired answers by the sweep', async () => {
    h.model.script(text('Salom.'));
    await h.send(privateText(TG.amina, 'salom'));
    expect(h.app.access.cacheSize).toBeGreaterThan(0);

    await h.advance(2 * MINUTE);

    expect(h.app.access.cacheSize).toBe(0);
  });
});

describe('the admission of a turn in a group', () => {
  const OTHER_EXEC = -1002000000101;
  const twoExecGroups: AccessRegister = {
    on: true,
    groups: [
      { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
      { key: 'uk-exec', chatId: OTHER_EXEC, country: 'UK', kind: 'exec' },
    ],
    exec: [TG.amina.id],
    brief: [],
    mail: new Map(),
    members: { dailyRequests: 5, maxAnswerTokens: 400 },
  };
  const lookups = (harness: Harness): unknown[] => harness.tg.callsOf('getChatMember').map((call) => call.payload);

  it('admits a registered exec in an exec group as exec by exactly one lookup of that group', async () => {
    const two = await createHarness({ register: twoExecGroups });
    two.tg.setStatus(OTHER_EXEC, TG.amina.id, 'member');

    const tier = await two.app.access.admitTurn(TG.amina.id, GROUP_ID);

    expect(tier.kind).toBe('exec');
    expect(lookups(two)).toEqual([{ chat_id: GROUP_ID, user_id: TG.amina.id }]);
  });

  it('admits nobody whose origin lookup denies, even when another exec group allows them', async () => {
    const two = await createHarness({ register: twoExecGroups });
    two.tg.setStatus(GROUP_ID, TG.amina.id, 'left');
    two.tg.setStatus(OTHER_EXEC, TG.amina.id, 'member');

    const tier = await two.app.access.admitTurn(TG.amina.id, GROUP_ID);

    expect(tier).toEqual({ kind: 'none' });
    expect(lookups(two)).toEqual([{ chat_id: GROUP_ID, user_id: TG.amina.id }]);
  });

  it('admits nobody whose origin lookup fails', async () => {
    const two = await createHarness({ register: twoExecGroups });
    two.tg.setStatus(OTHER_EXEC, TG.amina.id, 'member');
    two.tg.throwNext('getChatMember');

    expect(await two.app.access.admitTurn(TG.amina.id, GROUP_ID)).toEqual({ kind: 'none' });
  });

  it('asks Telegram past a cached allowed answer, so a person who left since is not admitted', async () => {
    const two = await createHarness({ register: twoExecGroups });
    expect((await two.app.access.tier(TG.amina.id)).kind).toBe('exec');
    two.tg.setStatus(GROUP_ID, TG.amina.id, 'left');
    two.tg.reset();

    const tier = await two.app.access.admitTurn(TG.amina.id, GROUP_ID);

    expect(tier).toEqual({ kind: 'none' });
    expect(lookups(two)).toEqual([{ chat_id: GROUP_ID, user_id: TG.amina.id }]);
  });

  it('admits a person outside the exec list in an exec group as an officer, not an exec', async () => {
    const two = await createHarness({ register: twoExecGroups });
    two.tg.setStatus(GROUP_ID, TG.member.id, 'member');

    expect(await two.app.access.admitTurn(TG.member.id, GROUP_ID)).toEqual({ kind: 'officer' });
  });
});
