import { describe, expect, it } from 'vitest';
import {
  MEMBER_NOTION_PROMPT,
  MEMBER_PROMPT,
  NOTION_PROMPT,
  OFFICER_PROMPT,
  OFFICER_UNLINKED_PROMPT,
  SYSTEM_PROMPT,
  memberSystemBlocks,
  officerSystemBlocks,
  systemBlocks,
} from '../../src/model/prompt';

const ROLES = 'Roles: never put a person into a role by guess. A role without a confirmed holder is shown as "not named".';
const CORRECTIONS =
  'Corrections: when the person points out a mistake or clearly wants the corrected version, give the corrected answer in the same reply. Never end by offering to do it ("Say the word", "Want me to..."), unless the next step needs a confirmation card or changes something outside the chat.';
const FENCES =
  'No headings, no tables in normal text, no HTML. For a chart, tree or table use a fenced code block (three backticks alone on their own lines) at most 32 characters wide, since most people read on a phone; nothing else goes in a fence.';
const STRUCTURE_EXEC =
  'Structure questions: for a question about a structure, org chart, leadership or who holds a role, first open the page whose title is or contains \'Structure\' for that branch (search the knowledge index for it), then the leadership pages. Name the page you used.';
const STRUCTURE_MEMBER =
  'Structure questions: for a question about a structure, org chart, leadership or who holds a role, first open the page whose title is or contains \'Structure\' for that branch (search the knowledge index for it), then the leadership pages you can see. Name the page you used.';

describe('prompt wording: structure, roles, charts and corrections', () => {
  it('forbids guessing who holds a role in every prompt', () => {
    for (const prompt of [SYSTEM_PROMPT, MEMBER_PROMPT, OFFICER_PROMPT, OFFICER_UNLINKED_PROMPT]) expect(prompt).toContain(ROLES);
  });

  it('asks every prompt to answer a correction directly without ending on an offer', () => {
    for (const prompt of [SYSTEM_PROMPT, MEMBER_PROMPT, OFFICER_PROMPT, OFFICER_UNLINKED_PROMPT]) expect(prompt).toContain(CORRECTIONS);
  });

  it('allows narrow fenced charts, trees and tables in the Format rule of both tiers and keeps tables out of normal text', () => {
    for (const prompt of [SYSTEM_PROMPT, MEMBER_PROMPT]) {
      expect(prompt).toContain(FENCES);
      expect(prompt).not.toContain('Narrow charts');
    }
  });

  it('puts the Structure questions rule only in the Notion knowledge part', () => {
    expect(NOTION_PROMPT).toContain(STRUCTURE_EXEC);
    expect(MEMBER_NOTION_PROMPT).toContain(STRUCTURE_MEMBER);
    for (const prompt of [SYSTEM_PROMPT, MEMBER_PROMPT, OFFICER_PROMPT, OFFICER_UNLINKED_PROMPT]) expect(prompt).not.toContain('Structure questions');
    expect(JSON.stringify(systemBlocks(null, false))).not.toContain('Structure questions');
    expect(JSON.stringify(memberSystemBlocks(null, false))).not.toContain('Structure questions');
    expect(JSON.stringify(officerSystemBlocks(null, false))).not.toContain('Structure questions');
    expect(JSON.stringify(systemBlocks(null, true))).toContain(STRUCTURE_EXEC);
    expect(JSON.stringify(memberSystemBlocks(null, true))).toContain(STRUCTURE_MEMBER);
    expect(JSON.stringify(officerSystemBlocks(null, true))).toContain(STRUCTURE_MEMBER);
    expect(JSON.stringify(officerSystemBlocks(null, true, false))).toContain(STRUCTURE_MEMBER);
  });
});
