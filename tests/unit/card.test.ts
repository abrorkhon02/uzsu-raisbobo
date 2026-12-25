import { describe, expect, it } from 'vitest';
import { saveStatus } from '../../src/copy';
import { cardResultLink, cardResultText, cardText, parsePayload, singleIssueLink, type ActionPayload } from '../../src/tools/actions';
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
      ['<b>Assign to Eve &lt;i&gt;&amp;</b>', '', '<a href="https://linear.app/x/issue/OPS-1">T</a> <code>OPS-1</code>', '', 'Cancelled.'].join('\n'),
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
    expect(status('cancelled')).toBe('Cancelled.');
    expect(status('expired')).toBe('⏳ Not confirmed in time, nothing changed.');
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
      sourceConversationId: null,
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

describe('resolved card results', () => {
  const base = { askerName: 'Amina', issueId: 'i', identifier: 'OPS-12', title: 'Book the hall', url: 'https://linear.app/x/issue/OPS-12' };

  it('prefixes failed, expired and interrupted results with their target', () => {
    const due: ActionPayload = { kind: 'set_due_date', ...base, dueDate: '2026-11-30' };
    expect(cardResultText(due, 'failed')).toBe('OPS-12: ⚠️ Linear did not confirm. Check the issue before retrying.');
    expect(cardResultText(due, 'expired')).toBe('OPS-12: ⏳ Not confirmed in time, nothing changed.');
    expect(cardResultText(due, 'interrupted')).toBe('OPS-12: ⚠️ Interrupted, nothing confirmed. Check Linear before asking again.');
    expect(cardResultText(due, 'done')).toBe('Due date of OPS-12 moved to 30 Nov.');
  });

  const create = (title: string) => ({ action: 'create' as const, teamId: 't', teamName: 'Operations', title, description: null, dueDate: null, assigneeId: null, assigneeName: null });
  const change = (identifier: string) => ({ action: 'update' as const, issueId: identifier, identifier, title: 'Tea', url: `https://linear.app/x/issue/${identifier}`, stateName: 'Done' });
  const list = (...steps: (ReturnType<typeof create> | ReturnType<typeof change>)[]): ActionPayload => ({ kind: 'linear_batch', askerName: 'Amina', steps });
  const link = (identifier: string): string => `<a href="https://linear.app/x/issue/${identifier}">${identifier}</a>`;

  it.each([
    ['expired', list(create('Tea'), create('Hall')), '⏳ Not confirmed in time. 2 tasks were not created. Ask me again for a new card.'],
    ['expired', list(create('Tea')), '⏳ Not confirmed in time. 1 task was not created. Ask me again for a new card.'],
    ['expired', list(create('Tea'), change('OPS-1')), '⏳ Not confirmed in time. 2 changes were not made. Ask me again for a new card.'],
    ['expired', list(change('OPS-1')), '⏳ Not confirmed in time. 1 change was not made. Ask me again for a new card.'],
    ['interrupted', list(create('Tea'), change('OPS-1'), create('Hall'), change('OPS-2')), `Interrupted: some of these changes may already be in Linear, check them: ${link('OPS-1')}, ${link('OPS-2')}, Tea, Hall`],
    ['interrupted', list(create('Tea')), 'Interrupted: some of these changes may already be in Linear, check them: Tea'],
    [
      'interrupted',
      list(change('OPS-1'), ...Array.from({ length: 13 }, (_, index) => create(`T${index + 1}`))),
      `Interrupted: some of these changes may already be in Linear, check them: ${link('OPS-1')}, T1, T2, T3, T4, T5, T6, T7, T8, T9, T10 and 3 more`,
    ],
  ] as const)('ends a list without results as one line when it %s', (state, payload, line) => {
    expect(cardResultText(payload, state)).toBe(line);
  });

  it.each(['expired', 'cancelled', 'interrupted'] as const)('says nothing of what was not on a list that is %s', (state) => {
    const ended = cardResultText({ ...list(create('Tea'), create('Hall')), notIncluded: 'the budget' } as ActionPayload, state);

    expect(ended).not.toBe('');
    expect(ended).not.toContain('the budget');
  });

  it.each(['failed', 'interrupted'] as const)('still says what was not on a list that %s with some steps done', (state) => {
    const ended = cardResultText({ ...list(create('Tea'), create('Hall')), notIncluded: 'the budget' } as ActionPayload, state, undefined, undefined, undefined, [{ state: 'done', identifier: 'OPS-1' }, { state: 'failed' }]);

    expect(ended.split('\n').at(-1)).toBe('Not included: the budget');
  });

  it('reads a list stored before the note existed, and one with it', () => {
    const { steps } = list(create('Tea')) as { steps: unknown[] };
    const old = { kind: 'linear_batch', askerName: 'Amina', steps };

    expect(parsePayload(old)).toEqual(old);
    expect(parsePayload({ ...old, notIncluded: 'the budget' })).toEqual({ ...old, notIncluded: 'the budget' });
  });

  it('ends the card of one task for several people with the note', () => {
    const forPeople = ['Ana', 'Bek'].map((name) => ({ ...create('Tea'), assigneeId: name, assigneeName: name }));

    expect(cardText({ kind: 'linear_batch', askerName: 'Amina', steps: forPeople, notIncluded: 'the budget' }, 'pending')).toBe('New task for 2 people\n<b>Tea</b>\nOperations · no date\nAna, Bek\nNot included: the budget');
  });

  it('counts only the changes the press was to make', () => {
    expect(cardResultText({ ...list(create('Tea'), create('Hall'), change('OPS-1')), leftOut: [3] } as ActionPayload, 'expired')).toBe(
      '⏳ Not confirmed in time. 2 tasks were not created. Ask me again for a new card.',
    );
  });

  it('falls back to one line when an update carries no fields or changes', () => {
    const emptyIssue: ActionPayload = { kind: 'update_issue', ...base };
    expect(cardResultText(emptyIssue, 'done')).toBe('Updated OPS-12.');
    const emptyPerson: ActionPayload = { kind: 'update_person', askerName: 'Amina', personId: 'person-1', personName: 'Amina K.', changes: [] };
    expect(cardResultText(emptyPerson, 'done')).toBe('Updated Amina K.');
  });

  it('gives a partial Notion append its page name and Open page button', () => {
    const append: ActionPayload = {
      kind: 'notion_append',
      askerName: 'Amina',
      workspace: 'DE',
      targetId: 'page-de',
      targetTitle: 'Spring event',
      targetUrl: 'https://www.notion.so/page-de',
      text: 'Whole text',
    };
    const partial = { url: 'https://www.notion.so/page-de', identifier: 'page-de' };
    expect(cardResultText(append, 'done', partial, undefined, 'partial')).toBe(
      'Spring event: ⚠️ Partly written to Notion: a later part failed. Check the page before retrying.',
    );
    expect(cardResultLink(append, 'done', partial)).toEqual({ label: 'Open page', url: 'https://www.notion.so/page-de' });
  });
});

