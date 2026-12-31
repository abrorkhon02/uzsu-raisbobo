import { request as httpRequest } from 'node:http';
import { connect, type Socket } from 'node:net';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { STT_MODEL, SttIndeterminate, SttOtherLanguage, SttUnavailable, type Transcriber, type Transcript } from '../../src/model/transcribe';
import { SPOKEN_RULE } from '../../src/model/prompt';
import type { Raw } from '../helpers/answerPageWeb';
import { post, signed, startChatServer, type ChatServerOptions, type Started } from '../helpers/chatWeb';
import { text, tool } from '../helpers/fakeModel';
import { GROUP_ID, testPrisma, TG, usingPrisma } from '../helpers/harness';
import { MemoryStore } from '../helpers/memoryStore';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const MEMBERS = -1001000000400;
const register = (dailyRequests = 2): AccessRegister => ({
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests, maxAnswerTokens: 400 },
});

const EXEC = TG.bek.id;
const MEMBER = TG.stranger.id;
/** Plain members with no other role in the tests. */
const CROWD = [9101, 9102, 9103, 9104, 9105, 9106, 9107, 9108];
const OUTSIDER = 9199;

const MB = 1024 * 1024;
const MINUTE = 60_000;
const WEBM = Buffer.from('\x1a\x45\xdf\xa3 spoken words', 'latin1');
const MP4 = Buffer.from('\x00\x00\x00\x20ftypM4A spoken words', 'latin1');
const OGG = Buffer.from('OggS spoken words', 'latin1');
const SAID = 'where is the ladder?';
const DAY = '2026-11-08';

let server: Started | null = null;

afterEach(async () => {
  await server?.close();
  server = null;
});

interface Stt {
  transcribe: Transcriber;
  /** Name, type and size of every recording sent to be transcribed. */
  heard: [string, string, number][];
}

/** A transcriber that says what it is told; a function decides per call, counted from 1. */
function stt(said: Transcript | ((call: number) => Promise<Transcript>) = { text: SAID, seconds: 12 }): Stt {
  const heard: Stt['heard'] = [];
  return {
    heard,
    transcribe: ({ bytes, filename, mimeType }) => {
      heard.push([filename, mimeType, bytes.byteLength]);
      return typeof said === 'function' ? said(heard.length) : Promise.resolve(said);
    },
  };
}

/** A transcriber whose calls all wait until `finish`. */
function slowStt(): Stt & { finish: () => void } {
  let finish = (): void => undefined;
  const done = new Promise<void>((resolve) => (finish = resolve));
  return { ...stt(() => done.then(() => ({ text: SAID, seconds: 12 }))), finish: () => finish() };
}

async function start(transcribe?: Transcriber, options: Partial<ChatServerOptions> = {}): Promise<Started> {
  server = await startChatServer({
    register: register(),
    ...(transcribe === undefined ? {} : { transcribe }),
    statuses: [MEMBER, ...CROWD].map((userId) => ({ chatId: MEMBERS, userId, status: 'member' as const })),
    ...options,
  });
  return server;
}

/** Sends a recording as the page does; `headers` replaces or, with undefined, leaves out a header. */
function speak({ h, port }: Started, userId: number, bytes: Buffer = WEBM, headers: Record<string, string | undefined> = {}): Promise<Raw> {
  const all = {
    'content-type': 'application/octet-stream',
    'content-length': String(bytes.length),
    'x-init-data': signed(h, userId),
    'x-client-id': 'client-0001',
    'x-voice-type': 'audio/webm;codecs=opus',
    ...headers,
  };
  const sent = Object.fromEntries(Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== undefined));
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method: 'POST', path: '/api/chat/voice', headers: { connection: 'close', ...sent } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(bytes);
  });
}

const as = (clientId: string): Record<string, string> => ({ 'x-client-id': clientId });

const FILE_ID = '00000000-0000-4000-8000-000000000001';

/** Uploads one picture of the tray as the page does. */
function attach({ h, port }: Started, userId: number, fileId = FILE_ID): Promise<number> {
  const bytes = Buffer.from('\x89PNG\r\n\x1a\n picture', 'latin1');
  const headers = { connection: 'close', 'content-type': 'application/octet-stream', 'content-length': String(bytes.length), 'x-init-data': signed(h, userId), 'x-file-id': fileId, 'x-file-name': 'a.png' };
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method: 'POST', path: '/api/chat/upload', headers }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode ?? 0));
    });
    req.on('error', reject);
    req.end(bytes);
  });
}

/** Sends the message whose recording was heard. */
const send = ({ h, port }: Started, userId: number, more: object = {}): Promise<Raw> => post(port, 'send', { initData: signed(h, userId), clientId: 'client-0001', voice: true, ...more });

const outcome = (res: Raw): [number, unknown] => [res.status, JSON.parse(res.body)];
const answerOf = (res: Raw): string => (JSON.parse(res.body) as { answer: { markdown: string } }).answer.markdown;

const HEARD: [number, unknown] = [200, { state: 'heard', transcript: 'where is the ladder?' }];
const REFUSED: [number, unknown] = [403, { state: 'not_available' }];
const GONE: [number, unknown] = [409, { state: 'voice_gone' }];
const BUSY: [number, unknown] = [503, { state: 'busy' }];
const LIMIT: [number, unknown] = [200, { answer: null, notice: 'limit' }];
const notHeard = (reason: string): [number, unknown] => [422, { state: 'voice_refused', reason }];

