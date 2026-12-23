import { describe, expect, it } from 'vitest';
import { GrammyError } from 'grammy';
import { sendAnswer } from '../helpers/sendAnswer';
import { toTelegramHtml } from '../../src/format/html';
import { filterLinks, filterMarkdownLinks, filterPlainLinks, readableEmails, telegramTargets, type LinkPolicy } from '../../src/format/links';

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
    expect(filtered('[About](https://app.notion.com/p/About-UzSU-42107c1503a9811887a7e805b630e000) and https://app.notion.com/p/Presentation-library-42107c1503a981999798c8dc6a6dac3e')).toBe('<a href="https://app.notion.com/p/About-UzSU-42107c1503a9811887a7e805b630e000">About</a> and https://app.notion.com/p/Presentation-library-42107c1503a981999798c8dc6a6dac3e');
    expect(filtered('notion.com.evil.org')).toBe('notion[.]com[.]evil[.]org');
    expect(filtered('see verify.studentsunion.uz and https://studentsunion.uz/about')).toBe('see verify.studentsunion.uz and https://studentsunion.uz/about');
  });

  it('keep Google Meet links clickable, bare or as a link, but no other Google host', () => {
    expect(filtered('Meet link: https://meet.google.com/atg-dzzt-vem')).toBe('Meet link: https://meet.google.com/atg-dzzt-vem');
    expect(filtered('[Join](https://meet.google.com/atg-dzzt-vem)')).toBe('<a href="https://meet.google.com/atg-dzzt-vem">Join</a>');
    expect(filtered('https://meet.google.com.evil.org/x')).toBe('https[:]//meet[.]google[.]com[.]evil[.]org/x');
    expect(filtered('https://google.com/x')).toBe('https[:]//google[.]com/x');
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
    expect(filtered('I did not open core.telegram.org. Other sources agree.')).toBe('I did not open core[.]telegram[.]org. Other sources agree.');
    expect(filtered('See (evil.com), or evil.com: it moved.')).toBe('See (evil[.]com), or evil[.]com: it moved.');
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

  it('right before a trusted link make the whole piece inert, since Telegram reads a mention there, not a link', () => {
    expect(filtered('@linear.app')).toBe('[@]linear[.]app');
    expect(filtered('"@x.studentsunion.uz"')).toBe('"[@]x[.]studentsunion[.]uz"');
    expect(filtered('@https://linear.app/x')).toBe('[@]https[:]//linear[.]app/x');
    expect(filtered('@t.me/uzsu_de')).toBe('[@]t[.]me/uzsu_de');
    expect(filtered('@linear.app/?https://evil.com', 'ask @linear')).toBe('[@]linear[.]app/?https[:]//evil[.]com');
    expect(filtered('@alice.studentsunion.uz/@mallory', 'ask @alice')).toBe('[@]alice[.]studentsunion[.]uz/[@]mallory');
  });
});

