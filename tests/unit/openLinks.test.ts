import { describe, expect, it } from 'vitest';
import { toTelegramHtml } from '../../src/format/html';
import { filterLinks, filterMarkdownLinks, filterPlainLinks, holdsLink, unaskedPolicy, type LinkPolicy } from '../../src/format/links';
import { summaryMessage } from '../../src/mail/summarise';

// The link rule of an answer to a person: every http or https address is a link. Each case is the model's own text and
// what stands for it in Telegram (HTML) and in the Mini App (markdown).

const telegram = { chatIds: [-1001000000100], usernames: ['rais_test_bot'], invites: [] };
const answer: LinkPolicy = { telegram, asker: '', open: true };
const inTelegram = (text: string): string => filterLinks(toTelegramHtml(text), answer);
const inApp = (text: string): string => filterMarkdownLinks(text, answer);

const SHOP = 'https://geizhals.de/orthomol-natal-tabletten-kapseln-a1117116.html';
const anchor = (url: string, label = url): string => `<a href="${url}">${label}</a>`;

/** What was written, the text, its Telegram form, its Mini App form. */
type Case = [what: string, text: string, telegram: string, app: string];

// Telegram links an address written with its scheme by itself, so it stands there without a tag.
const LINKED: Case[] = [
  ['an https address', 'See https://example.org/a now', 'See https://example.org/a now', 'See [example.org](https://example.org/a) now'],
  ['an http address', 'See http://example.org/a now', 'See http://example.org/a now', 'See [example.org](http://example.org/a) now'],
  ['a bare site', 'See example.org now', `See ${anchor('https://example.org/', 'example.org')} now`, 'See [example.org](https://example.org/) now'],
  ['a bare site with a path', 'See b-shop.de/x?id=2 now', `See ${anchor('https://b-shop.de/x?id=2', 'b-shop.de/x?id=2')} now`, 'See [b-shop.de/x?id=2](https://b-shop.de/x?id=2) now'],
  ['a path, a query and a fragment', 'https://example.org/a/b?x=1&y=2#z', 'https://example.org/a/b?x=1&amp;y=2#z', '[example.org](https://example.org/a/b?x=1&y=2#z)'],
  ['a shop address in brackets before a colon', `Shop (${SHOP}): 20 €`, `Shop (${SHOP}): 20 €`, `Shop ([geizhals.de](${SHOP})): 20 €`],
  ['two addresses with a comma and a space', 'https://a.example/1, https://b.example/2', 'https://a.example/1, https://b.example/2', '[a.example](https://a.example/1), [b.example](https://b.example/2)'],
  ['two addresses with only a comma', 'https://a.example/1,https://b.example/2', `${anchor('https://a.example/1')},https://b.example/2`, '[a.example](https://a.example/1),[b.example](https://b.example/2)'],
  ['punctuation that ends a sentence', 'Really https://example.org/a?!', 'Really https://example.org/a?!', 'Really [example.org](https://example.org/a)?!'],
  ['a closing dot', 'See https://example.org/a.', 'See https://example.org/a.', 'See [example.org](https://example.org/a).'],
  ['a pair of parentheses in the path', '(https://example.org/a_(b))', '(https://example.org/a_(b))', '([example.org](https://example.org/a_%28b%29))'],
  ['a table cell', '| Shop | Link |\n|---|---|\n| A | https://a.example/1 |', '• Shop · Link\n• A · https://a.example/1', '| Shop | Link |\n|---|---|\n| A | [a.example](https://a.example/1) |'],
];

const IN_CODE: Case[] = [
  ['a code span', 'Run `curl https://example.org/a.html`.', 'Run <code>curl https://example.org/a.html</code>.', 'Run `curl https://example.org/a.html`.'],
  ['a bare host in a code span', 'Run `ping b-shop.de` now', 'Run <code>ping b-shop.de</code> now', 'Run `ping b-shop.de` now'],
  ['a code span with text right after it', 'Die `b-shop.de`-Seite', 'Die <code>b-shop.de</code>-Seite', 'Die `b-shop.de`-Seite'],
  ['a code block', '```\ncurl https://example.org/a\npython main.py\n```', '<pre>curl https://example.org/a\npython main.py</pre>', '```\ncurl https://example.org/a\npython main.py\n```'],
  ['an address with a password in code', '`https://user:password@example.org/a`', '<code>https://user:password@example.org/a</code>', '`https://user:password@example.org/a`'],
];

