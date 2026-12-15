import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { text, tool } from '../helpers/fakeModel';
import { BOT_MENTION, privateText, topicText } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

describe('logs', () => {
  it('carry event names and counts only: no names, ids, usernames, message text or tool payloads', async () => {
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

    const output = h.logs.join('\n');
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
