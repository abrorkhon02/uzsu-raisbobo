import { request as httpRequest } from 'node:http';
import { connect, type Socket } from 'node:net';
import { Readable } from 'node:stream';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { readFileText } from '../../src/files';
import { uploadCall, WaitingFiles, type UploadOutcome } from '../../src/web/files';
import type { Raw } from '../helpers/answerPageWeb';
import { post, signed, startChatServer, type ChatServerOptions, type Started } from '../helpers/chatWeb';
import { FILE_TURN_REFUSAL } from '../../src/tools/runner';
import { text, tool } from '../helpers/fakeModel';
import { GROUP_ID, testPrisma, TG, usingPrisma } from '../helpers/harness';
import { padded as paddedHeic, shownIn, SMALL_HEIC } from '../helpers/heicFiles';
import { docx, paragraph, xlsx } from '../helpers/officeFiles';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const MEMBERS = -1001000000400;
const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 2, maxAnswerTokens: 400 },
};

const EXEC = TG.bek.id;
const MEMBER = TG.stranger.id;
/** Plain members with no other role in the tests. */
const CROWD = [9101, 9102, 9103, 9104];
const OUTSIDER = 9199;

const MB = 1024 * 1024;
const MINUTE = 60_000;
const PNG = Buffer.from('\x89PNG\r\n\x1a\n first picture', 'latin1');
const JPEG = Buffer.from('\xff\xd8\xff second picture', 'latin1');
const GIF = Buffer.from('GIF89a third picture', 'latin1');
const WEBP = Buffer.from('RIFF\x01\x02\x03\x04WEBP fourth picture', 'latin1');

const pdf = (pages: number): Buffer => Buffer.from(`%PDF-1.4\n/Type /Pages\n${'/Type /Page\n'.repeat(pages)}%%EOF`, 'latin1');
/** `head` padded with zeros to `size` bytes. */
const padded = (head: Buffer, size: number): Buffer => Buffer.concat([head], size);
/** A PDF that takes all of one person's room. */
const FULL = padded(pdf(1), 20 * MB);
const HIDDEN_PAGES = Buffer.from('%PDF-1.5\n/ObjStm\n%%EOF', 'latin1');

let server: Started | null = null;

/** Reads that hold the file reader; each is given up after its test, a failed one too, so no later test waits for it. */
const readsAhead: Array<{ giveUp: AbortController; read: Promise<unknown> }> = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const { giveUp, read } of readsAhead.splice(0)) {
    giveUp.abort();
    await read;
  }
  await server?.close();
  server = null;
});

async function start(options: Partial<ChatServerOptions> = {}): Promise<Started> {
  server = await startChatServer({
    register,
    statuses: [MEMBER, ...CROWD].map((userId) => ({ chatId: MEMBERS, userId, status: 'member' as const })),
    ...options,
  });
  return server;
}

let uuids = 0;
/** A new file id, as the page makes one per file. */
const newFileId = (): string => `00000000-0000-4000-8000-${String((uuids += 1)).padStart(12, '0')}`;

/** Uploads as the page does; `headers` replaces or, with undefined, leaves out a header. */
function upload({ h, port }: Started, userId: number, bytes: Buffer, name = 'file', headers: Record<string, string | undefined> = {}): Promise<Raw> {
  const all = {
    'content-type': 'application/octet-stream',
    'content-length': String(bytes.length),
    'x-init-data': signed(h, userId),
    'x-file-id': newFileId(),
    'x-file-name': encodeURIComponent(name),
    ...headers,
  };
  const sent = Object.fromEntries(Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== undefined));
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method: 'POST', path: '/api/chat/upload', headers: { connection: 'close', ...sent } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(bytes);
  });
}

const outcome = (res: Raw): [number, unknown] => [res.status, JSON.parse(res.body)];

async function uploaded(started: Started, userId: number, bytes: Buffer, name?: string): Promise<string> {
  const res = await upload(started, userId, bytes, name);
  expect(res.status).toBe(200);
  return (JSON.parse(res.body) as { fileId: string }).fileId;
}

const send = ({ h, port }: Started, userId: number, question: string, files: unknown, clientId = 'client-0001', more: object = {}): Promise<Raw> =>
  post(port, 'send', { initData: signed(h, userId), text: question, clientId, files, ...more });

const answerOf = (res: Raw): string => (JSON.parse(res.body) as { answer: { markdown: string } }).answer.markdown;

/** The user's messages as the page's history shows them. */
async function questions({ h, port }: Started, userId: number): Promise<string[]> {
  const res = await post(port, 'history', { initData: signed(h, userId) });
  const { rows } = JSON.parse(res.body) as { rows: { role: string; markdown: string }[] };
  return rows.filter((row) => row.role === 'user').map((row) => row.markdown);
}

/** Type and bytes of every file block the model got in a request, in order. */
function filesSeen({ h }: Started, request = 0): [string, Buffer][] {
  return h.model.requests[request]!.messages.flatMap(({ content }) =>
    typeof content === 'string'
      ? []
      : content.flatMap((block): [string, Buffer][] =>
          (block.type === 'image' || block.type === 'document') && block.source.type === 'base64' ? [[block.source.media_type, Buffer.from(block.source.data, 'base64')]] : [],
        ),
  );
}

/** Title and text of every file the model got as text, in order. */
function textsSeen({ h }: Started, request = 0): [string | null | undefined, string][] {
  return h.model.requests[request]!.messages.flatMap(({ content }) =>
    typeof content === 'string' ? [] : content.flatMap((block): [string | null | undefined, string][] => (block.type === 'document' && block.source.type === 'text' ? [[block.title, block.source.data]] : [])),
  );
}

const promptOf = ({ h }: Started, request = 0): string => JSON.stringify(h.model.requests[request]!.messages);

const REFUSED: [number, unknown] = [403, { state: 'not_available' }];
const GONE: [number, unknown] = [410, { state: 'files_gone' }];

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

const uploadHead = ({ h }: Started, userId: number, length: number, query = '', fileId = newFileId()): string =>
  `POST /api/chat/upload${query} HTTP/1.1\r\nhost: x\r\ncontent-type: application/octet-stream\r\nx-init-data: ${signed(h, userId)}\r\nx-file-id: ${fileId}\r\ncontent-length: ${length}\r\n\r\n`;

/** Whether the person's 20 MB are taken; a junk probe is refused for its type otherwise and keeps no room itself. */
async function roomTaken(started: Started, userId: number): Promise<boolean> {
  const res = await upload(started, userId, Buffer.from('x'));
  expect(res.status).toBe(422);
  return (JSON.parse(res.body) as { reason: string }).reason === 'size';
}

/** Starts an upload of 20 MB that stops after its first bytes, and returns once the server has taken its room. */
async function arriving(started: Started, userId: number, fileId = newFileId()): Promise<Socket> {
  const socket = connect(started.port, '127.0.0.1', () => socket.write(`${uploadHead(started, userId, FULL.length, '', fileId)}%PDF-1.4`));
  socket.on('error', () => undefined);
  while (!(await roomTaken(started, userId)));
  return socket;
}

