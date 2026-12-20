import { describe, expect, it } from 'vitest';
import { splitHtml } from '../../src/format/split';
import { toPlainText, toTelegramHtml } from '../../src/format/html';

const SUB = '\u00a0'.repeat(4);

describe('long answer structure', () => {
  it('renders an indented item as a ◦ sub-item under its • parent', () => {
    expect(toTelegramHtml('- Team\n  - Alpha\n  - Beta')).toBe(`• Team\n${SUB}◦ Alpha\n${SUB}◦ Beta`);
  });

  it('flattens three-level indentation to the sub-item level', () => {
    expect(toTelegramHtml('- A\n  - B\n    - C\n\t- D')).toBe(`• A\n${SUB}◦ B\n${SUB}◦ C\n${SUB}◦ D`);
  });

  it('keeps an indented item with no parent item at the top level', () => {
    expect(toTelegramHtml('Intro\n  - Alone')).toBe('Intro\n• Alone');
  });

  it('bolds a short leading label including its colon', () => {
    expect(toTelegramHtml('- Purpose: leads\n  - Next steps:')).toBe(`• <b>Purpose:</b> leads\n${SUB}◦ <b>Next steps:</b>`);
  });

  it('does not bold a long sentence that merely contains a colon', () => {
    expect(toTelegramHtml('- The office opens at nine sharp: bring a pass')).toBe('• The office opens at nine sharp: bring a pass');
  });

  it('does not bold a label holding a link or code, and never double-wraps a bold label', () => {
    expect(toTelegramHtml('- `x`: one\n- **Purpose:** two')).toBe('• <code>x</code>: one\n• <b>Purpose:</b> two');
  });

  it('does not bold a label in a plain paragraph', () => {
    expect(toTelegramHtml('Purpose: leads')).toBe('Purpose: leads');
  });

  it('puts one blank line before a bold title after text, none at the start, never two', () => {
    expect(toTelegramHtml('**First**\nText\n**Second**\n\n**Third**\n# Fourth')).toBe('<b>First</b>\nText\n\n<b>Second</b>\n\n<b>Third</b>\n\n<b>Fourth</b>');
  });

  it('keeps the sub-level in the plain fallback', () => {
    expect(toPlainText('- **Team**\n  - Alpha')).toBe(`- Team\n${SUB}◦ Alpha`);
  });

  it('renders the operations example in full', () => {
    const input = [
      '**Operations Executive** leads the department; the **Coordinator** supports it.',
      '**Operations Executive**',
      '- Purpose: leads the department and makes sure activities are delivered.',
      '- Responsibilities:',
      '  - Supervises the Head of Office, the Coordinator and regional reps',
      '  - Sets priorities, plans and deadlines',
      '- Expected: department meetings, a plan, a short monthly report.',
      '**Operations Coordinator**',
      '- Purpose: keeps the daily work moving.',
    ].join('\n');
    expect(toTelegramHtml(input)).toBe(
      [
        '<b>Operations Executive</b> leads the department; the <b>Coordinator</b> supports it.',
        '',
        '<b>Operations Executive</b>',
        '• <b>Purpose:</b> leads the department and makes sure activities are delivered.',
        '• <b>Responsibilities:</b>',
        `${SUB}◦ Supervises the Head of Office, the Coordinator and regional reps`,
        `${SUB}◦ Sets priorities, plans and deadlines`,
        '• <b>Expected:</b> department meetings, a plan, a short monthly report.',
        '',
        '<b>Operations Coordinator</b>',
        '• <b>Purpose:</b> keeps the daily work moving.',
      ].join('\n'),
    );
  });

  it('keeps the indent of a sub-item when a split cuts right before it', () => {
    expect(splitHtml(toTelegramHtml('- Team\n  - Alpha'), 11)).toEqual(['• Team', `${SUB}◦ Alpha`]);
  });

  it('does not turn an indented item after a code block into a sub-item', () => {
    expect(toTelegramHtml('- One\n```\nchart\n```\n  - Two')).toBe('• One\n<pre>chart</pre>\n• Two');
  });

  it('does not turn an indented item after an unconvertible line or a blank line into a sub-item', () => {
    expect(toTelegramHtml('- One\n|---|\n  - Two')).toBe('• One\n• Two');
    expect(toTelegramHtml('- One\n\n  - Two')).toBe('• One\n\n• Two');
    expect(toTelegramHtml('- One\n---details---\n  - Two')).toBe('• One\n---details---\n• Two');
  });

  it('treats a bare dash as text, so its indented neighbour stays top level', () => {
    expect(toTelegramHtml('- \n  - Child')).toBe('-\n• Child');
  });

  it('gives no blank line to literal asterisks that are not a bold title', () => {
    expect(toTelegramHtml('Hello\n** **\nWorld')).toBe('Hello\n** **\nWorld');
  });

  it('puts the blank line before a bold link title too', () => {
    expect(toTelegramHtml('Intro\n**[t](https://a.example)**')).toBe('Intro\n\n<b><a href="https://a.example">t</a></b>');
  });

  it('does not bold a label that is a URL scheme or a host', () => {
    expect(toTelegramHtml('- https: x')).toBe('• https: x');
    expect(toTelegramHtml('- www.example.com: x')).toBe('• www.example.com: x');
    expect(toTelegramHtml('- mail a@b.c: x')).toBe('• mail a@b.c: x');
  });

  it('does not bold a label with an unbalanced bracket or a dash start', () => {
    expect(toTelegramHtml('- Deadline (Friday: x')).toBe('• Deadline (Friday: x');
    expect(toTelegramHtml('- -Note: x')).toBe('• -Note: x');
    expect(toTelegramHtml('- Deadline (Friday): x')).toBe('• <b>Deadline (Friday):</b> x');
  });

  it('bolds a Cyrillic label and nests sub-items', () => {
    expect(toTelegramHtml('- Задача: x\n  - Срок: y')).toBe(`• <b>Задача:</b> x\n${SUB}◦ <b>Срок:</b> y`);
  });

  it('escapes a bold label', () => {
    expect(toTelegramHtml('- R&D: stuff')).toBe('• <b>R&amp;D:</b> stuff');
  });

  it('plain text trims a sub-item and resets after a code block and the details marker', () => {
    expect(toPlainText('- One\n  -   Two   ')).toBe(`- One\n${SUB}◦ Two`);
    expect(toPlainText('- One\n```\nchart\n```\n  - Two')).toBe('- One\nchart\n  - Two');
    expect(toPlainText('- One\n---details---\n  - Two')).toBe('- One\n  - Two');
  });

  it('plain text puts one blank line before a section title, not at the start or twice', () => {
    expect(toPlainText('**First**\nText\n**Second**\n\n**Third**\n# Fourth')).toBe('First\nText\n\nSecond\n\nThird\n\nFourth');
  });
});
