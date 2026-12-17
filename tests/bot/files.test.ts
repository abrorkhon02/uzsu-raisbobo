import { afterAll, describe, expect, it } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import type { AccessRegister } from '../../src/accessRegister';
import { FILE_QUESTION } from '../../src/model/files';
import { text } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { documentMessage, groupChat, groupText, photoMessage, privateChat, privateText, BOT_MENTION } from '../helpers/telegram';
import type { MemoryStore } from '../helpers/memoryStore';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_MEMBERS = -1001000000400;
const MB = 1024 * 1024;
const JPEG = Buffer.from('fake-jpeg-bytes');
const JPEG_B64 = JPEG.toString('base64');

function pdf(pages: number): Buffer {
  return Buffer.from(`%PDF-1.4\n/Type /Pages\n${'/Type /Page\n'.repeat(pages)}%%EOF`, 'latin1');
}

const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 3, maxAnswerTokens: 400 },
};

async function harness(): Promise<Harness> {
  const h = await createHarness({ register });
  h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
  return h;
}

function userBlocks(h: Harness, index = 0): Anthropic.ContentBlockParam[] {
  const content = h.model.requests[index]!.messages[0]!.content;
  return typeof content === 'string' ? [] : content;
}

const fileBlocks = (h: Harness, index = 0) => userBlocks(h, index).filter((b) => b.type === 'image' || b.type === 'document');
const lastText = (h: Harness) => {
  const blocks = userBlocks(h).filter((b): b is Anthropic.TextBlockParam => b.type === 'text');
  return blocks.at(-1)!.text;
};