/**
 * Frees what nothing refers to any more, so it leaves the count of held memory. The buffers a collection frees are
 * released by a background thread after it has returned, late on a slow machine; the second one first waits for that.
 */
function collectGarbage(): void {
  setFlagsFromString('--expose-gc');
  const collect = runInNewContext('gc') as () => void;
  collect();
  collect();
}

describe('uploading a file', () => {
  it('answers what the file is, with its cleaned name and size', async () => {
    const started = await start();

    const res = await upload(started, MEMBER, pdf(3), 'Übersicht\n2026.pdf', { 'x-file-id': '3f2a9c10-7b1e-4d52-9a60-1c2d3e4f5a6b' });

    expect(outcome(res)).toEqual([200, { fileId: '3f2a9c10-7b1e-4d52-9a60-1c2d3e4f5a6b', kind: 'pdf', name: 'Übersicht 2026.pdf', bytes: 63, pages: 3 }]);
  });

  it('shortens a long name to 60 characters in the middle', async () => {
    const res = await upload(await start(), MEMBER, PNG, 'n'.repeat(61));

    expect((JSON.parse(res.body) as { name: string }).name).toBe(`${'n'.repeat(35)}…${'n'.repeat(24)}`);
  });

  it('takes the kind from the bytes when the name says otherwise', async () => {
    const res = await upload(await start(), MEMBER, PNG, 'report.pdf');

    expect(JSON.parse(res.body)).toMatchObject({ kind: 'image', name: 'report.pdf', bytes: 22 });
  });

  it('shows the model a HEIC photo as a JPEG and answers and logs what it was', async () => {
    const started = await start();
    started.h.model.script(text('Four fields.'));

    const res = await upload(started, MEMBER, SMALL_HEIC, 'holiday.heic');
    const { fileId, ...body } = JSON.parse(res.body) as { fileId: string };
    await send(started, MEMBER, 'What is it?', [fileId]);

    expect(body).toEqual({ kind: 'image', name: 'holiday.heic', bytes: 669, format: 'HEIC' });
    expect(filesSeen(started).map(([type, bytes]) => [type, shownIn(bytes)])).toEqual([['image/jpeg', { width: 96, height: 64, quarters: ['red', 'green', 'blue', 'white'] }]]);
    const lines = started.h.logs.filter((line) => line.includes('"bytes":669')).map((line) => JSON.parse(line) as object);
    expect(lines).toEqual([expect.objectContaining({ kind: 'image', format: 'HEIC', bytes: 669, pixels: 6144, status: 200 })]);
    expect(started.h.logs.join('')).not.toContain('holiday');
  });

  it('takes a HEIC photo of exactly 20 MB, four times what another image may have', async () => {
    const res = await upload(await start(), MEMBER, paddedHeic(SMALL_HEIC, 20 * MB), 'photo.heic');

    expect(JSON.parse(res.body)).toMatchObject({ kind: 'image', format: 'HEIC', bytes: 20_971_520 });
  });

  it('refuses bytes that are not what the name of an image says', async () => {
    const res = await upload(await start(), MEMBER, Buffer.from('<html>'), 'photo.png');

    expect(outcome(res)).toEqual([422, { state: 'file_refused', reason: 'type', bytes: 6 }]);
  });

  it('refuses a name that is never read before any of the body is sent, also when its ending is past the 60 characters shown', async () => {
    const started = await start();
    const head = uploadHead(started, MEMBER, 100).replace('content-length', `x-file-name: ${'n'.repeat(70)}.pem\r\ncontent-length`);

    const answer = await rawRequest(started.port, head, 'file_refused');

    expect(answer).toContain('{"state":"file_refused","reason":"secret"}');
  });

  it('keeps the ending of a long name in what it answers', async () => {
    const res = await upload(await start(), MEMBER, Buffer.from('Name,City'), `${'n'.repeat(70)}.csv`);

    expect(JSON.parse(res.body)).toMatchObject({ kind: 'text', format: 'CSV', name: `${'n'.repeat(35)}…${'n'.repeat(20)}.csv`, bytes: 9 });
  });

  it('keeps a long name ending in .xlsx through the stored question, whose tile says XLSX', async () => {
    const started = await start();
    const page = '../../site/chat/assets/files.js';
    const { splitStored } = (await import(page)) as { splitStored: (markdown: string) => { files: { format: string }[] } };
    const res = await upload(started, MEMBER, xlsx({ sheets: [{ name: 'A', rows: '<row><c><v>1</v></c></row>' }] }), `${'n'.repeat(70)}.xlsx`);
    const { fileId, name } = JSON.parse(res.body) as { fileId: string; name: string };
    started.h.model.script(text('Noted.'));

    await send(started, MEMBER, 'read it', [fileId]);

    const stored = await questions(started, MEMBER);
    expect(name).toBe(`${'n'.repeat(35)}…${'n'.repeat(19)}.xlsx`);
    expect(splitStored(stored[0]!).files.map((file) => file.format)).toEqual(['XLSX']);
  });

  it('writes one log line for a file it reads', async () => {
    const started = await start();

    await uploaded(started, MEMBER, Buffer.from('a,b'), 'a.csv');

    const lines = started.h.logs.filter((line) => line.includes('"bytes"')).map((line) => JSON.parse(line) as object);
    expect(lines).toEqual([expect.objectContaining({ event: 'chat_request', kind: 'text', format: 'CSV', bytes: 3, characters: 3, status: 200 })]);
  });

  it('writes one log line for a file it refuses', async () => {
    const started = await start();

    await upload(started, MEMBER, Buffer.from('\n\n\n'), 'notes.txt');

    const lines = started.h.logs.filter((line) => line.includes('"bytes"')).map((line) => JSON.parse(line) as object);
    expect(lines).toEqual([expect.objectContaining({ event: 'chat_request', state: 'file_refused', reason: 'empty', bytes: 3, status: 422 })]);
  });

  it('keeps a text that mentions %PDF- after its first line as text', async () => {
    const res = await upload(await start(), MEMBER, Buffer.from('About the format\n%PDF-1.4 starts such a file'), 'notes.txt');

    expect(JSON.parse(res.body)).toMatchObject({ kind: 'text', format: 'TXT' });
  });

  it('takes a file named .pdf with bytes before its mark as a PDF', async () => {
    const res = await upload(await start(), MEMBER, Buffer.concat([Buffer.from('junk\n'), pdf(2)]), 'scan.pdf');

    expect(JSON.parse(res.body)).toMatchObject({ kind: 'pdf', pages: 2 });
  });

  it('names the size of a file that has bytes and no text', async () => {
    const res = await upload(await start(), MEMBER, Buffer.from('\n\n\n'), 'notes.txt');

    expect(outcome(res)).toEqual([422, { state: 'file_refused', reason: 'empty', bytes: 3 }]);
  });

  it('refuses an empty file', async () => {
    expect(outcome(await upload(await start(), MEMBER, Buffer.alloc(0)))).toEqual([422, { state: 'file_refused', reason: 'empty' }]);
  });

  it('takes an image of exactly 5 MB and refuses one byte more', async () => {
    const started = await start();

    expect((await upload(started, MEMBER, padded(PNG, 5 * MB))).status).toBe(200);
    expect(outcome(await upload(started, MEMBER, padded(PNG, 5 * MB + 1)))).toEqual([422, { state: 'file_refused', reason: 'size', limit: 5242880, bytes: 5242881 }]);
  });

  it('refuses a large image on its first bytes, while the rest is still on its way', async () => {
    const started = await start();

    const answer = await rawRequest(started.port, `${uploadHead(started, MEMBER, 6 * MB)}${PNG.toString('latin1')}`, 'file_refused');

    expect(answer).toContain('{"state":"file_refused","reason":"size","limit":5242880,"bytes":6291456}');
  });

  it('takes a PDF of exactly 20 MB', async () => {
    const res = await upload(await start(), MEMBER, padded(pdf(1), 20 * MB));

    expect(JSON.parse(res.body)).toMatchObject({ kind: 'pdf', bytes: 20971520, pages: 1 });
  });

  it('refuses a declared length one byte over 20 MB before any of the body is sent', async () => {
    const started = await start();

    const answer = await rawRequest(started.port, uploadHead(started, MEMBER, 20 * MB + 1), 'file_refused');

    expect(answer).toContain('HTTP/1.1 422');
    expect(answer).toContain('{"state":"file_refused","reason":"size","limit":20971520,"bytes":20971521}');
  });

  it('takes a PDF of 30 pages and refuses one of 31', async () => {
    const started = await start();

    expect((await upload(started, MEMBER, pdf(30))).status).toBe(200);
    expect(outcome(await upload(started, MEMBER, pdf(31)))).toEqual([422, { state: 'file_refused', reason: 'pages', limit: 30, pages: 31, bytes: 399 }]);
  });

  it('refuses a PDF whose pages cannot be counted for a member and takes it for an exec', async () => {
    const started = await start();

    expect(outcome(await upload(started, MEMBER, HIDDEN_PAGES))).toEqual([422, { state: 'file_refused', reason: 'pages_unknown', bytes: 22 }]);
    const { fileId: _, ...rest } = JSON.parse((await upload(started, EXEC, HIDDEN_PAGES, 'plan.pdf')).body) as Record<string, unknown>;
    expect(rest).toEqual({ kind: 'pdf', name: 'plan.pdf', bytes: 22 });
  });

  it.each([
    ['another content type', { 'content-type': 'image/png' }, 415],
    ['no declared length', { 'content-length': undefined, 'transfer-encoding': 'chunked' }, 411],
    ['a name that is not percent-encoded', { 'x-file-name': '%E0%A4%A' }, 400],
    ['no file id', { 'x-file-id': undefined }, 400],
    ['a file id that is not a UUID', { 'x-file-id': '3f2a9c10-7b1e-4d52-9a60-1c2d3e4f5a6' }, 400],
  ])('refuses %s', async (_name, headers, status) => {
    expect(outcome(await upload(await start(), MEMBER, PNG, 'a.png', headers))).toEqual([status, { state: 'bad_request' }]);
  });

  it('frees the room of an upload the person cancels', async () => {
    const started = await start();
    const { h } = started;
    const socket = await arriving(started, MEMBER);

    socket.destroy();
    await vi.waitFor(() => expect(h.logs.some((line) => line.includes('"status":400'))).toBe(true));

    expect((await upload(started, MEMBER, PNG)).status).toBe(200);
  });
});

