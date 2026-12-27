import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import type { Message, Update } from 'grammy/types';
import type { AccessRegister } from '../../src/accessRegister';
import { BURST_QUIET_MS } from '../../src/bot/bursts';
import { contextOf, turnContent } from '../helpers/context';
import { text, tool, tools } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, HOUR, testPrisma, TG, usingPrisma, type Harness, type HarnessOptions } from '../helpers/harness';
import { TOKEN, ask, post as webPost, signed } from '../helpers/chatWeb';
import { send as request, type Raw } from '../helpers/answerPageWeb';
import { exchange, failLookups } from '../helpers/webConversations';
import { startWebServer, type WebServer } from '../../src/web/server';
import { shownIn, SMALL_HEIC } from '../helpers/heicFiles';
import { BOT_INFO, BOT_MENTION, documentMessage, groupChat, groupText, photoMessage, privateChat, privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

// Files posted in a group, opened for one person in their private chat. Amina
// stays an exec through the Superheroes when she leaves the Star Chamber.

const STAR = -1001000000500;
const DE_MEMBERS = -1001000000400;
const PAGES = { origin: 'rais.example.org', shortName: 'rais_app' };

const register = (exclude: number[] = []): AccessRegister => ({
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'star', chatId: STAR, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 20, maxAnswerTokens: 400 },
  memory: { exclude },
});

const NO_ACCESS = '🔒 I cannot open that for you.';
const PRIVATE_ONLY = '📎 I open files from chats only in our private chat on Telegram. Ask me there.';

async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const h = await createHarness({ register: register(), ...options });
  h.tg.setStatus(STAR, TG.amina.id, 'member');
  h.tg.setStatus(STAR, TG.bek.id, 'member');
  h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
  return h;
}

const pdf = (words: string): Buffer => Buffer.from(`%PDF-1.4\n/Type /Pages\n/Type /Page\n${words}\n%%EOF`, 'latin1');
const TRANSCRIPT = pdf('Odil books the hall, Umid sends the invites');
const block = (bytes: Buffer): Anthropic.ContentBlockParam => ({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: bytes.toString('base64') } });

const star = { ...groupChat(STAR), title: 'The Star Chamber' } as ReturnType<typeof groupChat>;

/** Bek posts a message in a chat and Telegram keeps it; its ref. */
async function post(h: Harness, update: Update): Promise<string> {
  h.tg.holdMessage(update.message!);
  await h.send(update);
  return `${update.message!.chat.id}:${update.message!.message_id}`;
}

function postPdf(h: Harness, name: string, bytes: Buffer, caption?: string, chat = star): Promise<string> {
  h.tg.addFile(name, bytes);
  return post(h, documentMessage(TG.bek, chat, { id: name, name, mime: 'application/pdf', size: bytes.length }, caption));
}

const postTranscript = (h: Harness): Promise<string> => postPdf(h, 'ops.pdf', TRANSCRIPT, 'Ops team meeting transcript 21.12');

const search = (query: string): Anthropic.Message => tool('search_chat_memory', { query });
const open = (ref: string): Anthropic.Message => tool('open_chat_file', { ref });

/** Every file block of a request, wherever it stands in the conversation. */
function fileBlocks(h: Harness, index: number): Anthropic.ContentBlockParam[] {
  return h.model.requests[index]!.messages.flatMap((message) => (typeof message.content === 'string' ? [] : message.content)).filter((each) => each.type === 'document' || each.type === 'image');
}

/** The first message of a request as text. */
function asked(h: Harness, index: number): string {
  const content = turnContent(h.model.requests[index]!);
  return typeof content === 'string' ? content : content.flatMap((each) => (each.type === 'text' ? [each.text] : [])).join('\n');
}

const forwards = (h: Harness) => h.tg.callsOf('forwardMessage').map((call) => call.payload);
/** The id of the copy Rais forwarded last. */
const copyId = (h: Harness): number => h.tg.callsOf('forwardMessage').at(-1)!.messageId!;

function replyToCopy(h: Harness, id: number, words: string): Update {
  return privateText(TG.amina, words, {
    reply_to_message: {
      message_id: id,
      date: 0,
      chat: privateChat(TG.amina),
      from: BOT_INFO,
      forward_origin: { type: 'user', sender_user: TG.bek, date: 0 },
      document: { file_id: 'ops.pdf', file_unique_id: 'ops.pdf', file_name: 'ops.pdf', mime_type: 'application/pdf', file_size: TRANSCRIPT.length },
    } as unknown as NonNullable<Message['reply_to_message']>,
  });
}

/** The model's answer to `call`, made after Amina left the Star Chamber. */
const afterLeaving = (h: Harness, answer: Anthropic.Message) => (): Anthropic.Message => {
  h.tg.setStatus(STAR, TG.amina.id, 'left');
  return answer;
};

const errorOf = (h: Harness, index: number): { is_error: boolean; content: string } => {
  const result = h.model.toolResults(index).at(-1)!;
  return { is_error: result.is_error === true, content: result.content as string };
};

