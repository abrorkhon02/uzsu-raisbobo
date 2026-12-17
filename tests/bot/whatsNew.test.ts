import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { latestNotes, PATCH_NOTES } from '../../src/patchNotes';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma } from '../helpers/harness';
import { BOT_MENTION, groupText, privateText } from '../helpers/telegram';

const LATEST_NOTE_HTML = [
  "<b>What's new in Rais</b>",
  '',
  '<b>Rais 0.8</b> · 17 Dec 2026',
  '• Ask Rais to ping who has not voted yet: he tags everyone in the chat who has not answered the poll.',
  '• Ask Rais to ping anyone on the people register: he tags them, with or without a username.',
  '',
  '<b>Rais 0.7</b> · 17 Dec 2026',
  '• Anyone can read what is new in Rais: /whatsnew works in private chats and in every group, with no special access needed.',
  '• Every update now has a version and a date: /whatsnew shows the latest three, /whatsnew all lists every version, and /whatsnew 0.7 opens one version.',
  '• Rais reads the same versioned release notes when asked what changed, and cites the version and date exactly.',
  '• The /whatsnew command appears in the menu for private chats and groups, and in the help text.',
  '',
  '<b>Rais 0.6</b> · 17 Dec 2026',
  '• Rais keeps chat memory for 180 days and gives each answer the last 100 messages word for word plus a summary of the 100 before.',
  '• Leadership can create, append to and change text on indexed Notion pages, each change on a confirmation card.',
  '• Leadership can post polls, close them, see results and pin messages, all behind confirmation cards.',
  '• Rais sets reminders: in a chat for leadership on a confirmation card, and private reminders for everyone.',
  "• The summary of Rais's guide names every section it lists, and private reminders no longer tell people to press Start.",
  '• Rais tells the owner what is new after each update, and answers /whatsnew with the latest notes.',
  '• When Rais changes a Linear task, he leaves a comment on the issue with the old and new value.',
  '• Rais can read his own release notes, so he can answer what changed.',
].join('\n');

const VERSION_0_1_HTML = [
  "<b>What's new in Rais</b>",
  '',
  '<b>Rais 0.1</b> · 9 Dec 2026',
  '• Rais now minds the UzSU Germany member chat door: he welcomes new members, takes their Done button, sends the 48 hour reminder and tidies up his messages.',
].join('\n');

