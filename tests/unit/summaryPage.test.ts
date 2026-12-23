import { toTelegramHtml } from '../../src/format/html';
import { describe, expect, it } from 'vitest';
import { keepAnswer } from '../../src/bot/keepAnswer';
import { unaskedPolicy } from '../../src/format/links';
import { createLogger } from '../../src/logger';
import type { AnswerRow } from '../../src/memory/chatMemory';
import { firstPart, hasSummaryHeader, summaryHeader, summaryLine } from '../../src/summaries/summaryPage';
import type { AnswerPage } from '../../src/store/types';

const ASKER = 501;
const CHAT = -1001000000701;

/** Keeps one answer in a list of pages and a list of rows. */
async function keep(options: { markdown: string; page?: boolean; storeFails?: boolean; sourceChatIds?: readonly number[]; carriesPage?: boolean }) {
  const pages: AnswerPage[] = [];
  const rows: AnswerRow[] = [];
  const lines: string[] = [];
  const logger = createLogger('trace', { write: (line: string) => void lines.push(line) });
  const kept = await keepAnswer(
    {
      store: {
        createAnswerPage: (page) => {
          if (options.storeFails === true) return Promise.reject(new Error('database down'));
          pages.push(page);
          return Promise.resolve();
        },
      },
      memory: { recordAnswer: (row) => Promise.resolve(void rows.push(row)) },
      logger,
      clock: () => new Date('2026-12-22T10:00:00Z'),
    },
    {
      tier: 'exec',
      rank: 'exec',
      summary: { line: 'Summary: DE InfoCom, 20 to 22 Dec 2026', sourceChatIds: options.sourceChatIds ?? [CHAT] },
      page: options.page === false ? null : { markdown: options.markdown, links: unaskedPolicy(), chatId: ASKER, askerId: ASKER, threadId: null, posted: false, question: 'What happened?' },
      row: { chatId: ASKER, conversationId: null, threadId: null, chatTitle: null, replyTo: 7, askerId: ASKER },
    },
  );
  await kept.record(8, options.markdown, { page: options.carriesPage ?? true, sources: true });
  return { kept, pages, rows, logged: lines.join('') };
}

describe('what is kept of a chat summary', () => {
  it('stores a short summary as a summary page of its chat and a row that holds only the neutral line', async () => {
    const { kept, pages, rows, logged } = await keep({ markdown: 'Amina paints the ladder.' });

    expect(pages).toMatchObject([{ kind: 'summary', sourceChatIds: [CHAT], requiredTier: 'exec', posted: false, markdown: 'Amina paints the ladder.' }]);
    expect(rows).toMatchObject([{ messageId: 8, text: 'Summary: DE InfoCom, 20 to 22 Dec 2026', pageId: pages[0]!.id }]);
    expect(kept.page?.summary).toBe('Amina paints the ladder.');
    expect(JSON.stringify(rows)).not.toContain('ladder');
    expect(logged).not.toContain('ladder');
  });

  it('keeps no row when the page cannot be stored', async () => {
    const { kept, rows } = await keep({ markdown: 'Amina paints the ladder.', storeFails: true });

    expect(kept.page).toBeNull();
    expect(rows).toEqual([]);
  });

  it('keeps no row for a message that does not carry the page', async () => {
    const { pages, rows } = await keep({ markdown: 'Amina paints the ladder.', carriesPage: false });

    expect(pages).toHaveLength(1);
    expect(rows).toEqual([]);
  });

  it('keeps no row when pages are off', async () => {
    const { rows } = await keep({ markdown: 'Amina paints the ladder.', page: false });

    expect(rows).toEqual([]);
  });

  it('stores nothing for a summary that names no chat, whose page could never open', async () => {
    const { kept, pages, rows } = await keep({ markdown: 'Amina paints the ladder.', sourceChatIds: [] });

    expect(kept.page).toBeNull();
    expect(pages).toEqual([]);
    expect(rows).toEqual([]);
  });
});

