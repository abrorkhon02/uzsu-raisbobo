import { describe, expect, it } from 'vitest';
import { toPlainText, toTelegramHtml } from '../../src/format/html';

const SUB = '    ';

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
});
