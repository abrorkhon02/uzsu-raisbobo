import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { LinearError, type LinearIssue } from '../../src/linear/types';
import { WorkspaceLinearClient } from '../../src/linear/workspaces';
import { BACK_FOR_MS, type Departure } from '../../src/positions/departures';
import type { LeavingStarted } from '../../src/positions/leaving';
import type { TitledPlace } from '../../src/positions/types';
import { startWebServer } from '../../src/web/server';
import { MAX_MEMBER_REMINDERS } from '../../src/tools/definitions';
import { send } from '../helpers/answerPageWeb';
import { signed, TOKEN } from '../helpers/chatWeb';
import { FakeLinear, STATES, TEAMS } from '../helpers/fakeLinear';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, MINUTE, submitDetails, testPrisma, type Harness } from '../helpers/harness';
import { confirmed, FARIDA, KAMILA, LENA, MALIKA, MEMBERS, NODIR, OWNER, OYBEK, REGISTER, RUSTAM, UK_GROUP } from '../helpers/peopleWorld';
import { BOT_INFO, privateText, user, type ShownMessage } from '../helpers/telegram';

// Somebody leaves UzSU in one country, against the real database; Telegram and Linear are stand-ins. Invented people.

const DAY = 24 * 60 * MINUTE;
const FINANCE_GROUP = -1001000000403;
const UMID = user(7301, 'Umid');
const CHAIR = user(7120, 'Jasur'); // chairs the Global union, and is not the owner
const INTERRUPTED = 'Interrupted';
const OUTSIDE = 'Tasks outside your teams stay with the owner.';
const EXECUTIVE: TitledPlace = { country: 'DE', rank: 'executive', team: 'finance-coop', title: null };
const register: AccessRegister = { ...REGISTER, groups: [...REGISTER.groups, { key: 'de-finance', chatId: FINANCE_GROUP, country: 'DE', kind: 'members', branch: 'DE', team: 'finance-coop' }] };
const people = [LENA, OYBEK, FARIDA].map(({ id, first_name: name }) => ({ name: `${name} Weber`, telegramId: id, linearEmail: `${name.toLowerCase()}@uzsu.example` }));

afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await testPrisma().$disconnect();
});

interface World {
  h: Harness;
  /** The Linear workspace of Germany, and that of the UK. */
  de: FakeLinear;
  uk: FakeLinear;
}

/** Farida and Rustam are the executives of the finance of Germany, Malika and Nodir its officers. */
async function world(listed = people, pages?: { origin: string }): Promise<World> {
  const malika = { name: 'Malika Weber', linearEmail: 'malika@uzsu.example' };
  const users = [...listed, ...(listed.some(({ linearEmail }) => linearEmail === malika.linearEmail) ? [] : [malika])].map(({ name, linearEmail: email }) => ({ id: `lu-${email.split('@')[0]!}`, name, email }));
  const de = new FakeLinear({ users: [...users] });
  const uk = new FakeLinear({ users: [...users] });
  const h = await createHarness({ register, people: listed, linearClient: new WorkspaceLinearClient([{ label: 'DE_IT', client: de }, { label: 'UK_OPS', client: uk }]), ...(pages === undefined ? {} : { pages }) });
  for (const { id } of [OWNER, LENA, FARIDA, RUSTAM, KAMILA]) h.tg.setStatus(GROUP_ID, id, 'member');
  h.tg.setStatus(UK_GROUP, OYBEK.id, 'member');
  for (const { id } of [MALIKA, NODIR]) h.tg.setStatus(MEMBERS, id, 'member');
  h.tg.setStatus(FINANCE_GROUP, BOT_INFO.id, 'administrator');
  h.tg.mayInvite.add(FINANCE_GROUP);
  for (const { id, first_name } of [OWNER, LENA, OYBEK, FARIDA, RUSTAM, MALIKA, NODIR]) h.tg.accounts.set(id, { first_name });
  await h.app.positions.load();
  await h.app.positions.fill();
  for (const executive of [FARIDA, RUSTAM]) await confirmed(h, executive, { rank: 'executive' });
  for (const officer of [MALIKA, NODIR]) await confirmed(h, officer);
  return { h, de, uk };
}

/** A question of one person to another, sent. */
async function asked({ rawStore, now }: Harness, from: { id: number }, to: { id: number }): Promise<string> {
  const id = randomUUID();
  await rawStore.questions.create({ id, askerId: from.id, text: 'Which hall?', files: [], createdAt: now.value }, [to.id], { since: new Date(0), limit: 10 });
  await rawStore.questions.claimSend(id, to.id);
  await rawStore.questions.markSent(id, to.id, 900);
  return id;
}

const reminder = ({ rawStore, now }: Harness, { id }: { id: number }, text = 'Call the bank') =>
  rawStore.createChatReminder({ chatId: id, threadId: null, createdBy: id, createdByTier: 'exec', text, dueAt: new Date(now.value.getTime() + 3 * DAY), repeat: 'none', createdAt: now.value });

/** A reminder of a task, waiting for tomorrow. */
async function nudge({ rawStore, now }: Harness, asker: { id: number }, to: { id: number }, issueId = 'DE_IT:issue-1'): Promise<void> {
  const id = randomUUID();
  const dueAt = new Date(now.value.getTime() + DAY);
  await rawStore.nudges.add({ id, batch: id, askerId: asker.id, userId: to.id, issueId, identifier: 'OPS-1', title: 'Count the cash', url: 'https://linear.app/example/issue/OPS-1', name: 'Somebody', line: 'Remind of Count the cash', day: dueAt.toISOString().slice(0, 10), dueAt, createdAt: now.value, cardMessageId: null }, 5);
}

/** The lists of the finance of Germany, which name Farida. */
const LISTS = { leadership: {}, groups: [{ chatId: FINANCE_GROUP, boards: [{ workspace: 'DE_IT' }], leadershipFor: [], departments: [{ key: 'finance', name: 'Finance', emoji: '💶', topicId: 7, members: ['farida@uzsu.example'] }] }] };
const listed = ({ app }: Harness): boolean => app.places.departments(LISTS).groups.some(({ departments }) => departments.some(({ members }) => members.includes('farida@uzsu.example')));

/** Gives Farida one of everything a leaving ends. */
async function furnish({ h }: World): Promise<void> {
  const { rawStore, app, now } = h;
  await rawStore.positions.locked([FARIDA.id], (writes) =>
    writes.add({ id: randomUUID(), userId: FARIDA.id, country: 'DE', team: 'it', rank: 'officer', title: null, state: 'claimed', source: 'claim', claimedBy: FARIDA.id, claimedAt: now.value, decidedBy: null, decidedAt: null, adjusts: null, since: null, endedBy: null, endedAt: null, endedWhy: null }),
  );
  const offer = async (firstName: string): Promise<string> => {
    const made = await app.inviteDesk.make(FARIDA.id, { firstName, place: { ...EXECUTIVE, rank: 'officer' }, email: null });
    if (made.outcome !== 'made') throw new Error(made.outcome);
    return made.code;
  };
  await offer('Olim');
  const code = await offer('Umid');
  await app.invites.take(UMID.id, code, { fullName: 'Umid Rahimov', email: 'umid@example.org', position: 'Finance officer', username: null }, { ...EXECUTIVE, rank: 'officer' });
  await app.invites.greeting(UMID.id, code);
  await asked(h, FARIDA, MALIKA);
  await asked(h, NODIR, FARIDA);
  await reminder(h, FARIDA);
  await rawStore.routines.create(FARIDA.id, { title: 'Numbers', text: 'The numbers of the week', days: [1], minuteOfDay: 540, on: true, quiet: false, dueAt: new Date(now.value.getTime() + 2 * DAY) }, 'refuse', now.value);
  await rawStore.pictures.put(FARIDA.id, { avatar: 'fox' }, now.value);
  await nudge(h, LENA, FARIDA);
  await nudge(h, FARIDA, MALIKA);
  await app.idle();
  h.tg.calls.length = 0;
}

/** What Farida has at this moment, and what she had others wait for. */
async function has({ h, de, uk }: World): Promise<Record<string, unknown>> {
  const { rawStore, now } = h;
  const questions = await testPrisma().question.findMany({ select: { closedWhy: true } });
  return {
    positions: (await rawStore.positions.of(FARIDA.id)).map(({ state, country, team }) => `${state} ${country} ${team}`).sort(),
    invites: (await rawStore.positionInvites.open(now.value)).length,
    groupLinks: (await rawStore.positionInvites.grouped()).length,
    questions: questions.map(({ closedWhy }) => closedWhy),
    reminders: (await rawStore.privateReminders(FARIDA.id)).map(({ status }) => status),
    routines: (await rawStore.routines.list(FARIDA.id)).map(({ enabled }) => enabled),
    picture: (await rawStore.pictures.faces()).get(FARIDA.id) ?? null,
    suspended: [...de.inactive, ...uk.inactive],
    nudges: (await testPrisma().taskNudge.findMany({ select: { state: true, reason: true } })).map(({ state, reason }) => (reason === null ? state : `${state} ${reason}`)).sort(),
    onTheLists: listed(h),
  };
}
const EVERYTHING = {
  positions: ['claimed DE it', 'confirmed DE finance-coop'],
  invites: 1,
  groupLinks: 1,
  questions: [null, null],
  reminders: ['active'],
  routines: [true],
  picture: { avatar: 'fox' },
  suspended: [],
  nudges: ['waiting', 'waiting'],
  onTheLists: true,
};
const NOTHING = { positions: ['ended DE finance-coop', 'ended DE it'], invites: 0, groupLinks: 0, questions: ['left', 'left'], reminders: ['off'], routines: [false], picture: null, suspended: ['lu-farida'], nudges: ['dropped left', 'dropped left'], onTheLists: false };
/** After taking it back: claims, invites and questions stay ended. */
const BACK = { ...EVERYTHING, positions: ['confirmed DE finance-coop', 'ended DE it'], invites: 0, groupLinks: 0, questions: ['left', 'left'], nudges: ['dropped left', 'dropped left'] };

const later = ({ now }: Harness, ms: number): void => void (now.value = new Date(now.value.getTime() + ms));
async function leaves({ app }: Harness, actor: { id: number }, person: { id: number }, country: 'DE' | 'UK' | 'Global' = 'DE'): Promise<LeavingStarted> {
  const started = await app.leaving.leave(actor.id, person.id, country);
  await app.idle();
  return started;
}
async function gone(h: Harness, actor = LENA, person = FARIDA): Promise<string> {
  const started = await leaves(h, actor, person);
  if (started.outcome !== 'leaving') throw new Error(started.outcome);
  return started.id;
}
const stateOf = async ({ rawStore }: Harness, id: string): Promise<Pick<Departure, 'state' | 'stopped'>> => {
  const { state, stopped } = (await rawStore.departures.find(id))!;
  return { state, stopped };
};

/** Somebody acts once Telegram has answered for Lena, so between that answer and what a step does with it, the first time `when` holds. */
function afterTheAnswer({ app }: Harness, when: () => Promise<boolean>, act: () => Promise<unknown>): void {
  const ask = app.access.execGroupCountries.bind(app.access);
  let acted = false;
  vi.spyOn(app.access, 'execGroupCountries').mockImplementation(async (userId, lookups) => {
    const answer = await ask(userId, lookups);
    if (userId === LENA.id && !acted && (await when())) {
      acted = true;
      await act();
    }
    return answer;
  });
}

/** Puts an address, or none, into somebody's own entry of the register, as `by` would by hand. */
async function addressed({ rawStore, now }: Harness, person: { id: number; first_name: string }, email: string | null, by: { id: number }): Promise<void> {
  const entry = (await rawStore.findRegisterPersonByContact({ telegramId: person.id })) ?? (await rawStore.insertRegisterPerson({ name: person.first_name, telegramId: person.id, source: 'telegram', now: now.value }))!;
  await testPrisma().registerPerson.update({ where: { id: entry.id }, data: { email, emailBy: BigInt(by.id) } });
}

