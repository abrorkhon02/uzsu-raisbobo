import { expect, it } from 'vitest';
import { titleOf } from '../../site/chat/assets/chat.js';
import { readBlocks, type TreeNode } from '../../site/chat/assets/markdown.js';

const wordsOf = (node: TreeNode | string): string => (typeof node === 'string' ? node : node.tag === 'br' ? '\n' : (node.children ?? []).map(wordsOf).join(''));
const all = (node: TreeNode | string, ...tags: string[]): TreeNode[] => (typeof node === 'string' ? [] : [...(tags.includes(node.tag) ? [node] : []), ...(node.children ?? []).flatMap((child) => all(child, ...tags))]);
const nodesOf = (markdown: string): TreeNode[] => readBlocks(markdown).map((block) => block.node!);

it('reads a heading with a long run of spaces before line separators in under a second', () => {
  const start = performance.now();

  readBlocks(`#${' '.repeat(5000)}\u2028x\u2028y`);

  expect(performance.now() - start).toBeLessThan(1000);
});

it('takes a heading without the spaces around it and the marks that close it', () => {
  expect(readBlocks('##  Plan of #1   ##  ')).toEqual([{ opener: 'Plan of #1' }]);
});

it('draws 20 columns of a table and puts the words of the others into the last one', () => {
  const row = (letter: string, count: number): string => `|${Array.from({ length: count }, (_none, at) => `${letter}${at + 1}`).join('|')}|`;
  const table = (count: number): string[][] => nodesOf([row('h', count), '|-'.repeat(count), row('c', count)].join('\n')).flatMap((node) => all(node, 'tr').map((line) => all(line, 'th', 'td').map(wordsOf)));

  expect(table(20).map((cells) => [cells.length, cells.at(-1)])).toEqual([[20, 'h20'], [20, 'c20']]);
  expect(table(22).map((cells) => [cells.length, cells.at(-1)])).toEqual([[20, 'h20 | h21 | h22'], [20, 'c20 | c21 | c22']]);
});

it('draws 2,000 cells of a table and shows the rows past them as text', () => {
  const table = (rows: number): TreeNode[] => nodesOf(['a|b', '-|-', ...Array.from({ length: rows }, (_none, at) => `n${at + 1}|`)].join('\n'));

  const [full, ...none] = table(999);
  const [cut, rest] = table(1001);

  expect([all(full!, 'th', 'td').length, none]).toEqual([2000, []]);
  expect(all(cut!, 'th', 'td')).toHaveLength(2000);
  expect([rest!.tag, wordsOf(rest!)]).toEqual(['p', 'n1000|\nn1001|']);
});

it('wraps a block of words, and keeps the lines of code and of drawings', () => {
  const wraps = (language: string, body: string): boolean => nodesOf(`\`\`\`${language}\n${body}\n\`\`\``)[0]!.attrs?.class === 'wrap';

  expect([wraps('', 'Hello, the hall is booked for Friday.'), wraps('text', 'Hello.'), wraps('markdown', '# Agenda')]).toEqual([true, true, true]);
  expect([wraps('bash', 'npm run build'), wraps('', 'Mon  12'), wraps('', '| a | b |'), wraps('', '└── src'), wraps('', 'May ████'), wraps('', 'a\tb')]).toEqual([false, false, false, false, false, false]);
  // Two spaces after the end of a sentence and the one `|` of a signature are no columns; two lines with a `|` are.
  expect([wraps('', 'Thank you.  Great!  Ready?  Bring:  a pen.'), wraps('text', 'Kind regards,\nAziza | UzSU Germany'), wraps('', 'Name | Age\nAziza | 30')]).toEqual([true, true, false]);
});

it('takes the indent of a block in a list off each of its lines, as far as the line has it', () => {
  const [, block] = nodesOf('- Send this:\n\n   ```text\n   Hello Aziza,\n     see you soon.\n Best\n   ```');

  expect(wordsOf(block!)).toBe('Hello Aziza,\n  see you soon.\nBest');
});

it('draws lines that start with ">" as a quote, without the sign and with no HTML from the text', () => {
  const [said, quote, after] = nodesOf('They wrote:\n> <img src=x onerror=alert(1)>\n> - bring chairs\n\nThat is all.');

  expect([wordsOf(said!), after!.tag]).toEqual(['They wrote:', 'p']);
  expect(quote).toEqual({
    tag: 'blockquote',
    children: [
      { tag: 'p', children: ['<img src=x onerror=alert(1)>'] },
      { tag: 'ul', children: [{ tag: 'li', children: ['bring chairs'] }] },
    ],
  });
});

it('keeps the lines of a quote apart in the title made from it', () => {
  expect(titleOf('> First line\n>\n> Second line')).toBe('First line Second line');
});
