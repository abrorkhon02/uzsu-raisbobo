import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { MEMBER_TOOL_REFUSAL, PING_TURN_REFUSAL } from '../../src/tools/runner';
import type Anthropic from '@anthropic-ai/sdk';
import type { Transcriber } from '../../src/model/transcribe';
import { message, text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, documentMessage, groupChat, groupText, htmlProblem, poll as pollUpdate, pollAnswer, photoMessage, privateChat, privateText, videoMessage } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const MEMBERS = -1001000000400;
const ZWJ = '‍';
const NOW = new Date('2026-12-17T12:00:00.000Z');

const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 20, maxAnswerTokens: 400 },
};

const person = (h: Harness, name: string, telegramId: number, telegramUsername?: string) =>
  h.rawStore.insertRegisterPerson({ name, telegramId, ...(telegramUsername === undefined ? {} : { telegramUsername }), source: 'card', now: NOW });

async function harness(transcribe?: Transcriber): Promise<Harness> {
  const h = await createHarness({ register, ...(transcribe ? { transcribe } : {}) });
  h.tg.setStatus(MEMBERS, TG.member.id, 'member');
  // Amina is a known team member and the exec who asks in these tests, as in production.
  await person(h, 'Amina', TG.amina.id, 'aminak');
  return h;
}

describe('pinging register people in an answer', () => {
  it('defangs a register handle when no ping tool returned the person in the turn', async () => {
    const h = await harness();
    await person(h, 'Plain Member', TG.member.id, 'plain_member');
    h.model.script(text('Finance is handled by @plain_member.'));

    await h.send(privateText(TG.amina, 'who handles finance?'));

    expect(h.tg.messagesTo(TG.amina.id)[0]!.payload.text).toBe(`Finance is handled by @${ZWJ}plain_member.`);
  });

  it('pings the handle mention_people returned and keeps another handle inert', async () => {
    const h = await harness();
    await person(h, 'Plain Member', TG.member.id, 'plain_member');
    await person(h, 'Bek', TG.bek.id, 'bekzod_n');
    h.model.script(tool('mention_people', { names: ['Plain Member', 'Nobody Here'] }), text('Ping @plain_member and @bekzod_n about the poster.'));

    await h.send(privateText(TG.amina, 'ping Plain Member about the poster'));

    const result = JSON.parse(h.model.toolResults(h.model.requests.length - 1)[0]!.content as string) as { people: unknown[]; notFound: string[] };
    expect(result).toMatchObject({ people: [{ name: 'Plain Member', mention: '@plain_member' }], notFound: ['Nobody Here'] });
    expect(h.tg.messagesTo(TG.amina.id)[0]!.payload.text).toBe(`Ping @plain_member and @${ZWJ}bekzod_n about the poster.`);
  });

  it('links a tg://user mention of an id mention_people returned, and not one it did not', async () => {
    const h = await harness();
    await person(h, 'Hidden Person', TG.hidden.id);
    await person(h, 'Other Hidden', 7997);
    h.model.script(tool('mention_people', { names: ['Hidden Person'] }), text(`Over to [Hidden Person](tg://user?id=${TG.hidden.id}) and [Other Hidden](tg://user?id=7997).`));

    await h.send(privateText(TG.amina, 'ping Hidden Person'));

    const html = h.tg.messagesTo(TG.amina.id)[0]!.payload.text as string;
    expect(html).toBe(`Over to <a href="tg://user?id=${TG.hidden.id}">Hidden Person</a> and Other Hidden.`);
    expect(htmlProblem(html)).toBeNull();
  });

  it('does not grant a ping from find_people', async () => {
    const h = await harness();
    await person(h, 'Plain Member', TG.member.id, 'plain_member');
    h.model.script(tool('find_people', { query: 'Plain' }), text('It is @plain_member.'));

    await h.send(privateText(TG.amina, 'who is Plain?'));

    const result = JSON.parse(h.model.toolResults(h.model.requests.length - 1)[0]!.content as string) as { people: { mention: string | null }[] };
    expect(result.people[0]!.mention).toBe('@plain_member');
    expect(h.tg.messagesTo(TG.amina.id)[0]!.payload.text).toBe(`It is @${ZWJ}plain_member.`);
  });

  it('refuses mention_people in a turn with a file, and the handle stays inert', async () => {
    const h = await harness();
    await person(h, 'Plain Member', TG.member.id, 'plain_member');
    h.tg.addFile('p1', JPEG);
    h.model.script(tool('mention_people', { names: ['Plain Member'] }), text('Ping @plain_member.'));

    await h.send(photoMessage(TG.amina, privateChat(TG.amina), [{ id: 'p1', size: JPEG.length, width: 100 }], 'ping Plain Member'));

    expect(h.model.toolResults(h.model.requests.length - 1)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: PING_TURN_REFUSAL }) });
    expect(h.tg.messagesTo(TG.amina.id).at(-1)!.payload.text).toBe(`Ping @${ZWJ}plain_member.`);
  });

  it('gives a member no ping tool, and only their own typed handles ping', async () => {
    const h = await harness();
    await person(h, 'Bek', TG.bek.id, 'bekzod_n');
    h.model.script(tool('mention_people', { names: ['Bek'] }), text('Ask @bekzod_n and @odil.'));

    await h.send(groupText(TG.member, MEMBERS, `${BOT_MENTION} who owns it? loop in @odil`));

    expect(h.model.toolResults(h.model.requests.length - 1)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: MEMBER_TOOL_REFUSAL }) });
    expect(h.tg.messagesTo(MEMBERS)[0]!.payload.text).toBe(`Ask @${ZWJ}bekzod_n and @odil.`);
  });
});