describe('leaving', () => {
  it('ends everything somebody has in the country, and tells the other side of each question once', async () => {
    const w = await world();
    await furnish(w);
    expect(await has(w)).toEqual(EVERYTHING);
    const id = await gone(w.h);
    expect(await has(w)).toEqual(NOTHING);
    expect(await stateOf(w.h, id)).toEqual({ state: 'left', stopped: null });
    expect([w.h.tg.textsTo(MALIKA.id), w.h.tg.textsTo(NODIR.id)]).toEqual([['Farida Weber has left UzSU. Their question to you is closed.'], ['Farida Weber has left UzSU and will not answer your question.']]);
  });

  it.each<[string, { id: number }, { id: number }, 'DE' | 'UK', string]>([
    ['the same rank', RUSTAM, FARIDA, 'DE', 'refused'],
    ['a lower rank', MALIKA, FARIDA, 'DE', 'refused'],
    ['the leadership of another country', OYBEK, FARIDA, 'DE', 'refused'],
    ['somebody without a position', KAMILA, MALIKA, 'DE', 'refused'],
    ['themselves', LENA, LENA, 'DE', 'refused'],
    ['the owner themselves', OWNER, OWNER, 'Global' as 'DE', 'refused'],
    ['the leadership in a country where the person has nothing', OYBEK, FARIDA, 'UK', 'gone'],
  ])('is refused to %s, and nothing ends', async (_who, actor, person, country, outcome) => {
    const { h } = await world();
    expect(await h.app.leaving.look(actor.id, person.id, country)).toEqual({ outcome });
    expect(await leaves(h, actor, person, country)).toEqual({ outcome });
    expect((await h.rawStore.positions.of(person.id)).map(({ state }) => state)).toEqual(['confirmed']);
    expect(await testPrisma().departure.count()).toBe(0);
  });

  it.each<[string, { id: number }]>([
    ['an executive of the team', RUSTAM],
    ['the leadership of the country', LENA],
    ['the owner', OWNER],
  ])('is open to %s for an officer', async (_who, actor) => {
    const { h } = await world();
    expect(await h.app.leaving.look(actor.id, MALIKA.id, 'DE')).toMatchObject({ outcome: 'allowed', elsewhere: false });
    expect(await leaves(h, actor, MALIKA)).toMatchObject({ outcome: 'leaving' });
    expect((await h.rawStore.positions.of(MALIKA.id)).map(({ state, endedBy, endedWhy }) => [state, endedBy, endedWhy])).toEqual([['ended', actor.id, 'removed']]);
  });

  describe('by the Global chairperson, who is not the owner', () => {
    async function chaired(): Promise<World> {
      const w = await world();
      w.h.tg.setStatus(GROUP_ID, CHAIR.id, 'member');
      await confirmed(w.h, CHAIR, { country: 'Global', rank: 'leadership', team: null });
      return w;
    }

    it('keeps the last leadership of a branch, which only the owner ends', async () => {
      const { h } = await chaired();
      expect(await leaves(h, CHAIR, LENA)).toEqual({ outcome: 'last_leadership' });
      expect((await h.rawStore.positions.of(LENA.id)).map(({ state }) => state)).toEqual(['confirmed']);
      expect(await leaves(h, OWNER, LENA)).toMatchObject({ outcome: 'leaving' });
    });

    it('ends the leadership of a branch that somebody else leads too', async () => {
      const { h } = await chaired();
      await confirmed(h, KAMILA, { rank: 'leadership', team: null });
      expect(await leaves(h, CHAIR, LENA)).toMatchObject({ outcome: 'leaving' });
    });

    it('never ends the owner', async () => {
      const { h } = await chaired();
      expect(await leaves(h, CHAIR, OWNER, 'Global')).toEqual({ outcome: 'refused' });
    });

    it('leaves the Linear account of a country they have no place in for somebody by hand', async () => {
      const { h, de } = await chaired();
      const id = await gone(h, CHAIR);
      expect((await h.rawStore.departures.find(id))!.steps.linear).toMatchObject({ state: 'done', places: [{ workspace: 'DE_IT', outcome: 'by_hand' }] });
      expect([de.mutations, await stateOf(h, id)]).toEqual([[], { state: 'left', stopped: null }]);
    });
  });

  it('does nothing twice when it is pressed twice', async () => {
    const w = await world();
    const { app } = w.h;
    await furnish(w);
    const both = await Promise.all([app.leaving.leave(LENA.id, FARIDA.id, 'DE'), app.leaving.leave(LENA.id, FARIDA.id, 'DE')]);
    await app.idle();
    expect(both.map(({ outcome }) => outcome).sort()).toEqual(['leaving', 'under_way']);
    expect(await leaves(w.h, LENA, FARIDA)).toEqual({ outcome: 'gone' });
    expect([await testPrisma().departure.count(), w.h.tg.textsTo(MALIKA.id).length, w.de.mutations.map(({ method }) => method)]).toEqual([1, 1, ['suspendAccount']]);
  });

  it('keeps what belongs to a place in another country', async () => {
    const w = await world();
    await furnish(w);
    await confirmed(w.h, FARIDA, { country: 'UK', rank: 'officer', team: 'it' });
    await nudge(w.h, OYBEK, FARIDA, 'UK_OPS:issue-2');
    const id = await gone(w.h);
    expect(await has(w)).toEqual({ ...EVERYTHING, positions: ['confirmed UK it', 'ended DE finance-coop', 'ended DE it'], invites: 0, groupLinks: 0, suspended: ['lu-farida'], nudges: ['dropped left', 'dropped left', 'waiting'], onTheLists: false });
    expect([w.de.inactive, w.uk.inactive, await stateOf(w.h, id)]).toEqual([['lu-farida'], [], { state: 'left', stopped: null }]);
  });

  it.each([['without an address', false, null], ['whose address they wrote themselves', true, null], ['whose address they wrote themselves, beside a link whose Linear user is gone', true, 'DE_IT:lu-old']])('touches no Linear account that nobody has proven to be theirs, of a person %s', async (_name, own, linearId) => {
    const { h, de } = await world();
    if (own) await addressed(h, MALIKA, 'malika@uzsu.example', MALIKA);
    if (linearId !== null) await testPrisma().registerPerson.updateMany({ where: { telegramId: BigInt(MALIKA.id) }, data: { linearId } });
    // Linear lets the owner suspend any account, so only the missing proof holds this one.
    const id = await gone(h, OWNER, MALIKA);
    expect((await h.rawStore.departures.find(id))!.steps.linear).toMatchObject({ state: 'done', places: [{ workspace: 'DE_IT', outcome: 'by_hand' }] });
    expect(de.mutations).toEqual([]);
  });

  it('leaves an account for somebody by hand when its address moves to another member right before it is suspended', async () => {
    const { h, de } = await world();
    await addressed(h, NODIR, 'malika@uzsu.example', OWNER);
    const change = h.rawStore.departures.change.bind(h.rawStore.departures);
    vi.spyOn(h.rawStore.departures, 'change').mockImplementation(async (id, changed, at) => {
      if (changed.steps?.linear?.places?.[0]?.outcome === 'sending') {
        await addressed(h, NODIR, null, OWNER);
        await addressed(h, MALIKA, 'malika@uzsu.example', OWNER);
      }
      return change(id, changed, at);
    });
    const id = await gone(h, LENA, NODIR);
    expect(de.mutations).toEqual([]);
    expect((await h.rawStore.departures.find(id))!.steps.linear).toMatchObject({ state: 'done', places: [{ workspace: 'DE_IT', outcome: 'by_hand', accountId: 'DE_IT:lu-malika' }] });
  });

  it('goes on to Linear when Telegram does not revoke a link into a group, and Try again ends the link', async () => {
    const w = await world();
    await furnish(w);
    w.h.tg.failNext('revokeChatInviteLink', 400, 'Bad Request: not enough rights');
    const id = await gone(w.h);
    expect(await has(w)).toEqual({ ...NOTHING, groupLinks: 1 });
    expect(await stateOf(w.h, id)).toEqual({ state: 'leaving', stopped: 'failed' });

    expect(await w.h.app.leaving.retry(LENA.id, id, 'again')).toEqual({ outcome: 'going_on' });
    await w.h.app.idle();
    expect(await has(w)).toEqual(NOTHING);
    expect([await stateOf(w.h, id), w.de.mutations.length]).toEqual([{ state: 'left', stopped: null }, 1]);
  });
});

describe('a right that is lost on the way', () => {
  const out = ({ tg }: Harness): void => tg.setStatus(GROUP_ID, LENA.id, 'left');

  it('stops before the next step, until somebody who may tries again', async () => {
    const w = await world();
    const { h } = w;
    await furnish(w);
    const close = h.rawStore.departures.closeQuestions.bind(h.rawStore.departures);
    vi.spyOn(h.rawStore.departures, 'closeQuestions').mockImplementation(async (id, at) => {
      out(h);
      return close(id, at);
    });
    const id = await gone(h);
    expect(await has(w)).toEqual({ ...NOTHING, reminders: ['active'], routines: [true], picture: { avatar: 'fox' }, suspended: [] });
    expect(await stateOf(h, id)).toEqual({ state: 'leaving', stopped: 'refused' });
    expect(await h.app.leaving.retry(LENA.id, id, 'again')).toEqual({ outcome: 'refused' });
    await h.app.leaving.tick();
    expect((await has(w)).suspended).toEqual([]);

    expect(await h.app.leaving.retry(OWNER.id, id, 'again')).toEqual({ outcome: 'going_on' });
    await h.app.idle();
    expect(await has(w)).toEqual(NOTHING);
  });

  it('suspends no account when it is lost right before Linear is written, and stops as refused', async () => {
    const { h, de } = await world();
    const change = h.rawStore.departures.change.bind(h.rawStore.departures);
    vi.spyOn(h.rawStore.departures, 'change').mockImplementation(async (id, changed, at) => {
      if (changed.steps?.linear?.places?.[0]?.outcome === 'sending') out(h);
      return change(id, changed, at);
    });
    const id = await gone(h);
    expect([de.mutations, await stateOf(h, id)]).toEqual([[], { state: 'leaving', stopped: 'refused' }]);
  });

  it('waits while Telegram does not answer whether it is still there, and goes on by itself', async () => {
    const w = await world();
    await furnish(w);
    const close = w.h.rawStore.departures.closeQuestions.bind(w.h.rawStore.departures);
    const silent = `${GROUP_ID}:${LENA.id}`;
    vi.spyOn(w.h.rawStore.departures, 'closeQuestions').mockImplementation(async (id, at) => {
      w.h.tg.silent.add(silent);
      return close(id, at);
    });
    const id = await gone(w.h);
    await w.h.app.leaving.tick();
    expect([(await has(w)).reminders, await stateOf(w.h, id)]).toEqual([['active'], { state: 'leaving', stopped: null }]);
    w.h.tg.silent.delete(silent);
    await w.h.app.leaving.tick();
    expect([await has(w), await stateOf(w.h, id)]).toEqual([NOTHING, { state: 'left', stopped: null }]);
  });
});

