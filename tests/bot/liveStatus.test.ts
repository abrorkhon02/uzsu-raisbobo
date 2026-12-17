import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { statusIntro, statusSpinner, statusToolVerbs, statusVerbs } from '../../src/copy';
import { STATUS_ROTATE_MS } from '../../src/bot/liveStatus';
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
const timers = () => vi.getTimerCount();
const calls = (method: string) => h.tg.calls.filter((c) => c.method === method);
const sends = () => calls('sendMessage');
const frame = (index: number): string => statusSpinner[index % statusSpinner.length]!;
const verbOf = (line: unknown): string => String(line).slice(2);
const edits = () => calls('editMessageText').map((c) => c.payload.text);

/**
 * A model step that reports when the bot reached it (`entered`) and answers once
 * released. Fake time is advanced only after `entered`, so the timers the bot armed
 * on its way to the model call exist whatever the store's speed.
 */
function gated<T>(message: T | Error): { step: () => Promise<T>; release: () => void; entered: Promise<void> } {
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
      if (message instanceof Error) throw message;
      return message;
    },
    release,
    entered,
  };
}

/** Waits in real time (fake timers stay put) until the bot has begun removing its status message. */
async function cleanupStarted(): Promise<void> {
  for (let turn = 0; turn < 200000 && !h.logs.join('').includes('status_cleanup'); turn += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  expect(h.logs.join('')).toContain('status_cleanup');
}

describe('live status while Rais answers', () => {
  it('a fast answer posts no status message and sends one typing action', async () => {
    h.model.script(text('Quick.'));

    await h.send(privateText(TG.amina, 'hi'));

    expect(calls('sendChatAction')).toHaveLength(1);
    expect(sends().map((c) => c.payload.text)).toEqual(['Quick.']);
    expect(calls('editMessageText')).toEqual([]);
    expect(calls('deleteMessage')).toEqual([]);
    expect(timers()).toBe(0);
  });

  it('a slow answer posts one status after 4 s, edits per tool step with a 2 s gap, deletes it before the answer', async () => {
    const first = gated(tool('search_knowledge', { query: 'gala' }));
    const second = gated(tool('get_issue', { identifier: 'OPS-12' }));
    const third = gated(text('Here it is.'));
    h.model.script(first.step, second.step, third.step);
    const done = h.send(privateText(TG.amina, 'what about the gala?'));
    await first.entered;

    await vi.advanceTimersByTimeAsync(3900);
    expect(sends()).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(sends().map((c) => c.payload.text)).toEqual([statusIntro[0]]);
    expect(sends()[0]!.payload).toMatchObject({ chat_id: chatId });

    first.release();
    await second.entered;
    // The edit waits for the 2 s gap counted from the post.
    expect(edits()).toEqual([]);
    await vi.advanceTimersByTimeAsync(2100);
    expect(edits()).toEqual([`${frame(0)} ${statusVerbs[0]}`]);
    expect(calls('deleteMessage')).toEqual([]);

    second.release();
    await third.entered;
    await vi.advanceTimersByTimeAsync(2100);
    expect(edits()).toHaveLength(2);
    expect(statusVerbs).toContain(verbOf(edits()[1]));

    third.release();
    await done;

    const statusId = h.tg.callsOf('sendMessage')[0]!.messageId;
    expect(calls('deleteMessage').map((c) => c.payload.message_id)).toEqual([statusId]);
    expect(sends().map((c) => c.payload.text)).toEqual([statusIntro[0], 'Here it is.']);
    const order = h.tg.calls.filter((c) => ['sendMessage', 'editMessageText', 'deleteMessage'].includes(c.method)).map((c) => c.method);
    expect(order).toEqual(['sendMessage', 'editMessageText', 'editMessageText', 'deleteMessage', 'sendMessage']);
    expect(timers()).toBe(0);
  });

  it('edits only to the latest step when several tools run inside one gap', async () => {
    const first = gated(tool('search_knowledge', { query: 'gala' }));
    const second = gated(tool('get_issue', { identifier: 'OPS-12' }));
    const third = gated(tool('search_mail', { query: 'x' }));
    const last = gated(text('Done.'));
    h.model.script(first.step, second.step, third.step, last.step);
    const done = h.send(privateText(TG.amina, 'many'));
    await first.entered;
    await vi.advanceTimersByTimeAsync(4100);

    first.release();
    await second.entered;
    second.release();
    await third.entered;
    third.release();
    await last.entered;
    await vi.advanceTimersByTimeAsync(2100);

    expect(edits()).toEqual([`${frame(0)} ${statusVerbs[0]}`]);
    last.release();
    await done;
  });

  it('posts the general verb when a tool already finished by the time the status appears, and skips an unchanged edit', async () => {
    const tools = gated(tool('search_mail', { query: 'x' }));
    const again = gated(tool('get_mail', { id: 'y' }));
    const last = gated(text('Done.'));
    h.model.script(tools.step, again.step, last.step);
    const done = h.send(privateText(TG.amina, 'mail?'));
    await tools.entered;

    tools.release();
    await again.entered;
    await vi.advanceTimersByTimeAsync(4100);
    expect(sends().map((c) => c.payload.text)).toEqual([`${frame(0)} ${statusVerbs[0]}`]);
    again.release();
    await last.entered;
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
    await slow.entered;

    await vi.advanceTimersByTimeAsync(9100);
    expect(calls('sendChatAction')).toHaveLength(3);
    slow.release();
    await done;
    const after = calls('sendChatAction').length;
    await vi.advanceTimersByTimeAsync(20000);
    expect(calls('sendChatAction')).toHaveLength(after);
    expect(timers()).toBe(0);
  });

  it('never marks a typing request for retry beyond the status calls, and does not wait for typing before the model call', async () => {
    let releaseTyping: () => void = () => undefined;
    h.tg.onCall = (method) =>
      method === 'sendChatAction'
        ? new Promise<void>((resolve) => {
            releaseTyping = resolve;
          })
        : undefined;
    const slow = gated(text('Not held by typing.'));
    h.model.script(slow.step);
    const done = h.send(privateText(TG.amina, 'typing hangs'));

    await slow.entered;
    slow.release();
    await done;
    releaseTyping();
    expect(sends().map((c) => c.payload.text)).toEqual(['Not held by typing.']);
  });

  it('deletes the status and stops typing when the turn fails', async () => {
    const slow = gated<never>(new Error('model down'));
    h.model.script(slow.step);
    const done = h.send(privateText(TG.amina, 'doomed'));
    await slow.entered;

    await vi.advanceTimersByTimeAsync(4100);
    expect(sends()).toHaveLength(1);
    slow.release();
    await done;

    expect(calls('deleteMessage')).toHaveLength(1);
    const typed = calls('sendChatAction').length;
    await vi.advanceTimersByTimeAsync(20000);
    expect(calls('sendChatAction')).toHaveLength(typed);
    expect(sends()).toHaveLength(2);
    expect(timers()).toBe(0);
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
    await slow.entered;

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
    await first.entered;

    await vi.advanceTimersByTimeAsync(4100);
    const statusId = h.tg.callsOf('sendMessage')[0]!.messageId!;
    first.release();
    await last.entered;
    await vi.advanceTimersByTimeAsync(2100);
    last.release();
    await done;

    expect(await h.rawStore.getChatMessage(chatId, statusId)).toBeNull();
    const log = h.logs.join('');
    for (const phrase of [...statusIntro, ...statusToolVerbs('search_knowledge')]) expect(log).not.toContain(phrase);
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
    await first.entered;

    await vi.advanceTimersByTimeAsync(4100);
    first.release();
    await last.entered;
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
    await slow.entered;

    await vi.advanceTimersByTimeAsync(4100);
    await vi.advanceTimersByTimeAsync(STATUS_ROTATE_MS * 3);
    expect(calls('editMessageText')).toEqual([]);
    slow.release();
    await done;

    expect(calls('deleteMessage')).toEqual([]);
    expect(h.tg.callsOf('sendMessage').map((c) => c.payload.text)).toEqual(['Fine.']);
    expect(timers()).toBe(0);
  });

  it('a status post held across cleanup does not delay the answer past 1.5 s, and is deleted when it lands', async () => {
    let releasePost: () => void = () => undefined;
    let held = false;
    h.tg.onCall = (method) => {
      if (method !== 'sendMessage' || held) return undefined;
      held = true;
      return new Promise<void>((resolve) => {
        releasePost = resolve;
      });
    };
    const slow = gated(text('Answer.'));
    h.model.script(slow.step);
    const done = h.send(privateText(TG.amina, 'hold the post'));
    await slow.entered;
    await vi.advanceTimersByTimeAsync(4100);
    expect(held).toBe(true);

    slow.release();
    await cleanupStarted();
    await vi.advanceTimersByTimeAsync(1400);
    expect(sends()).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    await done;
    expect(sends().map((c) => c.payload.text)).toEqual(['Answer.']);
    expect(calls('deleteMessage')).toEqual([]);

    releasePost();
    await vi.advanceTimersByTimeAsync(10);
    const statusId = h.tg.calls.find((c) => c.method === 'sendMessage' && c.payload.text !== 'Answer.')!.messageId;
    expect(calls('deleteMessage').map((c) => c.payload.message_id)).toEqual([statusId]);
    expect(calls('editMessageText')).toEqual([]);
    expect(timers()).toBe(0);
  });

  it('an edit held across cleanup lands before the delete, and nothing is edited after the delete', async () => {
    let releaseEdit: () => void = () => undefined;
    let editsStarted = 0;
    h.tg.onCall = (method) => {
      if (method !== 'editMessageText') return undefined;
      editsStarted += 1;
      return new Promise<void>((resolve) => {
        releaseEdit = resolve;
      });
    };
    const first = gated(tool('search_knowledge', { query: 'gala' }));
    const second = gated(tool('get_issue', { identifier: 'OPS-12' }));
    const last = gated(text('Answer.'));
    h.model.script(first.step, second.step, last.step);
    const done = h.send(privateText(TG.amina, 'hold the edit'));
    await first.entered;
    await vi.advanceTimersByTimeAsync(4100);
    first.release();
    await second.entered;
    await vi.advanceTimersByTimeAsync(2100);
    second.release();
    await last.entered;
    expect(editsStarted).toBe(1);

    last.release();
    await cleanupStarted();
    await vi.advanceTimersByTimeAsync(1600);
    await done;
    expect(sends().at(-1)!.payload.text).toBe('Answer.');
    expect(calls('deleteMessage')).toEqual([]);

    releaseEdit();
    await vi.advanceTimersByTimeAsync(10);
    const order = h.tg.calls.filter((c) => ['editMessageText', 'deleteMessage'].includes(c.method)).map((c) => c.method);
    expect(order).toEqual(['editMessageText', 'deleteMessage']);
    await vi.advanceTimersByTimeAsync(10000);
    expect(editsStarted).toBe(1);
    expect(calls('editMessageText')).toHaveLength(1);
    expect(timers()).toBe(0);
  });

  it('a hanging delete holds the answer for 1.5 s at most', async () => {
    h.tg.onCall = (method) => (method === 'deleteMessage' ? new Promise<void>(() => undefined) : undefined);
    const slow = gated(text('Answer anyway.'));
    h.model.script(slow.step);
    const done = h.send(privateText(TG.amina, 'delete hangs'));
    await slow.entered;
    await vi.advanceTimersByTimeAsync(4100);

    slow.release();
    await cleanupStarted();
    await vi.advanceTimersByTimeAsync(1400);
    expect(sends().map((c) => c.payload.text)).toEqual([statusIntro[0]]);
    await vi.advanceTimersByTimeAsync(200);
    await done;
    expect(sends().map((c) => c.payload.text)).toEqual([statusIntro[0], 'Answer anyway.']);
    expect(timers()).toBe(0);
  });

  describe('rotation of the posted status', () => {
    it('edits to the next spinner frame and a new verb every STATUS_ROTATE_MS', async () => {
      const slow = gated(text('Late.'));
      h.model.script(slow.step);
      const done = h.send(privateText(TG.amina, 'slow'));
      await slow.entered;
      await vi.advanceTimersByTimeAsync(4100);
      expect(edits()).toEqual([]);

      await vi.advanceTimersByTimeAsync(STATUS_ROTATE_MS);
      expect(edits()).toEqual([`${frame(1)} ${statusVerbs[0]}`]);
      await vi.advanceTimersByTimeAsync(STATUS_ROTATE_MS);
      expect(edits()).toEqual([`${frame(1)} ${statusVerbs[0]}`, `${frame(2)} ${statusVerbs[1]}`]);
      await vi.advanceTimersByTimeAsync(STATUS_ROTATE_MS);
      expect(edits().at(-1)).toBe(`${frame(3)} ${statusVerbs[0]}`);
      slow.release();
      await done;
    });

    it('a running tool shows the list of that tool, and the next model call goes back to the general verbs', async () => {
      let releaseTool: () => void = () => undefined;
      let toolHeld = false;
      h.onStore('searchSavedFacts', () => {
        toolHeld = true;
        return new Promise<void>((resolve) => {
          releaseTool = resolve;
        });
      });
      const first = gated(tool('search_knowledge', { query: 'gala' }));
      const last = gated(text('Done.'));
      h.model.script(first.step, last.step);
      const done = h.send(privateText(TG.amina, 'gala?'));
      await first.entered;
      first.release();
      for (let turn = 0; turn < 200000 && !toolHeld; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
      expect(toolHeld).toBe(true);
      await vi.advanceTimersByTimeAsync(4100);
      expect(statusToolVerbs('search_knowledge')).toContain(verbOf(sends()[0]!.payload.text));
      await vi.advanceTimersByTimeAsync(STATUS_ROTATE_MS * 2);
      for (const line of edits()) expect(statusToolVerbs('search_knowledge')).toContain(verbOf(line));

      const before = edits().length;
      releaseTool();
      await last.entered;
      await vi.advanceTimersByTimeAsync(STATUS_ROTATE_MS * 2);
      const later = edits().slice(before);
      expect(later.length).toBeGreaterThanOrEqual(1);
      for (const line of later) expect(statusVerbs).toContain(verbOf(line));
      last.release();
      await done;
    });

    it('the next model call replaces the finished tool text even after rotation has expired', async () => {
      let releaseTool: () => void = () => undefined;
      let toolHeld = false;
      h.onStore('searchSavedFacts', () => {
        toolHeld = true;
        return new Promise<void>((resolve) => {
          releaseTool = resolve;
        });
      });
      const first = gated(tool('search_knowledge', { query: 'gala' }));
      const last = gated(text('Done.'));
      h.model.script(first.step, last.step);
      const done = h.send(privateText(TG.amina, 'gala?'));
      await first.entered;
      first.release();
      for (let turn = 0; turn < 200000 && !toolHeld; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(4100 + 100000);
      const total = edits().length;
      await vi.advanceTimersByTimeAsync(10000);
      expect(edits()).toHaveLength(total);
      expect(statusToolVerbs('search_knowledge')).toContain(verbOf(edits().at(-1)));

      releaseTool();
      await last.entered;
      await vi.advanceTimersByTimeAsync(STATUS_ROTATE_MS);
      expect(edits()).toHaveLength(total + 1);
      expect(statusVerbs).toContain(verbOf(edits().at(-1)));
      last.release();
      await done;
    });

    it('stops every edit after a 429 on an edit, whatever retry_after says', async () => {
      h.tg.rateLimitNext('editMessageText', 30);
      const slow = gated(text('Answer.'));
      h.model.script(slow.step);
      const done = h.send(privateText(TG.amina, 'slow'));
      await slow.entered;
      await vi.advanceTimersByTimeAsync(4100 + STATUS_ROTATE_MS);
      expect(calls('editMessageText')).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(120000);
      expect(calls('editMessageText')).toHaveLength(1);
      slow.release();
      await done;
      expect(calls('deleteMessage')).toHaveLength(1);
      expect(timers()).toBe(0);
    });

    it('stops rotating 90 s after the post and keeps the last line', async () => {
      const slow = gated(text('Very late.'));
      h.model.script(slow.step);
      const done = h.send(privateText(TG.amina, 'slow'));
      await slow.entered;
      await vi.advanceTimersByTimeAsync(4100);
      await vi.advanceTimersByTimeAsync(100000);
      const total = edits().length;
      expect(total).toBe(22);

      await vi.advanceTimersByTimeAsync(60000);
      expect(edits()).toHaveLength(total);
      expect(calls('deleteMessage')).toEqual([]);
      slow.release();
      await done;
      expect(calls('deleteMessage')).toHaveLength(1);
    });

    it('makes no edit after stop and leaves no timer', async () => {
      const slow = gated(text('Answer.'));
      h.model.script(slow.step);
      const done = h.send(privateText(TG.amina, 'slow'));
      await slow.entered;
      await vi.advanceTimersByTimeAsync(4100 + STATUS_ROTATE_MS);
      expect(edits()).toHaveLength(1);

      slow.release();
      await done;
      await vi.advanceTimersByTimeAsync(60000);
      expect(edits()).toHaveLength(1);
      expect(timers()).toBe(0);
    });

    it('a failed edit does not stop later rotation', async () => {
      h.tg.failNext('editMessageText', 400, 'Bad Request: message to edit not found');
      const slow = gated(text('Answer.'));
      h.model.script(slow.step);
      const done = h.send(privateText(TG.amina, 'slow'));
      await slow.entered;
      await vi.advanceTimersByTimeAsync(4100 + STATUS_ROTATE_MS);
      expect(calls('editMessageText')).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(STATUS_ROTATE_MS * 2);
      expect(calls('editMessageText')).toHaveLength(3);
      slow.release();
      await done;
    });
  });
});
