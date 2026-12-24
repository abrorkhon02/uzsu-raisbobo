import type { ChatMember } from 'grammy/types';
import { describe, expect, it } from 'vitest';
import example from '../../config/feedback.example.json';
import { isInChat } from '../../src/access';
import { liveCircles, parseFeedback } from '../../src/feedback/circles';
import { DailyLimit } from '../../src/feedback/dailyLimit';
import { routeOf, routingNow, type CaseFacts, type Circle, type Circles, type GroupPlace, type Route, type Subject } from '../../src/feedback/routes';
import { createLogger } from '../../src/logger';

const [OWNER, SHIRIN, OTABEK, BEK, DILNOZA, AMINA, UMAR, STRANGER] = [1, 2, 3, 4, 5, 6, 7, 8] as const;

const STAR: GroupPlace = { kind: 'STAR', chatId: -10, topicId: null };
const DE_TEAM: GroupPlace = { kind: 'TEAM', chatId: -20, topicId: 7 };
const DE_CLOSED: GroupPlace = { kind: 'CONFIDENTIAL', chatId: -21, topicId: 3 };
const UK_TEAM: GroupPlace = { kind: 'TEAM', chatId: -30, topicId: 9 };
const circle = (place: GroupPlace | null, ...members: number[]): Circle => ({ place, members: new Set(members) });

// Amina helps in the German confidential group and is in no leadership group. The UK readers are a list of people.
const circles: Circles = {
  global: [OWNER],
  aboutGlobal: { DE: [BEK, DILNOZA], UK: [SHIRIN, OTABEK], Global: [SHIRIN, OTABEK] },
  globalOnlyAbout: [OTABEK],
  starChamber: circle(STAR, OWNER, SHIRIN, OTABEK),
  countries: {
    DE: { team: circle(DE_TEAM, OWNER, SHIRIN, BEK), confidential: circle(DE_CLOSED, OWNER, BEK, AMINA) },
    UK: { team: circle(UK_TEAM, OWNER, DILNOZA), confidential: circle(null, DILNOZA) },
  },
};
const { DE, UK } = circles.countries;

const about = (telegramId: number | null, country: Subject['country'] = 'DE'): Subject => ({ telegramId, country });
const facts = (over: Partial<CaseFacts>): CaseFacts => ({ kind: 'PERSON', country: 'DE', subjects: [], globalOnly: false, ...over });
const byGlobal = { route: 'global', readers: [OWNER], groups: [], people: [OWNER] };