describe('taking a leaving back', () => {
  it('ends no claim, invite or link once it is taken back between the answer of Telegram and the step', async () => {
    const w = await world();
    await furnish(w);
    const { app, rawStore } = w.h;
    const id = randomUUID();
    afterTheAnswer(w.h, async () => (await rawStore.departures.find(id)) !== null, () => app.leaving.takeBack(OWNER.id, id));
    await app.leaving.leave(LENA.id, FARIDA.id, 'DE', id);
    await app.idle();
    // The reminders of tasks ended with the press itself.
    expect(await has(w)).toEqual({ ...EVERYTHING, nudges: ['dropped left', 'dropped left'] });
    expect(await stateOf(w.h, id)).toEqual({ state: 'returned', stopped: null });
  });

  it('suspends no account once it is taken back between the last answer of Telegram and the request to Linear', async () => {
    const { h, de } = await world();
    const { app, rawStore } = h;
    const id = randomUUID();
    const sending = async (): Promise<boolean> => (await rawStore.departures.find(id))?.steps.linear?.places?.[0]?.outcome === 'sending';
    afterTheAnswer(h, sending, () => app.leaving.takeBack(OWNER.id, id));
    await app.leaving.leave(LENA.id, FARIDA.id, 'DE', id);
    await app.idle();
    expect([de.mutations, await stateOf(h, id)]).toEqual([[], { state: 'returned', stopped: null }]);
  });

  it('gives back no account once a new leaving began between the last answer of Telegram and the request to Linear', async () => {
    const { h, de } = await world();
    const { app, rawStore } = h;
    const first = await gone(h);
    const sending = async (): Promise<boolean> => (await rawStore.departures.find(first))?.backSteps.linear?.places?.[0]?.outcome === 'sending';
    let second: LeavingStarted | null = null;
    afterTheAnswer(h, sending, async () => {
      // As another process does whose run of it stopped, which alone lets a new leaving begin.
      await rawStore.departures.change(first, { stopped: 'failed' }, h.now.value);
      second = await app.leaving.leave(OWNER.id, FARIDA.id, 'DE');
    });
    await app.leaving.takeBack(LENA.id, first);
    await app.idle();
    expect(second).toMatchObject({ outcome: 'leaving' });
    expect([de.mutations.map(({ method }) => method), de.inactive, await stateOf(h, first)]).toEqual([['suspendAccount'], ['lu-farida'], { state: 'returned', stopped: null }]);
  });

  it('ends a lower position given since, as confirming the higher one would', async () => {
    const { h } = await world();
    const id = await gone(h);
    const lower = await confirmed(h, FARIDA);
    expect(await h.app.leaving.takeBack(LENA.id, id)).toEqual({ outcome: 'returning' });
    await h.app.idle();
    const rows = await h.rawStore.positions.of(FARIDA.id);
    expect(rows.filter(({ state }) => state === 'confirmed').map(({ rank }) => rank)).toEqual(['executive']);
    expect(rows.find((row) => row.id === lower)).toMatchObject({ state: 'ended', endedBy: LENA.id, endedWhy: 'promoted' });
  });

  it('leaves an account suspended that was so before the leaving', async () => {
    const { h, de } = await world();
    de.inactive.push('lu-farida');
    const id = await gone(h);
    await h.app.leaving.takeBack(LENA.id, id);
    await h.app.idle();
    expect([de.mutations, de.inactive, await stateOf(h, id)]).toEqual([[], ['lu-farida'], { state: 'returned', stopped: null }]);
  });

  it.each([
    ['one minute before the day is over', BACK_FOR_MS - MINUTE, 'returning', BACK],
    ['one minute after it', BACK_FOR_MS + MINUTE, 'late', NOTHING],
  ])('%s', async (_when, passed, outcome, left) => {
    const w = await world();
    await furnish(w);
    const id = await gone(w.h);
    later(w.h, passed);
    await w.h.app.leaving.tick();
    expect(await w.h.app.leaving.takeBack(LENA.id, id)).toEqual({ outcome });
    await w.h.app.idle();
    expect(await has(w)).toEqual(left);
  });

  it.each<[string, { id: number }, string]>([
    ['the one who started it', LENA, 'returning'],
    ['somebody above them', OWNER, 'returning'],
    ['somebody below them who may end the position too', RUSTAM, 'refused'],
    ['the person themselves', MALIKA, 'refused'],
  ])('is for %s: %s', async (_who, actor, outcome) => {
    const { h } = await world();
    const id = await gone(h, LENA, MALIKA);
    expect(await h.app.leaving.takeBack(actor.id, id)).toEqual({ outcome });
  });

  it('is not for somebody below a leader whom the files alone name', async () => {
    const { h } = await world();
    await testPrisma().position.deleteMany({ where: { telegramId: LENA.id } });
    await h.app.positions.load();
    const id = await gone(h, LENA, MALIKA);
    expect(await h.app.leaving.takeBack(RUSTAM.id, id)).toEqual({ outcome: 'refused' });
    expect(await h.app.leaving.takeBack(OWNER.id, id)).toEqual({ outcome: 'returning' });
  });

  it('says which reminder stayed off when as many are on as may be', async () => {
    const { h } = await world();
    const { id: off } = await reminder(h, MALIKA);
    const id = await gone(h, LENA, MALIKA);
    for (let count = 0; count < MAX_MEMBER_REMINDERS; count += 1) await reminder(h, MALIKA, `Newer ${count}`);
    await h.app.leaving.takeBack(LENA.id, id);
    await h.app.idle();
    const { backSteps, state } = (await h.rawStore.departures.find(id))!;
    expect([state, backSteps.reminders]).toEqual(['returned', { state: 'done', stayedOff: [{ kind: 'reminder', id: off, why: 'full' }] }]);
  });

  it('keeps the picture while the way back runs past its day, and deletes one whose day is over', async () => {
    const w = await world();
    const { h } = w;
    const { departures } = h.rawStore;
    await furnish(w);
    const id = await gone(h);
    later(h, BACK_FOR_MS - MINUTE);
    const over = (): Promise<number> => departures.dropPictures(new Date(h.now.value.getTime() - BACK_FOR_MS));
    expect(await over()).toBe(0);
    const dropped: number[] = [];
    const back = departures.returnPicture.bind(departures);
    vi.spyOn(departures, 'returnPicture').mockImplementation(async (which, at) => {
      later(h, 2 * MINUTE);
      dropped.push(await over());
      return back(which, at);
    });
    await h.app.leaving.takeBack(LENA.id, id);
    await h.app.idle();
    expect([dropped, (await has(w)).picture]).toEqual([[0], { avatar: 'fox' }]);

    await gone(h);
    later(h, BACK_FOR_MS);
    expect([await over(), await over()]).toEqual([1, 0]);
  });

  it('first tells the other side of a question that closed right before it', async () => {
    const w = await world();
    const { h } = w;
    await furnish(w);
    const close = h.rawStore.departures.closeQuestions.bind(h.rawStore.departures);
    const stopped = vi.spyOn(h.rawStore.departures, 'closeQuestions').mockImplementation(async (id, at) => {
      await close(id, at);
      throw new Error('stopped');
    });
    const id = await gone(h);
    expect([h.tg.textsTo(MALIKA.id), h.tg.textsTo(NODIR.id)]).toEqual([[], []]);
    stopped.mockRestore();
    await h.app.leaving.takeBack(LENA.id, id);
    await h.app.idle();
    expect([h.tg.textsTo(MALIKA.id), h.tg.textsTo(NODIR.id)]).toEqual([['The question from Farida Weber to you is closed.'], ['Your question to Farida Weber is closed.']]);
    expect([await has(w), await stateOf(h, id)]).toEqual([BACK, { state: 'returned', stopped: null }]);
  });
});

