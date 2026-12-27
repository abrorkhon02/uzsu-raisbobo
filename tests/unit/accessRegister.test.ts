import type { Api } from 'grammy';
import { describe, expect, it } from 'vitest';
import { Access } from '../../src/access';
import {
  accessSummary,
  fallbackRegister,
  loadAccessRegister,
  parseAccessRegister,
  type AccessRegister,
} from '../../src/accessRegister';
import { createLogger } from '../../src/logger';
import { MailAccess } from '../../src/mail/access';
import { parseMailboxes } from '../../src/mail/config';
import { People } from '../../src/people';

const logger = createLogger('silent');
const SUPERHEROES = -1001000000777;
const UK_EXEC = -1001000000888;
const DE_MEMBERS = -1001000000400;

const PEOPLE = new People([
  { name: 'Amina', telegramId: 7001, linearEmail: 'amina@uzsu.example' },
  { name: 'Bek', telegramId: 7002, linearEmail: 'bek@uzsu.example' },
  { name: 'Dilnoza', telegramId: 7003, linearEmail: 'dilnoza@uzsu.example' },
]);

const VALID = {
  groups: [
    { key: 'superheroes', chatId: SUPERHEROES, country: 'DE', kind: 'exec' },
    { key: 'uk-exec', chatId: UK_EXEC, country: 'UK', kind: 'exec' },
    { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [7001, 7002],
  brief: [7001],
  mail: { IT: [7001] },
  alerts: { chatKey: 'superheroes', topicId: 5 },
  owner: 7001,
};

function parse(value: unknown, briefTelegramId?: number): AccessRegister {
  return parseAccessRegister(JSON.stringify(value), {
    people: PEOPLE,
    groupChatId: SUPERHEROES,
    ...(briefTelegramId === undefined ? {} : { briefTelegramId }),
  });
}

/** A Telegram API that answers getChatMember from a table, fails for listed chats, and counts calls. */
function fakeApi(statuses: Record<string, string>, failing: Set<number> = new Set()) {
  const calls: string[] = [];
  const api = {
    getChatMember: (chatId: number, userId: number) => {
      calls.push(`${chatId}:${userId}`);
      if (failing.has(chatId)) return Promise.reject(new Error('network'));
      return Promise.resolve({ status: statuses[`${chatId}:${userId}`] ?? 'left' });
    },
  } as unknown as Api;
  return { api, calls };
}

function access(register: AccessRegister, api: Api, now = { value: 0 }): Access {
  return new Access({ api, people: PEOPLE, register, clock: () => new Date(now.value), logger });
}

describe('the access register file', () => {
  it('resolves a valid register with defaults for the member limits', () => {
    const register = parse(VALID);
    expect(register.on).toBe(true);
    expect(register.exec).toEqual([7001, 7002]);
    expect(register.brief).toEqual([7001]);
    expect([...register.mail.entries()]).toEqual([['IT', [7001]]]);
    expect(register.alerts).toEqual({ chatKey: 'superheroes', chatId: SUPERHEROES, topicId: 5 });
    expect(register.owner).toBe(7001);
    expect(register.members).toEqual({ dailyRequests: 200, maxAnswerTokens: 4096 });
  });

  it('accepts a daily cap of 200 and an answer cap of 4096 tokens', () => {
    expect(parse({ ...VALID, members: { dailyRequests: 200 } }).members?.dailyRequests).toBe(200);
    expect(parse({ ...VALID, members: { maxAnswerTokens: 4096 } }).members?.maxAnswerTokens).toBe(4096);
  });

  it.each([
    ['a bad group key', { ...VALID, groups: [{ ...VALID.groups[0], key: 'Super Heroes' }] }, /groups\.0\.key: key must be 1 to 32/],
    ['a chat id that is not a group', { ...VALID, groups: [{ ...VALID.groups[0], chatId: -5 }] }, /chatId must be a group chat id/],
    ['a key listed twice', { ...VALID, groups: [VALID.groups[0], { ...VALID.groups[1], key: 'superheroes' }] }, /groups\.1: key is listed twice/],
    ['a chat listed twice', { ...VALID, groups: [VALID.groups[0], { ...VALID.groups[1], chatId: SUPERHEROES }] }, /groups\.1: chatId is listed twice/],
    ['no exec group', { ...VALID, groups: [VALID.groups[2]], alerts: undefined }, /groups: must list at least one exec group/],
    ['Superheroes missing', { ...VALID, groups: [VALID.groups[1]], alerts: undefined }, /GROUP_CHAT_ID must be listed as a DE exec group/],
    ['Superheroes as a members group', { ...VALID, groups: [{ ...VALID.groups[0], kind: 'members' }, VALID.groups[1]], alerts: undefined }, /GROUP_CHAT_ID must be listed as a DE exec group/],
    ['an exec outside people.json', { ...VALID, exec: [7001, 9999] }, /exec: every exec must be a person in people\.json/],
    ['a brief recipient who is not exec', { ...VALID, brief: [7003] }, /brief: every recipient must be an exec/],
    ['a mail reader who is not exec', { ...VALID, mail: { IT: [7003] } }, /mail\.IT: every reader must be an exec/],
    ['an owner who is not exec', { ...VALID, owner: 7003 }, /owner: must be an exec/],
    ['alerts in a members group', { ...VALID, alerts: { chatKey: 'de-members' } }, /alerts: chatKey must name an exec group/],
    ['alerts in the General topic', { ...VALID, alerts: { chatKey: 'superheroes', topicId: 1 } }, /topicId must be greater than 1/],
    ['a daily cap of 0', { ...VALID, members: { dailyRequests: 0 } }, /dailyRequests must be a whole number from 1 to 200/],
    ['a daily cap of 201', { ...VALID, members: { dailyRequests: 201 } }, /dailyRequests must be a whole number from 1 to 200/],
    ['an answer cap of 4097 tokens', { ...VALID, members: { maxAnswerTokens: 4097 } }, /maxAnswerTokens must be a whole number from 100 to 4096/],
    ['an unknown field', { ...VALID, owners: [7001] }, /config\/access\.json/],
    ['a chat excluded twice', { ...VALID, memory: { exclude: [SUPERHEROES, SUPERHEROES] } }, /memory: exclude must not list the same chat twice/],
    ['an excluded chat id that is not a whole number', { ...VALID, memory: { exclude: [-100.5] } }, /memory\.exclude\.0: exclude must be a list of chat ids/],
    ['an excluded chat id written as text', { ...VALID, memory: { exclude: ['-1001000000777'] } }, /memory\.exclude\.0: exclude must be a list of chat ids/],
    ['an unknown key under memory', { ...VALID, memory: { exclude: [], days: 30 } }, /memory: Unrecognized key/],
  ])('refuses %s', (_name, value, message) => {
    expect(() => parse(value)).toThrow(message);
  });

  it('never echoes a Telegram id in an error', () => {
    expect(() => parse({ ...VALID, exec: [7001, 9999] })).not.toThrow(/9999/);
  });

  it('names every problem of one register in one error', () => {
    const value = { ...VALID, brief: [7003], mail: { IT: [7003] }, owner: 7003, alerts: { chatKey: 'de-members' } };
    let message = '';
    try {
      parse(value);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message.split('; ')).toEqual([
      'config/access.json: brief: every recipient must be an exec',
      'mail.IT: every reader must be an exec',
      'alerts: chatKey must name an exec group',
      'owner: must be an exec',
    ]);
  });

  it('stops the start while BRIEF_TELEGRAM_ID is still set', () => {
    expect(() => parse(VALID, 7001)).toThrow(/BRIEF_TELEGRAM_ID must be unset while config\/access\.json exists/);
  });

  it('is absent when the file is missing', () => {
    expect(loadAccessRegister({ people: PEOPLE, groupChatId: SUPERHEROES }, 'config/no-such-access.json')).toBeNull();
  });

  it('accepts the committed example', () => {
    const register = loadAccessRegister(
      { people: new People([{ name: 'Example', telegramId: 100000001, linearEmail: 'a@example.org' }, { name: 'Example Two', telegramId: 100000002, linearEmail: 'b@example.org' }]), groupChatId: -1001234567890 },
      'config/access.example.json',
    );
    expect(register?.on).toBe(true);
  });

  it('accepts branch and team tags on a group, and global roles by Telegram id', () => {
    const register = parse({
      ...VALID,
      groups: [{ ...VALID.groups[0], branch: 'DE', team: 'infocom' }, VALID.groups[1], VALID.groups[2]],
      globalRoles: [
        { telegramId: 7001, level: 'chairperson', team: 'leadership' },
        { telegramId: 7002, level: 'executive', team: 'infocom' },
      ],
    });
    expect(register.groups[0]).toMatchObject({ branch: 'DE', team: 'infocom' });
    expect(register.globalRoles).toEqual([
      { telegramId: 7001, level: 'chairperson', team: 'leadership' },
      { telegramId: 7002, level: 'executive', team: 'infocom' },
    ]);
  });

  it.each([
    ['a branch without a team', { ...VALID, groups: [{ ...VALID.groups[0], branch: 'DE' }, VALID.groups[1], VALID.groups[2]] }, /groups\.0: branch and team must be set together/],
    ['a team without a branch', { ...VALID, groups: [{ ...VALID.groups[0], team: 'infocom' }, VALID.groups[1], VALID.groups[2]] }, /groups\.0: branch and team must be set together/],
    ['an unknown branch', { ...VALID, groups: [{ ...VALID.groups[0], branch: 'FR', team: 'infocom' }, VALID.groups[1], VALID.groups[2]] }, /groups\.0\.branch: branch must be one of DE, UK, Global/],
    ['an unknown team', { ...VALID, groups: [{ ...VALID.groups[0], branch: 'DE', team: 'events' }, VALID.groups[1], VALID.groups[2]] }, /groups\.0\.team: team must be one of leadership/],
    ['a leader who is no executive', { ...VALID, leaders: [{ telegramId: 7999, country: 'UK' }] }, /leaders: every leader must be an exec/],
    ['a leader named twice', { ...VALID, leaders: [{ telegramId: VALID.exec[0], country: 'UK' }, { telegramId: VALID.exec[0], country: 'DE' }] }, /leaders: must not list the same person twice/],
    ['a leader without a country', { ...VALID, leaders: [{ telegramId: VALID.exec[0] }] }, /leaders\.0\.country/],
    ['a global role with a username instead of an id', { ...VALID, globalRoles: [{ telegramUsername: 'aminak', level: 'executive', team: 'infocom' }] }, /globalRoles\.0\.telegramId: telegramId is required/],
    ['a global role with neither identifier', { ...VALID, globalRoles: [{ level: 'executive', team: 'infocom' }] }, /globalRoles\.0\.telegramId: telegramId is required/],
    ['a global role with both identifiers', { ...VALID, globalRoles: [{ telegramId: 7001, telegramUsername: 'aminak', level: 'executive', team: 'infocom' }] }, /globalRoles\.0/],
    ['a global role with a bad id', { ...VALID, globalRoles: [{ telegramId: 0, level: 'executive', team: 'infocom' }] }, /globalRoles\.0\.telegramId: telegramId is required/],
    ['a global role with a bad level', { ...VALID, globalRoles: [{ telegramId: 7001, level: 'officer', team: 'infocom' }] }, /globalRoles\.0\.level/],
    ['a global role with an unknown key', { ...VALID, globalRoles: [{ telegramId: 7001, level: 'executive', team: 'infocom', branch: 'Global' }] }, /globalRoles\.0/],
  ])('refuses %s', (_name, value, message) => {
    expect(() => parse(value)).toThrow(message);
  });
});

describe('without config/access.json (invariant 6: behaviour equals main)', () => {
  const register = fallbackRegister({
    people: PEOPLE,
    groupChatId: SUPERHEROES,
    briefTelegramId: 7001,
    mailboxes: [{ label: 'IT', readers: [7002] }],
  });

  it('is people.json plus the Superheroes group, with the member tier off', () => {
    expect(register).toEqual({
      on: false,
      groups: [{ key: 'superheroes', chatId: SUPERHEROES, country: 'DE', kind: 'exec' }],
      exec: [7001, 7002, 7003],
      brief: [7001],
      mail: new Map([['IT', [7002]]]),
      members: null,
      memory: { exclude: [] },
    });
  });

  it('makes no Telegram call for a user outside people.json, even one in the group', async () => {
    const { api, calls } = fakeApi({ [`${SUPERHEROES}:8001`]: 'member' });
    const a = access(register, api);
    expect(await a.tier(8001)).toEqual({ kind: 'none' });
    expect(await a.allowedPerson(8001)).toBeNull();
    expect(calls).toEqual([]);
  });

  it('lets a listed person in only while they are in the Superheroes group', async () => {
    const { api } = fakeApi({ [`${SUPERHEROES}:7001`]: 'member', [`${SUPERHEROES}:7003`]: 'left' });
    const a = access(register, api);
    expect((await a.allowedPerson(7001))?.name).toBe('Amina');
    expect(await a.tier(7003)).toEqual({ kind: 'none' });
  });
});

describe('tiers with the register on', () => {
  it('makes an exec in an exec group exec, a non-exec in a members group a member, a non-exec in an exec group an officer, anyone else nobody', async () => {
    const { api } = fakeApi({ [`${UK_EXEC}:7002`]: 'administrator', [`${DE_MEMBERS}:8001`]: 'member', [`${SUPERHEROES}:8002`]: 'member' });
    const a = access(parse(VALID), api);
    expect(await a.tier(7002)).toMatchObject({ kind: 'exec', person: { name: 'Bek' } });
    expect(await a.tier(8001)).toEqual({ kind: 'member' });
    expect(await a.tier(8002)).toEqual({ kind: 'officer' });
    expect(await a.tier(9999)).toEqual({ kind: 'none' });
  });

  it('keeps a person in people.json but not in the exec list out of exec, as an officer in an exec group', async () => {
    const { api } = fakeApi({ [`${SUPERHEROES}:7003`]: 'member' });
    const a = access(parse(VALID), api);
    expect(await a.allowedPerson(7003)).toBeNull();
    expect(await a.status(7003)).toBe('denied');
    expect(await a.tier(7003)).toEqual({ kind: 'officer' });
  });

  it('gives a sender in a configured group the tier of that chat without a Telegram lookup', async () => {
    const { api, calls } = fakeApi({}, new Set([SUPERHEROES, UK_EXEC, DE_MEMBERS]));
    const a = access(parse(VALID), api);
    expect(await a.tier(8001, { chatId: DE_MEMBERS })).toEqual({ kind: 'member' });
    expect(await a.tier(8001, { chatId: SUPERHEROES })).toEqual({ kind: 'officer' });
    expect(await a.tier(7001, { chatId: DE_MEMBERS })).toEqual({ kind: 'member' });
    expect(calls).toEqual([]);
  });

  it('still checks an exec for the exec tier in an exec group, and gives them a member when the check fails', async () => {
    const { api } = fakeApi({ [`${SUPERHEROES}:7001`]: 'member' }, new Set([UK_EXEC]));
    const a = access(parse(VALID), api);
    expect(await a.tier(7001, { chatId: SUPERHEROES })).toMatchObject({ kind: 'exec', person: { name: 'Amina' } });
    const failing = access(parse(VALID), fakeApi({}, new Set([SUPERHEROES, UK_EXEC])).api);
    expect(await failing.tier(7001, { chatId: SUPERHEROES })).toEqual({ kind: 'member' });
  });

  it('gives no tier for a message in a group the register does not list', async () => {
    const { api } = fakeApi({ [`${DE_MEMBERS}:8001`]: 'member' });
    expect(await access(parse(VALID), api).tier(8001, { chatId: -1009999999999 })).toEqual({ kind: 'none' });
  });

  it('grants no member or officer tier while the member tier is off', async () => {
    const off = { ...parse(VALID), members: null };
    const { api } = fakeApi({ [`${SUPERHEROES}:7001`]: 'member' });
    const a = access(off, api);
    expect(await a.tier(8001, { chatId: DE_MEMBERS })).toEqual({ kind: 'none' });
    expect(await a.tier(8001, { chatId: SUPERHEROES })).toEqual({ kind: 'none' });
    expect(await a.tier(8001)).toEqual({ kind: 'none' });
  });
});

describe('a failed membership lookup (invariant 3)', () => {
  it('never allows, and is asked again on the next check instead of being cached', async () => {
    const failing = new Set([SUPERHEROES, UK_EXEC]);
    const { api, calls } = fakeApi({ [`${SUPERHEROES}:7001`]: 'member' }, failing);
    const a = access(parse(VALID), api);

    expect(await a.allowedPerson(7001)).toBeNull();
    expect(await a.status(7001)).toBe('unknown');
    const before = calls.filter((call) => call === `${SUPERHEROES}:7001`).length;
    failing.clear();
    expect((await a.allowedPerson(7001))?.name).toBe('Amina');
    expect(calls.filter((call) => call === `${SUPERHEROES}:7001`).length).toBe(before + 1);
  });

  it('does not make an exec exec; a members group may still make them a member', async () => {
    const { api } = fakeApi({ [`${SUPERHEROES}:7001`]: 'member', [`${DE_MEMBERS}:7001`]: 'member' }, new Set([SUPERHEROES, UK_EXEC]));
    expect(await access(parse(VALID), api).tier(7001)).toEqual({ kind: 'member' });
  });

  it('leaves a stranger with nothing when every lookup fails', async () => {
    const { api } = fakeApi({}, new Set([SUPERHEROES, UK_EXEC, DE_MEMBERS]));
    expect(await access(parse(VALID), api).tier(8001)).toEqual({ kind: 'none' });
  });

  it('caches a real answer for a minute', async () => {
    const now = { value: 0 };
    const { api, calls } = fakeApi({ [`${SUPERHEROES}:7001`]: 'member' });
    const a = access(parse(VALID), api, now);
    await a.allowedPerson(7001);
    await a.allowedPerson(7001);
    expect(calls).toEqual([`${SUPERHEROES}:7001`]);
    now.value += 60_001;
    await a.allowedPerson(7001);
    expect(calls).toHaveLength(2);
  });
});

describe('mail with the register (invariant 5)', () => {
  const MAILBOX = { label: 'IT', address: 'it@example.org', imap: { host: 'mail.example.org', user: 'it@example.org', passwordEnv: 'MAIL_PASSWORD_IT' } };
  const env = { MAIL_PASSWORD_IT: 'secret' };
  const register = parse(VALID);
  const mailboxes = parseMailboxes(JSON.stringify([MAILBOX]), { people: PEOPLE, env, registerReaders: register.mail });

  it('takes the readers from the register', () => {
    expect(mailboxes[0]!.readers).toEqual([7001]);
  });

  it('refuses readers in mailboxes.json, a mailbox without register readers, and a register label without a mailbox', () => {
    expect(() => parseMailboxes(JSON.stringify([{ ...MAILBOX, readers: [7002] }]), { people: PEOPLE, env, registerReaders: register.mail })).toThrow(
      /mailbox IT: readers must not be set while config\/access\.json exists/,
    );
    expect(() => parseMailboxes(JSON.stringify([MAILBOX]), { people: PEOPLE, env, registerReaders: new Map() })).toThrow(
      /mailbox IT: needs readers in the mail field of config\/access\.json/,
    );
    expect(() =>
      parseMailboxes(JSON.stringify([MAILBOX]), { people: PEOPLE, env, registerReaders: new Map([['IT', [7001]], ['HR', [7001]]]) }),
    ).toThrow(/config\/access\.json: mail\.HR: names no mailbox/);
  });

  it('reaches only its register readers, only in their private chat, only while they are exec', async () => {
    const statuses: Record<string, string> = { [`${SUPERHEROES}:7001`]: 'member', [`${SUPERHEROES}:7002`]: 'member' };
    const now = { value: 0 };
    const mail = new MailAccess({ access: access(register, fakeApi(statuses).api, now), mailboxes });

    expect((await mail.mailboxesFor(7001, { id: 7001, type: 'private' })).map((m) => m.label)).toEqual(['IT']);
    expect(await mail.mailboxesFor(7002, { id: 7002, type: 'private' })).toEqual([]);
    expect(await mail.mailboxesFor(7001, { id: SUPERHEROES, type: 'supergroup' })).toEqual([]);
    expect(await mail.readerStatus(7002)).toBe('denied');

    const left = new MailAccess({ access: access(register, fakeApi({}).api, now), mailboxes });
    expect(await left.mailboxesFor(7001, { id: 7001, type: 'private' })).toEqual([]);
    expect(await left.readerStatus(7001)).toBe('denied');
  });
});

describe('the /access summary', () => {
  it('names groups, people and limits, never a Telegram id', () => {
    const summary = accessSummary(parse(VALID), PEOPLE, 3);
    expect(summary).toBe(
      [
        '<b>Access</b> · on',
        '',
        '<b>Groups</b>',
        '🇩🇪 exec: <code>superheroes</code>',
        '🇩🇪 members: <code>de-members</code>',
        '🇬🇧 exec: <code>uk-exec</code>',
        '',
        '<b>People</b>',
        'Exec · Amina, Bek',
        'Brief · Amina',
        'Mail · IT: Amina',
        '',
        '<b>Members</b> · 200 a day · 3 today',
        '<b>Alert copies</b> · <code>superheroes</code> · topic 5',
      ].join('\n'),
    );
    expect(summary).not.toMatch(/700\d/);
  });
});