describe('the readers of a case', () => {
  it.each<[string, Partial<CaseFacts>, Partial<Circles>, object]>([
    ['a German case about UzSU Global: the people named for Germany', { subjects: [about(OWNER, 'Global')] }, {}, { route: 'about_global', readers: [BEK, DILNOZA], groups: [], people: [BEK, DILNOZA] }],
    ['the same case from the UK: the people named for the UK', { country: 'UK', subjects: [about(OWNER, 'Global')] }, {}, { route: 'about_global', readers: [SHIRIN, OTABEK], groups: [], people: [SHIRIN, OTABEK] }],
    ['about UzSU Global and one of those people: the others', { country: 'UK', subjects: [about(OWNER), about(OTABEK)] }, {}, { route: 'about_global', readers: [SHIRIN], groups: [], people: [SHIRIN] }],
    ['about UzSU Global with nobody named for it: none', { subjects: [about(OWNER)] }, { aboutGlobal: { ...circles.aboutGlobal, DE: [] } }, { state: 'no_reader' }],
    ['about UzSU Global and a person who was not resolved: none', { subjects: [about(OWNER), about(null)] }, {}, { state: 'no_reader' }],
    ['"UzSU Global only" chosen', { kind: 'IDEA', globalOnly: true }, {}, byGlobal],
    ['about a person of globalOnlyAbout', { subjects: [about(OTABEK, 'Global')] }, {}, byGlobal],
    ['about a person who was not resolved', { subjects: [about(UMAR), about(null)] }, {}, byGlobal],
    ['about a member of the Star Chamber: the others there, by private message', { subjects: [about(SHIRIN)] }, {}, { route: 'star', readers: [OWNER, OTABEK], groups: [], people: [OWNER, OTABEK] }],
    ['about a member of an exec circle: the Star Chamber', { subjects: [about(DILNOZA, 'UK')] }, {}, { route: 'star', readers: [OWNER, SHIRIN, OTABEK], groups: [STAR], people: [] }],
    ['about anybody else: the confidential readers of their country and the Star Chamber', { country: 'UK', subjects: [about(UMAR)] }, {}, { route: 'confidential', readers: [OWNER, BEK, AMINA, SHIRIN, OTABEK], groups: [DE_CLOSED, STAR], people: [] }],
    ['about a member of the confidential group: no card there, its others by private message', { subjects: [about(AMINA)] }, {}, { route: 'confidential', readers: [OWNER, BEK, SHIRIN, OTABEK], groups: [STAR], people: [BEK] }],
    ['about people of two countries: the Star Chamber', { subjects: [about(UMAR), about(STRANGER, 'UK')] }, {}, { route: 'star', readers: [OWNER, SHIRIN, OTABEK], groups: [STAR], people: [] }],
    ['a compliance case about nobody: the confidential readers of its country', { kind: 'COMPLIANCE', country: 'UK' }, {}, { route: 'confidential', readers: [DILNOZA], groups: [], people: [DILNOZA] }],
    ['a compliance case of a country without confidential readers: the Star Chamber', { kind: 'COMPLIANCE' }, { countries: { DE: { ...DE, confidential: null }, UK } }, { route: 'star', readers: [OWNER, SHIRIN, OTABEK], groups: [STAR], people: [] }],
    ['an idea: the leadership topic of its country', { kind: 'IDEA', country: 'UK' }, {}, { route: 'team', readers: [OWNER, DILNOZA], groups: [UK_TEAM], people: [] }],
    ['feedback for Global: the Star Chamber', { kind: 'FEEDBACK', country: 'Global' }, {}, { route: 'star', readers: [OWNER, SHIRIN, OTABEK], groups: [STAR], people: [] }],
    ['about the last reader left: UzSU Global', { subjects: [about(SHIRIN)] }, { starChamber: circle(STAR, SHIRIN) }, byGlobal],
    ['an unread leadership group: UzSU Global', { subjects: [about(UMAR)] }, { countries: { DE, UK: { ...UK, team: { place: UK_TEAM, members: null } } } }, { ...byGlobal, unread: true }],
    ['an unread group of readers: UzSU Global', { kind: 'IDEA' }, { countries: { DE: { ...DE, team: { place: DE_TEAM, members: null } }, UK } }, { ...byGlobal, unread: true }],
  ])('%s', (_title, over, change, expected) => {
    expect(routeOf(facts(over), { ...circles, ...change })).toMatchObject(expected);
  });

  it.each<[string, Route, Partial<CaseFacts>, Partial<Circles>, object]>([
    ['sent to UzSU Global, now by the rules for the Star Chamber', 'global', { subjects: [about(OTABEK)] }, { globalOnlyAbout: [] }, byGlobal],
    ['sent to the confidential readers about nobody, who are no longer set', 'confidential', { kind: 'COMPLIANCE' }, { countries: { DE: { ...DE, confidential: null }, UK } }, byGlobal],
    ['sent to UzSU Global about a person who now is UzSU Global', 'global', { subjects: [about(UMAR)] }, { global: [UMAR] }, { state: 'no_reader' }],
    ['sent to the Star Chamber about such a person: those of aboutGlobal who are in it', 'star', { country: 'UK', subjects: [about(BEK)] }, { global: [BEK], starChamber: circle(STAR, OWNER, SHIRIN) }, { route: 'about_global', readers: [SHIRIN], groups: [], people: [SHIRIN] }],
  ])('stay within the route it was sent on: %s', (_title, stored, over, change, expected) => {
    expect(routingNow(stored, facts(over), { ...circles, ...change })).toMatchObject(expected);
  });
});