describe('a leaving that stopped', () => {
  /** Dies at the n-th write, or at the first that `n` holds for: before it is stored, or right after. Nothing is stored from then on until `revive`. */
  function dying({ rawStore: { departures, positions } }: Harness, n: number | ((args: unknown[]) => boolean), when: 'before' | 'after'): { revive: () => void; died: () => boolean } {
    let count = 0;
    let dead = false;
    let alive = false;
    const mortal =
      <A extends unknown[], T>(work: (...args: A) => Promise<T>) =>
      async (...args: A): Promise<T> => {
        if (alive) return work(...args);
        count += 1;
        const now = !dead && (typeof n === 'number' ? count === n : n(args));
        if (now && when === 'after') await work(...args);
        if (now) dead = true;
        if (dead) throw new Error('stopped');
        return work(...args);
      };
    const change = departures.change.bind(departures);
    const close = departures.closeQuestions.bind(departures);
    const take = departures.takePicture.bind(departures);
    const back = departures.returnPicture.bind(departures);
    const locked = positions.locked.bind(positions) as (...args: unknown[]) => Promise<unknown>;
    vi.spyOn(departures, 'change').mockImplementation(mortal(change));
    vi.spyOn(departures, 'closeQuestions').mockImplementation(mortal(close));
    vi.spyOn(departures, 'takePicture').mockImplementation(mortal(take));
    vi.spyOn(departures, 'returnPicture').mockImplementation(mortal(back));
    vi.spyOn(positions, 'locked').mockImplementation(mortal(locked));
    return { revive: () => void (alive = true), died: () => dead };
  }

  it.each(['before', 'after'] as const)('goes on after a restart at every write, stopped %s it was stored, and nothing runs twice', { timeout: 120_000 }, async (when) => {
    let n = 1;
    for (; ; n += 1) {
      const w = await world();
      const { h, de } = w;
      await furnish(w);
      de.pendingInvites.push('farida@uzsu.example');
      const { revive, died } = dying(h, n, when);
      await h.app.leaving.leave(LENA.id, FARIDA.id, 'DE').catch(() => undefined);
      await h.app.idle();
      if (!died()) break;
      revive();
      // A stop before the first write was stored is a leaving that never began.
      if ((await testPrisma().departure.count()) === 0) await h.app.leaving.leave(LENA.id, FARIDA.id, 'DE');
      await h.app.leaving.tick();
      await h.app.idle();
      expect(await has(w), `stop at write ${n}`).toEqual(NOTHING);
      const { id } = await testPrisma().departure.findFirstOrThrow({ select: { id: true } });
      expect((await h.rawStore.departures.find(id))!.steps.linear?.places?.map(({ workspace, outcome }) => ({ workspace, outcome })), `stop at write ${n}`).toEqual([{ workspace: 'DE_IT', outcome: 'suspended' }]);
      expect(de.mutations.map(({ method }) => method), `stop at write ${n}`).toEqual(['cancelInvite', 'suspendAccount']);
      expect(Math.max(h.tg.textsTo(MALIKA.id).length, h.tg.textsTo(NODIR.id).length), `stop at write ${n}`).toBeLessThanOrEqual(1);
      vi.restoreAllMocks();
    }
    expect(n).toBeGreaterThan(15);
  });

  it.each(['before', 'after'] as const)('comes back after a restart at every write of the way back, stopped %s it was stored', { timeout: 120_000 }, async (when) => {
    let n = 1;
    for (; ; n += 1) {
      const w = await world();
      const { h, de } = w;
      await furnish(w);
      const id = await gone(h);
      const { revive, died } = dying(h, n, when);
      await h.app.leaving.takeBack(LENA.id, id).catch(() => undefined);
      await h.app.idle();
      if (!died()) break;
      revive();
      if ((await stateOf(h, id)).state === 'left') await h.app.leaving.takeBack(LENA.id, id);
      await h.app.leaving.tick();
      await h.app.idle();
      expect(await has(w), `stop at write ${n}`).toEqual(BACK);
      expect(de.mutations.map(({ method }) => method), `stop at write ${n}`).toEqual(['suspendAccount', 'reactivateAccount']);
      vi.restoreAllMocks();
    }
    expect(n).toBeGreaterThan(8);
  });

  it.each([
    ['nothing else', false],
    ['a stop right behind it', true],
  ])('says on the card that one person was not told when Telegram did not take the line, with %s, and sends it to nobody twice', async (_with, stops) => {
    const w = await world();
    const { h } = w;
    await furnish(w);
    h.tg.failNext('sendMessage', 403, 'Forbidden: bot was blocked by the user', MALIKA.id);
    const linesTo = (id: number): boolean[] => h.tg.calls.filter(({ method, payload }) => method === 'sendMessage' && payload.chat_id === id).map(({ failed }) => failed);
    const { revive, died } = dying(h, () => stops && linesTo(MALIKA.id).length > 0, 'before');
    const id = await gone(h);
    expect(died()).toBe(stops);
    revive();
    await h.app.leaving.tick();
    const { facts } = (await h.app.leavingDesk.view(id, LENA.id))!;
    expect([facts.find(({ label }) => label === 'Questions')?.items, linesTo(MALIKA.id), linesTo(NODIR.id)]).toEqual([['1 person not told'], [true], [false]]);
  });

  it('leaves an account by hand on the way back that somebody else may have suspended while it was down', async () => {
    const { h, de } = await world();
    const { revive, died } = dying(h, ([, change]) => (change as Partial<Departure> | undefined)?.steps?.linear?.places?.[0]?.outcome === 'sending', 'after');
    const id = await gone(h);
    expect([died(), de.mutations]).toEqual([true, []]);
    de.inactive.push('lu-farida');
    revive();
    await h.app.leaving.tick();
    expect(await stateOf(h, id)).toEqual({ state: 'left', stopped: null });
    await h.app.leaving.takeBack(LENA.id, id);
    await h.app.idle();
    const { state, backSteps } = (await h.rawStore.departures.find(id))!;
    expect([de.mutations, de.inactive, state, backSteps.linear?.places?.map(({ outcome }) => outcome)]).toEqual([[], ['lu-farida'], 'returned', ['by_hand']]);
  });

  it.each([
    ['nothing else', false],
    ['a stop right behind the next look at the invite', true],
  ])('suspends the account of somebody who joined by an invite that could not be cancelled, on Try again with %s', async (_with, stops) => {
    const { h, de } = await world();
    de.invite('lu-farida');
    de.failOn.cancelInvite = new LinearError('not allowed here', 'GRAPHQL');
    const id = await gone(h);
    const linear = async (): Promise<unknown[]> => {
      const { steps, state, stopped } = (await h.rawStore.departures.find(id))!;
      return [state, stopped, steps.linear?.linearInvites?.[0]?.outcome, steps.linear?.places?.[0]?.outcome];
    };
    expect([await linear(), de.inactive]).toEqual([['leaving', 'failed', 'failed', 'none'], []]);

    de.accept('lu-farida');
    const { revive, died } = dying(h, ([, change]) => stops && (change as Partial<Departure> | undefined)?.steps?.linear?.linearInvites?.[0]?.outcome === 'none', 'after');
    await h.app.leaving.retry(LENA.id, id, 'again');
    await h.app.idle();
    expect([died(), de.inactive]).toEqual([stops, stops ? [] : ['lu-farida']]);
    revive();
    await h.app.leaving.tick();
    expect([await linear(), de.inactive]).toEqual([['left', null, 'none', 'suspended'], ['lu-farida']]);
  });

  it('looks for the account again after a stop once an invite was closed by somebody joining', async () => {
    const { h, de } = await world();
    de.invite('lu-farida');
    de.failOn.cancelInvite = new LinearError('no answer', 'NETWORK', { mayHaveWritten: true });
    const id = await gone(h);
    // The invite is gone, and Linear does not show the account yet.
    de.pendingInvites.length = 0;
    const { revive, died } = dying(h, ([, change]) => (change as Partial<Departure> | undefined)?.steps?.linear?.state === 'done', 'before');
    await h.app.leaving.retry(LENA.id, id, 'again');
    await h.app.idle();
    const { linear } = (await h.rawStore.departures.find(id))!.steps;
    expect([died(), linear?.linearInvites?.[0]?.outcome, linear?.places?.[0]?.outcome]).toEqual([true, 'closed', 'none']);
    de.accept('lu-farida');
    revive();
    await h.app.leaving.tick();
    expect([await stateOf(h, id), de.inactive]).toEqual([{ state: 'left', stopped: null }, ['lu-farida']]);
  });

  it('switches nothing more off on Try again once they have a place in another country, and gives back what was off', async () => {
    const w = await world();
    const { h } = w;
    await furnish(w);
    const off = vi.spyOn(h.rawStore.routines, 'switch').mockRejectedValue(new Error('database down'));
    const id = await gone(h);
    off.mockRestore();
    const own = async (): Promise<unknown[]> => [(await has(w)).reminders, (await has(w)).routines];
    expect([await stateOf(h, id), await own()]).toEqual([{ state: 'leaving', stopped: 'failed' }, [['off'], [true]]]);
    await confirmed(h, FARIDA, { country: 'UK', team: 'it' });
    await h.app.leaving.retry(LENA.id, id, 'again');
    await h.app.idle();
    expect([await stateOf(h, id), await own()]).toEqual([{ state: 'left', stopped: null }, [['off'], [true]]]);
    await h.app.leaving.takeBack(LENA.id, id);
    await h.app.idle();
    expect(await own()).toEqual([['active'], [true]]);
  });

  it('ends nothing more once they have a position in the country again', async () => {
    const w = await world();
    const { h } = w;
    await furnish(w);
    const off = vi.spyOn(h.rawStore, 'privateReminders').mockRejectedValue(new Error('database down'));
    const id = await gone(h);
    expect(await stateOf(h, id)).toEqual({ state: 'leaving', stopped: 'failed' });
    off.mockRestore();
    await confirmed(h, FARIDA);
    await h.app.leaving.retry(LENA.id, id, 'again');
    await h.app.idle();
    expect(await has(w)).toEqual({ ...NOTHING, positions: ['confirmed DE finance-coop', 'ended DE finance-coop', 'ended DE it'], reminders: ['active'], routines: [true], picture: { avatar: 'fox' }, suspended: [], onTheLists: true });
    expect(await leaves(h, LENA, FARIDA)).toMatchObject({ outcome: 'leaving' });
  });

  it('does not hold up a new leaving when its way back stopped halfway, and what it still owed comes back with the next', async () => {
    const w = await world();
    const { h } = w;
    await furnish(w);
    const first = await gone(h);
    const back = vi.spyOn(h.rawStore, 'privateReminders').mockRejectedValue(new Error('database down'));
    await h.app.leaving.takeBack(LENA.id, first);
    await h.app.idle();
    expect(await stateOf(h, first)).toEqual({ state: 'returning', stopped: 'failed' });
    back.mockRestore();
    later(h, MINUTE);
    const second = await gone(h);
    expect([await stateOf(h, first), await stateOf(h, second), (await has(w)).positions]).toEqual([{ state: 'returned', stopped: null }, { state: 'left', stopped: null }, ['ended DE finance-coop', 'ended DE it']]);
    await h.app.leaving.takeBack(LENA.id, second);
    await h.app.idle();
    expect([await has(w), w.de.mutations.map(({ method }) => method)]).toEqual([BACK, ['suspendAccount', 'reactivateAccount']]);
  });
});