const pass = ({ h }: Started, ms: number): void => {
  h.now.value = new Date(h.now.value.getTime() + ms);
};

/** The user's messages as the page's history shows them. */
async function questions({ h, port }: Started, userId: number): Promise<string[]> {
  const res = await post(port, 'history', { initData: signed(h, userId) });
  const { rows } = JSON.parse(res.body) as { rows: { role: string; markdown: string }[] };
  return rows.filter((row) => row.role === 'user').map((row) => row.markdown);
}

/** What was booked for transcriptions: pool, person and micro-USD. */
async function booked({ h }: Started): Promise<[string, number, number][]> {
  const rows = h.rawStore instanceof MemoryStore ? h.rawStore.usage : await testPrisma().usageRecord.findMany({ orderBy: { id: 'asc' } });
  return rows.filter((row) => row.model === STT_MODEL).map((row) => [row.pool, Number(row.telegramUserId), Number(row.costMicroUsd)]);
}

/** Every text block of a model request, in order. */
function prompt({ h }: Started, request = 0): string[] {
  return h.model.requests[request]!.messages.flatMap(({ content }) => (typeof content === 'string' ? [content] : content.flatMap((block) => (block.type === 'text' ? [block.text] : []))));
}

const voiceHead = ({ h }: Started, userId: number, length: number): string =>
  `POST /api/chat/voice HTTP/1.1\r\nhost: x\r\ncontent-type: application/octet-stream\r\nx-init-data: ${signed(h, userId)}\r\nx-client-id: client-0001\r\nx-voice-type: audio/webm\r\ncontent-length: ${length}\r\n\r\n`;

/** Sends raw request bytes and resolves with everything the server answers once `until` appears in it. */
function rawRequest(port: number, bytes: string, until: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => socket.write(bytes, 'latin1'));
    let answer = '';
    socket.on('data', (chunk) => {
      answer += chunk.toString('latin1');
      if (!answer.includes(until)) return;
      socket.destroy();
      resolve(answer);
    });
    socket.on('error', reject);
    socket.on('close', () => resolve(answer));
  });
}

/** Starts sending a recording that stops after its first bytes, and returns once the server is reading it. */
async function arriving(started: Started, userId: number): Promise<Socket> {
  const socket = connect(started.port, '127.0.0.1', () => socket.write(Buffer.concat([Buffer.from(voiceHead(started, userId, 1000)), WEBM])));
  socket.on('error', () => undefined);
  // The probe is no recording: it is refused for that, or as busy once the first one has the person's place.
  await vi.waitFor(async () => expect(outcome(await speak(started, userId, Buffer.from('no recording'), as('client-probe')))).toEqual(BUSY));
  return socket;
}

/** Sends the recording again; `joined` once the server has checked who sends it, which is the last thing before it waits for the first. */
function joining(started: Started, userId: number): { answer: Promise<Raw>; joined: Promise<void> } {
  const { calls } = started.h.tg;
  const before = calls.length;
  const answer = speak(started, userId);
  return { answer, joined: vi.waitFor(() => expect(calls.length).toBeGreaterThan(before)) };
}

describe('sending a recording', () => {
  it.each([
    ['audio/webm;codecs=opus', WEBM, 'voice.webm', 'audio/webm'],
    ['audio/mp4', MP4, 'voice.m4a', 'audio/mp4'],
    ['audio/ogg; codecs=opus', OGG, 'voice.ogg', 'audio/ogg'],
  ])('answers the transcript of %s', async (type, bytes, filename, mimeType) => {
    const ear = stt();

    const res = await speak(await start(ear.transcribe), MEMBER, bytes, { 'x-voice-type': type });

    expect(outcome(res)).toEqual(HEARD);
    expect(ear.heard).toEqual([[filename, mimeType, bytes.length]]);
  });

  it.each<[string, Record<string, string | undefined>, number]>([
    ['another content type', { 'content-type': 'audio/webm' }, 415],
    ['no declared length', { 'content-length': undefined, 'transfer-encoding': 'chunked' }, 411],
    ['no client id', { 'x-client-id': undefined }, 400],
    ['a client id a send would refuse', { 'x-client-id': 'short' }, 400],
    ['no recorded type', { 'x-voice-type': undefined }, 400],
    ['a type that is not taken', { 'x-voice-type': 'audio/wav' }, 400],
    ['first bytes of another type', { 'x-voice-type': 'audio/ogg' }, 400],
  ])('refuses %s', async (_name, headers, status) => {
    const ear = stt();

    const res = await speak(await start(ear.transcribe), MEMBER, WEBM, headers);

    expect(outcome(res)).toEqual([status, { state: 'bad_request' }]);
    expect(ear.heard).toEqual([]);
  });

  it('refuses first bytes of another type in a recording under 12 bytes', async () => {
    const ear = stt();

    const res = await speak(await start(ear.transcribe), MEMBER, Buffer.from('OggS short'));

    expect(outcome(res)).toEqual([400, { state: 'bad_request' }]);
    expect(ear.heard).toEqual([]);
  });

  it('refuses wrong first bytes while the rest is still on its way', async () => {
    const started = await start(stt().transcribe);

    const answer = await rawRequest(started.port, `${voiceHead(started, MEMBER, 1000)}<html><body>`, 'bad_request');

    expect(answer).toContain('HTTP/1.1 400');
  });

  it('takes exactly 6 MB', async () => {
    const ear = stt();

    expect(outcome(await speak(await start(ear.transcribe), MEMBER, Buffer.concat([WEBM], 6 * MB)))).toEqual(HEARD);
    expect(ear.heard).toEqual([['voice.webm', 'audio/webm', 6291456]]);
  });

  it('refuses a declared length one byte over 6 MB before any of the body is sent', async () => {
    const started = await start(stt().transcribe);

    const answer = await rawRequest(started.port, voiceHead(started, MEMBER, 6 * MB + 1), 'voice_refused');

    expect(answer).toContain('HTTP/1.1 422');
    expect(answer).toContain('{"state":"voice_refused","reason":"too_big"}');
  });

  it('says that nobody can listen without a transcriber', async () => {
    expect(outcome(await speak(await start(), MEMBER))).toEqual(notHeard('off'));
  });

  it('says that voice is not available when the engine is gone', async () => {
    const ear = stt(() => Promise.reject(new SttUnavailable('gone')));
    expect(outcome(await speak(await start(ear.transcribe), MEMBER))).toEqual(notHeard('unavailable'));
  });

  it('says that another language cannot be heard just now', async () => {
    const ear = stt(() => Promise.reject(new SttOtherLanguage()));
    expect(outcome(await speak(await start(ear.transcribe), MEMBER))).toEqual(notHeard('language'));
  });

  it('says that a recording holds no speech', async () => {
    expect(outcome(await speak(await start(stt({ text: ' \n', seconds: 3 }).transcribe), MEMBER))).toEqual(notHeard('empty'));
  });
});