describe('poll_non_voters', () => {
  async function votedPoll(h: Harness): Promise<void> {
    h.model.script(tool('create_poll', { question: 'Call?', options: ['Yes', 'No'] }), text('Done.'));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} poll please`));
    await h.press(TG.amina, h.tg.cardsIn(GROUP_ID).at(-1)!, '✅ Do it');
    const pollId = h.tg.pollIdOf(GROUP_ID, h.tg.callsOf('sendPoll')[0]!.messageId!);
    await h.send(pollAnswer(TG.bek, pollId, [0], ['id-Yes']));
    // Amina asked for the poll and votes too, so she is not among the non-voters.
    await h.send(pollAnswer(TG.amina, pollId, [0], ['id-Yes']));
    await h.send(pollUpdate(pollId, { texts: ['Yes', 'No'], counts: [2, 0] }));
  }

  /** `arm` runs when the model asks for the tool, after the turn's own membership reads, so it only affects the non-voter probes. */
  async function nonVoters(h: Harness, arm: () => void = () => undefined): Promise<Record<string, unknown>> {
    h.model.script(() => {
      arm();
      return tool('poll_non_voters', {});
    }, text('Done.'));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} ping the ones who did not vote`));
    return JSON.parse(h.model.toolResults(h.model.requests.length - 1)[0]!.content as string) as Record<string, unknown>;
  }

  it('lists only the register people who are in the chat and have not voted', async () => {
    const h = await harness();
    await person(h, 'Bek', TG.bek.id, 'bekzod_n');
    await person(h, 'Plain Member', TG.member.id, 'plain_member');
    await person(h, 'Hidden Person', TG.hidden.id);
    await person(h, 'Dilnoza', TG.dilnoza.id, 'dilnoza_s');
    h.tg.setStatus(GROUP_ID, TG.hidden.id, 'member');
    await votedPoll(h);

    const result = await nonVoters(h);

    const answer = h.tg.messagesTo(GROUP_ID).at(-1)!.payload.text as string;
    expect(answer).toBe('Done.');
    expect(result).toMatchObject({
      checked: true,
      count: 2,
      people: [
        { name: 'Hidden Person', mention: `[Hidden Person](tg://user?id=${TG.hidden.id})` },
        { name: 'Plain Member', mention: '@plain_member' },
      ],
    });
  });

  it('lists nobody and says so when the chat membership cannot be checked', async () => {
    const h = await harness();
    await person(h, 'Plain Member', TG.member.id, 'plain_member');
    await votedPoll(h);

    const result = await nonVoters(h, () => h.tg.failNext('getChatMember', 400, 'Bad Request: CHAT_ADMIN_REQUIRED', GROUP_ID));

    expect(result).toMatchObject({ checked: false, people: [] });
    expect(String(result.note)).toContain('could not be checked');
  });
});

