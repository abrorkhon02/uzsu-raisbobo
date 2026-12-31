import { describe, expect, it } from 'vitest';
import { parse, type PageNode } from '../../site/answer-page/page.js';
import { filterMarkdownLinks, telegramTargets, turnLinkSet, type LinkPolicy } from '../../src/format/links';

const WMO = 'https://worldweather.wmo.int/en/city.html?cityId=57';
const W25 = 'https://www.weather25.com/europe/germany/berlin?page=today';
const WIKI = 'https://en.wikipedia.org/wiki/Berlin_(city)';
const PIPE = 'https://maps.example.org/a|b';
const STAR = 'https://files.example.org/a*b_c_';
const ISSUE = 'https://linear.app/uzsu/issue/OPS-1';
const policy: LinkPolicy = {
  telegram: telegramTargets([], ['https://t.me/uzsu_de']),
  asker: '',
  turnUrls: turnLinkSet([WMO, W25, WIKI, PIPE, STAR, 'http://plain.example.org/x', 'https://t.me/stranger']),
};
const rule = (markdown: string): string => filterMarkdownLinks(markdown, policy);
const ANSWER = `Berlin is cloudy, 4 °C ([WMO](${WMO}), [Weather25](${W25})).`;

const BLOCKS = new Set(['p', 'li', 'td', 'th', 'h2', 'h3', 'pre']);

interface Shown {
  links: Array<[label: string, href: string]>;
  /** What a reader sees outside code. */
  text: string;
}

function read(nodes: readonly PageNode[]): Shown {
  const shown: Shown = { links: [], text: '' };
  const visit = (node: PageNode): void => {
    if (typeof node !== 'string' && BLOCKS.has(node.tag)) shown.text += '\n';
    if (typeof node === 'string') shown.text += node;
    else if (node.tag === 'br') shown.text += '\n';
    else if (node.tag !== 'code') {
      const from = shown.text.length;
      (node.children ?? []).forEach(visit);
      if (node.tag === 'a') shown.links.push([shown.text.slice(from), node.attrs?.href ?? '']);
    }
  };
  nodes.forEach(visit);
  return shown;
}

/** Model markdown as the answer page shows it, after the rule. */
const page = (markdown: string): Shown => {
  const shown = read(parse(rule(markdown)));
  return { ...shown, text: shown.text.replace(/^Rais/, '').trim() };
};

describe('the web link rule: allowed links', () => {
  it('keeps the web search links of a weather answer whole', () => {
    expect(rule(ANSWER)).toBe(ANSWER);
  });

  it('writes an allowed link in the one form the page reads: no title, angle brackets, spaces or upper case host', () => {
    expect(rule(`[a](<${WMO}>) [b]( ${WMO}\n"Berlin") [c](HTTPS://WorldWeather.WMO.int/en/city.html?cityId=57)`)).toBe(`[a](${WMO}) [b](${WMO}) [c](${WMO})`);
  });

  it('keeps a bar inside a bare address, and ends the address at the bar of a table row', () => {
    const open = (markdown: string): string => filterMarkdownLinks(markdown, { ...policy, open: true });
    expect(open('See https://fonts.example.org/css?family=A|B now')).toBe('See [fonts.example.org](https://fonts.example.org/css?family=A%7CB) now');
    expect(open('| Shop |\n|---|\n| https://a.example.org/1|')).toBe('| Shop |\n|---|\n| [a.example.org](https://a.example.org/1)|');
  });

  it('keeps a label that is the name of a script, and still replaces one that names another site', () => {
    const open = (markdown: string): string => filterMarkdownLinks(markdown, { ...policy, open: true });
    expect(open('[Node.js](https://nodejs.org/en) and [Vue.js docs](https://vuejs.org/)')).toBe('[Node.js](https://nodejs.org/en) and [Vue.js docs](https://vuejs.org/)');
    expect(open('[evil.py](https://example.org/a)')).toBe('[example.org](https://example.org/a)');
  });

  it('percent-encodes parentheses and pipes in an address, so that neither the link nor a table cell ends in it', () => {
    expect(page(`| Where | Link |\n|---|---|\n| x | [w](${WIKI}) [m](${PIPE}) |`).links).toEqual([
      ['w', 'https://en.wikipedia.org/wiki/Berlin_%28city%29'],
      ['m', 'https://maps.example.org/a%7Cb'],
    ]);
  });

  it('writes a bare allowed address as a link named by its site, without the punctuation around it', () => {
    expect(rule(`Cloudy (${W25}).`)).toBe(`Cloudy ([weather25.com](${W25})).`);
    expect(rule(`**${W25}**, ${ISSUE}!`)).toBe(`**[weather25.com](${W25})**, [linear.app](${ISSUE})!`);
  });

  it('links a bare address with square brackets whole, the brackets encoded', () => {
    expect(rule('See https://linear.app/x?filter=[a]&team=ops.')).toBe('See [linear.app](https://linear.app/x?filter=%5Ba%5D&team=ops).');
  });

  it('writes a link to an address of 1900 characters and none to one of 1901', () => {
    const start = 'https://linear.app/';
    const link = (length: number): string => `[a](${start}${'x'.repeat(length - start.length)})`;
    expect(rule(link(1900))).toBe(link(1900));
    expect(page(link(1901)).links).toEqual([]);
  });

  it('names a link labelled with its own address, or with nothing, by its site', () => {
    expect(rule(`See [${W25}](${W25}) and [](${W25}).`)).toBe(`See [weather25.com](${W25}) and [weather25.com](${W25}).`);
  });

  it('keeps the name of its own site in a label', () => {
    expect(rule(`[weather25.com](${W25})`)).toBe(`[weather25.com](${W25})`);
  });
});

