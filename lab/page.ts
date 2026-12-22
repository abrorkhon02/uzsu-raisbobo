import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { z } from 'zod';
import { escapeHtml } from '../src/text';
import { localHost } from './network';
import type { LabMessage, LabTelegram } from './telegram';
import { LAB_PEOPLE, type LabPerson } from './world/people';

const BODY_MAX = 36 * 1024 * 1024;
const FILE_KINDS = ['photo', 'document', 'voice'] as const;
const SITE = path.join(__dirname, 'site');

export interface LabCost {
  spentUsd: number;
  limitUsd: number;
  scripted: boolean;
}

export interface LabPageOptions {
  port: number;
  /** Where the app is, as the tester's browser reaches it. */
  appAddress: string;
  token: string;
  telegram: LabTelegram;
  cost: () => Promise<LabCost>;
  /** Every request waits for this: the pages show nothing of a world that is still being made. */
  ready?: Promise<unknown>;
}

/** A sign-in as Telegram makes it for a Mini App, signed with the lab's own bot token. */
export function signIn(person: LabPerson, token: string, now: Date, startParam?: string): string {
  const [first, ...rest] = person.name.split(' ');
  const fields: Record<string, string> = {
    auth_date: String(Math.floor(now.getTime() / 1000)),
    query_id: `LAB${person.id}`,
    ...(startParam === undefined ? {} : { start_param: startParam }),
    user: JSON.stringify({ id: person.id, first_name: first, last_name: rest.join(' '), ...(person.username === undefined ? {} : { username: person.username }), language_code: 'en' }),
  };
  const check = Object.keys(fields)
    .sort()
    .map((name) => `${name}=${fields[name]}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  return new URLSearchParams({ ...fields, hash: createHmac('sha256', secret).update(check).digest('hex') }).toString();
}

/** The address that opens the app as this person, in the form Telegram opens a Mini App with. */
export function appLink(person: LabPerson, options: Pick<LabPageOptions, 'appAddress' | 'token'>, now: Date, target: { path?: string; startParam?: string } = {}): string {
  const launch = new URLSearchParams({ tgWebAppData: signIn(person, options.token, now, target.startParam), tgWebAppVersion: '9.1', tgWebAppPlatform: 'ios' });
  return `${options.appAddress}${target.path ?? '/app'}#${launch.toString()}`;
}

/** What a link of the bot opens in the app, or null for a link that leaves the lab. */
export function insideLab(address: string, appAddress: string, botUsername: string): { path?: string; startParam?: string } | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  // The bot writes https links to the app's host; the lab serves the app over plain http.
  if (url.host === new URL(appAddress).host) return { path: `${url.pathname}${url.search}` };
  if (url.protocol === 'https:' && url.host === 't.me' && url.pathname.split('/')[1] === botUsername) {
    const startParam = url.searchParams.get('startapp');
    return startParam === null ? {} : { startParam };
  }
  return null;
}

const row = (person: LabPerson): string =>
  `<li><a href="/as/${person.key}" target="_blank" rel="noopener"><b>${escapeHtml(person.name)}</b><span>${escapeHtml([person.role, person.position, person.country].filter((part) => part !== '').join(' · '))}</span></a></li>`;

