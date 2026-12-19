import { describe, expect, it } from 'vitest';
import { askerLinkSet, filterLinks, type LinkPolicy, type MessageEntityLike } from '../../src/format/links';
import { toTelegramHtml } from '../../src/format/html';

const TELEGRAM = { chatIds: [], usernames: [], invites: [] };

/** The `url` entity Telegram attaches to `linked` inside `text`, by UTF-16 offset. */
function url(text: string, linked: string): MessageEntityLike {
  const offset = text.indexOf(linked);
  if (offset < 0) throw new Error(`${linked} is not in ${text}`);
  return { type: 'url', offset, length: linked.length };
}

/** Model markdown under the rule of a turn whose asker sent `text` with `entities`. */
function answered(markdown: string, text: string, entities: readonly MessageEntityLike[]): string {
  const policy: LinkPolicy = { telegram: TELEGRAM, asker: text, turnUrls: askerLinkSet(text, entities) };
  return filterLinks(toTelegramHtml(markdown), policy);
}

/** Model markdown under the rule of a turn whose asker sent `text`, with Telegram's `url` entity on each of `linked`. */
function answeredTyped(markdown: string, text: string, ...linked: string[]): string {
  return answered(markdown, text, linked.map((link) => url(text, link)));
}

describe('a link the asker typed', () => {
  it('stays clickable when the answer repeats it, bare or in an anchor', () => {
    const asker = 'Can you summarise https://a.example/report?id=7 for me?';
    expect(answeredTyped('Summary of https://a.example/report?id=7.', asker, 'https://a.example/report?id=7')).toBe('Summary of https://a.example/report?id=7.');
    expect(answeredTyped('[the report](https://a.example/report?id=7)', asker, 'https://a.example/report?id=7')).toBe('<a href="https://a.example/report?id=7">the report</a>');
  });

  it('is compared whole: a lookalike host, a longer path or another query stays inert', () => {
    const asker = 'look at https://a.example/x';
    const link = 'https://a.example/x';
    expect(answeredTyped('https://a.example.evil.org/x', asker, link)).toBe('https[:]//a[.]example[.]evil[.]org/x');
    expect(answeredTyped('https://a.example/x/login', asker, link)).toBe('https[:]//a[.]example/x/login');
    expect(answeredTyped('https://a.example/x?next=evil', asker, link)).toBe('https[:]//a[.]example/x?next=evil');
    expect(answeredTyped('[x](https://a.example@evil.org/x)', asker, link)).toBe('x (https[:]//a[.]example[@]evil[.]org/x)');
  });

  it('counts only with its scheme as written, and never vouches for a Telegram link', () => {
    expect(answeredTyped('a.example/x', 'see a.example/x', 'a.example/x')).toBe('a[.]example/x');
    expect(answeredTyped('http://a.example/x', 'see a.example/x', 'a.example/x')).toBe('http[:]//a[.]example/x');
    const text = 'see https://t.me/someone_else and http://telegram.me/joinchat/abc';
    expect(askerLinkSet(text, [url(text, 'https://t.me/someone_else'), url(text, 'http://telegram.me/joinchat/abc')])).toEqual(new Set());
  });

  it('is read from Telegram entities only: an address in the text with no entity is not vouched for', () => {
    expect(askerLinkSet('see https://a.example/x', [])).toEqual(new Set());
    expect(answered('https://a.example/x', 'see https://a.example/x', [])).toBe('https[:]//a[.]example/x');
  });

  it('normalizes scheme and host case and reads offsets in UTF-16 units', () => {
    const text = '📎 HTTPS://A.Example/Path';
    expect(askerLinkSet(text, [url(text, 'HTTPS://A.Example/Path')])).toEqual(new Set(['https://a.example/Path']));
  });

  it('counts the address of a text link the asker made', () => {
    const text = 'the report is here';
    const entities = [{ type: 'text_link', offset: 14, length: 4, url: 'https://a.example/report' }];
    expect(askerLinkSet(text, entities)).toEqual(new Set(['https://a.example/report']));
    expect(answered('See https://a.example/report.', text, entities)).toBe('See https://a.example/report.');
  });

  it('leaves a turn with no typed link exactly as strict as before', () => {
    expect(answeredTyped('https://a.example/x', 'what is new?')).toBe('https[:]//a[.]example/x');
  });
});

