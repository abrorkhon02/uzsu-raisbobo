import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { statusIntro } from '../../src/copy';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { text, tool } from '../helpers/fakeModel';
import { BOT_MENTION, groupText, privateText } from '../helpers/telegram';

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

const chatId = TG.amina.id;
const DE_MEMBERS = -1001000000400;
const calls = (method: string) => h.tg.calls.filter((c) => c.method === method);
const sends = () => calls('sendMessage');
const edits = () => calls('editMessageText').map((c) => c.payload.text);

/** A model step that waits for the returned release function, then answers with `message`. */
function gated<T>(message: T): { step: () => Promise<T>; release: () => void } {
  let release: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { step: async () => (await wait, message), release };
}

describe('live status while Rais answers', () => {
  it('a fast answer posts no status message and sends one typing action', async () => {
    h.model.script(text('Quick.'));

    await h.send(privateText(TG.amina, 'hi'));

    expect(calls('sendChatAction')).toHaveLength(1);
    expect(sends().map((c) => c.payload.text)).toEqual(['Quick.']);
    expect(calls('editMessageText')).toEqual([]);
    expect(calls('deleteMessage')).toEqual([]);
  });

  it('a slow answer posts one status after 4 s, edits it per tool step with a 2 s gap, deletes it before the answer', async () => {
    const first = gated(tool('search_knowledge', { query: 'gala' }));
    const second = gated(tool('get_issue', { identifier: 'OPS-12' }));
    const third = gated(text('Here it is.'));
    h.model.script(first.step, second.step, third.step);
    const done = h.send(privateText(TG.amina, 'what about the gala?'));

    await vi.advanceTimersByTimeAsync(3900);
    expect(sends()).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(sends().map((c) => c.payload.text)).toEqual([statusIntro[0]]);
    expect(sends()[0]!.payload).toMatchObject({ chat_id: chatId });

    first.release();
    await vi.advanceTimersByTimeAsync(10);
    // The first edit waits for the 2 s gap counted from the post.
    expect(edits()).toEqual([]);
    second.release();
    await vi.advanceTimersByTimeAsync(10);
    expect(edits()).toEqual([]);
    await vi.advanceTimersByTimeAsync(2100);
    expect(edits()).toEqual(['Checking Linear']);
    expect(calls('deleteMessage')).toEqual([]);

    third.release();
    await done;

    const statusId = h.tg.callsOf('sendMessage')[0]!.messageId;
    expect(calls('deleteMessage').map((c) => c.payload.message_id)).toEqual([statusId]);
    expect(sends().map((c) => c.payload.text)).toEqual([statusIntro[0], 'Here it is.']);
    const order = h.tg.calls.filter((c) => ['sendMessage', 'deleteMessage'].includes(c.method)).map((c) => c.method);
    expect(order).toEqual(['sendMessage', 'deleteMessage', 'sendMessage']);
  });

  it('shows the tool step directly when a tool already ran by the time the status appears, and skips an unchanged edit', async () => {
    const tools = gated(tool('search_mail', { query: 'x' }));
    const again = gated(tool('get_mail', { id: 'y' }));
    const last = gated(text('Done.'));
    h.model.script(tools.step, again.step, last.step);
    const done = h.send(privateText(TG.amina, 'mail?'));

    tools.release();
    await vi.advanceTimersByTimeAsync(4100);
    expect(sends().map((c) => c.payload.text)).toEqual(['Reading mail']);
    again.release();
    await vi.advanceTimersByTimeAsync(2500);
    expect(edits()).toEqual([]);
    last.release();
    await done;
    expect(calls('deleteMessage')).toHaveLength(1);
  });

  it('re-sends typing every 4.5 s while running and stops after the answer', async () => {
    const slow = gated(text('Late.'));
    h.model.script(slow.step);
    const done = h.send(privateText(TG.amina, 'slow'));

    await vi.advanceTimersByTimeAsync(9100);
    expect(calls('sendChatAction')).toHaveLength(3);
    slow.release();
    await done;
    const after = calls('sendChatAction').length;
    await vi.advanceTimersByTimeAsync(20000);
    expect(calls('sendChatAction')).toHaveLength(after);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('deletes the status and stops typing when the turn fails', async () => {
    const slow = gated(new Error('model down'));
    h.model.script(async () => {
      await slow.step();
      throw new Error('model down');
    });
    const done = h.send(privateText(TG.amina, 'doomed'));

    await vi.advanceTimersByTimeAsync(4100);
    expect(sends()).toHaveLength(1);
    slow.release();
    await done;

    expect(calls('deleteMessage')).toHaveLength(1);
    const typed = calls('sendChatAction').length;
    await vi.advanceTimersByTimeAsync(20000);
    expect(calls('sendChatAction')).toHaveLength(typed);
    expect(sends()).toHaveLength(2);
  });

  it('a member gets the same status, posted as a reply in the member chat', async () => {
    const member = await createHarness({
      register: {
        on: true,
        groups: [
          { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
          { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
        ],
        exec: [TG.amina.id, TG.bek.id],
        brief: [],
        mail: new Map(),
        owner: TG.amina.id,
        members: { dailyRequests: 3, maxAnswerTokens: 400 },
      },
    });
    member.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
    member.tg.reset();
    const slow = gated(text('Members answer.'));
    member.model.script(slow.step);
    const asked = groupText(TG.member, DE_MEMBERS, `${BOT_MENTION} what is UzSU?`);
    const done = member.send(asked);

    await vi.advanceTimersByTimeAsync(4100);
    const posted = member.tg.calls.filter((c) => c.method === 'sendMessage');
    expect(posted).toHaveLength(1);
    expect(posted[0]!.payload).toMatchObject({ chat_id: DE_MEMBERS, reply_parameters: { message_id: asked.message!.message_id } });
    slow.release();
    await done;

    expect(member.tg.calls.filter((c) => c.method === 'deleteMessage')).toHaveLength(1);
    expect(member.tg.calls.filter((c) => c.method === 'sendMessage').at(-1)!.payload.text).toBe('Members answer.');
  });

  it('keeps the status text out of chat memory and out of the logs', async () => {
    const first = gated(tool('search_knowledge', { query: 'gala' }));
    const last = gated(text('Answer.'));
    h.model.script(first.step, last.step);
    const done = h.send(privateText(TG.amina, 'gala?'));

    await vi.advanceTimersByTimeAsync(4100);
    const statusId = h.tg.callsOf('sendMessage')[0]!.messageId!;
    first.release();
    await vi.advanceTimersByTimeAsync(2100);
    last.release();
    await done;

    expect(await h.rawStore.getChatMessage(chatId, statusId)).toBeNull();
    const log = h.logs.join('');
    for (const phrase of [...statusIntro, 'Reading the knowledge base']) expect(log).not.toContain(phrase);
    expect(log).toContain('status_posted');
  });

  it('swallows failures of typing, edit and delete without breaking the answer', async () => {
    h.tg.failNext('sendChatAction', 500, 'Internal Server Error');
    h.tg.failNext('editMessageText', 400, 'Bad Request: message to edit not found');
    h.tg.failNext('deleteMessage', 400, "Bad Request: message can't be deleted");
    const first = gated(tool('search_knowledge', { query: 'gala' }));
    const last = gated(text('Still answered.'));
    h.model.script(first.step, last.step);
    const done = h.send(privateText(TG.amina, 'gala?'));

    await vi.advanceTimersByTimeAsync(4100);
    first.release();
    await vi.advanceTimersByTimeAsync(2100);
    expect(calls('editMessageText')).toHaveLength(1);
    last.release();
    await done;

    expect(calls('deleteMessage')).toHaveLength(1);
    expect(sends().at(-1)!.payload.text).toBe('Still answered.');
    expect(h.logs.join('')).toContain('status_delete_failed');
  });

  it('a failed status post leaves the answer untouched', async () => {
    h.tg.failNext('sendMessage', 500, 'Internal Server Error', chatId);
    const slow = gated(text('Fine.'));
    h.model.script(slow.step);
    const done = h.send(privateText(TG.amina, 'x'));

    await vi.advanceTimersByTimeAsync(4100);
    slow.release();
    await done;

    expect(calls('deleteMessage')).toEqual([]);
    expect(h.tg.callsOf('sendMessage').map((c) => c.payload.text)).toEqual(['Fine.']);
  });
});
