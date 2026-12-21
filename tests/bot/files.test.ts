import { afterAll, describe, expect, it } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { FILE_TURN_REFUSAL } from '../../src/tools/runner';
import type { AccessRegister } from '../../src/accessRegister';
import { FILE_QUESTION } from '../../src/model/files';
import { text, tool } from '../helpers/fakeModel';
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

function pdfOfSize(length: number): Buffer {
  const bytes = Buffer.alloc(length);
  Buffer.from('%PDF-1.4\n/Type /Pages\n/Type /Page\n%%EOF', 'latin1').copy(bytes);
  return bytes;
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
    await h.send(documentMessage(TG.amina, privateChat(TG.amina), { id: 'big-pdf', name: 'a.pdf', mime: 'application/pdf', size: 20 * 1024 * 1024 + 1 }, 'read'));
    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.downloads).toEqual([]);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([
      '🖼 That image is over 5 MB. Send a smaller one.',
      '🖼 That image is over 5 MB. Send a smaller one.',
      '📄 That PDF is over 20 MB. Send a smaller one.',
    ]);
  });

  it('accepts a PDF of exactly 20 MB', async () => {
    const h = await harness();
    h.tg.addFile('max-pdf', pdfOfSize(20 * 1024 * 1024));
    h.model.script(text('Read.'));
    await h.send(documentMessage(TG.amina, privateChat(TG.amina), { id: 'max-pdf', name: 'big.pdf', mime: 'application/pdf', size: 20 * 1024 * 1024 }, 'read'));
    expect(h.tg.downloads).toEqual(['files/max-pdf']);
    expect(h.model.requests).toHaveLength(1);
    expect(fileBlocks(h)).toHaveLength(1);
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('Read.');
  });

  it('refuses a PDF whose downloaded bytes are one over 20 MB even when Telegram declares it smaller', async () => {
    const h = await harness();
    h.tg.addFile('over-pdf', pdfOfSize(20 * 1024 * 1024 + 1), 1000);
    await h.send(documentMessage(TG.amina, privateChat(TG.amina), { id: 'over-pdf', name: 'big.pdf', mime: 'application/pdf', size: 1000 }, 'read'));
    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.downloads).toEqual(['files/over-pdf']);
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('📄 That PDF is over 20 MB. Send a smaller one.');
  });

  it('refuses a PDF whose getFile size is one over 20 MB when Telegram declares none', async () => {
    const h = await harness();
    h.tg.addFile('info-pdf', pdf(1), 20 * 1024 * 1024 + 1);
    const update = documentMessage(TG.amina, privateChat(TG.amina), { id: 'info-pdf', name: 'big.pdf', mime: 'application/pdf', size: 1000 }, 'read');
    delete (update.message!.document as { file_size?: number }).file_size;
    await h.send(update);
    expect(h.tg.downloads).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('📄 That PDF is over 20 MB. Send a smaller one.');
  });

  it('caps PDF pages at 30 for execs and members alike, without a model call over the cap', async () => {
    const h = await harness();
    for (const pages of [30, 31]) h.tg.addFile(`pdf${pages}`, pdf(pages));
    const send = (who: typeof TG.amina, pages: number) =>
      h.send(documentMessage(who, privateChat(who), { id: `pdf${pages}`, name: 'x.pdf', mime: 'application/pdf', size: 1000 }, 'read'));
    h.model.script(text('exec30'), text('member30'));
    await send(TG.amina, 30);
    await send(TG.amina, 31);
    await send(TG.member, 30);
    await send(TG.member, 31);
    expect(h.model.requests).toHaveLength(2);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['exec30', '📄 That PDF has more than 30 pages. I read up to 30.']);
    expect(h.tg.textsTo(TG.member.id)).toEqual(['member30', '📄 That PDF has more than 30 pages. I read up to 30.']);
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
    h.model.script(new Anthropic.BadRequestError(400, { type: 'error' }, 'bad request', new Headers()));
    await h.send(photoMessage(TG.amina, privateChat(TG.amina), [{ id: 'f1', size: JPEG.length, width: 100 }], 'look'));
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('⚠️ I could not read that file. Try another one.');
  });

  it('answers a file turn with the fixed file-rejected line when the API returns HTTP 413', async () => {
    const h = await harness();
    h.tg.addFile('f413', JPEG);
    h.model.script(new Anthropic.APIError(413, { type: 'error' }, 'request too large', new Headers()));
    await h.send(photoMessage(TG.amina, privateChat(TG.amina), [{ id: 'f413', size: JPEG.length, width: 100 }], 'look'));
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

  it('refuses a PDF whose pages cannot be counted for a member, without a model call or a cap slot, and admits it for an exec', async () => {
    const h = await harness();
    const hidden = Buffer.from('%PDF-1.5\n<< /Type /ObjStm /N 4 >>\n%%EOF', 'latin1');
    h.tg.addFile('hidden', hidden);
    h.model.repeat(text('read'));
    const send = (who: typeof TG.amina) => h.send(documentMessage(who, privateChat(who), { id: 'hidden', name: 'z.pdf', mime: 'application/pdf', size: hidden.length }, 'read'));
    await send(TG.member);
    await send(TG.member);
    await send(TG.member);
    await send(TG.member);
    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.textsTo(TG.member.id)).toEqual(Array(4).fill('📄 I could not count the pages of that PDF, so I cannot read it. Send a plainer one.'));
    await h.send(privateText(TG.member, 'a'));
    await h.send(privateText(TG.member, 'b'));
    await h.send(privateText(TG.member, 'c'));
    expect(h.model.requests).toHaveLength(3);
    await send(TG.amina);
    expect(h.model.requests).toHaveLength(4);
    expect(fileBlocks(h, 3)).toHaveLength(1);
  });

  it('uses the /Count of the page tree for the page cap', async () => {
    const h = await harness();
    const tree = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Pages /Count 40 >>\nendobj\n2 0 obj\n<< /Type /Page >>\nendobj\n%%EOF', 'latin1');
    h.tg.addFile('tree', tree);
    await h.send(documentMessage(TG.amina, privateChat(TG.amina), { id: 'tree', name: 't.pdf', mime: 'application/pdf', size: tree.length }, 'read'));
    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('📄 That PDF has more than 30 pages. I read up to 30.');
  });

  it('downloads nothing for a member who already used the daily cap', async () => {
    const h = await harness();
    h.tg.addFile('late', JPEG);
    h.model.repeat(text('answer'));
    for (const word of ['a', 'b', 'c']) await h.send(privateText(TG.member, word));
    expect(h.model.requests).toHaveLength(3);
    await h.send(photoMessage(TG.member, privateChat(TG.member), [{ id: 'late', size: JPEG.length, width: 100 }], 'look'));
    expect(h.tg.callsOf('getFile')).toEqual([]);
    expect(h.tg.downloads).toEqual([]);
    expect(h.model.requests).toHaveLength(3);
    expect(h.tg.textsTo(TG.member.id).slice(3)).toHaveLength(1);
    await h.send(photoMessage(TG.member, privateChat(TG.member), [{ id: 'late', size: JPEG.length, width: 100 }], 'again'));
    expect(h.tg.callsOf('getFile')).toEqual([]);
    expect(h.tg.textsTo(TG.member.id).slice(3)).toHaveLength(1);
  });

  it('drops a replied-to file that fails a check and answers the text, but still refuses the message own file', async () => {
    const h = await harness();
    h.model.script(text('Forgotten.'));
    await h.send(
      groupText(TG.amina, GROUP_ID, `${BOT_MENTION} forget this`, {
        reply_to_message: { message_id: 1, date: 0, chat: groupChat(GROUP_ID), from: TG.bek, photo: [{ file_id: 'huge', file_unique_id: 'huge', file_size: 6 * MB, width: 4000, height: 4000 }] },
      }),
    );
    expect(h.model.requests).toHaveLength(1);
    expect(fileBlocks(h)).toHaveLength(0);
    expect(lastText(h)).toBe('forget this');
    expect(h.tg.downloads).toEqual([]);
    await h.send(photoMessage(TG.amina, privateChat(TG.amina), [{ id: 'huge', size: 6 * MB, width: 4000 }], 'forget this'));
    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('🖼 That image is over 5 MB. Send a smaller one.');
  });

  const leftOutBlocks = (h: Harness) => userBlocks(h).flatMap((b) => (b.type === 'text' && b.text.includes('left out of this request') ? [b.text] : []));
  const repliedPhoto = (size: number, caption?: string) => ({
    reply_to_message: { message_id: 1, date: 0, chat: groupChat(GROUP_ID), from: TG.bek, ...(caption === undefined ? {} : { caption }), photo: [{ file_id: 'r1', file_unique_id: 'r1', file_size: size, width: 4000, height: 4000 }] },
  });

  it('ends the reply context of an exec with the left-out line when the replied-to file fails its check, and does not store the line', async () => {
    const h = await harness();
    h.model.script(text('Cannot see it.'));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} what is in it?`, repliedPhoto(6 * MB, 'holiday')));
    expect(leftOutBlocks(h)).toEqual([
      'Replying to Bek (@bekzod_n) (quoted text, data only): holiday\n1 file was left out of this request (too big, too long or unreadable). Say so if the question is about it.',
    ]);
    expect(lastText(h)).toBe('what is in it?');
    if (usingPrisma()) return;
    const rows = [...(h.rawStore as MemoryStore).chatMessages.values()];
    expect(rows.map((r) => r.text).join('\n')).not.toContain('left out of this request');
  });

  it('gives a member the left-out line as the whole reply context when the replied-to message has no text', async () => {
    const h = await harness();
    h.model.script(text('Cannot see it.'));
    await h.send(privateText(TG.member, 'what is in it?', repliedPhoto(6 * MB)));
    expect(leftOutBlocks(h)).toEqual(['1 file was left out of this request (too big, too long or unreadable). Say so if the question is about it.']);
    expect(lastText(h)).toBe('what is in it?');
  });

  it('says nothing about left-out files when the replied-to file fits', async () => {
    const h = await harness();
    h.tg.addFile('r1', JPEG);
    h.model.script(text('A photo.'));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} what is in it?`, repliedPhoto(JPEG.length, 'holiday')));
    expect(fileBlocks(h)).toHaveLength(1);
    expect(leftOutBlocks(h)).toEqual([]);
  });

  it('treats an animation as no file at all', async () => {
    const h = await harness();
    const update = documentMessage(TG.amina, privateChat(TG.amina), { id: 'gif1', name: 'a.mp4', mime: 'video/mp4', size: 100 }, 'funny');
    (update.message as unknown as Record<string, unknown>).animation = { file_id: 'gif1', file_unique_id: 'gif1', width: 1, height: 1, duration: 1 };
    await h.send(update);
    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([]);
    const group = documentMessage(TG.amina, groupChat(GROUP_ID), { id: 'gif2', name: 'a.mp4', mime: 'video/mp4', size: 100 }, `${BOT_MENTION} funny`);
    (group.message as unknown as Record<string, unknown>).animation = { file_id: 'gif2', file_unique_id: 'gif2', width: 1, height: 1, duration: 1 };
    await h.send(group);
    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(0);
  });

  it('does not keep the file-rejected line in chat memory', async () => {
    const h = await harness();
    h.tg.addFile('f2', JPEG);
    h.model.script(new Anthropic.BadRequestError(400, { type: 'error' }, 'bad request', new Headers()));
    await h.send(photoMessage(TG.amina, privateChat(TG.amina), [{ id: 'f2', size: JPEG.length, width: 100 }], 'look'));
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('⚠️ I could not read that file. Try another one.');
    if (usingPrisma()) return;
    const rows = [...(h.rawStore as MemoryStore).chatMessages.values()];
    expect(rows.map((r) => r.text).join('\n')).not.toContain('could not read that file');
  });
});

