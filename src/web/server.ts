import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { CALLBACK_PATH, START_PATH } from '../calendar/config';
import { SCOPE_EVENTS, SCOPE_MEET_SETTINGS } from '../calendar/google';
import type { CalendarService, CallbackOutcome } from '../calendar/service';
import type { Access } from '../access';
import { shownSources, type MemberPage, type ShownSources } from '../format/sources';
import { logError, type Logger } from '../logger';
import { isPageId, pageEnd } from '../pages/answerPages';
import { namesIn, verifyInitData } from '../pages/initData';
import { mayOpenPage, openAnswerPage, type PageGate, type PageReads } from '../pages/pageAccess';
import type { AnswerPage, Store } from '../store/types';
import { INVITE_ACTIONS } from './inviteCalls';
import { PEOPLE_ACTIONS } from './peopleCalls';
import { LEAVING_ACTIONS } from './leavingCalls';
import { PICTURE_ACTIONS } from './pictureCalls';
import { POSITION_ACTIONS } from './positionCalls';
import { ROUTINE_ACTIONS } from './routineCalls';
import { SETTINGS_ACTIONS } from './settingsCalls';
import { LINK_ACTIONS } from './linkCalls';
import { PAGE_ACTIONS } from './pageCalls';
import { QUESTION_ACTIONS } from './questionCalls';
import { TASK_ACTIONS } from './taskCalls';
import { createChatApi, LIMIT_BODY, type ChatAction, type ChatApi, type ChatDeps, type ChatOutcome } from './chat';
import { detailsCall, type DetailsAction } from './details';
import type { UploadOutcome } from './files';
import { homePage, type HomePage } from './home';
import { PAGES, privacyPage } from './pages';
import type { VoiceOutcome } from './voice';

/** Headers on every response. */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
};

/**
 * The cookie that binds Google's redirect to the browser that opened the link:
 * its value is the OAuth state, and the callback refuses a state the browser
 * does not hold.
 */
export const STATE_COOKIE = '__Host-rais_oauth_state';
const STATE_COOKIE_MAX_AGE_SEC = 15 * 60;

/** The name Google's consent screen gives each calendar permission. */
const PERMISSION_NAMES: Readonly<Record<string, string>> = {
  [SCOPE_EVENTS]: 'View and edit events on all your calendars',
  [SCOPE_MEET_SETTINGS]: 'Edit and view settings for Google Meet calls Rais creates',
};

type Route = 'home' | 'privacy' | 'start' | 'callback' | 'page' | 'pageApi' | 'pageAsset' | 'chatApi' | 'detailsApi' | 'chatShell' | 'chatAsset' | 'questionFile';

/** What the answer page routes need; without it they answer 404. */
export interface PagesDeps {
  store: Pick<Store, 'getAnswerPage' | 'getAnswerPageTombstone' | 'answerPageSources' | 'answerPageChat'>;
  access: Access;
  /** The check of the chats a page was drawn from; without it no such page opens. */
  reads?: PageReads;
  /** The Notion pages members may read now; without it only an exec sees a page's Notion sources. */
  memberPage?: MemberPage;
  botToken: string;
  /** The clock for sign-in age and the rate limit; defaults to the system clock. */
  now?: () => Date;
}

/** The answer page shell: allows Telegram's script and framing, and nothing else beyond its own origin. */
export const PAGE_CSP =
  "default-src 'none'; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors https://web.telegram.org https://*.telegram.org";

/** The chat page's policy: the page's, plus the blob URLs under which it shows the pictures a person chose and plays their own recordings. */
const CHAT_CSP = PAGE_CSP.replace("img-src 'self' data:", "img-src 'self' data: blob:; media-src blob:");

const PAGE_API_MAX_BODY_BYTES = 16 * 1024;
/** A task's title and 10,000 characters of description, of up to four bytes each and escaped. */
const TASK_TEXT_MAX_BODY_BYTES = 64 * 1024;
const TASK_TEXT_ACTIONS: ReadonlySet<string> = new Set<ChatAction>(['task_change', 'task_create']);
const RATE_LIMIT_PER_MINUTE = 60;
/** The open chat's check runs about 15 times a minute in each window. It is counted per person, apart from the other calls: people behind one address never lock each other out, and it never uses up the limit for sending. */
const CHANGES_LIMIT_PER_MINUTE = 120;
/** The "@" list asks at each pause in typing; counted as the open chat's check is. */
const MENTIONS_LIMIT_PER_MINUTE = 240;
const RATE_WINDOW_MS = 60_000;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const NOT_AVAILABLE_BODY = JSON.stringify({ state: 'not_available' });

const ROUTES: Readonly<Record<string, Route>> = {
  '/': 'home',
  '/privacy': 'privacy',
  [START_PATH]: 'start',
  [CALLBACK_PATH]: 'callback',
};

export interface WebOptions {
  logger: Logger;
  /** Null while the calendar is off; the server does not start then, and tests may still use the handler. */
  calendar: CalendarService | null;
  /** Directory holding the site source (index.src.html and fonts); defaults to the repository's site/. */
  siteDir?: string;
  /** The answer pages; routes /a/<id> and /api/answers/<id> answer 404 without it. */
  pages?: PagesDeps;
  /** The web chat and the details form; routes /api/chat/* and /api/details/* answer 404 without it. */
  chat?: ChatDeps;
}