describe('a question with a file of the app', () => {
  it('hands the file to Telegram with the asker and keeps its id, name, kind and size alone', async () => {
    const started = await start();
    const { h } = started;
    const AMINA = TG.amina.id;
    const notes = Buffer.from('The stage is on the left.');
    const fileId = await uploaded(started, AMINA, notes, 'notes.txt');
    h.model.script(tool('ask_people', { text: 'Do these notes work for you?', people: ['Bek'] }), text('Here is the card.'));
    await send(started, AMINA, 'ask Bek about these notes', [fileId]);

    expect(h.tg.uploads).toEqual([{ chatId: AMINA, name: 'notes.txt', bytes: notes }]);
    const [uploadCall] = h.tg.callsOf('sendDocument');
    expect(uploadCall!.payload).toMatchObject({ caption: 'File for your question', disable_notification: true });

    const card = h.tg.cardsIn(AMINA).at(-1)!;
    const held = { fileId: expect.stringMatching(/^held-\d+$/) as string, name: 'notes.txt', kind: 'text', size: 25 };
    const pending = await h.rawStore.getPending(card.buttons[0]!.data!.split(':')[2]!);
    expect((pending!.payload as { files: unknown[] }).files).toStrictEqual([held]);
    await h.press(TG.amina, card, 'Send');
    const [question] = await h.rawStore.questions.listAsked(AMINA);
    expect(question!.files).toStrictEqual([held]);
  });
});

describe('who may upload', () => {
  it('refuses a bad sign-in with the common 403', async () => {
    const started = await start();

    expect(outcome(await upload(started, MEMBER, PNG, 'a.png', { 'x-init-data': signed(started.h, MEMBER, 'another-token') }))).toEqual(REFUSED);
  });

  it('refuses a person without a tier with the common 403, also when their send names a file', async () => {
    const started = await start();

    expect(outcome(await upload(started, OUTSIDER, PNG))).toEqual(REFUSED);
    expect(outcome(await send(started, OUTSIDER, 'what is this?', ['unknown']))).toEqual(REFUSED);
  });

  it('refuses to unload for a person without a tier with the common 403', async () => {
    const started = await start();
    const { h, port } = started;

    expect(outcome(await post(port, 'unload', { initData: signed(h, OUTSIDER) }))).toEqual(REFUSED);
    expect(outcome(await post(port, 'unload', { initData: signed(h, OUTSIDER), fileId: 'nothing' }))).toEqual(REFUSED);
  });

  it('asks a newcomer for the details form first', async () => {
    expect(outcome(await upload(await start({ pages: true, newcomers: true }), MEMBER, PNG))).toEqual([409, { state: 'details' }]);
  });

  it('takes 30 uploads of a person in ten minutes, refuses the next and takes one again after that', async () => {
    const started = await start();
    for (let n = 0; n < 30; n += 1) expect((await upload(started, MEMBER, Buffer.alloc(0))).status).toBe(422);

    expect(outcome(await upload(started, MEMBER, PNG))).toEqual([429, { state: 'rate_limited', notice: 'limit' }]);
    started.h.now.value = new Date(started.h.now.value.getTime() + 10 * MINUTE);
    expect((await upload(started, MEMBER, PNG)).status).toBe(200);
  });

  it('refuses a client over 60 requests a minute before the sign-in is read', async () => {
    const started = await start();
    for (let n = 0; n < 60; n += 1) await upload(started, MEMBER, PNG, 'a.png', { 'x-init-data': '' });

    expect(outcome(await upload(started, MEMBER, PNG, 'a.png', { 'x-init-data': '' }))).toEqual([429, { state: 'rate_limited' }]);
  });
});