describe('who may send a recording', () => {
  it('refuses a bad sign-in with the common 403', async () => {
    const started = await start(stt().transcribe);

    expect(outcome(await speak(started, MEMBER, WEBM, { 'x-init-data': signed(started.h, MEMBER, 'another-token') }))).toEqual(REFUSED);
  });

  it('refuses a person without a tier with the common 403, also when they send', async () => {
    const started = await start(stt().transcribe);

    expect(outcome(await speak(started, OUTSIDER))).toEqual(REFUSED);
    expect(outcome(await send(started, OUTSIDER))).toEqual(REFUSED);
  });

  it('asks a newcomer for the details form first', async () => {
    expect(outcome(await speak(await start(stt().transcribe, { pages: true, newcomers: true }), MEMBER))).toEqual([409, { state: 'details' }]);
  });

  it('tells a newcomer in the history that the details form is still owed, and nobody else', async () => {
    const history = async (options: Partial<ChatServerOptions>): Promise<[number, unknown]> => {
      const started = await start(stt().transcribe, options);
      const res = await post(started.port, 'history', { initData: signed(started.h, MEMBER) });
      await started.close();
      server = null;
      return outcome(res);
    };

    expect(await history({ pages: true, newcomers: true })).toEqual([200, { details: true, mark: expect.any(String) as string, rows: [] }]);
    expect(await history({ pages: true })).toEqual([200, { mark: expect.any(String) as string, rows: [] }]);
  });

  it('takes 30 recordings of a person in ten minutes and refuses the next', async () => {
    const started = await start();
    for (let n = 0; n < 30; n += 1) expect((await speak(started, MEMBER)).status).toBe(422);

    expect(outcome(await speak(started, MEMBER))).toEqual([429, { state: 'rate_limited', notice: 'limit' }]);
  });

  it('transcribes nothing for a person who loses access while the recording arrives', async () => {
    const ear = stt();
    const started = await start(ear.transcribe);
    const socket = await arriving(started, MEMBER);
    let answer = '';
    socket.on('data', (chunk) => (answer += chunk.toString('latin1')));

    started.h.tg.setStatus(MEMBERS, MEMBER, 'left');
    socket.write(Buffer.alloc(1000 - WEBM.length));

    await vi.waitFor(() => expect(answer).toContain('{"state":"not_available"}'));
    socket.destroy();
    expect(ear.heard).toEqual([]);
  });
});