interface Reply {
  status: number;
  body: string | Buffer;
  headers?: Record<string, string>;
  contentType?: string;
}

function stateCookie(state: string, maxAgeSec: number): string {
  return `${STATE_COOKIE}=${state}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=Lax`;
}

function cookieValue(request: IncomingMessage, name: string): string | null {
  const header = request.headers.cookie;
  if (header === undefined) return null;
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

function callbackReply(outcome: CallbackOutcome): Reply {
  switch (outcome.kind) {
    case 'connected':
      return { status: 200, body: PAGES.connected() };
    case 'declined':
      return { status: 200, body: PAGES.notConnected() };
    case 'link_invalid':
      return { status: 400, body: PAGES.linkInvalid() };
    case 'wrong_account':
      return { status: 403, body: PAGES.wrongAccount() };
    case 'missing_scopes':
      return { status: 400, body: PAGES.missingScopes(outcome.missing.map((scope) => PERMISSION_NAMES[scope] ?? scope)) };
    case 'no_refresh_token':
      return { status: 400, body: PAGES.noRefreshToken() };
    case 'failed':
      return { status: 502, body: PAGES.failed() };
  }
}

/** The key a request is rate limited under: X-Real-IP only when the peer is the local proxy, else the peer address. */
export function clientKey(request: Pick<IncomingMessage, 'headers' | 'socket'>): string {
  const peer = request.socket.remoteAddress ?? 'unknown';
  if (!LOOPBACK.has(peer)) return peer;
  const real = request.headers['x-real-ip'];
  return typeof real === 'string' && real.length > 0 && real.length <= 64 ? real : peer;
}

/** A fixed-window counter per client; entries are dropped once their window has passed. */
class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(private readonly limit = RATE_LIMIT_PER_MINUTE) {}

  allow(key: string, nowMs: number): boolean {
    for (const [name, window] of this.windows) {
      if (nowMs - window.start >= RATE_WINDOW_MS) this.windows.delete(name);
    }
    const window = this.windows.get(key);
    if (window === undefined) {
      this.windows.set(key, { start: nowMs, count: 1 });
      return true;
    }
    window.count += 1;
    return window.count <= this.limit;
  }
}

class BodyError extends Error {
  constructor(readonly status: number) {
    super('body refused');
  }
}

async function readJsonBody(request: IncomingMessage, maxBytes = PAGE_API_MAX_BODY_BYTES): Promise<unknown> {
  const type = request.headers['content-type'] ?? '';
  if (type.split(';')[0]?.trim().toLowerCase() !== 'application/json') throw new BodyError(415);
  const declared = Number(request.headers['content-length'] ?? 0);
  if (declared > maxBytes) throw new BodyError(413);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
    size += buffer.length;
    if (size > maxBytes) throw new BodyError(413);
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new BodyError(400);
  }
}

const JSON_TYPE = 'application/json; charset=utf-8';

function jsonReply(status: number, body: unknown): Reply {
  return { status, body: typeof body === 'string' ? body : JSON.stringify(body), contentType: JSON_TYPE, headers: { 'cache-control': 'no-store' } };
}

/** The removal notice for a reader who passes the removed page's gate; the common 403 for anyone else. */
async function removedReply({ access, reads }: PagesDeps, userId: number, gate: PageGate, removedAt: Date): Promise<Reply> {
  if (!(await mayOpenPage(access, userId, gate, reads))) return jsonReply(403, NOT_AVAILABLE_BODY);
  return jsonReply(410, { state: 'removed', removedAt: removedAt.toISOString() });
}

async function pageApiReply(id: string, request: IncomingMessage, pages: PagesDeps, limiter: RateLimiter): Promise<Reply> {
  const now = pages.now ?? (() => new Date());
  if (!limiter.allow(clientKey(request), now().getTime())) return jsonReply(429, { state: 'rate_limited' });
  let body: unknown;
  try {
    body = await readJsonBody(request);
  } catch (error) {
    if (error instanceof BodyError) return jsonReply(error.status, { state: 'bad_request' });
    throw error;
  }
  const initData = typeof body === 'object' && body !== null ? (body as { initData?: unknown }).initData : undefined;
  if (typeof initData !== 'string') return jsonReply(403, NOT_AVAILABLE_BODY);
  const user = verifyInitData(initData, pages.botToken, now());
  if (user === null) return jsonReply(403, NOT_AVAILABLE_BODY);
  // A purged page, or one past its end that the purge has not reached yet, is removed. Only a reader who passes the
  // page's own gate learns that; anyone else gets the common refusal.
  const tombstone = await pages.store.getAnswerPageTombstone(id);
  if (tombstone !== null) return removedReply(pages, user.userId, tombstone, tombstone.deletedAt);
  const opening = await openAnswerPage(pages.store, pages.access, user.userId, id, now, pages.reads);
  if (opening.kind === 'missing') {
    // The purge can land between the two lookups above: the tombstone is read once more before refusing.
    const late = await pages.store.getAnswerPageTombstone(id);
    if (late !== null) return removedReply(pages, user.userId, late, late.deletedAt);
    return jsonReply(403, NOT_AVAILABLE_BODY);
  }
  if (opening.kind === 'refused') return jsonReply(403, NOT_AVAILABLE_BODY);
  const page = opening.page;
  const removedAt = pageEnd(page);
  if (opening.kind === 'expired') {
    return opening.gate === 'passed' ? jsonReply(410, { state: 'removed', removedAt: removedAt.toISOString() }) : removedReply(pages, user.userId, page, removedAt);
  }
  return jsonReply(200, {
    question: page.question,
    createdAt: page.createdAt.toISOString(),
    removeAt: removedAt.toISOString(),
    markdown: page.markdown,
    ...(await pageSources(pages, user.userId, page)),
    ...(await pageChat(pages, user.userId, page)),
  });
}

