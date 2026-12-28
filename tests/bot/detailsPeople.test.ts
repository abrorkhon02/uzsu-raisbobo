import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { encryptForUser } from '../../src/calendar/crypto';
import type { LinearUser } from '../../src/linear/types';
import { syncRegisterFromLinear } from '../../src/register/seed';
import type { NewRegisterPerson } from '../../src/store/types';
import { loadSummaryRoles } from '../../src/summaries/chatSummaries';
import { detailsCall } from '../../src/web/details';
import { rostersOf } from '../helpers/context';
import { ACCOUNT_EMAIL, ADMIN_ID, FakeGoogle, FULL_SCOPE, testSettings } from '../helpers/fakeGoogle';
import { FakeLinear, USERS } from '../helpers/fakeLinear';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, chatMemberUpdate, groupText, privateText, user } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

/** The UK leadership group; every person, name and address here is invented. */
const UK = -1001000000500;
const DE_MEMBERS = -1001000000400;
const REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec', linearTeams: ['OPS', 'IT'] },
    { key: 'uk-leaders', chatId: UK, country: 'UK', kind: 'exec' },
    { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 100, maxAnswerTokens: 400 },
};
const OFFICER = TG.member;
const START = '2026-11-09T10:00:00+01:00';
const DO_IT = '✅ Do it';
/** Telegram ids of people who never write in these tests. */
const LOLA = 7101;
const OTHER = 7102;
const THIRD = 7103;

interface Rig {
  h: Harness;
  google: FakeGoogle;
  linear: FakeLinear;
}

async function rig(linearUsers: LinearUser[] = []): Promise<Rig> {
  const google = new FakeGoogle();
  const settings = testSettings();
  const linear = new FakeLinear({ users: [...USERS, ...linearUsers], members: { 'team-ops': ['lu-amina', ...linearUsers.map((user) => user.id)], 'team-it': ['lu-bek'] } });
  const h = await createHarness({ register: REGISTER, linearClient: linear, calendar: { settings, fetch: google.fetch, sleep: () => Promise.resolve() } });
  h.tg.setStatus(UK, TG.amina.id, 'member');
  const at = h.now.value;
  await h.rawStore.saveCalendarAccount({ telegramUserId: ADMIN_ID, googleEmail: ACCOUNT_EMAIL, refreshTokenEnc: encryptForUser(settings.key, ADMIN_ID, 'refresh-seeded'), scopes: FULL_SCOPE, connectedAt: at, updatedAt: at });
  return { h, google, linear };
}

async function entry(h: Harness, name: string, fields: Partial<NewRegisterPerson> = {}): Promise<void> {
  expect(await h.rawStore.insertRegisterPerson({ name, source: 'people', now: h.now.value, ...fields })).not.toBeNull();
}

const form = (h: Harness, telegramId: number, fullName: string, email: string, position = 'Volunteer'): Promise<void> =>
  h.rawStore.saveMemberDetails({ telegramId, fullName, email, position, now: h.now.value });

async function joins(h: Harness, chatId: number, telegramId: number, profile?: { firstName: string; username: string }): Promise<void> {
  await h.rawStore.recordGroupMembership({ chatId, telegramId, status: 'member', source: 'import', at: h.now.value, allowNewPerson: profile !== undefined, ...(profile === undefined ? {} : { profile }) });
}

/** An entry whose Telegram id came from its username alone, taken by the account that holds it now. */
async function entryTakenByUsername(h: Harness, name: string, email: string, telegramId: number): Promise<void> {
  await entry(h, name, { email, telegramUsername: 'taken_handle' });
  await joins(h, GROUP_ID, telegramId, { firstName: 'Someone', username: 'taken_handle' });
  expect((await h.rawStore.findRegisterPersonByContact({ telegramId }))?.name).toBe(name);
}

/** No register entry is made of this first name. */
const NO_NAME = '@flower';

/** A person joins a group and sends the form. */
async function newcomer(h: Harness, chatId: number, telegramId: number, name: string, email: string, position = 'Volunteer', firstName = NO_NAME): Promise<void> {
  h.tg.setStatus(chatId, telegramId, 'member');
  await h.send(chatMemberUpdate(chatId, user(telegramId, firstName), 'left', 'member'));
  expect(await detailsCall(h.app.answerDeps, 'save', telegramId, { name, email, position })).toEqual({ kind: 'ok', body: { state: 'saved', waiting: false } });
  const entered = await h.rawStore.findRegisterPersonByContact({ telegramId });
  expect(entered?.name).toBe(firstName === NO_NAME ? undefined : firstName);
}

const ukRole = (h: Harness, name: string): Promise<unknown> =>
  h.rawStore.replaceStructureRoles('UK', [{ name, branch: 'UK', team: 'leadership', role: 'Deputy', level: 'branch-leadership', toConfirm: false }], h.now.value, h.now.value);

/** Amina asks in a private chat, or in the given group; the model calls one tool. Returns the tool's answer. */
async function ask(h: Harness, name: string, input: unknown, chatId?: number, said = 'please'): Promise<Record<string, unknown>> {
  h.model.script(tool(name, input), text('Done.'));
  await h.send(chatId === undefined ? privateText(TG.amina, said) : groupText(TG.amina, chatId, `${BOT_MENTION} ${said}`));
  return JSON.parse(h.model.toolResults(h.model.requests.length - 1)[0]!.content as string) as Record<string, unknown>;
}

const lastCard = (h: Harness, chatId: number) => h.tg.cardsIn(chatId).at(-1)!;
const peopleLine = (cardText: string): string => cardText.split('\n').find((row) => row.startsWith('Invitees: '))!.slice('Invitees: '.length);