const REFUSED: Case[] = [
  ['a user name and password', 'https://user:password@example.org/a', 'https[:]//user[:]password[@]example[.]org/a', 'https[:]//user[:]password[@]example[.]org/a'],
  ['a user name and password behind a label', '[form](https://user:password@example.org/a)', 'form (https[:]//user[:]password[@]example[.]org/a)', 'form'],
  ['javascript:', '[form](javascript:alert%281%29)', '[form](javascript:alert%281%29)', 'form'],
  ['data:', '[form](data:text/html,hi)', '[form](data:text/html,hi)', 'form'],
  ['tg:', 'tg://resolve?domain=other', 'tg[:]//resolve?domain=other', 'tg[:]//resolve?domain=other'],
  ['tg: behind a label', '[form](tg://resolve?domain=other)', '[form](tg[:]//resolve?domain=other)', 'form'],
  ['a t.me address of another chat', 'https://t.me/otherchat', 'https[:]//t[.]me/otherchat', 'https[:]//t[.]me/otherchat'],
  ['a bare t.me address of another chat', 't.me/otherchat', 't[.]me/otherchat', 't[.]me/otherchat'],
  ['a t.me address of another chat behind a label', '[chat](https://t.me/otherchat)', 'chat (https[:]//t[.]me/otherchat)', 'chat'],
  ['a backslash', 'https://example.org\\@evil.example/a', 'https[:]//example[.]org\\[@]evil[.]example/a', 'https[:]//example[.]org\\[@]evil[.]example/a'],
  ['a backslash behind a label', '[form](https://example.org\\@evil.example/a)', 'form (https[:]//example[.]org\\[@]evil[.]example/a)', 'form'],
];

/** A Cyrillic letter in place of the first a. */
const MIXED = 'https://\u0430pple.com/a';

const REWRITTEN: Case[] = [
  ['a host with a letter of another script in its xn-- form', `See ${MIXED} now`, 'See https://xn--pple-43d.com/a now', 'See [xn--pple-43d.com](https://xn--pple-43d.com/a) now'],
  ['a host with an umlaut in its xn-- form', 'https://b\u00fccher.example/a', 'https://xn--bcher-kva.example/a', '[xn--bcher-kva.example](https://xn--bcher-kva.example/a)'],
  ['an address without the control and invisible characters in it', 'https://exam\u0001p\u200ble.org/a', 'https://example.org/a', '[example.org](https://example.org/a)'],
  ['the address in place of a label that names another site', '[linear.app](https://evil.example/a)', anchor('https://evil.example/a'), '[evil.example](https://evil.example/a)'],
  ['the address after the label of an unknown site in Telegram', '[the form](https://shop.example/a)', `${anchor('https://shop.example/a', 'the form')} (${anchor('https://shop.example/a')})`, '[the form](https://shop.example/a)'],
  ['a known site under its label alone', '[the board](https://linear.app/x)', anchor('https://linear.app/x', 'the board'), '[the board](https://linear.app/x)'],
  ['the address of a Google redirect after its label', '[the page](https://www.google.com/url?q=x)', `${anchor('https://www.google.com/url?q=x', 'the page')} (${anchor('https://www.google.com/url?q=x')})`, '[the page](https://www.google.com/url?q=x)'],
];

const NO_ADDRESS: Case[] = [
  ['README.md', 'Edit README.md today', 'Edit README[.]md today', 'Edit README[.]md today'],
  ['main.py', 'Run main.py today', 'Run main[.]py today', 'Run main[.]py today'],
  ['a missing space after a dot', 'It is done.Then rest', 'It is done[.]Then rest', 'It is done[.]Then rest'],
];