/** The reader's own separate chat that holds the answer of an open page, where the way back from its thread leads. A failed read costs only that. */
async function pageChat({ store }: PagesDeps, userId: number, page: AnswerPage): Promise<{ conversation?: string }> {
  const id = await store.answerPageChat(userId, page.id).catch(() => null);
  return id === null ? {} : { conversation: id };
}

/**
 * The sources of an open page and their numbers in its text for this reader, judged now by the rule of the chat's source row. A summary lists none, a
 * page posted to a group the same to every reader, those members may read, and a failed read costs the sources, never the page.
 */
async function pageSources({ store, access, memberPage }: PagesDeps, userId: number, page: AnswerPage): Promise<ShownSources> {
  if (page.kind === 'summary') return {};
  try {
    const stored = page.posted ? (page.sources ?? []) : await store.answerPageSources(page.chatId, page.id);
    if (stored.length === 0) return {};
    const exec = !page.posted && (await access.tier(userId, page.chatId < 0 ? { chatId: page.chatId } : {})).kind === 'exec';
    return shownSources(stored, { tier: exec ? 'exec' : 'member', memberPage, posted: page.posted }, page.markdown, 'pageMarks');
  } catch {
    return {};
  }
}

/** The chat calls whose body is a file, a recording or an own photo instead of JSON. */
type RawAction = 'upload' | 'voice' | 'picture';

const isRaw = (action: string | null | undefined): action is RawAction => action === 'upload' || action === 'voice' || action === 'picture';

const CHAT_ACTIONS: ReadonlySet<string> = new Set<ChatAction | RawAction | 'feedback'>(['send', 'history', 'changes', 'targets', 'post', 'confirm', 'react', 'unload', 'conversations', 'rename', 'delete', 'restore', 'remove', 'mentions', 'skills', 'skill_save', 'skill_delete', ...ROUTINE_ACTIONS, ...SETTINGS_ACTIONS, ...TASK_ACTIONS, ...PAGE_ACTIONS, ...LINK_ACTIONS, ...QUESTION_ACTIONS, ...POSITION_ACTIONS, ...PEOPLE_ACTIONS, ...LEAVING_ACTIONS, ...INVITE_ACTIONS, ...PICTURE_ACTIONS, 'notes', 'noteedit', 'notedelete', 'noterestore', 'notesclear', 'noteswitch', 'noteundo', 'feedback', 'upload', 'voice', 'picture']);

/** The chat action of a /api/chat/<action> URL, or null for any other path. */
function matchChat(pathname: string): ChatAction | RawAction | 'feedback' | null {
  const match = /^\/api\/chat\/([a-z_]+)$/.exec(pathname);
  return match !== null && CHAT_ACTIONS.has(match[1]!) ? (match[1] as ChatAction | RawAction | 'feedback') : null;
}

const DETAILS_ACTIONS: ReadonlySet<string> = new Set<DetailsAction>(['get', 'save']);

/** The details form action of a /api/details/<action> URL, or null for any other path. */
function matchDetails(pathname: string): DetailsAction | null {
  const match = /^\/api\/details\/([a-z]+)$/.exec(pathname);
  return match !== null && DETAILS_ACTIONS.has(match[1]!) ? (match[1] as DetailsAction) : null;
}

/** What one Mini App call answers, and what its log line may say. */
interface CallReply {
  reply: Reply;
  userId?: number;
  count?: number;
  /** An uploaded file or a recording: what it is and why it was refused, never its name or id. */
  file?: { kind?: string; bytes?: number; pages?: number; format?: string; characters?: number; state?: string; reason?: string };
}

type SignedCall = { reply: Reply } | { userId: number; fields: Record<string, unknown> };

/** The limits of chat calls: `calls` per address; for an open chat's checks and the "@" list, `changes` and `mentions` per verified person and `strangers` per address that fails sign-in. */
type ChatLimits = Readonly<Record<'calls' | 'changes' | 'mentions' | 'strangers', RateLimiter>>;

const timeOf = (chat: ChatDeps): number => (chat.now?.() ?? new Date()).getTime();

/**
 * Admits one Mini App call: the per-client limit, the JSON body, then the user from verified initData only. Every
 * refusal, a bad initData included, answers the one 403 body.
 */
async function signedCall(request: IncomingMessage, chat: ChatDeps, limiter: RateLimiter, maxBytes?: number): Promise<SignedCall> {
  if (!limiter.allow(clientKey(request), timeOf(chat))) return { reply: jsonReply(429, { state: 'rate_limited' }) };
  return signIn(request, chat, maxBytes);
}