/** Schedules a meeting with these invitees: who the card names and which addresses Google got, or the refusal's first sentence. */
async function invite(r: Rig, invitees: string[], chatId?: number): Promise<{ card: string; sent: string[] } | string> {
  const answer = await ask(r.h, 'create_meeting', { title: 'Planning', start: START, invitees }, chatId);
  if (answer.error !== undefined) return (answer.error as string).split(' Ask the person')[0]!;
  const card = lastCard(r.h, chatId ?? TG.amina.id);
  await r.h.press(TG.amina, card, DO_IT);
  const event = [...r.google.events.values()].at(-1)!;
  return { card: peopleLine(card.text), sent: (event.attendees as { email: string }[]).map((attendee) => attendee.email) };
}

type Found = { name: string; register_name?: string; role: string | null; register_role?: string | null; email: string | null; in_register?: boolean };
const found = async (h: Harness, input: unknown, chatId?: number): Promise<Found[]> =>
  ((await ask(h, 'find_people', input, chatId)).people as Found[]).map(({ name, register_name, role, register_role, email, in_register }) => ({
    name,
    ...(register_name === undefined ? {} : { register_name }),
    role,
    ...(register_role === undefined ? {} : { register_role }),
    email,
    ...(in_register === undefined ? {} : { in_register }),
  }));

describe('inviting people who filled in the details form', () => {
  it('sends the invitation to the typed address of a person given by name, @username, "me" or chat', async () => {
    const r = await rig();
    await entry(r.h, 'Lola', { email: 'lola.old@example.org', telegramId: LOLA, telegramUsername: 'lola_n' });
    await form(r.h, LOLA, 'Lola Nazarova', 'lola@example.org');
    await entry(r.h, 'Amina', { email: 'amina.old@example.org', telegramId: TG.amina.id });
    await form(r.h, TG.amina.id, 'Amina Karimova', 'amina@example.org');
    await joins(r.h, UK, LOLA);

    const lola = { card: 'Lola Nazarova', sent: ['lola@example.org'] };
    expect(await invite(r, ['Lola Nazarova'], UK)).toEqual(lola);
    expect(await invite(r, ['lola'], UK)).toEqual(lola);
    expect(await invite(r, ['@lola_n'], UK)).toEqual(lola);
    // The bot counts Amina, who writes in the group, as a member too.
    expect(await invite(r, ['chat:this'], UK)).toEqual({ card: 'Amina Karimova, Lola Nazarova', sent: ['amina@example.org', 'lola@example.org'] });
    expect(await invite(r, ['me'], UK)).toEqual({ card: 'Amina Karimova', sent: ['amina@example.org'] });
  });

  it('shows a person whose only address is a typed one on the card like any other', async () => {
    const r = await rig();
    await entry(r.h, 'Timur', { email: 'timur@example.org' });
    await entry(r.h, 'Lola', { telegramId: LOLA });
    await form(r.h, LOLA, 'Lola Nazarova', 'lola@example.org');

    expect(await invite(r, ['Timur', 'Lola'], GROUP_ID)).toEqual({ card: 'Timur, Lola Nazarova', sent: ['timur@example.org', 'lola@example.org'] });
    expect(await invite(r, ['Timur', 'Lola'])).toEqual({ card: 'Timur (timur@example.org), Lola Nazarova (lola@example.org)', sent: ['timur@example.org', 'lola@example.org'] });
  });

  it('invites a person without a register entry as "me" and as a chat member', async () => {
    const r = await rig();
    await form(r.h, TG.amina.id, 'Amina Karimova', 'amina@example.org');
    await form(r.h, LOLA, 'Lola Nazarova', 'lola@example.org');
    await joins(r.h, UK, LOLA);

    expect(await invite(r, ['me'], UK)).toEqual({ card: 'Amina Karimova', sent: ['amina@example.org'] });
    // Writing in the group gave Amina an entry from her Telegram profile; Lola never wrote.
    expect(await invite(r, ['chat:this'], UK)).toEqual({ card: 'Amina Karimova, Lola Nazarova (name not confirmed)', sent: ['amina@example.org', 'lola@example.org'] });
  });

  it('finds a person to remove under the address the invitation went to before the form', async () => {
    const r = await rig();
    await entry(r.h, 'Lola', { email: 'lola.old@example.org', telegramId: LOLA });
    await entry(r.h, 'Timur', { email: 'timur@example.org' });
    await invite(r, ['Lola', 'Timur'], GROUP_ID);
    await form(r.h, LOLA, 'Lola Nazarova', 'lola@example.org');

    expect(await ask(r.h, 'update_meeting', { meeting: 'Planning', remove_invitees: ['Lola'] }, GROUP_ID)).toEqual({ status: 'awaiting_confirmation' });
    expect(lastCard(r.h, GROUP_ID).text).toBe('Change a meeting\n\nPlanning\nRemove: Lola Nazarova');
    await r.h.press(TG.amina, lastCard(r.h, GROUP_ID), DO_IT);
    expect([...r.google.events.values()][0]!.attendees).toEqual([{ email: 'timur@example.org' }]);
  });

  it('keeps the address of an entry tied to the account by its username when the chat is removed', async () => {
    const r = await rig();
    await entryTakenByUsername(r.h, 'Lola Nazarova', 'real@example.org', OTHER);
    await joins(r.h, UK, OTHER);
    await form(r.h, OTHER, 'Mirza Aliev', 'claimed@example.org');
    await form(r.h, TG.amina.id, 'Amina Karimova', 'amina@example.org');
    expect(await invite(r, ['Lola Nazarova', 'me'], UK)).toEqual({ card: 'Lola Nazarova, Amina Karimova', sent: ['real@example.org', 'amina@example.org'] });

    expect(await ask(r.h, 'update_meeting', { meeting: 'Planning', remove_invitees: ['chat:this'] }, UK)).toEqual({ status: 'awaiting_confirmation' });
    await r.h.press(TG.amina, lastCard(r.h, UK), DO_IT);

    expect([...r.google.events.values()][0]!.attendees).toEqual([{ email: 'real@example.org' }]);
  });

  it('names an attendee by the form on a cancel card in a group, never by the typed address', async () => {
    const r = await rig();
    await entry(r.h, 'Lola', { telegramId: LOLA });
    await form(r.h, LOLA, 'Lola Nazarova', 'lola@example.org');
    await invite(r, ['Lola'], GROUP_ID);

    await ask(r.h, 'cancel_meeting', { meeting: 'Planning' }, GROUP_ID);

    expect(peopleLine(lastCard(r.h, GROUP_ID).text)).toBe('Lola Nazarova');
  });
});