describe('a web address in an answer', () => {
  it.each(LINKED)('is a link in Telegram and in the app: %s', (_what, text, html, markdown) => {
    expect(inTelegram(text)).toBe(html);
    expect(inApp(text)).toBe(markdown);
  });

  it.each(IN_CODE)('stands exactly as written and is no link in %s', (_what, text, html, markdown) => {
    expect(inTelegram(text)).toBe(html);
    expect(inApp(text)).toBe(markdown);
  });

  it.each(REFUSED)('is no link with %s', (_what, text, html, markdown) => {
    expect(inTelegram(text)).toBe(html);
    expect(inApp(text)).toBe(markdown);
  });

  it.each(REWRITTEN)('shows %s', (_what, text, html, markdown) => {
    expect(inTelegram(text)).toBe(html);
    expect(inApp(text)).toBe(markdown);
  });

  it.each(NO_ADDRESS)('is not read into %s', (_what, text, html, markdown) => {
    expect(inTelegram(text)).toBe(html);
    expect(inApp(text)).toBe(markdown);
  });

  it.each([...LINKED, ...IN_CODE, ...REWRITTEN])('is not changed by a second pass: %s', (_what, _text, html, markdown) => {
    expect(filterLinks(html, answer)).toBe(html);
    expect(filterMarkdownLinks(markdown, answer)).toBe(markdown);
  });

  it('is written out in one answer the same way in both places', () => {
    const text = `Two shops: [the cheap one](${SHOP}) and b-shop.de/x. Test with \`curl https://b-shop.de/x\`, never https://user:password@b-shop.de.`;

    expect(inTelegram(text)).toBe(
      `Two shops: ${anchor(SHOP, 'the cheap one')} (${anchor(SHOP)}) and ${anchor('https://b-shop.de/x', 'b-shop.de/x')}. Test with <code>curl https://b-shop.de/x</code>, never https[:]//user[:]password[@]b-shop[.]de.`,
    );
    expect(inApp(text)).toBe(
      `Two shops: [the cheap one](${SHOP}) and [b-shop.de/x](https://b-shop.de/x). Test with \`curl https://b-shop.de/x\`, never https[:]//user[:]password[@]b-shop[.]de.`,
    );
  });
});

const range = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, i) => String.fromCodePoint(from + i));
// U+2028 to U+202E are line and direction marks, which are taken out of a text before it is judged.
const GENERAL_PUNCTUATION = [...range(0x2010, 0x2027), ...range(0x2030, 0x205e)];
/** Where Telegram surely ends an address too, so it needs no tag: the character and its form in Telegram HTML. */
const SURE_ENDS: Array<[separator: string, html: string]> = [[' ', ' '], ['\n', '\n'], ['\u00A0', '\u00A0'], ['\u202F', '\u202F'], ['<', '&lt;'], ['>', '&gt;'], ['"', '"'], ['«', '«'], ['»', '»']];

describe('what stands right after an address in an answer', () => {
  // Each tail with its form when it stands alone, the same in Telegram and in the Mini App.
  const TAILS: Array<[tail: string, alone: string]> = [
    ['@victim', '@\u200Dvictim'],
    ['t.me/evilchat', 't[.]me/evilchat'],
    ['tg://resolve?domain=x', 'tg[:]//resolve?domain=x'],
    ['user:pw@evil.example/x', 'user[:]pw[@]evil[.]example/x'],
    ['javascript:alert(1)', 'javascript:alert(1)'],
  ];

  it.each(TAILS)('comes out as it does alone: %s', (tail, alone) => {
    expect([inTelegram(tail), inApp(tail)]).toEqual([alone, alone]);

    for (const separator of [...GENERAL_PUNCTUATION, ',', ';', '|']) {
      expect(inTelegram(`https://shop.de/a${separator}${tail}`)).toBe(`<a href="https://shop.de/a">https://shop.de/a</a>${separator}${alone}`);
      expect(inApp(`https://shop.de/a${separator}${tail}`)).toBe(`[shop.de](https://shop.de/a)${separator}${alone}`);
    }
    for (const [separator, html] of SURE_ENDS) {
      expect(inTelegram(`https://shop.de/a${separator}${tail}`)).toBe(`https://shop.de/a${html}${alone}`);
      expect(inApp(`https://shop.de/a${separator}${tail}`)).toBe(`[shop.de](https://shop.de/a)${separator}${alone}`);
    }
  });

  // Plain text shows `javascript:` raw in any case, so that tail proves nothing here.
  it.each(TAILS.filter(([tail]) => !tail.startsWith('javascript:')))('comes out as it does alone in the plain text of an answer: %s', (tail, alone) => {
    for (const separator of [...GENERAL_PUNCTUATION, ',', ';']) {
      expect(filterPlainLinks(`https://shop.de/a${separator}${tail}`, answer)).toBe(`https://shop.de/a${separator}${alone}`);
    }
  });

  it.each(TAILS)('comes out as it does alone after a trusted address in a text nobody asked for: %s', (tail, alone) => {
    for (const separator of GENERAL_PUNCTUATION) {
      expect(filterLinks(toTelegramHtml(`https://linear.app/a${separator}${tail}`), unaskedPolicy(telegram))).toBe(`https://linear.app/a${separator}${alone}`);
      expect(filterMarkdownLinks(`https://linear.app/a${separator}${tail}`, unaskedPolicy(telegram))).toBe(`[linear.app](https://linear.app/a)${separator}${alone}`);
    }
  });

  it.each([
    ['a file name', 'https://shop.de/a,b.html', '[shop.de](https://shop.de/a,b.html)'],
    ['a map position', 'https://www.google.com/maps/@52.5,13.4,15z', '[google.com](https://www.google.com/maps/@52.5,13.4,15z)'],
  ])('belongs to the address after a comma when it is %s', (_what, text, markdown) => {
    expect(inTelegram(text)).toBe(text);
    expect(inApp(text)).toBe(markdown);
  });

  it('is no address when a user name before an @ holds the comma', () => {
    expect(inTelegram('https://shop.de,x@evil.example/a')).toBe('https[:]//shop[.]de,x[@]evil[.]example/a');
    expect(inApp('https://shop.de,x@evil.example/a')).toBe('https[:]//shop[.]de,x[@]evil[.]example/a');
  });

  it('is percent-encoded where it is part of the target of a written link', () => {
    expect(inTelegram('[x](https://shop.de/a”@victim)')).toBe(
      '<a href="https://shop.de/a%E2%80%9D@victim">x</a> (<a href="https://shop.de/a%E2%80%9D@victim">https://shop.de/a%E2%80%9D@victim</a>)',
    );
  });
});

