import { describe, expect, it } from 'vitest';
import { MEMBER_PROMPT, SYSTEM_PROMPT } from '../../src/model/prompt';

describe('prompt wording: structure, roles, narrow charts and corrections', () => {
  const rules = [
    'Structure questions: for a question about a structure, org chart, leadership or who holds a role, first open the page whose title is or contains "Structure" for that branch (search the knowledge index for it), then the leadership pages. Name the page you used.',
    'Roles: never put a person into a role by guess. A role without a confirmed holder is shown as "not named".',
    'Narrow charts: charts, trees and tables in code blocks are at most 32 characters wide, since most people read on a phone.',
    'Corrections: when the person points out a mistake or clearly wants the corrected version, give the corrected answer in the same reply. Never end by offering to do it ("Say the word", "Want me to..."), unless the next step changes something outside the chat.',
  ];

  it('tells both prompts to read the Structure page before leadership pages and name it', () => {
    for (const prompt of [SYSTEM_PROMPT, MEMBER_PROMPT]) expect(prompt).toContain(rules[0]!);
  });

  it('forbids guessing who holds a role in both prompts', () => {
    for (const prompt of [SYSTEM_PROMPT, MEMBER_PROMPT]) expect(prompt).toContain(rules[1]!);
  });

  it('keeps charts and tables in code blocks narrow for phones in both prompts', () => {
    for (const prompt of [SYSTEM_PROMPT, MEMBER_PROMPT]) expect(prompt).toContain(rules[2]!);
  });

  it('asks both prompts to answer a correction directly without ending on an offer', () => {
    for (const prompt of [SYSTEM_PROMPT, MEMBER_PROMPT]) expect(prompt).toContain(rules[3]!);
  });
});