describe('files waiting in memory', () => {
  it('takes five files of a person and refuses the sixth until one is unloaded', async () => {
    const started = await start();
    const { h, port } = started;
    const first = await uploaded(started, MEMBER, PNG);
    for (let n = 0; n < 4; n += 1) await uploaded(started, MEMBER, PNG);

    expect(outcome(await upload(started, MEMBER, PNG))).toEqual([422, { state: 'file_refused', reason: 'count', limit: 5 }]);
    expect(outcome(await post(port, 'unload', { initData: signed(h, MEMBER), fileId: first }))).toEqual([200, { state: 'unloaded' }]);
    expect((await upload(started, MEMBER, PNG)).status).toBe(200);
  });

  it('refuses the byte that takes a person over 20 MB', async () => {
    const started = await start();
    await uploaded(started, MEMBER, padded(pdf(1), 20 * MB - PNG.length));
    await uploaded(started, MEMBER, PNG);

    expect(outcome(await upload(started, MEMBER, Buffer.from('x')))).toEqual([422, { state: 'file_refused', reason: 'size', limit: 20971520, bytes: 20971521 }]);
  });

  it('needs 2 MB of a person’s 20 for a small HEIC photo, as its JPEG may grow to that, and keeps only what the photo takes', async () => {
    const started = await start();
    await uploaded(started, MEMBER, padded(pdf(1), 18 * MB));
    await uploaded(started, MEMBER, paddedHeic(SMALL_HEIC, MB));

    // Its JPEG is smaller than the photo of 1 MB, so 1 MB of the 20 is left.
    expect((await upload(started, MEMBER, padded(pdf(1), MB))).status).toBe(200);
  });

  it('refuses a small HEIC photo when one byte of the 2 MB for its JPEG is missing', async () => {
    const started = await start();
    await uploaded(started, MEMBER, padded(pdf(1), 18 * MB + 1));

    expect(outcome(await upload(started, MEMBER, SMALL_HEIC))).toEqual([422, { state: 'file_refused', reason: 'size', limit: 20971520, bytes: 20971521 }]);
  });

  it('answers busy to a small HEIC photo when everyone’s 80 MB have less than 2 MB left', async () => {
    const started = await start();
    for (const userId of CROWD.slice(1)) await uploaded(started, userId, FULL);
    await uploaded(started, CROWD[0]!, padded(pdf(1), 18 * MB));
    await uploaded(started, MEMBER, SMALL_HEIC);

    // The JPEG that is kept leaves less than 2 MB.
    expect(outcome(await upload(started, MEMBER, SMALL_HEIC))).toEqual([503, { state: 'busy' }]);
    expect((await upload(started, MEMBER, PNG)).status).toBe(200);
  });

  it('answers busy once everyone together holds 80 MB, and takes files again when those are gone', async () => {
    const started = await start();
    for (const userId of CROWD) await uploaded(started, userId, padded(pdf(1), 20 * MB));

    expect(outcome(await upload(started, MEMBER, PNG))).toEqual([503, { state: 'busy' }]);
    started.h.now.value = new Date(started.h.now.value.getTime() + 10 * MINUTE);
    expect((await upload(started, MEMBER, PNG)).status).toBe(200);
  });

  it('counts the files of a question that is being answered against the 80 MB, also past their ten minutes', async () => {
    const started = await start();
    const { h } = started;
    const large = padded(pdf(1), 20 * MB);
    const fileId = await uploaded(started, CROWD[0]!, large);
    const during: number[] = [];
    h.model.script(async () => {
      h.now.value = new Date(h.now.value.getTime() + 10 * MINUTE);
      for (const userId of CROWD.slice(1)) during.push((await upload(started, userId, large)).status);
      during.push((await upload(started, MEMBER, PNG)).status);
      return text('A long plan.');
    });

    expect(answerOf(await send(started, CROWD[0]!, 'read it', [fileId]))).toBe('A long plan.');

    expect(during).toEqual([200, 200, 200, 503]);
    expect((await upload(started, MEMBER, PNG)).status).toBe(200);
  });

  it('still has a file a moment before ten minutes', async () => {
    const started = await start();
    const fileId = await uploaded(started, MEMBER, PNG);
    started.h.now.value = new Date(started.h.now.value.getTime() + 10 * MINUTE - 1);
    started.h.model.script(text('A picture.'));

    expect(answerOf(await send(started, MEMBER, 'what is this?', [fileId]))).toBe('A picture.');
  });

  it('has lost a file after ten minutes, and nothing of the question is stored, counted or asked', async () => {
    const started = await start();
    const { h } = started;
    const fileId = await uploaded(started, MEMBER, PNG);
    h.now.value = new Date(h.now.value.getTime() + 10 * MINUTE);

    expect(outcome(await send(started, MEMBER, 'what is this?', [fileId]))).toEqual(GONE);
    expect(await questions(started, MEMBER)).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
    // Both of the day's two requests are still there.
    h.model.script(text('One.'), text('Two.'));
    expect(answerOf(await send(started, MEMBER, 'first', undefined, 'client-0002'))).toBe('One.');
    expect(answerOf(await send(started, MEMBER, 'second', undefined, 'client-0003'))).toBe('Two.');
  });

  it('answers the same for another person’s file and an unknown one, and the owner keeps theirs', async () => {
    const started = await start();
    const fileId = await uploaded(started, MEMBER, PNG);

    expect(outcome(await send(started, EXEC, 'what is this?', [fileId]))).toEqual(GONE);
    expect(outcome(await send(started, EXEC, 'what is this?', ['AAAAAAAAAAAAAAAAAAAAAA']))).toEqual(GONE);
    started.h.model.script(text('A picture.'));
    expect(answerOf(await send(started, MEMBER, 'what is this?', [fileId]))).toBe('A picture.');
  });

  it('answers 200 to unloading an unknown id or another person’s, whose file stays', async () => {
    const started = await start();
    const { h, port } = started;
    const fileId = await uploaded(started, MEMBER, PNG);

    expect(outcome(await post(port, 'unload', { initData: signed(h, EXEC), fileId }))).toEqual([200, { state: 'unloaded' }]);
    expect(outcome(await post(port, 'unload', { initData: signed(h, EXEC), fileId: 'nothing' }))).toEqual([200, { state: 'unloaded' }]);
    h.model.script(text('A picture.'));
    expect(answerOf(await send(started, MEMBER, 'what is this?', [fileId]))).toBe('A picture.');
  });
});