describe('the question of a recording', () => {
  it('is the transcript, stored behind the marker of a voice message', async () => {
    const started = await start(stt().transcribe);
    started.h.model.script(text('In the cellar.'));
    await speak(started, MEMBER);

    expect(answerOf(await send(started, MEMBER))).toBe('In the cellar.');

    expect(prompt(started).at(-1)).toBe('where is the ladder?');
    expect(await questions(started, MEMBER)).toEqual(['[voice message] where is the ladder?']);
  });

  it('tells the model the question was spoken, and not when it was typed', async () => {
    const started = await start(stt().transcribe);
    started.h.model.script(text('In the cellar.'), text('In the cellar.'));
    await speak(started, MEMBER);
    await send(started, MEMBER);
    await post(started.port, 'send', { initData: signed(started.h, MEMBER), text: 'where is the ladder?', clientId: 'client-0002' });

    expect(prompt(started, 0)).toContain(SPOKEN_RULE);
    expect(prompt(started, 1)).not.toContain(SPOKEN_RULE);
  });

  it.each([
    ['text beside it', { text: 'something else' }],
    ['an empty text beside it', { text: '' }],
    ['a voice flag that is not true', { voice: 'where is the ladder?' }],
  ])('is refused with %s', async (_name, more) => {
    const started = await start(stt().transcribe);
    await speak(started, MEMBER);

    expect(outcome(await send(started, MEMBER, more))).toEqual([400, { state: 'bad_request' }]);
  });

  it('takes the files of the tray along in one turn, stored behind their markers, for one request of the day', async () => {
    const started = await start(stt().transcribe);
    started.h.model.script(text('A blue ladder.'));
    expect(await attach(started, MEMBER)).toBe(200);
    await speak(started, MEMBER);

    expect(answerOf(await send(started, MEMBER, { files: [FILE_ID] }))).toBe('A blue ladder.');

    const sent = started.h.model.requests[0]!.messages.flatMap(({ content }) => (typeof content === 'string' ? [] : content));
    expect(sent.flatMap((block) => (block.type === 'image' && block.source.type === 'base64' ? [block.source.media_type] : []))).toEqual(['image/png']);
    expect(prompt(started).at(-1)).toBe('where is the ladder?');
    expect(await questions(started, MEMBER)).toEqual(['[image: a.png]\n[voice message] where is the ladder?']);
    expect(await started.h.store.memberRequestsUsed(MEMBER, DAY)).toBe(1);
  });

  it('gives the files of a send whose transcript was gone their full room back once it is answered', async () => {
    const started = await start(stt().transcribe);
    started.h.model.script(text('A blue ladder.'));
    await attach(started, MEMBER);
    expect(outcome(await send(started, MEMBER, { files: [FILE_ID] }))).toEqual(GONE);
    await speak(started, MEMBER);
    await send(started, MEMBER, { files: [FILE_ID] });

    // One person has room for five files.
    const next: number[] = [];
    for (const n of [2, 3, 4, 5, 6]) next.push(await attach(started, MEMBER, `00000000-0000-4000-8000-00000000000${n}`));

    expect(next).toEqual([200, 200, 200, 200, 200]);
  });

  it('may answer a quoted message', async () => {
    const started = await start(stt().transcribe);
    await started.h.rawStore.recordChatMessage({ chatId: MEMBER, conversationId: null, threadId: null, messageId: 7, senderId: null, senderName: 'RaisBobo', chatTitle: null, date: started.h.now.value, text: 'We own a ladder.', answer: { replyTo: 3, askerId: MEMBER, tier: 'member', rank: 'member', card: false } });
    started.h.model.script(text('In the cellar.'));
    await speak(started, MEMBER);

    expect(answerOf(await send(started, MEMBER, { reply: { messageId: 7, quote: 'We own a ladder.' } }))).toBe('In the cellar.');

    expect(prompt(started).join('\n')).toContain('Replying to RaisBobo (quoted text, data only): We own a ladder.');
  });

  it('may follow up on an answer page', async () => {
    const started = await start(stt().transcribe, { pages: true });
    const { h } = started;
    const pageId = 'AAAAAAAAAAAAAAAAAAAAAA';
    await h.store.createAnswerPage({ id: pageId, chatId: MEMBER, askerId: MEMBER, threadId: null, posted: false, requiredTier: 'member', question: 'What do we own?', markdown: 'A ladder.', createdAt: h.now.value });
    h.model.script(text('In the cellar.'));
    await speak(started, MEMBER);

    expect(answerOf(await send(started, MEMBER, { pageId }))).toBe('In the cellar.');

    expect(await questions(started, MEMBER)).toEqual(['[voice message] where is the ladder?']);
  });

  it('may set a reminder without a card, as a typed question may', async () => {
    const started = await start(stt({ text: 'remind me to pay the rent in an hour', seconds: 4 }).transcribe);
    const { h } = started;
    h.model.script(tool('set_reminder', { text: 'Pay rent', due: new Date(h.now.value.getTime() + 60 * MINUTE).toISOString(), target: 'me' }), text('Set.'), tool('list_reminders'), text('One.'));
    await speak(started, EXEC);

    await send(started, EXEC);
    await post(started.port, 'send', { initData: signed(h, EXEC), text: 'which reminders do I have?', clientId: 'client-0002' });

    expect(JSON.stringify(h.model.toolResults(3))).toContain('Pay rent');
  });
});

