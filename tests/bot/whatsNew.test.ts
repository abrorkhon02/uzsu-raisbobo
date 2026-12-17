import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { text } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma } from '../helpers/harness';
import { BOT_MENTION, groupText, privateText } from '../helpers/telegram';

const LATEST_NOTE_HTML =
  "<b>What's new in Rais</b>\n\n<b>Notion links and a calmer status</b>\n• Notion page links on app.notion.com stay clickable again.\n• The status line shows only Rais's rotating words; the typing dots at the top show he is working.\n• Rais can search the web, up to 50 searches a person a day, and the sources he cites are clickable.\n• When Rais proposes a change, the card is the whole answer: no extra message.\n\n<b>Voice, live status and safer history</b>\n• Send Rais a voice message, or reply to one with a mention, and he answers what was said. Voice messages up to 5 minutes.\n• While he works, Rais shows what he is doing with a small rotating status.\n• Rais reads photos, images and PDFs you send or reply to.\n• Rais deletes his record of past actions and usage after 24 months.\n• If Rais stops running, the owner gets an alert within about ten minutes.\n• Polls Rais makes with names shown let members add their own options, up to 12 in all.\n• In Rais's answers, only links to Linear, Notion, studentsunion.uz and our own Telegram chats stay clickable; other links show as plain text.";

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_MEMBERS = -1001000000400;
const REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  members: { dailyRequests: 5, maxAnswerTokens: 400 },
};

describe('/whatsnew', () => {
  it('answers an exec with the three newest notes, newest first, without a model call', async () => {
    const h = await createHarness();
    await h.send(privateText(TG.amina, '/whatsnew'));
    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.text).toBe(LATEST_NOTE_HTML);
    expect(sent[0]!.payload.parse_mode).toBe('HTML');
    expect(h.model.requests).toHaveLength(0);
  });

  it('is not answered inside an exec group: the mention goes the ordinary question path', async () => {
    const h = await createHarness();
    h.model.script(text('Ask me later.'));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} /whatsnew`));
    expect(h.tg.messagesTo(GROUP_ID).map((message) => message.payload.text)).not.toContain(LATEST_NOTE_HTML);
    expect(h.model.requests).toHaveLength(1);
  });

  it('does not answer a member with the notes: the text goes the ordinary question path', async () => {
    const h = await createHarness({ register: REGISTER });
    h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
    h.model.script(text('Ask me about UzSU.'));
    await h.send(privateText(TG.member, '/whatsnew'));
    const sent = h.tg.messagesTo(TG.member.id);
    expect(sent.map((message) => message.payload.text)).not.toContain(LATEST_NOTE_HTML);
    expect(h.model.requests).toHaveLength(1);
  });

  it('gives a stranger nothing', async () => {
    const h = await createHarness();
    await h.send(privateText(TG.stranger, '/whatsnew'));
    expect(h.tg.messagesTo(TG.stranger.id)).toHaveLength(0);
  });
});
