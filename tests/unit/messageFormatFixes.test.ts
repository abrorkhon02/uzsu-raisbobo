import { describe, expect, it } from 'vitest';
import { GrammyError } from 'grammy';
import { capDetails, SourceCollector } from '../../src/format/answer';
import { deliverAnswer, editHtmlMessage, sendHtmlPart } from '../../src/format/deliver';
import { DetailsStore } from '../../src/format/detailsStore';
import { htmlToPlain, toTelegramHtml } from '../../src/format/html';
import { splitMessage } from '../../src/text';
import { createLogger } from '../../src/logger';
import { summaryMessage } from '../../src/mail/summarise';
import { cardPlain, cardText, type ActionPayload } from '../../src/tools/actions';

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

describe('plain fallback chunks', () => {
  const rejected = (): Error => Object.assign(Object.create(GrammyError.prototype) as Error, { error_code: 400, description: "Bad Request: can't parse entities: x" });
  // A summary whose plain rendition (links become "title (url)") needs three messages.
  const long = Array.from({ length: 6 }, (_, i) => `<a href="https://e.example/${'x'.repeat(1500)}">t${i}</a>`).join('\n');

  it('reports every chunk id and resumes a failed part at the first unsent chunk', async () => {
    const sent: string[] = [];
    let failOn = 2;
    const api = {
      sendMessage: (_chat: number, text: string, other: { parse_mode?: string }) => {
        if (other.parse_mode === 'HTML') return Promise.reject(rejected());
        if (sent.length === failOn) return Promise.reject(new Error('network'));
        sent.push(text);
        return Promise.resolve({ message_id: 100 + sent.length });
      },
    };
    const heard: Array<[number, number]> = [];
    const progress = { done: 0, onChunk: (id: number, count: number) => { heard.push([id, count]); progress.done = count; } };
    const logger = createLogger('silent');
    await expect(sendHtmlPart(api as never, logger, 5, long, {}, undefined, progress)).rejects.toThrow('network');
    expect(heard).toEqual([[101, 1], [102, 2]]);
    const total = splitMessage(htmlToPlain(long)).length;
    expect(total).toBeGreaterThan(2);

    failOn = -1;
    const lastId = await sendHtmlPart(api as never, logger, 5, long, {}, undefined, progress);
    expect(heard.map(([id]) => id)).toEqual(Array.from({ length: total }, (_, i) => 101 + i));
    expect(lastId).toBe(100 + total);
    expect(sent).toEqual(splitMessage(htmlToPlain(long)));
  });
});

describe('the plain card', () => {
  const payload: ActionPayload = {
    kind: 'add_comment',
    issueId: 'i1',
    identifier: 'OPS-1',
    askerName: 'Amina',
    title: 'T',
    url: 'https://linear.app/x/issue/OPS-1',
    body: 'Done',
  };

  it('puts the status above a quoted comment line "Done"', () => {
    const plain = cardPlain(payload, 'cancelled');
    expect(plain).toContain('✖️ Cancelled\n\n');
    expect(plain.indexOf('✖️ Cancelled')).toBeLessThan(plain.indexOf('> Done'));
    expect(plain.split('\n').filter((line) => line === 'Done')).toEqual([]);
  });
});

describe('htmlToPlain quotes', () => {
  it('prefixes every quoted line', () => {
    expect(htmlToPlain('<blockquote>a\nb</blockquote>')).toBe('> a\n> b');
  });
});

describe('every page the knowledge tools returned', () => {
  it('is kept on the member details entry, cited or not', async () => {
    const api = { sendMessage: () => Promise.resolve({ message_id: 1 }) };
    const store = new DetailsStore();
    await deliverAnswer(
      { api: api as never, logger: createLogger('silent'), placement: { chatId: 5 }, allowed: () => Promise.resolve(true), tier: 'member', askerId: 5, store, now: () => 0 },
      `Summary\n---details---\n${'More detail line.\n'.repeat(80)}`,
      [{ title: 'A', url: 'https://n.example/a', pageId: 'a' }],
      ['a', 'b', 'c', 'd'],
    );
    expect([...store.entries()][0]![1].pageIds).toEqual(['a', 'b', 'c', 'd']);
  });

  it('is collected by the source collector beyond the three sources', () => {
    const collector = new SourceCollector();
    for (const id of ['a', 'b', 'c', 'd']) collector.note('get_knowledge_page', JSON.stringify({ id, title: id, url: `https://n.example/${id}` }), { id });
    expect(collector.sources()).toHaveLength(3);
    expect(collector.pageIds()).toEqual(['a', 'b', 'c', 'd']);
  });
});
