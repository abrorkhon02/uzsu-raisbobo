import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { whatsNewPageFor, whatsNewPageFromCallback } from '../../src/copy';
import { latestNotes, PATCH_NOTES, formatNoteDate } from '../../src/patchNotes';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, callback, groupText, privateText } from '../helpers/telegram';

const HEADER = "<b>What's new in Rais</b>";
const FIRST_PAGE = whatsNewPageFor('')!;
const SECOND_PAGE = whatsNewPageFromCallback('wn:2')!;
const FIRST_HTML = FIRST_PAGE.html;
const SECOND_HTML = SECOND_PAGE.html;
const NEWEST_NOTE_HTML = [
  '<b>Rais 0.40</b> · 26 Dec 2026 · A calmer chat',
  '<blockquote expandable>• The actions of every message now stand right under it, on answers of Rais and on your own messages, with no tap first.',
  '• A tap on a message no longer lifts or moves it.',
  '• The popup about your Telegram chat no longer shows when the card is already in front of you.',
  '• Rais takes every request for the developer, with no daily limit.',
  '• Text made for copying has its own copy button, and its words wrap instead of running off the side.',
  '• A copied picture can be pasted into the message field, on Android too.',
  '• With pictures or files attached, the microphone stands beside the send button, and they go with your voice message.',
  '• Tap a picture to see it full screen, then pinch or double tap to zoom. This works until you close the app.',
  '• On Android, voice messages recorded one after another ask for the microphone only once. It is asked again after you leave the app or after 10 minutes.</blockquote>',
].join('\n');

const VERSION_0_1_HTML = [
  HEADER,
  '',
  '<b>Rais 0.1</b> · 9 Dec 2026 · The member chat door',
  '<blockquote expandable>• Rais now minds the UzSU Germany member chat door: he welcomes new members, takes their Done button, sends the 48 hour reminder and tidies up his messages.</blockquote>',
].join('\n');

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

const sentTexts = (h: Harness, chatId: number): string[] =>
  h.tg.messagesTo(chatId).map((message) => String(message.payload.text));

const buttonsOf = (h: Harness, chatId: number, messageId: number) => h.tg.message(chatId, messageId).buttons;

