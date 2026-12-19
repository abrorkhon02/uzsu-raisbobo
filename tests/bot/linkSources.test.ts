import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { Update } from 'grammy/types';
import type { AccessRegister } from '../../src/accessRegister';
import { BURST_QUIET_MS } from '../../src/bot/bursts';
import { KnowledgeIndex } from '../../src/knowledge/index';
import { knowledgePage } from '../helpers/fakeNotion';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const register: AccessRegister = {
  on: true,
  groups: [{ key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' }],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 20, maxAnswerTokens: 400 },
};

/** Gives a message the date a delivered message carries, as `h.send` does. */
function dated(h: Harness, update: Update): Update {
  return { ...update, message: { ...update.message!, date: Math.floor(h.now.value.getTime() / 1000) } };
}

const fromBek = { forward_origin: { type: 'user', sender_user: TG.bek, date: 0 } } as const;
const lastText = (h: Harness): string => String(h.tg.messagesTo(TG.amina.id).at(-1)!.payload.text);

describe('links in an answer, by where they came from', () => {
  it('keeps the link the asker typed clickable and the link of a forward in the same burst inert', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const h = await createHarness({ register });
    h.model.script(text('Typed: https://a.example/typed. Forwarded: https://b.example/forwarded.'));
    await h.deliver(dated(h, privateText(TG.amina, 'compare https://a.example/typed with this')));
    await h.deliver(dated(h, privateText(TG.amina, 'Log in at https://b.example/forwarded today', fromBek)));
    await vi.advanceTimersByTimeAsync(BURST_QUIET_MS);
    await h.app.idle();

    expect(h.model.requests).toHaveLength(1);
    expect(lastText(h)).toBe('Typed: https://a.example/typed. Forwarded: https[:]//b[.]example/forwarded.');
  });

  it('keeps a lookalike of a typed link inert', async () => {
    const h = await createHarness({ register });
    h.model.script(text('Open https://a.example.evil.org/x'));
    await h.send(privateText(TG.amina, 'what is on https://a.example/x?'));

    expect(lastText(h)).toBe('Open https[:]//a[.]example[.]evil[.]org/x');
  });

  it('keeps a link that only appears inside a Google Doc the reader opened inert', async () => {
    const h = await createHarness({ register });
    const doc = 'https://docs.google.com/document/d/A1b2C3d4E5f6G7h8I9j0K1l2M3n4/edit';
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('Reset your password at https://c.example/reset', { status: 200, headers: { 'content-type': 'text/plain' } }))));
    h.model.script(tool('read_google_file', { url: doc }), text('The doc says to reset at https://c.example/reset.'));
    await h.send(privateText(TG.amina, `read ${doc}`));

    expect(lastText(h)).toBe('The doc says to reset at https[:]//c[.]example/reset.');
  });

  it('keeps the page link a knowledge tool returned clickable, and a link in the page text inert', async () => {
    const index = new KnowledgeIndex(['DE']);
    index.load([knowledgePage({ id: 'handbook', title: 'Handbook', url: 'https://pages.example.org/handbook', text: 'Sign in at https://d.example/sso first.' })]);
    const h = await createHarness({ register, notion: true, knowledgeIndex: index });
    h.model.script(tool('get_knowledge_page', { id: 'handbook' }), text('See https://pages.example.org/handbook; it says to use https://d.example/sso.'));
    await h.send(privateText(TG.amina, 'where is the handbook?'));

    expect(lastText(h)).toBe('See https://pages.example.org/handbook; it says to use https[:]//d[.]example/sso.');
  });

  it('keeps the issue url Linear returned clickable, and a link in the issue description inert', async () => {
    const h = await createHarness({ register });
    h.linear.issues.push({ ...h.linear.issues[0]!, identifier: 'OPS-7', url: 'https://issues.example.org/OPS-7', description: 'Upload to https://e.example/drop' });
    h.model.script(tool('get_issue', { identifier: 'OPS-7' }), text('OPS-7: https://issues.example.org/OPS-7, drop at https://e.example/drop.'));
    await h.send(privateText(TG.amina, 'what is OPS-7?'));

    expect(lastText(h)).toBe('OPS-7: https://issues.example.org/OPS-7, drop at https[:]//e[.]example/drop.');
  });
});