describe('inviting a newcomer by the name in their form', () => {
  const ZARINA = 'zarina@example.org';

  describe.each([
    ['whose Telegram name made a register entry', 'Zarina'],
    ['without a register entry', NO_NAME],
  ])('%s', (_name, firstName) => {
    it('gets it at the typed address while in a team group, and the card says nobody confirmed the name', async () => {
      const r = await rig();
      await newcomer(r.h, UK, LOLA, 'Zarina Usmonova', ZARINA, 'Volunteer', firstName);

      expect(await invite(r, ['Zarina'], GROUP_ID)).toEqual({ card: 'Zarina Usmonova (name not confirmed)', sent: [ZARINA] });
      expect(await invite(r, ['zarina usmonova'])).toEqual({ card: 'Zarina Usmonova (name not confirmed) (zarina@example.org)', sent: [ZARINA] });
    });

    it('is not found after leaving the team group', async () => {
      const r = await rig();
      await newcomer(r.h, UK, LOLA, 'Zarina Usmonova', ZARINA, 'Volunteer', firstName);
      await r.h.send(chatMemberUpdate(UK, user(LOLA, firstName), 'member', 'left'));

      expect(await invite(r, ['Zarina Usmonova'], GROUP_ID)).toBe('"Zarina Usmonova" is not in the people register.');
    });

    it('does not contest a register name', async () => {
      const r = await rig();
      await entry(r.h, 'Zarina Usmonova', { email: 'real@example.org' });
      await newcomer(r.h, UK, LOLA, 'Zarina Usmonova', ZARINA, 'Volunteer', firstName);

      expect(await invite(r, ['Zarina Usmonova'], GROUP_ID)).toEqual({ card: 'Zarina Usmonova', sent: ['real@example.org'] });
    });
  });

  it('does not find a person who is in a members group only', async () => {
    const r = await rig();
    await newcomer(r.h, DE_MEMBERS, LOLA, 'Zarina Usmonova', ZARINA);

    expect(await invite(r, ['Zarina Usmonova'], GROUP_ID)).toBe('"Zarina Usmonova" is not in the people register.');
  });

  it.each([
    ['both in a team group', UK],
    ['only one of them in a team group', DE_MEMBERS],
  ])('refuses a name that two forms give, %s', async (_name, second) => {
    const r = await rig();
    await newcomer(r.h, UK, LOLA, 'Zarina Usmonova', ZARINA);
    await newcomer(r.h, second, OTHER, 'Zarina Karimova', 'karimova@example.org');

    expect(await invite(r, ['Zarina'], GROUP_ID)).toBe('"Zarina" matches several people: Zarina Usmonova, Zarina Karimova.');
  });

  it.each([
    ['the exact name', 'Zarina Usmonova'],
    ['a fuller name', 'Zarina'],
  ])('never changes whom a register name reaches when the form gives %s', async (_name, registered) => {
    const r = await rig();
    await entry(r.h, registered, { email: 'real@example.org', country: 'DE' });
    await newcomer(r.h, UK, LOLA, 'Zarina Usmonova', ZARINA);

    // The newcomer's group is the UK one, and the register person is not of that branch.
    expect(await invite(r, ['Zarina Usmonova'], UK)).toEqual({ card: registered, sent: ['real@example.org'] });
    expect(await invite(r, ['Zarina'], UK)).toEqual({ card: registered, sent: ['real@example.org'] });
  });

  it('does not take the name of a register person without an email', async () => {
    const r = await rig();
    await entry(r.h, 'Zarina Usmonova', { source: 'telegram', telegramId: OTHER });
    await newcomer(r.h, UK, LOLA, 'Zarina Usmonova', ZARINA);

    expect(await invite(r, ['Zarina Usmonova'], GROUP_ID)).toBe('"Zarina Usmonova" matches several people: Zarina Usmonova, Zarina Usmonova (not in the register).');
  });

  it('does not take the invitation of a misspelled register name by typing the first name alone', async () => {
    const r = await rig();
    await entry(r.h, 'Zarina Aliyeva', { email: 'real@example.org' });
    await newcomer(r.h, UK, LOLA, 'Zarina', ZARINA);

    expect(await invite(r, ['Zarina Alieva'], GROUP_ID)).toBe('"Zarina Alieva" is not in the people register.');
  });

  it('stays ambiguous beside someone who typed only the first name', async () => {
    const r = await rig();
    await newcomer(r.h, UK, LOLA, 'Zarina Usmonova', ZARINA);
    await newcomer(r.h, UK, OTHER, 'Zarina', 'other@example.org');

    expect(await invite(r, ['Zarina Usmonova'], GROUP_ID)).toBe('"Zarina Usmonova" matches several people: Zarina Usmonova, Zarina.');
  });

  it('finds an account that only a username ties to an entry by its typed name, and the entry by its own', async () => {
    const r = await rig();
    await entryTakenByUsername(r.h, 'Lola Nazarova', 'real@example.org', OTHER);
    await form(r.h, OTHER, 'Mirza Aliev', 'mirza@example.org');

    expect(await invite(r, ['Mirza'], GROUP_ID)).toEqual({ card: 'Mirza Aliev (registered as Lola Nazarova)', sent: ['mirza@example.org'] });
    expect(await invite(r, ['Lola'], GROUP_ID)).toEqual({ card: 'Lola Nazarova', sent: ['real@example.org'] });
  });
});

