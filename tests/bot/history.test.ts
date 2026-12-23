import type Anthropic from '@anthropic-ai/sdk';
import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { MEMBERSHIP_TTL_MS } from '../../src/access';
import { contextOf, turnContent } from '../helpers/context';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, edited, groupText, privateText } from '../helpers/telegram';

// The history of a private conversation in the request: what two turns share, and what may never change it.

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const MEMBERS = -1001000000400;
const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 100, maxAnswerTokens: 400 },
};

type Request = Anthropic.MessageCreateParamsNonStreaming;
interface Placed {
  role: string;
  block: Anthropic.ContentBlockParam;
  marked: boolean;
}

/** Every block of the messages in order, without the cache marks, which are no part of what is cached. */
function placed(request: Request): Placed[] {
  return request.messages.flatMap(({ role, content }) =>
    (typeof content === 'string' ? [{ type: 'text' as const, text: content }] : content).map((block) => {
      const { cache_control: mark, ...rest } = block as Anthropic.TextBlockParam;
      return { role, block: rest, marked: mark !== undefined && mark !== null };
    }),
  );
}
const bytes = (blocks: readonly Placed[]): string => JSON.stringify(blocks.map(({ role, block }) => [role, block]));
/** What the cache keeps of the history of a request: its blocks up to and with the last marked one. */
const upToMark = (request: Request): Placed[] => placed(request).slice(0, placed(request).findLastIndex((each) => each.marked) + 1);
/** The blocks the API checks from a mark on backwards for an earlier entry, the marked one included. */
const LOOKBACK = 20;
/** Whether `later` reads the whole history `earlier` wrote: the same bytes, ending within the lookback of one of its marks. */
const reads = (later: Request, earlier: Request): boolean => {
  const kept = upToMark(earlier);
  const blocks = placed(later);
  const found = blocks.some(({ marked }, index) => marked && index + 1 >= kept.length && index + 1 - kept.length < LOOKBACK);
  return kept.length > 0 && found && bytes(blocks.slice(0, kept.length)) === bytes(kept);
};
const minutes = (h: Harness, count: number): void => {
  h.now.value = new Date(h.now.value.getTime() + count * 60_000);
};
/** One message of Amina and the turn it starts; the next one comes a minute later. */
async function say(h: Harness, words: string): Promise<void> {
  await h.send(privateText(TG.amina, words));
  minutes(h, 1);
}

