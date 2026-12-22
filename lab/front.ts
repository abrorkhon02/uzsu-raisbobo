import { readFileSync } from 'node:fs';
import { createServer, request as forward, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { localHost } from './network';

// The tester's side of the app. The app's own server names two places outside this machine: Telegram's script in its
// pages and Google in the calendar redirect. This server stands in front of it and replaces both, so a browser that
// opens the lab has no reason to leave it either.

const TELEGRAM_SCRIPT = 'https://telegram.org/js/telegram-web-app.js';
const STAND_IN = '/lab/web-app.js';
const PASSED_ON = ['set-cookie', 'content-type', 'cache-control', 'referrer-policy', 'x-content-type-options', 'content-disposition', 'retry-after', 'etag', 'accept-ranges', 'content-range'] as const;

export interface FrontOptions {
  port: number;
  /** The port of the app's own server. A promise holds every request back until the app behind it is ready. */
  appPort: number | Promise<number>;
  /** The front page of the lab, as the tester's browser reaches it. */
  labAddress: string;
}

export interface Front {
  port: number;
  close: () => Promise<void>;
}

async function bodyOf(message: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of message) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** The policy of a page without the outside sources it names. */
const localPolicy = (policy: string): string =>
  policy
    .split(';')
    .map((rule) => rule.trim().split(/\s+/).filter((word) => !word.startsWith('https:')))
    .map((words) => (words.length === 1 && words[0] !== '' ? [...words, "'none'"] : words).join(' '))
    .join('; ');

export async function startFront(options: FrontOptions): Promise<Front> {
  const script = readFileSync(path.join(__dirname, 'site/web-app.js'), 'utf8').replace('__LAB_ADDRESS__', options.labAddress);

  const answer = async (reply: IncomingMessage, response: ServerResponse): Promise<void> => {
    const headers: Record<string, string | string[]> = {};
    for (const name of PASSED_ON) if (reply.headers[name] !== undefined) headers[name] = reply.headers[name];
    const policy = reply.headers['content-security-policy'];
    if (typeof policy === 'string') headers['content-security-policy'] = localPolicy(policy);
    const { location } = reply.headers;
    if (location !== undefined) headers.location = location.startsWith('/') && !location.startsWith('//') ? location : `${options.labAddress}/open?${new URLSearchParams({ url: location }).toString()}`;
    if (reply.headers['content-type']?.startsWith('text/html') === true) {
      const html = (await bodyOf(reply)).toString('utf8').replaceAll(TELEGRAM_SCRIPT, STAND_IN);
      response.writeHead(reply.statusCode ?? 502, { ...headers, 'cache-control': 'no-store' }).end(html);
      return;
    }
    if (reply.headers['content-length'] !== undefined) headers['content-length'] = reply.headers['content-length'];
    response.writeHead(reply.statusCode ?? 502, headers);
    reply.pipe(response);
  };

  const server = createServer((request, response) => {
    if (!localHost(request.headers.host)) {
      response.writeHead(403, { 'content-type': 'text/plain' }).end('Not the lab\n');
      return;
    }
    void Promise.resolve(options.appPort).then((appPort) => pass(request, response, appPort));
  });

  const pass = (request: IncomingMessage, response: ServerResponse, appPort: number): void => {
    // Somebody may have given up while waiting.
    if (response.destroyed) return;
    if (request.url === STAND_IN) {
      response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' }).end(script);
      return;
    }
    const failed = (): void => {
      if (response.headersSent) response.destroy();
      else response.writeHead(502, { 'content-type': 'text/plain' }).end('The app did not answer\n');
    };
    // The answer to HEAD and to a cached page has to match what this server rewrites, so neither is passed on.
    const { 'if-none-match': _, 'accept-encoding': __, ...headers } = request.headers;
    const outgoing = forward({ host: '127.0.0.1', port: appPort, method: request.method, path: request.url, headers }, (reply) => {
      reply.on('error', failed);
      answer(reply, response).catch(failed);
    });
    outgoing.on('error', failed);
    response.on('close', () => outgoing.destroy());
    request.pipe(outgoing);
  };
  server.requestTimeout = 0;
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