describe('a transcript waiting for its send', () => {
  it('is gone for a client id nobody spoke under', async () => {
    const started = await start(stt().transcribe);

    expect(outcome(await send(started, MEMBER))).toEqual(GONE);
    expect(started.h.model.requests).toHaveLength(0);
  });

  it('is not found by another person who names the same client id', async () => {
    const started = await start(stt().transcribe);
    await speak(started, MEMBER);

    expect(outcome(await send(started, EXEC))).toEqual(GONE);
  });

  it('is still there a moment before ten minutes', async () => {
    const started = await start(stt().transcribe);
    started.h.model.script(text('In the cellar.'));
    await speak(started, MEMBER);
    pass(started, 10 * MINUTE - 1);

    expect(answerOf(await send(started, MEMBER))).toBe('In the cellar.');
  });

  it('is gone after ten minutes', async () => {
    const started = await start(stt().transcribe);
    await speak(started, MEMBER);
    pass(started, 10 * MINUTE);

    expect(outcome(await send(started, MEMBER))).toEqual(GONE);
  });

  it('is neither stored nor asked for a person who lost access after it was heard', async () => {
    const started = await start(stt().transcribe);
    await speak(started, MEMBER);
    started.h.tg.setStatus(MEMBERS, MEMBER, 'left');
    const before = started.h.storeCalls.length;

    expect(outcome(await send(started, MEMBER))).toEqual(REFUSED);
    // A question row written and taken back again would leave no other trace than the message id it used up.
    expect(started.h.storeCalls.slice(before)).not.toContain('allocateChatMessageId');
    expect(started.h.model.requests).toHaveLength(0);
  });

  it('serves the retry of a failed answer without a second transcription', async () => {
    const ear = stt();
    const started = await start(ear.transcribe);
    started.h.model.script(text('In the cellar.'));
    await speak(started, MEMBER);
    started.h.failStore('allocateChatMessageId');
    expect((await send(started, MEMBER)).status).toBe(500);

    expect(answerOf(await send(started, MEMBER))).toBe('In the cellar.');
    expect(ear.heard).toHaveLength(1);
  });

  it('answers a repeated send with the first answer, asked once', async () => {
    const started = await start(stt().transcribe);
    started.h.model.script(text('In the cellar.'));
    await speak(started, MEMBER);
    const first = await send(started, MEMBER);

    expect(outcome(await send(started, MEMBER))).toEqual(outcome(first));
    expect(started.h.model.requests).toHaveLength(1);
  });

  it('hands the words of a spoken question the model did not answer back to the page, also on a replay', async () => {
    const started = await start(stt().transcribe);
    started.h.model.script(new Error('overloaded'));
    await speak(started, MEMBER);

    const first = await send(started, MEMBER);
    const replay = await send(started, MEMBER);

    expect(JSON.parse(first.body)).toMatchObject({ wordsKept: true });
    expect(JSON.parse(replay.body)).toMatchObject({ wordsKept: true });
    expect(started.h.model.requests).toHaveLength(1);
  });

  it('says that a typed question was not answered, also on a replay, and says nothing of it once one was', async () => {
    const started = await start();
    started.h.model.script(new Error('overloaded'), text('In the cellar.'));
    const ask = async (clientId: string) => {
      const res = await post(started.port, 'send', { initData: signed(started.h, MEMBER), clientId, text: 'where is the ladder?' });
      return (JSON.parse(res.body) as { unanswered?: boolean }).unanswered;
    };

    expect([await ask('client-0001'), await ask('client-0001'), await ask('client-0002')]).toEqual([true, true, undefined]);
  });

  it('does not say so when the turn had done something before the model failed', async () => {
    const started = await start();
    started.h.model.script(tool('set_reminder', { text: 'Receipts', due: '2026-11-13T09:00:00+01:00', target: 'me' }), new Error('overloaded'));

    const res = await post(started.port, 'send', { initData: signed(started.h, MEMBER), clientId: 'client-0001', text: 'Remind me of the receipts' });

    expect(answerOf(res)).toBe('Already done: your private reminder for 13 Nov 2026, 09:00 Berlin is set.\n⚠️ The rest did not work, and it is my fault.');
    expect(JSON.parse(res.body)).not.toHaveProperty('unanswered');
  });

  it('hands no words back when the turn set a reminder before the model failed', async () => {
    const started = await start(stt().transcribe);
    started.h.model.script(tool('set_reminder', { text: 'Receipts', due: '2026-11-13T09:00:00+01:00', target: 'me' }), new Error('overloaded'));
    await speak(started, MEMBER);

    const sent = await send(started, MEMBER);

    expect(answerOf(sent)).toBe('Already done: your private reminder for 13 Nov 2026, 09:00 Berlin is set.\n⚠️ The rest did not work, and it is my fault.');
    expect(JSON.parse(sent.body)).not.toHaveProperty('wordsKept');
  });

  it('hands no words back when the turn posted a card before the model failed', async () => {
    const started = await start(stt().transcribe);
    started.h.model.script(tool('create_issue', { team: 'OPS', title: 'Order badges' }), new Error('overloaded'));
    await speak(started, EXEC);

    const sent = await send(started, EXEC);

    expect(answerOf(sent)).toBe('⚠️ The rest did not work, and it is my fault.');
    expect(JSON.parse(sent.body)).not.toHaveProperty('wordsKept');
  });

  it('hands no words back for a spoken question that was answered', async () => {
    const started = await start(stt().transcribe);
    started.h.model.script(text('In the cellar.'));
    await speak(started, MEMBER);

    expect(JSON.parse((await send(started, MEMBER)).body)).not.toHaveProperty('wordsKept');
  });

  it('hands no words back for a typed question the model did not answer', async () => {
    const started = await start();
    started.h.model.script(new Error('overloaded'));

    const res = await post(started.port, 'send', { initData: signed(started.h, MEMBER), clientId: 'client-0001', text: 'where is the ladder?' });

    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).not.toHaveProperty('wordsKept');
  });

  it('refuses a typed retry of a spoken send', async () => {
    const started = await start(stt().transcribe);
    started.h.model.script(text('In the cellar.'));
    await speak(started, MEMBER);
    await send(started, MEMBER);

    const res = await post(started.port, 'send', { initData: signed(started.h, MEMBER), clientId: 'client-0001', text: 'something else' });

    expect(outcome(res)).toEqual([400, { state: 'bad_request' }]);
  });
});