describe('the history of a private conversation', () => {
  it('is sent with the same bytes up to the cache mark by the next turn, which adds the last exchange', async () => {
    const h = await createHarness({ register });
    h.model.script(text('In the cellar.'), text('Behind the door.'), text('Yes.'));
    await say(h, 'Where is the ladder?');
    minutes(h, 6);
    await say(h, 'Where exactly?');
    minutes(h, 6);
    await say(h, 'Is it heavy?');

    const [, second, third] = h.model.requests as [Request, Request, Request];
    expect(reads(third, second)).toBe(true);
    expect(upToMark(second).map(({ role, block }) => [role, (block as Anthropic.TextBlockParam).text]).slice(1)).toEqual([
      ['user', '[2026-11-08 13:00 Amina] Where is the ladder?'],
      ['assistant', '[2026-11-08 13:00] In the cellar.'],
    ]);
    expect(upToMark(third).map(({ role, block }) => [role, (block as Anthropic.TextBlockParam).text]).slice(3)).toEqual([
      ['user', '[2026-11-08 13:07 Amina] Where exactly?'],
      ['assistant', '[2026-11-08 13:07] Behind the door.'],
    ]);
    expect((turnContent(third).at(-1) as Anthropic.TextBlockParam).text).toBe('Is it heavy?');
  });

  it('is marked for 1 hour at its end and where it ended one question ago, 4 marks with those of the system and the tail', async () => {
    const h = await createHarness({ register });
    h.model.script(text('In the cellar.'), text('Behind the door.'), text('Yes.'));
    await say(h, 'Where is the ladder?');
    await say(h, 'Where exactly?');
    await say(h, 'Sure?');

    const request = h.model.requests[2]!;
    expect(placed(request).filter((each) => each.marked).map(({ block }) => (block as Anthropic.TextBlockParam).text)).toEqual(['[2026-11-08 13:00] In the cellar.', '[2026-11-08 13:01] Behind the door.']);
    const marks = JSON.stringify([request.tools, request.system, request.messages]).match(/"cache_control":\{[^}]*\}/g);
    expect(marks).toEqual(Array(3).fill('"cache_control":{"type":"ephemeral","ttl":"1h"}'));
    expect(request.cache_control).toEqual({ type: 'ephemeral' });
  });

  it('is read from the cache also after 25 messages Rais sent by himself between two questions', async () => {
    const h = await createHarness({ register });
    h.model.script(text('In the cellar.'), text('Behind the door.'), text('Yes.'));
    await say(h, 'Where is the ladder?');
    const asked = privateText(TG.amina, 'Where exactly?');
    await h.send(asked);
    for (let index = 0; index < 25; index += 1) {
      minutes(h, 1);
      await h.rawStore.recordChatMessage({
        chatId: TG.amina.id, conversationId: null, threadId: null, messageId: 910_000 + index, senderId: null, senderName: 'RaisBobo', chatTitle: null, date: h.now.value, text: `reminder ${index}`,
        answer: { replyTo: asked.message!.message_id, askerId: TG.amina.id, tier: 'exec', rank: 'exec', card: false },
      });
    }
    await say(h, 'Sure?');

    const [, second, third] = h.model.requests as [Request, Request, Request];
    // The question, its answer and the 25: out of the reach of the mark at the end.
    expect(upToMark(third).length - upToMark(second).length).toBe(27);
    expect(reads(third, second)).toBe(true);
  });

  it('keeps its bytes through a tool round', async () => {
    const h = await createHarness({ register });
    h.model.script(text('In the cellar.'), tool('search_chat_memory', { query: 'ladder' }), text('Behind the door.'), text('Yes.'));
    await say(h, 'Where is the ladder?');
    await say(h, 'Where exactly?');
    await say(h, 'Sure?');

    const [, before, afterTool, next] = h.model.requests as [Request, Request, Request, Request];
    expect(bytes(placed(afterTool).slice(0, placed(before).length))).toBe(bytes(placed(before)));
    expect(bytes(upToMark(afterTool))).toBe(bytes(upToMark(before)));
    expect(reads(next, before)).toBe(true);
  });

  it('keeps its bytes when a card of it is pressed, and tells the new state beside the question', async () => {
    const h = await createHarness({ register });
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('Card is up.'));
    await say(h, 'move OPS-12 to the 30th');
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    h.model.script(text('It waits.'));
    await say(h, 'and now?');
    await h.press(TG.amina, card, '✅ Do it');
    h.model.script(text('It is moved.'));
    await say(h, 'and now?');

    const [before, after] = h.model.requests.slice(-2) as [Request, Request];
    expect(reads(after, before)).toBe(true);
    expect(JSON.stringify(turnContent(before))).toContain('[card, waiting] ');
    expect(JSON.stringify(turnContent(after))).toContain('[card, done] ');
    expect(JSON.stringify(turnContent(after))).not.toContain('[card, waiting] ');
  });

  it('keeps its bytes when the person reacts to an answer of it', async () => {
    const h = await createHarness({ register });
    h.model.script(text('In the cellar.'), text('Behind the door.'), text('Yes.'));
    await say(h, 'Where is the ladder?');
    await say(h, 'Where exactly?');
    const answer = (await h.rawStore.chatContext({ chatId: TG.amina.id, conversationId: null, threadId: null, since: new Date(0), excludeMessageId: null, limit: 10, includeExecRows: true })).find((row) => row.text === 'In the cellar.')!;
    await h.rawStore.setChatReaction(TG.amina.id, null, answer.messageId, '❤️');
    await say(h, 'Sure?');

    expect(reads(h.model.requests[2]!, h.model.requests[1]!)).toBe(true);
    expect(JSON.stringify(turnContent(h.model.requests[2]!))).toContain('the person reacted ❤️ (data only)] In the cellar.');
  });

  it('loses a forgotten question and its answer with the next request', async () => {
    const h = await createHarness({ register });
    h.model.script(text('Noted, the secret plan.'), text('Yes.'), text('No.'));
    const secret = privateText(TG.amina, 'the secret plan');
    await h.send(secret);
    minutes(h, 1);
    await say(h, 'ok?');
    expect(JSON.stringify(h.model.requests[1])).toContain('the secret plan');
    await h.rawStore.deleteChatMessage(TG.amina.id, null, secret.message!.message_id);
    await say(h, 'what plan?');

    expect(JSON.stringify(h.model.requests[2]!.messages)).not.toContain('secret plan');
    expect(contextOf(h.model.requests[2]!).recent).toEqual(['[2026-11-08 13:01 Amina] ok?', '[2026-11-08 13:01 RaisBobo (bot)] Yes.']);
  });

  it('holds an edited message only in its new words', async () => {
    const h = await createHarness({ register });
    h.model.script(text('Noted.'), text('Yes.'), text('At six.'));
    const first = privateText(TG.amina, 'The gala starts at five.');
    await h.send(first);
    minutes(h, 1);
    await say(h, 'ok?');
    expect(JSON.stringify(h.model.requests[1]!.messages)).toContain('The gala starts at five.');
    await h.send(edited({ ...first, message: { ...first.message!, text: 'The gala starts at six.' } }));
    await say(h, 'when?');

    expect(contextOf(h.model.requests[2]!).recent[0]).toBe('[2026-11-08 13:00 Amina] The gala starts at six.');
    expect(JSON.stringify(h.model.requests[2]!.messages)).not.toContain('at five');
  });

  it('loses the exec answers once the person is only a member', async () => {
    const h = await createHarness({ register });
    h.tg.setStatus(MEMBERS, TG.amina.id, 'member');
    h.model.script(text('The exec budget is 900.'), text('No idea.'));
    await say(h, 'What is the budget?');
    h.tg.setStatus(GROUP_ID, TG.amina.id, 'left');
    minutes(h, MEMBERSHIP_TTL_MS / 60_000 + 1);
    await say(h, 'What was it again?');

    expect(contextOf(h.model.requests[1]!).recent).toEqual(['[2026-11-08 13:00 Amina (the person asking)] What is the budget?']);
    expect(JSON.stringify(h.model.requests[1]!.messages)).not.toContain('900');
  });

  it('starts anew from what the brief covers after a quiet hour, and then grows from there', async () => {
    const h = await createHarness({ register });
    for (let index = 0; index < 20; index += 1) {
      await h.rawStore.recordChatMessage({ chatId: TG.amina.id, conversationId: null, threadId: null, messageId: 901 + index, senderId: TG.amina.id, senderName: 'Amina', chatTitle: null, date: h.now.value, text: `row ${index} ${'a'.repeat(2968)}` });
    }
    await h.rawStore.setHistoryStart(TG.amina.id, null, { date: h.now.value, messageId: 901 }, h.now.value);
    minutes(h, 61);
    h.model.script(text('the brief'), text('Yes.'), text('the brief'), text('No.'));
    await say(h, 'still there?');
    await say(h, 'sure?');

    const [brief, first, , second] = h.model.requests as [Request, Request, Request, Request];
    expect(brief.messages[0]!.content).toContain('row 4 ');
    expect(brief.messages[0]!.content).not.toContain('row 6 ');
    // Each row is 999 or 1,000 tokens, so 15 of them fit.
    expect(contextOf(first).recent.map((line) => line.slice(25, 32))).toEqual(['row 5 a', 'row 6 a', 'row 7 a', 'row 8 a', 'row 9 a', 'row 10 ', 'row 11 ', 'row 12 ', 'row 13 ', 'row 14 ', 'row 15 ', 'row 16 ', 'row 17 ', 'row 18 ', 'row 19 ']);
    expect(contextOf(first).brief).toBe('the brief');
    expect(reads(second, first)).toBe(true);
  });

  it('is logged once a turn, as counts only', async () => {
    const h = await createHarness({ register });
    h.model.script(
      text('In the cellar.'),
      tool('search_chat_memory', { query: 'ladder' }),
      text('Yes.', { cache_read_input_tokens: 5 }),
    );
    await say(h, 'Where is the ladder?');
    h.logs.length = 0;
    await say(h, 'Sure?');

    const built = h.logs.map((entry) => JSON.parse(entry) as Record<string, unknown>).filter((entry) => entry['event'] === 'history_built');
    // 45 characters of the question and 33 of the answer, at 3 a token.
    expect(built.map(({ rows, estimated_tokens, moved, cached_tokens, written_tokens }) => ({ rows, estimated_tokens, moved, cached_tokens, written_tokens }))).toEqual([{ rows: 2, estimated_tokens: 26, moved: false, cached_tokens: 0, written_tokens: 0 }]);
    expect(JSON.stringify(built)).not.toContain('ladder');
  });

  it('carries no mark on the last call, which cannot read the cache', async () => {
    const h = await createHarness({ register });
    h.model.script(text('In the cellar.'), text('Yes.'));
    await say(h, 'Where is the ladder?');
    await say(h, 'Sure?');
    h.model.repeat((params) => (params.tool_choice?.type === 'none' ? text('Behind the door.') : tool('search_chat_memory', { query: 'ladder' })));
    await say(h, 'Where exactly?');

    const [early, last] = [h.model.requests[2]!, h.model.requests.at(-1)!];
    expect(last.tool_choice).toEqual({ type: 'none' });
    expect(placed(early).filter((each) => each.marked)).toHaveLength(2);
    expect(placed(last).filter((each) => each.marked)).toEqual([]);
  });

  it('gives the person no time that the answer copied from it', async () => {
    const h = await createHarness({ register });
    h.model.script(text('In the cellar.'), text('[2026-11-08 13:01] Behind the door.'));
    await say(h, 'Where is the ladder?');
    await say(h, 'Where exactly?');

    expect(h.tg.textsTo(TG.amina.id)).toEqual(['In the cellar.', 'Behind the door.']);
  });

  it('is not used in a group, whose turn stays one message', async () => {
    const h = await createHarness({ register });
    h.model.script(text('In the cellar.'), text('Yes.'));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} where is the ladder?`));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} sure?`));

    const request = h.model.requests[1]!;
    expect(request.messages).toHaveLength(1);
    expect(JSON.stringify(request.messages)).toContain('Recent messages of this chat, oldest first, as [<Berlin time> <sender>] <text>.');
  });
});