describe('the web link rule: hostile text', () => {
  it('replaces a label that holds a refused address by the site of the link', () => {
    expect(rule(`[go to https://evil.example/x](${WMO})`)).toBe(`[worldweather.wmo.int](${WMO})`);
  });

  it('replaces a label that names another site by the site of the link, a trusted site included', () => {
    expect(rule(`[linear.app](${WMO})`)).toBe(`[worldweather.wmo.int](${WMO})`);
    expect(rule(`[weather25.com.evil.example](${W25})`)).toBe(`[weather25.com](${W25})`);
  });

  it('replaces a label that puts another site together from escapes, formatting or code', () => {
    expect(rule(`[linear\\.app](${WMO}) [linear.**app**](${WMO}) [linear.\`app\`](${WMO}) [linear._app_](${WMO})`)).toBe(Array(4).fill(`[worldweather.wmo.int](${WMO})`).join(' '));
  });

  it('replaces a label that names another site with a marker the page shows as text', () => {
    expect(rule(`[linear_.app](${ISSUE})`)).toBe(`[linear.app](${ISSUE})`);
  });

  it('keeps the name of the own site in a label with formatting', () => {
    expect(rule(`[**linear.app** issue](${ISSUE})`)).toBe(`[**linear.app** issue](${ISSUE})`);
  });

  it('replaces a label that names another site with a look-alike dot', () => {
    expect(rule(`[linear\u2024app](${WMO})`)).toBe(`[worldweather.wmo.int](${WMO})`);
    expect(rule(`[linear\ua4f8app](${WMO})`)).toBe(`[worldweather.wmo.int](${WMO})`);
    expect(rule(`[linear\u{1d16d}app](${WMO})`)).toBe(`[worldweather.wmo.int](${WMO})`);
  });

  it('replaces a label that holds an @', () => {
    expect(rule(`[@eve](${WMO}) [@weather25.com](${W25})`)).toBe(`[worldweather.wmo.int](${WMO}) [weather25.com](${W25})`);
  });

  it('keeps links that touch apart, so that two labels never read as one site', () => {
    expect(page(`[linear](${WMO})[.app](${WMO})`).text).toBe('linear .app');
    expect(page(`**[linear](${WMO})**[.app](${WMO})`).text).toBe('linear .app');
  });

  it('writes the inner of two nested links, and the outer when the inner is refused', () => {
    expect(rule(`[a [b](https://evil.example/x) c](${WMO})`)).toBe(`[a b c](${WMO})`);
    expect(rule(`[a [b](${W25}) c](https://evil.example/x)`)).toBe(`[a [b](${W25}) c] (https[:]//evil[.]example/x)`);
  });

  it('links only the allowed address where an unfinished link runs into another link', () => {
    expect(page(`[a](${WIKI}[t](${W25} "t"))`)).toEqual({
      links: [['weather25.com', W25]],
      text: '[a] (https[:]//en[.]wikipedia[.]org/wiki/Berlin_(city)[t] (weather25.com "t"))',
    });
  });

  it('links no address cut short by a backtick or a backslash', () => {
    expect(page(`${ISSUE}\`x ${ISSUE}\\x`)).toEqual({ links: [], text: 'https[:]//linear.app/uzsu/issue/OPS-1`x https[:]//linear.app/uzsu/issue/OPS-1\\x' });
  });

  it('links no address of a broken link but the allowed one itself', () => {
    expect(page(`[a](${WMO} "t) [b\nc](${W25}) [d](https://evil.example/x`)).toEqual({
      links: [
        ['worldweather.wmo.int', WMO],
        ['weather25.com', W25],
      ],
      text: '[a] (worldweather.wmo.int "t) [b\nc] (weather25.com) [d] (https[:]//evil[.]example/x',
    });
  });

  it('refuses a vouched address with a longer path, bare or as a target', () => {
    expect(rule(`https://worldweather.wmo.int/en/city.html?cityId=571 and [x](${WMO}/more)`)).toBe('https[:]//worldweather[.]wmo[.]int/en/city[.]html?cityId=571 and x');
    expect(rule(`${WMO}-more`)).toBe('https[:]//worldweather[.]wmo[.]int/en/city[.]html?cityId=57-more');
  });

  it('refuses an address with user info', () => {
    expect(rule('[x](https://worldweather.wmo.int@evil.example/en) https://linear.app@evil.example/x')).toBe('x https[:]//linear[.]app[@]evil[.]example/x');
  });

  it('finds a link through invisible characters and writes it without them', () => {
    expect(rule(`[x]\u200b(https://evil\u2060.example/x) [y]\u200b(https://worldweather\u00ad.wmo.int/en/city.html?cityId=57)`)).toBe(`x [y](${WMO})`);
  });

  it('judges an address that unwrapping a refused link joins up', () => {
    expect(rule('https:[//evil](https://evil.example/x).example')).toBe('https[:]//evil[.]example');
  });

  it('judges an address together with the link that touches its end, and links neither', () => {
    expect(rule(`${WMO}[1](https://evil.example/x)`)).toBe('https[:]//worldweather[.]wmo[.]int/en/city[.]html?cityId=57[1] (https[:]//evil[.]example/x)');
  });

  it('refuses a Telegram link the turn vouches for and keeps a configured one', () => {
    expect(rule('[a](https://t.me/stranger) [b](https://t.me/uzsu_de)')).toBe('a [b](https://t.me/uzsu_de)');
  });

  it('refuses script, data and http targets', () => {
    expect(rule('[a](javascript:alert(1)) [b](data:text/html,x) [c](http://plain.example.org/x)')).toBe('a b c');
  });

  it('leaves no link on the page for an address a URL parser reads but the rule does not', () => {
    const read = parse('[a](https:evil%2eexample) [b](https:/2130706433) [c](https:\\\\evil%2eexample)');
    expect(JSON.stringify(read)).not.toContain('"tag":"a"');
  });

  it('reads no link in code: the text stays, a refused address inert', () => {
    expect(rule(`\`[a](https://evil.example/x)\`\n\`\`\`\n[b](https://evil.example/y)\n\`\`\`\n[c](${WMO})`)).toBe(
      `\`[a](https[:]//evil[.]example/x)\`\n\`\`\`\n[b](https[:]//evil[.]example/y)\n\`\`\`\n[c](${WMO})`,
    );
  });

  it('writes a link between escaped backticks, which open no code', () => {
    expect(page('\\`[a](' + WMO + ')\\`').links).toEqual([['a', WMO]]);
  });

  it('keeps a backslash before a link from breaking it', () => {
    expect(page(`\\[a](${WMO})`)).toEqual({ links: [['a', WMO]], text: 'a' });
  });
});

