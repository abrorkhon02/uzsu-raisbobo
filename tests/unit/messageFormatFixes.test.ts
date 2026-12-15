import { describe, expect, it } from 'vitest';
import { capDetails } from '../../src/format/answer';
import { deliverAnswer, editHtmlMessage } from '../../src/format/deliver';
import { DetailsStore } from '../../src/format/detailsStore';
import { toTelegramHtml } from '../../src/format/html';
import { createLogger } from '../../src/logger';
import { summaryMessage } from '../../src/mail/summarise';
import { cardText, type ActionPayload } from '../../src/tools/actions';

describe('code inside bold, italic and links', () => {
  it('keeps the text and drops the backticks, never nesting code', () => {
    expect(toTelegramHtml('**see `x`**')).toBe('<b>see x</b>');
    expect(toTelegramHtml('[`cmd`](https://a.b)')).toBe('<a href="https://a.b">cmd</a>');
    expect(toTelegramHtml('# Use `npm`')).toBe('<b>Use npm</b>');
    expect(toTelegramHtml('_run `a<b`_')).toBe('<i>run a&lt;b</i>');
  });

  it('still renders code outside them', () => {
    expect(toTelegramHtml('run `npm` now')).toBe('run <code>npm</code> now');
  });
});

describe('text that renders to nothing', () => {
  it('falls back to the escaped original', () => {
    expect(toTelegramHtml('|---|---|')).toBe('|---|---|');
    expect(toTelegramHtml('| - | : |\n|---|---|')).toBe('| - | : |\n|---|---|');
    expect(toTelegramHtml('   ')).toBe('');
  });

  it('is sent by deliverAnswer instead of nothing', async () => {
    const sent: string[] = [];
    const api = { sendMessage: (_chat: number, text: string) => Promise.resolve({ message_id: sent.push(text) }) };
    await deliverAnswer(
      { api: api as never, logger: createLogger('silent'), placement: { chatId: 5 }, allowed: () => Promise.resolve(true), tier: 'exec', askerId: 5, store: new DetailsStore(), now: () => 0 },
      '|---|---|',
      [],
    );
    expect(sent).toEqual(['|---|---|']);
  });

  it('never leaves a mail message as a count alone', () => {
    expect(summaryMessage('IT', 2, 0, '|---|')).toBe('<b>IT inbox</b> · 2 new\n\n|---|');
  });
});

describe('an edit refused as HTML', () => {
  it('goes out as plain text cut to 4096 characters', async () => {
    const edits: string[] = [];
    const api = {
      editMessageText: (_chat: number, _id: number, text: string, other: { parse_mode?: string }) => {
        if (other.parse_mode === 'HTML') return Promise.reject(Object.assign(new Error('x'), { error_code: 400 }));
        edits.push(text);
        return Promise.resolve(true);
      },
    };
    const { GrammyError } = await import('grammy');
    const refusing = {
      editMessageText: (chat: number, id: number, text: string, other: { parse_mode?: string }) =>
        other.parse_mode === 'HTML'
          ? Promise.reject(new GrammyError('x', { ok: false, error_code: 400, description: "Bad Request: can't parse entities" }, 'editMessageText', {}))
          : api.editMessageText(chat, id, text, other),
    };
    const html = Array.from({ length: 60 }, () => `<a href="https://example.com/${'x'.repeat(100)}">t</a>`).join('\n');
    await editHtmlMessage(refusing as never, createLogger('silent'), 1, 2, html);
    expect(edits).toHaveLength(1);
    expect(edits[0]!.length).toBeLessThanOrEqual(4096);
  });
});

describe('capDetails without a line break', () => {
  it('does not cut an emoji in two', () => {
    const cut = capDetails(`${'a'.repeat(5)}😀${'b'.repeat(10)}`, 7);
    expect(cut).toBe('aaaaa…');
    expect(/[\ud800-\udbff](?![\udc00-\udfff])/.test(cut)).toBe(false);
  });
});

describe('the year on a card date', () => {
  const due: ActionPayload = { kind: 'set_due_date', askerName: 'A', issueId: 'i', identifier: 'OPS-1', title: 'T', dueDate: '2027-12-18' };
  const created: ActionPayload = { kind: 'create_issue', askerName: 'A', teamId: 't', teamName: 'Ops', title: 'T', description: null, assigneeId: null, assigneeName: null, dueDate: '2027-12-18' };

  it('shows the year when it is not the current one', () => {
    expect(cardText(due, 'pending', undefined, '2026-12-15')).toContain('Move due date to 18 Dec 2027</b>');
    expect(cardText(created, 'pending', undefined, '2026-12-15')).toContain('due 18 Dec 2027');
  });

  it('leaves the year out in the current one', () => {
    expect(cardText({ ...due, dueDate: '2026-12-18' }, 'pending', undefined, '2026-12-15')).toContain('Move due date to 18 Dec</b>');
    expect(cardText({ ...created, dueDate: '2026-12-18' }, 'pending', undefined, '2026-12-15')).toContain('due 18 Dec');
    expect(cardText({ ...created, dueDate: '2026-12-18' }, 'pending', undefined, '2026-12-15')).not.toContain('2026');
  });
});