describe('poll_non_voters grants the ping', () => {
  it('pings the returned people by handle and by tg://user in the answer', async () => {
    const h = await harness();
    await person(h, 'Plain Member', TG.member.id, 'plain_member');
    await person(h, 'Hidden Person', TG.hidden.id);
    h.tg.setStatus(GROUP_ID, TG.hidden.id, 'member');
    h.model.script(tool('create_poll', { question: 'Call?', options: ['Yes', 'No'] }), text('Done.'));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} poll please`));
    await h.press(TG.amina, h.tg.cardsIn(GROUP_ID).at(-1)!, '✅ Do it');
    const pollId = h.tg.pollIdOf(GROUP_ID, h.tg.callsOf('sendPoll')[0]!.messageId!);
    // Amina asked for the poll and votes too, so she is not among the non-voters.
    await h.send(pollAnswer(TG.amina, pollId, [0], ['id-Yes']));
    h.model.script(tool('poll_non_voters', {}), text(`@plain_member [Hidden Person](tg://user?id=${TG.hidden.id}) @aminak please vote`));

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} ping the ones who did not vote`));

    const html = h.tg.messagesTo(GROUP_ID).at(-1)!.payload.text as string;
    expect(html).toBe(`@plain_member <a href="tg://user?id=${TG.hidden.id}">Hidden Person</a> @${ZWJ}aminak please vote`);
  });
});

/** A model response that searched once and got one result address, then stopped for the host to continue. */
function searchedOnce(): Anthropic.Message {
  return message(
    [
      { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'q' }, caller: { type: 'direct' } },
      {
        type: 'web_search_tool_result',
        tool_use_id: 'srvtoolu_1',
        caller: { type: 'direct' },
        content: [{ type: 'web_search_result', url: 'https://example.org/a', title: 'A page', page_age: null, encrypted_content: 'opaque' }],
      },
    ],
    'pause_turn',
    { server_tool_use: { web_fetch_requests: 0, web_search_requests: 1 } },
  );
}

async function postedPoll(h: Harness): Promise<void> {
  h.model.script(tool('create_poll', { question: 'Call?', options: ['Yes', 'No'] }), text('Done.'));
  await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} poll please`));
  await h.press(TG.amina, h.tg.cardsIn(GROUP_ID).at(-1)!, '✅ Do it');
  const pollId = h.tg.pollIdOf(GROUP_ID, h.tg.callsOf('sendPoll')[0]!.messageId!);
  // Amina asked for the poll and votes too, so she is not among the non-voters.
  await h.send(pollAnswer(TG.amina, pollId, [0], ['id-Yes']));
}

/** `arm` runs when the model asks for the tool, after the turn's own membership reads, so it only affects the non-voter probes. */
const askNonVoters = async (h: Harness, arm: () => void = () => undefined): Promise<Record<string, unknown>> => {
  h.model.script(() => {
    arm();
    return tool('poll_non_voters', {});
  }, text('Done.'));
  await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} ping the ones who did not vote`));
  return JSON.parse(h.model.toolResults(h.model.requests.length - 1)[0]!.content as string) as Record<string, unknown>;
};

describe('a search later in the turn', () => {
  it('drops the grants of an earlier ping tool: the handle stays inert', async () => {
    const h = await harness();
    await person(h, 'Plain Member', TG.member.id, 'plain_member');
    h.model.script(tool('mention_people', { names: ['Plain Member'] }), searchedOnce(), text('Ping @plain_member.'));

    await h.send(privateText(TG.amina, 'ping Plain Member and search the web'));

    expect(h.tg.messagesTo(TG.amina.id).at(-1)!.payload.text).toBe(`Ping @${ZWJ}plain_member.`);
  });

  it('drops the grants of poll_non_voters the same way', async () => {
    const h = await harness();
    await person(h, 'Plain Member', TG.member.id, 'plain_member');
    await postedPoll(h);
    h.model.script(tool('poll_non_voters', {}), searchedOnce(), text('Ping @plain_member.'));

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} ping non voters and search`));

    expect(h.tg.messagesTo(GROUP_ID).at(-1)!.payload.text).toBe(`Ping @${ZWJ}plain_member.`);
  });
});