const ALL_HTML = [
  "<b>What's new in Rais</b>",
  '',
  '0.8 · 17 Dec 2026 · Pings',
  '0.7 · 17 Dec 2026 · Release notes for everyone',
  '0.6 · 17 Dec 2026 · Reminders, polls, Notion editing and release notes',
  '0.5 · 17 Dec 2026 · Notion links and a calmer status',
  '0.4 · 17 Dec 2026 · Voice, live status and safer history',
  '0.3 · 16 Dec 2026 · Chat memory, people and priorities',
  '0.2 · 15 Dec 2026 · Wider answers, one Notion index and a clearer brief',
  '0.1 · 9 Dec 2026 · The member chat door',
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

describe('/whatsnew', () => {
  it('answers an exec in a private chat with the three newest versions, newest first, without a model call', async () => {
    const h = await createHarness();
    await h.send(privateText(TG.amina, '/whatsnew'));
    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.text).toBe(LATEST_NOTE_HTML);
    expect(sent[0]!.payload.parse_mode).toBe('HTML');
    expect(h.model.requests).toHaveLength(0);
  });

  it('answers a non-exec member in a group with the newest version and date, also as a plain command', async () => {
    const h = await createHarness({ register: REGISTER });
    h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
    await h.send(groupText(TG.member, DE_MEMBERS, '/whatsnew'));
    const sent = h.tg.messagesTo(DE_MEMBERS);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.text).toBe(LATEST_NOTE_HTML);
    expect(sent[0]!.payload.parse_mode).toBe('HTML');
    expect(h.model.requests).toHaveLength(0);
  });

  it('answers /whatsnew@botname in an exec group without a model call', async () => {
    const h = await createHarness();
    await h.send(groupText(TG.amina, GROUP_ID, '/whatsnew@raisbobo_test_bot'));
    const sent = h.tg.messagesTo(GROUP_ID);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.text).toBe(LATEST_NOTE_HTML);
    expect(h.model.requests).toHaveLength(0);
  });

  it('answers a mention followed by /whatsnew in an exec group', async () => {
    const h = await createHarness();
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} /whatsnew`));
    expect(h.tg.messagesTo(GROUP_ID)[0]!.payload.text).toBe(LATEST_NOTE_HTML);
    expect(h.model.requests).toHaveLength(0);
  });

  it('answers someone with no tier at all in a private chat with the same reply', async () => {
    const h = await createHarness();
    await h.send(privateText(TG.stranger, '/whatsnew'));
    const sent = h.tg.messagesTo(TG.stranger.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.text).toBe(LATEST_NOTE_HTML);
    expect(sent[0]!.payload.parse_mode).toBe('HTML');
    expect(h.model.requests).toHaveLength(0);
  });

  it('lists every version as one line each with /whatsnew all', async () => {
    const h = await createHarness();
    await h.send(privateText(TG.amina, '/whatsnew all'));
    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.text).toBe(ALL_HTML);
    expect(sent[0]!.payload.text).toContain('0.1 · 9 Dec 2026 · The member chat door');
    expect(h.model.requests).toHaveLength(0);
  });

  it('shows one version with /whatsnew 0.1 and falls back to the latest three for an unknown version', async () => {
    const h = await createHarness();
    await h.send(privateText(TG.amina, '/whatsnew 0.1'));
    await h.send(privateText(TG.amina, '/whatsnew 99'));
    await h.send(privateText(TG.amina, '/whatsnew later'));
    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent).toHaveLength(3);
    expect(sent[0]!.payload.text).toBe(VERSION_0_1_HTML);
    expect(sent[1]!.payload.text).toBe(LATEST_NOTE_HTML);
    expect(sent[2]!.payload.text).toBe(LATEST_NOTE_HTML);
    expect(h.model.requests).toHaveLength(0);
  });

  it('answers in a door member chat where the bot only minds the door', async () => {
    const h = await createHarness({ door: { memberChatId: DE_MEMBERS, reminderHours: 48, links: { form: 'https://example.org/form', notion: 'https://example.org/notion', infocomTeam: 'https://example.org/ic', operationsTeam: 'https://example.org/ops', infocomContent: 'https://example.org/ic-content', itTeam: 'https://example.org/it' } } });
    h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
    await h.send(groupText(TG.member, DE_MEMBERS, '/whatsnew'));
    expect(h.tg.messagesTo(DE_MEMBERS)[0]!.payload.text).toBe(LATEST_NOTE_HTML);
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
    expect(result.content).toContain('"version":"0.7"');
    expect(result.content).toContain('"date":"2026-12-17"');
    expect(result.json.notes!.map((note) => note.id)).toEqual(latestNotes(3).map((note) => note.id));
    expect(result.json.notes!.map((note) => note.version)).toEqual(['0.8', '0.7', '0.6']);
    expect(result.json.notes![0]!.version).toBe(PATCH_NOTES.at(-1)!.version);
    expect(result.json.notes![0]!.date).toBe(PATCH_NOTES.at(-1)!.date);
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
    for (let i = 1; i < result.json.notes!.length; i += 1) expect(result.json.notes![i - 1]!.id > result.json.notes![i]!.id).toBe(true);
  });

  it('returns one exact version when asked, with its date, and refuses an unknown version', async () => {
    const h = await createHarness();
    h.model.script(tool('whats_new', { version: '0.1' }), tool('whats_new', { version: '99' }), text('Rais 0.1 was the first.'));
    await h.send(privateText(TG.amina, 'what was in 0.1?'));

    const one = toolResult(h, 1);
    expect(one.isError).toBe(false);
    expect(one.json.notes).toEqual([PATCH_NOTES[0]]);
    expect(one.json.notes![0]).toMatchObject({ version: '0.1', date: '2026-12-09' });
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
    expect(result.content).toContain('"version":"0.7"');
    expect(result.content).toContain('"date":"2026-12-17"');
    expect(result.json.notes!.map((note) => note.id)).toEqual(latestNotes(3).map((note) => note.id));
  });
});
