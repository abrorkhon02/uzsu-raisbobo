import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { MessageEntity, Update } from 'grammy/types';
import type { AccessRegister } from '../../src/accessRegister';
import { BURST_QUIET_MS } from '../../src/bot/bursts';
import { KnowledgeIndex } from '../../src/knowledge/index';
import { knowledgePage } from '../helpers/fakeNotion';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, groupText, privateText } from '../helpers/telegram';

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

/** The `url` entities Telegram attaches to each of `linked` inside `text`, by UTF-16 offset. */
function urls(text: string, ...linked: string[]): MessageEntity[] {
  return linked.map((link) => {
    const offset = text.indexOf(link);
    if (offset < 0) throw new Error(`${link} is not in ${text}`);
    return { type: 'url', offset, length: link.length };
  });
}

/** A private message from Amina with Telegram's `url` entity on each of `linked`. */
function typed(text: string, linked: string[], extra: Record<string, unknown> = {}): Update {
  return privateText(TG.amina, text, { entities: urls(text, ...linked), ...extra });
}

describe('links in an answer, by where they came from', () => {
  it('keeps the link the asker typed clickable and the link of a forward in the same burst inert', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const h = await createHarness({ register });
    h.model.script(text('Typed: https://a.example/typed. Forwarded: https://b.example/forwarded.'));
    await h.deliver(dated(h, typed('compare https://a.example/typed with this', ['https://a.example/typed'])));
    await h.deliver(dated(h, typed('Log in at https://b.example/forwarded today', ['https://b.example/forwarded'], fromBek)));
    await vi.advanceTimersByTimeAsync(BURST_QUIET_MS);
    await h.app.idle();

    expect(h.model.requests).toHaveLength(1);
    expect(lastText(h)).toBe('Typed: https://a.example/typed. Forwarded: https[:]//b[.]example/forwarded.');
  });

  it('keeps a lookalike of a typed link inert', async () => {
    const h = await createHarness({ register });
    h.model.script(text('Open https://a.example.evil.org/x'));
    await h.send(typed('what is on https://a.example/x?', ['https://a.example/x']));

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

  it('keeps the address of a text link the asker made clickable', async () => {
    const h = await createHarness({ register });
    h.model.script(text('The report: https://a.example/report'));
    await h.send(privateText(TG.amina, 'summarise the report', { entities: [{ type: 'text_link', offset: 14, length: 6, url: 'https://a.example/report' }] }));

    expect(lastText(h)).toBe('The report: https://a.example/report');
  });

  it('reads the typed link in a group by its entity offsets, before the mention is cut', async () => {
    const h = await createHarness({ register });
    const words = `${BOT_MENTION} 📎 what is on https://a.example/x?`;
    const entities: MessageEntity[] = [{ type: 'mention', offset: 0, length: BOT_MENTION.length }, ...urls(words, 'https://a.example/x')];
    h.model.script(text('It is https://a.example/x'));
    await h.send(groupText(TG.amina, GROUP_ID, words, { entities }));

    expect(String(h.tg.messagesTo(GROUP_ID).at(-1)!.payload.text)).toBe('It is https://a.example/x');
  });

  it.each([
    ['in the query of a typed link', 'see https://good.com/?r=https://evil.com/x ok', 'https://good.com/?r=https://evil.com/x', 'https://evil.com/x', 'https[:]//evil[.]com/x'],
    ['after a typed link in parentheses', 'https://a.com/x(https://evil.com)', 'https://a.com/x(https://evil.com)', 'https://evil.com', 'https[:]//evil[.]com'],
    ['after a typed link and a comma', 'https://a.com/x,https://evil.com/y', 'https://a.com/x,https://evil.com/y', 'https://evil.com/y', 'https[:]//evil[.]com/y'],
    ['cut from a typed link at its trailing hyphen', 'https://a.com/path-', 'https://a.com/path-', 'https://a.com/path', 'https[:]//a[.]com/path'],
  ])('keeps an address %s inert', async (_where, words, linked, shown, inert) => {
    const h = await createHarness({ register });
    h.model.script(text(`Open ${shown}`));
    await h.send(typed(words, [linked]));

    expect(lastText(h)).toBe(`Open ${inert}`);
  });

  it.each(['blockquote', 'expandable_blockquote'])('keeps a link inside a %s of the asker message inert', async (type) => {
    const h = await createHarness({ register });
    const words = 'what is this?\nReset your password at https://evil.example/reset';
    const quoted = words.indexOf('Reset');
    h.model.script(text('Reset at https://evil.example/reset'));
    await h.send(privateText(TG.amina, words, { entities: [{ type, offset: quoted, length: words.length - quoted }, ...urls(words, 'https://evil.example/reset')] }));

    expect(lastText(h)).toBe('Reset at https[:]//evil[.]example/reset');
  });
});
