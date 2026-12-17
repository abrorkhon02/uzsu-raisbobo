import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness as createPlainHarness, TG as PLAIN_TG } from '../../helpers/harness';
import { text } from '../../helpers/fakeModel';
import {
  createHarness,
  GROUP,
  groupText,
  testPrisma,
  TG,
  usingPrisma,
  type Harness,
} from '../../helpers/reminderHarness';
import { BOT_MENTION, callback, privateText } from '../../helpers/telegram';

// How the reminder features sit beside RaisBobo's own question path.

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

describe('private chats', () => {
  it('answers /help, /tasks, /pause and /resume itself and never asks the model', async () => {
    await h.send(privateText(TG.amina, '/help'));
    await h.send(privateText(TG.amina, '/tasks'));
    await h.send(privateText(TG.amina, '/pause 2d'));
    await h.send(privateText(TG.amina, '/resume'));
    expect(h.model.requests).toEqual([]);
    expect(h.tg.textsTo(TG.amina.id)).toHaveLength(4);
  });

  it('leaves /start and every other message to RaisBobo: the model answer as HTML', async () => {
    h.model.script(text('Bek brings the tea.'));
    await h.send(privateText(TG.amina, '/start'));
    await h.send(privateText(TG.amina, 'who brings the tea?'));
    expect(h.model.requests).toHaveLength(1);
    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent[0]!.payload.text).toContain('Assalomu alaykum');
    expect(sent[1]!.payload.text).toBe('Bek brings the tea.');
    expect(sent.map((c) => c.payload.parse_mode)).toEqual(['HTML', 'HTML']);
  });

  it('leaves /whatsnew to RaisBobo: the latest note as HTML, no model call', async () => {
    await h.send(privateText(TG.amina, '/whatsnew'));
    expect(h.model.requests).toEqual([]);
    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.parse_mode).toBe('HTML');
    expect(sent[0]!.payload.text).toContain("<b>What's new in Rais</b>\n\n<b>Notion links and a calmer status</b>\n• Notion page links on app.notion.com stay clickable again.\n• The status line shows only Rais's rotating words; the typing dots at the top show he is working.\n• Rais can search the web, up to 50 searches a person a day, and the sources he cites are clickable.");
  });

  it('gives a stranger the polite line for the four commands, and keeps RaisBobo\'s silence for anything else', async () => {
    await h.send(privateText(TG.stranger, '/tasks'));
    await h.send(privateText(TG.stranger, 'hello'));
    await h.send(privateText(TG.stranger, '/start'));
    expect(h.tg.textsTo(TG.stranger.id)).toEqual(['This bot is for UzSU executives only.']);
    expect(h.model.requests).toEqual([]);
  });
});

describe('the Superheroes group', () => {
  it('handles the commands first, silently, and removes the command', async () => {
    h.tg.reset();
    await h.send(groupText(TG.amina, GROUP.chatId, '/help', GROUP.opsTopic));
    expect(h.model.requests).toEqual([]);
    expect(h.tg.callsOf('deleteMessage')).toHaveLength(1);
    const answer = h.tg.messagesIn(GROUP.chatId, GROUP.opsTopic)[0]!;
    expect(answer.payload.disable_notification).toBe(true);
    expect(String(answer.payload.text)).toContain('Commands in this group');
  });

  it('answers a command addressed to this bot by name the same way', async () => {
    await h.send(groupText(TG.amina, GROUP.chatId, `/help${BOT_MENTION}`, GROUP.opsTopic));
    expect(h.model.requests).toEqual([]);
    expect(h.tg.messagesIn(GROUP.chatId, GROUP.opsTopic)).toHaveLength(1);
  });

  it('still answers a question that mentions the bot, as a reply in HTML', async () => {
    h.model.script(text('Thursday.'));
    await h.send(groupText(TG.amina, GROUP.chatId, `${BOT_MENTION} when is the meetup?`, GROUP.opsTopic));
    expect(h.model.requests).toHaveLength(1);
    const reply = h.tg.messagesIn(GROUP.chatId, GROUP.opsTopic)[0]!;
    expect(reply.payload.text).toBe('Thursday.');
    expect(reply.payload.parse_mode).toBe('HTML');
  });

  it('stays silent for chatter, and leaves every other group', async () => {
    await h.send(groupText(TG.amina, GROUP.chatId, 'good morning all', GROUP.opsTopic));
    expect(h.tg.callsOf('sendMessage')).toEqual([]);
    await h.send(groupText(TG.amina, -1001000000099, '/tasks'));
    expect(h.tg.callsOf('leaveChat').map((c) => c.payload.chat_id)).toEqual([-1001000000099]);
  });

  it('leaves the confirmation-card buttons to RaisBobo\'s own handler: a press it does not know gets its own stale toast', async () => {
    await h.send(callback(TG.amina, GROUP.chatId, 'act:do:00000000-0000-4000-8000-000000000000', 4321));
    expect(h.tg.answers.at(-1)).toEqual({ text: 'This button no longer works.', alert: false });
  });
});

describe('without config/departments.json', () => {
  it('leaves the reminder features off: no composer, /help is the assistant help without a model call', async () => {
    const plain = await createPlainHarness();
    expect(plain.app.reminders).toBeNull();
    plain.tg.setStatus(-1001000000777, PLAIN_TG.amina.id, 'member');
    await plain.send(privateText(PLAIN_TG.amina, '/help'));
    expect(plain.model.requests).toHaveLength(0);
    expect(plain.tg.textsTo(PLAIN_TG.amina.id)).toEqual(['What I can do\nAsk me about UzSU or your Linear tasks, here or with @ in a group. I propose, you press Do it.\n\n/deep: think harder, slower\n/tasks: your open tasks\n/whatsnew: what is new in Rais\n/help: this message']);
  });
});
