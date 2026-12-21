import { afterEach, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import type { Raw } from '../helpers/answerPageWeb';
import { ask, post, signed, startChatServer, type Started } from '../helpers/chatWeb';
import { text } from '../helpers/fakeModel';
import { GROUP_ID, submitDetails, TG } from '../helpers/harness';
import type { MemoryStore } from '../helpers/memoryStore';

const MEMBERS = -1001000000400;
const PAGE_ID = 'Abcd1234Efgh5678Ijkl_-';
const DETAILS = '{"state":"details"}';
const REFUSED = '{"state":"not_available"}';

/** TG.amina is an exec, TG.stranger a plain member, TG.dilnoza has no tier. */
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
  members: { dailyRequests: 5, maxAnswerTokens: 400 },
};

let closeServer: (() => Promise<void>) | null = null;

afterEach(async () => {
  await closeServer?.();
  closeServer = null;
});

/** A web chat with the details form on where nobody submitted it. */
async function start(): Promise<Started & { store: MemoryStore }> {
  const started = await startChatServer({ register, pages: true, newcomers: true, statuses: [{ chatId: MEMBERS, userId: TG.stranger.id, status: 'member' }] });
  closeServer = started.close;
  return { ...started, store: started.h.rawStore as MemoryStore };
}

function expectNothingHappened({ h, store }: Awaited<ReturnType<typeof start>>): void {
  expect(h.model.requests).toHaveLength(0);
  expect([...store.chatMessages.values()]).toEqual([]);
  expect([...store.memberUsage.values()]).toEqual([]);
}

async function addPage(store: MemoryStore, now: Date, requiredTier: 'exec' | 'member', askerId: number): Promise<void> {
  await store.createAnswerPage({
    id: PAGE_ID,
    chatId: askerId,
    askerId,
    threadId: null,
    requiredTier,
    posted: false,
    question: 'Who is on the Bonn team?',
    markdown: 'Summary.',
    createdAt: now,
  });
}

const followUp = (port: number, initData: string): Promise<Raw> => post(port, 'send', { initData, text: 'and then?', clientId: 'followup-0001', pageId: PAGE_ID });

describe('web send before the details form', () => {
  it.each([
    ['an exec', TG.amina.id],
    ['a member', TG.stranger.id],
  ])('answers %s with 409 and stores, asks and counts nothing', async (_name, userId) => {
    const s = await start();
    s.h.model.script(text('should not be asked'));

    const res = await ask(s.port, signed(s.h, userId), 'how much is membership?');

    expect([res.status, res.body]).toEqual([409, DETAILS]);
    expectNothingHappened(s);
  });

  it('takes the same client id again once the form is saved', async () => {
    const s = await start();
    const initData = signed(s.h, TG.stranger.id);
    s.h.model.script(text('Twenty euros.'));
    expect((await ask(s.port, initData, 'how much?', 'client-retry-01')).status).toBe(409);
    await submitDetails(s.store, TG.stranger.id);

    const res = await ask(s.port, initData, 'how much?', 'client-retry-01');

    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ answer: { markdown: 'Twenty euros.' } });
    expect(s.h.model.requests).toHaveLength(1);
  });

  it('answers a person with no access 403, not 409', async () => {
    const s = await start();

    const res = await ask(s.port, signed(s.h, TG.dilnoza.id), 'hello?');

    expect([res.status, res.body]).toEqual([403, REFUSED]);
    expectNothingHappened(s);
  });

  it('answers a follow-up to a page above the asker’s rank 403, not 409', async () => {
    const s = await start();
    await addPage(s.store, s.h.now.value, 'exec', TG.stranger.id);

    const res = await followUp(s.port, signed(s.h, TG.stranger.id));

    expect([res.status, res.body]).toEqual([403, REFUSED]);
    expectNothingHappened(s);
  });

  it('answers a follow-up to an open page with 409 and stores and asks nothing', async () => {
    const s = await start();
    await addPage(s.store, s.h.now.value, 'exec', TG.amina.id);
    s.h.model.script(text('should not be asked'));

    const res = await followUp(s.port, signed(s.h, TG.amina.id));

    expect([res.status, res.body]).toEqual([409, DETAILS]);
    expectNothingHappened(s);
  });

  it('is a server error when the store cannot say', async () => {
    const s = await start();
    await submitDetails(s.store, TG.stranger.id);
    s.h.failStore('detailsStanding');
    s.h.model.script(text('should not be asked'));

    const res = await ask(s.port, signed(s.h, TG.stranger.id), 'how much?');

    expect(res.status).toBe(500);
    expectNothingHappened(s);
  });
});