describe('photos and PDFs', () => {
  it('sends a photo with its caption as an image block, the largest size within the limit', async () => {
    const h = await harness();
    h.tg.addFile('small', 'x');
    h.tg.addFile('big', JPEG);
    h.model.script(text('A cat.'));
    await h.send(
      photoMessage(TG.amina, privateChat(TG.amina), [{ id: 'small', size: 10, width: 90 }, { id: 'big', size: JPEG.length, width: 1280 }], 'What animal?'),
    );
    expect(fileBlocks(h)).toEqual([{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: JPEG_B64 } }]);
    expect(lastText(h)).toBe('What animal?');
    expect(h.tg.downloads).toEqual(['files/big']);
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('A cat.');
  });

  it('asks "What is this?" when the photo has no caption, and skips a size over the limit', async () => {
    const h = await harness();
    h.tg.addFile('mid', JPEG);
    h.model.script(text('A photo.'));
    await h.send(photoMessage(TG.amina, privateChat(TG.amina), [{ id: 'mid', size: JPEG.length, width: 800 }, { id: 'huge', size: 6 * MB, width: 4000 }]));
    expect(lastText(h)).toBe(FILE_QUESTION);
    expect(h.tg.downloads).toEqual(['files/mid']);
  });

  it('sends a PDF as a document block and an image document as an image block', async () => {
    const h = await harness();
    const bytes = pdf(3);
    h.tg.addFile('doc1', bytes);
    h.tg.addFile('img1', JPEG);
    h.model.script(text('A PDF.'), text('A PNG.'));
    await h.send(documentMessage(TG.amina, privateChat(TG.amina), { id: 'doc1', name: 'plan.pdf', mime: 'application/pdf', size: bytes.length }, 'Summarise'));
    await h.send(documentMessage(TG.amina, privateChat(TG.amina), { id: 'img1', name: 'a.png', mime: 'image/png', size: JPEG.length }, 'Describe'));
    expect(fileBlocks(h, 0)).toEqual([{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: bytes.toString('base64') } }]);
    expect(fileBlocks(h, 1)).toEqual([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: JPEG_B64 } }]);
  });

  it('reads the photo an addressed message replies to', async () => {
    const h = await harness();
    h.tg.addFile('p1', JPEG);
    h.model.script(text('It is a photo.'));
    await h.send(
      groupText(TG.amina, GROUP_ID, `${BOT_MENTION} what is in it?`, {
        reply_to_message: { message_id: 1, date: 0, chat: groupChat(GROUP_ID), from: TG.bek, photo: [{ file_id: 'p1', file_unique_id: 'p1', file_size: JPEG.length, width: 100, height: 100 }] },
      }),
    );
    expect(fileBlocks(h)).toHaveLength(1);
    expect(lastText(h)).toBe('what is in it?');
  });

  it('reads a photo captioned with a mention in a group, and ignores one that is not addressed', async () => {
    const h = await harness();
    h.tg.addFile('p2', JPEG);
    h.model.script(text('Seen.'));
    await h.send(photoMessage(TG.amina, groupChat(GROUP_ID), [{ id: 'p2', size: JPEG.length, width: 100 }], 'nice'));
    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.downloads).toEqual([]);
    await h.send(photoMessage(TG.amina, groupChat(GROUP_ID), [{ id: 'p2', size: JPEG.length, width: 100 }], `${BOT_MENTION} what is this?`));
    expect(h.model.requests).toHaveLength(1);
    expect(lastText(h)).toBe('what is this?');
  });

  it('refuses an oversize image and PDF with a fixed line and no model call', async () => {
    const h = await harness();
    h.tg.addFile('big-img', JPEG, 6 * MB);
    h.tg.addFile('big-pdf', pdf(1));
    await h.send(photoMessage(TG.amina, privateChat(TG.amina), [{ id: 'huge', size: 6 * MB, width: 4000 }], 'look'));
    await h.send(photoMessage(TG.amina, privateChat(TG.amina), [{ id: 'big-img', size: 100, width: 100 }], 'look'));
    await h.send(documentMessage(TG.amina, privateChat(TG.amina), { id: 'big-pdf', name: 'a.pdf', mime: 'application/pdf', size: 11 * MB }, 'read'));
    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.downloads).toEqual([]);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([
      '🖼 That image is over 5 MB. Send a smaller one.',
      '🖼 That image is over 5 MB. Send a smaller one.',
      '📄 That PDF is over 10 MB. Send a smaller one.',
    ]);
  });

  it('caps PDF pages at 20 for execs and 5 for members, without a model call over the cap', async () => {
    const h = await harness();
    for (const pages of [20, 21, 5, 6]) h.tg.addFile(`pdf${pages}`, pdf(pages));
    const send = (who: typeof TG.amina, pages: number) =>
      h.send(documentMessage(who, privateChat(who), { id: `pdf${pages}`, name: 'x.pdf', mime: 'application/pdf', size: 1000 }, 'read'));
    h.model.script(text('ok20'), text('ok5'));
    await send(TG.amina, 20);
    await send(TG.amina, 21);
    await send(TG.member, 5);
    await send(TG.member, 6);
    expect(h.model.requests).toHaveLength(2);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['ok20', '📄 That PDF has more than 20 pages. I read up to 20.']);
    expect(h.tg.textsTo(TG.member.id)).toEqual(['ok5', '📄 That PDF has more than 5 pages. I read up to 5.']);
  });

  it('counts a member request with a file once against the daily cap, and a refused file not at all', async () => {
    const h = await harness();
    h.tg.addFile('m1', JPEG);
    h.model.repeat(text('answer'));
    for (let i = 0; i < 4; i += 1) {
      await h.send(photoMessage(TG.member, privateChat(TG.member), [{ id: 'huge', size: 6 * MB, width: 4000 }], 'refused'));
    }
    expect(h.model.requests).toHaveLength(0);
    await h.send(photoMessage(TG.member, privateChat(TG.member), [{ id: 'm1', size: JPEG.length, width: 100 }], 'file'));
    await h.send(privateText(TG.member, 'second question'));
    await h.send(privateText(TG.member, 'third question'));
    expect(h.model.requests).toHaveLength(3);
    await h.send(privateText(TG.member, 'fourth question'));
    expect(h.model.requests).toHaveLength(3);
    expect(fileBlocks(h, 0)).toHaveLength(1);
  });

  it('answers an unsupported document with a fixed line only when it is addressed', async () => {
    const h = await harness();
    const zip = { id: 'z1', name: 'a.zip', mime: 'application/zip', size: 100 };
    await h.send(documentMessage(TG.amina, groupChat(GROUP_ID), zip, 'archive'));
    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(0);
    await h.send(documentMessage(TG.amina, privateChat(TG.amina), zip, 'archive'));
    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['I read photos, images (JPEG, PNG, GIF, WebP) and PDFs. That file is none of these.']);
  });

  it('answers with a fixed line when the download or the model fails, without crashing', async () => {
    const h = await harness();
    h.tg.addFile('f1', JPEG);
    h.tg.failDownloads = true;
    await h.send(photoMessage(TG.amina, privateChat(TG.amina), [{ id: 'f1', size: JPEG.length, width: 100 }], 'look'));
    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('⚠️ I could not get that file from Telegram. Send it again.');
    h.tg.failDownloads = false;
    const rejected = Object.assign(new Error('bad'), {});
    Object.setPrototypeOf(rejected, (await import('@anthropic-ai/sdk')).default.BadRequestError.prototype);
    h.model.script(rejected);
    await h.send(photoMessage(TG.amina, privateChat(TG.amina), [{ id: 'f1', size: JPEG.length, width: 100 }], 'look'));
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('⚠️ I could not read that file. Try another one.');
  });

  it('keeps the caption and a marker in chat memory, never the bytes, and logs no names or captions', async () => {
    const h = await harness();
    const bytes = pdf(2);
    h.tg.addFile('doc9', bytes);
    h.model.script(text('Done.'));
    await h.send(documentMessage(TG.amina, privateChat(TG.amina), { id: 'doc9', name: 'secret-plan.pdf', mime: 'application/pdf', size: bytes.length }, 'confidential caption'));
    if (usingPrisma()) return;
    const rows = [...(h.rawStore as MemoryStore).chatMessages.values()];
    expect(rows.map((r) => r.text)).toContain('confidential caption\n[PDF: secret-plan.pdf]');
    expect(JSON.stringify(rows)).not.toContain(bytes.toString('base64'));
    const logs = h.logs.join('');
    expect(logs).not.toContain('secret-plan');
    expect(logs).not.toContain('confidential caption');
    expect(logs).toContain('file_read');
  });
});
