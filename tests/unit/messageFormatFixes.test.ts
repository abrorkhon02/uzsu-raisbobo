import { describe, expect, it } from 'vitest';
import { GrammyError } from 'grammy';
import { capDetails } from '../../src/format/answer';
import { editHtmlMessage, sendHtmlPart } from '../../src/format/deliver';
import { sendAnswer } from '../helpers/sendAnswer';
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

  it('is sent as an answer instead of nothing', async () => {
    const sent: string[] = [];
    const api = { sendMessage: (_chat: number, text: string) => Promise.resolve({ message_id: sent.push(text) }) };
    await sendAnswer(api as never, { tier: 'exec', links: { telegram: { chatIds: [], usernames: [], invites: [] }, asker: '' } }, '|---|---|');
    expect(sent).toEqual(['|---|---|']);
  });

  it('never leaves a mail message as a count alone', () => {
    expect(summaryMessage('IT', 2, 0, '|---|', { chatIds: [], usernames: [], invites: [] })).toBe('<b>IT inbox</b> · 2 new\n\n|---|');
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
  it('never cuts a spoiler line open, so its text cannot show', () => {
    expect(capDetails(`||${'x'.repeat(1201)}||`, 1200)).toBe('…');
    expect(capDetails(`||secret||\n${'x'.repeat(1201)}`, 1200)).toBe('||secret||\n…');
    expect(capDetails(`|||secret|| ${'x'.repeat(1201)}`, 1200)).not.toBe('…');
  });

  it('closes an open fence before the ellipsis so the pre stays whole', () => {
    const text = ['```', ...Array.from({ length: 30 }, (_, i) => `row ${i} ${'x'.repeat(10)}`)].join('\n');
    const capped = capDetails(text, 200);
    expect(capped.endsWith('\n```\n…')).toBe(true);
    expect(toTelegramHtml(capped)).toMatch(/<pre>[\s\S]*<\/pre>\n…$/);
  });

  it('drops an opening fence as the last kept line instead of emitting an empty pre', () => {
    expect(capDetails(`\`\`\`\n${'x'.repeat(200)}`, 100)).toBe('…');
    expect(capDetails(`\`\`\`text\n${'x'.repeat(200)}`, 100)).toBe('…');
    expect(capDetails(`Intro\n\`\`\`\n${'x'.repeat(200)}`, 100)).toBe('Intro…');
  });

  it('keeps a code block closed when the cut falls right after it', () => {
    const cut = capDetails(`\`\`\`\nnpm run fair\n\`\`\`\n${'x'.repeat(200)}`, 100);
    expect(cut).toBe('```\nnpm run fair\n```\n…');
    expect(toTelegramHtml(cut)).toBe('<pre>npm run fair</pre>\n…');
  });

  it('closes a code block whose last kept line ends with two bars', () => {
    expect(capDetails(`\`\`\`\nseat ||\n${'x'.repeat(200)}`, 100)).toBe('```\nseat ||\n```\n…');
  });

  it('keeps a spoiler hidden when the opening fence after it is dropped', () => {
    expect(capDetails(`||joke||\n\`\`\`\n${'x'.repeat(200)}`, 100)).toBe('||joke||\n…');
  });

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
    expect(plain).toContain('Cancelled.\n\n');
    expect(plain.indexOf('Cancelled.')).toBeLessThan(plain.indexOf('> Done'));
    expect(plain.split('\n').filter((line) => line === 'Done')).toEqual([]);
  });
});

describe('htmlToPlain quotes', () => {
  it('prefixes every quoted line, expandable quotes included', () => {
    expect(htmlToPlain('<blockquote>a\nb</blockquote>')).toBe('> a\n> b');
    expect(htmlToPlain('s\n\n<blockquote expandable><b>a</b>\nb</blockquote>')).toBe('s\n\n> a\n> b');
  });
});

describe('plain fallback chunks', () => {
  const rejected = (): Error => Object.assign(Object.create(GrammyError.prototype) as Error, { error_code: 400, description: "Bad Request: can't parse entities: x" });
  // A summary whose plain rendition (links become "title (url)") needs three messages.
  const long = Array.from({ length: 6 }, (_, i) => `<a href="https://e.example/${'x'.repeat(1500)}">t${i}</a>`).join('\n');

  it('reports every chunk id and stops before the next chunk once access is gone', async () => {
    const sent: string[] = [];
    const api = {
      sendMessage: (_chat: number, text: string, other: { parse_mode?: string }) => {
        if (other.parse_mode === 'HTML') return Promise.reject(rejected());
        sent.push(text);
        return Promise.resolve({ message_id: 100 + sent.length });
      },
    };
    const heard: number[] = [];
    const logger = createLogger('silent');
    expect(splitMessage(htmlToPlain(long)).length).toBe(3);

    let checks = 0;
    const lastId = await sendHtmlPart(api as never, logger, 5, long, {}, undefined, { onSent: (id) => heard.push(id), allowed: () => Promise.resolve((checks += 1) < 3) });
    expect(heard).toEqual([101, 102]);
    expect(lastId).toBe(102);
    expect(sent).toEqual(splitMessage(htmlToPlain(long)).slice(0, 2));
  });

  it('sends no plain fallback when access is gone by the time the markup is refused', async () => {
    const sent: string[] = [];
    const api = {
      sendMessage: (_chat: number, text: string, other: { parse_mode?: string }) => {
        if (other.parse_mode === 'HTML') return Promise.reject(rejected());
        sent.push(text);
        return Promise.resolve({ message_id: 100 + sent.length });
      },
    };

    const lastId = await sendHtmlPart(api as never, createLogger('silent'), 5, long, {}, undefined, { allowed: () => Promise.resolve(false) });

    expect(lastId).toBe(0);
    expect(sent).toEqual([]);
  });
});
