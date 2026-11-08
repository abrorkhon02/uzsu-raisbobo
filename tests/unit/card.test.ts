import { describe, expect, it } from 'vitest';
import { cardText, type ActionPayload } from '../../src/tools/actions';
import { MAX_COMMENT_CHARS, MAX_NEW_DESCRIPTION_CHARS, MAX_TITLE_CHARS } from '../../src/tools/definitions';
import { singleLine, TELEGRAM_MAX_TEXT, textBlock } from '../../src/text';

const LONG_NAME = 'N'.repeat(64);
const LONG_URL = `https://linear.app/${'w'.repeat(40)}/issue/OPS-12345/${'s'.repeat(80)}`;

describe('card length', () => {
  it('stays under 4096 characters with every field at its longest, in every state', () => {
    const issue: ActionPayload = {
      kind: 'create_issue',
      askerName: LONG_NAME,
      teamId: 't',
      teamName: 'T'.repeat(300),
      title: 't'.repeat(MAX_TITLE_CHARS),
      description: 'd'.repeat(MAX_NEW_DESCRIPTION_CHARS),
      assigneeId: 'u',
      assigneeName: LONG_NAME,
      dueDate: '2026-12-31',
    };
    const comment: ActionPayload = {
      kind: 'add_comment',
      askerName: LONG_NAME,
      issueId: 'i',
      identifier: 'ABCDEFGHIJ-1234567',
      title: 'x'.repeat(1000),
      body: `RaisBobo, for ${LONG_NAME}:\n\n${'c'.repeat(MAX_COMMENT_CHARS)}`,
    };
    for (const payload of [issue, comment]) {
      for (const state of ['pending', 'done', 'failed', 'cancelled', 'expired'] as const) {
        expect(cardText(payload, state, state === 'done' ? LONG_URL : undefined).length).toBeLessThan(TELEGRAM_MAX_TEXT);
      }
    }
    expect(cardText(issue, 'pending')).toContain(`Description:\n${'d'.repeat(MAX_NEW_DESCRIPTION_CHARS)}`);
  });
});

describe('text cleaning', () => {
  const RLO = String.fromCharCode(0x202e);
  const ZWJ = String.fromCharCode(0x200d);
  const NEL = String.fromCharCode(0x85);

  it('singleLine collapses every line break and space run and drops control and format characters', () => {
    expect(singleLine(`  a\r\n b${RLO}\t c${String.fromCharCode(0x2028)}d${ZWJ}e${String.fromCharCode(0)}  `)).toBe('a b c de');
  });

  it('textBlock keeps line breaks as \\n and drops other control and format characters', () => {
    expect(textBlock(`a\r\nb\rc${NEL}d\te${RLO}${ZWJ}${String.fromCharCode(7)}\n`)).toBe('a\nb\nc\nd e');
  });
});