describe('files read into text, waiting in memory', () => {
  /** A CSV of exactly 20 MB. */
  const TABLE = Buffer.alloc(20 * MB, 'a,b\n');

  it('count towards the person’s 20 MB with their original size', async () => {
    const started = await start();
    await uploaded(started, MEMBER, TABLE, 'a.csv');

    expect(outcome(await upload(started, MEMBER, PNG))).toEqual([422, { state: 'file_refused', reason: 'size', limit: 20971520, bytes: 20971542 }]);
  });

  it('count towards the 80 MB of everyone with their text only', async () => {
    const started = await start();
    for (const userId of CROWD) await uploaded(started, userId, TABLE, 'a.csv');

    expect((await upload(started, MEMBER, FULL)).status).toBe(200);
  });

  /** Takes minutes to read: every unclosed element is searched for to the end of the file. */
  const ENDLESS = { bytes: Buffer.from('<div hidden>'.repeat(200_000)), name: 'a.html' };

  /**
   * An upload of 20 MB, all arrived, that waits in the reader behind a file of another person. `ahead` settles only once
   * `release` has given that file up.
   */
  async function queued(waiting: WaitingFiles, fileId: string): Promise<{ upload: Promise<UploadOutcome>; ahead: Promise<unknown>; release: () => void }> {
    const { h } = await start();
    const controller = new AbortController();
    const ahead = readFileText(ENDLESS, { person: OUTSIDER, signal: controller.signal, timeoutMs: 60_000 });
    const release = (): void => controller.abort();
    readsAhead.push({ giveUp: controller, read: ahead });
    const body = Readable.from((function* () {
      for (let sent = 0; sent < 20; sent += 1) yield Buffer.alloc(MB, 'a,b\n');
    })());
    const input = { contentType: 'application/octet-stream', contentLength: String(20 * MB), fileId, name: 'big.csv', body };
    const upload = uploadCall({ ...h.app.answerDeps, waiting, mayUpload: () => true, conversation: { id: null, closed: () => Promise.resolve(null) } }, MEMBER, input);
    await new Promise((resolve) => body.once('close', resolve));
    await new Promise((resolve) => setImmediate(resolve));
    return { upload, ahead, release };
  }

  it('end at once when they are given up while they wait to be read, and their room is free', async () => {
    const waiting = new WaitingFiles(() => 0);
    const fileId = newFileId();
    const { upload, ahead, release } = await queued(waiting, fileId);
    const ended: string[] = [];
    void ahead.then(() => ended.push('the files ahead'));

    waiting.remove(MEMBER, fileId);

    const result = await upload;
    ended.push(result.kind);
    release();
    await ahead;
    expect(ended).toEqual(['files_gone', 'the files ahead']);
    expect(waiting.reserve(waiting.open(MEMBER, newFileId(), null)!, 20 * MB)).toBe(null);
  });

  it('count a converted photo with the size of its JPEG when that is larger than what was sent', () => {
    const waiting = new WaitingFiles(() => 0);
    const photo = waiting.open(MEMBER, newFileId(), null)!;
    waiting.reserve(photo, 2 * MB);
    waiting.fill(photo, { kind: 'image', name: 'IMG_0001.HEIC', mediaType: 'image/jpeg', bytes: Buffer.alloc(3000) }, 1000);

    expect(waiting.reserve(waiting.open(MEMBER, newFileId(), null)!, 20 * MB - 2999)).toEqual({ reason: 'size', limit: 20971520, bytes: 20971521 });
    expect(waiting.reserve(waiting.open(MEMBER, newFileId(), null)!, 20 * MB - 3000)).toBe(null);
  });

  it('leave the memory when they are given up while they wait to be read', async () => {
    const held = (): number => {
      collectGarbage();
      return process.memoryUsage().arrayBuffers;
    };
    const waiting = new WaitingFiles(() => 0);
    const fileId = newFileId();
    const before = held();
    const { upload, ahead } = await queued(waiting, fileId);
    let isAheadRead = false;
    void ahead.then(() => (isAheadRead = true));

    waiting.remove(MEMBER, fileId);
    await upload;

    const after = held();
    expect(isAheadRead).toBe(false);
    expect(after - before).toBeLessThan(10 * MB);
  });
});

describe('the id the page gives a file', () => {
  const ID = '3f2a9c10-7b1e-4d52-9a60-1c2d3e4f5a6b';

  it('is refused while the person uses it, whose first file stays, and is free again after the unload', async () => {
    const started = await start();
    const { h, port } = started;
    await upload(started, EXEC, PNG, 'a.png', { 'x-file-id': ID });

    expect(outcome(await upload(started, EXEC, JPEG, 'b.jpg', { 'x-file-id': ID }))).toEqual([400, { state: 'bad_request' }]);
    h.model.script(new Error('model down'));
    await send(started, EXEC, 'what is this?', [ID]);
    expect(filesSeen(started)).toEqual([['image/png', PNG]]);
    await post(port, 'unload', { initData: signed(h, EXEC), fileId: ID });
    expect((await upload(started, EXEC, JPEG, 'b.jpg', { 'x-file-id': ID })).status).toBe(200);
  });

  it('is another file when another person uses the same one', async () => {
    const started = await start();
    const { h } = started;
    await upload(started, EXEC, PNG, 'a.png', { 'x-file-id': ID });

    expect((await upload(started, MEMBER, JPEG, 'b.jpg', { 'x-file-id': ID })).status).toBe(200);

    h.model.script(text('A picture.'), text('Another.'));
    await send(started, EXEC, 'what is this?', [ID]);
    await send(started, MEMBER, 'what is this?', [ID]);
    expect([filesSeen(started, 0), filesSeen(started, 1)]).toEqual([[['image/png', PNG]], [['image/jpeg', JPEG]]]);
  });

  it('ends that file with 410 while it is still arriving, and frees its room', async () => {
    const started = await start();
    const { h, port } = started;
    const socket = await arriving(started, MEMBER, ID);
    let answer = '';
    socket.on('data', (chunk) => (answer += chunk.toString('latin1')));

    expect(outcome(await post(port, 'unload', { initData: signed(h, MEMBER), fileId: ID }))).toEqual([200, { state: 'unloaded' }]);

    await vi.waitFor(() => expect(answer).toContain('{"state":"files_gone"}'));
    expect(answer).toContain('HTTP/1.1 410');
    expect((await upload(started, MEMBER, FULL)).status).toBe(200);
    socket.destroy();
  });

  it('ends a file whose upload is still being admitted, so none is left behind', async () => {
    const started = await start();
    const { h, port } = started;
    const owes = h.app.answerDeps.details.owes.bind(h.app.answerDeps.details);
    let asked = 0;
    vi.spyOn(h.app.answerDeps.details, 'owes').mockImplementation(async (userId) => {
      asked += 1;
      if (asked === 1) await post(port, 'unload', { initData: signed(h, MEMBER), fileId: ID });
      return owes(userId);
    });

    expect(outcome(await upload(started, MEMBER, FULL, 'a.pdf', { 'x-file-id': ID }))).toEqual(GONE);

    expect((await upload(started, MEMBER, FULL)).status).toBe(200);
  });

  it('stays with the newer upload when the first one under it was given up and ends later', async () => {
    const started = await start();
    const { h, port } = started;
    const owes = h.app.answerDeps.details.owes.bind(h.app.answerDeps.details);
    let asked = 0;
    let newer: Raw | undefined;
    vi.spyOn(h.app.answerDeps.details, 'owes').mockImplementation(async (userId) => {
      asked += 1;
      if (asked === 1) {
        await post(port, 'unload', { initData: signed(h, MEMBER), fileId: ID });
        newer = await upload(started, MEMBER, FULL, 'b.pdf', { 'x-file-id': ID });
      }
      return owes(userId);
    });

    expect(outcome(await upload(started, MEMBER, FULL, 'a.pdf', { 'x-file-id': ID }))).toEqual(GONE);

    expect(newer!.status).toBe(200);
    expect(await roomTaken(started, MEMBER)).toBe(true);
  });
});