describe('two people who typed one address', () => {
  it('are both named on the card of the one invitation, when scheduling and when cancelling', async () => {
    const r = await rig();
    for (const [id, name] of [[LOLA, 'Lola'], [OTHER, 'Mirza']] as const) {
      await entry(r.h, name, { telegramId: id });
      await form(r.h, id, name, 'office@example.org');
    }

    expect(await invite(r, ['Lola', 'Mirza'], GROUP_ID)).toEqual({ card: 'Lola, Mirza', sent: ['office@example.org'] });
    await ask(r.h, 'cancel_meeting', { meeting: 'Planning' }, GROUP_ID);
    expect(peopleLine(lastCard(r.h, GROUP_ID).text)).toBe('Lola, Mirza');
  });

  it.each<[string, number | undefined, string]>([
    ['a group', GROUP_ID, 'Lola Nazarova, Mirza, Lola Nazarova'],
    ['a private chat', undefined, 'Lola Nazarova (mirza@example.org), Mirza (mirza@example.org), Lola Nazarova (lola.old@example.org)'],
  ])('are both named on the card in %s when removing one takes the invitation of the other', async (_where, chatId, removed) => {
    const r = await rig();
    await entry(r.h, 'Lola', { email: 'lola.old@example.org', telegramId: LOLA });
    await entry(r.h, 'Mirza', { email: 'mirza@example.org', telegramId: OTHER });
    await invite(r, ['Lola', 'Mirza'], chatId);
    await form(r.h, LOLA, 'Lola Nazarova', 'mirza@example.org');

    expect(await ask(r.h, 'update_meeting', { meeting: 'Planning', remove_invitees: ['Lola'] }, chatId)).toEqual({ status: 'awaiting_confirmation' });

    expect(lastCard(r.h, chatId ?? TG.amina.id).text).toBe(`Change a meeting\n\nPlanning\nRemove: ${removed}`);
  });

  it('are told apart on the removal card when they typed one name too', async () => {
    const r = await rig();
    for (const [id, name] of [[LOLA, 'Lola'], [OTHER, 'Mirza']] as const) {
      await entry(r.h, name, { telegramId: id, telegramUsername: `${name.toLowerCase()}_x` });
      await form(r.h, id, 'Lola Nazarova', 'office@example.org');
    }
    await invite(r, ['@mirza_x', 'me@example.org'], GROUP_ID);

    await ask(r.h, 'update_meeting', { meeting: 'Planning', remove_invitees: ['@lola_x'] }, GROUP_ID);

    expect(lastCard(r.h, GROUP_ID).text).toBe('Change a meeting\n\nPlanning\nRemove: Lola Nazarova (registered as Lola), Lola Nazarova (registered as Mirza)');
  });
});