describe('the first part of a summary', () => {
  it.each(['## Costs', '**Costs**', 'TL;DR', '**Costs:**\n\n### Hall B'])('leaves out the heading %j when its text is cut off', (heading) => {
    const line = 'x'.repeat(300);
    expect(firstPart(`${line}\n\n${heading}\n\n${'y'.repeat(400)}`)).toBe(`${line}…`);
  });

  it('keeps a heading at its start together with the words after it', () => {
    expect(firstPart(`## Costs\n\n${'word '.repeat(200)}`)).toBe(`## Costs\n\n${'word '.repeat(117).trim()}…`);
  });

  it('is the whole text up to 600 characters and ends at a line above that', () => {
    const line = 'x'.repeat(299);
    expect(firstPart(`${line}\n${'y'.repeat(300)}`)).toBe(`${line}\n${'y'.repeat(300)}`);
    expect(firstPart(`${line}\n${'y'.repeat(301)}`)).toBe(`${line}…`);
  });

  it('cuts one long paragraph at a word instead of dropping it, and leaves no bold open', () => {
    const cut = firstPart(`Summary of DE InfoCom:\n\n${'word '.repeat(110)}**${'bold '.repeat(60)}**`);

    expect(cut).toBe(`Summary of DE InfoCom:\n\n${'word '.repeat(110).trimEnd()}…`);
  });

  const LINE = 'x'.repeat(300);

  it('keeps a spoiler hidden when the heading after it is left out', () => {
    const cut = firstPart(`${LINE}\n\n||the joke||\n\n## Next\n\n${'y'.repeat(400)}`);

    expect(cut).toBe(`${LINE}\n\n||the joke||\n…`);
    expect(toTelegramHtml(cut)).toBe(`${LINE}\n\n<tg-spoiler>the joke</tg-spoiler>\n…`);
  });

  it('keeps a code block closed when the heading after it is left out', () => {
    const cut = firstPart(`${LINE}\n\n\`\`\`\nnpm run fair\n\`\`\`\n\n## Next\n\n${'y'.repeat(400)}`);

    expect(cut).toBe(`${LINE}\n\n\`\`\`\nnpm run fair\n\`\`\`\n…`);
    expect(toTelegramHtml(cut)).toBe(`${LINE}\n\n<pre>npm run fair</pre>\n…`);
  });

  it('closes a code block when a long line in it is cut at a word', () => {
    const cut = firstPart(`Hi.\n\`\`\`\nrun \`${'a '.repeat(400)}\n\`\`\``);

    expect(cut).toBe(`Hi.\n\`\`\`\nrun \`${'a '.repeat(293).trimEnd()}\n\`\`\`\n…`);
  });
});

describe('the neutral line of a summary', () => {
  it('is one line whatever the title holds', () => {
    expect(summaryLine({ title: 'Info\nCom', period: '22 Dec 2026' })).toBe('Summary: Info Com, 22 Dec 2026');
  });
});

describe('the header of a sent summary', () => {
  it('is one line whatever the title holds, so it is found again', () => {
    expect(summaryHeader(' Info\nCom ', 'en')).toBe('Summary of Info Com:');
  });

  it('is found only on a first line of its own', () => {
    expect(hasSummaryHeader('Summary of DE InfoCom:\n\nAmina paints.')).toBe(true);
    expect(hasSummaryHeader('Summary of the chat:\n\nAmina paints.')).toBe(true);
    expect(hasSummaryHeader('Zusammenfassung von DE InfoCom:\n\nAmina malt.')).toBe(true);
    expect(hasSummaryHeader('Сводка чата DE InfoCom:\n\nАмина рисует.')).toBe(true);
    expect(hasSummaryHeader('DE InfoCom chati xulosasi:\n\nAmina chizadi.')).toBe(true);
    expect(hasSummaryHeader('From a chat summary:\n\nAmina paints.')).toBe(true);
    expect(hasSummaryHeader('Summary of DE InfoCom: Amina paints.')).toBe(false);
    expect(hasSummaryHeader('Here it is.\nSummary of DE InfoCom:\n\nAmina paints.')).toBe(false);
  });
});
