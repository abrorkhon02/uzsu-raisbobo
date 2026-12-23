import { afterAll, describe, expect, it } from 'vitest';
import { CHECK_RULE, RECENT_BLOCK } from '../../src/model/prompt';
import { text } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, MINUTE, testPrisma, TG, usingPrisma } from '../helpers/harness';
import { BOT_MENTION, groupText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

describe('the current message of a group turn', () => {
  it('is labelled as the asker\'s own and placed after a window that ends with another person\'s message', async () => {
    const h = await createHarness();
    h.model.script(text('Noted.'));
    await h.rawStore.recordChatMessage({
      chatId: GROUP_ID,
      conversationId: null,
      threadId: null,
      messageId: 600_001,
      senderId: TG.bek.id,
      senderName: 'Bek',
      chatTitle: 'Superheroes',
      date: new Date(h.now.value.getTime() - MINUTE),
      text: "I don't mind",
    });

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} save the last 2 suggestions, assignee is me`));

    const content = h.model.requests[0]!.messages.at(-1)!.content;
    expect(content).toEqual([
      { type: 'text', text: 'Today is Sunday, 2026-11-08, 13:00, UTC+01:00 (Europe/Berlin). The person asking is Amina. Model joke for this turn: GPT 6.3 Astra.' },
      {
        type: 'text',
        text: `${RECENT_BLOCK}\n[2026-11-08 12:59 Bek] I don't mind`,
      },
      {
        type: 'text',
        text: `${CHECK_RULE}\n\n` + 'The next block is the current message, written by Amina, the person asking: it is the request, and "me" and "I" in it mean Amina. The chat messages above it are earlier ones, possibly written by other people.',
      },
      { type: 'text', text: 'save the last 2 suggestions, assignee is me' },
    ]);
  });
});