/** Admits one call counted by person: a failed sign-in never uses up the limit of the verified people behind its address. */
async function signedByPerson(request: IncomingMessage, chat: ChatDeps, people: RateLimiter, strangers: RateLimiter): Promise<SignedCall> {
  const call = await signIn(request, chat);
  const allowed = 'reply' in call ? strangers.allow(clientKey(request), timeOf(chat)) : people.allow(String(call.userId), timeOf(chat));
  return allowed ? call : { reply: jsonReply(429, { state: 'rate_limited' }) };
}

/** The JSON body of a Mini App call and the user its verified initData names, or the reply that refuses it. */
async function signIn(request: IncomingMessage, chat: ChatDeps, maxBytes?: number): Promise<SignedCall> {
  let body: unknown;
  try {
    body = await readJsonBody(request, maxBytes);
  } catch (error) {
    if (error instanceof BodyError) return { reply: jsonReply(error.status, { state: 'bad_request' }) };
    throw error;
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return { reply: jsonReply(403, NOT_AVAILABLE_BODY) };
  const fields = body as Record<string, unknown>;
  if (typeof fields.initData !== 'string') return { reply: jsonReply(403, NOT_AVAILABLE_BODY) };
  const user = verifyInitData(fields.initData, chat.botToken, new Date(timeOf(chat)));
  if (user === null) return { reply: jsonReply(403, NOT_AVAILABLE_BODY) };
  return { userId: user.userId, fields };
}

/** An open question is read again as often as an open chat is checked, so these are counted by person and logged only when refused. */
const POLLED: ReadonlySet<string> = new Set<ChatAction>(['changes', 'mentions', 'questions', 'question']);

/** One web chat call. */
async function chatApiReply(action: ChatAction, request: IncomingMessage, chat: ChatDeps, api: ChatApi, limits: ChatLimits): Promise<CallReply> {
  const counted = action === 'mentions' ? limits.mentions : limits.changes;
  const call = await (POLLED.has(action) ? signedByPerson(request, chat, counted, limits.strangers) : signedCall(request, chat, limits.calls, TASK_TEXT_ACTIONS.has(action) ? TASK_TEXT_MAX_BODY_BYTES : undefined));
  if ('reply' in call) return call;
  const { userId } = call;
  // A header, so that the body of a send stays what every page version sends.
  const fields = action === 'send' && request.headers['x-mention-line'] === '1' ? { ...call.fields, mentionLine: true } : call.fields;
  return outcomeReply(await api.handle(action, userId, fields, namesIn(call.fields.initData as string).username), userId);
}

/**
 * One call of the feedback pages. The reply alone goes back, so its log line is the same for every op and every person: a
 * line with more beside the one of a new case would lead to the sender of an anonymous one.
 */
async function feedbackApiReply(request: IncomingMessage, chat: ChatDeps, api: ChatApi, limiter: RateLimiter): Promise<CallReply> {
  const call = await signedCall(request, chat, limiter);
  if ('reply' in call) return call;
  const { userId, fields } = call;
  const { reply } = outcomeReply(await api.feedback({ telegramId: userId, ...namesIn(fields.initData as string) }, fields), userId);
  return { reply };
}

/** A browser shows a picture or a PDF of its own; a page's script or frame stays out. */
const DOWNLOAD_CSP = "default-src 'none'; img-src 'self'; object-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'";

/** The file behind a one-time address, for a browser outside the app: whoever holds the address once is let in. */
async function fileLinkReply(key: string, request: IncomingMessage, chat: ChatDeps | undefined, api: ChatApi | null, limiter: RateLimiter): Promise<Reply> {
  if (chat === undefined || api === null) return { status: 404, body: PAGES.notFound() };
  if (request.method !== 'GET') return { status: 405, body: PAGES.methodNotAllowed(), headers: { allow: 'GET' } };
  if (!limiter.allow(clientKey(request), timeOf(chat))) return jsonReply(429, { state: 'rate_limited' });
  const outcome = await api.file(key);
  return outcome.kind === 'download' ? outcomeReply(outcome, 0).reply : { status: 404, body: PAGES.notFound(), headers: { 'cache-control': 'no-store' } };
}

/** The one mapping from what a chat call, an upload or a recording came to, to its answer. */
function outcomeReply(outcome: ChatOutcome | UploadOutcome | VoiceOutcome, userId: number): CallReply {
  switch (outcome.kind) {
    case 'ok': {
      const reply = jsonReply(200, outcome.body);
      if ('file' in outcome) return { reply, userId, file: outcome.file };
      return { reply, userId, ...('count' in outcome && outcome.count !== undefined ? { count: outcome.count } : {}) };
    }
    case 'partial':
      return { reply: jsonReply(200, { state: 'partial' }), userId, count: outcome.count };
    case 'bad_request':
      return { reply: jsonReply('status' in outcome ? outcome.status : 400, { state: 'bad_request' }), userId };
    case 'refused':
      return { reply: jsonReply(403, NOT_AVAILABLE_BODY), userId };
    case 'invalid':
      return { reply: jsonReply(422, { fields: outcome.fields }), userId };
    case 'removed':
      return { reply: jsonReply(410, { state: 'removed' }), userId };
    case 'details':
      return { reply: jsonReply(409, { state: 'details' }), userId };
    case 'files_gone':
      return { reply: jsonReply(410, { state: 'files_gone' }), userId };
    case 'file_refused': {
      const body = { state: 'file_refused', ...outcome.refusal };
      return { reply: jsonReply(422, body), userId, file: body };
    }
    case 'note_refused':
      return { reply: jsonReply(422, { state: 'note_refused', reason: outcome.reason }), userId };
    case 'picture_refused':
      return { reply: jsonReply(422, { state: 'picture_refused', reason: outcome.reason }), userId };
    case 'voice_gone':
      return { reply: jsonReply(409, { state: 'voice_gone' }), userId };
    case 'voice_refused': {
      const body = { state: 'voice_refused', reason: outcome.reason };
      return { reply: jsonReply(422, body), userId, file: { ...body, bytes: outcome.bytes } };
    }
    case 'download': {
      const { bytes, type, disposition } = outcome.download;
      const headers = { 'cache-control': 'no-store', 'content-disposition': disposition, 'content-security-policy': DOWNLOAD_CSP };
      return { reply: { status: 200, body: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), contentType: type, headers }, userId };
    }
    case 'limit':
      return { reply: jsonReply(200, LIMIT_BODY), userId };
    case 'limited':
      return { reply: jsonReply(429, { state: 'rate_limited', notice: 'limit' }), userId };
    case 'busy':
      return { reply: jsonReply(503, { state: 'busy', ...('crowded' in outcome && outcome.crowded === true ? { reason: 'crowded' } : {}) }), userId };
  }
}

