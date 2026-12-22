import { describe, expect, it, vi } from 'vitest';
import {
  answerTree,
  backToChat,
  takeFromChat,
  FOLLOWUP_KEY,
  FROM_CHAT_KEY,
  followUpEntry,
  formatDate,
  mount,
  parse,
  submitFollowUp,
  type MountDocument,
  type MountElement,
  type MountNode,
  type PageNode,
} from '../../site/answer-page/page.js';

/** The heading of a card as the page builds it, without an emoji. */
const head = (title: string): PageNode => ({
  tag: 'div',
  attrs: { class: 'ch' },
  children: [{ tag: 'div', attrs: { class: 'ch-t' }, children: [{ tag: 'h2', children: [title] }] }],
});

const card = (title: string, ...body: PageNode[]): PageNode => ({ tag: 'section', attrs: { class: 'card' }, children: [head(title), ...body] });

describe('answer page parse: untrusted text', () => {
  it('keeps a script tag and an onerror attribute as plain text', () => {
    const tree = parse('## Intro\n\nHello <script>alert(1)</script> and <img src=x onerror="alert(1)"> end');
    expect(tree).toEqual([card('Intro', { tag: 'p', children: ['Hello <script>alert(1)</script> and <img src=x onerror="alert(1)"> end'] })]);
  });

  it('keeps a javascript:, a data: and a user-name link as plain text', () => {
    const text = 'A [click](javascript:alert(1)), [data](data://text/html,hi) and [user](https://user:password@example.com/x) end';
    expect(parse(`## Links\n\n${text}`)).toEqual([card('Links', { tag: 'p', children: [text] })]);
  });

  it('makes an http link into an anchor with rel noopener noreferrer', () => {
    const tree = parse('## Links\n\nA [plain](http://example.com/x) end');
    expect(tree).toEqual([
      card('Links', { tag: 'p', children: ['A ', { tag: 'a', attrs: { href: 'http://example.com/x', rel: 'noopener noreferrer' }, children: ['plain'] }, ' end'] }),
    ]);
  });

  it('keeps a link with a control character in its address as plain text', () => {
    const tree = parse('## Links\n\n[a](https://example.com/\u0001x) end');
    expect(tree).toEqual([card('Links', { tag: 'p', children: ['[a](https://example.com/\u0001x) end'] })]);
  });

  it('makes an https link and a bare https address into anchors with rel noopener noreferrer', () => {
    const tree = parse('## Link\n\n[Docs](https://example.com/x) and https://a.org/p');
    expect(tree).toEqual([
      card('Link', {
        tag: 'p',
        children: [
          { tag: 'a', attrs: { href: 'https://example.com/x', rel: 'noopener noreferrer' }, children: ['Docs'] },
          ' and ',
          { tag: 'a', attrs: { href: 'https://a.org/p', rel: 'noopener noreferrer' }, children: ['https://a.org/p'] },
        ],
      }),
    ]);
  });

  it('does not parse inline Markdown inside a code fence', () => {
    const tree = parse('## Code\n\n```\n**not bold** [x](https://e.com)\n```');
    expect(tree).toEqual([card('Code', { tag: 'pre', attrs: { tabindex: '0' }, children: [{ tag: 'code', children: ['**not bold** [x](https://e.com)'] }] })]);
  });
});

