import { describe, expect, it, vi } from 'vitest';
import { toPlainText, toTelegramHtml } from '../../src/format/html';
import { filterLinks, filterMarkdownLinks, filterPlainLinks, holdsLink, unaskedPolicy, type LinkPolicy } from '../../src/format/links';
import { summaryMessage } from '../../src/mail/summarise';
import { visibleLength } from '../../src/text';
import { liveInTelegram } from '../helpers/liveInTelegram';
import { sendAnswer } from '../helpers/sendAnswer';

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

// Telegram is never left to find an address by itself, so each one is a written link.
const LINKED: Case[] = [
  ['an https address', 'See https://example.org/a now', `See ${anchor('https://example.org/a')} now`, 'See [example.org](https://example.org/a) now'],
  ['an http address', 'See http://example.org/a now', `See ${anchor('http://example.org/a')} now`, 'See [example.org](http://example.org/a) now'],
  ['a bare site', 'See example.org now', `See ${anchor('https://example.org/', 'example.org')} now`, 'See [example.org](https://example.org/) now'],
  ['a bare site with a path', 'See b-shop.de/x?id=2 now', `See ${anchor('https://b-shop.de/x?id=2', 'b-shop.de/x?id=2')} now`, 'See [b-shop.de/x?id=2](https://b-shop.de/x?id=2) now'],
  ['a path, a query and a fragment', 'https://example.org/a/b?x=1&y=2#z', anchor('https://example.org/a/b?x=1&amp;y=2#z'), '[example.org](https://example.org/a/b?x=1&y=2#z)'],
  ['a shop address in brackets before a colon', `Shop (${SHOP}): 20 €`, `Shop (${anchor(SHOP)}): 20 €`, `Shop ([geizhals.de](${SHOP})): 20 €`],
  ['two addresses with a comma and a space', 'https://a.example/1, https://b.example/2', `${anchor('https://a.example/1')}, ${anchor('https://b.example/2')}`, '[a.example](https://a.example/1), [b.example](https://b.example/2)'],
  ['two addresses with only a comma', 'https://a.example/1,https://b.example/2', `${anchor('https://a.example/1')},${anchor('https://b.example/2')}`, '[a.example](https://a.example/1),[b.example](https://b.example/2)'],
  ['punctuation that ends a sentence', 'Really https://example.org/a?!', `Really ${anchor('https://example.org/a')}?!`, 'Really [example.org](https://example.org/a)?!'],
  ['a closing dot', 'See https://example.org/a.', `See ${anchor('https://example.org/a')}.`, 'See [example.org](https://example.org/a).'],
  ['a pair of parentheses in the path', '(https://example.org/a_(b))', `(${anchor('https://example.org/a_(b)')})`, '([example.org](https://example.org/a_%28b%29))'],
  ['a table cell', '| Shop | Link |\n|---|---|\n| A | https://a.example/1 |', `• Shop · Link\n• A · ${anchor('https://a.example/1')}`, '| Shop | Link |\n|---|---|\n| A | [a.example](https://a.example/1) |'],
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
  ['port 0', 'https://example.org:0/a', 'https[:]//example[.]org[:]0/a', 'https[:]//example[.]org[:]0/a'],
  ['a backslash', 'https://example.org\\@evil.example/a', 'https[:]//example[.]org\\[@]evil[.]example/a', 'https[:]//example[.]org\\[@]evil[.]example/a'],
  ['a backslash behind a label', '[form](https://example.org\\@evil.example/a)', 'form (https[:]//example[.]org\\[@]evil[.]example/a)', 'form'],
];

/** A Cyrillic letter in place of the first a. */
const MIXED = 'https://\u0430pple.com/a';