/** One file upload, recording or own photo: the sign-in comes in a header, since the body is the file, and what the headers decide is decided before the body is read. */
async function rawReply(action: RawAction, request: IncomingMessage, chat: ChatDeps, api: ChatApi, limiter: RateLimiter): Promise<CallReply> {
  const now = chat.now ?? (() => new Date());
  if (!limiter.allow(clientKey(request), now().getTime())) return { reply: jsonReply(429, { state: 'rate_limited' }) };
  const { headers } = request;
  const header = (name: string): string | undefined => (typeof headers[name] === 'string' ? headers[name] : undefined);
  const user = verifyInitData(header('x-init-data') ?? '', chat.botToken, now());
  if (user === null) return { reply: jsonReply(403, NOT_AVAILABLE_BODY) };
  const { userId } = user;
  const sent = { contentType: headers['content-type'], contentLength: headers['content-length'], conversation: header('x-conversation'), body: request };
  const outcome =
    action === 'picture'
      ? await api.picture(userId, { contentType: headers['content-type'], contentLength: headers['content-length'], thumbBytes: header('x-thumb-bytes'), body: request })
      : action === 'upload'
      ? await api.upload(userId, { ...sent, fileId: header('x-file-id'), name: header('x-file-name') })
      : await api.voice(userId, { ...sent, clientId: header('x-client-id'), type: header('x-voice-type') });
  return outcomeReply(outcome, userId);
}

/** One details form call. */
async function detailsApiReply(action: DetailsAction, request: IncomingMessage, chat: ChatDeps, limiter: RateLimiter): Promise<CallReply> {
  const call = await signedCall(request, chat, limiter);
  if ('reply' in call) return call;
  const { userId } = call;
  const outcome = await detailsCall(chat.answer, action, userId, call.fields, namesIn(call.fields.initData as string).username);
  if (outcome.kind === 'refused') return { reply: jsonReply(403, NOT_AVAILABLE_BODY), userId };
  if (outcome.kind === 'invalid') return { reply: jsonReply(422, { fields: outcome.fields }), userId };
  return { reply: jsonReply(200, outcome.body), userId };
}

/** The repository's site/ directory, two levels above src/web or dist/web. */
const DEFAULT_SITE_DIR = path.resolve(__dirname, '../../site');
const CHAT_DIR = 'chat';
/** A chat asset name: one plain file name with one allowed extension, so no path, dot file or traversal can match. */
const CHAT_ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}(?:\.[A-Za-z0-9_-]{1,32})?\.([a-z0-9]{2,5})$/;
const CHAT_ASSET_TYPES: Readonly<Record<string, string>> = {
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  webp: 'image/webp',
  json: 'application/json; charset=utf-8',
  woff2: 'font/woff2',
};

/** The key of a question file's one-time address, or null for any other path. It is never logged. */
function matchFileKey(pathname: string): string | null {
  return /^\/app\/file\/([A-Za-z0-9_-]{43})$/.exec(pathname)?.[1] ?? null;
}

/** The Mini App's pages by path, a trailing slash aside, and the file of site/chat each one is. */
const CHAT_PAGES: Readonly<Record<string, string>> = { '/app': 'index.html', '/app/details': 'details.html' };

/** The Mini App route of a URL: one of its pages, a file at /app/assets/<name>, or null for any other path. */
function matchChatShell(pathname: string): { route: 'chatShell'; file: string } | { route: 'chatAsset'; name: string } | null {
  const page = pathname.replace(/\/$/, '');
  if (Object.hasOwn(CHAT_PAGES, page)) return { route: 'chatShell', file: CHAT_PAGES[page]! };
  const asset = /^\/app\/assets\/([^/]+)$/.exec(pathname);
  return asset === null ? null : { route: 'chatAsset', name: asset[1]! };
}

