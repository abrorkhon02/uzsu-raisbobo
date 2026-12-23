import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { AnswerDelivery, type DeliveryRequest, type EditPayload, type HtmlPayload, type TextPayload } from '../../src/bot/answerDelivery';
import { htmlToPlain } from '../../src/format/html';
import { TELEGRAM_MAX_TEXT } from '../../src/text';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const MEMBERS_ID = -1002000000300;
const EXEC_TWO = -1002000000301;
const INFOCOM = -1002000000302;
const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'members', chatId: MEMBERS_ID, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id],
  brief: [],
  mail: new Map(),
  members: { dailyRequests: 5, maxAnswerTokens: 400 },
};

const twoExecGroups: AccessRegister = { ...register, groups: [...register.groups, { key: 'second-exec', chatId: EXEC_TWO, country: 'DE', kind: 'exec' }] };

async function harness(withSecondExec = false): Promise<Harness> {
  const h = await createHarness({ register: withSecondExec ? twoExecGroups : register });
  if (withSecondExec) h.tg.setStatus(EXEC_TWO, TG.amina.id, 'member');
  h.tg.setStatus(MEMBERS_ID, TG.stranger.id, 'member');
  return h;
}

const toAmina = (payload: TextPayload | HtmlPayload | EditPayload): DeliveryRequest => {
  const audience = { kind: 'origin', askerId: TG.amina.id, chatId: GROUP_ID, rank: 'exec' } as const;
  return payload.kind === 'edit' ? { audience, payload } : { audience, payload };
};

/** Every attempt of a method Telegram received, refused ones included. */
const attempts = (h: Harness, method: string): number => h.tg.calls.filter((call) => call.method === method).length;

/** Short visible text, but a plain text past Telegram's limit: the links become "title (url)". */
const LINKED_HTML = Array.from({ length: 60 }, (_, i) => `<a href="https://example.org/${'p'.repeat(70)}/${i}">s${i}</a>`).join(' ');

describe('I1.1 every delivery decision rests on a fresh lookup', () => {
  it.each([
    { rank: 'exec' as const, who: TG.amina, chat: GROUP_ID },
    { rank: 'officer' as const, who: TG.member, chat: GROUP_ID },
    { rank: 'member' as const, who: TG.stranger, chat: MEMBERS_ID },
  ])('sends no $rank answer to a person who left after an allowed answer was cached', async ({ rank, who, chat }) => {
    const h = await harness();
    expect((await h.app.access.tier(who.id)).kind).toBe(rank);
    h.tg.setStatus(chat, who.id, 'left');
    h.tg.reset();

    const result = await h.app.delivery.deliver({ audience: { kind: 'private', userId: who.id, rank }, payload: { kind: 'text', text: 'Answer.' } });

    expect(result).toEqual({ state: 'refused', acknowledged: [], button: { state: 'undelivered' } });
    expect(attempts(h, 'sendMessage')).toBe(0);
    expect(h.tg.callsOf('getChatMember').map((call) => call.payload)).toContainEqual({ chat_id: chat, user_id: who.id });
  });
});

describe('I1.2 a 429 is waited out by delivery, which authorizes the retry again', () => {
  const withSleep = (h: Harness, onSleep: () => void, sleeps: number[]): AnswerDelivery =>
    new AnswerDelivery({
      api: h.app.bot.api,
      access: h.app.access,
      store: h.store,
      clock: () => h.now.value,
      logger: h.logger,
      sleep: (ms) => {
        sleeps.push(ms);
        onSleep();
        return Promise.resolve();
      },
    });

  it('sends nothing after the wait when the asker left during it', async () => {
    const h = await harness();
    const sleeps: number[] = [];
    const delivery = withSleep(h, () => h.tg.setStatus(GROUP_ID, TG.amina.id, 'left'), sleeps);
    h.tg.rateLimitNext('sendMessage', 5);

    const result = await delivery.deliver(toAmina({ kind: 'text', text: 'Answer.' }));

    expect(sleeps).toEqual([5000]);
    expect(h.sleeps).toEqual([]);
    expect(attempts(h, 'sendMessage')).toBe(1);
    expect(h.tg.visible(GROUP_ID)).toEqual([]);
    expect(result.state).toBe('refused');
  });

  it('sends the answer once after the wait when access continues', async () => {
    const h = await harness();
    const sleeps: number[] = [];
    const delivery = withSleep(h, () => undefined, sleeps);
    h.tg.rateLimitNext('sendMessage', 5);

    const result = await delivery.deliver(toAmina({ kind: 'text', text: 'Answer.' }));

    expect(sleeps).toEqual([5000]);
    expect(attempts(h, 'sendMessage')).toBe(2);
    expect(h.tg.visible(GROUP_ID).map((message) => message.text)).toEqual(['Answer.']);
    expect(result.state).toBe('complete');
  });
});