describe('poll_non_voters probing', () => {
  /** Lookups made after `before` other than of the asker, whose own lookups are the check of the group before each message. */
  const candidateProbes = (h: Harness, before: number): number => h.tg.callsOf('getChatMember').slice(before).filter((call) => call.payload.user_id !== TG.amina.id).length;
  const crowd = async (h: Harness, count: number, inChat: boolean): Promise<void> => {
    for (let i = 0; i < count; i += 1) {
      const id = 20000 + i;
      await person(h, `N${String(i).padStart(3, '0')}`, id);
      if (inChat) h.tg.setStatus(GROUP_ID, id, 'member');
    }
  };

  it('stops probing once 50 non-voters are found', async () => {
    const h = await harness();
    await crowd(h, 120, true);
    await postedPoll(h);
    let before = 0;

    const result = await askNonVoters(h, () => {
      before = h.tg.callsOf('getChatMember').length;
    });

    expect(result).toMatchObject({ checked: true, count: 50, truncated: true });
    expect(candidateProbes(h, before)).toBeLessThanOrEqual(50);
  });

  it('checks at most 150 candidates in one call', async () => {
    const h = await harness();
    await crowd(h, 200, false);
    await postedPoll(h);
    let before = 0;

    const result = await askNonVoters(h, () => {
      before = h.tg.callsOf('getChatMember').length;
    });

    expect(result).toMatchObject({ checked: true, count: 0, truncated: true });
    expect(candidateProbes(h, before)).toBeLessThanOrEqual(150);
  });

  it('counts a user-not-found refusal as not in the chat', async () => {
    const h = await harness();
    await person(h, 'Gone Person', 20001);
    await person(h, 'Plain Member', TG.member.id, 'plain_member');
    await postedPoll(h);

    const result = await askNonVoters(h, () => h.tg.failNext('getChatMember', 400, 'Bad Request: user not found', GROUP_ID));

    expect(result).toMatchObject({ checked: true, count: 1, people: [{ name: 'Plain Member', mention: '@plain_member' }] });
  });

  it('gives checked false on a 429 without waiting', async () => {
    const h = await harness();
    await person(h, 'Plain Member', TG.member.id, 'plain_member');
    await postedPoll(h);
    const slept = h.sleeps.length;

    const result = await askNonVoters(h, () => h.tg.rateLimitNext('getChatMember', 5));

    expect(result).toMatchObject({ checked: false, people: [] });
    expect(h.sleeps.length).toBe(slept);
  });
});

describe('ping limits and untrusted audio', () => {
  it('grants at most 20 people through mention_people in one turn, across calls', async () => {
    const h = await harness();
    const names = Array.from({ length: 30 }, (_, i) => `Person ${String(i).padStart(2, '0')}`);
    for (const [i, name] of names.entries()) await person(h, name, 30000 + i, `user_${String(i).padStart(2, '0')}`);
    h.model.script(
      tool('mention_people', { names: names.slice(0, 10) }),
      tool('mention_people', { names: names.slice(10, 20) }),
      tool('mention_people', { names: names.slice(20, 30) }),
      text('@user_19 @user_20'),
    );

    await h.send(privateText(TG.amina, 'ping all of them'));

    const last = h.model.toolResults(h.model.requests.length - 1)[0]!;
    expect(last).toMatchObject({ is_error: true });
    expect(h.tg.messagesTo(TG.amina.id).at(-1)!.payload.text).toBe(`@user_19 @${ZWJ}user_20`);
  });

  it('refuses mention_people in a turn that replies to another person\'s voice note', async () => {
    const h = await harness();
    h.tg.addFile('vn', JPEG);
    await person(h, 'Plain Member', TG.member.id, 'plain_member');
    h.model.script(tool('mention_people', { names: ['Plain Member'] }), text('Ping @plain_member.'));

    await h.send(
      groupText(TG.amina, GROUP_ID, `${BOT_MENTION} ping Plain Member`, {
        reply_to_message: { message_id: 1, date: 0, chat: groupChat(GROUP_ID), from: TG.bek, voice: { file_id: 'vn', file_unique_id: 'vn', duration: 3, file_size: JPEG.length } },
      }),
    );

    expect(h.model.toolResults(h.model.requests.length - 1)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: PING_TURN_REFUSAL }) });
    expect(h.tg.messagesTo(GROUP_ID).at(-1)!.payload.text).toBe(`Ping @${ZWJ}plain_member.`);
  });

  it('refuses mention_people in a turn that carries an uploaded video or video file', async () => {
    for (const kind of ['video', 'videoFile'] as const) {
      const h = await harness(() => Promise.resolve({ text: 'ping Plain Member' }));
      h.tg.addFile(`${kind}1`, JPEG);
      await person(h, 'Plain Member', TG.member.id, 'plain_member');
      h.model.script(tool('mention_people', { names: ['Plain Member'] }), text('Ping @plain_member.'));
      if (kind === 'video') await h.send(videoMessage(TG.amina, privateChat(TG.amina), { id: `${kind}1`, duration: 3, size: JPEG.length }));
      else await h.send(documentMessage(TG.amina, privateChat(TG.amina), { id: `${kind}1`, name: 'clip.mp4', mime: 'video/mp4', size: JPEG.length }));

      expect(h.model.toolResults(h.model.requests.length - 1)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: PING_TURN_REFUSAL }) });
      expect(h.tg.messagesTo(TG.amina.id).at(-1)!.payload.text).toBe(`Ping @${ZWJ}plain_member.`);
    }
  });
});