/** A file of the site directory, or null when it does not exist. */
async function siteFile(file: string): Promise<Buffer | null> {
  try {
    return await readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'EISDIR') return null;
    throw error;
  }
}

/**
 * The Mini App, read from site/chat per request: its pages are never cached, the assets are versioned by name and
 * cached for a year under their present stamp. Only a strict file name with an allowed extension is read; anything else and a missing file are 404.
 */
async function chatShellReply(match: NonNullable<ReturnType<typeof matchChatShell>>, asked: string | null, method: string | undefined, siteDir: string | undefined): Promise<Reply> {
  if (method !== 'GET') return { status: 405, body: PAGES.methodNotAllowed(), headers: { allow: 'GET' } };
  const dir = path.join(siteDir ?? DEFAULT_SITE_DIR, CHAT_DIR);
  if (match.route === 'chatShell') {
    const shell = await siteFile(path.join(dir, match.file));
    if (shell === null) return { status: 404, body: PAGES.notFound() };
    const policy = match.file === 'index.html' ? CHAT_CSP : PAGE_CSP;
    return { status: 200, body: shell, headers: { 'content-security-policy': policy, 'cache-control': 'no-store' } };
  }
  const name = CHAT_ASSET_NAME.exec(match.name);
  const type = name === null ? undefined : CHAT_ASSET_TYPES[name[1]!];
  if (type === undefined) return { status: 404, body: PAGES.notFound() };
  const asset = await siteFile(path.join(dir, 'assets', match.name));
  if (asset === null) return { status: 404, body: PAGES.notFound() };
  // The avatars share one version, which the stamping writes into the sheet that names them.
  const present = match.name.startsWith('face-') ? /const FACES = '([0-9a-f]{12})'/.exec(String(await siteFile(path.join(dir, 'assets', 'pictureSheet.js'))))?.[1] : stampOf(asset);
  return {
    status: 200,
    body: asset,
    contentType: type,
    headers: { 'content-security-policy': PAGE_CSP, 'cache-control': assetCache(asked, present) },
  };
}

/** The version site/stamp.mjs writes behind a file's name. */
const stampOf = (data: Buffer): string => createHash('sha256').update(data).digest('hex').slice(0, 12);

/**
 * A file is kept for a year only under the stamp it has now. Asked under any other, as by a page from before a release,
 * the present one must not be kept under that name.
 */
const assetCache = (asked: string | null, present: string | undefined): string => (asked === present ? 'public, max-age=31536000, immutable' : 'no-store');

/**
 * Answers an upload or a recording whose body is still arriving. The answer goes out whole at once, and the rest of the body is thrown
 * away until the sender stops: closing the connection with unread bytes resets it, and nginx could lose the answer.
 */
function answerEarly(request: IncomingMessage, response: ServerResponse, body: string | Buffer): void {
  response.setHeader('content-length', Buffer.byteLength(body));
  response.write(body);
  request.once('close', () => response.end());
  request.resume();
}

/** The route of an answer page URL and its id, or for an asset its file name. */
function matchPage(pathname: string): { route: 'page' | 'pageApi' | 'pageAsset'; id: string } | null {
  const asset = /^\/a\/assets\/([^/]+)$/.exec(pathname);
  if (asset !== null) return { route: 'pageAsset', id: asset[1]! };
  const page = /^\/a\/([^/]+)$/.exec(pathname);
  if (page !== null) return { route: 'page', id: page[1]! };
  const api = /^\/api\/answers\/([^/]+)$/.exec(pathname);
  return api !== null ? { route: 'pageApi', id: api[1]! } : null;
}

const PAGE_DIR = 'answer-page';
/** The files of the answer page that are served, with their types. Every other file of the directory stays private. */
const PAGE_ASSET_TYPES: Readonly<Record<string, string>> = {
  'page.css': 'text/css; charset=utf-8',
  'page.js': 'text/javascript; charset=utf-8',
  'markdown.js': 'text/javascript; charset=utf-8',
  'links.js': 'text/javascript; charset=utf-8',
  'linkQuestion.js': 'text/javascript; charset=utf-8',
  'linkQuestion.css': 'text/css; charset=utf-8',
  'handoff.js': 'text/javascript; charset=utf-8',
  'common.js': 'text/javascript; charset=utf-8',
  'quote.js': 'text/javascript; charset=utf-8',
  'layers.js': 'text/javascript; charset=utf-8',
  'motion.js': 'text/javascript; charset=utf-8',
  'sheet.js': 'text/javascript; charset=utf-8',
  'sources.js': 'text/javascript; charset=utf-8',
  'sources.css': 'text/css; charset=utf-8',
  'press.js': 'text/javascript; charset=utf-8',
  'press.css': 'text/css; charset=utf-8',
  'rais.png': 'image/png',
};