describe('the settings', () => {
  it('that are wrong are refused by the name of the field, without the id', () => {
    const wrong = structuredClone(example) as { countries: { UK: { confidential: unknown } } };
    wrong.countries.UK.confidential = { chatId: -1001234567890, topicId: 4 };
    expect(() => parseFeedback(wrong)).toThrow(/^config\/feedback\.json: countries\.UK\.confidential\.chatId: must not be a chat that is listed before$/);
  });

  it('give the members of a group anew after 60 seconds, a failed read included', async () => {
    let now = Date.parse('2026-12-23T10:00:00Z');
    let answer: () => Promise<number[]> = () => Promise.resolve([OWNER]);
    const read = liveCircles({ config: parseFeedback(example), membersOf: () => answer(), clock: () => new Date(now), logger: createLogger('silent') });
    const inStar = async () => (await read()).starChamber.members;
    expect(await inStar()).toEqual(new Set([OWNER]));

    answer = () => Promise.resolve([OWNER, BEK]);
    now += 59_999;
    expect(await inStar()).toEqual(new Set([OWNER]));
    now += 1;
    expect(await inStar()).toEqual(new Set([OWNER, BEK]));

    now += 60_000;
    answer = () => Promise.reject(new Error('no answer'));
    expect(await inStar()).toBeNull();
    answer = () => Promise.resolve([BEK]);
    now += 59_999;
    expect(await inStar()).toBeNull();
    now += 1;
    expect(await inStar()).toEqual(new Set([BEK]));
  });

  it('give the members of no group once the one limit of a read has passed', async () => {
    const limit = new AbortController();
    let taken = 0;
    const read = liveCircles({
      config: parseFeedback(example),
      membersOf: () => new Promise<never>(() => undefined),
      clock: () => new Date('2026-12-23T10:00:00Z'),
      logger: createLogger('silent'),
      // Only the first signal ever ends.
      limit: () => (taken++ === 0 ? limit.signal : new AbortController().signal),
    });
    const pending = read();
    limit.abort();
    const { starChamber, countries } = await pending;

    expect([starChamber, countries.DE.team, countries.DE.confidential, countries.UK.team].map((circle) => circle?.members)).toEqual([null, null, null, null]);
  });
});

describe('a member record', () => {
  it.each<[string, Partial<ChatMember> & { is_member?: boolean }, boolean]>([
    ['the creator', { status: 'creator' }, true],
    ['an administrator', { status: 'administrator' }, true],
    ['a member', { status: 'member' }, true],
    ['somebody restricted who is in the chat', { status: 'restricted', is_member: true }, true],
    ['somebody restricted who has left', { status: 'restricted', is_member: false }, false],
    ['somebody who left', { status: 'left' }, false],
    ['somebody removed', { status: 'kicked' }, false],
  ])('of %s counts as being in the chat: %j', (_who, member, counts) => {
    expect(isInChat(member as ChatMember)).toBe(counts);
  });
});

it('a person sends five cases on one Berlin day, one more for each that was not sent', () => {
  let now = new Date('2026-12-23T22:59:59.999Z');
  const limit = new DailyLimit(() => now);
  expect([1, 2, 3, 4, 5, 6].map(() => limit.take(AMINA))).toEqual([true, true, true, true, true, false]);
  expect(limit.take(UMAR)).toBe(true);
  limit.giveBack(AMINA);
  expect([limit.take(AMINA), limit.take(AMINA)]).toEqual([true, false]);

  now = new Date('2026-12-23T23:00:00.000Z');
  expect(limit.take(AMINA)).toBe(true);
});
