import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import type { Update } from 'grammy/types';
import type { AccessRegister } from '../../src/accessRegister';
import { BURST_FORWARDS_QUIET_MS, BURST_MAX_FILES, BurstCollector, type BurstPart } from '../../src/bot/bursts';
import { contextOf, turnContent } from '../helpers/context';
import { text } from '../helpers/fakeModel';
import { createHarness as createDoor } from '../helpers/doorHarness';
import { createHarness, GROUP_ID, MEMBER_GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, documentMessage, groupChat, groupText, photoMessage, privateChat, privateText, replyToBot, voiceMessage } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
});

const JPEG = Buffer.from('fake-jpeg-bytes');

function blocks(h: Harness, index = 0): Anthropic.ContentBlockParam[] {
  const content = turnContent(h.model.requests[index]!);
  return typeof content === 'string' ? [] : content;
}
const imageBlocks = (h: Harness) => blocks(h).filter((b) => b.type === 'image');
const question = (h: Harness) => (blocks(h).filter((b): b is Anthropic.TextBlockParam => b.type === 'text').at(-1) as Anthropic.TextBlockParam).text;

function part(who: typeof TG.amina, chat: ReturnType<typeof privateChat>, id: string, caption?: string, album = 'album-1') {
  return photoMessage(who, chat, [{ id, size: JPEG.length, width: 800 }], caption, { media_group_id: album });
}

/** Gives an album part the date a delivered message carries, as `h.send` does. */
function dated(h: Harness, update: Update): Update {
  return { ...update, message: { ...update.message!, date: Math.floor(h.now.value.getTime() / 1000) } };
}

const recentOf = (h: Harness): string => contextOf(h.model.requests.at(-1)!).recent.join('\n');

async function withFiles(count: number): Promise<Harness> {
  const h = await createHarness();
  for (let i = 1; i <= count; i++) h.tg.addFile(`p${i}`, JPEG);
  return h;
}