/** The answer page shell, stamped by site/stamp.mjs and read per request; null when the file is missing. */
async function pageShell(siteDir: string | undefined): Promise<Reply> {
  const shell = await siteFile(path.join(siteDir ?? DEFAULT_SITE_DIR, PAGE_DIR, 'page.html'));
  if (shell === null) return { status: 404, body: PAGES.notFound() };
  return { status: 200, body: shell, headers: { 'content-security-policy': PAGE_CSP, 'cache-control': 'no-store' } };
}

/** A file of the answer page: versioned by the shell's ?v=, so it is cached for a year under that stamp. */
async function pageAssetReply(file: string, asked: string | null, method: string | undefined, siteDir: string | undefined): Promise<Reply> {
  if (method !== 'GET') return { status: 405, body: PAGES.methodNotAllowed(), headers: { allow: 'GET' } };
  const type = Object.hasOwn(PAGE_ASSET_TYPES, file) ? PAGE_ASSET_TYPES[file] : undefined;
  if (type === undefined) return { status: 404, body: PAGES.notFound() };
  const asset = await siteFile(path.join(siteDir ?? DEFAULT_SITE_DIR, PAGE_DIR, file));
  if (asset === null) return { status: 404, body: PAGES.notFound() };
  return {
    status: 200,
    body: asset,
    contentType: type,
    headers: { 'content-security-policy': PAGE_CSP, 'cache-control': assetCache(asked, stampOf(asset)) },
  };
}

async function routeReply(route: Route, url: URL, request: IncomingMessage, calendar: CalendarService | null, home: HomePage | null): Promise<Reply> {
  if (route === 'home') {
    if (home === null) {
      return { status: 503, body: 'The home page is temporarily unavailable.\n', contentType: 'text/plain; charset=utf-8' };
    }
    return { status: 200, body: home.html, headers: { 'content-security-policy': home.csp } };
  }
  if (route === 'privacy') return { status: 200, body: privacyPage() };
  if (calendar === null) return { status: 404, body: PAGES.notFound() };
  if (route === 'start') {
    const outcome = await calendar.start(url.searchParams.get('t'));
    if (outcome.kind === 'link_invalid') return { status: 400, body: PAGES.linkInvalid() };
    return { status: 302, body: '', headers: { location: outcome.location, 'set-cookie': stateCookie(outcome.state, STATE_COOKIE_MAX_AGE_SEC) } };
  }
  const state = url.searchParams.get('state');
  const clear = { 'set-cookie': stateCookie('', 0) };
  // A state this browser did not start is refused before the link is touched.
  // It does not clear the cookie: a stray request must not wipe the state of a sign-in in progress.
  if (state === null || cookieValue(request, STATE_COOKIE) !== state) return { status: 400, body: PAGES.linkInvalid() };
  const outcome = await calendar.callback({ state, code: url.searchParams.get('code'), error: url.searchParams.get('error') });
  return { ...callbackReply(outcome), headers: clear };
}

/**
 * The request handler: GET on four routes, 405 for another method on them,
 * 404 for anything else. Every response carries the security headers, the
 * OAuth routes also no-store. A failing route gives the error page and a log
 * line with the error class only; the request URL, query, headers and client
 * address are never logged, and no proxy header is read.
 */