describe('the card of somebody who left, asked for in words', () => {
  type Who = typeof LENA;
  /** `who` writes it in the private chat and the model calls the tool. Returns what the tool answered. */
  async function says({ h }: World, who: Who, name: string, input: Record<string, unknown>): Promise<string> {
    await submitDetails(h.rawStore, who.id);
    h.model.script(tool(name, input), text('Noted.'));
    await h.send(privateText(who, 'as I say'));
    await h.app.idle();
    return h.model.toolResults(h.model.requests.length - 1)[0]!.content as string;
  }
  const cardOf = ({ h }: World, who: Who): ShownMessage => h.tg.message(who.id, h.tg.cardsIn(who.id).at(-1)!.messageId);
  const labels = (card: ShownMessage): string[] => card.buttons.map(({ text: label }) => label);
  const states = async ({ h }: World, { id }: Who): Promise<string[]> => (await h.rawStore.positions.of(id)).map(({ state }) => state);
  async function press(w: World, who: Who, label: string, card = cardOf(w, who)): Promise<void> {
    await w.h.press(who, card, label);
    await w.h.app.idle();
  }

  it('says what ends and ends nothing, then on the press how it went, and takes it back', async () => {
    const w = await world();
    await says(w, LENA, 'person_left', { name: 'Farida' });
    const card = cardOf(w, LENA);
    const seen = async (): Promise<unknown[]> => {
      const { text: words, buttons } = w.h.tg.message(LENA.id, card.messageId);
      return [words.split('\n'), buttons.map(({ text: label }) => label), await states(w, FARIDA), [...w.de.inactive]];
    };
    const before = await seen();
    await press(w, LENA, 'Remove Farida');
    const after = await seen();
    await press(w, LENA, 'Take back', w.h.tg.message(LENA.id, card.messageId));
    const who = ['Farida Weber', 'Finance executive · Germany', ''];
    const hand = 'By hand: Notion; remove from Telegram group Germany exec';
    expect(before).toEqual([
      ['Left UzSU', '', ...who.slice(0, 2), 'Ends: Position, reminders, routines, open questions, open invites, Linear account', 'Linear: DE_EXEC_IT: Found', 'Open tasks: No open tasks in your teams', hand, 'Undo: 24 hours. Invites and questions stay closed.'],
      ['Remove Farida', 'Cancel'],
      ['confirmed'],
      [],
    ]);
    expect(after).toEqual([
      [...who, 'Left UzSU', 'Position: Ended', 'Reminders and routines: Off', 'Linear: DE_EXEC_IT: Suspended', `Open tasks: No open tasks in your teams; ${OUTSIDE}`, hand, '', 'Take back until 9 Nov 2026, 13:00 Berlin'],
      ['Take back'],
      ['ended'],
      ['lu-farida'],
    ]);
    expect(await seen()).toEqual([
      [...who, 'Back in UzSU', 'Position: Back', 'Reminders and routines: On again', 'Linear: DE_EXEC_IT: Active again', 'Stay closed: Invites and questions'],
      [],
      ['confirmed'],
      [],
    ]);
  });

  it('says to the owner that there are no open tasks at all, before and after the press', async () => {
    const w = await world();
    await says(w, OWNER, 'person_left', { name: 'Farida' });
    const card = cardOf(w, OWNER);
    const line = (): string | undefined => w.h.tg.message(OWNER.id, card.messageId).text.split('\n').find((each) => each.startsWith('Open tasks'));
    const before = line();
    await press(w, OWNER, 'Remove Farida');
    expect([before, line()]).toEqual(['Open tasks: None', 'Open tasks: None']);
  });

  it('says that plain access ends with the group, where the group alone still gives it', async () => {
    const w = await world();
    w.h.tg.setStatus(FINANCE_GROUP, MALIKA.id, 'member');
    await says(w, LENA, 'person_left', { name: 'Malika' });
    const officer = cardOf(w, LENA).text;
    await says(w, LENA, 'person_left', { name: 'Farida' });
    const executive = cardOf(w, LENA).text;
    expect([officer, executive].map((said) => said.split('\n').find((line) => line.startsWith('By hand')))).toEqual([
      'By hand: Notion; Linear DE_EXEC_IT; remove from Telegram groups Germany members, Germany Finance (ends plain access to Rais)',
      'By hand: Notion; remove from Telegram group Germany exec',
    ]);
  });

  it('ends nothing for somebody of the same rank or of another country, nor once the right is lost', async () => {
    const w = await world();
    const { h } = w;
    const said = [await says(w, RUSTAM, 'person_left', { name: 'Farida' }), await says(w, OYBEK, 'person_left', { name: 'Farida' })];
    const cards = [h.tg.cardsIn(RUSTAM.id).length, h.tg.cardsIn(OYBEK.id).length];
    await says(w, RUSTAM, 'person_left', { name: 'Malika' });
    // Still in the exec group, now without a place above Malika.
    await h.app.leaving.leave(LENA.id, RUSTAM.id, 'DE');
    await h.app.idle();
    await press(w, RUSTAM, 'Remove Malika');
    expect([said.map((words) => words.includes('only somebody above them')), cards, await states(w, FARIDA), await states(w, MALIKA)]).toEqual([[true, true], [0, 0], ['confirmed'], ['confirmed']]);
  });

  it('is taken back by nobody who has lost the right since', async () => {
    const w = await world();
    const { h } = w;
    await says(w, RUSTAM, 'person_left', { name: 'Malika' });
    await press(w, RUSTAM, 'Remove Malika');
    const card = cardOf(w, RUSTAM);
    await press(w, FARIDA, 'Take back', card);
    const other = [h.tg.toasts.at(-1), await states(w, MALIKA)];
    await h.app.leaving.leave(LENA.id, RUSTAM.id, 'DE');
    await h.app.idle();
    await press(w, RUSTAM, 'Take back', card);
    expect([labels(card), other, h.tg.toasts.at(-1), await states(w, MALIKA)]).toEqual([['Take back'], ['Only somebody above can do this', ['ended']], 'Only somebody above can do this', ['ended']]);
  });

  it('asks which one is meant when two have the name', async () => {
    const w = await world();
    for (const [who, fullName] of [[RUSTAM, 'Timur Aliev'], [MALIKA, 'Timur Karimov']] as const) await w.h.rawStore.saveMemberDetails({ telegramId: who.id, fullName, email: `${who.id}@example.org`, position: 'Helper', now: w.h.now.value });
    const said = await says(w, LENA, 'person_left', { name: 'Timur' });
    const cards = w.h.tg.cardsIn(LENA.id).length;
    await says(w, LENA, 'person_left', { name: 'Timur Karimov' });
    expect([said, cards, cardOf(w, LENA).text.split('\n').includes('Timur Karimov')]).toEqual([
      '{"error":"Not proposed: more than one fits: Timur Aliev (Finance executive · Germany); Timur Karimov (Finance officer · Germany). Ask in one line which one is meant. Nothing ended."}',
      0,
      true,
    ]);
  });

  /** The process starts anew over the same database and the same Telegram. */
  async function restarted({ h, de, uk }: World): Promise<void> {
    const again = await createHarness({ register, people, store: h.rawStore, world: h.tg.world, clock: h.now, linearClient: new WorkspaceLinearClient([{ label: 'DE_IT', client: de }, { label: 'UK_OPS', client: uk }]) });
    again.tg.setStatus(GROUP_ID, LENA.id, 'member');
    await again.app.positions.load();
    await again.app.recover();
    await again.app.idle();
  }

  it('shows how it stands after a stop right behind the press, and no interruption', async () => {
    const w = await world();
    const { h } = w;
    await says(w, LENA, 'person_left', { name: 'Farida' });
    const [row] = await testPrisma().pendingAction.findMany({ where: { kind: 'person_left' } });
    // What the press does before the process stops: the card is taken and the leaving begins.
    await h.rawStore.claimPending(row!.id, h.now.value);
    await h.app.leaving.leave(LENA.id, FARIDA.id, 'DE', row!.id);
    await h.app.idle();
    await restarted(w);
    const card = cardOf(w, LENA);
    expect([card.text.split('\n').slice(0, 4), labels(card)]).toEqual([['Farida Weber', 'Finance executive · Germany', '', 'Left UzSU'], ['Take back']]);
  });

  it.each([
    ['Take back', true, 'Back in UzSU'],
    ['Take back', false, INTERRUPTED],
    ['Try again', true, 'Left UzSU'],
    ['Try again', false, INTERRUPTED],
  ] as const)('says after a stop behind the press on %s, with the departure moved by it: %s, what is true', async (label, moved, said) => {
    const w = await world();
    const { h } = w;
    const id = await gone(h);
    if (label === 'Try again') await h.rawStore.departures.change(id, { state: 'leaving', stopped: 'failed' }, h.now.value);
    await says(w, LENA, 'person_left', { name: 'Farida' });
    const [row] = await testPrisma().pendingAction.findMany({ where: { kind: 'person_left' } });
    const offered = labels(cardOf(w, LENA))[0];
    await h.rawStore.claimPending(row!.id, h.now.value);
    if (moved) await (label === 'Try again' ? h.app.leaving.retry(LENA.id, id, 'again') : h.app.leaving.takeBack(LENA.id, id));
    await h.app.idle();
    await restarted(w);
    expect([offered, cardOf(w, LENA).text.includes(said)]).toEqual([label, true]);
  });

  it('shows whoever is above the one who pressed how it stands, with Take back, and nobody beside them', async () => {
    const w = await world();
    await says(w, RUSTAM, 'person_left', { name: 'Malika' });
    await press(w, RUSTAM, 'Remove Malika');
    const beside = [await says(w, FARIDA, 'person_left', { name: 'Malika' }), w.h.tg.cardsIn(FARIDA.id).length];
    await says(w, LENA, 'person_left', { name: 'Malika' });
    const card = cardOf(w, LENA);
    await press(w, LENA, 'Take back');
    expect(beside).toEqual([expect.stringMatching(/nobody with a confirmed position has that name.* linear_suspend can still end/), 0]);
    expect([card.text.split('\n')[0], card.text.includes('Position: Ended'), labels(card)]).toEqual(['Left UzSU', true, ['Take back', 'Cancel']]);
    expect([await states(w, MALIKA), cardOf(w, LENA).text.split('\n')[3]]).toEqual([['confirmed'], 'Back in UzSU']);
  });

  it.each<[string, Who, boolean, { before: string[]; after: string[]; back: string; open: string[]; writes: string[] }]>([
    ['cancels an open Linear invite for whoever may, and taking back does not renew it', LENA, true, {
      before: ['Ends: Position, reminders, routines, open questions, open invites, Linear invite', 'Linear: DE_EXEC_IT: Open invite', 'By hand: Notion', 'Undo: 24 hours. Invites, Linear invites and questions stay closed.'],
      after: ['Linear invite: DE_EXEC_IT: Cancelled', 'Linear: DE_EXEC_IT: No account', 'By hand: Notion'],
      back: 'Stay closed: Invites, Linear invites and questions',
      open: [],
      writes: ['cancelInvite'],
    }],
    ['leaves an open Linear invite to somebody by hand for whoever may not cancel it', RUSTAM, true, {
      before: ['Ends: Position, reminders, routines, open questions, open invites', 'Linear: DE_EXEC_IT: Open invite', 'By hand: Notion; Linear DE_EXEC_IT: Invite still open', 'Undo: 24 hours. Invites and questions stay closed.'],
      after: ['Linear: DE_EXEC_IT: No account', 'By hand: Notion; Linear DE_EXEC_IT: Invite still open'],
      back: 'Stay closed: Invites and questions',
      open: ['malika@uzsu.example'],
      writes: [],
    }],
    ['cancels no invite to an address that whoever presses wrote themselves', LENA, false, {
      before: ['Ends: Position, reminders, routines, open questions, open invites', 'Linear: DE_EXEC_IT: Open invite', 'By hand: Notion; Linear DE_EXEC_IT: Invite still open', 'Undo: 24 hours. Invites and questions stay closed.'],
      after: ['Linear: DE_EXEC_IT: No account', 'By hand: Notion; Linear DE_EXEC_IT: Invite still open'],
      back: 'Stay closed: Invites and questions',
      open: ['malika@uzsu.example'],
      writes: [],
    }],
  ])('%s', async (_what, who, proven, expected) => {
    const w = await world(proven ? [...people, { name: 'Malika Weber', telegramId: MALIKA.id, linearEmail: 'malika@uzsu.example' }] : people);
    w.h.tg.setStatus(MEMBERS, MALIKA.id, 'left');
    w.de.invite('lu-malika');
    if (!proven) await addressed(w.h, MALIKA, 'malika@uzsu.example', who);
    await says(w, who, 'person_left', { name: 'Malika' });
    const card = cardOf(w, who);
    const lines = (): string[] => w.h.tg.message(who.id, card.messageId).text.split('\n').filter((line) => /^(Ends|Linear|By hand|Undo|Stay closed)/.test(line));
    const before = lines();
    await press(w, who, 'Remove Malika');
    const after = lines();
    await press(w, who, 'Take back', w.h.tg.message(who.id, card.messageId));
    expect({ before, after, back: lines().at(-1), open: w.de.pendingInvites, writes: w.de.mutations.map(({ method }) => method) }).toEqual(expected);
  });

  it('stands as stopped when a step did not work, and Try again finishes it', async () => {
    const w = await world();
    await furnish(w);
    w.h.tg.failNext('revokeChatInviteLink', 400, 'Bad Request: not enough rights');
    w.de.pendingInvites.push('farida@uzsu.example');
    w.de.failOn.cancelInvite = new LinearError('not allowed here', 'GRAPHQL');
    await says(w, LENA, 'person_left', { name: 'Farida' });
    await press(w, LENA, 'Remove Farida');
    const stopped = cardOf(w, LENA);
    const tasksLeft = async (): Promise<unknown> => (await w.h.rawStore.departures.latest(FARIDA.id, 'DE'))!.steps.linear?.places?.[0]?.tasksLeft;
    const counted = [await tasksLeft()];
    const before = [stopped.text.split('\n').filter((line) => /^(Stopped|Invites|Linear|Something)/.test(line)), labels(stopped)];
    await press(w, LENA, 'Try again');
    const after = cardOf(w, LENA);
    counted.push(await tasksLeft());
    expect(counted).toEqual([0, 0]);
    expect([before, after.text.split('\n')[3], after.text.includes('group link'), after.text.includes('Linear invite: DE_EXEC_IT: Cancelled'), labels(after)]).toEqual([
      [['Stopped', 'Invites: A group link still works', 'Linear invite: DE_EXEC_IT: Not done', 'Linear: DE_EXEC_IT: Suspended', 'Something did not work. What is done stays done. Take back until 9 Nov 2026, 13:00 Berlin'], ['Try again', 'Take back']],
      'Left UzSU',
      false,
      true,
      ['Take back'],
    ]);
  });

  it('is taken back until the 24 hours are over, and not from then on', async () => {
    const w = await world();
    const { h } = w;
    await says(w, LENA, 'person_left', { name: 'Farida' });
    await press(w, LENA, 'Remove Farida');
    const pressed = cardOf(w, LENA);
    later(h, DAY - 1);
    await h.app.leavingDesk.tick();
    const before = labels(cardOf(w, LENA));
    later(h, 1);
    await h.app.leavingDesk.tick();
    const over = cardOf(w, LENA);
    await press(w, LENA, 'Take back', pressed);
    expect([before, labels(over), over.text.includes('Take back'), h.tg.toasts.at(-1), await states(w, FARIDA)]).toEqual([['Take back'], [], false, 'The 24 hours are over', ['ended']]);
  });

  describe('in the app', () => {
    let close: (() => Promise<void>) | null = null;
    afterEach(async () => {
      await close?.();
      close = null;
    });

    type Card = { id: string; state: string; line?: string; view?: { pill: string; place: string; name: string; facts: { label: string; items: string[] }[]; buttons: { press: string; label: string }[] } };
    let client = 0;
    /** The web server over this world, asked the way the page asks. */
    async function app({ h }: World) {
      const answer = { ...h.app.answerDeps, botUsername: () => h.app.bot.botInfo.username };
      const server = await startWebServer({ port: 0, logger: h.logger, calendar: null, chat: { answer, delivery: h.app.delivery, botToken: TOKEN, now: () => h.now.value } });
      close = () => server.close();
      const call = async (who: Who, action: string, body: Record<string, unknown> = {}): Promise<[number, Record<string, unknown>]> => {
        client += 1;
        const headers = { 'content-type': 'application/json', 'x-real-ip': `203.0.113.${client % 250}` };
        const res = await send(server.port, 'POST', `/api/chat/${action}`, JSON.stringify({ ...body, initData: signed(h, who.id) }), headers);
        await h.app.idle();
        return [res.status, JSON.parse(res.body) as Record<string, unknown>];
      };
      return { call, cards: async (who: Who): Promise<Card[]> => ((await call(who, 'changes'))[1].leavings ?? []) as Card[] };
    }
    /** Still an executive, now of IT and so above nobody of the finance. */
    async function moved({ h }: World, { id }: Who): Promise<void> {
      for (const position of await h.rawStore.positions.of(id)) await h.app.positionDesk.end(OWNER.id, position.id);
      await confirmed(h, { id }, { rank: 'executive', team: 'it' });
    }
    const pressed = (card: Card): [string, string, string[]] => [card.state, card.view!.pill, card.view!.buttons.map(({ press }) => press)];

    it('lists the card as it stands for a day after the press, with Take back that works from there', async () => {
      const w = await world();
      const { h } = w;
      const { call, cards } = await app(w);
      await says(w, LENA, 'person_left', { name: 'Farida' });
      const [waiting] = await cards(LENA);
      await call(LENA, 'confirm', { own: waiting!.id });
      const [gone] = await cards(LENA);
      later(h, DAY - 1);
      const lastMoment = await cards(LENA);
      later(h, 1);
      const after = await cards(LENA);

      expect(waiting).toMatchObject({
        state: 'waiting',
        view: {
          name: 'Farida Weber',
          place: 'Finance executive · Germany',
          pill: 'Left UzSU',
          facts: [
            { label: 'Ends', items: ['Position', 'reminders', 'routines', 'open questions', 'open invites', 'Linear account'], as: 'ends' },
            { label: 'Linear', items: ['DE_EXEC_IT: Found'] },
            { label: 'Open tasks', items: ['No open tasks in your teams'] },
            { label: 'By hand', items: ['Notion', 'remove from Telegram group Germany exec'] },
            { label: 'Undo', items: ['24 hours. Invites and questions stay closed.'], as: 'undo' },
          ],
          buttons: [{ press: 'remove', label: 'Remove Farida' }, { press: 'cancel', label: 'Cancel' }],
        },
      });
      expect([pressed(gone!), lastMoment.map(pressed), after]).toEqual([['done', 'Left UzSU', ['back']], [['done', 'Left UzSU', ['back']]], []]);
    });

    it('takes back from the app, and refuses another person and a right that was lost', async () => {
      const w = await world();
      const { call, cards } = await app(w);
      await says(w, RUSTAM, 'person_left', { name: 'Malika' });
      const [card] = await cards(RUSTAM);
      await call(RUSTAM, 'confirm', { own: card!.id });
      // Above whoever pressed, so the right is there and the card is not theirs.
      const another = await call(LENA, 'leaving_act', { id: card!.id, choice: 'back' });
      const seenByAnother = await cards(LENA);
      const member = await call(NODIR, 'leaving_act', { id: card!.id, choice: 'back' });
      await moved(w, RUSTAM);
      const [, lost] = await call(RUSTAM, 'leaving_act', { id: card!.id, choice: 'back' });
      expect([another, seenByAnother, member, lost.text, await states(w, MALIKA)]).toEqual([
        [200, { state: 'refused', text: 'Only somebody above can do this' }],
        [],
        [403, { state: 'not_available' }],
        'Only somebody above can do this',
        ['ended'],
      ]);

      await says(w, LENA, 'person_left', { name: 'Nodir' });
      const own = (await cards(LENA)).find((each) => each.view?.name === 'Nodir')!;
      await call(LENA, 'confirm', { own: own.id });
      const [status, body] = await call(LENA, 'leaving_act', { id: own.id, choice: 'back' });
      const back = (await cards(LENA)).find((each) => each.id === own.id)!;
      expect([status, body.state, (body.leaving as Card['view'])!.pill, pressed(back), await states(w, NODIR)]).toEqual([200, 'done', 'Coming back', ['done', 'Back in UzSU', []], ['confirmed']]);
    });

    it('says on the card why a press ended nothing', async () => {
      const w = await world();
      const { call, cards } = await app(w);
      await says(w, RUSTAM, 'person_left', { name: 'Malika' });
      await says(w, RUSTAM, 'person_left', { name: 'Nodir' });
      const [first, second] = await cards(RUSTAM);
      await call(RUSTAM, 'confirm', { skip: [first!.id] });
      await moved(w, RUSTAM);
      await call(RUSTAM, 'confirm', { own: second!.id });
      expect([(await cards(RUSTAM)).map(({ state, line }) => [state, line]), await states(w, NODIR)]).toEqual([
        [
          ['skipped', 'Cancelled. Nothing ended.'],
          ['failed', 'Not done. Only somebody above can do this.'],
        ],
        ['confirmed'],
      ]);
    });

    it('goes on from the app with a leaving that stopped', async () => {
      const w = await world();
      await furnish(w);
      const { call, cards } = await app(w);
      w.h.tg.failNext('revokeChatInviteLink', 400, 'Bad Request: not enough rights');
      await says(w, LENA, 'person_left', { name: 'Farida' });
      const [card] = await cards(LENA);
      await call(LENA, 'confirm', { own: card!.id });
      const [stopped] = await cards(LENA);
      // Asked anew, the card that goes on with it is titled as any card of a leaving.
      await says(w, LENA, 'person_left', { name: 'Farida' });
      const anew = (await cards(LENA)).find(({ state }) => state === 'waiting')!;
      await call(LENA, 'leaving_act', { id: card!.id, choice: 'again' });
      const [finished] = await cards(LENA);
      expect([pressed(stopped!), pressed(anew), anew.view!.buttons[0]!.label, pressed(finished!)]).toEqual([['done', 'Stopped', ['again', 'back']], ['waiting', 'Left UzSU', ['remove', 'cancel']], 'Try again', ['done', 'Left UzSU', ['back']]]);
    });

    it('names the branch and not UzSU where a place in another country stays', async () => {
      const w = await world();
      const { h } = w;
      await confirmed(h, FARIDA, { country: 'UK', team: 'it', rank: 'officer' });
      const { call, cards } = await app(w);
      await says(w, LENA, 'person_left', { name: 'Farida', country: 'DE' });
      const first = (): string => cardOf(w, LENA).text.split('\n')[0]!;
      const header = first();
      const [waiting] = await cards(LENA);
      await call(LENA, 'confirm', { own: waiting!.id });
      const [gone] = await cards(LENA);
      const status = cardOf(w, LENA).text.split('\n')[3];
      await call(LENA, 'leaving_act', { id: waiting!.id, choice: 'back' });
      const [back] = await cards(LENA);
      expect([header, waiting!.view!.pill, status, gone!.view!.pill, back!.view!.pill]).toEqual(['Left Germany', 'Left Germany', 'Left Germany', 'Left Germany', 'Back in Germany']);
    });

    type Call = (who: Who, action: string, body?: Record<string, unknown>) => Promise<[number, Record<string, unknown>]>;
    /** The key the People page knows somebody by. */
    async function keyOf(call: Call, name: string): Promise<string> {
      const [, body] = await call(LENA, 'people');
      return (body.people as { key: string; name: string }[]).find((each) => each.name.split(' ')[0] === name)!.key;
    }
    const names = async (call: Call): Promise<string[]> => ((await call(LENA, 'people'))[1].people as { name: string }[]).map(({ name }) => name.split(' ')[0]!).sort();
    const buttons = (card: Card): string[] => card.view!.buttons.map(({ press }) => press);

    it('offers the way out on a person’s page to those above alone, never on their own', async () => {
      const w = await world();
      await confirmed(w.h, FARIDA, { country: 'UK', team: 'it', rank: 'officer' });
      const { call } = await app(w);
      const farida = await keyOf(call, 'Farida');
      const offered = async (who: Who): Promise<unknown> => (await call(who, 'people_person', { person: farida }))[1].leave ?? 'none';
      expect([await offered(LENA), await offered(RUSTAM), await offered(FARIDA), await offered(OWNER)]).toEqual([
        [{ country: 'DE', label: 'Left Germany' }],
        'none',
        'none',
        [
          { country: 'DE', label: 'Left Germany' },
          { country: 'UK', label: 'Left UK' },
        ],
      ]);
    });

    it('posts and ends nothing until the red button, then the person is off the list and the card takes it back', async () => {
      const w = await world();
      const { h } = w;
      const { call, cards } = await app(w);
      const about = { person: await keyOf(call, 'Farida'), country: 'DE' };
      const posted = h.tg.cardsIn(LENA.id).length;
      const [, drafted] = await call(LENA, 'leaving_card', about);
      const before = [h.tg.cardsIn(LENA.id).length - posted, await states(w, FARIDA)];
      const [, pressed] = await call(LENA, 'leaving_press', { ...about, does: 'remove' });
      const made = pressed.card as Card;
      const card = (await call(LENA, 'leaving_view', { id: made.id }))[1].card as Card;
      const after = [await names(call), await states(w, FARIDA), (await cards(LENA)).map(({ id }) => id), labels(cardOf(w, LENA))];
      await call(LENA, 'leaving_act', { id: card.id, choice: 'back' });

      expect(before).toEqual([0, ['confirmed']]);
      expect([(drafted.leaving as Card['view'])!.pill, (drafted.leaving as Card['view'])!.buttons.map(({ label }) => label)]).toEqual(['Left UzSU', ['Remove Farida', 'Cancel']]);
      expect([card.state, card.view!.pill, buttons(card)]).toEqual(['done', 'Left UzSU', ['back']]);
      expect(after).toEqual([['Amina', 'Lena', 'Malika', 'Nodir', 'Oybek', 'Rustam'], ['ended'], [card.id], ['Take back']]);
      expect([(await names(call)).includes('Farida'), await states(w, FARIDA)]).toEqual([true, ['confirmed']]);
    });

    it('takes back from the page of somebody with a place elsewhere, and an old Take back removes nobody', async () => {
      const w = await world();
      await confirmed(w.h, MALIKA, { country: 'UK', team: 'it' });
      const { call } = await app(w);
      const about = { person: await keyOf(call, 'Malika'), country: 'DE' };
      const inGermany = async (): Promise<string[]> => (await w.h.rawStore.positions.of(MALIKA.id)).filter(({ country }) => country === 'DE').map(({ state }) => state);
      const id = await gone(w.h, RUSTAM, MALIKA);
      const offered = async (who: Who): Promise<unknown> => (await call(who, 'people_person', { person: about.person }))[1].leave ?? 'none';
      const pages = [await offered(LENA), await offered(FARIDA)];
      const { does, buttons: shown } = (await call(LENA, 'leaving_card', about))[1].leaving as { does: string; buttons: { label: string }[] };
      await w.h.app.leaving.takeBack(OWNER.id, id);
      await w.h.app.idle();
      const [, old] = await call(LENA, 'leaving_press', { ...about, does });
      expect([pages, does, shown.map(({ label }) => label)]).toEqual([[[{ country: 'DE', label: 'Left Germany' }], 'none'], 'back', ['Take back', 'Cancel']]);
      expect([old, await inGermany()]).toEqual([{ state: 'refused', text: 'This changed. Look again.' }, ['confirmed']]);

      later(w.h, MINUTE);
      await gone(w.h, RUSTAM, MALIKA);
      const [, pressed] = await call(LENA, 'leaving_press', { ...about, does: 'back' });
      expect([pressed.state, await inGermany()]).toEqual(['ok', ['confirmed']]);
    });

    it('goes on with no way back by an old Try again of the leaving, on the card, in Telegram or from the page', async () => {
      const w = await world();
      await furnish(w);
      const { call, cards } = await app(w);
      const about = { person: await keyOf(call, 'Farida'), country: 'DE' };
      w.h.tg.failNext('revokeChatInviteLink', 400, 'Bad Request: not enough rights');
      await says(w, LENA, 'person_left', { name: 'Farida' });
      const [card] = await cards(LENA);
      const message = cardOf(w, LENA).messageId;
      await call(LENA, 'confirm', { own: card!.id });
      const old = structuredClone(w.h.tg.message(LENA.id, message));
      await says(w, LENA, 'person_left', { name: 'Farida' });
      const waiting = (await cards(LENA)).find(({ state }) => state === 'waiting')!;

      w.de.failOn.reactivateAccount = new LinearError('not allowed here', 'GRAPHQL');
      await call(LENA, 'leaving_act', { id: card!.id, choice: 'back' });
      const { id } = (await w.h.rawStore.departures.latest(FARIDA.id, 'DE'))!;
      const stands = async (): Promise<unknown[]> => [await stateOf(w.h, id), [...w.de.inactive]];
      const before = await stands();
      const [, onCard] = await call(LENA, 'leaving_act', { id: card!.id, choice: 'again' });
      await w.h.press(LENA, old, 'Try again');
      await w.h.app.idle();
      const inTelegram = w.h.tg.answers.at(-1)!.text;
      const [, fromPage] = await call(LENA, 'leaving_press', { ...about, does: 'again' });
      await call(LENA, 'confirm', { own: waiting.id });
      const line = (await cards(LENA)).find((each) => each.id === waiting.id)?.line;
      const changed = 'This changed. Look again.';
      expect([labels(old), before]).toEqual([['Try again', 'Take back'], [{ state: 'returning', stopped: 'failed' }, ['lu-farida']]]);
      expect([onCard.state, onCard.text, inTelegram, fromPage, line, await stands()]).toEqual(['refused', changed, changed, { state: 'refused', text: changed }, 'Not done. Ask again.', before]);

      // The button of the way back, in the app and in Telegram; it fails once more in between.
      w.de.failOn.reactivateAccount = new LinearError('not allowed here', 'GRAPHQL');
      const [again] = (await cards(LENA)).find((each) => each.id === card!.id)!.view!.buttons;
      const [, tried] = await call(LENA, 'leaving_act', { id: card!.id, choice: again!.press });
      expect([again!.press, tried.state, w.de.failOn.reactivateAccount, await stands()]).toEqual(['again_back', 'done', undefined, before]);
      await press(w, LENA, 'Try again', w.h.tg.message(LENA.id, message));
      expect(await stands()).toEqual([{ state: 'returned', stopped: null }, []]);
    });

    it('ends nothing when the right is lost between the page and the press', async () => {
      const w = await world();
      const { call, cards } = await app(w);
      const about = { person: await keyOf(call, 'Malika'), country: 'DE' };
      const [, drafted] = await call(RUSTAM, 'leaving_card', about);
      await moved(w, RUSTAM);
      const [, pressed] = await call(RUSTAM, 'leaving_press', { ...about, does: 'remove' });
      expect([drafted.state, pressed, await states(w, MALIKA), await cards(RUSTAM)]).toEqual(['ok', { state: 'refused', text: 'Only somebody above can do this' }, ['confirmed'], []]);
    });

    it('makes one card of two presses at once', async () => {
      const w = await world();
      const { call, cards } = await app(w);
      const about = { person: await keyOf(call, 'Farida'), country: 'DE' };
      const answers = await Promise.all([call(LENA, 'leaving_press', { ...about, does: 'remove' }), call(LENA, 'leaving_press', { ...about, does: 'remove' })]);
      expect([answers.map(([, body]) => body.state).sort(), (await cards(LENA)).length]).toEqual([['ok', 'refused'], 1]);
    });

    describe('handing over their open tasks', () => {
      const task = (n: number, title: string, of: string, state = 1): LinearIssue => ({
        id: `issue-${n}`,
        identifier: `OPS-${n}`,
        title,
        url: `https://linear.app/example/issue/OPS-${n}`,
        dueDate: `2026-12-0${n}`,
        updatedAt: '2026-11-01T10:00:00.000Z',
        team: TEAMS[0]!,
        state: STATES['team-ops']![state]!,
        assigneeId: `lu-${of}`,
        assigneeName: `${of} Weber`,
        assigneeEmail: `${of}@uzsu.example`,
        description: null,
      });
      /** Farida has three open tasks and a finished one; `who` takes them off the page. */
      async function gone(who: Who = LENA, person = 'Farida', pages?: { origin: string }, made?: { w: World; of: string }) {
        const w = made?.w ?? (await world([...people, { name: 'Malika Weber', telegramId: MALIKA.id, linearEmail: 'malika@uzsu.example' }], pages));
        const of = made?.of ?? person.toLowerCase();
        w.de.issues.push(task(1, 'Count the cash', of), task(2, 'Send the report', of, 2), task(3, 'Book the room', of), task(4, 'Old minutes', of, 4));
        const web = await app(w);
        const [, pressed] = await web.call(who, 'leaving_press', { person: await keyOf(web.call, person), country: 'DE', does: 'remove' });
        const id = (pressed.card as Card).id;
        const card = async (): Promise<Card> => (await web.call(who, 'leaving_view', { id }))[1].card as Card;
        type List = { tasks: { id: string; title: string; status: string; can: string[] }[]; people: { key: string; name: string }[] };
        const list = async (): Promise<List> => (await web.call(who, 'leaving_tasks', { id }))[1] as unknown as List;
        const hand = async (picks: [string, string][]): Promise<[number, unknown]> => {
          const { people: offered } = await list();
          const [status, body] = await web.call(who, 'leaving_hand', { id, picks: picks.map(([issue, name]) => ({ task: `DE_IT:${issue}`, to: offered.find((each) => each.name === name)?.key ?? 'nobody' })) });
          return [status, (body.results as { words: string }[] | undefined)?.map(({ words }) => words) ?? body];
        };
        const held = (): (string | null)[] => ['issue-1', 'issue-2', 'issue-3'].map((issue) => w.de.issues.find((each) => each.id === issue)!.assigneeId);
        return { w, ...web, id, card, list, hand, held };
      }
      /** A Linear account for Rustam, a member of every team in Germany. */
      async function inTeams({ de, h }: World): Promise<void> {
        de.users.push({ id: 'lu-rustam', name: 'Rustam Weber', email: 'rustam@uzsu.example' });
        for (const members of Object.values(de.members)) members.push('lu-rustam');
        const entry = (await h.rawStore.findRegisterPersonByContact({ telegramId: RUSTAM.id })) ?? (await h.rawStore.insertRegisterPerson({ name: 'Rustam', telegramId: RUSTAM.id, source: 'telegram', now: h.now.value }))!;
        await testPrisma().registerPerson.update({ where: { id: entry.id }, data: { linearId: 'DE_IT:lu-rustam' } });
      }
      /** What reached the owner of tasks left for them. */
      const toOwner = ({ h }: World): string[] =>
        h.tg.calls.filter(({ method, payload, failed }) => method === 'sendMessage' && payload.chat_id === OWNER.id && !failed).map(({ payload }) => String(payload.text)).filter((words) => words.includes('to hand over'));
      const counted = (card: Card): unknown[] => [card.view!.buttons.map(({ label }) => label), card.view!.facts.find(({ label }) => label === 'Open tasks')?.items];

      it('lists them for who pressed, hands each over, says which did not go and takes it on a second try', async () => {
        const { w, card, list, hand, held } = await gone();
        const before = counted(await card());
        const shown = await list();
        w.de.failOn.updateIssue = new LinearError('not allowed here', 'GRAPHQL');
        const [, first] = await hand([['issue-1', 'Malika Weber'], ['issue-2', 'Lena Weber'], ['issue-3', 'Malika Weber']]);
        const between = [held(), counted(await card())];
        const [, second] = await hand([['issue-1', 'Malika Weber']]);

        expect(before).toEqual([['Take back', 'Hand over 3 tasks'], ['3 in your teams, stay with Farida for now', OUTSIDE]]);
        expect(shown.tasks.map(({ title, status }) => [title, status])).toEqual([['Count the cash', 'todo'], ['Send the report', 'progress'], ['Book the room', 'todo']]);
        expect(shown.people.map(({ name }) => name)).toEqual(['Lena Weber', 'Malika Weber', 'Oybek Weber']);
        expect(first).toEqual(['Not done', 'Handed to Lena', 'Handed to Malika']);
        expect(between).toEqual([['lu-farida', 'lu-lena', 'lu-malika'], [['Take back', 'Hand over 1 task'], ['1 in your teams, stays with Farida for now', OUTSIDE]]]);
        expect([second, held(), counted(await card())]).toEqual([['Handed to Malika'], ['lu-malika', 'lu-lena', 'lu-malika'], [['Take back'], ['No open tasks in your teams', OUTSIDE]]]);
      });

      it.each<[string, string, Who, unknown[]]>([
        ['no task', 'whoever presses wrote themselves', RUSTAM, [[], ['Changed meanwhile'], 'lu-malika']],
        ['the tasks', 'somebody else wrote', LENA, [['Count the cash', 'Send the report', 'Book the room'], ['Handed to Lena'], 'lu-lena']],
      ])('lists and hands over %s of an account by an address that %s', async (_what, _whose, writer, expected) => {
        const w = await world();
        await addressed(w.h, NODIR, 'malika@uzsu.example', writer);
        await inTeams(w);
        const { list, hand, held } = await gone(RUSTAM, 'Nodir', undefined, { w, of: 'malika' });
        const shown = (await list()).tasks.map(({ title }) => title);
        const [, results] = await hand([['issue-1', 'Lena Weber']]);
        expect([shown, results, held()[0]]).toEqual(expected);
      });

      it('counts and hands over the tasks of somebody proven by the link of their invite alone, and lets them back in, once the departure has suspended that account', async () => {
        const w = await world();
        await addressed(w.h, MALIKA, 'malika@uzsu.example', MALIKA);
        await testPrisma().registerPerson.updateMany({ where: { telegramId: BigInt(MALIKA.id) }, data: { linearId: 'DE_IT:lu-malika' } });
        const { id, card, hand, held } = await gone(LENA, 'Malika', undefined, { w, of: 'malika' });
        await w.h.app.idle();
        // What Rais remembers of the account from before has run out.
        w.h.now.value = new Date(w.h.now.value.getTime() + 11 * 60 * 1000);

        expect([w.de.inactive, counted(await card())]).toEqual([['lu-malika'], [['Take back', 'Hand over 3 tasks'], ['3 in your teams, stay with Malika for now', OUTSIDE]]]);
        expect([await hand([['issue-1', 'Lena Weber']]), held()[0]]).toEqual([[200, ['Handed to Lena']], 'lu-lena']);
        expect(await w.h.app.leaving.takeBack(LENA.id, id)).toEqual({ outcome: 'returning' });
        await w.h.app.idle();
        expect([w.de.inactive, await stateOf(w.h, id)]).toEqual([[], { state: 'returned', stopped: null }]);
      });

      it.each<[string, string[], unknown[]]>([
        ['some of their teams', ['team-it'], [['Order the banner'], ['Changed meanwhile', 'Handed to Malika'], 'lu-farida', ['No open tasks in your teams', OUTSIDE], ['Farida Weber left Germany. 3 open tasks wait for you to hand over.']]],
        ['none of their teams', [], [[], ['Changed meanwhile', 'Changed meanwhile'], 'lu-farida', ['No open tasks in your teams', OUTSIDE], []]],
      ])('lists and hands over only the tasks of the teams of whoever presses, a member of %s, and tells the owner of the rest once some are handed over', async (_which, teams, expected) => {
        const { w, call, id, card, list, held } = await gone();
        w.de.issues.push({ ...task(9, 'Order the banner', 'farida'), team: TEAMS.find((team) => team.id === 'team-it')! });
        for (const [team, members] of Object.entries(w.de.members)) if (!teams.includes(team)) members.splice(members.indexOf('lu-lena'), 1);
        w.h.now.value = new Date(w.h.now.value.getTime() + 60 * 60 * 1000);
        const shown = await list();
        await card();
        const drawn = toOwner(w);
        const to = shown.people.find(({ name }) => name === 'Malika Weber')?.key ?? 'nobody';
        const [, body] = await call(LENA, 'leaving_hand', { id, picks: ['issue-1', 'issue-9'].map((issue) => ({ task: `DE_IT:${issue}`, to })) });
        expect([shown.tasks.map(({ title }) => title), (body.results as { words: string }[]).map(({ words }) => words), held()[0], counted(await card())[1], toOwner(w)]).toEqual(expected);
        expect(drawn).toEqual([]);
      });

      const TOLD = 'Farida Weber left Germany. 1 open task waits for you to hand over.';
      it.each<[string, number, string[]]>([
        ['once, however often it is handed over', 0, [TOLD]],
        ['by the next hand-over when Telegram refuses it, and hands over all the same', 9, []],
      ])('tells the owner of a task outside the teams of whoever ends it %s', async (_when, refusals, atFirst) => {
        const w = await world([...people, { name: 'Malika Weber', telegramId: MALIKA.id, linearEmail: 'malika@uzsu.example' }]);
        w.de.issues.push({ ...task(9, 'Order the banner', 'farida'), team: TEAMS.find((team) => team.id === 'team-it')! });
        const members = w.de.members['team-it']!;
        members.splice(members.indexOf('lu-lena'), 1);
        for (let n = 0; n < refusals; n += 1) w.h.tg.failNext('sendMessage', 400, 'Bad Request: refused', OWNER.id);
        const { card, hand, held } = await gone(LENA, 'Farida', undefined, { w, of: 'farida' });
        const onceConfirmed = toOwner(w);
        await card();
        const [, first] = await hand([['issue-1', 'Malika Weber']]);
        const arrived = toOwner(w);
        w.h.tg.clearFailures();
        const [, second] = await hand([['issue-2', 'Malika Weber']]);
        await card();
        expect([onceConfirmed, arrived, first, second, held(), toOwner(w)]).toEqual([atFirst, atFirst, ['Handed to Malika'], ['Handed to Malika'], ['lu-malika', 'lu-malika', 'lu-farida'], [TOLD]]);
      });

      it('leaves alone a task done meanwhile, and says the same of one of another country or another person', async () => {
        const { w, call, id, list, hand, held } = await gone();
        w.uk.issues.push(task(8, 'Rent of the hall', 'malika'));
        w.de.issues.push(task(9, 'Order the banner', 'malika'));
        const malika = (await list()).people.find(({ name }) => name === 'Malika Weber')!.key;
        const foreign = await call(LENA, 'leaving_hand', { id, picks: ['UK_OPS:issue-8', 'DE_IT:issue-9', 'DE_IT:issue-404'].map((each) => ({ task: each, to: malika })) });
        expect((foreign[1].results as { words: string }[]).map(({ words }) => words)).toEqual(['Changed meanwhile', 'Changed meanwhile', 'Changed meanwhile']);
        // A press whose answer was lost comes again.
        expect([await hand([['issue-3', 'Malika Weber']]), await hand([['issue-3', 'Malika Weber']])]).toEqual([[200, ['Handed to Malika']], [200, ['Handed to Malika']]]);
        await list();
        w.de.issues.find(({ id }) => id === 'issue-1')!.state = STATES['team-ops']![4]!;
        const writes = () => w.de.mutations.filter(({ method }) => method === 'updateIssue').length;
        const [, results] = await hand([['issue-1', 'Malika Weber']]);
        expect([results, held()[0], writes()]).toEqual([['Changed meanwhile'], 'lu-farida', 1]);
      });

      it('leaves alone a task that is in another team by the time it is written', async () => {
        const { w, hand, held } = await gone();
        const read = w.de.getIssue.bind(w.de);
        const spy = vi.spyOn(w.de, 'getIssue').mockImplementation((issue) => {
          spy.mockRestore();
          w.de.issues.find(({ id }) => id === 'issue-1')!.team = TEAMS.find((team) => team.id === 'team-it')!;
          return read(issue);
        });
        const [, results] = await hand([['issue-1', 'Malika Weber']]);
        expect([results, held()[0]]).toEqual([['Changed meanwhile'], 'lu-farida']);
      });

      it('leaves alone a task that moves to another team while the right to hand it over is read for the last time', async () => {
        const { w, hand, held } = await gone();
        const { access } = w.h.app;
        const judged = w.de.getIssueOrRemoved.bind(w.de);
        vi.spyOn(w.de, 'getIssueOrRemoved').mockImplementationOnce((issue) => {
          // The gate of the write has read the team, and what is asked after it is the right of this departure.
          const tier = access.freshTier.bind(access);
          vi.spyOn(access, 'freshTier').mockImplementationOnce((...args) => {
            w.de.issues.find(({ id }) => id === 'issue-1')!.team = TEAMS.find((team) => team.id === 'team-it')!;
            return tier(...args);
          });
          return judged(issue);
        });
        const [, results] = await hand([['issue-1', 'Malika Weber']]);
        expect([results, held()[0]]).toEqual([['Changed meanwhile'], 'lu-farida']);
      });

      it('tells the owner how many tasks lie outside once the work is done', async () => {
        const { w, hand } = await gone();
        const it = TEAMS.find((team) => team.id === 'team-it')!;
        w.de.issues.push({ ...task(9, 'Order the banner', 'farida'), team: it });
        w.de.members['team-it']!.splice(w.de.members['team-it']!.indexOf('lu-lena'), 1);
        w.h.now.value = new Date(w.h.now.value.getTime() + 60 * 60 * 1000);
        const write = w.de.updateIssue.bind(w.de);
        vi.spyOn(w.de, 'updateIssue').mockImplementationOnce(async (...args) => {
          await write(...args);
          w.de.issues.push({ ...task(10, 'Print the banner', 'farida'), team: it });
        });
        await hand([['issue-1', 'Malika Weber']]);
        expect(toOwner(w)).toEqual(['Farida Weber left Germany. 2 open tasks wait for you to hand over.']);
      });

      it('leaves alone the task of another account that got the address meanwhile, and lists none of an account that lost it', async () => {
        const { w, list, hand, held } = await gone();
        const { de } = w;
        /** Farida's address goes to an account of somebody else, and the first task with it. */
        const moves = (): void => {
          de.users.find(({ id }) => id === 'lu-farida')!.email = 'old@uzsu.example';
          de.users.push({ id: 'lu-other', name: 'Farida Other', email: 'farida@uzsu.example' });
          for (const issue of de.issues) if (issue.assigneeId === 'lu-farida') Object.assign(issue, issue.id === 'issue-1' ? { assigneeId: 'lu-other' } : { assigneeEmail: 'old@uzsu.example' });
        };
        const read = de.getIssue.bind(de);
        const spy = vi.spyOn(de, 'getIssue').mockImplementation((issue) => {
          spy.mockRestore();
          moves();
          return read(issue);
        });
        const [, results] = await hand([['issue-1', 'Malika Weber']]);
        expect([results, held()]).toEqual([['Changed meanwhile'], ['lu-other', 'lu-farida', 'lu-farida']]);

        // Back, and moved once more between the look for the account and that for its tasks.
        de.users.pop();
        de.users.find(({ id }) => id === 'lu-farida')!.email = 'farida@uzsu.example';
        for (const issue of de.issues) if (issue.assigneeId === 'lu-farida') issue.assigneeEmail = 'farida@uzsu.example';
        const before = (await list()).tasks.length;
        const listed = de.listIssues.bind(de);
        vi.spyOn(de, 'listIssues').mockImplementationOnce((query) => {
          moves();
          return listed(query);
        });
        expect([before, (await list()).tasks]).toEqual([2, []]);
      });

      it('writes no further task once the right is lost on the way', async () => {
        const { w, hand, held } = await gone(RUSTAM, 'Malika');
        await inTeams(w);
        const write = w.de.updateIssue.bind(w.de);
        vi.spyOn(w.de, 'updateIssue').mockImplementationOnce(async (...args) => {
          await write(...args);
          await moved(w, RUSTAM);
        });
        const [, results] = await hand([['issue-1', 'Lena Weber'], ['issue-2', 'Lena Weber']]);
        expect([results, held().slice(0, 2)]).toEqual([['Handed to Lena', 'Not allowed'], ['lu-lena', 'lu-malika']]);
      });

      it('shows and hands over nothing to another exec, nor once the right is lost', async () => {
        const { w, call, id, held } = await gone(RUSTAM, 'Malika');
        const picks = [{ task: 'DE_IT:issue-1', to: 'somebody' }];
        // Above Rustam, so the right is there and the card is not theirs.
        const another = [(await call(LENA, 'leaving_tasks', { id }))[0], (await call(LENA, 'leaving_hand', { id, picks }))[0]];
        await moved(w, RUSTAM);
        const lost = [(await call(RUSTAM, 'leaving_tasks', { id }))[0], (await call(RUSTAM, 'leaving_hand', { id, picks }))[0]];
        expect([another, lost, held()[0]]).toEqual([[403, 403], [403, 403], 'lu-malika']);
      });

      it('puts a button under the card in Telegram that opens the list in the app', async () => {
        const { w, id } = await gone(LENA, 'Farida', { origin: 'rais.example' });
        await w.h.app.leavingDesk.tick();
        const button = cardOf(w, LENA).buttons.find(({ text: label }) => label === 'Hand over 3 tasks');
        expect(button?.webApp).toBe(`https://rais.example/app?target=hand-${id}`);
      });

      it('lets Rais say how many are left and hand them over by the card of changes', async () => {
        const { w, held } = await gone();
        const listed = JSON.parse(await says(w, LENA, 'list_issues', { assignee: 'Farida' })) as { total: number; issues: { identifier: string }[] };
        // Both fake workspaces have a team OPS, so each task is named with its workspace.
        await says(w, LENA, 'linear_batch', { steps: listed.issues.map(({ identifier }) => ({ action: 'update', identifier: `DE_IT:${identifier.replace('DE_IT:', '')}`, person: 'Malika' })) });
        await press(w, LENA, labels(cardOf(w, LENA))[0]!);
        expect([listed.total, held()]).toEqual([3, ['lu-malika', 'lu-malika', 'lu-malika']]);
      });
    });
  });

  it('tells who left to the leadership and executives of that country alone, while they are in its exec group', async () => {
    const w = await world();
    const { h } = w;
    await h.app.leaving.leave(LENA.id, MALIKA.id, 'DE');
    await h.app.idle();
    const [toLeader, toOther, toNobody] = [await says(w, FARIDA, 'who_left', {}), await says(w, OYBEK, 'who_left', { country: 'DE' }), await says(w, OYBEK, 'who_left', {})];
    expect([JSON.parse(toLeader), toOther, JSON.parse(toNobody)]).toEqual([
      { countries: ['DE'], since: '2026-08-10', count: 1, left: [{ name: 'Malika', place: 'Finance officer · Germany', left: '2026-11-08' }] },
      '{"error":"Not shown: who left is for the leadership and executives of that country, and this person is neither. Tell them so in one line."}',
      { countries: ['UK'], since: '2026-08-10', count: 0, left: [] },
    ]);
    h.tg.setStatus(GROUP_ID, FARIDA.id, 'left');
    h.tg.setStatus(UK_GROUP, FARIDA.id, 'member');
    // The files name Oybek for the UK, whichever group he is in.
    h.tg.setStatus(UK_GROUP, OYBEK.id, 'left');
    h.tg.setStatus(GROUP_ID, OYBEK.id, 'member');
    expect([await h.app.leavingDesk.leftSince(FARIDA.id, new Date(0)), await h.app.leavingDesk.leftSince(OYBEK.id, new Date(0))]).toEqual([null, null]);
  });
});