const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Rais lab</title>
<style>
:root { color-scheme: light dark; font: 16px/1.4 system-ui, sans-serif; }
body { max-width: 34rem; margin: 0 auto; padding: 1.5rem 1rem; }
h1 { font-size: 1.5rem; margin: 0 0 1rem; }
ul { list-style: none; margin: 0; padding: 0; }
a { display: block; padding: .7rem 0; color: inherit; text-decoration: none; border-bottom: 1px solid color-mix(in srgb, currentColor 15%, transparent); }
a:hover b { text-decoration: underline; }
span { display: block; opacity: .7; font-size: .9rem; }
</style>
</head>
<body>
<h1>Rais lab</h1>
<ul>
<li><a href="/telegram"><b>Telegram</b><span>Private chats and groups</span></a></li>
${LAB_PEOPLE.map(row).join('\n')}
</ul>
</body>
</html>
`;

export interface LabPage {
  port: number;
  close: () => Promise<void>;
}

/** Nothing on the lab's own pages loads from, or sends to, another address. */
const POLICY = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' blob:; media-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const outsidePage = (address: string): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Outside the lab</title>
<style>:root { color-scheme: light dark; font: 16px/1.4 system-ui, sans-serif; } body { max-width: 34rem; margin: 0 auto; padding: 1.5rem 1rem; } h1 { font-size: 1.5rem; } code { overflow-wrap: anywhere; }</style>
</head><body><h1>Outside the lab</h1><p>Rais would open</p><p><code id="address">${escapeHtml(address)}</code></p></body></html>
`;

const id = z.number().int();
const saySchema = z.strictObject({
  as: z.string(),
  chat: id,
  text: z.string().max(4096),
  thread: id.optional(),
  replyTo: id.optional(),
  /** A message this person sees, passed on as theirs to forward. */
  forward: z.strictObject({ chat: id, id }).optional(),
  file: z.strictObject({ kind: z.enum(FILE_KINDS), name: z.string().min(1).max(255), type: z.string().max(200), base64: z.base64() }).optional(),
});
const pressSchema = z.strictObject({ as: z.string(), chat: id, id, data: z.string() });
const voteSchema = z.strictObject({ as: z.string(), chat: id, id, option: id });

class BadRequest extends Error {}

const personOf = (key: string | null): LabPerson => {
  const found = LAB_PEOPLE.find((each) => each.key === key || String(each.id) === key);
  if (found === undefined) throw new BadRequest('nobody in the lab is called that');
  return found;
};

async function jsonOf(request: IncomingMessage): Promise<unknown> {
  // A page of another site cannot send this type without asking first, and it is never given leave.
  if (request.headers['content-type']?.split(';')[0]?.trim() !== 'application/json') throw new BadRequest('the body has to be JSON');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > BODY_MAX) throw new BadRequest('the file is too large');
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new BadRequest('the body has to be JSON');
  }
}

function parsed<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) throw new BadRequest(`not valid: ${result.error.issues.map((issue) => issue.path.join('.') || 'body').join(', ')}`);
  return result.data;
}

/**
 * The lab's own pages: everybody with a link that opens the app as them, signed when it is pressed, the Telegram side
 * with what people see and do there, and the cost of the run.
 */