export function createWebHandler(
  options: WebOptions,
  home: HomePage | null,
): (request: IncomingMessage, response: ServerResponse) => void {
  const { logger } = options;
  const limiter = new RateLimiter();
  const limits: ChatLimits = { calls: limiter, changes: new RateLimiter(CHANGES_LIMIT_PER_MINUTE), mentions: new RateLimiter(MENTIONS_LIMIT_PER_MINUTE), strangers: new RateLimiter() };
  const chatApi = options.chat === undefined ? null : createChatApi(options.chat);
  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    let route: Route | undefined;
    let pageId: string | undefined;
    let chatCall: ({ action: ChatAction | RawAction | DetailsAction | 'feedback' } & Omit<CallReply, 'reply'>) | undefined;
    let reply: Reply;
    try {
      const url = new URL(request.url ?? '/', 'http://localhost');
      const pageMatch = matchPage(url.pathname);
      const chatAction = matchChat(url.pathname);
      const detailsAction = matchDetails(url.pathname);
      const chatShell = matchChatShell(url.pathname);
      const fileKey = matchFileKey(url.pathname);
      if (fileKey !== null) {
        route = 'questionFile';
        reply = await fileLinkReply(fileKey, request, options.chat, chatApi, limiter);
      } else if (chatShell !== null) {
        route = chatShell.route;
        reply = options.chat === undefined ? { status: 404, body: PAGES.notFound() } : await chatShellReply(chatShell, url.searchParams.get('v'), request.method, options.siteDir);
      } else if (chatAction !== null || detailsAction !== null) {
        route = chatAction !== null ? 'chatApi' : 'detailsApi';
        const action = (chatAction ?? detailsAction)!;
        chatCall = { action };
        if (options.chat === undefined || chatApi === null) reply = { status: 404, body: PAGES.notFound() };
        else if (request.method !== 'POST') reply = { ...jsonReply(405, { state: 'method_not_allowed' }), headers: { allow: 'POST', 'cache-control': 'no-store' } };
        else {
          const { reply: answered, ...logged } =
            isRaw(chatAction)
              ? await rawReply(chatAction, request, options.chat, chatApi, limiter)
              : chatAction === 'feedback'
                ? await feedbackApiReply(request, options.chat, chatApi, limiter)
                : chatAction !== null
                  ? await chatApiReply(chatAction, request, options.chat, chatApi, limits)
                  : await detailsApiReply(detailsAction!, request, options.chat, limiter);
          reply = answered;
          chatCall = { action, ...logged };
        }
      } else if (pageMatch !== null) {
        route = pageMatch.route;
        pageId = pageMatch.id;
        if (options.pages === undefined || (route !== 'pageAsset' && !isPageId(pageMatch.id))) reply = { status: 404, body: PAGES.notFound() };
        else if (route === 'pageAsset') {
          reply = await pageAssetReply(pageMatch.id, url.searchParams.get('v'), request.method, options.siteDir);
        } else if (route === 'page') {
          reply =
            request.method === 'GET'
              ? await pageShell(options.siteDir)
              : { status: 405, body: PAGES.methodNotAllowed(), headers: { allow: 'GET' } };
        } else {
          reply =
            request.method === 'POST'
              ? await pageApiReply(pageMatch.id, request, options.pages, limiter)
              : { ...jsonReply(405, { state: 'method_not_allowed' }), headers: { allow: 'POST', 'cache-control': 'no-store' } };
        }
      } else {
        route = ROUTES[url.pathname];
        if (route === undefined) reply = { status: 404, body: PAGES.notFound() };
        else if (request.method !== 'GET') reply = { status: 405, body: PAGES.methodNotAllowed(), headers: { allow: 'GET' } };
        else reply = await routeReply(route, url, request, options.calendar, home);
      }
    } catch (error) {
      logError(logger, error, 'http_handler_failed');
      reply = route === 'chatApi' || route === 'detailsApi' ? jsonReply(500, { state: 'error' }) : { status: 500, body: PAGES.error() };
    }
    if (response.headersSent) {
      response.end();
      return;
    }
    response.statusCode = reply.status;
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.setHeader(name, value);
    if (route === 'start' || route === 'callback') response.setHeader('cache-control', 'no-store');
    for (const [name, value] of Object.entries(reply.headers ?? {})) response.setHeader(name, value);
    response.setHeader('content-type', reply.contentType ?? 'text/html; charset=utf-8');
    if (isRaw(chatCall?.action) && !request.complete && !request.destroyed) answerEarly(request, response, reply.body);
    else response.end(reply.body);
    if (route === 'chatApi' && chatCall !== undefined) {
      const { file, ...call } = chatCall;
      // An open chat checks for news every few seconds, and the "@" list asks at each pause in typing: a call of either is logged only when it is not answered.
      if (!POLLED.has(call.action) || reply.status !== 200) logger.info({ event: 'chat_request', ...call, ...file, status: reply.status }, 'chat request');
    } else if (route === 'detailsApi' && chatCall !== undefined) {
      logger.info({ event: 'details_request', ...chatCall, status: reply.status }, 'details request');
    } else if (route === 'page' || route === 'pageApi') {
      logger.info({ event: 'answer_page_request', id: pageId !== undefined && isPageId(pageId) ? pageId : 'invalid', status: reply.status }, 'answer page request');
    } else {
      logger.info({ event: 'http_request', route: route ?? 'unknown', status: reply.status }, 'http request');
    }
  };
  return (request, response) => {
    handle(request, response).catch((error: unknown) => {
      logError(logger, error, 'http_response_failed');
      if (!response.writableEnded) response.destroy();
    });
  };
}

/** How long an upload may take: 20 MB over a slow phone connection. */
const UPLOAD_TIMEOUT_MS = 5 * 60_000;
const BODY_TIMEOUT_MS = 15_000;

function bodyTimeOf(request: IncomingMessage): number {
  const url = request.url ?? '/';
  const base = 'http://localhost';
  return URL.canParse(url, base) && isRaw(matchChat(new URL(url, base).pathname)) ? UPLOAD_TIMEOUT_MS : BODY_TIMEOUT_MS;
}

/** Ends a request whose body has not arrived within `ms`. */
function limitBodyTime(request: IncomingMessage, ms: number): void {
  const timer = setTimeout(() => {
    if (!request.complete) request.destroy();
  }, ms);
  timer.unref();
  request.once('close', () => clearTimeout(timer));
}

export interface WebServer {
  port: number;
  close: () => Promise<void>;
}

/** Starts the server on 127.0.0.1 only; nginx with TLS is the one proxy in front of it. */
export async function startWebServer(options: WebOptions & { port: number }): Promise<WebServer> {
  // A home page that cannot be built leaves the rest of the site up; the failure is logged once here, not per request.
  let home: HomePage | null;
  try {
    home = homePage(options.siteDir);
  } catch (error) {
    logError(options.logger, error, 'home_page_unavailable');
    home = null;
  }
  const handler = createWebHandler(options, home);
  const server: Server = createServer((request, response) => {
    limitBodyTime(request, bodyTimeOf(request));
    handler(request, response);
  });
  // Node has one limit for all requests and checks it only every 30 seconds; limitBodyTime ends each request at its own.
  server.requestTimeout = 0;
  server.headersTimeout = 10_000;
  server.on('clientError', (_error, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  server.on('error', (error) => logError(options.logger, error, 'http_server_error'));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
