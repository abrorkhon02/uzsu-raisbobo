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

// A site's bare name opens the address the turn vouches for, so it shows which addresses that is: a name without one opens
// its front page, and one with an ending no country or site uses (.example) is no link.
describe('the address a bare site name opens in an answer, by where it came from', () => {
  it('opens the link the asker typed, and never the link of a forward in the same burst', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const h = await createHarness({ register });
    h.model.script(text('Typed: a.example. Forwarded: b.example.'));
    await h.deliver(dated(h, typed('compare https://a.example/typed with this', ['https://a.example/typed'])));
    await h.deliver(dated(h, typed('Log in at https://b.example/forwarded today', ['https://b.example/forwarded'], fromBek)));
    await vi.advanceTimersByTimeAsync(BURST_QUIET_MS);
    await h.app.idle();

    expect(h.model.requests).toHaveLength(1);
    expect(lastText(h)).toBe('Typed: <a href="https://a.example/typed">a.example</a>. Forwarded: b[.]example.');
  });

  it('opens a lookalike of a typed site as its own site', async () => {
    const h = await createHarness({ register });
    h.model.script(text('Open a.example.evil.org'));
    await h.send(typed('what is on https://a.example/x?', ['https://a.example/x']));

    expect(lastText(h)).toBe('Open <a href="https://a.example.evil.org/">a.example.evil.org</a>');
  });

  it('never opens a link that only appears inside a Google Doc the reader opened', async () => {
    const h = await createHarness({ register });
    const doc = 'https://docs.google.com/document/d/A1b2C3d4E5f6G7h8I9j0K1l2M3n4/edit';
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('Reset your password at https://c.example/reset', { status: 200, headers: { 'content-type': 'text/plain' } }))));
    h.model.script(tool('read_google_file', { url: doc }), text('The doc says to reset at c.example.'));
    await h.send(privateText(TG.amina, `read ${doc}`));

    expect(lastText(h)).toBe('The doc says to reset at c[.]example.');
  });

  it('opens the page link a knowledge tool returned, and never a link in the page text', async () => {
    const index = new KnowledgeIndex(['DE']);
    index.load([knowledgePage({ id: 'handbook', title: 'Handbook', url: 'https://pages.example.org/handbook', text: 'Sign in at https://d.example/sso first.' })]);
    const h = await createHarness({ register, notion: true, knowledgeIndex: index });
    h.model.script(tool('get_knowledge_page', { id: 'handbook' }), text('See pages.example.org; it says to use d.example.'));
    await h.send(privateText(TG.amina, 'where is the handbook?'));

    expect(lastText(h)).toBe('See <a href="https://pages.example.org/handbook">pages.example.org</a>; it says to use d[.]example.');
  });

  it('opens the issue url Linear returned, and never a link in the issue description', async () => {
    const h = await createHarness({ register });
    h.linear.issues.push({ ...h.linear.issues[0]!, identifier: 'OPS-7', url: 'https://issues.example.org/OPS-7', description: 'Upload to https://e.example/drop' });
    h.model.script(tool('get_issue', { identifier: 'OPS-7' }), text('OPS-7: issues.example.org, drop at e.example.'));
    await h.send(privateText(TG.amina, 'what is OPS-7?'));

    expect(lastText(h)).toBe('OPS-7: <a href="https://issues.example.org/OPS-7">issues.example.org</a>, drop at e[.]example.');
  });

  it('opens the address of a text link the asker made', async () => {
    const h = await createHarness({ register });
    h.model.script(text('The report: a.example'));
    await h.send(privateText(TG.amina, 'summarise the report', { entities: [{ type: 'text_link', offset: 14, length: 6, url: 'https://a.example/report' }] }));

    expect(lastText(h)).toBe('The report: <a href="https://a.example/report">a.example</a>');
  });

  it('reads the typed link in a group by its entity offsets, before the mention is cut', async () => {
    const h = await createHarness({ register });
    const words = `${BOT_MENTION} 📎 what is on https://a.example/x?`;
    const entities: MessageEntity[] = [{ type: 'mention', offset: 0, length: BOT_MENTION.length }, ...urls(words, 'https://a.example/x')];
    h.model.script(text('It is a.example'));
    await h.send(groupText(TG.amina, GROUP_ID, words, { entities }));

    expect(String(h.tg.messagesTo(GROUP_ID).at(-1)!.payload.text)).toBe('It is <a href="https://a.example/x">a.example</a>');
  });

  it.each([
    ['in the query of a typed link', 'see https://good.com/?r=https://evil.com/x ok', 'https://good.com/?r=https://evil.com/x', 'evil.com', 'https://evil.com/'],
    ['after a typed link in parentheses', 'https://a.com/x(https://evil.com/y)', 'https://a.com/x(https://evil.com/y)', 'evil.com', 'https://evil.com/'],
    ['after a typed link and a comma', 'https://a.com/x,https://evil.com/y', 'https://a.com/x,https://evil.com/y', 'evil.com', 'https://evil.com/'],
    ['without the trailing hyphen of a typed link', 'https://a.com/path-', 'https://a.com/path-', 'a.com', 'https://a.com/path-'],
  ])('vouches for the whole typed link and never for an address %s', async (_where, words, linked, shown, opened) => {
    const h = await createHarness({ register });
    h.model.script(text(`Open ${shown}`));
    await h.send(typed(words, [linked]));

    expect(lastText(h)).toBe(`Open <a href="${opened}">${shown}</a>`);
  });

  it.each(['blockquote', 'expandable_blockquote'])('never opens a link inside a %s of the asker message', async (type) => {
    const h = await createHarness({ register });
    const words = 'what is this?\nReset your password at https://evil.example/reset';
    const quoted = words.indexOf('Reset');
    h.model.script(text('Reset at evil.example'));
    await h.send(privateText(TG.amina, words, { entities: [{ type, offset: quoted, length: words.length - quoted }, ...urls(words, 'https://evil.example/reset')] }));

    expect(lastText(h)).toBe('Reset at evil[.]example');
  });
});