describe('unloading without an id', () => {
  const unloadAll = ({ h, port }: Started, userId: number): Promise<Raw> => post(port, 'unload', { initData: signed(h, userId) });
  const UNLOADED = [200, { state: 'unloaded' }];

  it('frees the room of a file whose id the page lost, so the same file goes up again', async () => {
    const started = await start();
    await uploaded(started, MEMBER, FULL);
    expect((await upload(started, MEMBER, FULL)).status).toBe(422);

    expect(outcome(await unloadAll(started, MEMBER))).toEqual(UNLOADED);

    expect((await upload(started, MEMBER, FULL)).status).toBe(200);
  });

  it('ends an upload that is still arriving with 410 and frees its room, whatever arrives later', async () => {
    const started = await start();
    const socket = await arriving(started, MEMBER);
    let answer = '';
    socket.on('data', (chunk) => (answer += chunk.toString('latin1')));

    expect(outcome(await unloadAll(started, MEMBER))).toEqual(UNLOADED);

    await vi.waitFor(() => expect(answer).toContain('{"state":"files_gone"}'));
    expect(answer).toContain('HTTP/1.1 410');
    const closed = new Promise((resolve) => socket.once('close', resolve));
    socket.end(FULL.subarray(8));
    await closed;
    expect((await upload(started, MEMBER, FULL)).status).toBe(200);
  });

  it('leaves the files of everyone else', async () => {
    const started = await start();
    const fileId = await uploaded(started, MEMBER, PNG);
    started.h.model.script(text('A picture.'));

    expect(outcome(await unloadAll(started, EXEC))).toEqual(UNLOADED);

    expect(answerOf(await send(started, MEMBER, 'what is this?', [fileId]))).toBe('A picture.');
  });

  it('answers 400 when there is an id that is not text, and the files stay', async () => {
    const started = await start();
    const { h, port } = started;
    const fileId = await uploaded(started, MEMBER, PNG);
    h.model.script(text('A picture.'));

    expect(outcome(await post(port, 'unload', { initData: signed(h, MEMBER), fileId: null }))).toEqual([400, { state: 'bad_request' }]);

    expect(answerOf(await send(started, MEMBER, 'what is this?', [fileId]))).toBe('A picture.');
  });
});

describe('giving up the files of a question that is being answered', () => {
  it.each([
    ['by their id', true],
    ['without an id', false],
  ])('%s leaves them to that question, and they do not wait again when it fails', async (_name, named) => {
    const started = await start();
    const { h, port } = started;
    const fileId = await uploaded(started, EXEC, PNG);
    h.model.script(async () => {
      await post(port, 'unload', { initData: signed(h, EXEC), ...(named ? { fileId } : {}) });
      throw new Error('model down');
    });

    const res = await send(started, EXEC, 'what is this?', [fileId]);

    expect(filesSeen(started)).toEqual([['image/png', PNG]]);
    expect(JSON.parse(res.body)).toMatchObject({ question: { id: expect.any(Number) as number } });
    expect(JSON.parse(res.body)).not.toHaveProperty('filesKept');
    expect(outcome(await send(started, EXEC, 'what is this?', [fileId], 'client-0002'))).toEqual(GONE);
  });
});