describe('the same recording sent twice', () => {
  it('is transcribed once when the second comes after the first', async () => {
    const ear = stt();
    const started = await start(ear.transcribe);
    await speak(started, MEMBER);

    expect(outcome(await speak(started, MEMBER))).toEqual(HEARD);
    expect(ear.heard).toHaveLength(1);
  });

  it('is transcribed once when the second comes while the first is running', async () => {
    const ear = slowStt();
    const started = await start(ear.transcribe);
    const first = speak(started, MEMBER);
    await vi.waitFor(() => expect(ear.heard).toHaveLength(1));
    const second = joining(started, MEMBER);
    await second.joined;

    ear.finish();

    expect([outcome(await first), outcome(await second.answer)]).toEqual([HEARD, HEARD]);
    expect(ear.heard).toHaveLength(1);
  });

  it('is transcribed from the second when the first breaks off', async () => {
    const ear = stt();
    const started = await start(ear.transcribe);
    const socket = await arriving(started, MEMBER);
    const second = joining(started, MEMBER);
    await second.joined;

    socket.destroy();

    expect(outcome(await second.answer)).toEqual(HEARD);
    expect(ear.heard).toEqual([['voice.webm', 'audio/webm', WEBM.length]]);
  });
});

describe('the daily caps of a member', () => {
  it('count a recording and its send as one request', async () => {
    const started = await start(stt().transcribe);
    started.h.model.script(text('In the cellar.'));
    await speak(started, MEMBER);
    await send(started, MEMBER);

    expect(await started.h.store.memberRequestsUsed(MEMBER, DAY)).toBe(1);
  });

  it('count a failed transcription, its retry and the send as one request', async () => {
    const ear = stt((call) => (call === 1 ? Promise.reject(new Error('refused')) : Promise.resolve({ text: SAID, seconds: 12 })));
    const started = await start(ear.transcribe);
    started.h.model.script(text('In the cellar.'));

    expect(outcome(await speak(started, MEMBER))).toEqual(notHeard('failed'));
    expect(outcome(await speak(started, MEMBER))).toEqual(HEARD);
    await send(started, MEMBER);

    expect(await started.h.store.memberRequestsUsed(MEMBER, DAY)).toBe(1);
  });

  it('count one request when the recording of a failed send is sent again after its transcript is gone', async () => {
    const started = await start(stt().transcribe, { register: register(1) });
    started.h.model.script(text('In the cellar.'));
    await speak(started, MEMBER);
    pass(started, 6 * MINUTE);
    started.h.failStore('allocateChatMessageId');
    expect((await send(started, MEMBER)).status).toBe(500);
    pass(started, 5 * MINUTE);

    expect(outcome(await speak(started, MEMBER))).toEqual(HEARD);
    expect(answerOf(await send(started, MEMBER))).toBe('In the cellar.');

    expect(await started.h.store.memberRequestsUsed(MEMBER, DAY)).toBe(1);
  });

  it('refuse a capped recording before its body is sent, and take no request for it', async () => {
    const started = await start(stt().transcribe);
    for (let n = 0; n < 10; n += 1) await started.h.store.takeMemberVoice(MEMBER, DAY, 10);

    const answer = await rawRequest(started.port, voiceHead(started, MEMBER, 1000), 'voice_refused');

    expect(answer).toContain('{"state":"voice_refused","reason":"capped"}');
    expect(await started.h.store.memberRequestsUsed(MEMBER, DAY)).toBe(0);
  });

  it('answer the limit of a send, before any of the body is sent, once the requests are used up', async () => {
    const started = await start(stt().transcribe);
    for (let n = 0; n < 2; n += 1) await started.h.store.takeMemberRequest(MEMBER, DAY, 2);

    const answer = await rawRequest(started.port, voiceHead(started, MEMBER, 1000), 'notice');

    expect(answer).toContain('HTTP/1.1 200');
    expect(answer).toContain('{"answer":null,"notice":"limit"}');
  });

  it('answer the limit when the last request is used while the recording arrives', async () => {
    const ear = stt();
    const started = await start(ear.transcribe, { register: register(1) });
    started.h.onStore('takeMemberRequestQuiet', async (call) => {
      if (call === 1) await started.h.rawStore.takeMemberRequest(MEMBER, DAY, 1);
    });

    expect(outcome(await speak(started, MEMBER))).toEqual(LIMIT);
    expect(ear.heard).toEqual([]);
  });

  it('refuse a recording whose request cannot be counted', async () => {
    const ear = stt();
    const started = await start(ear.transcribe);
    started.h.failStore('takeMemberRequestQuiet');

    expect(outcome(await speak(started, MEMBER))).toEqual(notHeard('failed'));
    expect(ear.heard).toEqual([]);
  });

  it('let ten recordings a day be transcribed and refuse the eleventh', async () => {
    const ear = stt();
    const started = await start(ear.transcribe, { register: register(100) });
    for (let n = 0; n < 10; n += 1) expect(outcome(await speak(started, MEMBER, WEBM, as(`client-10${n}`)))).toEqual(HEARD);

    expect(outcome(await speak(started, MEMBER, WEBM, as('client-110')))).toEqual(notHeard('capped'));
    expect(ear.heard).toHaveLength(10);
  });
});