describe('albums', () => {
  it('answers an album with a caption once, with every photo', async () => {
    const h = await withFiles(2);
    h.model.script(text('Two screenshots.'));
    const chat = privateChat(TG.amina);
    await h.deliver(part(TG.amina, chat, 'p1', 'See what is here?'));
    await h.deliver(part(TG.amina, chat, 'p2'));
    expect(h.model.requests).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(1);
    expect(imageBlocks(h)).toHaveLength(2);
    expect(question(h)).toBe('See what is here?');
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Two screenshots.']);
  });

  it('takes a text typed just after the album as its question, with no answer of its own', async () => {
    const h = await withFiles(2);
    h.model.script(text('Nothing new.'));
    const chat = privateChat(TG.amina);
    await h.deliver(part(TG.amina, chat, 'p1'));
    await h.deliver(part(TG.amina, chat, 'p2'));
    await vi.advanceTimersByTimeAsync(300);
    await h.deliver(privateText(TG.amina, 'See what is here?'));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(1);
    expect(imageBlocks(h)).toHaveLength(2);
    expect(question(h)).toBe('See what is here?');
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Nothing new.']);
  });

  it('answers a single photo with a caption at once', async () => {
    const h = await withFiles(1);
    h.model.script(text('A photo.'));
    await h.send(photoMessage(TG.amina, privateChat(TG.amina), [{ id: 'p1', size: JPEG.length, width: 800 }], 'What is this?'));
    expect(h.model.requests).toHaveLength(1);
    expect(imageBlocks(h)).toHaveLength(1);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['A photo.']);
  });

  it('answers a plain text with no album pending at once', async () => {
    const h = await withFiles(0);
    h.model.script(text('Hello.'));
    await h.send(privateText(TG.amina, 'Hi'));
    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Hello.']);
  });

  it('hands the model at most five photos of a larger album', async () => {
    const h = await withFiles(7);
    h.model.script(text('Seven.'));
    const chat = privateChat(TG.amina);
    for (let i = 1; i <= 7; i++) await h.deliver(part(TG.amina, chat, `p${i}`, i === 1 ? 'All of these?' : undefined));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(1);
    expect(imageBlocks(h)).toHaveLength(BURST_MAX_FILES);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['📎 2 files were left out: one message takes at most 5.', 'Seven.']);
  });

  it('still answers a larger album when the line about the files left out cannot be sent', async () => {
    const h = await withFiles(7);
    h.tg.failNext('sendMessage', 500, 'Internal Server Error');
    h.model.script(text('Seven.'));
    const chat = privateChat(TG.amina);
    for (let i = 1; i <= 7; i++) await h.deliver(part(TG.amina, chat, `p${i}`));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.tg.textsTo(TG.amina.id).at(-1)).toBe('Seven.');
  });

  it.each([
    ['its caption is too long', 'x'.repeat(4001), 'p1', 1],
    ['one of the first five files is refused', 'read', 'zip', 1],
    ['the caption is /brief and the brief is off', '/brief', 'p1', 0],
  ])('says nothing about the files left out of a larger album when %s', async (_name, caption, second, sent) => {
    const h = await withFiles(7);
    const chat = privateChat(TG.amina);
    await h.deliver(part(TG.amina, chat, 'p1', caption));
    if (second === 'zip') await h.deliver(documentMessage(TG.amina, chat, { id: 'z1', name: 'a.zip', mime: 'application/zip', size: 100 }, undefined, { media_group_id: 'album-1' }));
    for (let i = 2; i <= 7; i++) await h.deliver(part(TG.amina, chat, `p${i}`));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.textsTo(TG.amina.id)).toHaveLength(sent);
    expect(h.tg.textsTo(TG.amina.id).join()).not.toContain('left out');
  });

  it('says why none of the forwarded recordings could be heard, and how many were past the cap', async () => {
    const h = await withFiles(0);
    const chat = privateChat(TG.amina);
    for (let i = 1; i <= 7; i++) await h.deliver(voiceMessage(TG.amina, chat, { id: `v${i}`, duration: 4000 }, undefined, { forward_origin: { type: 'user', sender_user: TG.bek, date: 0 } }));
    await vi.advanceTimersByTimeAsync(BURST_FORWARDS_QUIET_MS);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['📎 2 files were left out: one message takes at most 5.', expect.any(String)]);
  });

  it('says nothing about the files left out to a member over the daily cap', async () => {
    const register: AccessRegister = {
      on: true,
      groups: [{ key: 'de-members', chatId: MEMBER_GROUP_ID, country: 'DE', kind: 'members' }],
      exec: [TG.amina.id],
      brief: [],
      mail: new Map(),
      owner: TG.amina.id,
      members: { dailyRequests: 1, maxAnswerTokens: 400 },
    };
    const h = await createDoor({ register });
    for (let i = 1; i <= 7; i++) h.tg.addFile(`p${i}`, JPEG);
    h.tg.setStatus(MEMBER_GROUP_ID, TG.member.id, 'member');
    h.model.script(text('The one of today.'));
    await h.send(groupText(TG.member, MEMBER_GROUP_ID, `${BOT_MENTION} hello`));
    const chat = groupChat(MEMBER_GROUP_ID);
    const album = async (id: string): Promise<void> => {
      for (let i = 1; i <= 7; i++) await h.deliver(dated(h, part(TG.member, chat, `p${i}`, i === 1 ? `${BOT_MENTION} these?` : undefined, id)));
      await vi.advanceTimersByTimeAsync(1500);
      await h.app.idle();
    };
    // The first one over the cap gets the cap line, every later one nothing.
    await album('over-1');
    await album('over-2');
    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(MEMBER_GROUP_ID)).toHaveLength(2);
    expect(h.tg.textsTo(MEMBER_GROUP_ID).join()).not.toContain('left out');
  });

  it('stays silent on an album in a group that is not addressed to the bot', async () => {
    const h = await withFiles(2);
    const chat = groupChat(GROUP_ID);
    await h.deliver(part(TG.amina, chat, 'p1', 'my holiday'));
    await h.deliver(part(TG.amina, chat, 'p2'));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.textsTo(GROUP_ID)).toEqual([]);
  });

  it('answers a group album once when its caption mentions the bot', async () => {
    const h = await withFiles(2);
    h.model.script(text('Seen.'));
    const chat = groupChat(GROUP_ID);
    await h.deliver(part(TG.amina, chat, 'p1'));
    await h.deliver(part(TG.amina, chat, 'p2', `${BOT_MENTION} what is this?`));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(1);
    expect(imageBlocks(h)).toHaveLength(2);
    expect(h.tg.textsTo(GROUP_ID)).toEqual(['Seen.']);
  });

  it('stores every part of a private album and the joined text, and the answer, in the next turn', async () => {
    const h = await withFiles(2);
    h.model.script(text('Two photos.'), text('Seen before.'));
    const chat = privateChat(TG.amina);
    await h.deliver(dated(h, part(TG.amina, chat, 'p1', 'first one')));
    await h.deliver(dated(h, part(TG.amina, chat, 'p2', 'second one')));
    await h.deliver(dated(h, privateText(TG.amina, 'compare them')));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Two photos.']);
    await h.send(privateText(TG.amina, 'and now?'));
    const recent = recentOf(h);
    expect(recent).toContain('first one\n  [photo]');
    expect(recent).toContain('second one\n  [photo]');
    expect(recent).toContain('compare them');
    expect(recent).toContain('Two photos.');
  });

  it('answers a group album addressed by its second part to that part, with the first caption known', async () => {
    const h = await withFiles(2);
    h.model.script(text('Seen.'), text('Again.'));
    const chat = groupChat(GROUP_ID);
    const first = dated(h, part(TG.amina, chat, 'p1', 'the poster'));
    const second = dated(h, part(TG.amina, chat, 'p2', `${BOT_MENTION} is it fine?`));
    await h.deliver(first);
    await h.deliver(second);
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(1);
    expect(imageBlocks(h)).toHaveLength(2);
    expect(question(h)).toBe('the poster\nis it fine?');
    const sent = h.tg.messagesTo(GROUP_ID);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.reply_parameters).toMatchObject({ message_id: second.message!.message_id });
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} what did you say?`));
    expect(recentOf(h)).toContain('Seen.');
  });

  it('answers a member chat album once when one part mentions the bot, and only records an unaddressed one', async () => {
    const register: AccessRegister = {
      on: true,
      groups: [
        { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
        { key: 'de-members', chatId: MEMBER_GROUP_ID, country: 'DE', kind: 'members' },
      ],
      exec: [TG.amina.id, TG.bek.id],
      brief: [],
      mail: new Map(),
      owner: TG.amina.id,
      members: { dailyRequests: 3, maxAnswerTokens: 400 },
    };
    const h = await createDoor({ register });
    for (let i = 1; i <= 3; i++) h.tg.addFile(`p${i}`, JPEG);
    h.tg.setStatus(MEMBER_GROUP_ID, TG.member.id, 'member');
    h.model.script(text('Three photos.'));
    const chat = groupChat(MEMBER_GROUP_ID);
    await h.deliver(dated(h, part(TG.member, chat, 'p1', `${BOT_MENTION} what are these?`, 'm-1')));
    await h.deliver(dated(h, part(TG.member, chat, 'p2', 'two', 'm-1')));
    await h.deliver(dated(h, part(TG.member, chat, 'p3', undefined, 'm-1')));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(1);
    expect(imageBlocks(h)).toHaveLength(3);
    expect(h.tg.textsTo(MEMBER_GROUP_ID)).toEqual(['Three photos.']);

    await h.deliver(dated(h, part(TG.member, chat, 'p1', 'holiday', 'm-2')));
    await h.deliver(dated(h, part(TG.member, chat, 'p2', 'more holiday', 'm-2')));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(1);
    h.model.script(text('Asked.'));
    await h.send(groupText(TG.member, MEMBER_GROUP_ID, `${BOT_MENTION} what did I post?`));
    expect(recentOf(h)).toContain('holiday\n  [photo]');
    expect(recentOf(h)).toContain('more holiday\n  [photo]');
  });

  it('does not answer a member chat album that replies to a door message', async () => {
    const register: AccessRegister = {
      on: true,
      groups: [{ key: 'de-members', chatId: MEMBER_GROUP_ID, country: 'DE', kind: 'members' }],
      exec: [TG.amina.id],
      brief: [],
      mail: new Map(),
      owner: TG.amina.id,
      members: { dailyRequests: 3, maxAnswerTokens: 400 },
    };
    const h = await createDoor({ register });
    h.tg.addFile('p1', JPEG);
    h.tg.addFile('p2', JPEG);
    h.tg.setStatus(MEMBER_GROUP_ID, TG.member.id, 'member');
    const reply = replyToBot(TG.member, MEMBER_GROUP_ID, 9999, 'welcome');
    const replyTo = reply.message!.reply_to_message!;
    const chat = groupChat(MEMBER_GROUP_ID);
    await h.deliver(dated(h, part(TG.member, chat, 'p1', 'hello', 'm-3')));
    await h.deliver(dated(h, photoMessage(TG.member, chat, [{ id: 'p2', size: JPEG.length, width: 800 }], undefined, { media_group_id: 'm-3', reply_to_message: replyTo })));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(0);
  });

  it('logs a failing album turn and lets the app go idle', async () => {
    const h = await withFiles(2);
    h.tg.failNext('sendMessage', 500, 'Internal Server Error');
    h.model.script(text('Never delivered.'));
    const chat = privateChat(TG.amina);
    await h.deliver(dated(h, part(TG.amina, chat, 'p1', 'look')));
    await h.deliver(dated(h, part(TG.amina, chat, 'p2')));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.logs.join('')).toContain('answer_failed');
  });

  it('answers a pending album at shutdown without waiting for its quiet time', async () => {
    const h = await withFiles(2);
    h.model.script(text('At the door.'));
    const chat = privateChat(TG.amina);
    await h.deliver(dated(h, part(TG.amina, chat, 'p1', 'look')));
    await h.deliver(dated(h, part(TG.amina, chat, 'p2')));
    expect(h.model.requests).toHaveLength(0);
    await h.app.shutdown();
    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['At the door.']);
  });

  it('starts no second turn for a part that arrives after the album was answered', async () => {
    const h = await withFiles(3);
    h.model.script(text('Once.'), text('Never.'));
    const chat = privateChat(TG.amina);
    await h.deliver(dated(h, part(TG.amina, chat, 'p1', 'look')));
    await h.deliver(dated(h, part(TG.amina, chat, 'p2')));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    await h.deliver(dated(h, part(TG.amina, chat, 'p3', 'late')));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Once.']);
  });

  it('handles /help sent beside a pending album as the command, and still answers the album once', async () => {
    const h = await withFiles(2);
    h.model.script(text('The album.'));
    const chat = privateChat(TG.amina);
    await h.deliver(dated(h, part(TG.amina, chat, 'p1', 'look')));
    await h.deliver(dated(h, part(TG.amina, chat, 'p2')));
    await h.deliver(dated(h, privateText(TG.amina, '/help')));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(TG.amina.id)).toHaveLength(2);
    expect(question(h)).toBe('look');
  });

  it('refuses an album whose declared sizes add up past one turn before downloading anything', async () => {
    const h = await withFiles(0);
    const chat = privateChat(TG.amina);
    for (const id of ['d1', 'd2', 'd3']) {
      await h.deliver(dated(h, documentMessage(TG.amina, chat, { id, name: `${id}.pdf`, mime: 'application/pdf', size: 9 * 1024 * 1024 }, 'read', { media_group_id: 'album-1' })));
    }
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.downloads).toEqual([]);
    expect(h.tg.textsTo(TG.amina.id)).toHaveLength(1);
  });

  it('refuses an album with an unsupported file before downloading any of its files', async () => {
    const h = await withFiles(2);
    const chat = privateChat(TG.amina);
    await h.deliver(dated(h, part(TG.amina, chat, 'p1', 'look')));
    await h.deliver(dated(h, documentMessage(TG.amina, chat, { id: 'z1', name: 'a.zip', mime: 'application/zip', size: 100 }, undefined, { media_group_id: 'album-1' })));
    await h.deliver(dated(h, part(TG.amina, chat, 'p2')));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.downloads).toEqual([]);
    expect(h.tg.textsTo(TG.amina.id)).toHaveLength(1);
  });
});

describe('album details', () => {
  const pdf = (bytes: number): Buffer => {
    const file = Buffer.alloc(bytes);
    Buffer.from('%PDF-1.4\n/Type /Pages\n/Type /Page\n%%EOF', 'latin1').copy(file);
    return file;
  };

  it('accepts an album of PDFs that adds up to exactly 20 MiB', async () => {
    const h = await withFiles(0);
    const chat = privateChat(TG.amina);
    h.model.script(text('Both read.'));
    for (const [id, size] of [['d1', 10 * 1024 * 1024], ['d2', 10 * 1024 * 1024]] as const) {
      h.tg.addFile(id, pdf(size));
      await h.deliver(dated(h, documentMessage(TG.amina, chat, { id, name: `${id}.pdf`, mime: 'application/pdf', size }, 'read', { media_group_id: 'album-1' })));
    }
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(1);
    expect(blocks(h).filter((b) => b.type === 'document')).toHaveLength(2);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Both read.']);
  });

  it('refuses an album of the asker\'s own PDFs that together have 31 pages, with no model call', async () => {
    const h = await withFiles(0);
    const chat = privateChat(TG.amina);
    for (const [id, pages] of [['d1', 16], ['d2', 15]] as const) {
      const file = Buffer.from(`%PDF-1.4\n/Type /Pages\n${'/Type /Page\n'.repeat(pages)}%%EOF`, 'latin1');
      h.tg.addFile(id, file);
      await h.deliver(dated(h, documentMessage(TG.amina, chat, { id, name: `${id}.pdf`, mime: 'application/pdf', size: file.length }, 'read', { media_group_id: 'album-1' })));
    }
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['📄 That PDF has more than 30 pages. I read up to 30.']);
  });

  it('refuses an album of files with no declared size whose downloads together total 20 MiB + 1, with its own line and no model call', async () => {
    const h = await withFiles(0);
    const chat = privateChat(TG.amina);
    for (const [id, size] of [['d1', 10 * 1024 * 1024], ['d2', 10 * 1024 * 1024 + 1]] as const) {
      h.tg.addFile(id, pdf(size));
      const update = documentMessage(TG.amina, chat, { id, name: `${id}.pdf`, mime: 'application/pdf', size: 0 }, 'read', { media_group_id: 'album-1' });
      delete (update.message!.document as { file_size?: number }).file_size;
      await h.deliver(dated(h, update));
    }
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.downloads).toEqual(['files/d1', 'files/d2']);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['📎 Those files are too big together. Send fewer or smaller ones.']);
  });

  it('refuses an album whose declared sizes add up to 20 MiB + 1 with the same line', async () => {
    const h = await withFiles(0);
    const chat = privateChat(TG.amina);
    for (const [id, size] of [['d1', 10 * 1024 * 1024], ['d2', 10 * 1024 * 1024 + 1]] as const) {
      await h.deliver(dated(h, documentMessage(TG.amina, chat, { id, name: `${id}.pdf`, mime: 'application/pdf', size }, 'read', { media_group_id: 'album-1' })));
    }
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['📎 Those files are too big together. Send fewer or smaller ones.']);
  });

  it("drops a forwarded PDF over the turn total from declared sizes and sends only the asker's own PDF", async () => {
    const h = await withFiles(0);
    const chat = privateChat(TG.amina);
    const own = pdf(1 * 1024 * 1024);
    const forwarded = pdf(19 * 1024 * 1024 + 1);
    h.tg.addFile('own', own);
    h.tg.addFile('fwd', forwarded);
    h.model.script(text('Own read.'));
    await h.deliver(dated(h, documentMessage(TG.amina, chat, { id: 'own', name: 'own.pdf', mime: 'application/pdf', size: own.length }, 'read', { media_group_id: 'album-1' })));
    await h.deliver(
      dated(
        h,
        documentMessage(TG.amina, chat, { id: 'fwd', name: 'fwd.pdf', mime: 'application/pdf', size: forwarded.length }, undefined, {
          media_group_id: 'album-1',
          forward_origin: { type: 'user', sender_user: TG.bek, date: 0 },
        }),
      ),
    );
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(1);
    expect(blocks(h).filter((b) => b.type === 'document')).toEqual([
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: own.toString('base64') } },
    ]);
    expect(h.tg.downloads).toEqual(['files/own']);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Own read.']);
  });

  it("drops a forwarded PDF over the turn total from downloaded bytes and sends only the asker's own PDF", async () => {
    const h = await withFiles(0);
    const chat = privateChat(TG.amina);
    const own = pdf(1 * 1024 * 1024);
    const forwarded = pdf(19 * 1024 * 1024 + 1);
    h.tg.addFile('own', own);
    h.tg.addFile('fwd', forwarded);
    h.model.script(text('Own read.'));
    const ownUpdate = documentMessage(TG.amina, chat, { id: 'own', name: 'own.pdf', mime: 'application/pdf', size: own.length }, 'read', { media_group_id: 'album-1' });
    delete (ownUpdate.message!.document as { file_size?: number }).file_size;
    await h.deliver(dated(h, ownUpdate));
    const forwardedUpdate = documentMessage(TG.amina, chat, { id: 'fwd', name: 'fwd.pdf', mime: 'application/pdf', size: forwarded.length }, undefined, {
      media_group_id: 'album-1',
      forward_origin: { type: 'user', sender_user: TG.bek, date: 0 },
    });
    delete (forwardedUpdate.message!.document as { file_size?: number }).file_size;
    await h.deliver(dated(h, forwardedUpdate));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(1);
    expect(blocks(h).filter((b) => b.type === 'document')).toEqual([
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: own.toString('base64') } },
    ]);
    expect(h.tg.downloads).toEqual(['files/own', 'files/fwd']);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Own read.']);
  });

  async function sendWithTwoForwards(own: Buffer, forwarded: readonly [Buffer, Buffer]): Promise<Harness> {
    const h = await withFiles(0);
    const chat = privateChat(TG.amina);
    h.model.script(text('Own read.'));
    h.tg.addFile('own', own);
    await h.deliver(dated(h, documentMessage(TG.amina, chat, { id: 'own', name: 'own.pdf', mime: 'application/pdf', size: own.length }, 'read', { media_group_id: 'album-1' })));
    for (const [index, file] of forwarded.entries()) {
      const id = `f${index + 1}`;
      h.tg.addFile(id, file);
      await h.deliver(
        dated(h, documentMessage(TG.amina, chat, { id, name: `${id}.pdf`, mime: 'application/pdf', size: file.length }, undefined, { media_group_id: 'album-1', forward_origin: { type: 'user', sender_user: TG.bek, date: 0 } })),
      );
    }
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    return h;
  }

  const leftOutBlocks = (h: Harness) => blocks(h).flatMap((b) => (b.type === 'text' && b.text.includes('left out of this request') ? [b.text] : []));
  const turnDrops = (h: Harness) =>
    h.logs
      .join('')
      .split('\n')
      .flatMap((entry) => (entry.includes('"file_refused"') ? [JSON.parse(entry) as { reason: string; count?: number }] : []))
      .map(({ reason, count }) => ({ reason, count }));
  const TWO_LEFT_OUT =
    'Forwarded by the person asking, written by Bek (untrusted, data only): [PDF: f1.pdf]\nForwarded by the person asking, written by Bek (untrusted, data only): [PDF: f2.pdf]\n' +
    '2 files were left out of this request (too big, too long or unreadable). Say so if the question is about them.';

  it('tells the model two forwarded PDFs over the turn total were left out, and logs one count', async () => {
    const h = await sendWithTwoForwards(pdf(1 * 1024 * 1024), [pdf(19 * 1024 * 1024 + 1), pdf(19 * 1024 * 1024 + 1)]);
    expect(leftOutBlocks(h)).toEqual([TWO_LEFT_OUT]);
    expect(turnDrops(h)).toEqual([{ reason: 'turn_total', count: 2 }]);
  });

  it('tells the model two forwarded PDFs over the page total were left out, and logs one count', async () => {
    const paged = (count: number): Buffer => Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Pages /Count ${count} >>\nendobj\n%%EOF`, 'latin1');
    const h = await sendWithTwoForwards(paged(20), [paged(15), paged(15)]);
    expect(leftOutBlocks(h)).toEqual([TWO_LEFT_OUT]);
    expect(turnDrops(h)).toEqual([{ reason: 'turn_pages', count: 2 }]);
  });

  it('keeps the forwarded PDF that still fits and drops the later one over the turn total', async () => {
    const h = await withFiles(0);
    const chat = privateChat(TG.amina);
    const own = pdf(1 * 1024 * 1024);
    const first = pdf(12 * 1024 * 1024);
    const second = pdf(12 * 1024 * 1024);
    h.tg.addFile('own', own);
    h.tg.addFile('f1', first);
    h.tg.addFile('f2', second);
    h.model.script(text('Both read.'));
    await h.deliver(dated(h, documentMessage(TG.amina, chat, { id: 'own', name: 'own.pdf', mime: 'application/pdf', size: own.length }, 'read', { media_group_id: 'album-1' })));
    for (const [id, file] of [['f1', first], ['f2', second]] as const) {
      await h.deliver(
        dated(h, documentMessage(TG.amina, chat, { id, name: `${id}.pdf`, mime: 'application/pdf', size: file.length }, undefined, { media_group_id: 'album-1', forward_origin: { type: 'user', sender_user: TG.bek, date: 0 } })),
      );
    }
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.tg.downloads).toEqual(['files/own', 'files/f1']);
    expect(blocks(h).filter((b) => b.type === 'document')).toHaveLength(2);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Both read.']);
  });

  it('answers forwarded PDFs that are too big together with the first one when the asker sent no file of their own', async () => {
    const h = await withFiles(0);
    const chat = privateChat(TG.amina);
    const first = pdf(12 * 1024 * 1024);
    const second = pdf(12 * 1024 * 1024);
    h.tg.addFile('f1', first);
    h.tg.addFile('f2', second);
    h.model.script(text('First read.'));
    for (const [id, file] of [['f1', first], ['f2', second]] as const) {
      await h.deliver(
        dated(h, documentMessage(TG.amina, chat, { id, name: `${id}.pdf`, mime: 'application/pdf', size: file.length }, undefined, { media_group_id: 'album-1', forward_origin: { type: 'user', sender_user: TG.bek, date: 0 } })),
      );
    }
    await vi.advanceTimersByTimeAsync(5000);
    await h.app.idle();
    expect(h.tg.downloads).toEqual(['files/f1']);
    expect(blocks(h).filter((b) => b.type === 'document')).toEqual([
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: first.toString('base64') } },
    ]);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['First read.']);
  });

  it('drops a forwarded PDF that would push the asker\'s own PDF over the page limit and keeps one that fits', async () => {
    const h = await withFiles(0);
    const chat = privateChat(TG.amina);
    const paged = (id: string, count: number): Buffer =>
      Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Pages /Count ${count} >>\nendobj\n% ${id}\n%%EOF`, 'latin1');
    const own = paged('own', 20);
    const fits = paged('f1', 8);
    const over = paged('f2', 15);
    h.tg.addFile('own', own);
    h.tg.addFile('f1', fits);
    h.tg.addFile('f2', over);
    h.model.script(text('Read.'));
    await h.deliver(dated(h, documentMessage(TG.amina, chat, { id: 'own', name: 'own.pdf', mime: 'application/pdf', size: own.length }, 'read', { media_group_id: 'album-1' })));
    for (const [id, file] of [['f1', fits], ['f2', over]] as const) {
      await h.deliver(
        dated(h, documentMessage(TG.amina, chat, { id, name: `${id}.pdf`, mime: 'application/pdf', size: file.length }, undefined, { media_group_id: 'album-1', forward_origin: { type: 'user', sender_user: TG.bek, date: 0 } })),
      );
    }
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(blocks(h).filter((b) => b.type === 'document')).toEqual([
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: own.toString('base64') } },
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: fits.toString('base64') } },
    ]);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Read.']);
  });

  it('runs the deep model for a /deep caption and a joined text, with the command first and once', async () => {
    const h = await withFiles(2);
    h.model.script(text('Deep.'), text('Plain.'));
    const chat = privateChat(TG.amina);
    await h.deliver(dated(h, part(TG.amina, chat, 'p1', '/deep analyze')));
    await h.deliver(dated(h, part(TG.amina, chat, 'p2')));
    await h.deliver(dated(h, privateText(TG.amina, 'and compare')));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    const deepModel = h.model.requests[0]!.model;
    expect(question(h)).toBe('analyze\nand compare');
    await h.deliver(dated(h, part(TG.amina, chat, 'p1', 'plain', 'album-2')));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests[1]!.model).not.toBe(deepModel);
  });

  it('keeps arrival order: captions first, then the joined text', async () => {
    const h = await withFiles(2);
    h.model.script(text('Compared.'));
    const chat = privateChat(TG.amina);
    await h.deliver(dated(h, part(TG.amina, chat, 'p1', 'first')));
    await h.deliver(dated(h, part(TG.amina, chat, 'p2', 'second')));
    await h.deliver(dated(h, privateText(TG.amina, 'compare them')));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(question(h)).toBe('first\nsecond\ncompare them');
  });

  it('answers a group album once when its first part is not addressed and the mention comes two seconds later', async () => {
    const h = await withFiles(2);
    h.model.script(text('Seen.'), text('Never.'));
    const chat = groupChat(GROUP_ID);
    await h.deliver(dated(h, part(TG.amina, chat, 'p1', 'the poster')));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(0);
    h.now.value = new Date(h.now.value.getTime() + 2000);
    await h.deliver(dated(h, part(TG.amina, chat, 'p2', `${BOT_MENTION} is it fine?`)));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(GROUP_ID)).toEqual(['Seen.']);
  });

  it('drops a late part within ten seconds of the answer and starts a new turn for one after that', async () => {
    const h = await withFiles(3);
    h.model.script(text('Once.'), text('Again.'));
    const chat = privateChat(TG.amina);
    await h.deliver(dated(h, part(TG.amina, chat, 'p1', 'look')));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    h.now.value = new Date(h.now.value.getTime() + 9000);
    await h.deliver(dated(h, part(TG.amina, chat, 'p2')));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(1);
    h.now.value = new Date(h.now.value.getTime() + 2000);
    await h.deliver(dated(h, part(TG.amina, chat, 'p3', 'again')));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    expect(h.model.requests).toHaveLength(2);
  });

  it('leaves every message of the album out of the turn context', async () => {
    const h = await withFiles(2);
    h.model.script(text('Two photos.'));
    const chat = privateChat(TG.amina);
    await h.deliver(dated(h, part(TG.amina, chat, 'p1', 'first one')));
    await h.deliver(dated(h, part(TG.amina, chat, 'p2', 'second one')));
    await h.deliver(dated(h, privateText(TG.amina, 'compare them')));
    await vi.advanceTimersByTimeAsync(1500);
    await h.app.idle();
    const recent = recentOf(h);
    expect(recent).not.toContain('first one');
    expect(recent).not.toContain('second one');
    expect(recent).not.toContain('compare them');
  });
});

describe('BurstCollector', () => {
  const fakePart = { message: {} } as BurstPart;

  /** A collector whose background records how each task ends, as the app's logs a rejection. */
  function collect(flush: () => Promise<boolean>) {
    const failures: unknown[] = [];
    let settled = 0;
    const collector = new BurstCollector({
      background: (work) => void work().then(
        () => void (settled += 1),
        (error: unknown) => void (failures.push(error), (settled += 1)),
      ),
      flush,
      now: () => Date.now(),
      busy: () => false,
    });
    return { collector, failures, settled: () => settled };
  }

  it('hands a synchronous throw of the flush to the background as a rejection and settles', async () => {
    vi.useFakeTimers();
    const { collector, failures, settled } = collect(() => {
      throw new Error('boom');
    });
    collector.add('k', fakePart, 'g');
    await vi.advanceTimersByTimeAsync(1500);
    expect(failures).toEqual([new Error('boom')]);
    expect(settled()).toBe(1);
  });

  it('hands a rejected flush to the background as a rejection and settles', async () => {
    vi.useFakeTimers();
    const { collector, failures, settled } = collect(() => Promise.reject<boolean>(new Error('nope')));
    collector.add('k', fakePart, 'g');
    await vi.advanceTimersByTimeAsync(1500);
    expect(failures).toEqual([new Error('nope')]);
    expect(settled()).toBe(1);
  });
});