describe('a form that claims another person\'s name', () => {
  const REAL = 'real@example.org';
  const CLAIMED = 'claimed@example.org';

  it('makes the name ambiguous instead of taking the invitation of its holder', async () => {
    const r = await rig();
    await entry(r.h, 'Lola Nazarova', { email: REAL });
    await entry(r.h, 'Mirza', { telegramId: OTHER });
    await form(r.h, OTHER, 'Lola Nazarova', CLAIMED);

    expect(await invite(r, ['Lola Nazarova'], GROUP_ID)).toBe('"Lola Nazarova" matches several people: Lola Nazarova, Lola Nazarova (registered as Mirza).');
  });

  it('does not win by a fuller name than the register holds', async () => {
    const r = await rig();
    await entry(r.h, 'Lola', { email: REAL });
    await entry(r.h, 'Mirza', { telegramId: OTHER });
    await form(r.h, OTHER, 'Lola Nazarova', CLAIMED);

    expect(await invite(r, ['Lola Nazarova'], GROUP_ID)).toBe('"Lola Nazarova" matches several people: Lola, Lola Nazarova.');
  });

  it('does not contest a register name by a fuller profile name', async () => {
    const r = await rig();
    await entry(r.h, 'Lola', { email: REAL });
    await entry(r.h, 'Lola Nazarova', { telegramId: OTHER, source: 'telegram' });
    await joins(r.h, UK, OTHER);
    await form(r.h, OTHER, 'Mirza', CLAIMED);

    expect(await invite(r, ['Lola Nazarova'], GROUP_ID)).toEqual({ card: 'Lola', sent: [REAL] });
  });

  it('does not win by the branch of the chat', async () => {
    const r = await rig();
    await entry(r.h, 'Lola Nazarova', { email: REAL, country: 'DE' });
    await entry(r.h, 'Mirza', { telegramId: OTHER, country: 'UK' });
    await form(r.h, OTHER, 'Lola Nazarova', CLAIMED);

    expect(await invite(r, ['Lola Nazarova'], UK)).toBe('"Lola Nazarova" matches several people: Lola Nazarova, Lola Nazarova (registered as Mirza).');
  });

  it('does not win over a known person without an email', async () => {
    const r = await rig();
    await entry(r.h, 'Lola Nazarova', { telegramId: LOLA, source: 'telegram' });
    await entry(r.h, 'Mirza', { telegramId: OTHER, source: 'telegram' });
    await joins(r.h, UK, OTHER);
    await form(r.h, OTHER, 'Lola Nazarova', CLAIMED);

    expect(await invite(r, ['Lola Nazarova'], GROUP_ID)).toBe('"Lola Nazarova" matches several people: Lola Nazarova, Lola Nazarova (registered as Mirza).');
  });

  it('does not win over a known person whose Telegram profile holds only part of the name', async () => {
    const r = await rig();
    await entry(r.h, 'Sardor', { telegramId: LOLA, source: 'telegram' });
    await entry(r.h, 'Mirza', { telegramId: OTHER, source: 'telegram' });
    await joins(r.h, UK, OTHER);
    await form(r.h, OTHER, 'Sardor Aliyev', CLAIMED);

    expect(await invite(r, ['Sardor Aliyev'], GROUP_ID)).toBe('"Sardor Aliyev" matches several people: Sardor Aliyev, Sardor.');
  });

  it('does not win over a person known by their form alone', async () => {
    const r = await rig();
    await form(r.h, LOLA, 'Lola Nazarova', REAL);
    await entry(r.h, 'Mirza', { telegramId: OTHER, source: 'telegram' });
    await joins(r.h, UK, OTHER);
    await form(r.h, OTHER, 'Lola Nazarova', CLAIMED);

    expect(await invite(r, ['Lola Nazarova'], GROUP_ID)).toBe('"Lola Nazarova" matches several people: Lola Nazarova (registered as Mirza), Lola Nazarova (not in the register).');
  });

  it('does not win over a person whose form is tied to an entry by their username alone', async () => {
    const r = await rig();
    await entryTakenByUsername(r.h, 'Timur Rashidov', 'timur@example.org', LOLA);
    await form(r.h, LOLA, 'Lola Nazarova', REAL);
    await entry(r.h, 'Mirza', { telegramId: OTHER, source: 'telegram' });
    await form(r.h, OTHER, 'Lola Nazarova', CLAIMED);

    expect(await invite(r, ['Lola Nazarova'], GROUP_ID)).toBe('"Lola Nazarova" matches several people: Lola Nazarova (registered as Mirza), Lola Nazarova (registered as Timur Rashidov).');
  });

  it('is not held up by a namesake who typed another full name', async () => {
    const r = await rig();
    await joins(r.h, GROUP_ID, LOLA, { firstName: 'Lola', username: 'lola_one' });
    await form(r.h, LOLA, 'Lola Nazarova', REAL);
    await joins(r.h, GROUP_ID, OTHER, { firstName: 'LOLA!', username: 'lola_two' });
    await form(r.h, OTHER, 'Lola Karimova', 'karimova@example.org');

    expect(await invite(r, ['Lola Nazarova'], GROUP_ID)).toEqual({ card: 'Lola Nazarova (name not confirmed)', sent: [REAL] });
  });

  it('is told apart from the holder of the name, who shows with the @username', async () => {
    const r = await rig();
    await entry(r.h, 'Lola Nazarova', { email: REAL, telegramUsername: 'lola_n' });
    await entry(r.h, 'Mirza', { telegramId: OTHER, telegramUsername: 'mirza_a' });
    await form(r.h, OTHER, 'Lola Nazarova', CLAIMED);

    expect(await invite(r, ['Lola Nazarova'])).toBe('"Lola Nazarova" matches several people: Lola Nazarova (@lola_n), Lola Nazarova (registered as Mirza).');
  });

  it('leaves the holder of the full name alone when the form gives only part of it', async () => {
    const r = await rig();
    await entry(r.h, 'Lola Nazarova', { email: REAL });
    await entry(r.h, 'Mirza', { telegramId: OTHER, source: 'telegram' });
    await form(r.h, OTHER, 'Lola', CLAIMED);

    expect(await invite(r, ['Lola Nazarova'], GROUP_ID)).toEqual({ card: 'Lola Nazarova', sent: [REAL] });
  });

  it('does not count, by name or @username, while only a username ties the account to the entry', async () => {
    const r = await rig();
    await entryTakenByUsername(r.h, 'Lola Nazarova', REAL, OTHER);
    await form(r.h, OTHER, 'Lola Nazarova', CLAIMED);

    expect(await invite(r, ['Lola Nazarova'], GROUP_ID)).toEqual({ card: 'Lola Nazarova', sent: [REAL] });
    expect(await invite(r, ['@taken_handle'], GROUP_ID)).toEqual({ card: 'Lola Nazarova', sent: [REAL] });
  });

  it('gets the invitation of a chat member under its own typed name, whatever entry its username took', async () => {
    const r = await rig();
    await entryTakenByUsername(r.h, 'Lola Nazarova', REAL, OTHER);
    await joins(r.h, UK, OTHER);
    await form(r.h, OTHER, 'Mirza Aliev', CLAIMED);
    await form(r.h, TG.amina.id, 'Amina Karimova', 'amina@example.org');

    expect(await invite(r, ['chat:this'], UK)).toEqual({ card: 'Amina Karimova, Mirza Aliev (registered as Lola Nazarova)', sent: ['amina@example.org', CLAIMED] });
  });
});

describe('a person the asker never named', () => {
  it.each([
    ['@username', ['@mirza_m'], 'Lola Nazarova (registered as Mirza)', ['lola@example.org']],
    ['everyone in this chat', ['chat:this'], 'Amina Karimova, Lola Nazarova (registered as Mirza)', ['amina@example.org', 'lola@example.org']],
  ])('is shown with the register name on a group card when invited by %s', async (_name, invitees, card, sent) => {
    const r = await rig();
    await entry(r.h, 'Mirza', { telegramId: OTHER, telegramUsername: 'mirza_m' });
    await form(r.h, OTHER, 'Lola Nazarova', 'lola@example.org');
    await form(r.h, TG.amina.id, 'Amina Karimova', 'amina@example.org');
    await joins(r.h, UK, OTHER);

    expect(await invite(r, invitees, UK)).toEqual({ card, sent });
  });
});