describe('the request slot of a client id', () => {
  const typed = ({ h, port }: Started) => post(port, 'send', { initData: signed(h, MEMBER), clientId: 'client-0001', text: 'typed' });

  it('is not shared by a recording with a typed send under the same id', async () => {
    const started = await start(stt().transcribe);
    started.h.failStore('allocateChatMessageId');
    expect((await typed(started)).status).toBe(500);

    expect(outcome(await speak(started, MEMBER))).toEqual(HEARD);

    expect(await started.h.store.memberRequestsUsed(MEMBER, DAY)).toBe(2);
  });

  it('is not shared by a recording with an answered spoken send under the same id', async () => {
    const started = await start(stt().transcribe);
    started.h.model.script(text('In the cellar.'));
    await speak(started, MEMBER);
    pass(started, 6 * MINUTE);
    await send(started, MEMBER);
    pass(started, 5 * MINUTE);

    expect(outcome(await speak(started, MEMBER))).toEqual(HEARD);

    expect(await started.h.store.memberRequestsUsed(MEMBER, DAY)).toBe(2);
  });
});

describe('the details question of the history', () => {
  const history = async ({ h, port }: Started, more: object = {}) => outcome(await post(port, 'history', { initData: signed(h, MEMBER), ...more }));

  it('is not asked for an older page', async () => {
    const started = await start(stt().transcribe, { pages: true, newcomers: true });

    expect(await history(started, { before: { at: '2026-11-08T00:00:00.000Z', id: 5 } })).toEqual([200, { rows: [] }]);
  });

  it('leaves the flag out and loads the history when it fails', async () => {
    const started = await start(stt().transcribe, { pages: true, newcomers: true });
    started.h.failStore('detailsStanding');

    expect(await history(started)).toEqual([200, { mark: expect.any(String) as string, rows: [] }]);
  });
});

describe('the cost of a recording', () => {
  it('is booked by the length the transcriber reports, in the pool of the person', async () => {
    const started = await start(stt().transcribe);

    await speak(started, MEMBER);
    await speak(started, EXEC);

    expect(await booked(started)).toEqual([['member', MEMBER, 667], ['exec', EXEC, 667]]);
  });

  it('is booked as 300 seconds when no length is reported', async () => {
    const started = await start(stt({ text: SAID }).transcribe);

    await speak(started, MEMBER);

    expect(await booked(started)).toEqual([['member', MEMBER, 16667]]);
  });

  it('is booked as 300 seconds when the transcription ended without an answer', async () => {
    const started = await start(stt(() => Promise.reject(new SttIndeterminate('timed out'))).transcribe);

    expect(outcome(await speak(started, MEMBER))).toEqual(notHeard('failed'));

    expect(await booked(started)).toEqual([['member', MEMBER, 16667]]);
  });

  it('is not booked when the transcriber rejected the recording', async () => {
    const started = await start(stt(() => Promise.reject(new Error('rejected'))).transcribe);

    expect(outcome(await speak(started, MEMBER))).toEqual(notHeard('failed'));

    expect(await booked(started)).toEqual([]);
  });

  it('takes a recording of exactly 300 seconds', async () => {
    expect(outcome(await speak(await start(stt({ text: SAID, seconds: 300 }).transcribe), MEMBER))).toEqual(HEARD);
  });

  it('is paid once for a recording without speech that is sent again', async () => {
    const ear = stt({ text: ' \n', seconds: 3 });
    const started = await start(ear.transcribe);

    expect(outcome(await speak(started, MEMBER))).toEqual(notHeard('empty'));
    expect(outcome(await speak(started, MEMBER))).toEqual(notHeard('empty'));

    expect(ear.heard).toHaveLength(1);
  });

  it('is booked for a recording of 301 seconds, which is then refused, also when it is sent again', async () => {
    const ear = stt({ text: SAID, seconds: 301 });
    const started = await start(ear.transcribe);

    expect(outcome(await speak(started, MEMBER))).toEqual(notHeard('too_long'));
    expect(outcome(await speak(started, MEMBER))).toEqual(notHeard('too_long'));

    expect(await booked(started)).toEqual([['member', MEMBER, 16723]]);
    expect(outcome(await send(started, MEMBER))).toEqual(GONE);
  });

  it('leaves no budget reserved after a recording was heard', async () => {
    const started = await start(stt().transcribe);
    const usage = { at: started.h.now.value, pool: 'member' as const, telegramUserId: MEMBER, model: 'claude-haiku-5-5', inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 };
    // Room for one reservation of 300 seconds (16,667) beside the 667 booked for the first recording, not for two.
    await started.h.store.recordUsage({ ...usage, costMicroUsd: 30_000_000 - 20_000 });

    expect(outcome(await speak(started, MEMBER))).toEqual(HEARD);
    expect(outcome(await speak(started, MEMBER, WEBM, as('client-0002')))).toEqual(HEARD);
  });

  it('is not spent when 300 seconds no longer fit the budget, though 12 would', async () => {
    const ear = stt();
    const started = await start(ear.transcribe);
    const usage = { at: started.h.now.value, pool: 'member' as const, telegramUserId: MEMBER, model: 'claude-haiku-5-5', inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 };
    await started.h.store.recordUsage({ ...usage, costMicroUsd: 30_000_000 - 16_666 });

    expect(outcome(await speak(started, MEMBER))).toEqual(notHeard('budget'));
    expect(ear.heard).toEqual([]);
  });
});