describe('the web link rule: time', () => {
  const timed = (markdown: string, asker = ''): number => {
    const start = performance.now();
    filterMarkdownLinks(markdown, { ...policy, asker });
    return performance.now() - start;
  };

  it('reads ten unfinished links with two runs of 8000 spaces each in under a second', () => {
    const spaces = ' '.repeat(8000);
    expect(timed(`[](${spaces}""${spaces}\n`.repeat(10))).toBeLessThan(1000);
  });

  it('writes 200 links under a question of 4000 characters in under a second', () => {
    const link = `[${'the city weather service '.repeat(4)}](${WMO})`;
    expect(timed(Array(200).fill(link).join(' and '), 'what now '.repeat(445).slice(0, 4000))).toBeLessThan(1000);
  });
});

describe('the page reads the links the rule wrote', () => {
  it('keeps a link whole inside emphasis whose marker is also in the address or the label', () => {
    expect(page(`*see [x*](${STAR}) now*`)).toEqual({ links: [['x*', STAR]], text: 'see x* now' });
  });

  it('links no part of a link nested too deep to be read as one', () => {
    expect(page(`**a _b *c __d [x](${W25})more d__ c* b_ a**`).links).toEqual([]);
  });

  it('keeps a link whole in a table cell with a written pipe in its label', () => {
    expect(page(`| Where | Link |\n|---|---|\n| x | [Berlin \\| BBC](${WMO}) |`).links).toEqual([['Berlin - BBC', WMO]]);
  });

  /** Seeded, so a failure repeats. */
  function random(seed: number): () => number {
    let state = seed;
    return () => {
      state = (state * 1664525 + 1013904223) % 4294967296;
      return state / 4294967296;
    };
  }

  const PARTS = [
    '[', ']', '(', ')', '](', '[a](', '[[', '[', '](https://evil.example/z)', '[//evil](https://evil.example/z)', ' ', ' ', '\n', '\n\n', '\n- ', '\n  ', '\n| ', ' | ', '|', '\n|---|---|\n', '\n```\n', '\n## ', '`', '*', '**', '_', '\\', '<', '>', '"', '"t"', '!', '.', ',', '@', '@eve', ':', 'a', 'word',
    '\u200b', '\u2060', '\u00ad', '\u202e', '\r', '\t', 'https:', 'https://', '//', 'javascript:alert(1)', 'data:text/html,x', 'linear.app', 'evil.example', 'https://evil.example/x', 'https:evil%2eexample', 'https:/\\2130706433',
    'https://linear.app@evil.example', 'https://t.me/stranger', 'http://plain.example.org/x', WMO, W25, WIKI, PIPE, STAR, ISSUE, `[s](${STAR})`, `[evil.**example**](${WMO})`, `[w](${WMO})`, `([w](${W25}))`, `[a [b] c](${WIKI})`, `[p | q](${PIPE})`, '[e](https://evil.example/y)', `[t](${W25} "t")`, `[t](<${W25}>)`,
  ];
  const next = random(20261222);
  const texts = Array.from({ length: 40000 }, () => Array.from({ length: 1 + Math.floor(next() * 14) }, () => PARTS[Math.floor(next() * PARTS.length)]!).join(''));
  const ALLOWED = new Set([WMO, W25, STAR, ISSUE, 'https://linear.app/', 'https://en.wikipedia.org/wiki/Berlin_%28city%29', 'https://maps.example.org/a%7Cb']);
  /** An allowed address, or a longer one of the trusted site, as the rule wrote it to the last character; the label shows no other site. */
  const right = (ruled: string, label: string, href: string): boolean =>
    (ALLOWED.has(href) || /^https:\/\/linear\.app[/?#]/.test(href)) && ruled.includes(`](${href})`) && !/evil\.example|:\/\//.test(label);

  /** In parts, so that no single test comes near its time limit on a slow machine. */
  it.each([0, 5000, 10000, 15000, 20000, 25000, 30000, 35000])('links only allowed addresses, whole and under an honest label, on 5000 generated texts from %i', (from) => {
    const shown = texts.slice(from, from + 5000).map((given) => ({ given, ...page(given) }));
    expect(shown).toHaveLength(5000);
    const wrongLinks = shown.flatMap(({ given, links }) => links.filter(([label, href]) => !right(rule(given), label, href)).map((link) => ({ given, link })));
    expect(wrongLinks.slice(0, 3)).toEqual([]);
    expect(shown.filter(({ links }) => links.length > 0).length).toBeGreaterThan(1250);
    // No link shows as raw text outside code.
    const raw = shown.filter(({ text }) => text.includes('](https://')).map(({ given }) => ({ given, ruled: rule(given) }));
    expect(raw.slice(0, 6)).toEqual([]);
  });
});
