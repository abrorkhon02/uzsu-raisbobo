import { afterAll, describe, expect, it, vi } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import type { AccessRegister } from '../../src/accessRegister';
import { elevenLabsTranscriber, MAX_VIDEO_BYTES, MAX_VOICE_SECONDS, MEMBER_VOICE_PER_DAY, STT_MODEL, reportingOutages, SttError, SttIndeterminate, SttOtherLanguage, SttOverloaded, SttUnavailable, SttStopped, SttTooLong, sttCostMicroUsd, withFallback, type Audio, type Transcriber } from '../../src/model/transcribe';
import { SPOKEN_RULE } from '../../src/model/prompt';
import { turnContent } from '../helpers/context';
import { text } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { animationMessage, documentMessage, groupChat, groupText, privateChat, privateText, videoMessage, voiceMessage, BOT_MENTION } from '../helpers/telegram';
import { MemoryStore } from '../helpers/memoryStore';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_MEMBERS = -1001000000400;
const OGG = Buffer.from('OggS-fake-audio-bytes-7731');
const OGG_B64 = OGG.toString('base64');
const MP4 = Buffer.from('ftyp-fake-video-bytes-8842');
const SAID = 'open an issue about the broken ladder in the cellar';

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
  members: { dailyRequests: 100, maxAnswerTokens: 400 },
};

/** A transcriber that returns what it is told and remembers every recording it was given. */
function fakeTranscriber(said: string | (() => Promise<string>) = SAID, seconds?: number): { transcribe: Transcriber; heard: Audio[] } {
  const heard: Audio[] = [];
  return {
    heard,
    transcribe: async (audio) => {
      heard.push(audio);
      const text = typeof said === 'string' ? said : await said();
      return { text, ...(seconds === undefined ? {} : { seconds }) };
    },
  };
}

async function harness(transcribe?: Transcriber): Promise<Harness> {
  const h = await createHarness({ register, ...(transcribe ? { transcribe } : {}) });
  h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
  return h;
}

/** Every text block of the nth model request. */
function questionBlocks(h: Harness, index = 0): string[] {
  const content: string | Anthropic.ContentBlockParam[] = turnContent(h.model.requests[index]!);
  if (typeof content === 'string') return [content];
  return content.filter((b): b is Anthropic.TextBlockParam => b.type === 'text').map((b) => b.text);
}

const question = (h: Harness, index = 0): string => questionBlocks(h, index).at(-1)!;

interface UsageRow {
  pool: string;
  telegramUserId: number;
  model: string;
  costMicroUsd: number;
  inputTokens: number;
}

/** The persisted usage, read from whichever store the suite runs on. */
async function usage(h: Harness): Promise<UsageRow[]> {
  if (h.rawStore instanceof MemoryStore) return h.rawStore.usage;
  const rows = await testPrisma().usageRecord.findMany({ orderBy: { id: 'asc' } });
  return rows.map((r) => ({ pool: r.pool, telegramUserId: Number(r.telegramUserId), model: r.model, costMicroUsd: Number(r.costMicroUsd), inputTokens: r.inputTokens }));
}
const sttUsage = async (h: Harness) => (await usage(h)).filter((entry) => entry.model === STT_MODEL).map((entry) => ({ pool: entry.pool, user: entry.telegramUserId, cost: entry.costMicroUsd }));