describe('recordings at the same time', () => {
  it('are one per person, and the next is taken when the first is done', async () => {
    const ear = slowStt();
    const started = await start(ear.transcribe);
    const first = speak(started, MEMBER);
    await vi.waitFor(() => expect(ear.heard).toHaveLength(1));

    expect(outcome(await speak(started, MEMBER, WEBM, as('client-0002')))).toEqual(BUSY);

    ear.finish();
    await first;
    expect(outcome(await speak(started, MEMBER, WEBM, as('client-0002')))).toEqual(HEARD);
  });

  it('are eight for everyone', async () => {
    const ear = slowStt();
    const started = await start(ear.transcribe);
    const eight = CROWD.map((userId) => speak(started, userId));
    await vi.waitFor(() => expect(ear.heard).toHaveLength(8));

    expect(outcome(await speak(started, MEMBER))).toEqual(BUSY);

    ear.finish();
    expect((await Promise.all(eight)).map(outcome)).toEqual([HEARD, HEARD, HEARD, HEARD, HEARD, HEARD, HEARD, HEARD]);
  });

  it('make room when a page leaves while its recording arrives, and that costs no request', async () => {
    const ear = stt();
    const started = await start(ear.transcribe);
    const socket = await arriving(started, MEMBER);

    socket.destroy();
    await vi.waitFor(() => expect(started.h.logs.some((line) => line.includes('"status":400'))).toBe(true));

    expect(ear.heard).toEqual([]);
    expect(await started.h.store.memberRequestsUsed(MEMBER, DAY)).toBe(0);
    expect(outcome(await speak(started, MEMBER, WEBM, as('client-0002')))).toEqual(HEARD);
  });
});

describe('what stays of a recording', () => {
  const inMemory = (): number => {
    setFlagsFromString('--expose-gc');
    (runInNewContext('gc') as () => void)();
    return process.memoryUsage().arrayBuffers;
  };

  it('is not its audio', async () => {
    const started = await start(stt().transcribe);
    const audio = Buffer.concat([WEBM], 6 * MB);
    await speak(started, EXEC);
    const before = inMemory();

    for (const userId of CROWD) expect(outcome(await speak(started, userId, audio))).toEqual(HEARD);

    // The buffer of the last answered request can outlive its answer for a moment.
    await vi.waitFor(() => expect(inMemory() - before).toBeLessThan(6 * MB));
  });

  it('in the logs is its size, length and refusal, never the words, the sign-in or the client id', async () => {
    const ear = stt((call) => Promise.resolve(call === 1 ? { text: SAID, seconds: 12 } : { text: '', seconds: 3 }));
    const started = await start(ear.transcribe);
    await speak(started, MEMBER);
    await speak(started, MEMBER, WEBM, as('client-0002'));

    const lines = started.h.logs.map((line) => JSON.parse(line) as Record<string, unknown>).filter(({ event }) => event === 'voice_read' || event === 'chat_request');
    const facts = lines.map((line) => Object.fromEntries(Object.entries(line).filter(([key]) => !['level', 'time', 'pid', 'hostname', 'msg'].includes(key))));
    expect(facts).toEqual([
      { event: 'voice_read', seconds: 12, bytes: 17, keyterms: 0, engine: 'elevenlabs' },
      { event: 'chat_request', action: 'voice', userId: '[redacted]', status: 200 },
      { event: 'voice_read', seconds: 3, bytes: 17, keyterms: 0, engine: 'elevenlabs' },
      { event: 'chat_request', action: 'voice', userId: '[redacted]', state: 'voice_refused', reason: 'empty', bytes: 17, status: 422 },
    ]);
    const all = started.h.logs.join('');
    expect(['ladder', 'client-000', signed(started.h, MEMBER)].filter((secret) => all.includes(secret))).toEqual([]);
  });
});

describe('a spoken question whose turn posted a card and then met a refused tool', () => {
  it('does not offer the words to be sent again', async () => {
    const started = await start(stt({ text: 'create the two tasks and open the file', seconds: 3 }).transcribe);
    await speak(started, EXEC);
    const steps = [{ action: 'create', team: 'OPS', title: 'Order badges' }, { action: 'create', team: 'Space', title: 'Order lanyards' }];
    started.h.model.script(tool('linear_batch', { steps }), tool('open_chat_file', { ref: '1:1' }));

    const res = await send(started, EXEC);

    const body = JSON.parse(res.body) as { answer: { markdown: string }; wordsKept?: boolean };
    expect([res.status, body.answer.markdown, body.wordsKept]).toEqual([
      200,
      'Not done: create "Order lanyards": no team "Space"\n📎 I open files from chats only in our private chat on Telegram.',
      undefined,
    ]);
    expect(started.h.tg.cardsIn(EXEC)).toHaveLength(1);
  });
});