describe('inviting a leadership group', () => {
  it('uses the form of a role holder linked to their entry', async () => {
    const r = await rig();
    await entry(r.h, 'Lola Nazarova', { email: 'lola.old@example.org', telegramId: LOLA });
    await form(r.h, LOLA, 'Lola N.', 'lola@example.org');
    await ukRole(r.h, 'Lola Nazarova');

    expect(await invite(r, ['group:UK leadership'], UK)).toEqual({ card: 'Lola N. (registered as Lola Nazarova)', sent: ['lola@example.org'] });
  });

  it('finds an unlinked role holder by register name and address only, whatever anyone typed', async () => {
    const r = await rig();
    // The role names "Lola Nazarova"; the register holds her as "Lola", so the role is not linked.
    await entry(r.h, 'Lola', { email: 'lola.old@example.org', telegramId: LOLA });
    await form(r.h, LOLA, 'Lola Nazarova', 'lola@example.org');
    await entry(r.h, 'Mirza', { email: 'mirza@example.org', telegramId: OTHER });
    await form(r.h, OTHER, 'Lola Nazarova', 'claimed@example.org');
    await ukRole(r.h, 'Lola Nazarova');

    expect(await invite(r, ['group:UK leadership'], UK)).toEqual({ card: 'Lola', sent: ['lola.old@example.org'] });
  });

  it('refuses an unlinked role holder whose only address is a typed one', async () => {
    const r = await rig();
    await entry(r.h, 'Lola', { telegramId: LOLA });
    await form(r.h, LOLA, 'Lola Nazarova', 'lola@example.org');
    await ukRole(r.h, 'Lola Nazarova');

    expect(await invite(r, ['group:UK leadership'], UK)).toBe('"group:UK leadership: Lola Nazarova" (Lola) has no email in the register.');
  });

  it('does not take a self-named profile for a role holder because its owner typed an address', async () => {
    const r = await rig();
    await entry(r.h, 'Lola Nazarova', { telegramId: OTHER, source: 'telegram' });
    await form(r.h, OTHER, 'Lola Nazarova', 'claimed@example.org');
    await ukRole(r.h, 'Lola Nazarova');

    expect(await invite(r, ['group:UK leadership'], UK)).toBe('"group:UK leadership: Lola Nazarova" is not in the people register.');
  });
});