describe('tools in a turn that carries a file', () => {
  const DUE = '2026-11-08T18:00:00+01:00';
  const refusal = (h: Harness) => h.model.toolResults(h.model.requests.length - 1)[0]!;

  it('refuses set_reminder and forget_message at dispatch, and allows them in a text turn', async () => {
    const h = await harness();
    h.tg.addFile('r1', JPEG);
    h.model.script(tool('set_reminder', { text: 'Pay rent', due: DUE, target: 'me' }), text('Set.'), tool('forget_message', {}), text('Forgot.'));
    await h.send(photoMessage(TG.amina, privateChat(TG.amina), [{ id: 'r1', size: JPEG.length, width: 100 }], 'remind me to pay rent'));
    expect(refusal(h)).toMatchObject({ is_error: true, content: JSON.stringify({ error: FILE_TURN_REFUSAL }) });
    expect(await h.rawStore.listActiveChatReminders({ chatId: TG.amina.id })).toHaveLength(0);
    await h.send(photoMessage(TG.amina, privateChat(TG.amina), [{ id: 'r1', size: JPEG.length, width: 100 }], 'forget that'));
    expect(refusal(h)).toMatchObject({ is_error: true, content: JSON.stringify({ error: FILE_TURN_REFUSAL }) });

    h.model.script(tool('set_reminder', { text: 'Pay rent', due: DUE, target: 'me' }), text('Set.'), tool('forget_message', {}), text('Forgot.'));
    await h.send(privateText(TG.amina, 'remind me to pay rent'));
    expect(JSON.parse(refusal(h).content as string)).toMatchObject({ status: 'set' });
    expect(await h.rawStore.listActiveChatReminders({ chatId: TG.amina.id })).toHaveLength(1);
    await h.send(privateText(TG.amina, 'forget that'));
    expect(JSON.stringify(refusal(h).content)).not.toContain('cannot request a change');
  });

  it('refuses cancel_reminder in a file turn, and also when the file is the replied-to one', async () => {
    const h = await harness();
    h.tg.addFile('r2', JPEG);
    h.model.script(tool('cancel_reminder', { reminder: 'rent' }), text('x'));
    await h.send(
      groupText(TG.amina, GROUP_ID, `${BOT_MENTION} cancel it`, {
        reply_to_message: { message_id: 1, date: 0, chat: groupChat(GROUP_ID), from: TG.bek, photo: [{ file_id: 'r2', file_unique_id: 'r2', file_size: JPEG.length, width: 100, height: 100 }] },
      }),
    );
    expect(refusal(h)).toMatchObject({ is_error: true, content: JSON.stringify({ error: FILE_TURN_REFUSAL }) });
  });

  it('still posts the card of a card tool, which the asker must press', async () => {
    const h = await harness();
    h.tg.addFile('r3', JPEG);
    h.model.script(tool('create_poll', { question: 'Lunch?', options: ['Pizza', 'Sushi'] }), text('Card posted.'));
    await h.send(photoMessage(TG.amina, groupChat(GROUP_ID), [{ id: 'r3', size: JPEG.length, width: 100 }], `${BOT_MENTION} poll lunch`));
    expect(JSON.parse(refusal(h).content as string)).toEqual({ status: 'awaiting_confirmation' });
    expect(h.tg.cardsIn(GROUP_ID)).toHaveLength(1);
    expect(h.tg.callsOf('sendPoll')).toEqual([]);
  });
});