export async function startLabPage(options: LabPageOptions): Promise<LabPage> {
  const { telegram } = options;
  const telegramPage = readFileSync(path.join(SITE, 'telegram.html'), 'utf8');
  const telegramScript = readFileSync(path.join(SITE, 'telegram.js'), 'utf8');

  const chatFor = (person: LabPerson, chatId: number): number => {
    if (!telegram.chatsOf(person.id).some((chat) => chat.chatId === chatId)) throw new BadRequest('this person is not in the chat');
    return chatId;
  };
  const shown = (message: LabMessage) => ({ ...message, from: { id: message.from.id, name: message.from.name, bot: message.from.bot } });

  const say = (body: unknown) => {
    const { as, chat, text, thread, replyTo, forward, file } = parsed(saySchema, body);
    const person = personOf(as);
    chatFor(person, chat);
    if (forward !== undefined) {
      const source = telegram.visible(chatFor(person, forward.chat)).find((message) => message.id === forward.id);
      if (source === undefined) throw new BadRequest('there is no such message');
      const bytes = source.file === undefined ? undefined : telegram.file(source.file.id);
      return telegram.say(person.id, chat, source.text, {
        forwardFrom: source.forwardFrom ?? source.from.name,
        ...(thread === undefined ? {} : { threadId: thread }),
        ...(source.file === undefined || bytes === undefined ? {} : { file: { kind: source.file.kind, name: source.file.name, type: source.file.type, bytes } }),
      });
    }
    if (text.trim() === '' && file === undefined) throw new BadRequest('not valid: text');
    return telegram.say(person.id, chat, text, {
      ...(thread === undefined ? {} : { threadId: thread }),
      ...(replyTo === undefined ? {} : { replyTo }),
      ...(file === undefined ? {} : { file: { kind: file.kind, name: file.name, type: file.type, bytes: new Uint8Array(Buffer.from(file.base64, 'base64')) } }),
    });
  };

  const serve = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const send = (status: number, type: string, body: string | Uint8Array): void => {
      response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': POLICY, 'referrer-policy': 'no-referrer' }).end(body);
    };
    const html = (body: string): void => send(200, 'text/html; charset=utf-8', body);
    const json = (body: unknown): void => send(200, 'application/json; charset=utf-8', JSON.stringify(body));
    const redirect = (location: string): void => void response.writeHead(302, { location, 'cache-control': 'no-store' }).end();
    if (!localHost(request.headers.host)) return send(403, 'text/plain', 'Not the lab\n');
    await options.ready;
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const ask = (name: string): string | null => url.searchParams.get(name);

    if (request.method === 'POST') {
      const body = await jsonOf(request);
      if (url.pathname === '/api/say') return json(shown(say(body)));
      if (url.pathname === '/api/press') {
        const { as, chat, id: message, data } = parsed(pressSchema, body);
        const person = personOf(as);
        return json({ notice: await telegram.press(person.id, chatFor(person, chat), message, data) });
      }
      if (url.pathname === '/api/vote') {
        const { as, chat, id: message, option } = parsed(voteSchema, body);
        const person = personOf(as);
        telegram.vote(person.id, chatFor(person, chat), message, option);
        return json({});
      }
      return send(404, 'text/plain', 'Not found\n');
    }
    if (url.pathname.startsWith('/as/')) {
      const person = LAB_PEOPLE.find((each) => each.key === url.pathname.slice('/as/'.length));
      if (person !== undefined) return redirect(appLink(person, options, new Date()));
    }
    switch (url.pathname) {
      case '/':
        return html(page);
      case '/telegram':
        return html(telegramPage);
      case '/telegram.js':
        return send(200, 'text/javascript; charset=utf-8', telegramScript);
      case '/open': {
        const address = ask('url') ?? '';
        const inside = insideLab(address, options.appAddress, telegram.botUsername);
        return inside === null ? html(outsidePage(address)) : redirect(appLink(personOf(ask('as')), options, new Date(), inside));
      }
      case '/cost':
        return json(await options.cost());
      case '/api/people':
        return json(LAB_PEOPLE.map(({ key, id: person, name, role, position, country }) => ({ key, id: person, name, role, position, country })));
      case '/api/chats':
        return json(telegram.chatsOf(personOf(ask('as')).id));
      case '/api/messages':
        return json(telegram.visible(chatFor(personOf(ask('as')), Number(ask('chat')))).map(shown));
      case '/api/file': {
        const bytes = telegram.file(ask('id') ?? '');
        // Never shown as a page: a file is whatever a person or the bot sent.
        if (bytes !== undefined) return send(200, ask('type')?.match(/^(image\/(png|jpeg|gif|webp)|audio\/[a-z0-9.+-]+)$/)?.[0] ?? 'application/octet-stream', bytes);
      }
    }
    send(404, 'text/plain', 'Not found\n');
  };

  const server = createServer((request, response) => {
    serve(request, response).catch((error: unknown) => {
      if (response.headersSent) return void response.destroy();
      // The stand-in for Telegram explains a refusal in plain words; they hold no address and no key.
      const message = error instanceof Error ? error.message : 'failed';
      response.writeHead(400, { 'content-type': 'application/json; charset=utf-8', connection: 'close' }).end(JSON.stringify({ error: message }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, '127.0.0.1', resolve);
  });
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