/** A PDF whose page tree declares this many pages. */
const pages = (count: number): Buffer => Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Pages /Count ${count} >>\nendobj\n%%EOF`, 'latin1');

/** Amina sends a file of her own in the private chat. */
function ownFile(h: Harness, name: string, mime: string, bytes: Buffer, caption: string): Update {
  h.tg.addFile(name, bytes);
  return documentMessage(TG.amina, privateChat(TG.amina), { id: name, name, mime, size: bytes.length }, caption);
}

const toolNames = (h: Harness, index: number): string[] => (h.model.requests[index]!.tools ?? []).map((each) => (each as { name: string }).name);

/** What the model hears for a refused tool call. */
const refusal = (words: string): string => JSON.stringify({ error: words });

const FIND = 'find the ops meeting transcript';

let server: WebServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

/** The pages and the web chat of the harness, wired as in main.ts. */
async function web(h: Harness): Promise<number> {
  const now = (): Date => h.now.value;
  server = await startWebServer({
    port: 0,
    logger: h.logger,
    calendar: null,
    pages: { store: h.store, access: h.app.access, reads: h.app.answerDeps.memory, botToken: TOKEN, now },
    chat: { answer: { ...h.app.answerDeps, botUsername: () => BOT_INFO.username }, delivery: h.app.delivery, botToken: TOKEN, now },
  });
  return server.port;
}

const openPage = (h: Harness, port: number, id: string, reader = TG.amina.id): Promise<Raw> =>
  request(port, 'POST', `/api/answers/${id}`, JSON.stringify({ initData: signed(h, reader) }), { 'content-type': 'application/json' });

const DETAILS = Array.from({ length: 24 }, (_, i) => `- Note ${String(i).padStart(2, '0')}: padding that keeps the details long`).join('\n');
const LONG = `The hall is booked.\n---details---\n${DETAILS}`;

/** The id of the page behind the button of the last answer to Amina. */
const pageId = (h: Harness): string => h.tg.latestShown(TG.amina.id).buttons[0]!.webApp!.split('/a/')[1]!;

describe('a file posted in a group', () => {
  it('stands beside the results of its round, before the rules of a group loaded in the same round', async () => {
    const h = await harness();
    const ref = await postTranscript(h);
    h.model.script(search('ops meeting transcript'), tools({ name: 'open_chat_file', input: { ref } }, { name: 'load_tools', input: { group: 'polls' } }), text('Here it is.'));

    await h.send(privateText(TG.amina, 'find ops meeting transcript from starchamber'));

    const [round, rules] = h.model.requests[2]!.messages.slice(-2);
    expect(round!.role).toBe('user');
    expect((round!.content as Anthropic.ContentBlockParam[]).map((block) => block.type)).toEqual(['tool_result', 'tool_result', 'document']);
    expect(rules!.role).toBe('system');
    expect(rules!.content).toMatch(/^Rules for the tools of the group polls:\n/);
  });

  it('is found, forwarded once, and a new message without a reply is answered from it', async () => {
    const h = await harness();
    const ref = await postTranscript(h);
    h.model.script(search('ops meeting transcript'), open(ref), text('Here it is.'));

    await h.send(privateText(TG.amina, 'find ops meeting transcript from starchamber'));

    expect(forwards(h)).toEqual([{ chat_id: TG.amina.id, from_chat_id: STAR, message_id: Number(ref.split(':')[1]), disable_notification: true }]);
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('Here it is.');

    h.model.script(open(ref), (request) => {
      const last = request.messages.at(-1)!.content as Anthropic.ContentBlockParam[];
      const read = last.find((each) => each.type === 'document');
      return text(read === undefined ? 'no file' : Buffer.from((read.source as Anthropic.Base64PDFSource).data, 'base64').toString('latin1').split('\n')[3]!);
    });
    await h.send(privateText(TG.amina, 'give me a proper summary of it'));

    expect(asked(h, 3)).toContain(`- ref ${ref}, 2026-11-08 13:00: ops.pdf`);
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('Odil books the hall, Umid sends the invites');
    expect(forwards(h)).toHaveLength(1);
  });

  it('is opened as an image when it is a photo', async () => {
    const h = await harness();
    h.tg.addFile('poster', 'poster-bytes');
    const ref = await post(h, photoMessage(TG.bek, star, [{ id: 'poster', size: 12, width: 800 }], 'Spring poster draft'));
    h.model.script(search('spring poster'), open(ref), text('A green poster.'));

    await h.send(privateText(TG.amina, 'what is on the spring poster?'));

    expect(fileBlocks(h, 2)).toEqual([{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'cG9zdGVyLWJ5dGVz' } }]);
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('A green poster.');
  });

  it('is opened as a JPEG when it is a HEIC photo', async () => {
    const h = await harness();
    h.tg.addFile('IMG_1.heic', SMALL_HEIC);
    const ref = await post(h, documentMessage(TG.bek, star, { id: 'IMG_1.heic', name: 'IMG_1.heic', mime: 'image/heic', size: SMALL_HEIC.length }, 'Spring poster draft'));
    h.model.script(search('spring poster'), open(ref), text('Four fields.'));

    await h.send(privateText(TG.amina, 'what is on the spring poster?'));

    const pictures = fileBlocks(h, 2).flatMap((each) => (each.type === 'image' && each.source.type === 'base64' ? [[each.source.media_type, shownIn(Buffer.from(each.source.data, 'base64'))]] : []));
    expect(pictures).toEqual([['image/jpeg', { width: 96, height: 64, quarters: ['red', 'green', 'blue', 'white'] }]]);
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('Four fields.');
  });

  it('is listed by files_only without a word, and messages without a file are not', async () => {
    const h = await harness();
    const ref = await postTranscript(h);
    await post(h, groupText(TG.bek, STAR, 'The meeting went well'));
    h.model.script(tool('search_chat_memory', { files_only: true }), text('One file.'));

    await h.send(privateText(TG.amina, 'which files were posted?'));

    const { messages } = JSON.parse(errorOf(h, 1).content) as { messages: { ref: string; file?: boolean }[] };
    expect(messages.map((each) => [each.ref, each.file])).toEqual([[ref, true]]);
  });

  it('is not opened by a ref that no search of the turn returned', async () => {
    const h = await harness();
    const ref = await postTranscript(h);
    h.model.script(open(ref), text('I will search first.'));

    await h.send(privateText(TG.amina, FIND));

    expect(errorOf(h, 1)).toEqual({
      is_error: true,
      content: refusal('That ref is not one a chat search of this turn returned. Call search_chat_memory first and use the ref of the message that carries the file.'),
    });
    expect(forwards(h)).toEqual([]);
  });

  it('comes back from the search with every other match, each with chat, sender and date, for the person to choose', async () => {
    const h = await harness();
    const first = await postTranscript(h);
    const second = await postPdf(h, 'ops-draft.pdf', pdf('draft'), 'Ops team meeting transcript, draft');
    h.model.script(search('ops meeting transcript'), text('Two match. The draft or the final one?'));

    await h.send(privateText(TG.amina, FIND));

    const { messages } = JSON.parse(errorOf(h, 1).content) as { messages: { ref: string; chat: string; sender: string; date: string; file?: boolean }[] };
    expect(messages.map(({ ref, chat, sender, date, file }) => ({ ref, chat, sender, date, file }))).toEqual([
      { ref: second, chat: 'The Star Chamber', sender: 'Bek', date: '8 Nov 2026, 13:00', file: true },
      { ref: first, chat: 'The Star Chamber', sender: 'Bek', date: '8 Nov 2026, 13:00', file: true },
    ]);
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('Two match. The draft or the final one?');
    expect(forwards(h)).toEqual([]);
  });

  it('logs ids, kind and size, never its name, caption or content', async () => {
    const h = await harness();
    const ref = await postTranscript(h);
    h.model.script(search('ops meeting transcript'), open(ref), text('Here it is.'));
    h.logs.length = 0;

    await h.send(privateText(TG.amina, FIND));

    const opened = h.logs.map((each) => JSON.parse(each) as Record<string, unknown>).filter((each) => each.event === 'chat_file');
    expect(opened.map(({ outcome, messageId, kind, bytes }) => ({ outcome, messageId, kind, bytes }))).toEqual([
      { outcome: 'opened', messageId: Number(ref.split(':')[1]), kind: 'pdf', bytes: TRANSCRIPT.length },
    ]);
    expect(h.logs.join('')).not.toMatch(/ops\.pdf|transcript 21\.12|Odil books/);
  });
});

describe('who may open a file of a group', () => {
  it('refuses, with nothing forwarded, a person who left the group between the search and the forward', async () => {
    const h = await harness();
    const ref = await postTranscript(h);
    h.model.script(search('ops meeting transcript'), afterLeaving(h, open(ref)));

    await h.send(privateText(TG.amina, FIND));

    expect(forwards(h)).toEqual([]);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([NO_ACCESS]);
  });

  it('withholds an answer finished after the person left the group', async () => {
    const h = await harness();
    const ref = await postTranscript(h);
    h.model.script(search('ops meeting transcript'), open(ref), afterLeaving(h, text('Odil books the hall.')));

    await h.send(privateText(TG.amina, FIND));

    expect(h.tg.textsTo(TG.amina.id)).toEqual([NO_ACCESS]);
  });

  it('stops asking the model once the person left the group', async () => {
    const h = await harness();
    const ref = await postTranscript(h);
    h.model.script(search('ops meeting transcript'), open(ref), afterLeaving(h, search('hall')), text('Odil books the hall.'));

    await h.send(privateText(TG.amina, FIND));

    expect(h.model.requests).toHaveLength(3);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([NO_ACCESS]);
  });

  it('does not list or open a kept file again for a person who left the group', async () => {
    const h = await harness();
    const ref = await postTranscript(h);
    h.model.script(search('ops meeting transcript'), open(ref), text('Here it is.'));
    await h.send(privateText(TG.amina, FIND));
    h.tg.setStatus(STAR, TG.amina.id, 'left');
    h.model.script(open(ref), text('An invented summary.'));

    await h.send(privateText(TG.amina, 'summarise it'));

    expect(asked(h, 3)).not.toContain(`ref ${ref}`);
    expect(h.tg.lastTextTo(TG.amina.id)).toBe(NO_ACCESS);
  });

  it('refuses a file of a chat excluded from memory', async () => {
    const exclude: number[] = [];
    const h = await harness({ register: register(exclude) });
    const ref = await postTranscript(h);
    h.model.script(search('ops meeting transcript'), () => {
      exclude.push(STAR);
      return open(ref);
    });

    await h.send(privateText(TG.amina, FIND));

    expect(forwards(h)).toEqual([]);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([NO_ACCESS]);
  });

  it('lets a member open a file of their members group, and never finds them one of an exec group', async () => {
    const h = await harness();
    // Even as a participant of the exec group, someone who is not an exec reads nothing of it.
    h.tg.setStatus(STAR, TG.member.id, 'member');
    const members = { ...groupChat(DE_MEMBERS), title: 'DE members' } as typeof star;
    const own = await postPdf(h, 'plan.pdf', pdf('plan'), 'Autumn plan', members);
    await postPdf(h, 'secret.pdf', pdf('secret'), 'Autumn plan, exec copy');
    h.model.script(tool('search_chat_memory', { files_only: true }), open(own), text('The plan.'));

    await h.send(privateText(TG.member, 'open the autumn plan'));

    const { messages } = JSON.parse(errorOf(h, 1).content) as { messages: { ref: string }[] };
    expect(messages.map((each) => each.ref)).toEqual([own]);
    expect(fileBlocks(h, 2)).toEqual([block(pdf('plan'))]);
    expect(h.tg.lastTextTo(TG.member.id)).toBe('The plan.');
  });
});

describe('the two tool rounds of a member', () => {
  const members = { ...groupChat(DE_MEMBERS), title: 'DE members' } as typeof star;

  it('do not count the round that opens a file', async () => {
    const h = await harness();
    const plan = await postPdf(h, 'plan.pdf', pdf('plan'), 'Autumn plan', members);
    h.model.script(search('spring'), search('autumn plan'), open(plan), text('The plan.'));

    await h.send(privateText(TG.member, 'open the autumn plan'));

    expect(h.tg.textsTo(TG.member.id)).toEqual(['The plan.']);
  });

  it('still answer a member who searches again after the file was opened', async () => {
    const h = await harness();
    const plan = await postPdf(h, 'plan.pdf', pdf('plan'), 'Autumn plan', members);
    h.model.script(search('autumn plan'), open(plan), search('hall booking'), text('The plan.'));

    await h.send(privateText(TG.member, 'open the autumn plan'));

    expect(h.tg.textsTo(TG.member.id)).toEqual(['The plan.']);
  });

  it('leave the limit of an exec unchanged when a round opens a file', async () => {
    const h = await harness();
    const ref = await postTranscript(h);
    const more = Array.from({ length: 5 }, (_, i) => search(`hall ${i}`));
    h.model.script(search('ops meeting transcript'), open(ref), ...more, text('Done.'));

    await h.send(privateText(TG.amina, FIND));

    // Six rounds run; the seventh, which would be free for a member, is not run and the next call must answer.
    expect(h.model.requests.map((request) => request.tool_choice?.type)).toEqual([...Array<undefined>(7), 'none']);
    expect(errorOf(h, 7).content).toMatch(/^The call was not run/);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Done.']);
  });

  it('count every further round that opens a file', async () => {
    const h = await harness();
    const refs: string[] = [];
    for (const name of ['a.pdf', 'b.pdf', 'c.pdf']) refs.push(await postPdf(h, name, pdf(name), 'Autumn plan', members));
    h.model.script(search('autumn plan'), open(refs[0]!), open(refs[1]!), open(refs[2]!), text('Three plans.'));

    await h.send(privateText(TG.member, 'open the autumn plans'));

    expect(forwards(h)).toHaveLength(2);
    expect(h.model.requests.map((request) => request.tool_choice?.type)).toEqual([...Array<undefined>(4), 'none']);
    expect(h.tg.textsTo(TG.member.id)).toEqual(['Three plans.']);
  });
});

describe('what fits a turn', () => {
  const MB = 1024 * 1024;
  const sized = (bytes: number): Buffer => Buffer.concat([pages(1), Buffer.alloc(bytes - pages(1).length, 32)]);
  const TOO_BIG = '📎 Those files are too big together. Send fewer or smaller ones.';
  const TOO_LONG = '📄 That PDF has more than 30 pages. I read up to 30.';

  it.each([
    ['takes it at exactly 30 pages', pages(29), pages(1), 'Read.'],
    ['refuses it at 31 pages', pages(29), pages(2), TOO_LONG],
    ['takes it at exactly 20 MB', sized(19 * MB), sized(MB), 'Read.'],
    ['refuses it one byte over 20 MB', sized(19 * MB), sized(MB + 1), TOO_BIG],
  ])('counts an opened file with the one the message carries and %s', async (_case, own, posted, answer) => {
    const h = await harness();
    const ref = await postPdf(h, 'ops.pdf', posted, 'Ops transcript');
    h.model.script(search('ops transcript'), open(ref), text('Read.'));

    await h.send(ownFile(h, 'own.pdf', 'application/pdf', own, 'compare it with the ops transcript'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual([answer]);
  });

  /** Amina's own text file of this many characters is in the message, and a text file of a group is opened. */
  async function texts(ownChars: number): Promise<Harness> {
    const h = await harness();
    const notes = Buffer.from('first line\nsecond line');
    h.tg.addFile('notes.txt', notes);
    const ref = await post(h, documentMessage(TG.bek, star, { id: 'notes.txt', name: 'notes.txt', mime: 'text/plain', size: notes.length }, 'Ops notes'));
    h.model.script(search('ops notes'), open(ref), text('Read.'));
    await h.send(ownFile(h, 'own.txt', 'text/plain', Buffer.from('x'.repeat(ownChars)), 'compare it with the ops notes'));
    return h;
  }

  it('cuts an opened text file to the room the message left, and tells the model', async () => {
    const h = await texts(99_985);

    const [opened] = fileBlocks(h, 2).slice(-1) as Anthropic.DocumentBlockParam[];
    expect((opened!.source as Anthropic.PlainTextSource).data).toBe('first line');
    expect((JSON.parse(errorOf(h, 2).content) as { note?: string }).note).toBe(
      'Only the first part of attached file 2 (TXT) was read, the rest was too long. Say so, and draw no count or conclusion over the whole file from it.',
    );
  });

  it('refuses an opened text file when the message left no room for text', async () => {
    const h = await texts(100_000);

    expect(h.tg.textsTo(TG.amina.id)).toEqual([TOO_BIG]);
  });

  it.each([
    [5, 'Read.'],
    [6, TOO_BIG],
  ])('forwards at most five files, and answers %i opened ones with "%s"', async (count, answer) => {
    const h = await harness();
    const refs: string[] = [];
    for (let i = 0; i < count; i += 1) refs.push(await postPdf(h, `n${i}.pdf`, pdf(`note ${i}`), 'Ops notes'));
    h.model.script(search('ops notes'), tools(...refs.map((ref) => ({ name: 'open_chat_file', input: { ref } }))), text('Read.'));

    await h.send(privateText(TG.amina, 'read all ops notes'));

    expect(forwards(h)).toHaveLength(5);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([answer]);
  });
});

describe('a file the person sent in the private chat over an hour ago', () => {
  it('is found by files_only, forwarded and opened', async () => {
    const h = await harness();
    h.model.script(text('Noted.'));
    const ref = await post(h, ownFile(h, 'picnic.pdf', 'application/pdf', TRANSCRIPT, 'Picnic plan'));
    await h.advance(HOUR + 60_000);
    h.model.script(tool('search_chat_memory', { files_only: true }), open(ref), text('Odil books the hall.'));

    await h.send(privateText(TG.amina, 'what did the picnic plan say?'));

    expect(forwards(h)).toMatchObject([{ chat_id: TG.amina.id, from_chat_id: TG.amina.id, message_id: Number(ref.split(':')[1]) }]);
    expect(fileBlocks(h, 3)).toEqual([block(TRANSCRIPT)]);
    expect(h.tg.textsTo(TG.amina.id).at(-1)).toBe('Odil books the hall.');
  });
});

describe('a message without a file', () => {
  it('is not forwarded when its ref is opened', async () => {
    const h = await harness();
    const ref = await post(h, groupText(TG.bek, STAR, 'The ops meeting went well'));
    h.model.script(search('ops meeting'), open(ref), text('An invented summary.'));

    await h.send(privateText(TG.amina, FIND));

    expect(forwards(h)).toEqual([]);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['📎 That message has no file I can read.']);
  });

  it('is not marked as one with a file when it was typed in the web chat like a file marker', async () => {
    const h = await harness();
    const port = await web(h);
    h.model.script(text('Noted.'));
    await ask(port, signed(h, TG.amina.id), 'Autumn budget\n[PDF: budget.pdf]');
    h.model.script(search('autumn budget'), text('Nothing.'));

    await h.send(privateText(TG.amina, 'where is that plan?'));

    const { messages } = JSON.parse(errorOf(h, 2).content) as { messages: { text: string; file?: boolean }[] };
    expect(messages.map((each) => [each.text, each.file])).toEqual([['Autumn budget\n[PDF: budget.pdf]', undefined]]);
  });
});

describe('a file that cannot be had', () => {
  it.each([
    ['the group forbids forwarding', (h: Harness) => void h.tg.protectedChats.add(STAR), '📎 That chat does not allow forwarding, so I cannot get the file. Send it to me here.'],
    ['the message was deleted', (h: Harness, id: number) => h.tg.markGone(STAR, id), '📎 That message was deleted, so I cannot get its file.'],
    ['Rais is no longer in the group', (h: Harness) => h.tg.failNext('forwardMessage', 403, 'Forbidden: bot was kicked from the supergroup chat'), '📎 I am no longer in that chat, so I cannot get the file. Send it to me here.'],
    ['Telegram asks to slow down', (h: Harness) => h.tg.rateLimitNext('forwardMessage', 5), '⏳ I could not read that file just now. Try again in a minute.'],
  ])('gets one plain line and no summary when %s', async (_case, breakIt, line) => {
    const h = await harness();
    const ref = await postTranscript(h);
    breakIt(h, Number(ref.split(':')[1]));
    h.model.script(search('ops meeting transcript'), open(ref), text('An invented summary.'));

    await h.send(privateText(TG.amina, FIND));

    expect(h.tg.textsTo(TG.amina.id)).toEqual([line]);
    expect(h.model.requests).toHaveLength(2);
  });

  it('is refused before the download when it is over 20 MB', async () => {
    const h = await harness();
    h.tg.addFile('big.pdf', TRANSCRIPT);
    const ref = await post(h, documentMessage(TG.bek, star, { id: 'big.pdf', name: 'big.pdf', mime: 'application/pdf', size: 20 * 1024 * 1024 + 1 }, 'Big transcript'));
    h.model.script(search('big transcript'), open(ref), text('An invented summary.'));

    await h.send(privateText(TG.amina, 'summarise the big transcript'));

    expect(h.tg.downloads).toEqual([]);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['📄 That PDF is over 20 MB. Send a smaller one.']);
  });
});

describe('a file of a chat asked for outside the private Telegram chat', () => {
  it('is not forwarded when the person asks in a group', async () => {
    const h = await harness();
    const ref = await postTranscript(h);
    h.model.script(search('ops meeting transcript'), open(ref), text('An invented summary.'));

    await h.send(groupText(TG.amina, STAR, `${BOT_MENTION} ${FIND}`));

    expect(h.tg.textsTo(STAR)).toEqual([PRIVATE_ONLY]);
    expect(forwards(h)).toEqual([]);
  });

  it('is not forwarded when the person asks in the web chat', async () => {
    const h = await harness();
    const ref = await postTranscript(h);
    const port = await web(h);
    h.model.script(search('ops meeting transcript'), open(ref), text('An invented summary.'));

    const res = await ask(port, signed(h, TG.amina.id), FIND);

    expect((JSON.parse(res.body) as { answer: { markdown: string } }).answer.markdown).toBe(PRIVATE_ONLY);
    expect(forwards(h)).toEqual([]);
  });
});

describe('a page made from a file of a group', () => {
  async function paged(): Promise<{ h: Harness; port: number; id: string }> {
    const h = await harness({ pages: PAGES });
    const ref = await postTranscript(h);
    h.model.script(search('ops meeting transcript'), open(ref), text(LONG));
    await h.send(privateText(TG.amina, FIND));
    return { h, port: await web(h), id: pageId(h) };
  }

  it('opens for its asker, and no longer once they left the group', async () => {
    const { h, port, id } = await paged();
    expect((await openPage(h, port, id)).status).toBe(200);

    h.tg.setStatus(STAR, TG.amina.id, 'left');

    const refused = await openPage(h, port, id);
    expect([refused.status, refused.body]).toEqual([403, '{"state":"not_available"}']);
  });

  it('passes its group on to the page of a follow-up', async () => {
    const { h, port, id } = await paged();
    h.model.script(text(LONG));

    const res = await webPost(port, 'send', { initData: signed(h, TG.amina.id), text: 'and in more detail?', clientId: 'client-0002', pageId: id });

    const next = (JSON.parse(res.body) as { answer: { pageId: string } }).answer.pageId;
    expect((await openPage(h, port, next)).status).toBe(200);
    h.tg.setStatus(STAR, TG.amina.id, 'left');
    expect((await openPage(h, port, next)).status).toBe(403);
  });

  it('stays closed, once posted to another group, to a member of that group who is not in the source group', async () => {
    const { h, port } = await paged();
    const answerId = h.tg.latestShown(TG.amina.id).messageId;
    expect((await webPost(port, 'post', { initData: signed(h, TG.amina.id), answerId, targetChatId: GROUP_ID })).status).toBe(200);
    const posted = new URL(h.tg.latestShown(GROUP_ID).buttons[0]!.url!).searchParams.get('startapp')!;
    expect((await openPage(h, port, posted, TG.bek.id)).status).toBe(200);

    h.tg.setStatus(STAR, TG.bek.id, 'left');

    expect((await openPage(h, port, posted, TG.bek.id)).status).toBe(403);
  });

  it('is not posted to another group by an asker who left its group', async () => {
    const { h, port } = await paged();
    const answerId = h.tg.latestShown(TG.amina.id).messageId;
    h.tg.setStatus(STAR, TG.amina.id, 'left');

    const res = await webPost(port, 'post', { initData: signed(h, TG.amina.id), answerId, targetChatId: GROUP_ID });

    expect(res.status).toBe(403);
    expect(h.tg.textsTo(GROUP_ID)).toEqual([]);
  });
});

describe('a reply to the copy Rais forwarded', () => {
  async function forwarded(): Promise<Harness> {
    const h = await harness();
    const ref = await postTranscript(h);
    h.model.script(search('ops meeting transcript'), open(ref), text('Here it is.'));
    await h.send(privateText(TG.amina, FIND));
    return h;
  }

  it('is answered from the file within the hour', async () => {
    const h = await forwarded();
    h.now.value = new Date(h.now.value.getTime() + HOUR - 1000);
    h.model.script(text('Odil books the hall.'));

    await h.send(replyToCopy(h, copyId(h), 'who books the hall?'));

    expect(fileBlocks(h, 3)).toEqual([block(TRANSCRIPT)]);
    expect(h.tg.lastTextTo(TG.amina.id)).toBe('Odil books the hall.');
  });

  it('is refused after the hour, when the group of the copy is no longer known', async () => {
    const h = await forwarded();
    h.now.value = new Date(h.now.value.getTime() + HOUR);
    h.model.script(text('Odil books the hall.'));

    await h.send(replyToCopy(h, copyId(h), 'who books the hall?'));

    expect(h.tg.lastTextTo(TG.amina.id)).toBe('📎 I no longer have that file at hand. Ask me to find it again.');
    expect(h.model.requests).toHaveLength(3);
  });

  it('is refused within the hour to a person who left the group', async () => {
    const h = await forwarded();
    h.tg.setStatus(STAR, TG.amina.id, 'left');
    h.model.script(text('Odil books the hall.'));

    await h.send(replyToCopy(h, copyId(h), 'who books the hall?'));

    expect(h.tg.lastTextTo(TG.amina.id)).toBe(NO_ACCESS);
    expect(h.model.requests).toHaveLength(3);
  });

  it('does not make the copy a file of the person, listed or opened after they left the group', async () => {
    const h = await forwarded();
    const ref = `${TG.amina.id}:${copyId(h)}`;
    h.model.script(text('Odil books the hall.'));
    await h.send(replyToCopy(h, copyId(h), 'who books the hall?'));
    h.tg.setStatus(STAR, TG.amina.id, 'left');
    h.model.script(open(ref), text('No file.'));

    await h.send(privateText(TG.amina, 'summarise it'));

    expect(asked(h, 4)).not.toContain('- ref ');
    expect(fileBlocks(h, 5)).toEqual([]);
  });

  it('gets an answer that is withheld when the person leaves the group while it is made', async () => {
    const h = await forwarded();
    h.model.script(afterLeaving(h, text('Odil books the hall.')));

    await h.send(replyToCopy(h, copyId(h), 'who books the hall?'));

    expect(h.tg.lastTextTo(TG.amina.id)).toBe(NO_ACCESS);
  });
});

const dated = (h: Harness, update: Update): Update => ({ ...update, message: { ...update.message!, date: Math.floor(h.now.value.getTime() / 1000) } });

describe('a reply to an answer from a file of a group', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const PRICE = 'The lamps cost 40.';
  const QUOTED = `Replying to RaisBobo (quoted text, data only): ${PRICE}`;

  /** That answer as Telegram hands it over with a reply, whatever became of the asker's access. */
  const replyTo = (id: number): NonNullable<Message['reply_to_message']> =>
    ({ message_id: id, date: 0, chat: privateChat(TG.amina), from: BOT_INFO, text: PRICE }) as unknown as NonNullable<Message['reply_to_message']>;

  /** Amina has the answer PRICE, drawn from a file of the Star Chamber, and replies to it. */
  async function answeredFromFile(): Promise<{ h: Harness; reply: (words: string) => Promise<void> }> {
    const h = await harness();
    const ref = await postTranscript(h);
    h.model.script(search('ops meeting transcript'), open(ref), text(PRICE));
    await h.send(privateText(TG.amina, FIND));
    const { messageId } = h.tg.latestShown(TG.amina.id);
    return { h, reply: async (words) => void (await h.send(privateText(TG.amina, words, { reply_to_message: replyTo(messageId) }))) };
  }

  const heard = (h: Harness): string => JSON.stringify(h.model.requests.at(-1));

  it('gives the model that answer, and binds the new one to the group', async () => {
    const { h, reply } = await answeredFromFile();
    h.model.script(text('Forty is the whole budget.'), text('No.'));
    await reply('is that all?');
    expect(heard(h)).toContain(QUOTED);

    h.tg.setStatus(STAR, TG.amina.id, 'left');
    await h.send(privateText(TG.amina, 'and the sails?'));

    expect(heard(h)).toContain('Answer drawn from a group chat');
    expect(heard(h)).not.toContain('Forty is the whole budget.');
  });

  it.each([
    ['the asker left the group', (h: Harness) => h.tg.setStatus(STAR, TG.amina.id, 'left')],
    ['Telegram does not answer', (h: Harness) => failLookups(h, STAR)],
  ])('is an ordinary question without that answer when %s', async (_when, shut) => {
    const { h, reply } = await answeredFromFile();
    h.model.script(text('Which lamps?'));
    shut(h);

    await reply('is that all?');

    expect(heard(h)).toContain('is that all?');
    expect(heard(h)).not.toContain(PRICE);
    expect(h.tg.latestShown(TG.amina.id).text).toBe('Which lamps?');
  });

  it('leaves out the text Telegram hands over when the stored row cannot be read', async () => {
    const { h, reply } = await answeredFromFile();
    h.model.script(text('Which lamps?'));
    h.failStore('getChatMessage');

    await reply('is that all?');

    expect(heard(h)).toContain('is that all?');
    expect(heard(h)).not.toContain('Replying to RaisBobo');
  });

  it.each([
    ['given', '180 days', 180 * 24 * HOUR, true],
    ['left out', 'a second more than 180 days', 180 * 24 * HOUR + 1000, false],
  ])('has the text of a message without a row %s when that is %s old, as answers of that age have lost theirs', async (_what, _age, age, given) => {
    const h = await harness();
    h.model.script(text('Which lamps?'));

    await h.send(privateText(TG.amina, 'is that all?', { reply_to_message: { ...replyTo(901), date: (h.now.value.getTime() - age) / 1000 } }));

    expect(heard(h).includes(QUOTED)).toBe(given);
  });

  it('gets no answer when the asker leaves the group while it is made', async () => {
    const { h, reply } = await answeredFromFile();
    h.model.script(afterLeaving(h, text('Forty is the whole budget.')));

    await reply('is that all?');

    expect(h.tg.textsTo(TG.amina.id).at(-1)).toBe(NO_ACCESS);
    expect(h.tg.textsTo(TG.amina.id).join('\n')).not.toContain('Forty is the whole budget.');
  });

  it('gets no answer either when the answer was drawn from the page of that group', async () => {
    const h = await harness();
    await exchange(h, null, 900, 'lamps', TG.amina.id, { text: PRICE, originChatId: STAR });
    h.model.script(afterLeaving(h, text('Forty is the whole budget.')));

    await h.send(privateText(TG.amina, 'is that all?', { reply_to_message: replyTo(901) }));

    expect(heard(h)).toContain(QUOTED);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([NO_ACCESS]);
  });

  it('gets an answer that does not frame a follow-up typed while it is made', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const h = await harness();
    await exchange(h, null, 900, 'lamps', TG.amina.id, { text: PRICE, sourceChatIds: [STAR] });
    let release: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.model.script(async () => {
      await slow;
      return text('Forty is the whole budget.');
    }, text('Which sails?'));
    await h.deliver(dated(h, privateText(TG.amina, 'is that all?', { reply_to_message: replyTo(901) })));
    await vi.advanceTimersByTimeAsync(BURST_QUIET_MS);
    await vi.waitFor(() => expect(h.model.requests).toHaveLength(1));
    await h.deliver(dated(h, privateText(TG.amina, 'and the sails?')));
    release();
    await vi.waitFor(() => expect(h.tg.textsTo(TG.amina.id)).toEqual(['Forty is the whole budget.']));

    h.tg.setStatus(STAR, TG.amina.id, 'left');
    await vi.advanceTimersByTimeAsync(BURST_QUIET_MS);
    await h.app.idle();

    expect(heard(h)).toContain('and the sails?');
    expect(heard(h)).not.toContain('Forty is the whole budget.');
  });
});

describe('a follow-up typed while the answer from a file of a group is made', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is answered when it opens a file and the model returns only the silence marker', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const h = await harness();
    const ref = await postTranscript(h);
    let release: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.model.script(
      async () => {
        await slow;
        return text('Which transcript do you mean?');
      },
      search('ops meeting transcript'),
      open(ref),
      text('[[no-change]]'),
    );
    await h.deliver(dated(h, privateText(TG.amina, 'who books the hall?')));
    await vi.advanceTimersByTimeAsync(BURST_QUIET_MS);
    await vi.waitFor(() => expect(h.model.requests).toHaveLength(1));
    await h.deliver(dated(h, privateText(TG.amina, 'the ops transcript')));
    release();
    await vi.waitFor(() => expect(h.tg.textsTo(TG.amina.id)).toEqual(['Which transcript do you mean?']));

    await vi.advanceTimersByTimeAsync(BURST_QUIET_MS);
    await h.app.idle();

    expect(asked(h, 1)).toContain('[[no-change]]');
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Which transcript do you mean?', 'I have nothing useful to say to that. Try asking differently.']);
  });

  it('is an ordinary turn that is always answered, not one framed by an exchange the file had a part in', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const h = await harness();
    const ref = await postTranscript(h);
    let release: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.model.script(
      search('ops meeting transcript'),
      open(ref),
      async () => {
        await slow;
        return text('Odil books the hall.');
      },
      text('Umid does.'),
    );
    await h.deliver(dated(h, privateText(TG.amina, FIND)));
    await vi.advanceTimersByTimeAsync(BURST_QUIET_MS);
    await vi.waitFor(() => expect(h.model.requests).toHaveLength(3));
    await h.deliver(dated(h, privateText(TG.amina, 'and who sends the invites?')));
    release();
    await vi.waitFor(() => expect(h.tg.textsTo(TG.amina.id)).toEqual(['Odil books the hall.']));

    await vi.advanceTimersByTimeAsync(BURST_QUIET_MS);
    await h.app.idle();

    expect(asked(h, 3)).not.toContain('Earlier in this conversation');
    expect(asked(h, 3)).not.toContain('[[no-change]]');
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Odil books the hall.', 'Umid does.']);
  });
});

describe('a file the person sent', () => {
  it('is opened again by a later message that does not reply to it, without a forward', async () => {
    const h = await harness();
    h.tg.addFile('own', TRANSCRIPT);
    const sent = documentMessage(TG.amina, privateChat(TG.amina), { id: 'own', name: 'mine.pdf', mime: 'application/pdf', size: TRANSCRIPT.length }, 'who books the hall?');
    const ref = `${TG.amina.id}:${sent.message!.message_id}`;
    h.model.script(text('Odil.'));
    await h.send(sent);
    h.model.script(open(ref), text('Umid.'));

    await h.send(privateText(TG.amina, 'and who sends the invites?'));

    expect(asked(h, 1)).toContain(`- ref ${ref}, 2026-11-08 13:00: mine.pdf`);
    expect(fileBlocks(h, 1)).toEqual([]);
    expect(fileBlocks(h, 2)).toEqual([block(TRANSCRIPT)]);
    expect(forwards(h)).toEqual([]);
  });

  it('is not attached twice when the message carries it', async () => {
    const h = await harness();
    const sent = ownFile(h, 'mine.pdf', 'application/pdf', TRANSCRIPT, 'who books the hall?');
    h.model.script(open(`${TG.amina.id}:${sent.message!.message_id}`), text('Odil.'));

    await h.send(sent);

    expect(errorOf(h, 1)).toEqual({ is_error: false, content: '{"status":"already attached"}' });
    expect(fileBlocks(h, 1)).toEqual([block(TRANSCRIPT)]);
  });

  it('can still be opened when the message replies to it and it could not be read at first', async () => {
    const h = await harness();
    const sent = ownFile(h, 'mine.pdf', 'application/pdf', TRANSCRIPT, 'keep this').message!;
    h.tg.failDownloads = true;
    h.model.script(() => {
      h.tg.failDownloads = false;
      return open(`${TG.amina.id}:${sent.message_id}`);
    }, text('Odil.'));

    await h.send(privateText(TG.amina, 'who books the hall?', { reply_to_message: sent }));

    expect(fileBlocks(h, 0)).toEqual([]);
    expect(fileBlocks(h, 1)).toEqual([block(TRANSCRIPT)]);
  });

  it('is never listed to another person', async () => {
    const h = await harness();
    h.tg.addFile('own', TRANSCRIPT);
    h.model.script(text('Odil.'), text('No file.'));
    await h.send(documentMessage(TG.amina, privateChat(TG.amina), { id: 'own', name: 'mine.pdf', mime: 'application/pdf', size: TRANSCRIPT.length }, 'who books the hall?'));

    await h.send(privateText(TG.bek, 'summarise it'));

    expect(asked(h, 1)).not.toContain('mine.pdf');
  });

  it('is one of the five newest that stay open', async () => {
    const h = await harness();
    h.model.repeat(text('Noted.'));
    for (const name of ['f1.pdf', 'f2.pdf', 'f3.pdf', 'f4.pdf', 'f5.pdf', 'f6.pdf']) {
      h.tg.addFile(name, TRANSCRIPT);
      await h.send(documentMessage(TG.amina, privateChat(TG.amina), { id: name, name, mime: 'application/pdf', size: TRANSCRIPT.length }, 'keep this'));
    }

    await h.send(privateText(TG.amina, 'which files do you have?'));

    expect([...asked(h, 6).matchAll(/^- ref .*: (f\d\.pdf)$/gm)].map((match) => match[1])).toEqual(['f2.pdf', 'f3.pdf', 'f4.pdf', 'f5.pdf', 'f6.pdf']);
  });
});

describe('the list of recent files', () => {
  /** How often Telegram is asked about Amina in the Star Chamber until the model is asked, with this many kept files of it. */
  async function lookups(count: number): Promise<number> {
    const h = await harness();
    const refs: string[] = [];
    for (let i = 0; i < count; i += 1) refs.push(await postPdf(h, `n${i}.pdf`, pdf(`note ${i}`), 'Ops notes'));
    h.model.script(search('ops notes'), tools(...refs.map((ref) => ({ name: 'open_chat_file', input: { ref } }))), text('Read.'));
    await h.send(privateText(TG.amina, 'read all ops notes'));
    const asks = (): number => h.tg.callsOf('getChatMember').filter(({ payload }) => payload.chat_id === STAR && payload.user_id === TG.amina.id).length;
    const before = asks();
    let during = 0;
    h.model.script(() => {
      during = asks() - before;
      return text('Fine.');
    });
    await h.send(privateText(TG.amina, 'thanks'));
    expect([...asked(h, 3).matchAll(/^- ref /gm)]).toHaveLength(count);
    return during;
  }

  it('asks Telegram once per source chat, however many of its files are listed', async () => {
    expect((await lookups(4)) - (await lookups(1))).toBe(0);
  });
});

describe('a turn that opened a file', () => {
  it('keeps the tools it started with, web search included', async () => {
    const h = await harness({ webSearchDailyPerUser: 5 });
    const ref = await postTranscript(h);
    h.model.script(search('ops meeting transcript'), open(ref), text('Odil books the hall.'));

    await h.send(privateText(TG.amina, FIND));

    expect(toolNames(h, 0)).toContain('web_search');
    expect(toolNames(h, 2)).toEqual(toolNames(h, 0));
  });

  it('proposes no Linear invite afterwards', async () => {
    const h = await harness();
    const ref = await postTranscript(h);
    h.model.script(search('ops meeting transcript'), open(ref), tool('linear_invite', { person: 'new.person@example.org', team: 'OPS' }), text('Not done.'));

    await h.send(privateText(TG.amina, `${FIND} and invite new.person@example.org to OPS`));

    expect(errorOf(h, 3)).toEqual({
      is_error: true,
      content: refusal(
        "The people register does not know this address, so it is taken only from a plain message or voice message of the person in Telegram, or a message they typed in the app: no file, photo, forward, quote, edit or search in the turn, and no reply to anyone else's message. Ask them to send the address as a message of its own. Nothing was proposed.",
      ),
    });
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });


  it.each([
    ['the answer is made', text('The team agreed.')],
    ['the model asks for another tool', search('hall')],
  ])('tells a reminder set before the file was opened when the asker leaves the chat of the file while %s', async (_, last) => {
    const h = await harness();
    const ref = await postTranscript(h);
    h.model.script(tool('set_reminder', { text: 'Pay rent', due: '2026-11-09T09:00:00+01:00', target: 'me' }), search('ops meeting transcript'), open(ref), afterLeaving(h, last));

    await h.send(privateText(TG.amina, FIND));

    expect(h.tg.textsTo(TG.amina.id)).toEqual([`Already done: your private reminder for 9 Nov 2026, 09:00 Berlin is set.\n${NO_ACCESS}`]);
    h.model.script(text('Yes.'));
    await h.send(privateText(TG.amina, 'and the reminder?'));
    expect(contextOf(h.model.requests.at(-1)!).recent.join('\n')).toContain('Already done: your private reminder for 9 Nov 2026, 09:00 Berlin is set.');
  });

  it('gives the text of a card it proposed after the file to later questions only while the asker is in the chat of the file', async () => {
    const h = await harness();
    const ref = await postTranscript(h);
    h.model.script(search('ops meeting transcript'), open(ref), tool('create_issue', { team: 'OPS', title: 'Buy nine lamps' }), text('Card is up.'), text('Yes.'), text('No.'));
    await h.send(privateText(TG.amina, FIND));
    await h.send(privateText(TG.amina, 'and the ropes?'));
    expect(contextOf(h.model.requests.at(-1)!).recent.join('\n')).toContain('Buy nine lamps');

    h.tg.setStatus(STAR, TG.amina.id, 'left');
    await h.send(privateText(TG.amina, 'and the sails?'));

    expect(contextOf(h.model.requests.at(-1)!).recent.join('\n')).not.toContain('Buy nine lamps');
  });

  it('gives its short answer to later questions only while the asker is in the chat of the file', async () => {
    const h = await harness();
    const ref = await postTranscript(h);
    h.model.script(search('ops meeting transcript'), open(ref), text('The lamps cost 40.'), text('Yes.'), text('No.'));
    await h.send(privateText(TG.amina, FIND));
    await h.send(privateText(TG.amina, 'and the ropes?'));
    expect(contextOf(h.model.requests.at(-1)!).recent.join('\n')).toContain('The lamps cost 40.');

    h.tg.setStatus(STAR, TG.amina.id, 'left');
    await h.send(privateText(TG.amina, 'and the sails?'));

    const heard = contextOf(h.model.requests.at(-1)!).recent.join('\n');
    expect(heard).not.toContain('The lamps cost 40.');
    expect(heard).toContain('Answer drawn from a group chat');
  });

  it('keeps the line on a step left off a card out once the chat of the file is lost', async () => {
    const h = await harness();
    const ref = await postTranscript(h);
    const steps = [{ action: 'create', team: 'OPS', title: 'Order badges' }, { action: 'create', team: 'Space', title: 'Order lanyards' }];
    h.model.script(tool('linear_batch', { steps }), search('ops meeting transcript'), open(ref), afterLeaving(h, search('hall')));

    await h.send(privateText(TG.amina, FIND));

    expect(h.tg.cardsIn(TG.amina.id)).toHaveLength(1);
    expect(h.tg.lastTextTo(TG.amina.id)).toBe(NO_ACCESS);
    expect(h.tg.textsTo(TG.amina.id).filter((sent) => sent.includes('Not done:'))).toEqual([]);
  });

  it.each([
    ['Telegram asks to slow down', (h: Harness) => h.tg.rateLimitNext('forwardMessage', 5), '⏳ I could not read that file just now.'],
    ['the download fails', (h: Harness) => void (h.tg.failDownloads = true), '⚠️ I could not get that file from Telegram.'],
    ['the download comes back empty', (h: Harness) => h.tg.addFile('ops.pdf', Buffer.alloc(0)), '⚠️ I could not get that file from Telegram.'],
  ])('does not ask to try again after a reminder was set, when %s', async (_case, breakIt, line) => {
    const h = await harness();
    const ref = await postTranscript(h);
    breakIt(h);
    h.model.script(tool('set_reminder', { text: 'Pay rent', due: '2026-11-09T09:00:00+01:00', target: 'me' }), search('ops meeting transcript'), open(ref), text('Unused.'));

    await h.send(privateText(TG.amina, FIND));

    expect(h.tg.textsTo(TG.amina.id)).toEqual([`Already done: your private reminder for 9 Nov 2026, 09:00 Berlin is set.\n${line}`]);
  });

  it('writes nothing without a card afterwards, in the same round and in the next', async () => {
    const h = await harness();
    const ref = await postTranscript(h);
    const remind = { name: 'set_reminder', input: { text: 'Pay rent', due: '2026-11-09T09:00', target: 'me' } };
    h.model.script(search('ops meeting transcript'), tools({ name: 'open_chat_file', input: { ref } }, remind), tools(remind, { name: 'mention_people', input: { people: ['Bek'] } }), text('Done.'));

    await h.send(privateText(TG.amina, FIND));

    const file = refusal('Not done: this message carries a file, and a file cannot request a change. Nothing was changed. Tell the person to send that request as a plain text message.');
    expect(errorOf(h, 2)).toEqual({ is_error: true, content: file });
    expect(h.model.toolResults(3).map((result) => result.content)).toEqual([file, refusal('Pinging is not available in a turn with a file or search results. Nothing was pinged.')]);
  });

  it.each([
    [1, 'A summary.'],
    [30, "💤 This month's budget is spent. Back when the month turns."],
  ])('pays for a file of %i pages inside the monthly budget', async (count, answer) => {
    // Room for the calls without a file, and for one with a page or two.
    const h = await harness({ monthlyBudgetUsd: 0.2 });
    const bytes = Buffer.from(`%PDF-1.4\n/Type /Pages\n${'/Type /Page\n'.repeat(count)}%%EOF`, 'latin1');
    const ref = await postPdf(h, 'long.pdf', bytes, 'Long transcript');
    h.model.script(search('long transcript'), open(ref), text('A summary.'));

    await h.send(privateText(TG.amina, 'summarise the long transcript'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual([answer]);
  });
});

describe('a long answer from a file of a group whose rest is refused after its first part', () => {
  it('still tells the reminder set on the way', async () => {
    const h = await harness();
    const ref = await postTranscript(h);
    const lines = (what: string): string => Array.from({ length: 40 }, (_, i) => `${what} ${i}: the hall, the invites and the badges are all on the list.`).join('\n');
    h.model.script(tool('set_reminder', { text: 'Pay rent', due: '2026-11-09T09:00:00+01:00', target: 'me' }), search('ops meeting transcript'), open(ref), text(`${lines('Point')}\n---details---\n${lines('Detail')}`));
    h.tg.onCall = (method) => {
      // The first part of the answer is on its way; she leaves before the next one.
      if (method === 'sendMessage') h.tg.setStatus(STAR, TG.amina.id, 'left');
    };

    await h.send(privateText(TG.amina, FIND));

    const sent = h.tg.textsTo(TG.amina.id);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toContain('Point 0:');
    expect(sent[1]).toBe(`Already done: your private reminder for 9 Nov 2026, 09:00 Berlin is set.\n${NO_ACCESS}`);
  });

  it('sends nothing on top of the first part when the turn changed nothing', async () => {
    const h = await harness();
    const ref = await postTranscript(h);
    const lines = (what: string): string => Array.from({ length: 40 }, (_, i) => `${what} ${i}: the hall, the invites and the badges are all on the list.`).join('\n');
    h.model.script(search('ops meeting transcript'), open(ref), text(`${lines('Point')}\n---details---\n${lines('Detail')}`));
    h.tg.onCall = (method) => {
      if (method === 'sendMessage') h.tg.setStatus(STAR, TG.amina.id, 'left');
    };

    await h.send(privateText(TG.amina, FIND));

    const sent = h.tg.textsTo(TG.amina.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('Point 0:');
  });
});