describe('asking about files', () => {
  it('answers two sends that name the same file at once, and counts its room until the second ends', async () => {
    const started = await start();
    const { h, port } = started;
    const fileId = await uploaded(started, EXEC, FULL);
    let second: Promise<Raw> | undefined;
    let during: boolean | undefined;
    h.model.script(
      async () => {
        second = send(started, EXEC, 'how long is it?', [fileId], 'client-0002');
        // A whole later request: by its answer the second send has taken the file.
        await post(port, 'history', { initData: signed(h, EXEC) });
        return text('A plan.');
      },
      async () => {
        during = await roomTaken(started, EXEC);
        return text('One page.');
      },
    );

    expect(answerOf(await send(started, EXEC, 'what is this?', [fileId]))).toBe('A plan.');
    expect(answerOf(await second!)).toBe('One page.');

    expect(filesSeen(started, 1).map(([type, bytes]) => [type, bytes.equals(FULL)])).toEqual([['application/pdf', true]]);
    expect(during).toBe(true);
    expect(await roomTaken(started, EXEC)).toBe(false);
  });

  it('refuses a tool that writes without a card, and nothing is set', async () => {
    const started = await start();
    const { h } = started;
    const fileId = await uploaded(started, EXEC, PNG);
    h.model.script(tool('set_reminder', { text: 'Pay rent', due: new Date(h.now.value.getTime() + 60 * MINUTE).toISOString(), target: 'me' }), text('Not set.'), tool('list_reminders'), text('None.'));

    await send(started, EXEC, 'do what the picture says', [fileId]);
    await send(started, EXEC, 'which reminders do I have?', undefined, 'client-0002');

    expect(h.model.toolResults(1)).toMatchObject([{ is_error: true, content: JSON.stringify({ error: FILE_TURN_REFUSAL }) }]);
    expect(JSON.stringify(h.model.toolResults(3))).not.toContain('Pay rent');
  });

  it('hands the assistant the exact bytes in the order the send names them', async () => {
    const started = await start();
    const report = pdf(2);
    const ids = [];
    for (const bytes of [PNG, report, JPEG, GIF, WEBP]) ids.push(await uploaded(started, MEMBER, bytes));
    started.h.model.script(text('Five files.'));

    const res = await send(started, MEMBER, 'compare', ids.reverse());

    expect(answerOf(res)).toBe('Five files.');
    expect(filesSeen(started)).toEqual([
      ['image/webp', WEBP],
      ['image/gif', GIF],
      ['image/jpeg', JPEG],
      ['application/pdf', report],
      ['image/png', PNG],
    ]);
  });

  const cell = (value: string): string => `<c t="inlineStr"><is><t>${value}</t></is></c>`;

  it.each<[string, Buffer, string, string]>([
    ['members.xlsx', xlsx({ sheets: [{ name: 'Members', rows: `<row>${cell('Name')}${cell('City')}</row><row>${cell('Anna')}${cell('Bonn')}</row>` }] }), 'XLSX', '## Sheet: Members (2 rows)\nName,City\nAnna,Bonn'],
    ['members.csv', Buffer.from('Name,City\nAnna,Bonn\n'), 'CSV', 'Name,City\nAnna,Bonn'],
    ['plan.docx', docx({ body: paragraph('Spring day in Bonn') }), 'DOCX', 'Spring day in Bonn'],
  ])('hands the assistant the text of %s', async (name, bytes, format, content) => {
    const started = await start();
    const res = await upload(started, MEMBER, bytes, name);
    const { fileId, ...rest } = JSON.parse(res.body) as { fileId: string };
    expect(rest).toEqual({ kind: 'text', name, bytes: bytes.length, format });
    started.h.model.script(text('Anna lives in Bonn.'));

    expect(answerOf(await send(started, MEMBER, 'Who lives in Bonn?', [fileId]))).toBe('Anna lives in Bonn.');

    expect(textsSeen(started)).toEqual([[`${name} (${format})`, content]]);
  });

  /** `count` lines of ten characters each, the line end included. */
  const lines = (letter: string, count: number): Buffer => Buffer.from(`${letter.repeat(9)}\n`.repeat(count));

  it('cuts the later of two long files to what is left of 100,000 characters and tells the model', async () => {
    const started = await start();
    const files = [await uploaded(started, MEMBER, lines('a', 6000), 'a.txt'), await uploaded(started, MEMBER, lines('b', 6000), 'b.txt')];
    started.h.model.script(text('Noted.'));

    await send(started, MEMBER, 'Compare them', files);

    expect(textsSeen(started).map(([title, content]) => [title, content.length])).toEqual([['a.txt (TXT)', 59_999], ['b.txt (TXT)', 39_999]]);
    expect(promptOf(started)).toContain('Only the first part of attached file 2 (TXT) was read');
    expect(promptOf(started)).not.toContain('Only the first part of attached file 1');
  });

  it('tells the model of a file left out because the ones before it took all 100,000 characters', async () => {
    const started = await start();
    const files = [await uploaded(started, MEMBER, Buffer.concat([lines('a', 9999), Buffer.from('a'.repeat(10))]), 'a.txt'), await uploaded(started, MEMBER, lines('b', 2), 'b.txt')];
    started.h.model.script(text('Noted.'));

    await send(started, MEMBER, 'Compare them', files);

    expect(textsSeen(started).map(([title, content]) => [title, content.length])).toEqual([['a.txt (TXT)', 100_000]]);
    expect(promptOf(started)).toContain('1 file was left out of this request');
  });

  it('stores a file read into text as its name only', async () => {
    const started = await start();
    const fileId = await uploaded(started, MEMBER, Buffer.from('Anna,Bonn'), 'members.csv');
    started.h.model.script(text('A list.'));

    await send(started, MEMBER, 'What is it?', [fileId]);

    expect(await questions(started, MEMBER)).toEqual(['[file: members.csv]\nWhat is it?']);
  });

  it('asks "What is this?" for files without text and stores only their placeholders', async () => {
    const started = await start();
    const fileId = await uploaded(started, MEMBER, pdf(1), 'plan.pdf');
    started.h.model.script(text('A plan.'));

    await send(started, MEMBER, '  ', [fileId]);

    expect(promptOf(started)).toContain('What is this?');
    expect(await questions(started, MEMBER)).toEqual(['[PDF: plan.pdf]']);
  });

  it('shows the kind and name of each file in front of the text in history', async () => {
    const started = await start();
    const ids = [await uploaded(started, MEMBER, PNG, ''), await uploaded(started, MEMBER, JPEG, 'team.jpg'), await uploaded(started, MEMBER, pdf(1), 'plan\u202e.pdf')];
    started.h.model.script(text('Three files.'));

    await send(started, MEMBER, 'compare these', ids);

    expect(await questions(started, MEMBER)).toEqual(['[photo]\n[image: team.jpg]\n[PDF: plan .pdf]\ncompare these']);
  });

  it('tells the model that it sees one frame of a GIF', async () => {
    const started = await start();
    const fileId = await uploaded(started, EXEC, GIF);
    started.h.model.script(text('A cat.'));

    await send(started, EXEC, 'what happens here?', [fileId]);

    expect(promptOf(started)).toContain('The attached image is one still frame of it');
  });

  it('refuses PDFs that together have more than 30 pages, and neither stores nor counts the question', async () => {
    const started = await start();
    const { h } = started;
    const [first, second, third] = [await uploaded(started, MEMBER, pdf(20)), await uploaded(started, MEMBER, pdf(11)), await uploaded(started, MEMBER, pdf(10))];

    expect(outcome(await send(started, MEMBER, 'compare', [first, second]))).toEqual([422, { state: 'file_refused', reason: 'pages', limit: 30, pages: 31 }]);
    expect(await questions(started, MEMBER)).toEqual([]);
    h.model.script(text('Same.'), text('Two.'));
    expect(answerOf(await send(started, MEMBER, 'compare', [first, third]))).toBe('Same.');
    expect(answerOf(await send(started, MEMBER, 'next', undefined, 'client-0002'))).toBe('Two.');
  });

  it('refuses a PDF of unknown length when an exec who uploaded it is a member by the time of the question', async () => {
    const started = await start();
    const { h } = started;
    const fileId = await uploaded(started, EXEC, HIDDEN_PAGES);
    h.tg.setStatus(MEMBERS, EXEC, 'member');
    h.revoke(TG.bek);

    expect(outcome(await send(started, EXEC, 'read it', [fileId]))).toEqual([422, { state: 'file_refused', reason: 'pages_unknown' }]);
    expect(h.model.requests).toHaveLength(0);
  });

  it.each([
    ['the same file twice', ['a', 'a'], {}],
    ['six files', ['a', 'b', 'c', 'd', 'e', 'f'], {}],
    ['a file id that is not text', [7], {}],
    ['files that are not a list', 'a', {}],
    ['files with a follow-up to an answer page', ['a'], { pageId: 'A'.repeat(22) }],
  ])('answers 400 for %s', async (_name, files, more) => {
    expect(outcome(await send(await start(), MEMBER, 'what is this?', files, 'client-0001', more))).toEqual([400, { state: 'bad_request' }]);
  });

  it('answers 400 for no text and no files', async () => {
    expect(outcome(await send(await start(), MEMBER, ' ', []))).toEqual([400, { state: 'bad_request' }]);
  });
});