describe('find_people with typed details', () => {
  it('shows the typed name, position and email first, with the register name beside it', async () => {
    const { h } = await rig();
    await entry(h, 'Lola', { email: 'lola.old@example.org', role: 'Helper', telegramId: LOLA });
    await form(h, LOLA, 'Lola Nazarova', 'lola@example.org', 'Event lead');

    expect(await found(h, { query: 'lola' })).toEqual([{ name: 'Lola Nazarova', register_name: 'Lola', role: 'Event lead', register_role: 'Helper', email: 'lola@example.org' }]);
  });

  it('gives the register role beside a typed one only where they differ, null for none', async () => {
    const { h } = await rig();
    for (const [id, name, role] of [[LOLA, 'Zarina One', 'Treasurer'], [OTHER, 'Zarina Two', null]] as const) {
      await entry(h, name, { telegramId: id, role });
      await form(h, id, name, `z${id}@example.org`, 'Treasurer');
    }

    expect(await found(h, { role: 'treasurer' })).toEqual([
      { name: 'Zarina One', role: 'Treasurer', email: 'z7101@example.org' },
      { name: 'Zarina Two', role: 'Treasurer', register_role: null, email: 'z7102@example.org' },
    ]);
  });

  it('keeps a typed email out of a group', async () => {
    const { h } = await rig();
    await entry(h, 'Lola', { telegramId: LOLA });
    await form(h, LOLA, 'Lola Nazarova', 'lola@example.org');
    await form(h, OTHER, 'Mirza Aliev', 'mirza@example.org');
    await joins(h, UK, OTHER);

    expect((await found(h, { query: 'Lola' }, UK))[0]!.email).toBe('private chat only');
    expect((await found(h, { chat: 'this' }, UK)).find((person) => person.name === 'Mirza Aliev')!.email).toBe('private chat only');
    expect(JSON.stringify(h.model.requests)).not.toContain('@example.org');
  });

  it('finds a person by the typed or the register name and position, combined with the other filters', async () => {
    const { h } = await rig();
    await entry(h, 'Lola', { role: 'Helper', team: 'InfoCom', telegramId: LOLA });
    await form(h, LOLA, 'L. Nazarova', 'lola@example.org', 'Event lead');
    const names = async (input: unknown): Promise<string[]> => (await found(h, input)).map((person) => person.name);

    for (const input of [{ query: 'nazarova' }, { query: 'Lola' }, { role: 'event' }, { role: 'helper' }, { query: 'nazarova', role: 'helper', team: 'infocom' }, { query: 'lola', role: 'event' }]) {
      expect([input, await names(input)]).toEqual([input, ['L. Nazarova']]);
    }
    for (const input of [{ query: 'nazarova', team: 'Legal' }, { query: 'nazarova', role: 'chair' }, { query: 'mirza', role: 'event' }]) {
      expect([input, await names(input)]).toEqual([input, []]);
    }
  });

  it('lists the register\'s own matches before typed ones, so typed names push nobody out of the 20 results', async () => {
    const { h } = await rig();
    for (let n = 10; n < 29; n += 1) await entry(h, `Zarina ${n}`);
    for (const id of [LOLA, OTHER]) {
      await entry(h, `Account ${id}`, { telegramId: id });
      await form(h, id, `A Zarina ${id}`, `a${id}@example.org`);
    }

    const names = (await found(h, { query: 'Zarina' })).map((person) => person.name);

    expect(names).toHaveLength(20);
    expect(names[0]).toBe('Zarina 10');
    expect(names[18]).toBe('Zarina 28');
    expect(names[19]).toBe('A Zarina 7101');
  });

  it('lists chat members known only by their form and counts the rest', async () => {
    const { h } = await rig();
    await entry(h, 'Lola', { telegramId: LOLA });
    await form(h, OTHER, 'Mirza Aliev', 'mirza@example.org', 'Designer');
    for (const id of [LOLA, OTHER, THIRD]) await joins(h, UK, id);

    const answer = await ask(h, 'find_people', { chat: 'this' }, UK);

    expect((answer.people as Found[]).map((person) => [person.name, person.role])).toEqual([['Amina', null], ['Lola', null], ['Mirza Aliev', 'Designer']]);
    expect([answer.members_known, answer.not_in_register]).toEqual([4, 1]);
  });

  it('gives the model no register role, team or country for an account that only a username ties to an entry', async () => {
    const { h } = await rig();
    await entry(h, 'Lola Nazarova', { telegramUsername: 'taken_handle', role: 'Treasurer', team: 'Legal', country: 'UK' });
    await joins(h, UK, OTHER, { firstName: 'Someone', username: 'taken_handle' });
    await form(h, OTHER, 'Mirza Aliev', 'mirza@example.org', 'Designer');
    await h.rawStore.recordChatMessage({ chatId: UK, conversationId: null, messageId: 1, threadId: null, senderId: TG.amina.id, senderName: 'Amina', chatTitle: 'Star Chamber', date: h.now.value, text: 'hello' });
    await joins(h, UK, TG.amina.id);
    h.model.script(text('One person.'));

    await h.send(privateText(TG.amina, 'who is in Star Chamber?'));

    const roster = JSON.parse(rostersOf(h.model.requests.at(-1)!)[0]!) as { people: Found[] };
    expect(roster.people.find((person) => person.name === 'Mirza Aliev')).toMatchObject({ register_name: 'Lola Nazarova', role: 'Designer', register_role: null, team: null });
    const listed = (await ask(h, 'find_people', { chat: 'this' }, UK)).people as Found[];
    expect(listed.find((person) => person.name === 'Mirza Aliev')).toMatchObject({ register_role: null, team: null, country: null });
  });

  it('gives the model the typed names of a group the message names, without emails', async () => {
    const { h } = await rig();
    await h.rawStore.recordChatMessage({ chatId: UK, conversationId: null, messageId: 1, threadId: null, senderId: TG.amina.id, senderName: 'Amina', chatTitle: 'Star Chamber', date: h.now.value, text: 'hello' });
    await joins(h, UK, TG.amina.id);
    await form(h, TG.amina.id, 'Amina Karimova', 'amina@example.org', 'Chair');
    h.model.script(text('One person.'));

    await h.send(privateText(TG.amina, 'who is in Star Chamber?'));

    const roster = rostersOf(h.model.requests.at(-1)!).join();
    expect((JSON.parse(roster) as { people: Found[] }).people).toMatchObject([{ name: 'Amina Karimova', role: 'Chair', register_role: null }]);
    expect(roster).not.toContain('@example.org');
  });

  it('lists newcomers of a team group after the register matches, marked, by name, position or both', async () => {
    const { h } = await rig();
    await newcomer(h, UK, LOLA, 'Zarina Aliyeva', 'aliyeva@example.org', 'Event lead');
    await newcomer(h, DE_MEMBERS, THIRD, 'Zarina Member', 'member@example.org', 'Event lead');
    await entry(h, 'Zarina Yusupova', { role: 'Event lead', email: 'yusupova@example.org', team: 'Legal', country: 'DE' });
    const newcomerFound = { name: 'Zarina Aliyeva', role: 'Event lead', register_role: null, email: 'aliyeva@example.org', in_register: false };
    const both = [{ name: 'Zarina Yusupova', role: 'Event lead', email: 'yusupova@example.org' }, newcomerFound];

    expect(await found(h, { query: 'zarina' })).toEqual(both);
    expect(await found(h, { role: 'event' })).toEqual(both);
    expect(await found(h, { query: 'aliyeva', role: 'event' })).toEqual([newcomerFound]);
    expect(await found(h, { query: 'aliyeva', role: 'chair' })).toEqual([]);
  });

  it('leaves newcomers out under a team or country filter', async () => {
    const { h } = await rig();
    await newcomer(h, UK, LOLA, 'Zarina Aliyeva', 'aliyeva@example.org');

    expect(await found(h, { query: 'zarina', country: 'UK' })).toEqual([]);
    expect(await found(h, { query: 'zarina', team: 'Legal' })).toEqual([]);
  });

  it('keeps the email of a newcomer out of a group', async () => {
    const { h } = await rig();
    await newcomer(h, UK, LOLA, 'Zarina Aliyeva', 'aliyeva@example.org');

    expect(await found(h, { query: 'zarina' }, UK)).toEqual([{ name: 'Zarina Aliyeva', role: 'Volunteer', register_role: null, email: 'private chat only', in_register: false }]);
    expect(JSON.stringify(h.model.requests)).not.toContain('aliyeva@example.org');
  });

  it('finds an account that only a username ties to an entry by its typed name, after the register matches', async () => {
    const { h } = await rig();
    await entryTakenByUsername(h, 'Lola Nazarova', 'lola@example.org', OTHER);
    await form(h, OTHER, 'Lola Claimed', 'claimed@example.org', 'Chair');
    await entry(h, 'Lola Yusupova');

    expect(await found(h, { query: 'Lola' })).toEqual([
      { name: 'Lola Nazarova', role: null, email: 'lola@example.org' },
      { name: 'Lola Yusupova', role: null, email: null },
      { name: 'Lola Claimed', register_name: 'Lola Nazarova', role: 'Chair', register_role: null, email: 'claimed@example.org', in_register: false },
    ]);
  });
});