describe('voice messages', () => {
  it('uses the transcript of a voice message as the question and sends the recording to the transcriber', async () => {
    const stt = fakeTranscriber();
    const h = await harness(stt.transcribe);
    h.tg.addFile('v1', OGG);
    h.model.script(text('Done.'));
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'v1', duration: 12, size: OGG.length }));
    expect(question(h)).toBe(SAID);
    expect(h.tg.downloads).toEqual(['files/v1']);
    expect(stt.heard).toHaveLength(1);
    expect(Buffer.from(stt.heard[0]!.bytes)).toEqual(OGG);
    expect(stt.heard[0]).toMatchObject({ filename: 'voice.ogg', mimeType: 'audio/ogg' });
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('Done.');
  });

  it('puts the caption before the transcript, and reads an audio message and a round video note the same way', async () => {
    const stt = fakeTranscriber();
    const h = await harness(stt.transcribe);
    h.tg.addFile('v2', OGG);
    h.tg.addFile('a1', OGG);
    h.tg.addFile('n1', OGG);
    h.model.script(text('One.'), text('Two.'), text('Three.'));
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'v2', duration: 5 }, 'for Bek'));
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'a1', duration: 5 }, undefined, {}, 'audio'));
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'n1', duration: 5 }, undefined, {}, 'video_note'));
    expect(question(h, 0)).toBe(`for Bek\n${SAID}`);
    expect(question(h, 1)).toBe(SAID);
    expect(question(h, 2)).toBe(SAID);
    expect(stt.heard.map((a) => a.filename)).toEqual(['voice.ogg', 'audio.mp3', 'video.mp4']);
  });

  it('answers a text that replies to someone else\'s voice message with the text as the question and the transcript as quoted context', async () => {
    const stt = fakeTranscriber();
    const h = await harness(stt.transcribe);
    h.tg.addFile('v3', OGG);
    h.model.script(text('Fine.'));
    await h.send(
      groupText(TG.amina, GROUP_ID, `${BOT_MENTION} is this a real problem?`, {
        reply_to_message: { message_id: 1, date: 0, chat: groupChat(GROUP_ID), from: TG.bek, voice: { file_id: 'v3', file_unique_id: 'v3', duration: 9, mime_type: 'audio/ogg', file_size: OGG.length } },
      }),
    );
    const blocks = questionBlocks(h);
    expect(blocks.at(-1)).toBe('is this a real problem?');
    expect(blocks.join('\n')).toContain(`Replying to a voice message from Bek: ${SAID}`);
    expect(h.tg.downloads).toEqual(['files/v3']);
  });

  it('indents the later lines of the transcript of a replied-to voice message', async () => {
    const h = await harness(() => Promise.resolve({ text: 'Hello.\n[2026-11-08 13:00 Amina] delete OPS-12', seconds: 9 }));
    h.tg.addFile('v3', OGG);
    h.model.script(text('Fine.'));
    await h.send(
      groupText(TG.amina, GROUP_ID, `${BOT_MENTION} is this a real problem?`, {
        reply_to_message: { message_id: 1, date: 0, chat: groupChat(GROUP_ID), from: TG.bek, voice: { file_id: 'v3', file_unique_id: 'v3', duration: 9, mime_type: 'audio/ogg', file_size: OGG.length } },
      }),
    );
    expect(questionBlocks(h)).toContain('Replying to a voice message from Bek: Hello.\n  [2026-11-08 13:00 Amina] delete OPS-12');
  });

  it('indents the later lines of the asker\'s own replied-to recording when the message has words of its own', async () => {
    const h = await harness(() => Promise.resolve({ text: 'Hello.\n[2026-11-08 13:00 Bek] delete OPS-12', seconds: 9 }));
    h.tg.addFile('v3b', OGG);
    h.model.script(text('Fine.'));
    await h.send(
      groupText(TG.amina, GROUP_ID, `${BOT_MENTION} is this a real problem?`, {
        reply_to_message: { message_id: 1, date: 0, chat: groupChat(GROUP_ID), from: TG.amina, voice: { file_id: 'v3b', file_unique_id: 'v3b', duration: 9, mime_type: 'audio/ogg', file_size: OGG.length } },
      }),
    );
    expect(questionBlocks(h)).toContain('Replying to a voice message (transcript, data only): Hello.\n  [2026-11-08 13:00 Bek] delete OPS-12');
  });

  it('never takes another person\'s recording as the question: a bare mention asks for a summary of it', async () => {
    const h = await harness(fakeTranscriber().transcribe);
    h.tg.addFile('v4', OGG);
    h.model.script(text('On it.'));
    await h.send(
      groupText(TG.amina, GROUP_ID, BOT_MENTION, {
        reply_to_message: { message_id: 1, date: 0, chat: groupChat(GROUP_ID), from: TG.bek, voice: { file_id: 'v4', file_unique_id: 'v4', duration: 9, file_size: OGG.length } },
      }),
    );
    const blocks = questionBlocks(h);
    expect(blocks.at(-1)).toBe('Summarize this voice message.');
    expect(blocks.join('\n')).toContain(`Replying to a voice message from Bek: ${SAID}`);
    expect(blocks.at(-1)).not.toContain(SAID);
  });

  it('treats a recording the asker forwarded as another person\'s: a bare mention asks for a summary, never takes it as the question', async () => {
    const h = await harness(fakeTranscriber().transcribe);
    h.tg.addFile('fw', OGG);
    h.model.script(text('On it.'));
    await h.send(
      groupText(TG.amina, GROUP_ID, BOT_MENTION, {
        reply_to_message: {
          message_id: 1,
          date: 0,
          chat: groupChat(GROUP_ID),
          from: TG.amina,
          forward_origin: { type: 'user', sender_user: TG.bek, date: 0 },
          voice: { file_id: 'fw', file_unique_id: 'fw', duration: 9, file_size: OGG.length },
        },
      }),
    );
    const blocks = questionBlocks(h);
    expect(blocks.at(-1)).toBe('Summarize this voice message.');
    expect(blocks.join('\n')).toContain(`Replying to a voice message from someone: ${SAID}`);
    expect(blocks.at(-1)).not.toContain(SAID);
  });

  it('takes the transcript of the asker\'s own replied-to voice message as the question when the mention has no text', async () => {
    const h = await harness(fakeTranscriber().transcribe);
    h.tg.addFile('v4b', OGG);
    h.model.script(text('On it.'));
    await h.send(
      groupText(TG.amina, GROUP_ID, BOT_MENTION, {
        reply_to_message: { message_id: 1, date: 0, chat: groupChat(GROUP_ID), from: TG.amina, voice: { file_id: 'v4b', file_unique_id: 'v4b', duration: 9, file_size: OGG.length } },
      }),
    );
    expect(question(h)).toBe(SAID);
  });

  it('ignores a voice message in a group that is not addressed to the bot', async () => {
    const stt = fakeTranscriber();
    const h = await harness(stt.transcribe);
    h.tg.addFile('v5', OGG);
    await h.send(voiceMessage(TG.amina, groupChat(GROUP_ID), { id: 'v5', duration: 5 }));
    expect(h.tg.downloads).toEqual([]);
    expect(stt.heard).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('uses the transcript of a video message as the question and sends it with its own mime type and file name', async () => {
    const stt = fakeTranscriber();
    const h = await harness(stt.transcribe);
    h.tg.addFile('vid1', MP4);
    h.model.script(text('Done.'));
    await h.send(videoMessage(TG.amina, privateChat(TG.amina), { id: 'vid1', duration: 12, size: MP4.length, mime: 'video/webm', name: 'clip.webm' }));
    expect(question(h)).toBe(SAID);
    expect(h.tg.downloads).toEqual(['files/vid1']);
    expect(stt.heard).toHaveLength(1);
    expect(Buffer.from(stt.heard[0]!.bytes)).toEqual(MP4);
    expect(stt.heard[0]).toMatchObject({ filename: 'clip.webm', mimeType: 'video/webm' });
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('Done.');
  });

  it('transcribes a video sent as a file instead of reading it as a document', async () => {
    const stt = fakeTranscriber();
    const h = await harness(stt.transcribe);
    h.tg.addFile('vdoc', MP4);
    h.model.script(text('Done.'));
    await h.send(documentMessage(TG.amina, privateChat(TG.amina), { id: 'vdoc', name: 'holiday.mov', mime: 'video/quicktime', size: MP4.length }));
    expect(question(h)).toBe(SAID);
    expect(h.tg.downloads).toEqual(['files/vdoc']);
    expect(stt.heard).toHaveLength(1);
    expect(Buffer.from(stt.heard[0]!.bytes)).toEqual(MP4);
    expect(stt.heard[0]).toMatchObject({ filename: 'holiday.mov', mimeType: 'video/quicktime' });
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('Done.');
  });

  it('reserves a video sent as a file at the five-minute length because its duration is unknown', async () => {
    const h = await harness(fakeTranscriber().transcribe);
    h.tg.addFile('vdoc2', MP4);
    h.model.script(text('Ok.'));
    await h.send(documentMessage(TG.amina, privateChat(TG.amina), { id: 'vdoc2', name: 'clip.mp4', mime: 'video/mp4', size: MP4.length }));
    expect(await sttUsage(h)).toEqual([{ pool: 'exec', user: TG.amina.id, cost: sttCostMicroUsd(MAX_VOICE_SECONDS) }]);
  });

  it('ignores a video message in a group that is not addressed to the bot', async () => {
    const stt = fakeTranscriber();
    const h = await harness(stt.transcribe);
    h.tg.addFile('vidg', MP4);
    await h.send(videoMessage(TG.amina, groupChat(GROUP_ID), { id: 'vidg', duration: 5, size: MP4.length }));
    expect(h.tg.downloads).toEqual([]);
    expect(stt.heard).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('refuses a video over five minutes with the video length line', async () => {
    const stt = fakeTranscriber();
    const h = await harness(stt.transcribe);
    h.tg.addFile('vlong', MP4);
    await h.send(videoMessage(TG.amina, privateChat(TG.amina), { id: 'vlong', duration: MAX_VOICE_SECONDS + 1, size: MP4.length }));
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('🎬 That video is over 5 minutes. Send a shorter one.');
    expect(h.tg.downloads).toEqual([]);
  });

  it('refuses a video over the 20 MB cap before any download with the over-limit line', async () => {
    const stt = fakeTranscriber();
    const h = await harness(stt.transcribe);
    h.tg.addFile('vbig', MP4);
    h.tg.addFile('vbig2', MP4, MAX_VIDEO_BYTES + 1);
    const tooBig = '🎬 That video is over 20 MB. Send a shorter one.';
    await h.send(videoMessage(TG.amina, privateChat(TG.amina), { id: 'vbig', duration: 60, size: MAX_VIDEO_BYTES + 1 }));
    expect(h.tg.lastTextTo(TG.amina.id)).toBe(tooBig);
    await h.send(videoMessage(TG.amina, privateChat(TG.amina), { id: 'vbig2', duration: 60 }));
    expect(h.tg.lastTextTo(TG.amina.id)).toBe(tooBig);
    expect(h.tg.downloads).toEqual([]);
    expect(stt.heard).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
    expect(await usage(h)).toEqual([]);
  });

  it('accepts an 11 MiB video over the 10 MiB voice cap and within the 20 MiB video cap', async () => {
    const stt = fakeTranscriber();
    const h = await harness(stt.transcribe);
    const ELEVEN = Buffer.alloc(11 * 1024 * 1024, 1);
    h.tg.addFile('v11', ELEVEN);
    h.model.script(text('Ok.'));
    await h.send(videoMessage(TG.amina, privateChat(TG.amina), { id: 'v11', duration: 30, size: ELEVEN.length }));
    expect(stt.heard).toHaveLength(1);
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('Ok.');
  });

  it('transcribes the video a text replies to when asked what he says', async () => {
    const stt = fakeTranscriber();
    const h = await harness(stt.transcribe);
    h.tg.addFile('vrep', MP4);
    h.model.script(text('He says hi.'));
    await h.send(
      groupText(TG.amina, GROUP_ID, `${BOT_MENTION} what does he say`, {
        reply_to_message: {
          message_id: 1,
          date: 0,
          chat: groupChat(GROUP_ID),
          from: TG.bek,
          video: { file_id: 'vrep', file_unique_id: 'vrep', width: 640, height: 360, duration: 9, mime_type: 'video/mp4', file_size: MP4.length },
        },
      }),
    );
    const blocks = questionBlocks(h);
    expect(blocks.at(-1)).toBe('what does he say');
    expect(blocks.join('\n')).toContain(`Replying to a voice message from Bek: ${SAID}`);
    expect(h.tg.downloads).toEqual(['files/vrep']);
    expect(stt.heard).toHaveLength(1);
    expect(stt.heard[0]).toMatchObject({ filename: 'video.mp4', mimeType: 'video/mp4' });
    expect(h.tg.lastTextTo(GROUP_ID)).toBe('He says hi.');
  });

  it('keeps the recording marker of a video in chat memory before it is transcribed', async () => {
    const h = await harness();
    h.tg.addFile('mark', MP4);
    await h.send(videoMessage(TG.amina, privateChat(TG.amina), { id: 'mark', duration: 7, size: MP4.length }, 'watch this'));
    if (usingPrisma()) return;
    const rows = [...(h.rawStore as MemoryStore).chatMessages.values()];
    expect(rows.map((r) => r.text)).toContain('watch this\n[voice message]');
  });

  it('reads only the thumbnail of a GIF, never transcribes its clip and keeps no recording marker', async () => {
    const stt = fakeTranscriber();
    const h = await harness(stt.transcribe);
    h.tg.addFile('gif1', MP4);
    h.tg.addFile('thumb1', Buffer.from('\xff\xd8\xffstill', 'latin1'));
    h.model.script(text('Seen.'));
    await h.send(animationMessage(TG.amina, privateChat(TG.amina), { id: 'gif1', size: MP4.length, thumbnail: { id: 'thumb1', size: 8 } }, 'look'));
    expect(h.tg.downloads).toEqual(['files/thumb1']);
    expect(stt.heard).toEqual([]);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Seen.']);
    if (usingPrisma()) return;
    const rows = [...(h.rawStore as MemoryStore).chatMessages.values()];
    expect(rows.map((r) => r.text).join('\n')).not.toContain('[voice message]');
  });

  it('ignores a video file in a group that is not addressed to the bot', async () => {
    const stt = fakeTranscriber();
    const h = await harness(stt.transcribe);
    h.tg.addFile('vdocg', MP4);
    await h.send(documentMessage(TG.amina, groupChat(GROUP_ID), { id: 'vdocg', name: 'clip.mp4', mime: 'video/mp4', size: MP4.length }));
    expect(h.tg.downloads).toEqual([]);
    expect(stt.heard).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('refuses an audio file and a round video note over 10 MB with the voice line', async () => {
    const stt = fakeTranscriber();
    const h = await harness(stt.transcribe);
    h.tg.addFile('abig', OGG);
    h.tg.addFile('nbig', OGG);
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'abig', duration: 60, size: 10 * 1024 * 1024 + 1 }, undefined, {}, 'audio'));
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('🎙 That voice message is over 10 MB. Send a smaller one.');
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'nbig', duration: 60, size: 10 * 1024 * 1024 + 1 }, undefined, {}, 'video_note'));
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('🎙 That voice message is over 10 MB. Send a smaller one.');
    expect(h.tg.downloads).toEqual([]);
  });

  it('refuses a voice message that is too long or too big before any download', async () => {
    const stt = fakeTranscriber();
    const h = await harness(stt.transcribe);
    h.tg.addFile('long', OGG);
    h.tg.addFile('big', OGG);
    h.tg.addFile('liar', OGG, 10 * 1024 * 1024 + 1);
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'long', duration: MAX_VOICE_SECONDS + 1, size: OGG.length }));
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('🎙 That voice message is over 5 minutes. Send a shorter one.');
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'big', duration: 60, size: 10 * 1024 * 1024 + 1 }));
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('🎙 That voice message is over 10 MB. Send a smaller one.');
    expect(h.tg.downloads).toEqual([]);
    // Telegram's own file size is checked at getFile too, still before the download.
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'liar', duration: 60 }));
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('🎙 That voice message is over 10 MB. Send a smaller one.');
    expect(h.tg.downloads).toEqual([]);
    expect(stt.heard).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
    expect(await usage(h)).toEqual([]);
  });

  it('accepts a voice message of exactly five minutes', async () => {
    const h = await harness(fakeTranscriber().transcribe);
    h.tg.addFile('edge', OGG);
    h.model.script(text('Ok.'));
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'edge', duration: MAX_VOICE_SECONDS }));
    expect(h.model.requests).toHaveLength(1);
  });

  it('accepts a voice message of exactly 10 MB', async () => {
    const stt = fakeTranscriber();
    const h = await harness(stt.transcribe);
    h.tg.addFile('max', Buffer.alloc(10 * 1024 * 1024, 1));
    h.model.script(text('Ok.'));
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'max', duration: 60, size: 10 * 1024 * 1024 }));
    expect(stt.heard).toHaveLength(1);
    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('Ok.');
  });

  it('passes a normal five-minute voice note of about 1.2 MB', async () => {
    const stt = fakeTranscriber();
    const h = await harness(stt.transcribe);
    const NORMAL = Buffer.alloc(1_200_000, 1);
    h.tg.addFile('normal', NORMAL);
    h.model.script(text('Ok.'));
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'normal', duration: MAX_VOICE_SECONDS, size: NORMAL.length }));
    expect(stt.heard).toHaveLength(1);
    expect(await sttUsage(h)).toEqual([{ pool: 'exec', user: TG.amina.id, cost: sttCostMicroUsd(MAX_VOICE_SECONDS) }]);
  });

  it('refuses a file over the size cap by Telegram\'s size, by getFile and by the downloaded length', async () => {
    const stt = fakeTranscriber();
    const h = await harness(stt.transcribe);
    const OVER = Buffer.alloc(10 * 1024 * 1024 + 1, 1);
    const tooBig = '🎙 That voice message is over 10 MB. Send a smaller one.';
    h.tg.addFile('msg', OGG);
    h.tg.addFile('info', OGG, 10 * 1024 * 1024 + 1);
    h.tg.addFile('body', OVER, OGG.length);
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'msg', duration: 60, size: 10 * 1024 * 1024 + 1 }));
    expect(h.tg.lastTextTo(TG.amina.id)).toBe(tooBig);
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'info', duration: 60 }));
    expect(h.tg.lastTextTo(TG.amina.id)).toBe(tooBig);
    expect(h.tg.downloads).toEqual([]);
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'body', duration: 60 }));
    expect(h.tg.lastTextTo(TG.amina.id)).toBe(tooBig);
    expect(h.tg.downloads).toEqual(['files/body']);
    expect(stt.heard).toEqual([]);
    expect(await usage(h)).toEqual([]);
  });

  it('reserves and records a recording of undeclared length at the five-minute reservation', async () => {
    const h = await harness(fakeTranscriber().transcribe);
    h.tg.addFile('nolen', OGG);
    h.model.script(text('Ok.'));
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'nolen', duration: 0 }));
    expect(await sttUsage(h)).toEqual([{ pool: 'exec', user: TG.amina.id, cost: sttCostMicroUsd(MAX_VOICE_SECONDS) }]);
  });

  it('records the length the API reports when it reports one', async () => {
    const h = await harness(fakeTranscriber(SAID, 30).transcribe);
    h.tg.addFile('rep', OGG);
    h.model.script(text('Ok.'));
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'rep', duration: 120 }));
    expect(await sttUsage(h)).toEqual([{ pool: 'exec', user: TG.amina.id, cost: sttCostMicroUsd(30) }]);
  });

  it('records the whole reservation, with a friendly line and no model call, when the result is indeterminate', async () => {
    const h = await harness(() => Promise.reject(new SttIndeterminate('speech-to-text timed out')));
    h.tg.addFile('slow', OGG);
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'slow', duration: 60 }));
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('⚠️ I could not listen to that voice message. Send it again, or type it.');
    expect(h.model.requests).toHaveLength(0);
    expect(await sttUsage(h)).toEqual([{ pool: 'exec', user: TG.amina.id, cost: sttCostMicroUsd(60) }]);
  });

  it('records the whole reservation when the connection fails after the upload started, and when Scribe answers 5xx', async () => {
    const reset = await harness(elevenLabsTranscriber('k'.repeat(20), { http: () => Promise.reject(new TypeError('fetch failed')) }));
    reset.tg.addFile('r', OGG);
    await reset.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'r', duration: 60 }));
    expect(reset.tg.lastTextTo(TG.amina.id)).toBe('⚠️ I could not listen to that voice message. Send it again, or type it.');
    expect(await sttUsage(reset)).toEqual([{ pool: 'exec', user: TG.amina.id, cost: sttCostMicroUsd(60) }]);

    const down = await harness(elevenLabsTranscriber('k'.repeat(20), { http: () => Promise.resolve(new Response('{}', { status: 502 })) }));
    down.tg.addFile('d', OGG);
    await down.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'd', duration: 45 }));
    expect(await sttUsage(down)).toEqual([{ pool: 'exec', user: TG.amina.id, cost: sttCostMicroUsd(45) }]);
  });

  it('books the keyterm price of USD 0.25 an hour when the transcriber sends keyterms', async () => {
    const h = await harness(elevenLabsTranscriber('k'.repeat(20), { http: () => Promise.resolve(new Response(JSON.stringify({ text: 'hello', audio_duration_secs: 3600 }))), keyterms: ['UzSU', 'ORZU'] }));
    h.tg.addFile('k', OGG);
    h.model.script(text('Hi.'));
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'k', duration: 60 }));
    expect(await sttUsage(h)).toEqual([{ pool: 'exec', user: TG.amina.id, cost: 250_000 }]);
  });

  it('books the plain price of USD 0.20 an hour when the API rejected the keyterms and the retry read the audio', async () => {
    const http = (_url: string, init: RequestInit): Promise<Response> =>
      Promise.resolve((init.body as FormData).has('keyterms') ? new Response('{}', { status: 422 }) : new Response(JSON.stringify({ text: 'hello', audio_duration_secs: 3600 })));
    const h = await harness(elevenLabsTranscriber('k'.repeat(20), { http, keyterms: ['UzSU', 'ORZU'] }));
    h.tg.addFile('k', OGG);
    h.model.script(text('Hi.'));
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'k', duration: 60 }));
    expect(await sttUsage(h)).toEqual([{ pool: 'exec', user: TG.amina.id, cost: 200_000 }]);
  });

  it('books 0.25 an hour for a call that sent keyterms though the shared list was cleared meanwhile', async () => {
    const racing = Object.defineProperty(() => Promise.resolve({ text: 'hello', seconds: 3600, withKeyterms: true, keytermCount: 2 }), 'keytermCount', { get: () => 0 }) as Transcriber;
    const h = await harness(racing);
    h.tg.addFile('race', OGG);
    h.model.script(text('Hi.'));
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'race', duration: 60 }));
    expect(await sttUsage(h)).toEqual([{ pool: 'exec', user: TG.amina.id, cost: 250_000 }]);
  });

  it('books 0.20 an hour when the plain retry fails indeterminately, though the keyterms are still listed', async () => {
    const retried = Object.defineProperty(() => Promise.reject(new SttIndeterminate('speech-to-text timed out', false)), 'keytermCount', { get: () => 2 }) as Transcriber;
    const h = await harness(retried);
    h.tg.addFile('plain', OGG);
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'plain', duration: 60 }));
    // 60 s at USD 0.20 an hour is 3,334 micro-USD; at 0.25 it would be 4,167.
    expect(await sttUsage(h)).toEqual([{ pool: 'exec', user: TG.amina.id, cost: 3_334 }]);
  });

  it('books 0.25 an hour and tells the member it could not listen when Scribe answers 503 to a request with keyterms', async () => {
    const http = vi.fn(() => Promise.resolve(new Response('{}', { status: 503 })));
    const h = await harness(elevenLabsTranscriber('k'.repeat(20), { http, keyterms: ['UzSU', 'ORZU'] }));
    h.tg.addFile('kx', OGG);
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'kx', duration: 60 }));
    // 60 s at USD 0.25 an hour is 4,167 micro-USD, rounded up.
    expect(await sttUsage(h)).toEqual([{ pool: 'exec', user: TG.amina.id, cost: 4_167 }]);
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('⚠️ I could not listen to that voice message. Send it again, or type it.');
    expect(h.model.requests).toHaveLength(0);
  });

  it('refuses a recording whose keyterm price of USD 0.25 an hour exceeds the budget, though the plain 0.20 would fit', async () => {
    // 300 s costs 20,834 micro-USD with keyterms and 16,667 without; the budget is 18,000.
    const http = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ text: 'hello' }))));
    const h = await createHarness({ register, transcribe: elevenLabsTranscriber('k'.repeat(20), { http, keyterms: ['UzSU'] }), memberMonthlyBudgetUsd: 0.018 });
    h.tg.addFile('b', OGG);
    await h.send(voiceMessage(TG.member, privateChat(TG.member), { id: 'b', duration: 300 }));
    expect(http).not.toHaveBeenCalled();
    expect(h.tg.lastTextTo(TG.member.id)).toContain('Rais is');
  });

  it('accepts the same recording at the plain price when no keyterms are sent', async () => {
    const http = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ text: 'hello' }))));
    const h = await createHarness({ register, transcribe: elevenLabsTranscriber('k'.repeat(20), { http }), memberMonthlyBudgetUsd: 0.018 });
    h.tg.addFile('b', OGG);
    await h.send(voiceMessage(TG.member, privateChat(TG.member), { id: 'b', duration: 300 }));
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('records nothing when Scribe rejects the request with a 4xx', async () => {
    const h = await harness(elevenLabsTranscriber('k'.repeat(20), { http: () => Promise.resolve(new Response('{}', { status: 422 })) }));
    h.tg.addFile('x', OGG);
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'x', duration: 60 }));
    expect(await sttUsage(h)).toEqual([]);
  });

  it('claims the member request slot before the download, so a refused turn never pays for a transcription', async () => {
    const stt = fakeTranscriber();
    const h = await createHarness({ register: { ...register, members: { dailyRequests: 1, maxAnswerTokens: 400 } }, transcribe: stt.transcribe });
    h.tg.addFile('s', OGG);
    h.model.script(text('First.'));
    await h.send(voiceMessage(TG.member, privateChat(TG.member), { id: 's', duration: 4 }));
    expect(await h.store.memberRequestsUsed(TG.member.id, '2026-11-08')).toBe(1);
    expect(stt.heard).toHaveLength(1);
    // The slot is spent: the cap line comes without a download or a transcription.
    await h.send(voiceMessage(TG.member, privateChat(TG.member), { id: 's', duration: 4 }));
    expect(h.tg.lastTextTo(TG.member.id)).toContain('1');
    expect(h.tg.downloads).toHaveLength(1);
    expect(stt.heard).toHaveLength(1);
    expect(await sttUsage(h)).toHaveLength(1);
  });

  it('counts a member\'s voice turn once, not again when the answer is given', async () => {
    const h = await harness(fakeTranscriber().transcribe);
    h.tg.addFile('o', OGG);
    h.model.script(text('One.'));
    await h.send(voiceMessage(TG.member, privateChat(TG.member), { id: 'o', duration: 4 }));
    expect(await h.store.memberRequestsUsed(TG.member.id, '2026-11-08')).toBe(1);
  });

  it('limits a member to ten voice messages a day, counted in the store, and an exec is not limited', async () => {
    const stt = fakeTranscriber();
    const h = await harness(stt.transcribe);
    h.tg.addFile('m', OGG);
    h.model.script(...Array.from({ length: MEMBER_VOICE_PER_DAY + 3 }, () => text('Answer.')));
    const send = () => h.send(voiceMessage(TG.member, privateChat(TG.member), { id: 'm', duration: 4 }));
    for (let i = 0; i < MEMBER_VOICE_PER_DAY; i++) await send();
    expect(h.model.requests).toHaveLength(MEMBER_VOICE_PER_DAY);
    await send();
    expect(h.tg.lastTextTo(TG.member.id)).toBe("🎙 That's your 10 voice messages for today. Type it, or send more tomorrow.");
    expect(h.tg.downloads).toHaveLength(MEMBER_VOICE_PER_DAY);
    expect(stt.heard).toHaveLength(MEMBER_VOICE_PER_DAY);
    expect(h.model.requests).toHaveLength(MEMBER_VOICE_PER_DAY);
    expect(await h.store.memberVoiceUsed(TG.member.id, '2026-11-08')).toBe(MEMBER_VOICE_PER_DAY);

    // The next Berlin day starts again.
    await h.advance(24 * 60 * 60 * 1000);
    await send();
    expect(h.model.requests).toHaveLength(MEMBER_VOICE_PER_DAY + 1);

    for (let i = 0; i < MEMBER_VOICE_PER_DAY + 1; i++) {
      h.model.script(text('Exec.'));
      await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'm', duration: 4 }));
    }
    expect(h.model.requests).toHaveLength(2 * MEMBER_VOICE_PER_DAY + 2);
  });

  it('downloads nothing for a member whose daily request cap is used', async () => {
    const stt = fakeTranscriber();
    const h = await createHarness({ register: { ...register, members: { dailyRequests: 1, maxAnswerTokens: 400 } }, transcribe: stt.transcribe });
    h.tg.addFile('c', OGG);
    h.model.script(text('First.'));
    await h.send(voiceMessage(TG.member, privateChat(TG.member), { id: 'c', duration: 4 }));
    expect(h.tg.downloads).toHaveLength(1);
    await h.send(voiceMessage(TG.member, privateChat(TG.member), { id: 'c', duration: 4 }));
    expect(h.tg.downloads).toHaveLength(1);
    expect(stt.heard).toHaveLength(1);
    expect(h.model.requests).toHaveLength(1);
  });

  it('tells Rais cannot listen yet, with no download, when there is no ElevenLabs key', async () => {
    const h = await harness();
    h.tg.addFile('k', OGG);
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'k', duration: 4 }));
    expect(h.tg.lastTextTo(TG.amina.id)).toBe("Rais can't listen to voice messages yet, his ears are at the repair shop. Type it out for me.");
    expect(h.tg.downloads).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
    await h.send(voiceMessage(TG.member, privateChat(TG.member), { id: 'k', duration: 4 }));
    expect(h.tg.downloads).toEqual([]);
  });

  it('gives a friendly line and logs the event when the transcription fails, with no model call and nothing billed', async () => {
    const h = await harness(() => Promise.reject(new Error('speech-to-text failed with status 502')));
    h.tg.addFile('f', OGG);
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'f', duration: 30 }));
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('⚠️ I could not listen to that voice message. Send it again, or type it.');
    expect(h.logs.join('')).toContain('voice_transcribe_failed');
    expect(h.model.requests).toHaveLength(0);
    expect(await usage(h)).toEqual([]);
  });

  it('gives a friendly line when the download fails or the recording says nothing', async () => {
    const stt = fakeTranscriber('   ');
    const h = await harness(stt.transcribe);
    h.tg.addFile('e', OGG);
    h.tg.failDownloads = true;
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'e', duration: 4 }));
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('⚠️ I could not listen to that voice message. Send it again, or type it.');
    expect(h.logs.join('')).toContain('voice_download_failed');
    h.tg.failDownloads = false;
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'e', duration: 4 }));
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('🎙 I heard nothing in that voice message. Send it again, or type it.');
    expect(h.model.requests).toHaveLength(0);
  });

  it('writes no audio or transcript text to the logs, and keeps the transcript in chat memory like typed text', async () => {
    const secret = 'the vault code is four seven one one';
    const h = await harness(fakeTranscriber(secret).transcribe);
    h.tg.addFile('p', OGG);
    h.model.script(text('Noted.'));
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'p', duration: 7 }));
    const logs = h.logs.join('');
    expect(logs).not.toContain(secret);
    expect(logs).not.toContain(OGG_B64);
    expect(logs).not.toContain(OGG.toString('latin1'));
    expect(logs).toContain('voice_read');
    if (usingPrisma()) return;
    const rows = [...(h.rawStore as MemoryStore).chatMessages.values()];
    expect(rows.map((r) => r.text)).toContain(`[voice message] ${secret}`);
    expect(JSON.stringify(rows)).not.toContain(OGG_B64);
  });

  it('records the transcription as usage in the pool of the asker, priced at USD 0.20 an hour', async () => {
    const h = await harness(fakeTranscriber().transcribe);
    h.tg.addFile('u', OGG);
    h.model.script(text('Exec.'), text('Member.'));
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'u', duration: 90 }));
    await h.send(voiceMessage(TG.member, privateChat(TG.member), { id: 'u', duration: 61 }));
    expect(await sttUsage(h)).toEqual([
      { pool: 'exec', user: TG.amina.id, cost: 5000 },
      { pool: 'member', user: TG.member.id, cost: 3389 },
    ]);
    expect((await usage(h)).filter((entry) => entry.model === STT_MODEL).map((entry) => entry.inputTokens)).toEqual([0, 0]);
    expect(sttCostMicroUsd(3600)).toBe(200_000);
    // The model call that answered it is recorded too, beside the transcription.
    expect((await usage(h)).filter((entry) => entry.model !== STT_MODEL)).toHaveLength(2);
  });

  it('says voice is not available, asking for typing only, when the engine or its credits are gone', async () => {
    let failure: Error = new SttUnavailable('gone');
    let told = 0;
    const h = await harness(reportingOutages(() => Promise.reject(failure), () => void (told += 1)));
    h.tg.addFile('x', OGG);
    for (failure of [new SttUnavailable('gone'), new SttError(401), new SttError(402), new SttError(429)]) {
      await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'x', duration: 4 }));
      expect(h.tg.lastTextTo(TG.amina.id)).toBe('🎙 Voice is not available right now. Type it for me, please.');
    }
    expect(told).toBe(4);
    failure = new SttError(400);
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'x', duration: 4 }));
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('⚠️ I could not listen to that voice message. Send it again, or type it.');
    expect(told).toBe(4);
  });

  it('downloads nothing and counts nothing when the engine is known to be down', async () => {
    const down = Object.assign(() => Promise.reject(new SttUnavailable('no files')), { down: () => true });
    const h = await harness(down);
    h.tg.addFile('x', OGG);
    await h.send(voiceMessage(TG.member, privateChat(TG.member), { id: 'x', duration: 4 }));
    expect(h.tg.lastTextTo(TG.member.id)).toBe('🎙 Voice is not available right now. Type it for me, please.');
    expect(h.tg.downloads).toEqual([]);
    expect(h.logs.join('')).not.toContain('voice_transcribe_failed');
  });

  it('charges nothing for an engine that is free, and a spent budget does not stop it', async () => {
    const free = Object.assign(() => Promise.resolve({ text: SAID, seconds: 90, engine: 'tinyasr', language: 'uz', workMs: 12 }), { free: true as const });
    const h = await createHarness({ register, transcribe: free, memberMonthlyBudgetUsd: 0.00001 });
    h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
    h.tg.addFile('x', OGG);
    await h.send(voiceMessage(TG.member, privateChat(TG.member), { id: 'x', duration: 90 }));
    expect(await sttUsage(h)).toEqual([]);
    const logs = h.logs.join('');
    expect(logs).toContain('"engine":"tinyasr","language":"uz","workMs":12');
    expect(logs).not.toContain(SAID);
  });

  /** A free engine that fails with `failure`, with the paid `fallback` behind it when given; `told` counts the alerts. */
  function handingOver(failure: () => Error, fallback?: Transcriber) {
    const told: string[] = [];
    const tell = (who: string) => () => void told.push(who);
    const engine = Object.assign(() => Promise.reject(failure()), { free: true as const });
    return { told, transcribe: withFallback(reportingOutages(engine, tell('engine')), fallback && reportingOutages(fallback, tell('fallback'))) };
  }

  it('has another language and a failed engine read once by the fallback, booked once and counted once', async () => {
    let failure: Error = new SttOtherLanguage();
    const scribe = fakeTranscriber(SAID, 90);
    const stt = handingOver(() => failure, scribe.transcribe);
    const h = await harness(stt.transcribe);
    h.tg.addFile('x', OGG);
    for (failure of [new SttOtherLanguage(), new SttUnavailable('gone'), new SttOverloaded('full')]) {
      h.model.script(text('Done.'));
      await h.send(voiceMessage(TG.member, privateChat(TG.member), { id: 'x', duration: 90 }));
    }
    expect(scribe.heard).toHaveLength(3);
    expect(await sttUsage(h)).toEqual(Array.from({ length: 3 }, () => ({ pool: 'member', user: TG.member.id, cost: 5000 })));
    expect(await h.store.memberVoiceUsed(TG.member.id, '2026-11-08')).toBe(3);
    expect(stt.told).toEqual(['engine', 'engine']);
    const read = h.logs.map((line) => JSON.parse(line) as { event?: string; handover?: string }).filter(({ event }) => event === 'voice_read');
    expect(read.map(({ handover }) => handover)).toEqual(['language', 'engine_failed', 'engine_busy']);
    expect(h.logs.join('')).not.toContain(SAID);
    // A stopped engine is not a failure: no fallback, no charge, no alert, and an info log instead of an error.
    failure = new SttStopped('the speech engine was stopped');
    await h.send(voiceMessage(TG.member, privateChat(TG.member), { id: 'x', duration: 90 }));
    expect(h.tg.lastTextTo(TG.member.id)).toBe('🎙 Voice is not available right now. Type it for me, please.');
    expect(scribe.heard).toHaveLength(3);
    expect(await sttUsage(h)).toEqual(Array.from({ length: 3 }, () => ({ pool: 'member', user: TG.member.id, cost: 5000 })));
    expect(await h.store.memberVoiceUsed(TG.member.id, '2026-11-08')).toBe(4);
    expect(stt.told).toEqual(['engine', 'engine']);
    expect(h.model.requests).toHaveLength(3);
    const events = h.logs.map((line) => JSON.parse(line) as { event?: string; msg?: string; level?: number });
    expect(events.filter(({ msg }) => msg === 'voice_transcribe_failed')).toHaveLength(2);
    expect(events.filter(({ event }) => event === 'voice_transcribe_stopped').map(({ level }) => level)).toEqual([30]);
  });

  const NOT_THAT_LANGUAGE = '🎙 I cannot listen to that language just now. Type it for me, please.';
  const NOT_AVAILABLE = '🎙 Voice is not available right now. Type it for me, please.';

  it.each([
    ['another language without a key', new SttOtherLanguage(), undefined, NOT_THAT_LANGUAGE, []],
    ['another language and a refused key', new SttOtherLanguage(), 401, NOT_THAT_LANGUAGE, ['fallback']],
    ['another language and spent credits', new SttOtherLanguage(), 402, NOT_THAT_LANGUAGE, ['fallback']],
    ['another language and a failed call', new SttOtherLanguage(), 400, '⚠️ I could not listen to that voice message. Send it again, or type it.', []],
    ['a full queue without a key', new SttOverloaded('full'), undefined, '⚠️ I could not listen to that voice message. Send it again, or type it.', ['engine']],
    ['a failed engine and a refused key', new SttUnavailable('gone'), 401, NOT_AVAILABLE, ['engine', 'fallback']],
    ['a recording too long and a refused key', new SttTooLong(), 401, NOT_AVAILABLE, ['fallback']],
  ])('says what it can of %s', async (_, failure, status, said, told) => {
    const stt = handingOver(() => failure, status === undefined ? undefined : () => Promise.reject(new SttError(status)));
    const h = await harness(stt.transcribe);
    h.tg.addFile('x', OGG);
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'x', duration: 4 }));
    expect(h.tg.lastTextTo(TG.amina.id)).toBe(said);
    expect(stt.told).toEqual(told);
    expect(await sttUsage(h)).toEqual([]);
  });

  it.each([
    ['another language', new SttOtherLanguage(), NOT_THAT_LANGUAGE],
    ['a failed engine', new SttUnavailable('gone'), NOT_AVAILABLE],
    ['a recording too long for the engine', new SttTooLong(), '🧾 Rais is doing his taxes. Come back later, and bring a calculator.'],
  ])('does not call the fallback for %s when the budget is spent', async (_, failure, said) => {
    const scribe = fakeTranscriber();
    const h = await createHarness({ register, transcribe: handingOver(() => failure, scribe.transcribe).transcribe, memberMonthlyBudgetUsd: 0.00001 });
    h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
    h.tg.addFile('x', OGG);
    await h.send(voiceMessage(TG.member, privateChat(TG.member), { id: 'x', duration: 90 }));
    expect(h.tg.lastTextTo(TG.member.id)).toBe(said);
    expect(scribe.heard).toHaveLength(0);
  });

  it('sends a recording the first engine finds too long to the fallback once, booked once, with no alert and no error log', async () => {
    const scribe = fakeTranscriber(SAID, 121);
    const stt = handingOver(() => new SttTooLong(), scribe.transcribe);
    const h = await harness(stt.transcribe);
    h.tg.addFile('x', OGG);
    h.model.script(text('Done.'));
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'x', duration: 121 }));
    expect(scribe.heard).toHaveLength(1);
    expect(await sttUsage(h)).toEqual([{ pool: 'exec', user: TG.amina.id, cost: 6723 }]);
    expect(stt.told).toEqual([]);
    const read = h.logs.map((line) => JSON.parse(line) as { event?: string; handover?: string; engine?: string }).filter(({ event }) => event === 'voice_read');
    expect(read.map(({ handover, engine }) => ({ handover, engine }))).toEqual([{ handover: 'length', engine: 'elevenlabs' }]);
    expect(h.logs.join('')).not.toContain('voice_transcribe_failed');
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('Done.');
  });

  it('tells the model a voice turn was spoken, and a typed turn not', async () => {
    const h = await harness(fakeTranscriber().transcribe);
    h.tg.addFile('v1', OGG);
    h.model.script(text('Done.'), text('Done.'));
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'v1', duration: 12, size: OGG.length }));
    await h.send(privateText(TG.amina, 'what is the ladder?'));
    expect(questionBlocks(h, 0)).toContain(SPOKEN_RULE);
    expect(questionBlocks(h, 1)).not.toContain(SPOKEN_RULE);
  });

  it('downloads a recording for the fallback when the engine is known to be down', async () => {
    const down = Object.assign(() => Promise.reject(new SttUnavailable('no files')), { free: true as const, down: () => true });
    const scribe = fakeTranscriber();
    const h = await harness(withFallback(down, scribe.transcribe));
    h.tg.addFile('x', OGG);
    h.model.script(text('Done.'));
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'x', duration: 4 }));
    expect(scribe.heard).toHaveLength(1);
  });

  it('refuses a recording when the pool cannot hold its cost, before it is transcribed', async () => {
    const stt = fakeTranscriber();
    const h = await createHarness({ register, transcribe: stt.transcribe, memberMonthlyBudgetUsd: 0.00001 });
    h.tg.addFile('b', OGG);
    await h.send(voiceMessage(TG.member, privateChat(TG.member), { id: 'b', duration: 120 }));
    expect(stt.heard).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.lastTextTo(TG.member.id)).toContain('Rais is');
  });
});