describe('/whatsnew', () => {
  it('answers an exec in a private chat with the 5 newest versions collapsed and a page button, without a model call', async () => {
    const h = await createHarness();
    await h.send(privateText(TG.amina, '/whatsnew'));
    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.parse_mode).toBe('HTML');
    expect(String(sent[0]!.payload.text)).toBe(FIRST_HTML);
    expect(FIRST_HTML.startsWith(`${HEADER} · 1/8\n\n`)).toBe(true);
    expect(FIRST_HTML).toContain(NEWEST_NOTE_HTML);
    expect(FIRST_HTML.split('<blockquote expandable>')).toHaveLength(6);
    expect(buttonsOf(h, TG.amina.id, sent[0]!.messageId!)).toEqual([{ text: 'Older ›', data: 'wn:2' }]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('answers a non-exec member in a group with the first page, also as a plain command', async () => {
    const h = await createHarness({ register: REGISTER });
    h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
    await h.send(groupText(TG.member, DE_MEMBERS, '/whatsnew'));
    const sent = h.tg.messagesTo(DE_MEMBERS);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.parse_mode).toBe('HTML');
    expect(String(sent[0]!.payload.text)).toBe(FIRST_HTML);
    expect(buttonsOf(h, DE_MEMBERS, sent[0]!.messageId!)).toEqual([{ text: 'Older ›', data: 'wn:2' }]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('answers /whatsnew@botname in an exec group without a model call', async () => {
    const h = await createHarness();
    await h.send(groupText(TG.amina, GROUP_ID, '/whatsnew@raisbobo_test_bot'));
    expect(sentTexts(h, GROUP_ID)).toEqual([FIRST_HTML]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('answers a mention followed by /whatsnew in an exec group', async () => {
    const h = await createHarness();
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} /whatsnew`));
    expect(sentTexts(h, GROUP_ID)).toEqual([FIRST_HTML]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('answers someone with no tier at all in a private chat with the same reply', async () => {
    const h = await createHarness();
    await h.send(privateText(TG.stranger, '/whatsnew'));
    const sent = h.tg.messagesTo(TG.stranger.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.parse_mode).toBe('HTML');
    expect(String(sent[0]!.payload.text)).toBe(FIRST_HTML);
    expect(h.model.requests).toHaveLength(0);
  });

  it('answers /whatsnew all with the first page, the same as a plain /whatsnew', async () => {
    const h = await createHarness();
    await h.send(privateText(TG.amina, '/whatsnew all'));
    expect(sentTexts(h, TG.amina.id)).toEqual([FIRST_HTML]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('shows one version collapsed with /whatsnew 0.1 and no buttons, and falls back to the first page for an unknown version', async () => {
    const h = await createHarness();
    await h.send(privateText(TG.amina, '/whatsnew 0.1'));
    const one = h.tg.messagesTo(TG.amina.id);
    expect(one.map((message) => String(message.payload.text))).toEqual([VERSION_0_1_HTML]);
    expect(one[0]!.payload.parse_mode).toBe('HTML');
    expect(one[0]!.payload.reply_markup).toBeUndefined();
    h.tg.reset();
    await h.send(privateText(TG.amina, '/whatsnew 99'));
    expect(sentTexts(h, TG.amina.id)).toEqual([FIRST_HTML]);
    h.tg.reset();
    await h.send(privateText(TG.amina, '/whatsnew later'));
    expect(sentTexts(h, TG.amina.id)).toEqual([FIRST_HTML]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('edits the same message to page 2 on Older and back to page 1 on Newer, for any member in the chat', async () => {
    const h = await createHarness({ register: REGISTER });
    h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
    await h.send(groupText(TG.member, DE_MEMBERS, '/whatsnew'));
    const sent = h.tg.messagesTo(DE_MEMBERS);
    expect(sent).toHaveLength(1);
    const messageId = sent[0]!.messageId!;

    await h.send(callback(TG.member, DE_MEMBERS, 'wn:2', messageId));
    expect(h.tg.messagesTo(DE_MEMBERS)).toHaveLength(1);
    expect(h.tg.message(DE_MEMBERS, messageId).html).toBe(SECOND_HTML);
    expect(h.tg.message(DE_MEMBERS, messageId).html.startsWith(`${HEADER} · 2/8\n\n`)).toBe(true);
    expect(h.tg.message(DE_MEMBERS, messageId).html).toContain('Rais 0.35');
    expect(h.tg.message(DE_MEMBERS, messageId).html).toContain('Rais 0.31');
    expect(h.tg.message(DE_MEMBERS, messageId).html).not.toContain('Rais 0.36');
    expect(h.tg.message(DE_MEMBERS, messageId).html).not.toContain('Rais 0.30');
    expect(h.tg.message(DE_MEMBERS, messageId).html).not.toContain('Rais 0.9<');
    expect(h.tg.message(DE_MEMBERS, messageId).html).not.toContain('Rais 0.1<');
    expect(buttonsOf(h, DE_MEMBERS, messageId)).toEqual([
      { text: '‹ Newer', data: 'wn:1' },
      { text: 'Older ›', data: 'wn:3' },
    ]);
    expect(h.tg.answers.at(-1)).toEqual({ text: undefined, alert: false });

    await h.send(callback(TG.member, DE_MEMBERS, 'wn:1', messageId));
    expect(h.tg.message(DE_MEMBERS, messageId).html).toBe(FIRST_HTML);
    expect(buttonsOf(h, DE_MEMBERS, messageId)).toEqual([{ text: 'Older ›', data: 'wn:2' }]);
    expect(h.tg.answers.at(-1)).toEqual({ text: undefined, alert: false });
    expect(h.model.requests).toHaveLength(0);
  });

  it('does not log an error when the same page is pressed twice and the message already shows it', async () => {
    const h = await createHarness();
    await h.send(privateText(TG.amina, '/whatsnew'));
    const messageId = h.tg.messagesTo(TG.amina.id)[0]!.messageId!;
    await h.send(callback(TG.amina, TG.amina.id, 'wn:2', messageId));
    h.logs.length = 0;
    await h.send(callback(TG.amina, TG.amina.id, 'wn:2', messageId));
    expect(h.tg.message(TG.amina.id, messageId).html).toBe(SECOND_HTML);
    expect(h.tg.answers.at(-1)).toEqual({ text: undefined, alert: false });
    expect(h.logs.join('')).not.toContain('whatsnew_edit_failed');
    expect(h.logs.join('')).not.toContain('whatsnew_message_to_edit_not_found');
    expect(h.logs.join('')).not.toContain('"level":50');
  });

  it('logs a warning when the message to edit is gone', async () => {
    const h = await createHarness();
    await h.send(privateText(TG.amina, '/whatsnew'));
    const messageId = h.tg.messagesTo(TG.amina.id)[0]!.messageId!;
    h.tg.markGone(TG.amina.id, messageId);
    h.logs.length = 0;
    await h.send(callback(TG.amina, TG.amina.id, 'wn:2', messageId));
    expect(h.tg.answers.at(-1)).toEqual({ text: undefined, alert: false });
    const warns = h.logs.join('').split('\n').filter((line) => line.includes('whatsnew_message_to_edit_not_found'));
    expect(warns.length).toBeGreaterThan(0);
    for (const line of warns) expect((JSON.parse(line) as { level: number }).level).toBe(40);
  });

  it('answers an invalid or out-of-range page quietly and changes nothing', async () => {
    const h = await createHarness();
    await h.send(privateText(TG.amina, '/whatsnew'));
    const messageId = h.tg.messagesTo(TG.amina.id)[0]!.messageId!;
    for (const data of ['wn:99', 'wn:0', 'wn:01', 'wn:bad', 'wn:']) {
      await h.send(callback(TG.amina, TG.amina.id, data, messageId));
      expect(h.tg.answers.at(-1)).toEqual({ text: undefined, alert: false });
    }
    expect(h.tg.callsOf('editMessageText')).toEqual([]);
    expect(h.tg.messagesTo(TG.amina.id)).toHaveLength(1);
    expect(h.tg.message(TG.amina.id, messageId).html).toBe(FIRST_HTML);
    expect(buttonsOf(h, TG.amina.id, messageId)).toEqual([{ text: 'Older ›', data: 'wn:2' }]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('answers in a door member chat where the bot only minds the door, and its pages work there too', async () => {
    const h = await createHarness({ door: { memberChatId: DE_MEMBERS, reminderHours: 48, links: { form: 'https://example.org/form', notion: 'https://example.org/notion', infocomTeam: 'https://example.org/ic', operationsTeam: 'https://example.org/ops', infocomContent: 'https://example.org/ic-content', itTeam: 'https://example.org/it' } } });
    h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
    await h.send(groupText(TG.member, DE_MEMBERS, '/whatsnew'));
    expect(sentTexts(h, DE_MEMBERS)).toEqual([FIRST_HTML]);
    const messageId = h.tg.messagesTo(DE_MEMBERS)[0]!.messageId!;
    await h.send(callback(TG.member, DE_MEMBERS, 'wn:2', messageId));
    expect(h.tg.message(DE_MEMBERS, messageId).html).toBe(SECOND_HTML);
    expect(h.model.requests).toHaveLength(0);
  });
});

describe('the whats_new tool', () => {
  const toolResult = (h: Awaited<ReturnType<typeof createHarness>>, index: number) => {
    const block = h.model.toolResults(index)[0]!;
    return { isError: block.is_error === true, content: block.content as string, json: JSON.parse(block.content as string) as { notes?: { id: string; version: string; date: string; title: string; items: string[] }[]; error?: string } };
  };

  it('gives an exec the latest notes newest first when asked what is new', async () => {
    const h = await createHarness();
    h.model.script(tool('whats_new', {}), text('Rais got an update.'));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} what's new?`));

    const result = toolResult(h, 1);
    expect(result.isError).toBe(false);
    expect(result.content).toContain('"version":"0.38","date":"25 Dec 2026"');
    expect(result.json.notes!.map((note) => note.id)).toEqual(latestNotes(3).map((note) => note.id));
    expect(result.json.notes!.map((note) => note.version)).toEqual(['0.40', '0.39', '0.38']);
    expect(result.json.notes![0]!.version).toBe(PATCH_NOTES.at(-1)!.version);
    expect(result.json.notes![0]!.date).toBe(formatNoteDate(PATCH_NOTES.at(-1)!.date));
    expect(result.json.notes![0]).toMatchObject({ title: PATCH_NOTES.at(-1)!.title, items: PATCH_NOTES.at(-1)!.items });
  });

  it('returns the requested count newest first, and names the notes as id, version, date, title and items only', async () => {
    const h = await createHarness();
    h.model.script(tool('whats_new', { count: 2 }), text('Two notes.'));
    await h.send(privateText(TG.amina, 'what changed lately?'));

    const result = toolResult(h, 1);
    expect(result.isError).toBe(false);
    expect(result.json.notes!.map((note) => note.id)).toEqual(latestNotes(2).map((note) => note.id));
    expect(Object.keys(result.json.notes![0]!).sort()).toEqual(['date', 'id', 'items', 'title', 'version']);
    expect(result.json.notes!.map((note) => note.version)).toEqual(['0.40', '0.39']);
  });

  it('returns one exact version when asked, with its date, and refuses an unknown version', async () => {
    const h = await createHarness();
    h.model.script(tool('whats_new', { version: '0.1' }), tool('whats_new', { version: '99' }), text('Rais 0.1 was the first.'));
    await h.send(privateText(TG.amina, 'what was in 0.1?'));

    const one = toolResult(h, 1);
    expect(one.isError).toBe(false);
    expect(one.json.notes).toEqual([{ ...PATCH_NOTES[0], date: '9 Dec 2026' }]);
    expect(one.json.notes![0]).toMatchObject({ version: '0.1', date: '9 Dec 2026' });
    const unknown = toolResult(h, 2);
    expect(unknown.isError).toBe(true);
    expect(unknown.json.error).toContain('No release note has version "99"');
  });

  it('rejects count 0 and 11 as invalid input', async () => {
    const h = await createHarness();
    h.model.script(tool('whats_new', { count: 0 }), tool('whats_new', { count: 11 }), text('No.'));
    await h.send(privateText(TG.amina, 'everything you ever changed'));

    const zero = toolResult(h, 1);
    expect(zero.isError).toBe(true);
    expect(zero.json.error).toContain('count must be at least 1');
    const eleven = toolResult(h, 2);
    expect(eleven.isError).toBe(true);
    expect(eleven.json.error).toContain('count must be at most 10');
  });

  it('is offered to members, and runs for a member with the same notes', async () => {
    const h = await createHarness({ register: REGISTER });
    h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
    h.model.script(tool('whats_new', {}), text('Rais got an update.'));
    await h.send(groupText(TG.member, DE_MEMBERS, `${BOT_MENTION} what is new?`));

    const offered = ((h.model.requests[0]!.tools ?? []) as { name: string }[]).map((entry) => entry.name);
    expect(offered).toContain('whats_new');
    const result = toolResult(h, 1);
    expect(result.isError).toBe(false);
    expect(result.content).toContain('"version":"0.38","date":"25 Dec 2026"');
    expect(result.json.notes!.map((note) => note.id)).toEqual(latestNotes(3).map((note) => note.id));
  });
});