describe('an address inside or cut from a typed link', () => {
  it('is not vouched for when it rides in the query of a typed link', () => {
    const text = 'see https://good.com/?r=https://evil.com/x ok';
    const linked = 'https://good.com/?r=https://evil.com/x';
    expect(askerLinkSet(text, [url(text, linked)])).toEqual(new Set([linked]));
    expect(answeredTyped('Open https://evil.com/x', text, linked)).toBe('Open https[:]//evil[.]com/x');
  });

  it('is not vouched for when it follows a typed link in parentheses', () => {
    const text = 'https://a.com/x(https://evil.com)';
    expect(askerLinkSet(text, [url(text, text)])).toEqual(new Set(['https://a.com/x(https://evil.com)']));
    expect(answeredTyped('Open https://evil.com', text, text)).toBe('Open https[:]//evil[.]com');
    expect(answeredTyped('Open https://evil.com/', text, text)).toBe('Open https[:]//evil[.]com/');
  });

  it('is not vouched for when it follows a typed link after a comma', () => {
    const text = 'https://a.com/x,https://evil.com/y';
    expect(askerLinkSet(text, [url(text, text)])).toEqual(new Set([text]));
    expect(answeredTyped('Open https://evil.com/y', text, text)).toBe('Open https[:]//evil[.]com/y');
  });

  it('is not vouched for when it is a typed link with its trailing hyphen cut', () => {
    const text = 'https://a.com/path-';
    expect(askerLinkSet(text, [url(text, text)])).toEqual(new Set([text]));
    expect(answeredTyped('Open https://a.com/path', text, text)).toBe('Open https[:]//a[.]com/path');
  });
});

describe('a link inside a quote block of the asker message', () => {
  const text = 'what is this?\nReset at https://evil.com/reset now';
  const link = url(text, 'https://evil.com/reset');
  const quote = (type: string, from = text.indexOf('Reset')): MessageEntityLike => ({ type, offset: from, length: text.length - from });

  it('is not vouched for, in a blockquote or an expandable one', () => {
    for (const type of ['blockquote', 'expandable_blockquote']) {
      expect(askerLinkSet(text, [quote(type), link])).toEqual(new Set());
      expect(answered('Reset at https://evil.com/reset', text, [quote(type), link])).toBe('Reset at https[:]//evil[.]com/reset');
    }
  });

  it('is not vouched for when the quote covers only part of it', () => {
    const partial = quote('blockquote', text.indexOf('evil.com'));
    expect(askerLinkSet(text, [link, partial])).toEqual(new Set());
  });

  it('leaves a link typed outside the quote vouched for', () => {
    const outside = 'see https://a.example/x\nReset at https://evil.com/reset';
    const quoted: MessageEntityLike = { type: 'blockquote', offset: outside.indexOf('Reset'), length: outside.length - outside.indexOf('Reset') };
    expect(askerLinkSet(outside, [url(outside, 'https://a.example/x'), quoted, url(outside, 'https://evil.com/reset')])).toEqual(new Set(['https://a.example/x']));
  });

  it('is not vouched for as a text link inside the quote', () => {
    const entities = [quote('blockquote'), { type: 'text_link', offset: text.indexOf('now'), length: 3, url: 'https://evil.com/now' }];
    expect(askerLinkSet(text, entities)).toEqual(new Set());
  });
});

describe('a vouched address written bare in the answer', () => {
  const text = 'look at https://a.com/x';
  const entities = [url(text, 'https://a.com/x')];

  it('stays clickable when only sentence punctuation follows it', () => {
    expect(answered('See https://a.com/x.', text, entities)).toBe('See https://a.com/x.');
    expect(answered('See https://a.com/x, then', text, entities)).toBe('See https://a.com/x, then');
  });

  it('stays inert when a character Telegram would link follows it', () => {
    expect(answered('See https://a.com/x-', text, entities)).toBe('See https[:]//a[.]com/x-');
    expect(answered('See https://a.com/x_', text, entities)).toBe('See https[:]//a[.]com/x_');
  });
});
