import { describe, expect, it } from 'vitest';
import { htmlToPlain, toPlainText, toTelegramHtml } from '../../src/format/html';
import { htmlProblem } from '../helpers/telegram';

describe('toTelegramHtml', () => {
  it('renders a Linear issue identifier link as an anchor', () => {
    expect(toTelegramHtml('Open: [UZSP-88](https://linear.app/x/issue/UZSP-88)')).toBe('Open: <a href="https://linear.app/x/issue/UZSP-88">UZSP-88</a>');
  });

  it('turns the subset into b, i, code and a', () => {
    expect(toTelegramHtml('**4 people** and _two_ open, see `DEOP-1` and [Events](https://notion.so/a?x=1&y=2)')).toBe(
      '<b>4 people</b> and <i>two</i> open, see <code>DEOP-1</code> and <a href="https://notion.so/a?x=1&amp;y=2">Events</a>',
    );
  });

  it('escapes script tags, ampersands and angle brackets', () => {
    expect(toTelegramHtml('<script>alert(1)</script> & <b>x</b> 1 < 2 > 0')).toBe('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &lt;b&gt;x&lt;/b&gt; 1 &lt; 2 &gt; 0');
  });

  it('escapes quotes inside an href and cannot leave the attribute', () => {
    expect(toTelegramHtml('[a](https://x.example/p?q="x onmouseover=y)')).toBe('[a](https://x.example/p?q="x onmouseover=y)');
    expect(toTelegramHtml('[a](https://x.example/p?q="onmouseover=y)')).toBe('<a href="https://x.example/p?q=&quot;onmouseover=y">a</a>');
  });

  it('keeps a link that is not http or https as escaped text', () => {
    expect(toTelegramHtml('[click](javascript:alert(1))')).toBe('[click](javascript:alert(1))');
    expect(toTelegramHtml('[mail](mailto:a@b.c) [t](tg://resolve?domain=x) [f](file:///etc/passwd)')).toBe('[mail](mailto:a@b.c) [t](tg://resolve?domain=x) [f](file:///etc/passwd)');
    expect(toTelegramHtml('[plain](http://x.example/a)')).toBe('<a href="http://x.example/a">plain</a>');
  });

  it('turns a tg://user link with a numeric id into an anchor; the link rule decides whether it stays', () => {
    expect(toTelegramHtml('[Bek](tg://user?id=7002)')).toBe('<a href="tg://user?id=7002">Bek</a>');
    expect(toTelegramHtml('[Bek](tg://user?id=abc)')).toBe('[Bek](tg://user?id=abc)');
  });

  it('reads 16,000 characters of underscores that close nothing in under a second', () => {
    const markdown = 'a*_'.repeat(5334).slice(0, 16_000);
    const start = performance.now();

    expect(toTelegramHtml(markdown)).toBe(markdown);

    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('leaves unbalanced and unpartnered markers literal', () => {
    expect(toTelegramHtml('**open and _never closed')).toBe('**open and _never closed');
    expect(toTelegramHtml('snake_case_name and 2 * 3 ** 4')).toBe('snake_case_name and 2 * 3 ** 4');
    expect(toTelegramHtml('a `tick')).toBe('a `tick');
  });

  it('nests markers without crossing them', () => {
    expect(toTelegramHtml('**bold _and italic_** and _**x**_')).toBe('<b>bold <i>and italic</i></b> and <i><b>x</b></i>');
    expect(toTelegramHtml('**a _b** c_')).toBe('<b>a _b</b> c_');
    expect(toTelegramHtml('**[t](https://a.example)**')).toBe('<b><a href="https://a.example">t</a></b>');
  });

  it('does not format inside code', () => {
    expect(toTelegramHtml('`**no** <b>`')).toBe('<code>**no** &lt;b&gt;</code>');
  });

  it('keeps a chart in a fence as one pre with spaces and pipes intact', () => {
    const chart = ['  Root', '  ├─ DE | Amina', '  └─ UK | Bek'].join('\n');
    expect(toTelegramHtml(`\`\`\`\n${chart}\n\`\`\``)).toBe(`<pre>${chart}</pre>`);
    expect(toTelegramHtml(`\`\`\`text\n${chart}\n\`\`\``)).toBe(`<pre>${chart}</pre>`);
  });

  it('converts nothing inside a fence and escapes HTML there', () => {
    const body = '- not a bullet\n| A | B |\n**not bold** _not italic_ <b>tag</b> &';
    expect(toTelegramHtml(`\`\`\`\n${body}\n\`\`\``)).toBe(
      '<pre>- not a bullet\n| A | B |\n**not bold** _not italic_ &lt;b&gt;tag&lt;/b&gt; &amp;</pre>',
    );
  });

  it('closes an unclosed fence at the end of the text', () => {
    expect(toTelegramHtml('Intro\n```\n  a | b')).toBe('Intro\n<pre>  a | b</pre>');
  });

  it('accepts opening and closing fences indented by up to three spaces', () => {
    const chart = '  a | b';
    expect(toTelegramHtml(`   \`\`\`\n${chart}\n   \`\`\``)).toBe(`<pre>${chart}</pre>`);
    expect(toTelegramHtml(`  \`\`\`text\n${chart}\n  \`\`\``)).toBe(`<pre>${chart}</pre>`);
    expect(toPlainText(`Intro\n  \`\`\`\n${chart}\n  \`\`\``)).toBe(`Intro\n${chart}`);
    expect(toTelegramHtml(`    \`\`\`\n${chart}`)).not.toContain('<pre>');
  });

  it('turns a heading into a bold line', () => {
    expect(toTelegramHtml('## Open items\ntext')).toBe('<b>Open items</b>\ntext');
    expect(toTelegramHtml('# **Already** bold')).toBe('<b>Already bold</b>');
  });

  it('turns table rows into bullet lines and drops the rule row', () => {
    expect(toTelegramHtml('| Name | Role |\n|---|---|\n| Odil | lead |')).toBe('• Name · Role\n• Odil · lead');
  });

  it('turns list items into bullets', () => {
    expect(toTelegramHtml('- one\n  - two **b**\n• three')).toBe('• one\n\u00a0\u00a0\u00a0\u00a0◦ two <b>b</b>\n• three');
  });

  it('produces only allowed, balanced tags for hostile input', () => {
    const inputs = [
      '<img src=x onerror=alert(1)>',
      '**<a href="x">y</a>**',
      '[**x**](https://a.example) _[y](https://b.example)_',
      '[[a](https://a.example)](https://b.example)',
      '_a_b_c_ **x** `y` [z](https://z.example "t")',
      '&lt;b&gt; &amp;amp; &#60;',
      '| <b> | `a|b` |\n|--|',
      '`**`**`**',
    ];
    for (const input of inputs) expect(htmlProblem(toTelegramHtml(input))).toBeNull();
  });
});

describe('property: any input gives allowed, balanced html', () => {
  it('holds for random strings built from markers, tags and text', () => {
    const pieces = ['**', '_', '`', '[', ']', '(', ')', 'https://a.example/x', 'javascript:x', '<b>', '</a>', '<', '>', '&', '&amp;', '"', '\n', '- ', '| ', '|', '---', '# ', ' ', 'word', '📄', ': ', '\t- ', '  - '];
    let seed = 12345;
    const next = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed;
    };
    for (let round = 0; round < 3000; round += 1) {
      let input = '';
      for (let i = next() % 40; i >= 0; i -= 1) input += pieces[next() % pieces.length]!;
      const html = toTelegramHtml(input);
      expect(htmlProblem(html), input).toBeNull();
    }
  });
});

describe('plain fallbacks', () => {
  it('strips the markers and the details line from model text', () => {
    expect(toPlainText('**Hi** _there_ `x` [Events](https://a.example)\n---details---\n## Team\n- one')).toBe('Hi there x Events (https://a.example)\nTeam\n- one');
  });

  it('reads our own html back as text with the link addresses', () => {
    expect(htmlToPlain('<b>A &amp; B</b> <a href="https://a.example/?x=1&amp;y=2">Events</a>')).toBe('A & B Events (https://a.example/?x=1&y=2)');
  });

  it('keeps a pre as its text, spaces, pipes and line breaks included', () => {
    expect(htmlToPlain('<pre>  a | b\n  c | d</pre>')).toBe('  a | b\n  c | d');
    expect(htmlToPlain('<blockquote expandable><b>Details:</b>\n<pre>  a | b</pre></blockquote>')).toBe('> Details:\n>   a | b');
  });

  it('drops fence lines in toPlainText and leaves the chart text unchanged', () => {
    expect(toPlainText('**Chart**\n```\n  - a | b\n  **c**\n```')).toBe('Chart\n  - a | b\n  **c**');
  });

  it('hides a whole line wrapped in two bars as a spoiler', () => {
    expect(toTelegramHtml('haha, jk...\n\n||(am I?)||')).toBe('haha, jk...\n\n<tg-spoiler>(am I?)</tg-spoiler>');
    expect(toTelegramHtml('||x||')).toBe('<tg-spoiler>x</tg-spoiler>');
    expect(toTelegramHtml('||`x` and **y**||')).toBe('<tg-spoiler>x and <b>y</b></tg-spoiler>');
    expect(htmlProblem(toTelegramHtml('||see [doc](https://a.example/)||'))).toBeNull();
    expect(toPlainText('||(am I?)||')).toBe('(am I?)');
  });

  it('leaves bars anywhere else as text, and tables as tables', () => {
    for (const line of ['a || b', '||one|| / ||two||', '**Use ||secret** here||', '[||s||](https://a.example/)', '|||one|| / ||two|||', '|| x||', '|||secret||']) {
      expect(toTelegramHtml(line)).not.toContain('tg-spoiler');
    }
    expect(toTelegramHtml('| A ||B||')).toBe('• A · B');
    expect(toPlainText('`a||b||c`')).toBe('a||b||c');
    expect(toPlainText('||one|| / ||two||')).toBe('||one|| / ||two||');
  });
});

