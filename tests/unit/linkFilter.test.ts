import { describe, expect, it } from 'vitest';
import { toTelegramHtml } from '../../src/format/html';
import { filterLinks, filterPlainLinks, telegramTargets, type LinkPolicy } from '../../src/format/links';

const TELEGRAM = telegramTargets([-1001234567890], ['https://t.me/+InviteHash', 'https://t.me/uzsu_de', 'https://forms.gle/abc'], 'RaisBoboBot');
const ZWJ = '‍';

function policy(asker = ''): LinkPolicy {
  return { telegram: TELEGRAM, asker };
}

function filtered(markdown: string, asker = ''): string {
  return filterLinks(toTelegramHtml(markdown), policy(asker));
}

describe('trusted links', () => {
  it('keep Linear, Notion, studentsunion.uz and their allowed subdomains clickable', () => {
    expect(filtered('[UZSP-88](https://linear.app/uzsu/issue/UZSP-88/poster)')).toBe('<a href="https://linear.app/uzsu/issue/UZSP-88/poster">UZSP-88</a>');
    expect(filtered('[Guide](https://www.notion.so/Guide-abc123?pvs=4)')).toBe('<a href="https://www.notion.so/Guide-abc123?pvs=4">Guide</a>');
    expect(filtered('[Page](https://uzsu.notion.site/page-open)')).toBe('<a href="https://uzsu.notion.site/page-open">Page</a>');
    expect(filtered('see verify.studentsunion.uz and https://studentsunion.uz/about')).toBe('see verify.studentsunion.uz and https://studentsunion.uz/about');
  });

  it('keep our own Telegram chats: configured chat ids, invite links, public usernames and the bot', () => {
    expect(filtered('https://t.me/c/1234567890/55 · https://t.me/+InviteHash · t.me/uzsu_de · https://t.me/raisbobobot')).toBe(
      'https://t.me/c/1234567890/55 · https://t.me/+InviteHash · t.me/uzsu_de · https://t.me/raisbobobot',
    );
  });

  it('make other Telegram chats inert', () => {
    expect(filtered('https://t.me/c/999/1 https://t.me/+OtherHash t.me/scam_channel')).toBe(
      'https[:]//t[.]me/c/999/1 https[:]//t[.]me/+OtherHash t[.]me/scam_channel',
    );
  });
});

describe('untrusted links', () => {
  it('lose the anchor and keep the text with the address made inert', () => {
    expect(filtered('[Click here](https://evil.example/login)')).toBe('Click here (https[:]//evil[.]example/login)');
  });

  it('are made inert when written bare, with or without a scheme', () => {
    expect(filtered('Go to https://evil.example/x or evil.com now.')).toBe('Go to https[:]//evil[.]example/x or evil[.]com now.');
    expect(filtered('ftp://files.example tg://resolve?domain=evilbot 10.0.0.1/admin')).toBe('ftp[:]//files[.]example tg[:]//resolve?domain=evilbot 10[.]0[.]0[.]1/admin');
  });

  it('cannot pass as a trusted site through userinfo, suffixes, backslashes or look-alike hosts', () => {
    expect(filtered('[Linear](https://linear.app@evil.com/x)')).toBe('Linear (https[:]//linear[.]app[@]evil[.]com/x)');
    expect(filtered('https://linear.app@evil.com')).toBe('https[:]//linear[.]app[@]evil[.]com');
    expect(filtered('https://notion.so.evil.com/page')).toBe('https[:]//notion[.]so[.]evil[.]com/page');
    expect(filtered('https://evilnotion.so/page')).toBe('https[:]//evilnotion[.]so/page');
    expect(filtered('https://user:pw@studentsunion.uz/')).toBe('https[:]//user[:]pw[@]studentsunion[.]uz/');
    expect(filtered('https://xn--linar-9ra.app/x')).toBe('https[:]//xn--linar-9ra[.]app/x');
    expect(filtered('https://lіnear.app/x')).toBe('https[:]//lіnear[.]app/x');
    expect(filtered('https://linear.app\\@evil.com')).toBe('https://linear.app\\[@]evil[.]com');
    expect(filtered('evil。com')).toBe('evil[.]com');
  });

  it('are found when bold or italic splits them, and inside code', () => {
    expect(filtered('**evil**.com and `https://evil.com`')).toBe('<b>evil</b>[.]com and <code>https[:]//evil[.]com</code>');
  });

  it('are made inert in anchors with javascript, data or mixed-case schemes, which keep only their text', () => {
    const html = '<a href="javascript:alert(1)">a</a> <a href="DATA:text/html,x">b</a> <a href="JaVaScRiPt:x">c</a> <a href="HTTPS://LINEAR.APP/x">d</a>';
    expect(filterLinks(html, policy())).toBe('a b c <a href="HTTPS://LINEAR.APP/x">d</a>');
  });

  it('are judged after decoding HTML entities, in an href and in the text', () => {
    expect(filterLinks('<a href="&#104;ttps://evil.com">x</a>', policy())).toBe('x (https[:]//evil[.]com)');
    expect(filterLinks('<a href="https://linear.app&#64;evil.com">x</a>', policy())).toBe('x (https[:]//linear[.]app[@]evil[.]com)');
    expect(filterLinks('visit evil&#46;com or https&#x3A;//evil.org', policy())).toBe('visit evil[.]com or https[:]//evil[.]org');
    expect(filterLinks('&lt;https://evil.com&gt;', policy())).toBe('&lt;https[:]//evil[.]com&gt;');
  });
});

