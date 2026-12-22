import { describe, expect, it } from 'vitest';
import { parse, type PageNode } from '../../site/answer-page/page.js';
import { filterMarkdownLinks, telegramTargets, turnLinkSet, type LinkPolicy } from '../../src/format/links';

const WMO = 'https://worldweather.wmo.int/en/city.html?cityId=57';
const W25 = 'https://www.weather25.com/europe/germany/berlin?page=today';
const WIKI = 'https://en.wikipedia.org/wiki/Berlin_(city)';
const PIPE = 'https://maps.example.org/a|b';
const STAR = 'https://files.example.org/a*b_c_';
const ISSUE = 'https://linear.app/uzsu/issue/OPS-1';
const ZWJ = '\u200d';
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

  it('names a link labelled with its own address, or with nothing, by its site', () => {
    expect(rule(`See [${W25}](${W25}) and [](${W25}).`)).toBe(`See [weather25.com](${W25}) and [weather25.com](${W25}).`);
  });

  it('keeps the name of its own site in a label', () => {
    expect(rule(`[weather25.com](${W25})`)).toBe(`[weather25.com](${W25})`);
  });
});

describe('the web link rule: hostile text', () => {
  it('makes a refused address in the label of an allowed link inert', () => {
    expect(rule(`[go to https://evil.example/x](${WMO})`)).toBe(`[go to https(:)//evil(.)example/x](${WMO})`);
  });

  it('makes a label that names another site inert, a trusted site included', () => {
    expect(rule(`[linear.app](${WMO})`)).toBe(`[linear(.)app](${WMO})`);
    expect(rule(`[weather25.com.evil.example](${W25})`)).toBe(`[weather25(.)com(.)evil(.)example](${W25})`);
    expect(rule(`[@weather25.com](${W25})`)).toBe(`[(@)weather25(.)com](${W25})`);
  });

  it('makes a site name a label puts together from escapes, formatting or code inert', () => {
    expect(rule(`[linear\\.app](${WMO}) [linear.**app**](${WMO}) [linear.\`app\`](${WMO}) [linear._app_](${WMO})`)).toBe(Array(4).fill(`[linear(.)app](${WMO})`).join(' '));
  });

  it('gives a handle in a label the joiner', () => {
    expect(rule(`[@eve](${WMO})`)).toBe(`[@${ZWJ}eve](${WMO})`);
  });

  it('writes the inner of two nested links, and the outer when the inner is refused', () => {
    expect(rule(`[a [b](https://evil.example/x) c](${WMO})`)).toBe(`[a b c](${WMO})`);
    expect(rule(`[a [b](${W25}) c](https://evil.example/x)`)).toBe(`[a [b](${W25}) c] (https[:]//evil[.]example/x)`);
  });

  it('writes the link that opens inside the address of an unfinished one, and nothing longer', () => {
    expect(page(`[a](${WIKI}[t](${W25} "t"))`).links).toEqual([
      ['en.wikipedia.org', 'https://en.wikipedia.org/wiki/Berlin_%28city%29'],
      ['t', W25],
    ]);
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
    expect(rule(`${WMO}[1](https://evil.example/x)`)).toBe('https[:]//worldweather[.]wmo[.]int/en/city[.]html?cityId=571');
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

  it('links only allowed addresses, whole and under an honest label, on 40000 generated texts', () => {
    const wrong = texts.flatMap((text) => page(text).links.filter(([label, href]) => !right(rule(text), label, href)).map((link) => ({ text, link })));
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(texts.filter((text) => page(text).links.length > 0).length).toBeGreaterThan(5000);
  });

  it('shows no link as raw text outside code, on the same texts', () => {
    const wrong = texts.filter((text) => page(text).text.includes('](https://')).map((text) => ({ text, ruled: rule(text) }));
    expect(wrong.slice(0, 6)).toEqual([]);
  });
});