describe('what stays on the register, whatever a person typed', () => {
  const CAROL: LinearUser = { id: 'lu-carol', name: 'Carol Linear', email: 'carol@example.org' };

  it('linear_invite finds nobody by a typed name and names nobody by a typed address', async () => {
    const { h, linear } = await rig([CAROL]);
    await entry(h, 'Mirza', { email: 'mirza@example.org', telegramId: OTHER });
    await form(h, OTHER, 'Lola Nazarova', CAROL.email);

    const byName = await ask(h, 'linear_invite', { person: 'Lola Nazarova', team: 'OPS' }, undefined, 'add Lola Nazarova to OPS');
    expect(byName.error).toBe('No one in the register matches "Lola Nazarova". Give an email address.');
    await ask(h, 'linear_invite', { person: 'Mirza', team: 'OPS' }, undefined, 'add Mirza to OPS');
    expect(lastCard(h, TG.amina.id).text).toContain('Mirza (mirza@example.org)');
    await ask(h, 'linear_invite', { person: CAROL.email, team: 'IT' }, undefined, `add ${CAROL.email} to IT`);
    expect(lastCard(h, TG.amina.id).text).toContain(`Carol Linear (${CAROL.email})`);
    expect(linear.mutations).toEqual([]);
  });

  it('an officer who typed the address of a Linear user stays without Linear', async () => {
    const { h, linear } = await rig([CAROL]);
    await entry(h, 'Mirza', { telegramId: OFFICER.id });
    await form(h, OFFICER.id, CAROL.name, CAROL.email, 'Head of Operations');
    h.model.script(tool('list_issues', {}), text('Done.'));

    await h.send(groupText(OFFICER, GROUP_ID, `${BOT_MENTION} please`));

    expect(JSON.parse(h.model.toolResults(1)[0]!.content as string)).toEqual({
      error: 'This person\'s Linear account is not connected yet, so you cannot read Linear for them. Say so in one sentence and that you can tell the person who looks after it; when they agree, call propose_idea with kind report. Nothing was read or changed.',
    });
    expect(linear.reads).toEqual([]);
  });

  it('a status round asks nobody because they typed the address of an assignee', async () => {
    const { h, linear } = await rig([CAROL]);
    await entry(h, 'Mirza', { telegramId: OTHER, telegramUsername: 'mirza_a' });
    await form(h, OTHER, CAROL.name, CAROL.email);
    Object.assign(linear.issues[0]!, { assigneeId: CAROL.id, assigneeName: CAROL.name, assigneeEmail: CAROL.email });
    const { identifier } = linear.issues[0]!;

    const round = await ask(h, 'status_round', { issues: [identifier] }, GROUP_ID, 'ask for status');

    expect(round.asked).toEqual([]);
    expect(round.skipped).toEqual([{ identifier, assignee: CAROL.name, reason: 'no Telegram handle in the register' }]);
  });

  it('a typed name or position gives nobody a structure role or a summary of its group', async () => {
    const { h } = await rig();
    await entry(h, 'Mirza', { telegramId: OTHER });
    await entry(h, 'Lola Nazarova', { telegramId: LOLA });
    await form(h, OTHER, 'Lola Nazarova', 'claimed@example.org', 'Deputy');

    await ukRole(h, 'Lola Nazarova');

    expect(await loadSummaryRoles(h.rawStore, REGISTER, OTHER)).toEqual([]);
    expect(await loadSummaryRoles(h.rawStore, REGISTER, LOLA)).toEqual([{ branch: 'UK', team: 'leadership', level: 'branch-leadership', role: 'Deputy', toConfirm: false }]);
  });

  it('the register lookup of mentions and register changes knows no typed name or address', async () => {
    const { h } = await rig();
    await entry(h, 'Mirza', { telegramId: OTHER, telegramUsername: 'mirza_a' });
    await form(h, OTHER, 'Lola Nazarova', 'claimed@example.org');

    expect(await ask(h, 'mention_people', { names: ['Lola Nazarova', 'claimed@example.org'] }, GROUP_ID)).toMatchObject({ people: [], notFound: ['Lola Nazarova', 'claimed@example.org'] });
    expect((await ask(h, 'update_person', { person: 'claimed@example.org', team: 'InfoCom' })).error).toBe('No one in the register matches "claimed@example.org". Leave person out to add a new entry.');
  });

  it('the Linear sync links no entry by a typed address', async () => {
    const { h, linear } = await rig([CAROL]);
    await entry(h, 'Mirza', { telegramId: OTHER });
    await form(h, OTHER, 'Mirza Aliev', CAROL.email);

    await syncRegisterFromLinear({ store: h.rawStore, linear, clock: () => h.now.value, logger: h.logger });

    expect(await h.rawStore.findRegisterPersonByContact({ telegramId: OTHER })).toMatchObject({ name: 'Mirza', email: null, linearId: null });
    expect(await h.rawStore.findRegisterPersonByContact({ linearId: CAROL.id })).toMatchObject({ name: CAROL.name, email: CAROL.email, telegramId: null });
  });
});