describe('@handles', () => {
  it('ping only when the asker wrote them', () => {
    expect(filtered('Ask @alice and @Bob_1, not @mallory.', 'can @alice and @bob_1 help?')).toBe(`Ask @alice and @Bob_1, not @${ZWJ}mallory.`);
  });

  it('are made inert when only a longer or shorter handle was written', () => {
    expect(filtered('@alice @alice_b', 'ping @alice_bob')).toBe(`@${ZWJ}alice @${ZWJ}alice_b`);
  });

  it('next to a trusted link are judged on their own', () => {
    expect(filtered('(@admin)https://linear.app/x')).toBe(`(@${ZWJ}admin)https://linear.app/x`);
  });
});

describe('what the asker wrote', () => {
  it('keeps the handles live but opens no untrusted link, bare or in an anchor', () => {
    const asker = 'Summarise https://example.org/report?id=7 and ask @kamola about blog.example.com';
    expect(filtered('**Report**: https://example.org/report?id=7, see blog.example.com, cc @kamola', asker)).toBe(
      '<b>Report</b>: https[:]//example[.]org/report?id=7, see blog[.]example[.]com, cc @kamola',
    );
    expect(filtered('[report](https://example.org/report?id=7) [blog](https://blog.example.com)', asker)).toBe(
      'report (https[:]//example[.]org/report?id=7) blog (https[:]//blog[.]example[.]com)',
    );
  });

  it('does not open a different link on the same host', () => {
    expect(filtered('https://example.org/other', 'see https://example.org/report')).toBe('https[:]//example[.]org/other');
  });
});

describe('plain text and formatting', () => {
  it('leaves text without links unchanged, escaping intact', () => {
    expect(filtered('**3 tasks** due, R&D <draft> e.g. v1.2 at 3.5 hours')).toBe('<b>3 tasks</b> due, R&amp;D &lt;draft&gt; e.g. v1.2 at 3.5 hours');
  });

  it('is applied to the plain fallback the same way', () => {
    expect(filterPlainLinks('Docs (https://evil.com) & https://linear.app/x @eve', policy())).toBe(`Docs (https[:]//evil[.]com) & https://linear.app/x @${ZWJ}eve`);
  });

  it('is idempotent', () => {
    const once = filtered('https://evil.com @eve [x](https://evil.org)');
    expect(filterLinks(once, policy())).toBe(once);
  });
});