describe('after the answer', () => {
  it('drops the files once the question is answered', async () => {
    const started = await start();
    const fileId = await uploaded(started, EXEC, PNG);
    started.h.model.script(text('A picture.'));
    await send(started, EXEC, 'what is this?', [fileId]);

    expect(outcome(await send(started, EXEC, 'and this?', [fileId], 'client-0002'))).toEqual(GONE);
  });

  it('keeps the files of a turn that failed for the next try', async () => {
    const started = await start();
    const { h } = started;
    const fileId = await uploaded(started, EXEC, PNG);
    h.failStore('allocateChatMessageId');
    expect((await send(started, EXEC, 'what is this?', [fileId])).status).toBe(500);
    h.model.script(text('A picture.'));

    expect(answerOf(await send(started, EXEC, 'what is this?', [fileId]))).toBe('A picture.');
    expect(filesSeen(started)).toEqual([['image/png', PNG]]);
  });

  it('keeps the files, and says so, when the model call failed and a fixed line is the answer', async () => {
    const started = await start();
    const { h } = started;
    const fileId = await uploaded(started, EXEC, PNG);
    h.model.script(new Error('model down'));

    expect(JSON.parse((await send(started, EXEC, 'what is this?', [fileId])).body)).toMatchObject({ filesKept: true });
    h.model.script(text('A picture.'));
    expect(answerOf(await send(started, EXEC, 'what is this?', [fileId], 'client-0002'))).toBe('A picture.');
  });

  it('does not say that the files are kept when their ten minutes ended during the turn', async () => {
    const started = await start();
    const { h } = started;
    const fileId = await uploaded(started, EXEC, PNG);
    h.model.script(() => {
      h.now.value = new Date(h.now.value.getTime() + 10 * MINUTE);
      throw new Error('model down');
    });

    const res = await send(started, EXEC, 'what is this?', [fileId]);

    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).not.toHaveProperty('filesKept');
    expect(outcome(await send(started, EXEC, 'what is this?', [fileId], 'client-0002'))).toEqual(GONE);
  });

  it('says in a replay that the files are kept only while they are', async () => {
    const started = await start();
    const { h, port } = started;
    const fileId = await uploaded(started, EXEC, PNG);
    h.model.script(new Error('model down'));
    await send(started, EXEC, 'what is this?', [fileId]);

    expect(JSON.parse((await send(started, EXEC, 'what is this?', [fileId])).body)).toMatchObject({ filesKept: true });
    await post(port, 'unload', { initData: signed(h, EXEC), fileId });
    expect(JSON.parse((await send(started, EXEC, 'what is this?', [fileId])).body)).not.toHaveProperty('filesKept');
  });

  it('keeps the files of a member over the daily limit', async () => {
    const started = await start();
    const { h } = started;
    h.model.script(text('One.'), text('Two.'), text('A picture.'));
    await send(started, MEMBER, 'first', undefined, 'client-0002');
    await send(started, MEMBER, 'second', undefined, 'client-0003');
    // Five minutes before midnight in Berlin.
    h.now.value = new Date(`${h.now.value.toISOString().slice(0, 10)}T22:55:00.000Z`);
    const fileId = await uploaded(started, MEMBER, PNG);

    const capped = outcome(await send(started, MEMBER, 'what is this?', [fileId], 'client-0004'));
    h.now.value = new Date(h.now.value.getTime() + 6 * MINUTE);

    expect(capped).toEqual([200, { answer: null, notice: 'limit' }]);
    expect(answerOf(await send(started, MEMBER, 'what is this?', [fileId], 'client-0005'))).toBe('A picture.');
  });

  it('replays the first answer for the same client id although the files are gone', async () => {
    const started = await start();
    const fileId = await uploaded(started, EXEC, PNG);
    started.h.model.script(text('A picture.'));
    const first = await send(started, EXEC, 'what is this?', [fileId]);

    const again = await send(started, EXEC, 'what is this?', [fileId]);

    expect(outcome(again)).toEqual([200, JSON.parse(first.body)]);
    expect(started.h.model.requests).toHaveLength(1);
  });
});

describe('the upload on the wire', () => {
  it.each(['', '?x=1'])('lets an upload to the path with "%s" take longer than the 15 seconds any other request has', async (query) => {
    const started = await start();
    const { port } = started;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const slow = connect(port, '127.0.0.1');
    const other = connect(port, '127.0.0.1');
    let answer = '';
    slow.on('data', (chunk) => (answer += chunk.toString('latin1')));
    const dropped = new Promise<string>((resolve) => other.once('close', () => resolve('dropped')));
    slow.on('error', () => undefined);
    other.on('error', () => undefined);
    slow.write(uploadHead(started, MEMBER, PNG.length, query) + PNG.subarray(0, 10).toString('latin1'), 'latin1');
    other.write('POST /api/chat/history HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ncontent-length: 50\r\n\r\n{');
    // One more whole request on the same loop: by its answer the two above have reached the server.
    await upload(started, MEMBER, Buffer.alloc(0));

    vi.advanceTimersByTime(15_000);

    expect(await dropped).toBe('dropped');
    slow.write(PNG.subarray(10));
    await vi.waitFor(() => expect(answer).toContain('"kind":"image"'));
    slow.destroy();
  });

  it('ends an upload after five minutes, not a moment before, and frees its room at once', async () => {
    const started = await start();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const slow = await arriving(started, MEMBER);
    const ended = new Promise<string>((resolve) => slow.once('close', () => resolve('ended')));

    vi.advanceTimersByTime(5 * MINUTE - 1);
    expect(await roomTaken(started, MEMBER)).toBe(true);
    vi.advanceTimersByTime(1);

    expect(await ended).toBe('ended');
    expect((await upload(started, MEMBER, FULL)).status).toBe(200);
  });

  it('frees the memory of a refused file while the rest of it is still arriving', async () => {
    const started = await start();
    const held = (): number => {
      collectGarbage();
      return process.memoryUsage().arrayBuffers;
    };
    const before = held();
    const socket = connect(started.port, '127.0.0.1', () => socket.write(`${uploadHead(started, MEMBER, 20 * MB)}${PNG.toString('latin1')}`, 'latin1'));
    let answer = '';
    socket.on('data', (chunk) => (answer += chunk.toString('latin1')));

    await vi.waitFor(() => expect(answer).toContain('"reason":"size"'));

    await vi.waitFor(() => expect(held() - before).toBeLessThan(10 * MB));
    expect(socket.closed).toBe(false);
    socket.destroy();
  });

  it('logs the kind, format, bytes, characters and pages and never the name, the id or the sign-in', async () => {
    const started = await start();
    const { h } = started;
    const fileId = await uploaded(started, MEMBER, pdf(2), 'salaries.pdf');
    h.model.script(text('A plan.'));
    await send(started, MEMBER, 'read it', [fileId]);
    const pageId = await uploaded(started, MEMBER, Buffer.from('<p>Anna</p>'), 'salaries.html');
    await upload(started, MEMBER, Buffer.from('x'), 'salaries.avif');
    await upload(started, MEMBER, Buffer.from('x'), 'salaries.pem');

    const lines = h.logs.join('');
    expect(lines).toContain('"action":"upload"');
    expect(lines).toContain('"kind":"pdf","bytes":51,"pages":2,"status":200');
    expect(lines).toContain('"kind":"text","bytes":11,"format":"HTML","characters":4,"status":200');
    expect(lines).toContain('"state":"file_refused","reason":"type","bytes":1,"status":422');
    expect(lines).toContain('"state":"file_refused","reason":"secret","status":422');
    expect(lines).not.toContain('salaries');
    expect(lines).not.toContain(fileId);
    expect(lines).not.toContain(pageId);
    expect(lines).not.toContain('auth_date');
  });
});
