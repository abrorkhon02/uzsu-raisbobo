import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { text, tool } from '../helpers/fakeModel';
import { BOT_MENTION, privateText, topicText } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterEach(() => vi.useRealTimers());
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g;

/**
 * The log lines without what a short number turns up in by chance: the
 * timestamp of each line and the random ids.
 */
function searchable(lines: readonly string[]): string {
  return lines
    .map((line) => {
      const { time: _time, ...entry } = JSON.parse(line) as Record<string, unknown>;
      return JSON.stringify(entry).replace(UUID, '<uuid>');
    })
    .join('\n');
}

describe('logs', () => {
  it('carry event names and counts only: no names, ids, usernames, message text or tool payloads', async () => {
    // A millisecond that spells Amina's id, so that every run meets the case a real clock meets by chance.
    vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_007_001 });
    const question = 'please comment on the hall booking secret-question-words';
    const comment = 'secret-comment-words the hall is ours';
    h.model.script(
      tool('get_issue', { identifier: 'OPS-12' }),
      tool('add_comment', { identifier: 'OPS-12', text: comment }),
      text('secret-answer-words card is up'),
    );

    await h.send(topicText(TG.amina, GROUP_ID, 3, `${BOT_MENTION} ${question}`));
    const card = h.tg.cardsIn(GROUP_ID)[0]!;
    await h.press(TG.bek, card, '✅ Do it');
    await h.press(TG.amina, card, '✅ Do it');

    const output = searchable(h.logs);
    expect(output).toContain('action_done');
    for (const forbidden of [
      String(TG.amina.id),
      String(TG.bek.id),
      String(GROUP_ID),
      'Amina',
      'aminak',
      'Bek',
      'secret-question-words',
      'secret-comment-words',
      'secret-answer-words',
      'OPS-12',
      'Book the hall',
      'amina@uzsu.example',
    ]) {
      expect(output).not.toContain(forbidden);
    }
  });

  it('name a tool the model invented only as unknown_tool', async () => {
    h.model.script(tool('exfiltrate_secret_tool_name', { identifier: 'OPS-12' }), text('ok'));

    await h.send(privateText(TG.amina, 'hi'));

    const output = h.logs.join('\n');
    expect(output).toContain('"tool":"unknown_tool"');
    expect(output).not.toContain('exfiltrate');
  });
});