describe('answer page parse: structure', () => {
  it('nests a list by indentation', () => {
    const tree = parse('## L\n\n- a\n  - b\n    - c\n- d');
    expect(tree).toEqual([
      card('L', {
        tag: 'ul',
        children: [
          { tag: 'li', children: ['a', { tag: 'ul', children: [{ tag: 'li', children: ['b', { tag: 'ul', children: [{ tag: 'li', children: ['c'] }] }] }] }] },
          { tag: 'li', children: ['d'] },
        ],
      }),
    ]);
  });

  it('flattens list items deeper than six levels into the sixth list', () => {
    const lines = Array.from({ length: 9 }, (_, level) => `${'  '.repeat(level)}- l${level}`).join('\n');
    const sixth: PageNode = { tag: 'ul', children: ['l5', 'l6', 'l7', 'l8'].map((text) => ({ tag: 'li', children: [text] })) };
    const levels = ['l0', 'l1', 'l2', 'l3', 'l4'];
    const nested = levels.reduceRight<PageNode>((inner, text) => ({ tag: 'ul', children: [{ tag: 'li', children: [text, inner] }] }), sixth);
    expect(parse(`## D\n\n${lines}`)).toEqual([card('D', nested)]);
  });

  it('turns a table into a scrollable block with column headers, row headers and data labels', () => {
    const tree = parse('## T\n\n| Name | Role |\n| --- | --- |\n| Odil | Lead |');
    expect(tree).toEqual([
      card('T', {
        tag: 'div',
        attrs: { class: 'tbl', tabindex: '0' },
        children: [
          {
            tag: 'table',
            children: [
              {
                tag: 'thead',
                children: [
                  {
                    tag: 'tr',
                    children: [
                      { tag: 'th', attrs: { scope: 'col' }, children: ['Name'] },
                      { tag: 'th', attrs: { scope: 'col' }, children: ['Role'] },
                    ],
                  },
                ],
              },
              {
                tag: 'tbody',
                children: [
                  {
                    tag: 'tr',
                    children: [
                      { tag: 'th', attrs: { scope: 'row' }, children: ['Odil'] },
                      { tag: 'td', attrs: { 'data-l': 'Role' }, children: ['Lead'] },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      }),
    ]);
  });

  it('starts a card at a bold-only paragraph and keeps an h3 inside the card', () => {
    const tree = parse('## H\n\nBody\n\n### Sub\n\ntext\n\n**Next:**\n\nmore');
    expect(tree).toEqual([
      card('H', { tag: 'p', children: ['Body'] }, { tag: 'h3', children: ['Sub'] }, { tag: 'p', children: ['text'] }),
      card('Next', { tag: 'p', children: ['more'] }),
    ]);
  });

  it('puts text before the first card in a lead section with the Rais byline', () => {
    const tree = parse('Lead text\n\n## Next\n\nmore');
    expect(tree).toEqual([
      {
        tag: 'section',
        attrs: { class: 'rais' },
        children: [
          {
            tag: 'div',
            attrs: { class: 'who' },
            children: [{ tag: 'img', attrs: { class: 'av', src: '/a/assets/rais.png', alt: '', width: '28', height: '28' } }, { tag: 'b', children: ['Rais'] }],
          },
          { tag: 'p', attrs: { class: 'lead' }, children: ['Lead text'] },
        ],
      },
      card('Next', { tag: 'p', children: ['more'] }),
    ]);
  });

  it('has no lead section when a card comes first', () => {
    expect(parse('## Only\n\ntext')).toEqual([card('Only', { tag: 'p', children: ['text'] })]);
  });

  it('tints a card by its leading emoji and leaves other emoji untinted', () => {
    const classOf = (markdown: string): string => {
      const first = parse(markdown)[0];
      if (typeof first === 'string' || first === undefined) throw new Error('no card');
      return first.attrs?.class ?? '';
    };
    expect(classOf('## ⚠️ Careful\n\ntext')).toBe('card warn tint');
    expect(classOf('## ✨ Nice\n\ntext')).toBe('card hi tint');
    expect(classOf('## 💡 Idea\n\ntext')).toBe('card tip tint');
    expect(classOf('## 🚀 Launch\n\ntext')).toBe('card');
  });
});

describe('formatDate', () => {
  it('formats in the given time zone: late evening UTC is the next day in Tashkent', () => {
    const iso = '2026-12-21T23:30:00Z';
    expect(formatDate(iso, 'en-GB', 'UTC', false)).toBe('21 Dec 2026');
    expect(formatDate(iso, 'en-GB', 'Asia/Tashkent', false)).toBe('22 Dec 2026');
  });

  it('adds the time of day only when asked', () => {
    expect(formatDate('2026-12-21T23:30:00Z', 'en-GB', 'Asia/Tashkent', true)).toBe('22 Dec 2026, 04:30');
  });

  it('is empty for an invalid date', () => {
    expect(formatDate('not a date', 'en-GB', 'UTC', true)).toBe('');
  });
});

/** A recording stand-in for a DOM document; dump() prints what was built. */
interface Fake extends MountElement {
  label: string;
  attrs: Array<[string, string]>;
  kids: Fake[];
}

function fakeDocument(): MountDocument {
  const make = (label: string): Fake => {
    const node: Fake = {
      label,
      attrs: [],
      kids: [],
      setAttribute: (name, value) => void node.attrs.push([name, value]),
      appendChild: (child) => {
        node.kids.push(child as Fake);
        return child;
      },
    };
    return node;
  };
  return {
    createElement: (tag) => make(tag),
    createElementNS: (namespace, tag) => make(`${namespace}#${tag}`),
    createTextNode: (text) => make(`text:${JSON.stringify(text)}`),
  };
}

function dump(node: MountNode): string {
  const { label, attrs, kids } = node as Fake;
  if (label.startsWith('text:')) return label.slice(5);
  const own = attrs.map(([name, value]) => ` ${name}=${JSON.stringify(value)}`).join('');
  return `<${label}${own}>${kids.map(dump).join('')}</${label}>`;
}

describe('mount', () => {
  it('builds elements, svg elements and text nodes with the document create calls', () => {
    const tree: PageNode = {
      tag: 'p',
      attrs: { class: 'x' },
      children: [
        'a <b>',
        { tag: 'a', attrs: { href: 'https://uzsu.notion.site/x', rel: 'noopener noreferrer' }, children: ['Docs'] },
        { tag: 'a', attrs: { href: 'https://example.com', rel: 'noopener noreferrer' }, children: ['Out'] },
        { tag: 'svg', attrs: { viewBox: '0 0 24 24' }, children: [{ tag: 'path', attrs: { d: 'M0 0' } }] },
      ],
    };
    expect(dump(mount(fakeDocument(), tree))).toBe(
      '<p class="x">"a <b>"<a rel="noopener noreferrer" href="https://uzsu.notion.site/x">"Docs"</a>' +
        '<a rel="noopener noreferrer" role="link" tabindex="0" data-url="https://example.com">"Out"</a>' +
        '<http://www.w3.org/2000/svg#svg viewBox="0 0 24 24"><http://www.w3.org/2000/svg#path d="M0 0"></http://www.w3.org/2000/svg#path></http://www.w3.org/2000/svg#svg></p>',
    );
  });

  it('throws on a script tag', () => {
    expect(() => mount(fakeDocument(), { tag: 'script', children: ['alert(1)'] })).toThrow('mount: tag not allowed: script');
  });

  it('throws on an event handler attribute', () => {
    expect(() => mount(fakeDocument(), { tag: 'p', attrs: { onclick: 'alert(1)' }, children: [] })).toThrow('mount: attribute not allowed: onclick');
  });

  it.each(['javascript:alert(1)', 'javascript://example.com/%0aalert(1)', 'data://text/html,hi', 'ftp://example.com/x', 'https://user@example.com/x', '//example.com/x'])(
    'throws on the href %s, which is not a web address',
    (href) => {
      expect(() => mount(fakeDocument(), { tag: 'a', attrs: { href }, children: ['x'] })).toThrow('mount: href must be a web address');
    },
  );

  it('throws on a data-url that is not a web address', () => {
    expect(() => mount(fakeDocument(), { tag: 'a', attrs: { 'data-url': 'javascript:alert(1)' }, children: ['x'] })).toThrow('mount: data-url must be a web address');
  });
});

describe('answer page footer and follow-up', () => {
  const PAGE_ID = 'Abcd1234Efgh5678Ijkl_-';

  it('lists the sources under the text by the label the server made, and only web addresses', () => {
    const sources = [
      { title: 'Member guide', url: 'https://uzsu.notion.site/page-open' },
      { title: 'yr.no: Weather', url: 'https://www.yr.no/en' },
      { title: 'Plain', url: 'http://plain.example/x' },
      { title: 'Script', url: 'javascript:alert(1)' },
      { title: 'Data', url: 'data://text/html,hi' },
      { title: 'Login', url: 'https://user:password@example.com/x' },
    ];
    const tree = answerTree({ question: 'Q', createdAt: '2026-12-21T10:00:00Z', removeAt: 'x', markdown: 'Body', sources }, 'en-GB', 'UTC');
    expect(tree.at(-1)).toEqual({
      tag: 'div',
      attrs: { class: 'src' },
      children: [
        { tag: 'a', attrs: { href: 'https://uzsu.notion.site/page-open', rel: 'noopener noreferrer' }, children: ['Member guide'] },
        { tag: 'a', attrs: { href: 'https://www.yr.no/en', rel: 'noopener noreferrer' }, children: ['yr.no: Weather'] },
        { tag: 'a', attrs: { href: 'http://plain.example/x', rel: 'noopener noreferrer' }, children: ['Plain'] },
      ],
    });
  });

  it('reads Kept until with the keep date under the answer', () => {
    const tree = answerTree({ question: 'Q', createdAt: '2026-12-21T10:00:00Z', removeAt: '2027-01-20T10:00:00Z', markdown: 'Body' }, 'en-GB', 'UTC');

    const html = tree.map((node) => dump(mount(fakeDocument(), node))).join('');

    expect(html).toContain('<p class="gone"><http://www.w3.org/2000/svg#svg');
    expect(html).toContain('"Kept until "<time datetime="2027-01-20T10:00:00Z">"20 Jan 2027, 10:00"</time>');
    expect(html).not.toContain('Removed on');
  });

  it('takes the mark for this page on arrival and clears it, so a later visit does not inherit it', () => {
    const items = new Map<string, string>([[FROM_CHAT_KEY, PAGE_ID]]);
    const storage = { getItem: (key: string) => items.get(key) ?? null, removeItem: (key: string) => void items.delete(key) };

    expect(takeFromChat(storage, PAGE_ID)).toBe(true);
    expect(items.has(FROM_CHAT_KEY)).toBe(false);
    expect(takeFromChat(storage, PAGE_ID)).toBe(false);
  });

  it('takes no mark that names another page, clearing it, and none when storage refuses', () => {
    const items = new Map<string, string>([[FROM_CHAT_KEY, 'Zyxw9876Vuts5432Rqpo_-']]);
    const storage = { getItem: (key: string) => items.get(key) ?? null, removeItem: (key: string) => void items.delete(key) };
    const refusing = {
      getItem: () => {
        throw new Error('denied');
      },
      removeItem: () => undefined,
    };

    expect(takeFromChat(storage, PAGE_ID)).toBe(false);
    expect(items.has(FROM_CHAT_KEY)).toBe(false);
    expect(takeFromChat(refusing, PAGE_ID)).toBe(false);
    expect(takeFromChat(undefined, PAGE_ID)).toBe(false);
  });

  it('goes back through history for a visit the chat opened and replaces with /app and the launch hash otherwise', () => {
    const calls: string[] = [];
    const go = (fromChat: boolean) =>
      backToChat({ fromChat, hash: '#tgWebAppData=x', back: () => void calls.push('back'), replace: (url: string) => void calls.push(`replace:${url}`) });

    go(true);
    go(false);

    expect(calls).toEqual(['back', 'replace:/app#tgWebAppData=x']);
  });

  it('trims a follow-up and takes 1 to 4000 characters for a real page id', () => {
    expect(followUpEntry(PAGE_ID, '  why?  ')).toEqual({ pageId: PAGE_ID, text: 'why?' });
    expect(followUpEntry(PAGE_ID, 'a')).toEqual({ pageId: PAGE_ID, text: 'a' });
    expect(followUpEntry(PAGE_ID, 'a'.repeat(4000))).toEqual({ pageId: PAGE_ID, text: 'a'.repeat(4000) });
    expect(followUpEntry(PAGE_ID, '')).toBeNull();
    expect(followUpEntry(PAGE_ID, '   ')).toBeNull();
    expect(followUpEntry(PAGE_ID, 'a'.repeat(4001))).toBeNull();
    expect(followUpEntry('short', 'why?')).toBeNull();
    expect(followUpEntry('a'.repeat(23), 'why?')).toBeNull();
  });

  it('stores the follow-up and opens the chat with the launch hash from the shared submit', () => {
    const items = new Map<string, string>();
    const storage = { setItem: (key: string, value: string) => void items.set(key, value) };
    const assigned: string[] = [];

    const sent = submitFollowUp(storage, PAGE_ID, '  why?  ', '#tgWebAppData=x', (url) => void assigned.push(url));

    expect(sent).toBe('sent');
    expect(items.get(FOLLOWUP_KEY)).toBe(JSON.stringify({ pageId: PAGE_ID, text: 'why?' }));
    expect(assigned).toEqual(['/app#tgWebAppData=x']);
  });

  it('stays on the page without opening the chat when the follow-up is empty', () => {
    const items = new Map<string, string>();
    const storage = { setItem: (key: string, value: string) => void items.set(key, value) };
    const assigned: string[] = [];

    const sent = submitFollowUp(storage, PAGE_ID, '   ', '#tgWebAppData=x', (url) => void assigned.push(url));

    expect(sent).toBe('empty');
    expect(items.size).toBe(0);
    expect(assigned).toEqual([]);
  });

  it('stays on the page and reports the follow-up as refused when storage refuses it', () => {
    const assigned: string[] = [];

    const sent = submitFollowUp({ setItem: () => { throw new Error('quota'); } }, PAGE_ID, 'why?', '#tgWebAppData=x', (url) => void assigned.push(url));

    expect(sent).toBe('refused');
    expect(assigned).toEqual([]);
  });

  it('stays on the page and reports the follow-up as refused when storage is absent', () => {
    const assigned: string[] = [];

    const sent = submitFollowUp(undefined, PAGE_ID, 'why?', '#tgWebAppData=x', (url) => void assigned.push(url));

    expect(sent).toBe('refused');
    expect(assigned).toEqual([]);
  });

  it('replaces the location with the chat and the launch hash by default on submit', () => {
    const items = new Map<string, string>();
    const storage = { setItem: (key: string, value: string) => void items.set(key, value) };
    const replaced: string[] = [];
    vi.stubGlobal('location', { replace: (url: string) => void replaced.push(url) });

    try {
      const sent = submitFollowUp(storage, PAGE_ID, '  why?  ', '#tgWebAppData=x');

      expect(sent).toBe('sent');
      expect(replaced).toEqual(['/app#tgWebAppData=x']);
      expect(items.get('rais.followup')).toBe(JSON.stringify({ pageId: PAGE_ID, text: 'why?' }));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
