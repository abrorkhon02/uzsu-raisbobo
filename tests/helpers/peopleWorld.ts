import type { AccessRegister } from '../../src/accessRegister';
import type { TitledPlace } from '../../src/positions/types';
import { send, type Raw } from './answerPageWeb';
import { signed, startChatServer, type Started } from './chatWeb';
import { GROUP_ID, TG, type Harness } from './harness';
import { user } from './telegram';

// The people the page and picture calls are tested with, asked over HTTP the way the page asks. Invented people.

export const MEMBERS = -1001000000400;
export const UK_GROUP = -1001000000500;
export const OWNER = TG.amina;
export const LENA = user(7107, 'Lena'); // leads Germany, by the files
export const OYBEK = user(7110, 'Oybek'); // leads the UK, by the files
export const FARIDA = user(7111, 'Farida'); // executive of the finance of Germany
export const RUSTAM = user(7112, 'Rustam'); // the other executive of the finance of Germany
export const MALIKA = user(7113, 'Malika'); // officer of the finance of Germany
export const NODIR = user(7114, 'Nodir'); // officer of the finance of Germany, in the member group alone
export const KAMILA = user(7115, 'Kamila'); // in the exec group of Germany, without a position
export const SABINA = user(7116, 'Sabina'); // in the member group, without a position
export const STRANGER = user(7199, 'Umar'); // in no group

export const REFUSED = [403, { state: 'not_available' }];
export const BUSY = [503, { state: 'busy' }];
export const LIMITED = [429, { state: 'rate_limited', notice: 'limit' }];

export const REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'uk-exec', chatId: UK_GROUP, country: 'UK', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [OWNER.id, LENA.id, OYBEK.id],
  brief: [],
  mail: new Map(),
  owner: OWNER.id,
  members: { dailyRequests: 200, maxAnswerTokens: 400 },
  leaders: [{ telegramId: LENA.id, country: 'DE' }, { telegramId: OYBEK.id, country: 'UK' }],
  globalRoles: [{ telegramId: OWNER.id, level: 'chairperson', team: 'leadership' }],
};
const PEOPLE = [LENA, OYBEK].map(({ id, first_name: name }) => ({ name: `${name} Weber`, telegramId: id, linearEmail: `${name.toLowerCase()}@uzsu.example` }));

const FINANCE: TitledPlace = { country: 'DE', rank: 'officer', team: 'finance-coop', title: null };

/** Confirms a position of the finance of Germany, or of `wish`, for somebody; its id. */
export async function confirmed({ app }: Harness, { id }: { id: number }, wish: Partial<TitledPlace> = {}): Promise<string> {
  const claimed = await app.positionDesk.claim(id, { ...FINANCE, ...wish });
  if (claimed.outcome !== 'claimed') throw new Error(claimed.outcome);
  const done = await app.positionDesk.confirm(OWNER.id, claimed.position.id);
  if (done.outcome !== 'confirmed') throw new Error(done.outcome);
  return claimed.position.id;
}

export async function startPeople(): Promise<Started> {
  const started = await startChatServer({ register: REGISTER, people: PEOPLE, pages: true });
  const { h } = started;
  for (const { id } of [OWNER, LENA, FARIDA, RUSTAM, MALIKA, KAMILA]) h.tg.setStatus(GROUP_ID, id, 'member');
  h.tg.setStatus(UK_GROUP, OYBEK.id, 'member');
  for (const { id } of [NODIR, SABINA]) h.tg.setStatus(MEMBERS, id, 'member');
  for (const { id, first_name } of [OWNER, LENA, OYBEK, FARIDA, RUSTAM, MALIKA, NODIR, KAMILA]) h.tg.accounts.set(id, { first_name, last_name: 'Karimov' });
  await h.rawStore.saveMemberDetails({ telegramId: OWNER.id, fullName: 'Amina Saidova', email: 'amina@uzsu.example', position: 'Chair', now: h.now.value });
  await h.app.positions.load();
  await h.app.positions.fill();
  for (const executive of [FARIDA, RUSTAM]) await confirmed(h, executive, { rank: 'executive' });
  for (const officer of [MALIKA, NODIR]) await confirmed(h, officer);
  return started;
}

/** Ends every position of somebody, as whoever stands above them does. */
export async function ends({ app, rawStore }: Harness, { id }: { id: number }): Promise<void> {
  for (const position of await rawStore.positions.of(id)) {
    if (position.state === 'confirmed') await app.positionDesk.end(OWNER.id, position.id);
  }
}

let client = 0;
/** An address of its own for each call, so that only the limits of the person count. */
export function address(): string {
  client += 1;
  return `203.0.${client >> 8}.${client & 255}`;
}

export const ask = ({ h, port }: Started, { id }: { id: number }, action: string, body: Record<string, unknown> = {}): Promise<Raw> =>
  send(port, 'POST', `/api/chat/${action}`, JSON.stringify({ ...body, initData: signed(h, id) }), { 'content-type': 'application/json', 'x-real-ip': address() });

export async function call(started: Started, who: { id: number }, action: string, body: Record<string, unknown> = {}): Promise<[number, unknown]> {
  const res = await ask(started, who, action, body);
  return [res.status, JSON.parse(res.body)];
}

export interface Listed {
  key: string;
  name: string;
  face: unknown;
  mayRemove: boolean;
}

/** The entries of the page as this person reads them, by first name. */
export async function listed(started: Started, who: { id: number }): Promise<Record<string, Listed>> {
  const [status, body] = await call(started, who, 'people');
  if (status !== 200) throw new Error(`people answered ${status}`);
  return Object.fromEntries((body as { people: Listed[] }).people.map((person) => [person.name.split(' ')[0]!, person]));
}
