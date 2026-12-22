import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { escapeHtml } from '../src/text';
import { LAB_PEOPLE, type LabPerson } from './world/people';

export interface LabPageOptions {
  port: number;
  /** Where the app is, as the tester's browser reaches it. */
  appAddress: string;
  token: string;
}

/** A sign-in as Telegram makes it for a Mini App, signed with the lab's own bot token. */
export function signIn(person: LabPerson, token: string, now: Date): string {
  const [first, ...rest] = person.name.split(' ');
  const fields: Record<string, string> = {
    auth_date: String(Math.floor(now.getTime() / 1000)),
    query_id: `LAB${person.id}`,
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
export function appLink(person: LabPerson, options: Pick<LabPageOptions, 'appAddress' | 'token'>, now: Date): string {
  const launch = new URLSearchParams({ tgWebAppData: signIn(person, options.token, now), tgWebAppVersion: '9.1', tgWebAppPlatform: 'ios' });
  return `${options.appAddress}/app#${launch.toString()}`;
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
${LAB_PEOPLE.map(row).join('\n')}
</ul>
</body>
</html>
`;

export interface LabPage {
  port: number;
  close: () => Promise<void>;
}

/** The lab's front page: everybody with one link that opens the app as them, signed when it is pressed. */
export async function startLabPage(options: LabPageOptions): Promise<LabPage> {
  const server = createServer((request, response) => {
    const path = (request.url ?? '/').split('?')[0]!;
    const person = path.startsWith('/as/') ? LAB_PEOPLE.find((each) => each.key === path.slice('/as/'.length)) : undefined;
    if (person !== undefined) response.writeHead(302, { location: appLink(person, options, new Date()), 'cache-control': 'no-store' }).end();
    else if (path === '/') response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(page);
    else response.writeHead(404, { 'content-type': 'text/plain' }).end('Not found\n');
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