const REWRITTEN: Case[] = [
  ['a host with a letter of another script in its xn-- form', `See ${MIXED} now`, `See ${anchor('https://xn--pple-43d.com/a')} now`, 'See [xn--pple-43d.com](https://xn--pple-43d.com/a) now'],
  ['a host with an umlaut in its xn-- form', 'https://b\u00fccher.example/a', anchor('https://xn--bcher-kva.example/a'), '[xn--bcher-kva.example](https://xn--bcher-kva.example/a)'],
  ['an address without the control and invisible characters in it', 'https://exam\u0001p\u200ble.org/a', anchor('https://example.org/a'), '[example.org](https://example.org/a)'],
  ['the address in place of a label that names another site', '[linear.app](https://evil.example/a)', anchor('https://evil.example/a'), '[evil.example](https://evil.example/a)'],
  ['the address after the label of an unknown site in Telegram', '[the form](https://shop.example/a)', `${anchor('https://shop.example/a', 'the form')} (${anchor('https://shop.example/a')})`, '[the form](https://shop.example/a)'],
  ['a known site under its label alone', '[the board](https://linear.app/x)', anchor('https://linear.app/x', 'the board'), '[the board](https://linear.app/x)'],
  ['the address of a Google redirect after its label', '[the page](https://www.google.com/url?q=x)', `${anchor('https://www.google.com/url?q=x', 'the page')} (${anchor('https://www.google.com/url?q=x')})`, '[the page](https://www.google.com/url?q=x)'],
];