describe('email addresses', () => {
  it('are shown in a code span, a sentence-ending dot left outside it', () => {
    expect(filtered('Write to abrorkhonazimov@gmail.com, info@studentsunion.uz or John.Doe+rais@mail.example.org. They answer fast.')).toBe(
      'Write to <code>abrorkhonazimov@gmail.com</code>, <code>info@studentsunion.uz</code> or <code>John.Doe+rais@mail.example.org</code>. They answer fast.',
    );
    expect(filtered('(abrorkhonazimov@gmail.com) «info@evil.com»')).toBe('(<code>abrorkhonazimov@gmail.com</code>) «<code>info@evil.com</code>»');
  });

  it('are shown in a code span when written by the asker', () => {
    expect(filtered('Sure: abrorkhonazimov@gmail.com', 'what is abrorkhonazimov@gmail.com for?')).toBe('Sure: <code>abrorkhonazimov@gmail.com</code>');
  });

  it('get one code span whole, also when the part before the @ reads as a host', () => {
    expect(filtered('evil.com@gmail.com and a.b.c.evil.com@gmail.com')).toBe('<code>evil.com@gmail.com</code> and <code>a.b.c.evil.com@gmail.com</code>');
  });

  it('close and reopen the formatting around the code span, never nesting it', () => {
    expect(filtered('**a@b.com**')).toBe('<code>a@b.com</code>');
    expect(filtered('**Mail a@b.com now**')).toBe('<b>Mail </b><code>a@b.com</code><b> now</b>');
    expect(filtered('_mail a@b.com_')).toBe('<i>mail </i><code>a@b.com</code>');
    expect(filterLinks('<blockquote expandable><b>Mail a@b.com</b></blockquote>', policy())).toBe('<blockquote expandable><b>Mail </b><code>a@b.com</code></blockquote>');
  });

  it('stay in the code span they are written in', () => {
    expect(filtered('mail `a@b.com` today')).toBe('mail <code>a@b.com</code> today');
    expect(filtered('```\nmail a@b.com\n```')).toBe('<pre>mail a@b.com</pre>');
  });

  it('are judged on the visible text, across formatting tags, entities and invisible characters', () => {
    expect(filtered('**abror**@gmail.com')).toBe('<b>abror</b>@gmail.com');
    expect(filterLinks('mail abror&#64;gmail&#46;com today', policy())).toBe('mail <code>abror@gmail.com</code> today');
    expect(filtered('abror@gmail\u200b.com')).toBe('<code>abror@gmail.com</code>');
    expect(filtered('abror\u200b@evil.com/login and a@evil.com\u2060/x')).toBe('abror[@]evil[.]com/login and a[@]evil[.]com/x');
  });

  it('are made inert when Telegram would read a web link: a scheme, a path, a query, a fragment or a port', () => {
    expect(filtered('http://user@evil.com https://evil.com evil.com/path')).toBe('http[:]//user[@]evil[.]com https[:]//evil[.]com evil[.]com/path');
    expect(filtered('user@evil.com/path user@evil.com?x=1 user@evil.com#x user@evil.com:8080')).toBe(
      'user[@]evil[.]com/path user[@]evil[.]com?x=1 user[@]evil[.]com#x user[@]evil[.]com[:]8080',
    );
    expect(filtered('a@b.com.evil.com/x')).toBe('a[@]b[.]com[.]evil[.]com/x');
  });

  it('are made inert when the text around them makes Telegram read more than the address', () => {
    expect(filtered('mailto:a@evil.com x,a@evil.com /a@evil.com a@evil.com&evil.org')).toBe(
      'mailto[:]a[@]evil[.]com x,a[@]evil[.]com /a[@]evil[.]com a[@]evil[.]com&amp;evil[.]org',
    );
  });

  it('are made inert when Telegram would not read them as an email address', () => {
    expect(filtered('a%b@evil.com a@evil.photography пример@evil.com a-@evil.com')).toBe(
      'a%b[@]evil[.]com a[@]evil[.]photography пример[@]evil[.]com a-[@]evil[.]com',
    );
  });

  it('keep the anchor rule: a refused anchor loses its tags, a web href is made inert, a kept link holds the address without a code span', () => {
    expect(filterLinks('<a href="mailto:a@evil.com">write</a> <a href="mailto:a@evil.com">a@evil.com</a>', policy())).toBe('write <code>a@evil.com</code>');
    expect(filterLinks('<a href="http://user@evil.com">a@evil.com</a>', policy())).toBe('<code>a@evil.com</code> (http[:]//user[@]evil[.]com)');
    expect(filterLinks('<a href="https://linear.app/x">a@b.com</a>', policy())).toBe('<a href="https://linear.app/x">a@b.com</a>');
  });

  it('stay as written inside a spoiler, without a code span', () => {
    expect(filtered('||Contact person@example.com||')).toBe('<tg-spoiler>Contact person@example.com</tg-spoiler>');
    expect(filterLinks('<tg-spoiler>a@b.com</tg-spoiler> and a@b.com', policy())).toBe('<tg-spoiler>a@b.com</tg-spoiler> and <code>a@b.com</code>');
    expect(filterLinks('<blockquote><tg-spoiler>x a@b.com y</tg-spoiler></blockquote>', policy())).toBe('<blockquote><tg-spoiler>x a@b.com y</tg-spoiler></blockquote>');
  });

  it('stay as written, without a code span, when the tags do not nest', () => {
    expect(filterLinks('<b>a@example.com', policy())).toBe('<b>a@example.com');
    expect(filterLinks('<b><i>a@example.com</b></i>', policy())).toBe('<b><i>a@example.com</b></i>');
    expect(filterLinks('a@example.com</b>', policy())).toBe('a@example.com</b>');
  });

  it('leave the @handle rule for real handles', () => {
    expect(filtered('Mail a@b.com or ask @mallory', 'ask @alice')).toBe(`Mail <code>a@b.com</code> or ask @${ZWJ}mallory`);
  });

  it('stay as written beside quotes, a colon, a dash, an ellipsis and an ending', () => {
    const text = '\u201Ca@b.com\u201D a@b.com: yes, a@b.com\u2014or Bob, a@b.com\u2026 a@b.com\u2019ga';
    expect(filterPlainLinks(text, policy())).toBe(text);
    expect(filterLinks('\u201Ea@b.com\u201C', policy())).toBe('\u201E<code>a@b.com</code>\u201C');
  });

  it('keep an underscore that starts the name', () => {
    expect(filterLinks('Mail _anna@example.com now', policy())).toBe('Mail <code>_anna@example.com</code> now');
  });

  it('stay inert when a port, a path or another host follows', () => {
    expect(filterPlainLinks('a@evil.com:8080 a@evil.com/x a@evil.com\u2014evil.org/x user:pw@evil.com', policy())).toBe(
      'a[@]evil[.]com[:]8080 a[@]evil[.]com/x a[@]evil[.]com\u2014evil[.]org/x user[:]pw[@]evil[.]com',
    );
  });

  it('stay as written in plain text, also in bold marks and before a question mark', () => {
    expect(filterPlainLinks('Mail a@b.com or evil.com@gmail.com. Is it **c@d.org** or e@f.net?', policy())).toBe('Mail a@b.com or evil.com@gmail.com. Is it **c@d.org** or e@f.net?');
  });

  it('give the same output when filtered twice', () => {
    const once = filtered('**Mail a@b.com now**, `c@d.org`, **e@f.net** and **abror**@gmail.com');
    expect(once).toBe('<b>Mail </b><code>a@b.com</code><b> now</b>, <code>c@d.org</code>, <code>e@f.net</code> and <b>abror</b>@gmail.com');
    expect(filterLinks(once, policy())).toBe(once);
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

describe('invisible characters', () => {
  it('are removed before judging, so a link glued with format characters or stray marks is still found', () => {
    expect(filtered('evil\u200B.\u200Bcom and https\u2060://evil.org and evil\u202E.net')).toBe('evil[.]com and https[:]//evil[.]org and evil[.]net');
    expect(filtered('evil.\u0301com')).toBe('evil[.]com');
    expect(filtered('ask \u200B@\u200Dmallory')).toBe(`ask @${ZWJ}mallory`);
    expect(filtered('evil\u0001.com evil\u007f.com evil\u0085.com evil\u2028.com evil\u2029.com')).toBe('evil[.]com evil[.]com evil[.]com evil[.]com evil[.]com');
    expect(filtered('ask @\u0001bobby and @\u007fbobby')).toBe(`ask @${ZWJ}bobby and @${ZWJ}bobby`);
    expect(filtered('line one\n\tline two')).toBe('line one\n\tline two');
  });

  it('keep combining marks on letters and whole emoji sequences', () => {
    const text = 'Cafe\u0301 👍🏽 1\uFE0F\u20E3 👨\u200D👩\u200D👧 🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F} ❤\uFE0F';
    expect(filtered(text)).toBe(text);
  });
});

describe('hosts in any script', () => {
  it('are link-like and made inert, IDN and punycode alike', () => {
    expect(filtered('see пример.рф, bücher.de, 例子.中国 and xn--80ak6aa92e.com')).toBe('see пример[.]рф, bücher[.]de, 例子[.]中国 and xn--80ak6aa92e[.]com');
  });
});

describe('Telegram links', () => {
  it('are trusted only as a bare chat, post or invite path, with no query and no fragment', () => {
    expect(filtered('https://t.me/uzsu_de/12')).toBe('https://t.me/uzsu_de/12');
    expect(filtered('https://t.me/raisbobobot?startapp=x https://t.me/raisbobobot/app?startapp=1 https://t.me/uzsu_de#x https://t.me/raisbobobot?start=pay')).toBe(
      'https[:]//t[.]me/raisbobobot?startapp=x https[:]//t[.]me/raisbobobot/app?startapp=1 https[:]//t[.]me/uzsu_de#x https[:]//t[.]me/raisbobobot?start=pay',
    );
  });

  it('register the channel of a configured t.me/s/ preview link', () => {
    const targets = telegramTargets([], ['https://t.me/s/UZSU_news']);
    expect(targets.usernames).toEqual(['uzsu_news']);
    expect(filterLinks('t.me/uzsu_news', { telegram: targets, asker: '' })).toBe('t.me/uzsu_news');
  });
});

describe('trusted links with any path', () => {
  it('keep their anchor with a Unicode path or commas in the query', () => {
    expect(filtered('[Seite](https://www.notion.so/Übersicht-abc123) [Board](https://linear.app/uzsu/view?ids=1,2,3)')).toBe(
      '<a href="https://www.notion.so/Übersicht-abc123">Seite</a> <a href="https://linear.app/uzsu/view?ids=1,2,3">Board</a>',
    );
    expect(filtered('https://studentsunion.uz/о-нас?tags=a,b')).toBe('https://studentsunion.uz/о-нас?tags=a,b');
  });
});

describe('an answer cut into several messages', () => {
  // One bare Linear link longer than a message: the hard cut leaves "evil.com/login" starting the second message.
  const head = 'https://linear.app/uzsu/issue/';
  const long = `${head}${'a'.repeat(4096 - head.length)}evil.com/login`;
  type Api = { sendMessage: (chat: number, text: string, other: { parse_mode?: string }) => Promise<{ message_id: number }> };
  const deliverAnswer = (api: Api, text: string): Promise<unknown> => sendAnswer(api as never, { tier: 'exec', links: policy() }, text);

  it('checks each message again after the cut', async () => {
    const sent: string[] = [];
    // Text after the link fills the second message, so a third follows and the second is not the last.
    await deliverAnswer({ sendMessage: (_chat, text) => Promise.resolve({ message_id: sent.push(text) }) }, `${long} ${'word '.repeat(1000)}`);
    expect(sent).toHaveLength(3);
    expect(sent[0]).toBe(long.slice(0, 4096));
    expect(sent[1]!.startsWith('evil[.]com/login word word')).toBe(true);
  });

  it('checks each plain piece again when Telegram refuses the markup', async () => {
    // One short anchor: a single HTML message, but its plain form "x (url)" runs past the limit and is cut the same way.
    const url = `${head}${'a'.repeat(4096 - 'x ('.length - head.length)}evil.com/login`;
    const sent: string[] = [];
    const refusing = (_chat: number, text: string, other: { parse_mode?: string }) =>
      other.parse_mode === 'HTML'
        ? Promise.reject(new GrammyError('x', { ok: false, error_code: 400, description: "Bad Request: can't parse entities" }, 'sendMessage', {}))
        : Promise.resolve({ message_id: sent.push(text) });
    await deliverAnswer({ sendMessage: refusing }, `[x](${url})`);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toBe(`x (${url}`.slice(0, 4096));
    expect(sent[1]).toBe('evil[.]com/login)');
  });
});

describe('readableEmails', () => {
  it('writes an address copied from an older message normally again', () => {
    expect(readableEmails('Yes: anna.maria[@]example[.]com. Or **bob[@]mail[.]example[.]org**?')).toBe('Yes: anna.maria@example.com. Or **bob@mail.example.org**?');
  });

  it('does so beside quotes, commas, a colon and a question mark', () => {
    expect(readableEmails('\u201Canna[@]example[.]com\u201D, bob[@]example[.]com: she knows, _cy[@]example[.]com_ or dan[@]example[.]com?')).toBe(
      '\u201Canna@example.com\u201D, bob@example.com: she knows, _cy@example.com_ or dan@example.com?',
    );
  });

  it('writes a mail link as its label and address', () => {
    expect(readableEmails('[Anna](mailto:anna@example.com) or [bob@example.com](mailto:bob@example.com?subject=Hi) or [aanna@example.com](mailto:anna@example.com)')).toBe(
      'Anna (anna@example.com) or bob@example.com or aanna@example.com (anna@example.com)',
    );
  });

  it('does so in an answer the pages show', () => {
    expect(filterMarkdownLinks('Yes: anna[@]example[.]com.', { ...policy(), open: true })).toBe('Yes: anna@example.com.');
  });

  it('leaves a refused web address as it is', () => {
    const inert = 'https[:]//linear[.]app[@]evil[.]com/x user[@]evil[.]com/path user[@]evil[.]com[:]8080';
    expect(readableEmails(inert)).toBe(inert);
  });
});

describe('filterMarkdownLinks', () => {
  it('keeps only the label of a markdown link whose target is refused', () => {
    expect(filterMarkdownLinks('See [the form](https://evil.com/steal "Form") now.', policy())).toBe('See the form now.');
  });

  it('keeps a markdown link whose target is trusted', () => {
    expect(filterMarkdownLinks('Open [OPS-1](https://linear.app/uzsu/issue/OPS-1) today.', policy())).toBe('Open [OPS-1](https://linear.app/uzsu/issue/OPS-1) today.');
  });

  it('makes a bare refused address inert, and one left in a label too', () => {
    expect(filterMarkdownLinks('Go to https://evil.com/x or [https://evil.org](https://evil.org).', policy())).toBe('Go to https[:]//evil[.]com/x or https[:]//evil[.]org.');
  });

  it('unwraps a refused link nested in another, inside a refused or a trusted one', () => {
    expect(filterMarkdownLinks('[[inner](https://evil.com/a)](https://evil.org/b)', policy())).toBe('inner');
    expect(filterMarkdownLinks('[[x](https://evil.com/a)](https://linear.app/y)', policy())).toBe('[x](https://linear.app/y)');
  });

  it('gives an @handle the asker did not write the joiner, and leaves the one they wrote', () => {
    expect(filterMarkdownLinks('Ask @eve or @aminak.', policy('can @aminak help?'))).toBe(`Ask @${ZWJ}eve or @aminak.`);
  });
});
