import { describe, expect, it } from 'vitest';
import { askerLinkSet, filterLinks, type LinkPolicy } from '../../src/format/links';
import { toTelegramHtml } from '../../src/format/html';

const TELEGRAM = { chatIds: [], usernames: [], invites: [] };

/** Model markdown under the rule of a turn whose asker typed `asker`. */
function answered(markdown: string, asker: string): string {
  const policy: LinkPolicy = { telegram: TELEGRAM, asker, turnUrls: askerLinkSet(asker) };
  return filterLinks(toTelegramHtml(markdown), policy);
}

describe('a link the asker typed', () => {
  it('stays clickable when the answer repeats it, bare or in an anchor', () => {
    const asker = 'Can you summarise https://a.example/report?id=7 for me?';
    expect(answered('Summary of https://a.example/report?id=7.', asker)).toBe('Summary of https://a.example/report?id=7.');
    expect(answered('[the report](https://a.example/report?id=7)', asker)).toBe('<a href="https://a.example/report?id=7">the report</a>');
  });

  it('is compared whole: a lookalike host, a longer path or another query stays inert', () => {
    const asker = 'look at https://a.example/x';
    expect(answered('https://a.example.evil.org/x', asker)).toBe('https[:]//a[.]example[.]evil[.]org/x');
    expect(answered('https://a.example/x/login', asker)).toBe('https[:]//a[.]example/x/login');
    expect(answered('https://a.example/x?next=evil', asker)).toBe('https[:]//a[.]example/x?next=evil');
    expect(answered('[x](https://a.example@evil.org/x)', asker)).toBe('x (https[:]//a[.]example[@]evil[.]org/x)');
  });

  it('counts only with its scheme, and never vouches for a Telegram link', () => {
    expect(answered('a.example/x', 'see a.example/x')).toBe('a[.]example/x');
    expect(askerLinkSet('see a.example/x and https://t.me/someone_else and http://telegram.me/joinchat/abc')).toEqual(new Set());
  });

  it('is found as the rule finds links: punctuation around it and invisible characters do not change it', () => {
    expect(askerLinkSet('(see https://a.example/x), then "https://b.example/y".')).toEqual(new Set(['https://a.example/x', 'https://b.example/y']));
    expect(askerLinkSet('https://a.exa​mple/x')).toEqual(new Set(['https://a.example/x']));
    expect(askerLinkSet('HTTPS://A.Example/Path')).toEqual(new Set(['https://a.example/Path']));
  });

  it('leaves a turn with no typed link exactly as strict as before', () => {
    expect(answered('https://a.example/x', 'what is new?')).toBe('https[:]//a[.]example/x');
  });
});