const NO_ADDRESS: Case[] = [
  ['README.md', 'Edit README.md today', 'Edit README[.]md today', 'Edit README[.]md today'],
  ['main.py', 'Run main.py today', 'Run main[.]py today', 'Run main[.]py today'],
  ['Node.js', 'Use Node.js here', 'Use Node[.]js here', 'Use Node[.]js here'],
  ['index.ts', 'Open index.ts first', 'Open index[.]ts first', 'Open index[.]ts first'],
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
/** Every other character no web address holds, for example: a pipe, a caret, a middle dot, an arrow, dots and quotes of other scripts, emoji. */
const NO_ADDRESS_CHARS = ['|', '^', '\u00B7', '\u2192', '\u3002', '\u3001', '\u20AC', '\u2705', '\u{1F517}'];
/** The ASCII punctuation a web address holds: what follows it is part of the address. */
const ADDRESS_PUNCTUATION = ['-', '.', '_', '~', ':', '/', '?', '#', '@', '!', '$', '&', "'", '*', '+', '=', '%'];
/** Where Telegram surely ends an address too, so it stays a link in plain text: the character and its form in Telegram HTML. */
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

    for (const separator of [...GENERAL_PUNCTUATION, ...NO_ADDRESS_CHARS, ',', ';', ')', ']', '}', '(', '[', '{']) {
      expect(inTelegram(`https://shop.de/a${separator}${tail}`)).toBe(`<a href="https://shop.de/a">https://shop.de/a</a>${separator}${alone}`);
      expect(inApp(`https://shop.de/a${separator}${tail}`)).toBe(`[shop.de](https://shop.de/a)${separator}${alone}`);
    }
    for (const [separator, html] of SURE_ENDS) {
      expect(inTelegram(`https://shop.de/a${separator}${tail}`)).toBe(`<a href="https://shop.de/a">https://shop.de/a</a>${html}${alone}`);
      expect(inApp(`https://shop.de/a${separator}${tail}`)).toBe(`[shop.de](https://shop.de/a)${separator}${alone}`);
    }
  });

  // Plain text shows `javascript:` raw in any case, so that tail proves nothing here.
  it.each(TAILS.filter(([tail]) => !tail.startsWith('javascript:')))('comes out as it does alone in the plain text of an answer: %s', (tail, alone) => {
    // Without a tag Telegram may read the address on across the separator, so there the address is text too.
    for (const separator of [...GENERAL_PUNCTUATION, ...NO_ADDRESS_CHARS, ',', ';', ')', ']', '}', '(', '[', '{']) {
      const dot = separator === '\u3002' ? '[.]' : separator;
      // After a character that reads as a dot, a handle is inert as part of the same word.
      const rest = ['\u2024', '\u3002'].includes(separator) && tail === '@victim' ? '[@]victim' : alone;
      expect(filterPlainLinks(`https://shop.de/a${separator}${tail}`, answer)).toBe(`https[:]//shop[.]de/a${dot}${rest}`);
    }
    for (const [separator] of SURE_ENDS) {
      expect(filterPlainLinks(`https://shop.de/a${separator}${tail}`, answer)).toBe(`https://shop.de/a${separator}${alone}`);
    }
  });

  it.each(TAILS)('comes out as it does alone after an address in brackets: %s', (tail, alone) => {
    for (const [opening, closing] of ['()', '[]', '{}']) {
      for (const dot of ['', '.']) {
        const text = `${opening}https://shop.de/a${closing}${dot}${tail}`;
        expect(inTelegram(text)).toBe(`${opening}<a href="https://shop.de/a">https://shop.de/a</a>${closing}${dot}${alone}`);
        expect(inApp(text)).toBe(`${opening}[shop.de](https://shop.de/a)${closing}${dot}${alone}`);
        expect(inTelegram(text.replace('shop.de', 'linear.app'))).toBe(`${opening}<a href="https://linear.app/a">https://linear.app/a</a>${closing}${dot}${alone}`);
        expect(inApp(text.replace('shop.de', 'linear.app'))).toBe(`${opening}[linear.app](https://linear.app/a)${closing}${dot}${alone}`);
      }
    }
  });

  // Each tail as text inside an address, and after an exclamation mark or an apostrophe, where the rule reads on anew: in plain text an
  // address that holds one is text as a whole.
  it.each([
    ['@victim', '[@]victim', '@\u200Dvictim'],
    ['t.me/evilchat', 't[.]me/evilchat', 't[.]me/evilchat'],
    ['tg://resolve?domain=x', 'tg[:]//resolve?domain=x', 'tg[:]//resolve?domain=x'],
    ['user:pw@evil.example/x', 'user[:]pw[@]evil[.]example/x', 'user[:]pw[@]evil[.]example/x'],
    ['javascript:alert(1)', 'javascript[:]alert(1)', 'javascript:alert(1)'],
  ])('is part of the address after a character an address holds: %s', (tail, inert, anew) => {
    for (const separator of ADDRESS_PUNCTUATION) {
      const address = `https://shop.de/a${separator}${tail}`;
      const html = address.replaceAll('&', '&amp;');
      expect(inTelegram(address)).toBe(`<a href="${html}">${html}</a>`);
      expect(filterPlainLinks(address, answer)).toBe(`https[:]//shop[.]de/a${/[.:@]/.test(separator) ? `[${separator}]` : separator}${['!', "'"].includes(separator) ? anew : inert}`);
      expect(inApp(address)).toBe(`[shop.de](${address.replaceAll("'", '%27').replaceAll('(', '%28').replaceAll(')', '%29')})`);
    }
  });

  it.each(['\\', '`'])('pings nobody after %s, which makes the address text', (separator) => {
    for (const shown of [inTelegram, inApp, (text: string) => filterPlainLinks(text, answer)]) {
      expect(shown(`https://shop.de/a${separator}@victim`)).not.toContain('@victim');
      expect(shown(`https://shop.de/a${separator}t.me/evilchat`)).not.toContain('t.me/evilchat');
    }
  });

  it('is an address of its own right after a closing bracket', () => {
    expect(inApp('(https://shop.de/a)https://b.example/c')).toBe('([shop.de](https://shop.de/a))[b.example](https://b.example/c)');
    expect(inTelegram('(https://shop.de/a)https://b.example/c')).toBe(`(${anchor('https://shop.de/a')})${anchor('https://b.example/c')}`);
  });

  it('is judged alone from an opening bracket that another kind closes', () => {
    expect(inTelegram('https://shop.de/a[1)@victim')).toBe(`${anchor('https://shop.de/a')}[1)@\u200Dvictim`);
    expect(inApp('https://shop.de/a[1)@victim')).toBe('[shop.de](https://shop.de/a)[1)@\u200Dvictim');
  });

  it.each(TAILS)('comes out as it does alone after a trusted address in a text nobody asked for: %s', (tail, alone) => {
    for (const separator of GENERAL_PUNCTUATION) {
      expect(filterLinks(toTelegramHtml(`https://linear.app/a${separator}${tail}`), unaskedPolicy(telegram))).toBe(`https://linear.app/a${separator}${alone}`);
      expect(filterMarkdownLinks(`https://linear.app/a${separator}${tail}`, unaskedPolicy(telegram))).toBe(`[linear.app](https://linear.app/a)${separator}${alone}`);
    }
  });

  it.each([
    ['a file name', 'https://shop.de/a,b.html', '[shop.de](https://shop.de/a,b.html)'],
    ['a list in a query with an email address later', 'https://shop.de/?text=Treffen,Berlin;add=anna@uzsu.de', '[shop.de](https://shop.de/?text=Treffen,Berlin;add=anna@uzsu.de)'],
    ['a map position', 'https://www.google.com/maps/@52.5,13.4,15z', '[google.com](https://www.google.com/maps/@52.5,13.4,15z)'],
  ])('belongs to the address after a comma when it is %s', (_what, text, markdown) => {
    expect(inTelegram(text)).toBe(anchor(text));
    expect(inApp(text)).toBe(markdown);
  });

  it.each([
    ['?a=b,', '@victim', '@\u200Dvictim'],
    ['?a=b;', 'tg://resolve?domain=x', 'tg[:]//resolve?domain=x'],
    ['#a,', 't.me/evilchat', 't[.]me/evilchat'],
  ])('does not belong to a query after a comma when something starts anew: %s%s', (query, tail, alone) => {
    expect(inTelegram(`https://shop.de/${query}${tail}`)).toBe(`${anchor(`https://shop.de/${query.slice(0, -1)}`)}${query.slice(-1)}${alone}`);
    expect(inApp(`https://shop.de/${query}${tail}`)).toBe(`[shop.de](https://shop.de/${query.slice(0, -1)})${query.slice(-1)}${alone}`);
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

describe('an address in an answer that holds a character that could end it', () => {
  it.each([
    ['a handle in its path', 'https://medium.com/@name/post', anchor('https://medium.com/@name/post'), 'https[:]//medium[.]com/[@]name/post', '[medium.com](https://medium.com/@name/post)'],
    ['brackets in its path', 'https://de.wikipedia.org/wiki/Berlin_(Schiff)', anchor('https://de.wikipedia.org/wiki/Berlin_(Schiff)'), 'https://de.wikipedia.org/wiki/Berlin_(Schiff)', '[de.wikipedia.org](https://de.wikipedia.org/wiki/Berlin_%28Schiff%29)'],
    ['brackets in its path, in brackets', '(https://de.wikipedia.org/wiki/Berlin_(Schiff))', `(${anchor('https://de.wikipedia.org/wiki/Berlin_(Schiff)')})`, '(https://de.wikipedia.org/wiki/Berlin_(Schiff))', '([de.wikipedia.org](https://de.wikipedia.org/wiki/Berlin_%28Schiff%29))'],
    ['a dash in a word', 'https://en.wikipedia.org/wiki/Uzbekistan\u2013Germany_relations', anchor('https://en.wikipedia.org/wiki/Uzbekistan%E2%80%93Germany_relations'), 'https://en.wikipedia.org/wiki/Uzbekistan%E2%80%93Germany_relations', '[en.wikipedia.org](https://en.wikipedia.org/wiki/Uzbekistan%E2%80%93Germany_relations)'],
    ['an apostrophe in a word', 'https://fr.wikipedia.org/wiki/L\u2019Oise', anchor('https://fr.wikipedia.org/wiki/L%E2%80%99Oise'), 'https://fr.wikipedia.org/wiki/L%E2%80%99Oise', '[fr.wikipedia.org](https://fr.wikipedia.org/wiki/L%E2%80%99Oise)'],
  ])('stays whole with %s', (_what, text, html, plain, markdown) => {
    expect(inTelegram(text)).toBe(html);
    expect(filterPlainLinks(text, answer)).toBe(plain);
    expect(inApp(text)).toBe(markdown);
  });

  it('ends before a dash that ends the word', () => {
    expect(inTelegram('https://shop.de/a\u2013 danach')).toBe(`${anchor('https://shop.de/a')}\u2013 danach`);
    expect(inApp('https://shop.de/a\u2013 danach')).toBe('[shop.de](https://shop.de/a)\u2013 danach');
  });

  it('ends before the s of a possessive, and holds an s that begins a longer word', () => {
    expect(inTelegram('https://shop.de/a\u2019s Seite')).toBe(`${anchor('https://shop.de/a')}\u2019s Seite`);
    expect(inApp('https://shop.de/a\u2019s Seite')).toBe('[shop.de](https://shop.de/a)\u2019s Seite');
    expect(inApp('https://shop.de/a\u2019super')).toBe('[shop.de](https://shop.de/a%E2%80%99super)');
  });

  it.each(['da', 'dan', 'ga', 'lar', 'ni', 'ning'])('ends before the Uzbek ending %s after either apostrophe', (ending) => {
    for (const apostrophe of ["'", '\u2019']) {
      expect(inTelegram(`https://shop.de/a${apostrophe}${ending} bor`)).toBe(`${anchor('https://shop.de/a')}${apostrophe}${ending} bor`);
      expect(inApp(`https://shop.de/a${apostrophe}${ending} bor`)).toBe(`[shop.de](https://shop.de/a)${apostrophe}${ending} bor`);
    }
  });

  it('holds a straight apostrophe before any other letters', () => {
    expect(inTelegram("https://shop.de/Schindler's_List")).toBe(anchor("https://shop.de/Schindler's_List"));
    expect(inTelegram("https://shop.de/Qur'danov")).toBe(anchor("https://shop.de/Qur'danov"));
  });

  it('is written encoded where the target of a written link would end early', () => {
    expect(inTelegram('[x](https://shop.de/a]@victim)')).toBe(`${anchor('https://shop.de/a%5D@victim', 'x')} (${anchor('https://shop.de/a%5D@victim')})`);
  });

  // Node 22 has a fault: once optimised, `URL.canParse` now and then refuses a valid address with a host outside ASCII.
  it('is a link also when URL.canParse wrongly refuses it', () => {
    const faulty = vi.spyOn(URL, 'canParse').mockReturnValue(false);
    try {
      expect(inTelegram('m\u00FCller.de/kontakt')).toBe(anchor('https://xn--mller-kva.de/kontakt'));
      expect(inApp('m\u00FCller.de/kontakt')).toBe('[xn--mller-kva.de](https://xn--mller-kva.de/kontakt)');
    } finally {
      faulty.mockRestore();
    }
  });
});

describe('the length of an address in an answer', () => {
  const ofLength = (length: number): string => `https://shop.de/${'a'.repeat(length - 16)}`;

  it('is a link up to 1900 characters, in Telegram and in the app', () => {
    const address = `https://shop.de/${'a'.repeat(1884)}`;
    expect(inTelegram(ofLength(1900))).toBe(anchor(address));
    expect(inApp(ofLength(1900))).toBe(`[shop.de](${address})`);
  });

  it('is the same for a trusted site', () => {
    expect(inTelegram(`https://linear.app/${'a'.repeat(1882)}`)).toBe(`https[:]//linear[.]app/${'a'.repeat(1882)}`);
    expect(inApp(`https://linear.app/${'a'.repeat(1882)}`)).toBe(`https[:]//linear.app/${'a'.repeat(1882)}`);
  });

  it('counts the characters outside ASCII as they are encoded in the address', () => {
    expect(inTelegram(`https://shop.de/${'\u00E4'.repeat(314)}`)).toBe(anchor(`https://shop.de/${'\u00E4'.repeat(314)}`));
    expect(inTelegram(`https://shop.de/${'\u00E4'.repeat(315)}`)).toBe(`https[:]//shop[.]de/${'\u00E4'.repeat(315)}`);
    expect(inApp(`https://shop.de/${'\u00E4'.repeat(315)}`)).toBe(`https[:]//shop[.]de/${'\u00E4'.repeat(315)}`);
  });

  it('makes it text, never a shorter address, from 1901 characters', () => {
    const address = `https[:]//shop[.]de/${'a'.repeat(1885)}`;
    expect(inTelegram(ofLength(1901))).toBe(address);
    expect(inApp(ofLength(1901))).toBe(address);
  });
});

/** What was written, the text, its Telegram form, its plain form (the fallback of a refused message), its Mini App form. */
type Forms = [what: string, text: string, telegram: string, plain: string, app: string];

const inPlain = (text: string): string => filterPlainLinks(toPlainText(text), answer);
const same = (what: string, text: string, shown: string): Forms => [what, text, shown, shown, shown];

const GLUED: Forms[] = [
  same('a host of one label', 'Siehe https://intranet/@victim', 'Siehe https[:]//intranet/[@]victim'),
  [
    'an address right after one in brackets',
    '(https://a.de/x)https://b.de/@victim',
    `(${anchor('https://a.de/x')})${anchor('https://b.de/@victim')}`,
    '(https[:]//a[.]de/x)https[:]//b[.]de/[@]victim',
    '([a.de](https://a.de/x))[b.de](https://b.de/@victim)',
  ],
  [
    'an address right after a written link',
    '[x](https://a.de/)https://b.de/@victim',
    `${anchor('https://a.de/', 'x')} (${anchor('https://a.de/')})${anchor('https://b.de/@victim')}`,
    'x (https[:]//a[.]de/)https[:]//b[.]de/[@]victim',
    '[x](https://a.de/) [b.de](https://b.de/@victim)',
  ],
  same('a host that reads as t.me through a dot of another script', 'https://evilchat.t\u3002me/', 'https[:]//evilchat[.]t[.]me/'),
  same('a bare host that reads as t.me through a dot of another script', 'www.t\u3002me/evilchat', 'www[.]t[.]me/evilchat'),
  [
    'an address before a long dash',
    'https://shop.de/a\u2014it helps',
    `${anchor('https://shop.de/a')}\u2014it helps`,
    'https[:]//shop[.]de/a\u2014it helps',
    '[shop.de](https://shop.de/a)\u2014it helps',
  ],
  [
    'an address before an Uzbek ending after an apostrophe',
    'https://shop.de/a\u2019dan',
    `${anchor('https://shop.de/a')}\u2019dan`,
    'https[:]//shop[.]de/a\u2019dan',
    '[shop.de](https://shop.de/a)\u2019dan',
  ],
  // Plain text has no tag, and Telegram does not link each of these itself: a handle in the address would ping there.
  [
    'an address with its scheme and a handle in it',
    'Siehe https://b.de/@victim hier',
    `Siehe ${anchor('https://b.de/@victim')} hier`,
    'Siehe https[:]//b[.]de/[@]victim hier',
    'Siehe [b.de](https://b.de/@victim) hier',
  ],
  [
    'a site that imitates the name of Telegram, with a handle',
    'https://teiegram.org/@victim',
    anchor('https://teiegram.org/@victim'),
    'https[:]//teiegram[.]org/[@]victim',
    '[teiegram.org](https://teiegram.org/@victim)',
  ],
  [
    'a bare address with a handle',
    'Siehe b.de/@victim hier',
    `Siehe ${anchor('https://b.de/@victim', 'b.de/@victim')} hier`,
    'Siehe b[.]de/[@]victim hier',
    'Siehe [b.de](https://b.de/@victim) hier',
  ],
  // The underscore is no part of the link, which opens our own chat; plain text has no tag to keep it out, so it is text.
  [
    'our own chat before an underscore',
    'https://t.me/rais_test_bot_',
    `${anchor('https://t.me/rais_test_bot')}_`,
    'https[:]//t[.]me/rais_test_bot_',
    '[t.me](https://t.me/rais_test_bot)_',
  ],
];

describe('an address in an answer that is glued to what follows it', () => {
  it.each(GLUED)('is written this way in each form: %s', (_what, text, html, plain, markdown) => {
    expect(inTelegram(text)).toBe(html);
    expect(inPlain(text)).toBe(plain);
    expect(inApp(text)).toBe(markdown);
  });

  it('stays as strict in a text nobody asked for', () => {
    const text = '(https://linear.app/a)evil.com\u2013https://linear.app/@victim';
    const shown = '(https://linear.app/a)evil[.]com\u2013https[:]//linear[.]app/[@]victim';
    const closed = unaskedPolicy(telegram);

    expect(filterLinks(toTelegramHtml(text), closed)).toBe(shown);
    expect(filterPlainLinks(text, closed)).toBe(shown);
    // The Mini App writes each trusted address as a link of its own, which pings nobody.
    expect(filterMarkdownLinks(text, closed)).toBe('([linear.app](https://linear.app/a))evil[.]com\u2013[linear.app](https://linear.app/@victim)');
  });
});

describe('an answer with more links than Telegram keeps in one message', () => {
  const COUNT = 130;
  const LINE = '(https://a.de/x)https://b.de/@victim';
  const text = Array<string>(COUNT).fill(LINE).join('\n');
  const linked = `(${anchor('https://a.de/x')})${anchor('https://b.de/@victim')}`;
  const inert = '(https[:]//a[.]de/x)https[:]//b[.]de/[@]victim';
  const lines = (line: string, count: number): string[] => Array<string>(count).fill(line);

  it('links the first hundred entities of each message and writes the rest as text', async () => {
    const sent: string[] = [];
    const api = { sendMessage: (_chat: number | string, html: string) => Promise.resolve({ message_id: sent.push(html) }) };

    // All of it as the summary, which no cap on the details cuts.
    await sendAnswer(api as never, { tier: 'exec', links: answer }, `${text}\n---details---`);

    expect(sent).toEqual([[...lines(linked, 50), ...lines(inert, 47)].join('\n'), lines(inert, 13).join('\n'), lines(linked, 20).join('\n')]);
    expect(sent.map((html) => visibleLength(html) <= 4096)).toEqual([true, true, true]);
  });

  it('keeps a label with its address where the hundredth entity falls between them', () => {
    const board = anchor('https://linear.app/a', 'Plan');

    expect(inTelegram(`${'[Plan](https://linear.app/a) '.repeat(99)}[Angebot](https://shop.de/a) Ende`)).toBe(`${`${board} `.repeat(99)}Angebot (https://shop.de/a) Ende`);
  });

  it('is inert as a whole in plain text and linked as a whole in the app', () => {
    expect(inPlain(text)).toBe(lines(inert, COUNT).join('\n'));
    expect(inApp(text)).toBe(lines('([a.de](https://a.de/x))[b.de](https://b.de/@victim)', COUNT).join('\n'));
  });
});

describe('an answer cut at the length Telegram takes', () => {
  const messages = async (text: string): Promise<string[]> => {
    const sent: string[] = [];
    const api = { sendMessage: (_chat: number | string, html: string) => Promise.resolve({ message_id: sent.push(html) }) };
    await sendAnswer(api as never, { tier: 'exec', links: answer }, `${text}\n---details---`);
    return sent;
  };

  it('moves a label whole to the next message with its address', async () => {
    const url = 'https://shop.example.org/angebot/12345';
    const before = `${'wort '.repeat(811)}x`;

    expect(await messages(`${before} [Zum Angebot](${url}) und mehr ${'text '.repeat(60)}Ende`)).toEqual([
      before,
      `${anchor(url, 'Zum Angebot')} (${anchor(url)}) und mehr ${'text '.repeat(60)}Ende`,
    ]);
  });

  it('is cut shorter until each message fits with the address the rule adds to a divided label', async () => {
    const url = `https://shop.example.org/${'a'.repeat(1775)}`;
    const words = Array.from({ length: 600 }, (_, index) => `w${100 + index}`);

    const sent = await messages(`[${words.join(' ')}](${url}) Ende`);

    expect(sent.filter((html) => visibleLength(html) > 4096)).toEqual([]);
    expect(sent.join(' ').match(/\bw\d{3}\b/g)).toEqual(words);
    expect(sent.at(-1)).toBe(`(${anchor(url)}) Ende`);
  });
});

/** A small seeded generator (mulberry32), so a failing text comes back on every run. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const PARTS = [
  '@victim', 't.me/evilchat', 'https://t.me/evilchat', 'tg://resolve?domain=x', 'https://t.me/rais_test_bot', 'telegram.me/evilchat',
  'https://shop.de/a', 'shop.de', 'https://linear.app/a', 'https://intranet/', 'user:pw@evil.example', 'https://evil.t\u3002me/', 'www.', 'https://',
];
const GLUE = [
  '', '', '', ' ', '\n', '(', ')', '[', ']', '{', '}', ',', ';', '.', ':', '!', '?q=', '#', '/', '@', '_', '*', '**', '`', '\\', '"', "'",
  '<', '>', '|', '](', '[x](', '-', '\u2013', '\u2014', '\u2019', '\u3002', '\u2024', '\u00B7', '\u200B', '\u00AB', '\u{1F517}',
];

describe('a mixture of addresses, handles and punctuation', () => {
  it('leaves nothing for Telegram to act on outside a link or code', () => {
    const next = random(20261222);
    const any = (from: readonly string[]): string => from[Math.floor(next() * from.length)]!;
    const found: Array<[text: string, html: string]> = [];
    for (let round = 0; round < 3000; round += 1) {
      let text = '';
      for (let part = 2 + Math.floor(next() * 4); part > 0; part -= 1) text += any(GLUE) + any(PARTS);
      const html = inTelegram(text + any(GLUE));
      if (liveInTelegram(html, ['https://t.me/rais_test_bot']).length > 0) found.push([text, html]);
    }
    expect(found.slice(0, 5)).toEqual([]);
  });

  it('is searched by a check that sees a live handle, chat and scheme', () => {
    const html = `${anchor('https://shop.de/a')} @victim <b>t.me/evilchat</b> tg://resolve?domain=x ${anchor('https://t.me/otherchat', 'x')} <code>@inert</code> @\u200Dquiet`;

    expect(liveInTelegram(html)).toEqual(['https://t.me/otherchat', '@victim', 't.me/evilchat', 'tg://resolve?domain=x']);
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

  it.each(['evil\u2013linear.app/x', 'evil\u2014\u2014linear.app/x', 'user\u2013notion.so/x'])('keeps no trusted host that is glued to other text: %s', (text) => {
    const inert = text.replace(/\.(app|so)/, '[.]$1');
    expect(filterLinks(toTelegramHtml(text), unaskedPolicy(telegram))).toBe(inert);
    expect(filterPlainLinks(text, unaskedPolicy(telegram))).toBe(inert);
    expect(filterMarkdownLinks(text, unaskedPolicy(telegram))).toBe(inert);
  });

  it('keeps no second trusted address alive after one that an @ stands before', () => {
    const text = '@https://linear.app/a\u2014https://linear.app/@victim';
    const shown = '[@]https[:]//linear[.]app/a\u2014https[:]//linear[.]app/[@]victim';

    expect(filterLinks(toTelegramHtml(text), unaskedPolicy(telegram))).toBe(shown);
    expect(filterPlainLinks(text, unaskedPolicy(telegram))).toBe(shown);
  });

  it('keeps a trusted host after a dash with a space before it', () => {
    expect(filterLinks('Siehe \u2013linear.app/x', unaskedPolicy(telegram))).toBe('Siehe \u2013linear.app/x');
  });

  it('keeps every unknown address inert in a mail summary', () => {
    expect(summaryMessage('Info', 2, 0, 'Pay at https://shop.example/a', telegram)).toBe('<b>Info inbox</b> · 2 new\n\nPay at https[:]//shop[.]example/a');
  });
});