describe('the length of an address in an answer', () => {
  const ofLength = (length: number): string => `https://shop.de/${'a'.repeat(length - 16)}`;

  it('is a link up to 2000 characters', () => {
    expect(inTelegram(ofLength(2000))).toBe(`https://shop.de/${'a'.repeat(1984)}`);
  });

  it('makes it text, never a shorter address, from 2001 characters', () => {
    expect(inTelegram(ofLength(2001))).toBe(`https[:]//shop[.]de/${'a'.repeat(1985)}`);
  });
});

describe('code in an answer', () => {
  it('keeps no form of a labelled link, so a page that ends the code earlier shows no label for another site', () => {
    expect(inApp('| `a | [linear.app](https://evil.example/a)` |')).toBe('| `a | [linear.app] (https://evil.example/a)` |');
  });

  it('is judged like the text around it where plain text loses the code tags', () => {
    const html = 'Use <code>https://example.org/a</code>, not <code>https://t.me/otherchat</code>';

    expect(filterLinks(html, answer, 'inert')).toBe('Use <code>https://example.org/a</code>, not <code>https[:]//t[.]me/otherchat</code>');
  });

  it.each([
    ['Telegram code', 'Run <code>curl https://example.org/a</code>', false],
    ['a Telegram code block', '<pre>curl https://example.org/a\nls</pre>', false],
    ['a code span', 'Run `curl https://example.org/a`', false],
    ['a code block', 'Run\n```\ncurl https://example.org/a\n```\nnow', false],
    ['text after a code block', '```\nls\n```\nSee https://example.org/a', true],
    ['text after Telegram code', '<code>ls</code> <a href="https://example.org/a">a</a>', true],
  ])('holds no link, text beside it may: %s', (_where, shown, holds) => {
    expect(holdsLink(shown)).toBe(holds);
  });
});

describe('text nobody asked for', () => {
  const TEXT = 'See https://shop.example/a, b-shop.de and [the form](https://shop.example/a), or `curl https://shop.example/a`.';

  it('keeps every unknown address inert on cards, reminders and summaries', () => {
    expect(filterLinks(toTelegramHtml(TEXT), unaskedPolicy(telegram))).toBe(
      'See https[:]//shop[.]example/a, b-shop[.]de and the form (https[:]//shop[.]example/a), or <code>curl https[:]//shop[.]example/a</code>.',
    );
    expect(filterMarkdownLinks(TEXT, unaskedPolicy(telegram))).toBe('See https[:]//shop[.]example/a, b-shop[.]de and the form, or `curl https[:]//shop[.]example/a`.');
    expect(filterPlainLinks('See https://shop.example/a and b-shop.de', unaskedPolicy(telegram))).toBe('See https[:]//shop[.]example/a and b-shop[.]de');
  });

  it('keeps every unknown address inert in a mail summary', () => {
    expect(summaryMessage('Info', 2, 0, 'Pay at https://shop.example/a', telegram)).toBe('<b>Info inbox</b> · 2 new\n\nPay at https[:]//shop[.]example/a');
  });
});
