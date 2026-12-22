import type { Update } from 'grammy/types';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { devRows, markRead } from '../helpers/devMessages';
import { text } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, START_TIME, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import type { MemoryStore } from '../helpers/memoryStore';
import { BOT_INFO, businessMessage, edited, groupChat, groupText, photoMessage, privateChat, privateText, voiceMessage } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DAY = 24 * 60 * 60 * 1000;
const OWNER = TG.amina;
const CHAT = privateChat(OWNER);

const REGISTER: AccessRegister = {
  on: true,
  groups: [{ key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' }],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 100, maxAnswerTokens: 400 },
};

let h: Harness;
beforeEach(async () => {
  h = await createHarness({ register: REGISTER, ideasOwner: OWNER.id });
});

/** A message of the owner's private chat that the reply points at. */
function repliedTo(content: Record<string, unknown>, from: unknown = BOT_INFO) {
  return { reply_to_message: { message_id: 900, date: 1, chat: CHAT, from, ...content } };
}

function idOf(update: Update): number {
  return update.message!.message_id;
}

/** Every stored chat memory text, people's and Rais's. */
async function memoryTexts(): Promise<string[]> {
  if (usingPrisma()) return (await testPrisma().chatMessage.findMany()).map((row) => row.text);
  return [...(h.rawStore as MemoryStore).chatMessages.values()].map((row) => row.text);
}

/** The update reached the ordinary question path: the model answered it and nothing was stored for the session. */
async function expectAnswered(update: Update): Promise<void> {
  h.model.script(text('An ordinary answer.'));
  await h.send(update);
  expect(await devRows(h.rawStore)).toEqual([]);
  expect(h.tg.textsTo(update.message!.chat.id)).toEqual(['An ordinary answer.']);
}

describe('a message for the development session', () => {
  it('stores the text without the command and answers that it is passed on', async () => {
    const plain = privateText(OWNER, '/dev ship the fix');
    const named = privateText(OWNER, `/dev@${BOT_INFO.username}\nand the second`);

    await h.send(plain);
    await h.send(named);

    expect(await devRows(h.rawStore)).toEqual([
      { messageId: idOf(plain), text: 'ship the fix', replyText: null, fileId: null, fileKind: null },
      { messageId: idOf(named), text: 'and the second', replyText: null, fileId: null, fileKind: null },
    ]);
    expect(h.tg.textsTo(OWNER.id)).toEqual(['Passed on.', 'Passed on.']);
  });

  it('stores the largest size of a captioned photo', async () => {
    const update = photoMessage(OWNER, CHAT, [{ id: 'small', size: 100, width: 90 }, { id: 'large', size: 900, width: 800 }], '/dev this screen');

    await h.send(update);

    expect(await devRows(h.rawStore)).toEqual([{ messageId: idOf(update), text: 'this screen', replyText: null, fileId: 'large', fileKind: 'photo' }]);
  });

  it('keeps the replied-to answer and its file next to a /dev reply', async () => {
    const update = privateText(OWNER, '/dev look at this', repliedTo({ caption: 'an ordinary answer', document: { file_id: 'doc1', file_unique_id: 'doc1' } }));

    await h.send(update);

    expect(await devRows(h.rawStore)).toEqual([{ messageId: idOf(update), text: 'look at this', replyText: 'an ordinary answer', fileId: 'doc1', fileKind: 'document' }]);
  });

  it('takes a reply to a captioned "Dev: " message without the command', async () => {
    const mockup = repliedTo({ caption: 'Dev: here is the mockup', photo: [{ file_id: 'mock', file_unique_id: 'mock', width: 90, height: 90 }] });
    const update = privateText(OWNER, 'looks good', mockup);

    await h.send(update);

    expect(await devRows(h.rawStore)).toEqual([{ messageId: idOf(update), text: 'looks good', replyText: 'Dev: here is the mockup', fileId: 'mock', fileKind: 'photo' }]);
    expect(h.tg.textsTo(OWNER.id)).toEqual(['Passed on.']);
  });

  it('takes a reply that starts with another command', async () => {
    const update = privateText(OWNER, '/ideas shows closed ones', repliedTo({ text: 'Dev: what is wrong?' }));

    await h.send(update);

    expect(await devRows(h.rawStore)).toEqual([{ messageId: idOf(update), text: '/ideas shows closed ones', replyText: 'Dev: what is wrong?', fileId: null, fileKind: null }]);
    expect(h.tg.textsTo(OWNER.id)).toEqual(['Passed on.']);
  });

  it.each(['/dev@other_bot ship it', '/start@other_bot'])('ignores a reply to a "Dev: " message that starts with a command for another bot: %s', async (words) => {
    await h.send(privateText(OWNER, words, repliedTo({ text: 'Dev: ship it now?' })));

    expect(await devRows(h.rawStore)).toEqual([]);
    expect(h.tg.textsTo(OWNER.id)).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
    expect(await memoryTexts()).toEqual([]);
  });

  it('stores a round video note as a video', async () => {
    const update = voiceMessage(OWNER, CHAT, { id: 'round', duration: 3 }, undefined, repliedTo({ text: 'Dev: show me' }), 'video_note');

    await h.send(update);

    expect(await devRows(h.rawStore)).toEqual([{ messageId: idOf(update), text: '', replyText: 'Dev: show me', fileId: 'round', fileKind: 'video' }]);
  });

  it.each(['audio', 'video'] as const)('stores the id and kind of the %s it was sent with', async (kind) => {
    const update = privateText(OWNER, '', { text: undefined, caption: '/dev listen', [kind]: { file_id: 'f1', file_unique_id: 'f1', duration: 3, width: 90, height: 90 } });

    await h.send(update);

    expect(await devRows(h.rawStore)).toEqual([{ messageId: idOf(update), text: 'listen', replyText: null, fileId: 'f1', fileKind: kind }]);
  });

  it('refuses a sticker sent as a reply to a "Dev: " message', async () => {
    const sticker = { file_id: 'st', file_unique_id: 'st', type: 'regular', width: 512, height: 512, is_animated: false, is_video: false };
    const update = privateText(OWNER, '', { ...repliedTo({ caption: 'Dev: the draft', document: { file_id: 'draft', file_unique_id: 'draft' } }), text: undefined, sticker });

    await h.send(update);

    expect(await devRows(h.rawStore)).toEqual([]);
    expect(h.tg.textsTo(OWNER.id)).toEqual(['That kind of message cannot be passed on.']);
    expect(h.model.requests).toHaveLength(0);
  });

  it('stores a bare /dev sent as a reply, for the sake of the replied-to message', async () => {
    const update = privateText(OWNER, '/dev', repliedTo({ text: 'an ordinary answer' }));

    await h.send(update);

    expect(await devRows(h.rawStore)).toEqual([{ messageId: idOf(update), text: '', replyText: 'an ordinary answer', fileId: null, fileKind: null }]);
    expect(h.tg.textsTo(OWNER.id)).toEqual(['Passed on.']);
  });

  it('takes the file of the message itself over the replied-to one', async () => {
    const update = voiceMessage(OWNER, CHAT, { id: 'mine', duration: 3 }, undefined, repliedTo({ text: 'Dev: which one?', document: { file_id: 'theirs', file_unique_id: 'theirs' } }));

    await h.send(update);

    expect(await devRows(h.rawStore)).toEqual([{ messageId: idOf(update), text: '', replyText: 'Dev: which one?', fileId: 'mine', fileKind: 'voice' }]);
  });

  it('takes a reply to a "Dev: " message without the command', async () => {
    const update = privateText(OWNER, 'yes, do that', repliedTo({ text: 'Dev: ship it now?' }));

    await h.send(update);

    expect(await devRows(h.rawStore)).toEqual([{ messageId: idOf(update), text: 'yes, do that', replyText: 'Dev: ship it now?', fileId: null, fileKind: null }]);
    expect(h.tg.textsTo(OWNER.id)).toEqual(['Passed on.']);
  });

  it('stores one row and answers once when the same message is delivered twice', async () => {
    const update = privateText(OWNER, '/dev once');

    await h.send(update);
    await h.send(update);

    expect(await devRows(h.rawStore)).toHaveLength(1);
    expect(h.tg.textsTo(OWNER.id)).toEqual(['Passed on.']);
  });

  it('asks for the text of a bare /dev and stores nothing', async () => {
    await h.send(privateText(OWNER, '/dev'));

    expect(await devRows(h.rawStore)).toEqual([]);
    expect(h.tg.textsTo(OWNER.id)).toEqual(['Send /dev and your text in one message.']);
  });

  it('asks for the text of a bare /dev that replies to a sticker and stores nothing', async () => {
    const sticker = { file_id: 'st', file_unique_id: 'st', type: 'regular', width: 512, height: 512, is_animated: false, is_video: false };

    await h.send(privateText(OWNER, '/dev', repliedTo({ sticker }, OWNER)));

    expect(await devRows(h.rawStore)).toEqual([]);
    expect(h.tg.textsTo(OWNER.id)).toEqual(['Send /dev and your text in one message.']);
  });

  it('stores the later parts of a /dev album and answers once', async () => {
    const group = { media_group_id: 'album1' };
    const first = photoMessage(OWNER, CHAT, [{ id: 'one', size: 100, width: 90 }], '/dev two screens', group);
    const second = photoMessage(OWNER, CHAT, [{ id: 'two', size: 100, width: 90 }], undefined, group);

    await h.send(first);
    await h.send(second);

    expect(await devRows(h.rawStore)).toEqual([
      { messageId: idOf(first), text: 'two screens', replyText: null, fileId: 'one', fileKind: 'photo' },
      { messageId: idOf(second), text: '', replyText: null, fileId: 'two', fileKind: 'photo' },
    ]);
    expect(h.tg.textsTo(OWNER.id)).toEqual(['Passed on.']);
    expect(h.model.requests).toHaveLength(0);
  });

  it('says so when the write fails', async () => {
    h.failStore('createDevMessage');

    await h.send(privateText(OWNER, '/dev lost'));

    expect(await devRows(h.rawStore)).toEqual([]);
    expect(h.tg.textsTo(OWNER.id)).toEqual(['That could not be passed on. Try again.']);
    expect(h.logs.join('')).toContain('dev_message_failed');
  });

  it('makes no model call', async () => {
    await h.send(privateText(OWNER, '/dev what is the status?'));
    await h.send(privateText(OWNER, 'and now?', repliedTo({ text: 'Dev: live' })));

    expect(h.model.requests).toHaveLength(0);
  });

  it('keeps neither the message nor the answer in chat memory', async () => {
    h.model.script(text('Hello.'));
    await h.send(privateText(OWNER, 'an ordinary question'));

    await h.send(privateText(OWNER, '/dev keep out'));
    await h.send(privateText(OWNER, 'also out', repliedTo({ text: 'Dev: live' })));
    await h.send(privateText(OWNER, '/dev'));

    expect((await memoryTexts()).sort()).toEqual(['Hello.', 'an ordinary question']);
  });

  it('keeps an edit that now starts with /dev out of chat memory and leaves the stored rows alone', async () => {
    h.model.script(text('Hello.'));
    const ordinary = privateText(OWNER, 'an ordinary question');
    await h.send(ordinary);
    const stored = privateText(OWNER, '/dev first wording');
    await h.send(stored);

    await h.send(edited({ ...ordinary, message: { ...ordinary.message!, text: '/dev secret' } }));
    await h.send(edited({ ...stored, message: { ...stored.message!, text: '/dev second wording' } }));

    expect((await memoryTexts()).sort()).toEqual(['Hello.', 'an ordinary question']);
    expect((await devRows(h.rawStore)).map((row) => row.text)).toEqual(['first wording']);
    expect(h.tg.textsTo(OWNER.id)).toEqual(['Hello.', 'Passed on.']);
  });

  it('keeps an edit of a reply to a "Dev: " message out of chat memory', async () => {
    h.model.script(text('Hello.'));
    const ordinary = privateText(OWNER, 'an ordinary question');
    await h.send(ordinary);

    await h.send(edited({ ...ordinary, message: { ...ordinary.message!, ...repliedTo({ text: 'Dev: live' }), text: 'secret' } as never }));

    expect((await memoryTexts()).sort()).toEqual(['Hello.', 'an ordinary question']);
    expect(await devRows(h.rawStore)).toEqual([]);
  });

  it('logs neither the text nor the file id', async () => {
    await h.send(photoMessage(OWNER, CHAT, [{ id: 'secret-file-id', size: 100, width: 90 }], '/dev secret words'));

    const logs = h.logs.join('');
    expect(logs).toContain('dev_message_stored');
    expect(logs).not.toContain('secret words');
    expect(logs).not.toContain('secret-file-id');
  });

  it('is deleted by the sweep 30 days after it was read', async () => {
    const old = privateText(OWNER, '/dev old');
    const recent = privateText(OWNER, '/dev recent');
    await h.send(old);
    await h.send(recent);
    // The sweep runs one minute after START_TIME.
    await markRead(h.rawStore, idOf(old), new Date(START_TIME.getTime() - 30 * DAY));
    await markRead(h.rawStore, idOf(recent), new Date(START_TIME.getTime() - 29 * DAY));

    await h.advance(60_000);

    expect((await devRows(h.rawStore)).map((row) => row.text)).toEqual(['recent']);
  });
});

describe('a message that is not for the development session', () => {
  it("passes another exec's /dev on to the question path", async () => {
    await expectAnswered(privateText(TG.bek, '/dev hello'));
  });

  it('passes a /dev for another bot on to the question path', async () => {
    await expectAnswered(privateText(OWNER, '/dev@other_bot hello'));
  });

  it("passes a forwarded /dev on to the question path: another person's words are not the owner's", async () => {
    await expectAnswered(privateText(OWNER, '/dev drop the old table', { forward_origin: { type: 'user', sender_user: TG.bek, date: 0 } }));
  });

  it('passes a word that only starts like the command on to the question path', async () => {
    await expectAnswered(privateText(OWNER, '/developer hello'));
  });

  it('passes a reply to an ordinary answer on to the question path', async () => {
    await expectAnswered(privateText(OWNER, 'tell me more', repliedTo({ text: 'an ordinary answer' })));
  });

  it("passes a reply to another person's \"Dev: \" message on to the question path", async () => {
    await expectAnswered(privateText(OWNER, 'what is this?', repliedTo({ text: 'Dev: not from Rais' }, TG.bek)));
  });

  it("ignores the owner's /dev in a group", async () => {
    await h.send(groupText(OWNER, GROUP_ID, '/dev in the group'));

    expect(await devRows(h.rawStore)).toEqual([]);
    expect(h.tg.textsTo(GROUP_ID)).toEqual([]);
  });

  it('passes a group reply to a "Dev: " message on to the question path', async () => {
    await expectAnswered(groupText(OWNER, GROUP_ID, 'reply', { reply_to_message: { message_id: 901, date: 1, chat: groupChat(GROUP_ID), from: BOT_INFO, text: 'Dev: x' } }));
  });

  it('passes an edit of an ordinary message on to chat memory', async () => {
    h.model.script(text('Hello.'));
    const ordinary = privateText(OWNER, 'an ordinary question');
    await h.send(ordinary);

    await h.send(edited({ ...ordinary, message: { ...ordinary.message!, text: 'a better question' } }));

    expect((await memoryTexts()).sort()).toEqual(['Hello.', 'a better question']);
  });

  it('passes /dev on to the question path while the register names no owner of the channel', async () => {
    h = await createHarness({ register: REGISTER, ideasOwner: null });

    await expectAnswered(privateText(OWNER, '/dev hello'));
  });

  it('ignores a /dev sent over a business connection', async () => {
    await h.send(businessMessage(OWNER, '/dev business'));

    expect(await devRows(h.rawStore)).toEqual([]);
    expect(h.tg.textsTo(OWNER.id)).toEqual([]);
  });
});