describe('I1.3 every attempt passes the gate', () => {
  it('sends nothing and logs it when the check of the chats an answer was drawn from throws', async () => {
    const h = await harness();
    const throws = () => Promise.reject(new TypeError('no store'));
    const delivery = new AnswerDelivery({ api: h.app.bot.api, access: h.app.access, store: h.store, clock: () => h.now.value, logger: h.logger, sleep: () => Promise.resolve(), reads: { readsAll: throws, summarisesAll: throws } });

    const result = await delivery.deliver({ audience: { kind: 'private', userId: TG.amina.id, rank: 'exec', sourceChats: [MEMBERS_ID] }, payload: { kind: 'text', text: 'Answer.' } });

    expect(result.state).toBe('refused');
    expect(attempts(h, 'sendMessage')).toBe(0);
    expect(h.logs.filter((line) => line.includes('answer_authorize_failed'))).toHaveLength(1);
  });

  it('stops a refused HTML message after its first plain piece when the asker leaves then', async () => {
    const h = await harness();
    expect(htmlToPlain(LINKED_HTML).length).toBeGreaterThan(TELEGRAM_MAX_TEXT);
    h.tg.failNext('sendMessage', 400, "Bad Request: can't parse entities: test");
    let sends = 0;
    h.tg.onCall = (method) => {
      if (method === 'sendMessage' && ++sends === 2) h.tg.setStatus(GROUP_ID, TG.amina.id, 'left');
    };

    const result = await h.app.delivery.deliver(toAmina({ kind: 'html', html: LINKED_HTML }));

    expect(result.state).toBe('partial');
    expect(result.acknowledged).toHaveLength(1);
    expect(attempts(h, 'sendMessage')).toBe(2);
  });

  it('does not make the plain edit of a refused HTML edit when the asker left meanwhile', async () => {
    const h = await harness();
    h.tg.failNext('editMessageText', 400, "Bad Request: can't parse entities: test");
    h.tg.onCall = (method) => {
      if (method === 'editMessageText') h.tg.setStatus(GROUP_ID, TG.amina.id, 'left');
    };

    const result = await h.app.delivery.deliver(toAmina({ kind: 'edit', messageId: 4321, html: '<b>Answer.</b>' }));

    expect(result).toEqual({ state: 'refused', acknowledged: [], button: { state: 'undelivered' } });
    expect(attempts(h, 'editMessageText')).toBe(1);
  });

  it('makes exactly four attempts and three waits for four consecutive 429s', async () => {
    const h = await harness();
    h.tg.rateLimitNext('sendMessage', 1, 4);

    const result = await h.app.delivery.deliver(toAmina({ kind: 'text', text: 'Answer.' }));

    expect(attempts(h, 'sendMessage')).toBe(4);
    expect(h.sleeps).toEqual([1000, 1000, 1000]);
    expect(result.state).toBe('failed');
  });
});

describe('R28 the evidence of one attempt is read together and decided after all of it', () => {
  it('starts the poster tier lookup and the target membership lookup before either has answered', async () => {
    const h = await harness(true);
    const seenAtRelease: number[] = [];
    let started = 0;
    h.tg.onCall = (method) => {
      if (method !== 'getChatMember') return undefined;
      started += 1;
      return new Promise<void>((release) =>
        setImmediate(() => {
          seenAtRelease.push(started);
          release();
        }),
      );
    };

    const result = await h.app.delivery.deliver({
      audience: { kind: 'post', posterId: TG.amina.id, targetId: EXEC_TWO, rank: 'exec', sourceEndsAt: null },
      payload: { kind: 'text', text: 'Answer.' },
    });

    expect(result.state).toBe('complete');
    expect(seenAtRelease[0]).toBe(2);
  });

  it('sends no summary when the lookup of the asker standing in the origin fails, though their role grants the scope', async () => {
    const h = await createHarness({ register: { ...register, groups: [...register.groups, { key: 'de-infocom', chatId: INFOCOM, country: 'DE', kind: 'exec', branch: 'DE', team: 'infocom' }] } });
    await h.rawStore.insertRegisterPerson({ name: 'Amina', telegramId: TG.amina.id, source: 'card', now: h.now.value });
    await h.rawStore.replaceStructureRoles('DE', [{ name: 'Amina', branch: 'DE', team: 'infocom', role: 'Head of InfoCom', level: 'executive', toConfirm: false }], h.now.value, h.now.value);
    const summary: DeliveryRequest = {
      audience: { kind: 'summary', askerId: TG.amina.id, originId: GROUP_ID, targetIds: [INFOCOM], rank: 'exec' },
      payload: { kind: 'summary', text: 'Summary.' },
    };
    expect((await h.app.delivery.deliver(summary)).state).toBe('complete');
    h.tg.reset();
    h.tg.failNext('getChatMember', 500, 'Internal Server Error', GROUP_ID);

    const result = await h.app.delivery.deliver(summary);

    expect(result).toEqual({ state: 'refused', acknowledged: [], button: { state: 'undelivered' } });
    expect(attempts(h, 'sendMessage')).toBe(0);
  });
});