describe('the Open button of a pending card', () => {
  const ref = { issueId: 'i', identifier: 'OPS-1', title: 'T', url: 'https://linear.app/x/issue/OPS-1' };

  it('opens the one existing issue of a single-issue card when its link is safe', () => {
    expect(singleIssueLink({ kind: 'set_due_date', askerName: 'Amina', ...ref, dueDate: '2026-12-18' })).toEqual({
      label: 'Open OPS-1',
      url: 'https://linear.app/x/issue/OPS-1',
    });
    expect(singleIssueLink({ kind: 'linear_batch', askerName: 'Amina', steps: [{ action: 'update', ...ref, stateId: 's' }] })).toEqual({
      label: 'Open OPS-1',
      url: 'https://linear.app/x/issue/OPS-1',
    });
  });

  it('gives no Open button without a safe link, for several issues, a new issue or another kind', () => {
    expect(singleIssueLink({ kind: 'set_due_date', askerName: 'Amina', ...ref, url: undefined, dueDate: null })).toBeNull();
    expect(singleIssueLink({ kind: 'set_due_date', askerName: 'Amina', ...ref, url: 'javascript:alert(1)', dueDate: null })).toBeNull();
    expect(singleIssueLink({ kind: 'linear_batch', askerName: 'Amina', steps: [{ action: 'update', ...ref, stateId: 's' }, { action: 'update', ...ref, issueId: 'i2', identifier: 'OPS-2', stateId: 's' }] })).toBeNull();
    expect(
      singleIssueLink({ kind: 'create_issue', askerName: 'Amina', teamId: 't', teamName: 'T', title: 'New', description: null, assigneeId: null, assigneeName: null, dueDate: null }),
    ).toBeNull();
    expect(
      singleIssueLink({
        kind: 'save_fact',
        sourceConversationId: null,
        askerName: 'Amina',
        text: 'Fact',
        sourceChatId: 1,
        sourceChatTitle: null,
        sourceMessageId: 2,
        sourceRevision: 0,
        sourceDate: '2026-12-18T10:00:00.000Z',
      }),
    ).toBeNull();
  });
});

describe('the step line of an existing issue', () => {
  it('has the title behind the key, escaped, cut and without an address, and only the key when no title was kept', () => {
    const issue = { issueId: 'i', url: 'https://linear.app/example/issue/OPS-1' };
    const card = cardText(
      {
        kind: 'linear_batch',
        askerName: 'Amina',
        steps: [
          { action: 'update', ...issue, identifier: 'OPS-1', title: 'Tea <b>& kites</b>', stateName: 'Done' },
          { action: 'comment', ...issue, identifier: 'OPS-2', title: 'Write to bek@example.test', body: 'Sent.' },
          { action: 'update', ...issue, identifier: 'OPS-3', title: 'y'.repeat(121), stateName: 'Done' },
          { action: 'update', ...issue, identifier: 'OPS-4', title: '', stateName: 'Done' },
        ],
      },
      'pending',
    );

    const key = (identifier: string): string => `<a href="https://linear.app/example/issue/OPS-1">${identifier}</a>`;
    expect(card.split('\n').slice(1)).toEqual([
      `1. Change ${key('OPS-1')} <b>Tea &lt;b&gt;&amp; kites&lt;/b&gt;</b>`,
      'Move to Done',
      `2. Comment on ${key('OPS-2')} <b>Write to [redacted email]</b>`,
      '<blockquote expandable>Sent.</blockquote>',
      `3. Change ${key('OPS-3')} <b>${'y'.repeat(119)}…</b>`,
      'Move to Done',
      `4. Change ${key('OPS-4')}`,
      'Move to Done',
    ]);
  });
});
