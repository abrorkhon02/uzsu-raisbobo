import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { ALBUM_MAX_FILES } from '../../src/bot/albums';
import { text } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, groupChat, photoMessage, privateChat, privateText } from '../helpers/telegram';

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
  const content = h.model.requests[index]!.messages[0]!.content;
  return typeof content === 'string' ? [] : content;
}
const imageBlocks = (h: Harness) => blocks(h).filter((b) => b.type === 'image');
const question = (h: Harness) => (blocks(h).filter((b): b is Anthropic.TextBlockParam => b.type === 'text').at(-1) as Anthropic.TextBlockParam).text;

function part(who: typeof TG.amina, chat: ReturnType<typeof privateChat>, id: string, caption?: string, album = 'album-1') {
  return photoMessage(who, chat, [{ id, size: JPEG.length, width: 800 }], caption, { media_group_id: album });
}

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
    expect(imageBlocks(h)).toHaveLength(ALBUM_MAX_FILES);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Seven.']);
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
});
