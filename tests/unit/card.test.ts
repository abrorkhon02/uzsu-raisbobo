import { describe, expect, it } from 'vitest';
import { saveStatus } from '../../src/copy';
import { cardText, type ActionPayload } from '../../src/tools/actions';
import { MAX_COMMENT_CHARS, MAX_NEW_DESCRIPTION_CHARS, MAX_TITLE_CHARS } from '../../src/tools/definitions';
import { singleLine, TELEGRAM_MAX_TEXT, textBlock, visibleLength } from '../../src/text';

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
        const created = state === 'done' ? { url: LONG_URL, identifier: 'OPS-12345' } : undefined;
        expect(visibleLength(cardText(payload, state, created))).toBeLessThan(TELEGRAM_MAX_TEXT);
      }
    }
    expect(cardText(issue, 'pending')).toContain(`<blockquote>${'d'.repeat(MAX_NEW_DESCRIPTION_CHARS)}</blockquote>`);
  });
});

describe('card escaping', () => {
  const base = { askerName: 'Amina', issueId: 'i', identifier: 'OPS-1', url: 'https://linear.app/x/issue/OPS-1' };

  it('keeps markup in a Linear title, a name and a comment as text', () => {
    const comment: ActionPayload = { kind: 'add_comment', ...base, title: 'Fix <b>bold</b> & "q"', body: 'RaisBobo, for Amina:\n\nUse <a href="https://x.test">this</a> & that' };
    expect(cardText(comment, 'pending')).toBe(
      [
        '<b>Comment</b>',
        '',
        '<a href="https://linear.app/x/issue/OPS-1">Fix &lt;b&gt;bold&lt;/b&gt; &amp; &quot;q&quot;</a> <code>OPS-1</code>',
        '<blockquote>Use &lt;a href=&quot;https://x.test&quot;&gt;this&lt;/a&gt; &amp; that</blockquote>',
      ].join('\n'),
    );
    const assign: ActionPayload = { kind: 'assign', ...base, title: 'T', assigneeId: 'u', assigneeName: 'Eve <i>&' };
    expect(cardText(assign, 'cancelled')).toBe(
      ['<b>Assign to Eve &lt;i&gt;&amp;</b>', '', '<a href="https://linear.app/x/issue/OPS-1">T</a> <code>OPS-1</code>', '', '✖️ Cancelled'].join('\n'),
    );
  });

  it('links an issue only over https', () => {
    const due: ActionPayload = { kind: 'set_due_date', ...base, url: 'javascript:alert(1)', title: 'T', dueDate: '2026-12-18' };
    expect(cardText(due, 'pending')).toBe('<b>Move due date to 18 Dec</b>\n\nT <code>OPS-1</code>');
    expect(cardText({ ...due, url: undefined }, 'done')).toBe('<b>Move due date to 18 Dec</b>\n\nT <code>OPS-1</code>\n\n✅ Done');
  });

  it('writes the board text of every end state', () => {
    const due: ActionPayload = { kind: 'set_due_date', ...base, title: 'T', dueDate: null };
    const status = (state: Parameters<typeof cardText>[1]) => cardText(due, state).split('\n\n').at(-1);
    expect(status('done')).toBe('✅ Done');
    expect(status('failed')).toBe('⚠️ Linear did not confirm. Check the issue before retrying.');
    expect(status('cancelled')).toBe('✖️ Cancelled');
    expect(status('expired')).toBe('⏳ Expired');
    expect(status('interrupted')).toBe('⚠️ Interrupted, nothing confirmed. Check Linear before asking again.');
    expect(cardText(due, 'pending')).not.toContain('Expires');
  });

  it('turns a created issue into a link with its key and the board status', () => {
    const created: ActionPayload = { kind: 'create_issue', askerName: 'A', teamId: 't', teamName: 'Events', title: 'Print 40 posters for Bonn', description: null, assigneeId: null, assigneeName: null, dueDate: null };
    expect(cardText(created, 'done', { url: 'https://linear.app/uzsu/issue/DEOP-160', identifier: 'DEOP-160' })).toBe(
      '<b>Create issue in Events</b>\n\n<a href="https://linear.app/uzsu/issue/DEOP-160">Print 40 posters for Bonn</a> <code>DEOP-160</code>\n\n✅ Created',
    );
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

describe('save card status', () => {
  it('says an interrupted save was not confirmed, in save wording without Linear', () => {
    const save: ActionPayload = {
      kind: 'save_fact',
      askerName: 'Amina',
      text: 'The gala budget is 900 EUR.',
      sourceChatId: -1001000000100,
      sourceChatTitle: 'Superheroes',
      sourceMessageId: 501,
      sourceRevision: 0,
      sourceDate: '2026-11-05T10:00:00.000Z',
      visibility: 'exec',
    };
    const shown = cardText(save, 'interrupted');
    expect(shown).toContain('⚠️ Interrupted, save not confirmed. Check before saving again.');
    expect(saveStatus.interrupted).toBe('⚠️ Interrupted, save not confirmed. Check before saving again.');
    expect(shown).not.toContain('Linear');
  });
});
