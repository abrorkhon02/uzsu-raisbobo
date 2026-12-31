import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { LinearError, type LinearUser } from '../../src/linear/types';
import { Prisma } from '@prisma/client';
import { memberToolList } from '../../src/tools/definitions';
import { MEMBER_TOOL_REFUSAL } from '../../src/tools/runner';
import { seedRegisterFromPeople, syncRegisterFromLinear } from '../../src/register/seed';
import { text, tool, tools } from '../helpers/fakeModel';
import { rostersOf } from '../helpers/context';
import type { MemoryStore } from '../helpers/memoryStore';
import { createHarness, GROUP_ID, PEOPLE, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, groupText, privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const NOW = new Date('2026-11-08T12:00:00.000Z');

async function addCard(h: Harness, over: { name: string; email?: string; team?: string; role?: string; username?: string; country?: string }) {
  return h.rawStore.insertRegisterPerson({
    name: over.name,
    ...(over.email === undefined ? {} : { email: over.email }),
    ...(over.team === undefined ? {} : { team: over.team }),
    ...(over.role === undefined ? {} : { role: over.role }),
    ...(over.username === undefined ? {} : { telegramUsername: over.username }),
    ...(over.country === undefined ? {} : { country: over.country as 'DE' }),
    source: 'card',
    now: NOW,
  });
}

/** Amina asks in a private chat; the model calls one tool. Returns the tool result. */
async function ask(h: Harness, name: string, input: unknown, group = false) {
  h.model.script(tool(name, input), text('Done.'));
  await h.send(group ? groupText(TG.amina, GROUP_ID, `${BOT_MENTION} please`) : privateText(TG.amina, 'please'));
  return h.model.toolResults(h.model.requests.length - 1)[0]!;
}

function errorOf(result: { content?: unknown }): string {
  return (JSON.parse(result.content as string) as { error: string }).error;
}

async function register_(h: Harness) {
  return h.rawStore.findRegisterPeople({ limit: 50 });
}

describe('register seeding', () => {
  it('seeds people.json once: a second run adds nothing and a card-set team survives', async () => {
    const h = await createHarness();
    expect(await seedRegisterFromPeople(h.rawStore, PEOPLE, NOW)).toBe(3);
    const amina = (await h.rawStore.findRegisterPersonByContact({ telegramId: TG.amina.id }))!;
    expect(amina).toMatchObject({ name: 'Amina', email: 'amina@uzsu.example', telegramUsername: 'aminak', source: 'people', team: null });
    await h.rawStore.fillRegisterPerson(amina.id, { team: 'InfoCom' }, NOW);

    expect(await seedRegisterFromPeople(h.rawStore, PEOPLE, NOW)).toBe(0);

    const rows = await register_(h);
    expect(rows.map((r) => r.name).sort()).toEqual(['Amina', 'Bek', 'Dilnoza']);
    expect(rows.find((r) => r.name === 'Amina')?.team).toBe('InfoCom');
  });

  it('inserts only the Linear users whose email is new, lowercased, once per day', async () => {
    const h = await createHarness();
    await addCard(h, { name: 'Amina Karimova', email: 'Amina@UzSU.example', team: 'Board' });
    const options = { store: h.rawStore, linear: h.linear, clock: () => NOW, logger: h.logger };

    expect(await syncRegisterFromLinear(options)).toBe(true);
    expect(await syncRegisterFromLinear(options)).toBe(false);

    const rows = await register_(h);
    expect(rows.map((r) => [r.name, r.email, r.source, r.team]).sort()).toEqual([
      ['Amina Karimova', 'amina@uzsu.example', 'card', 'Board'],
      ['Bek N.', 'bek@uzsu.example', 'linear', null],
    ]);
  });

  it('keeps the register as it is and logs one error when Linear fails', async () => {
    const h = await createHarness();
    await addCard(h, { name: 'Amina', email: 'amina@uzsu.example' });
    h.linear.failNext = new LinearError('linear down', 'NETWORK');

    await syncRegisterFromLinear({ store: h.rawStore, linear: h.linear, clock: () => NOW, logger: h.logger });

    expect((await register_(h)).map((r) => r.name)).toEqual(['Amina']);
    expect(h.logs.filter((line) => line.includes('people_linear_sync_failed'))).toHaveLength(1);
  });

  it('refuses a second entry with the same email in any letter case', async () => {
    const h = await createHarness();
    expect(await addCard(h, { name: 'One', email: 'Same@Example.com' })).not.toBeNull();
    expect(await addCard(h, { name: 'Two', email: 'same@example.COM' })).toBeNull();
    expect((await register_(h)).map((r) => r.email)).toEqual(['same@example.com']);
  });
});

describe('find_people', () => {
  it('shows the email in a private chat', async () => {
    const h = await createHarness();
    await addCard(h, { name: 'Malika Yusupova', email: 'malika@example.com', team: 'InfoCom', role: 'Head of InfoCom', username: 'malika_y', country: 'DE' });

    const result = await ask(h, 'find_people', { team: 'infocom' });

    expect(JSON.parse(result.content as string)).toEqual({
      people: [{ name: 'Malika Yusupova', mention: '@malika_y', telegram_username: '@malika_y', country: 'DE', team: 'InfoCom', role: 'Head of InfoCom', email: 'malika@example.com' }],
    });
  });

  it('hides the email in a group chat', async () => {
    const h = await createHarness();
    await addCard(h, { name: 'Malika Yusupova', email: 'malika@example.com', team: 'InfoCom' });
    await addCard(h, { name: 'No Mail', team: 'InfoCom' });

    const result = await ask(h, 'find_people', { team: 'InfoCom' }, true);

    const people = (JSON.parse(result.content as string) as { people: { name: string; email: string | null }[] }).people;
    expect(people.map((p) => [p.name, p.email])).toEqual([
      ['Malika Yusupova', 'private chat only'],
      ['No Mail', null],
    ]);
    expect(result.content as string).not.toContain('malika@example.com');
  });

  it('refuses a call with no filter', async () => {
    const h = await createHarness();
    const result = await ask(h, 'find_people', {});
    expect(result.is_error).toBe(true);
    expect(JSON.parse(result.content as string)).toEqual({ error: 'invalid input: give at least one of query, team, role, country or chat' });
  });

  const CHAMBER = -1007770001;

  /** A group called "The Star Chamber" with Amina, Malika, one member outside the register and one who left. */
  async function chamber(h: Harness) {
    await seedRegisterFromPeople(h.rawStore, PEOPLE, NOW);
    await h.rawStore.insertRegisterPerson({ name: 'Malika Yusupova', email: 'malika@example.com', telegramId: 88001, team: 'Leadership', role: 'Chair', source: 'card', now: NOW });
    await h.rawStore.insertRegisterPerson({ name: 'Gone Person', telegramId: 88003, source: 'card', now: NOW });
    await h.rawStore.recordChatMessage({ chatId: CHAMBER, conversationId: null, messageId: 1, threadId: null, senderId: TG.amina.id, senderName: 'Amina', chatTitle: 'The Star Chamber', date: h.now.value, text: 'hello' });
    for (const [telegramId, status] of [[TG.amina.id, 'member'], [88001, 'member'], [88002, 'member'], [88003, 'left']] as const) {
      await h.rawStore.recordGroupMembership({ chatId: CHAMBER, telegramId, status, source: 'import', at: NOW, allowNewPerson: false });
    }
    h.tg.setStatus(CHAMBER, TG.amina.id, 'member');
  }

  it('lists the current members of a group named without its article, and counts those outside the register', async () => {
    const h = await createHarness();
    await chamber(h);

    const result = JSON.parse((await ask(h, 'find_people', { chat: 'Star Chamber' })).content as string) as { chat: string; members_known: number; not_in_register: number; people: { name: string; role: string | null }[] };

    expect(result.chat).toBe('The Star Chamber');
    expect(result.members_known).toBe(3);
    expect(result.not_in_register).toBe(1);
    expect(result.people.map((p) => p.name).sort()).toEqual(['Amina', 'Malika Yusupova']);
    expect(result.people.find((p) => p.name === 'Malika Yusupova')?.role).toBe('Chair');
  });

  it('hides member emails when the group is listed in a group chat', async () => {
    const h = await createHarness();
    await chamber(h);
    const result = await ask(h, 'find_people', { chat: 'Star Chamber' }, true);
    expect(result.content as string).toContain('Malika Yusupova');
    expect(result.content as string).not.toContain('@example.com');
  });

  it('refuses to list a group Telegram says the asker has left', async () => {
    const h = await createHarness();
    await chamber(h);
    h.tg.setStatus(CHAMBER, TG.amina.id, 'left');
    const result = await ask(h, 'find_people', { chat: 'Star Chamber' });
    expect(result.is_error).toBe(true);
    expect(errorOf(result)).toBe('"Star Chamber" is not a chat this person is in.');
  });

  it('refuses a group filter together with another filter', async () => {
    const h = await createHarness();
    await chamber(h);
    const result = await ask(h, 'find_people', { chat: 'Star Chamber', team: 'InfoCom' });
    expect(errorOf(result)).toBe('invalid input: chat lists the members of one Telegram group and takes no other filter');
  });

  /** The member names of each group list the model was given with the last question. */
  async function givenFor(h: Harness, question: string): Promise<string[][]> {
    h.model.script(text('Done.'));
    await h.send(privateText(TG.amina, question));
    return rostersOf(h.model.requests.at(-1)!).map((line) => (JSON.parse(line) as { people: { name: string }[] }).people.map((p) => p.name));
  }

  it('gives the model the members of a group the question names, without a tool call', async () => {
    const h = await createHarness();
    await chamber(h);
    expect(await givenFor(h, "wo's in the star chamber")).toEqual([['Amina', 'Malika Yusupova']]);
  });

  it('gives the model no email with the members of a named group', async () => {
    const h = await createHarness();
    await chamber(h);
    await givenFor(h, 'who is in the star chamber');
    expect(rostersOf(h.model.requests.at(-1)!).join()).not.toContain('@example.com');
  });

  it('lets the answer say the group was looked up, but not who is invited', async () => {
    const h = await createHarness();
    await chamber(h);
    h.model.script(text('I just checked: Amina and Malika.'), text('Malika is invited.'), text('Done.'));
    await h.send(privateText(TG.amina, 'who is in the star chamber'));
    expect(h.model.requests).toHaveLength(1);
    await h.send(privateText(TG.amina, 'did you add the star chamber to the meeting'));
    expect(h.model.requests).toHaveLength(3);
  });

  it('takes a one-word title as a group only in a question about who is there', async () => {
    const h = await createHarness();
    await chamber(h);
    await h.rawStore.recordChatMessage({ chatId: CHAMBER, conversationId: null, messageId: 2, threadId: null, senderId: TG.amina.id, senderName: 'Amina', chatTitle: 'UzSU Germany', date: new Date(h.now.value.getTime() + 1000), text: 'hello' });
    expect(await givenFor(h, 'Check the visa rules in Germany')).toEqual([]);
    expect(await givenFor(h, 'members of Germany?')).toEqual([['Amina', 'Malika Yusupova']]);
  });

  it('gives no member list for a question that names no group in full', async () => {
    const h = await createHarness();
    await chamber(h);
    expect(await givenFor(h, 'who is the star of the team')).toEqual([]);
  });

  it('gives no member list of a group Telegram says the asker has left', async () => {
    const h = await createHarness();
    await chamber(h);
    h.tg.setStatus(CHAMBER, TG.amina.id, 'left');
    expect(await givenFor(h, 'who is in the star chamber')).toEqual([]);
  });

  it('returns at most 20 entries', async () => {
    const h = await createHarness();
    for (let i = 0; i < 25; i += 1) await addCard(h, { name: `Person ${String(i).padStart(2, '0')}`, team: 'Big' });
    const result = await ask(h, 'find_people', { team: 'Big' });
    expect((JSON.parse(result.content as string) as { people: unknown[] }).people).toHaveLength(20);
  });
});

describe('update_person card', () => {
  it('adds a person only on Do it and shows each field on the card', async () => {
    const h = await createHarness();
    const result = await ask(h, 'update_person', { name: 'Malika Yusupova', team: 'InfoCom', role: 'Head of InfoCom', email: 'Malika@Example.com' });
    expect(JSON.parse(result.content as string)).toEqual({ status: 'awaiting_confirmation' });
    const card = h.tg.cardsIn(TG.amina.id).at(-1)!;
    expect(card.text).toBe('Add to the people register\n\nMalika Yusupova\nName: Malika Yusupova\nEmail: malika@example.com\nTeam: InfoCom\nRole: Head of InfoCom');
    expect(card.html).toContain('Email: <code>malika@example.com</code>\n');
    expect(await register_(h)).toEqual([]);

    await h.press(TG.amina, card, '✅ Do it');

    const rows = await register_(h);
    expect(rows.map((r) => [r.name, r.email, r.team, r.role, r.source, r.updatedBy])).toEqual([['Malika Yusupova', 'malika@example.com', 'InfoCom', 'Head of InfoCom', 'card', TG.amina.id]]);
    expect(h.tg.cardsIn(TG.amina.id).at(-1)!.text).toBe('Added Malika Yusupova to the register.');
  });

  it('shows before and after for a change and applies it on Do it', async () => {
    const h = await createHarness();
    await addCard(h, { name: 'Malika Yusupova', team: 'Events' });
    await ask(h, 'update_person', { person: 'malika yusupova', team: 'InfoCom', country: 'UK' });
    const card = h.tg.cardsIn(TG.amina.id).at(-1)!;
    expect(card.text).toBe('Change in the people register\n\nMalika Yusupova\nCountry: (empty) → UK\nTeam: Events → InfoCom');

    await h.press(TG.amina, card, '✅ Do it');

    expect((await register_(h)).map((r) => [r.name, r.country, r.team])).toEqual([['Malika Yusupova', 'UK', 'InfoCom']]);
  });

  it.each([['when nobody knows who wrote it', 0], ['when only the person did', 88001]])('writes the same address again %s, and not when somebody else has', async (_when, writer) => {
    const h = await createHarness();
    await h.rawStore.insertRegisterPerson({ name: 'Malika', telegramId: 88001, email: 'malika@example.com', source: 'card', now: NOW });
    const [entry] = await register_(h);
    if (usingPrisma()) await testPrisma().registerPerson.update({ where: { id: entry!.id }, data: { emailBy: BigInt(writer) } });
    else (h.rawStore as MemoryStore).register.set(entry!.id, { ...entry!, emailBy: writer });
    const again = () => ask(h, 'update_person', { person: 'Malika', email: 'malika@example.com' });

    await again();
    await h.press(TG.amina, h.tg.cardsIn(TG.amina.id).at(-1)!, '✅ Do it');

    expect((await register_(h)).map((r) => [r.email, r.emailBy])).toEqual([['malika@example.com', TG.amina.id]]);
    expect(JSON.parse((await again()).content as string)).toEqual({ error: 'Nothing would change: the entry already holds those values.' });
  });

  it('leaves the reminder state of a person of people.json under that file\'s email when a card changes theirs', async () => {
    const h = await createHarness();
    await seedRegisterFromPeople(h.rawStore, PEOPLE, NOW);
    await h.rawStore.insertRegisterPerson({ name: 'Malika', telegramId: 88001, email: 'malika@example.com', source: 'card', now: NOW });
    await h.rawStore.ensurePerson('bek@uzsu.example');
    await h.rawStore.ensurePerson('malika@example.com');

    for (const [person, email] of [['Bek', 'bek.new@example.com'], ['Malika', 'malika.new@example.com']]) {
      await ask(h, 'update_person', { person, email });
      await h.press(TG.amina, h.tg.cardsIn(TG.amina.id).at(-1)!, '✅ Do it');
    }

    expect((await register_(h)).map((r) => r.email).sort()).toEqual(['amina@uzsu.example', 'bek.new@example.com', 'dilnoza@uzsu.example', 'malika.new@example.com']);
    expect((await h.rawStore.listPeople()).map((p) => p.email).sort()).toEqual(['bek@uzsu.example', 'malika.new@example.com']);
  });

  it('changes nothing when the card is cancelled', async () => {
    const h = await createHarness();
    await ask(h, 'update_person', { name: 'Malika', team: 'InfoCom' });
    await h.press(TG.amina, h.tg.cardsIn(TG.amina.id).at(-1)!, 'Cancel');
    expect(await register_(h)).toEqual([]);
  });

  it('applies once on a double press', async () => {
    const h = await createHarness();
    await ask(h, 'update_person', { name: 'Malika', team: 'InfoCom' });
    const card = h.tg.cardsIn(TG.amina.id).at(-1)!;
    await h.press(TG.amina, card, '✅ Do it');
    await h.press(TG.amina, card, '✅ Do it');
    expect(await register_(h)).toHaveLength(1);
  });

  it('refuses a press by another exec and by someone who lost exec access', async () => {
    const h = await createHarness();
    await ask(h, 'update_person', { name: 'Malika', team: 'InfoCom' });
    const card = h.tg.cardsIn(TG.amina.id).at(-1)!;

    await h.press(TG.bek, card, '✅ Do it');
    expect(await register_(h)).toEqual([]);

    h.revoke(TG.amina);
    await h.press(TG.amina, card, '✅ Do it');
    expect(await register_(h)).toEqual([]);
  });

  it('shows a plain error on the card and changes nothing when the email was taken after the card was posted', async () => {
    const h = await createHarness();
    await ask(h, 'update_person', { name: 'Malika', email: 'malika@example.com' });
    const card = h.tg.cardsIn(TG.amina.id).at(-1)!;
    await addCard(h, { name: 'Other', email: 'malika@example.com' });

    await h.press(TG.amina, card, '✅ Do it');

    expect((await register_(h)).map((r) => r.name)).toEqual(['Other']);
    expect(h.tg.cardsIn(TG.amina.id).at(-1)!.text).toContain('Not saved: that name, email or Telegram username already belongs to someone else.');
  });

  it('refuses at proposal time an email that already belongs to another person', async () => {
    const h = await createHarness();
    await addCard(h, { name: 'Other', email: 'malika@example.com' });
    const result = await ask(h, 'update_person', { name: 'Malika', email: 'MALIKA@example.com' });
    expect(result.is_error).toBe(true);
    expect(JSON.parse(result.content as string)).toEqual({ error: 'That email already belongs to Other. Nothing was proposed.' });
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });

  it('shows a plain error when the entry changed after the card was posted', async () => {
    const h = await createHarness();
    await addCard(h, { name: 'Malika', team: 'Events' });
    await ask(h, 'update_person', { person: 'Malika', team: 'InfoCom' });
    const first = h.tg.cardsIn(TG.amina.id).at(-1)!;
    h.model.script(tool('update_person', { person: 'Malika', team: 'Board' }), text(''));
    await h.send(privateText(TG.bek, 'Malika is on the board'));
    await h.press(TG.bek, h.tg.cardsIn(TG.bek.id).at(-1)!, '✅ Do it');

    await h.press(TG.amina, first, '✅ Do it');

    expect((await register_(h)).map((r) => r.team)).toEqual(['Board']);
    expect(h.tg.cardsIn(TG.amina.id).find((c) => c.messageId === first.messageId)!.text).toContain('Not saved: the entry changed after this card was posted.');
  });

  it('writes no email and says so when the person renamed their Telegram profile after the card was posted', async () => {
    const h = await createHarness();
    const rename = (firstName: string) =>
      h.rawStore.recordGroupMembership({ chatId: GROUP_ID, telegramId: 8001, status: 'member', source: 'join', at: h.now.value, profile: { firstName }, allowNewPerson: true });
    await rename('Sardor Example');
    await ask(h, 'update_person', { person: 'Sardor Example', email: 'sardor@example.org' });
    const card = h.tg.cardsIn(TG.amina.id).at(-1)!;
    await rename('Malika Example');

    await h.press(TG.amina, card, '✅ Do it');

    expect(await h.rawStore.findRegisterPersonByContact({ telegramId: 8001 })).toMatchObject({ name: 'Malika Example', email: null });
    expect(h.tg.cardsIn(TG.amina.id).at(-1)!.text).toContain('Not saved: the entry changed after this card was posted. Ask again.');
  });

  it('refuses an add whose exact name exists, an ambiguous name and an unknown person', async () => {
    const h = await createHarness();
    await addCard(h, { name: 'Malika Yusupova' });
    await addCard(h, { name: 'Nodira', username: 'zuhra_x' });
    await addCard(h, { name: 'zuhra_x' });

    expect(JSON.parse((await ask(h, 'update_person', { name: 'malika yusupova', team: 'X' })).content as string)).toEqual({
      error: 'malika yusupova is already in the register. Name the person to change that entry.',
    });
    expect(errorOf(await ask(h, 'update_person', { person: 'zuhra_x', team: 'X' }))).toContain('More than one entry matches "zuhra_x"');
    expect(errorOf(await ask(h, 'update_person', { person: 'Nobody', team: 'X' }))).toContain('No one in the register matches "Nobody"');
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });

  it('refuses an email in a group chat and an unknown country', async () => {
    const h = await createHarness();
    const inGroup = await ask(h, 'update_person', { name: 'Malika', email: 'm@example.com' }, true);
    expect(inGroup.is_error).toBe(true);
    expect(errorOf(inGroup)).toContain('only in a private chat');

    expect(JSON.parse((await ask(h, 'update_person', { name: 'Malika', country: 'FR' })).content as string)).toEqual({ error: 'invalid input: country must be one of DE, UK, Global' });
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });
});

describe('register fix round: seeding and Linear identity', () => {
  function setUsers(h: Harness, users: LinearUser[]) {
    h.linear.users.length = 0;
    h.linear.users.push(...users);
  }
  const syncOptions = (h: Harness) => ({ store: h.rawStore, linear: h.linear, clock: () => NOW, logger: h.logger });

  it('skips a Linear user whose name is blank or holds an @, never naming them by their email', async () => {
    const h = await createHarness();
    setUsers(h, [
      { id: 'u-1', name: 'carol@uzsu.example', email: 'carol@uzsu.example' },
      { id: 'u-2', name: '   ', email: 'blank@uzsu.example' },
      { id: 'u-3', name: 'Dana Good', email: 'dana@uzsu.example' },
    ]);

    await syncRegisterFromLinear(syncOptions(h));

    expect((await register_(h)).map((r) => [r.name, r.email, r.linearId])).toEqual([['Dana Good', 'dana@uzsu.example', 'u-3']]);
    expect(h.logs.join('\n')).not.toContain('carol@uzsu.example');
  });

  it('does not create a second row when an email was edited by a card before the next sync', async () => {
    const h = await createHarness();
    setUsers(h, [{ id: 'u-9', name: 'Dana Good', email: 'dana@uzsu.example' }]);
    await syncRegisterFromLinear(syncOptions(h));
    await ask(h, 'update_person', { person: 'Dana Good', email: 'dana.new@example.com' });
    await h.press(TG.amina, h.tg.cardsIn(TG.amina.id).at(-1)!, '✅ Do it');
    expect((await register_(h)).map((r) => r.email)).toEqual(['dana.new@example.com']);

    const later = new Date('2026-11-09T12:00:00.000Z');
    await syncRegisterFromLinear({ ...syncOptions(h), clock: () => later });

    expect((await register_(h)).map((r) => [r.name, r.email, r.linearId])).toEqual([['Dana Good', 'dana.new@example.com', 'u-9']]);
  });

  it('gives an email match its Linear id and inserts nothing', async () => {
    const h = await createHarness();
    await addCard(h, { name: 'Dana Card', email: 'dana@uzsu.example' });
    setUsers(h, [{ id: 'u-9', name: 'Dana Good', email: 'dana@uzsu.example' }]);

    await syncRegisterFromLinear(syncOptions(h));

    expect((await register_(h)).map((r) => [r.name, r.linearId])).toEqual([['Dana Card', 'u-9']]);
  });

  it.each<[string, string, number, string | null]>([
    ['gives no Linear id', 'the person wrote themselves', 9702, null],
    ['gives its Linear id', 'leadership wrote', TG.amina.id, 'u-9'],
  ])('%s to an entry whose email %s', async (_what, _who, writer, linearId) => {
    const h = await createHarness();
    const entry = (await h.rawStore.insertRegisterPerson({ name: 'Dana Card', email: 'dana@uzsu.example', telegramId: 9702, source: 'telegram', now: h.now.value }))!;
    if (usingPrisma()) await testPrisma().registerPerson.update({ where: { id: entry.id }, data: { emailBy: BigInt(writer) } });
    else (h.rawStore as MemoryStore).register.set(entry.id, { ...entry, emailBy: writer });
    setUsers(h, [{ id: 'u-9', name: 'Dana Good', email: 'dana@uzsu.example' }]);

    await syncRegisterFromLinear(syncOptions(h));

    expect((await register_(h)).map((r) => [r.name, r.linearId])).toEqual([['Dana Card', linearId]]);
  });

  it('never links Linear to a card entry whose Telegram id came from a matching username', async () => {
    const h = await createHarness();
    await h.rawStore.insertRegisterPerson({
      name: 'Dana Card',
      email: 'dana@uzsu.example',
      telegramUsername: 'dana_handle',
      source: 'card',
      now: new Date('2026-11-01T10:00:00.000Z'),
    });
    await h.send(groupText({ id: 9702, is_bot: false, first_name: 'Someone Else', username: 'dana_handle' }, GROUP_ID, 'hello'));
    setUsers(h, [{ id: 'u-9', name: 'Dana Good', email: 'dana@uzsu.example' }]);

    await syncRegisterFromLinear(syncOptions(h));

    expect((await register_(h)).map((r) => [r.name, r.telegramId, r.linearId])).toEqual([['Dana Card', 9702, null]]);
  });

  it('seeds nothing over an email owned by another Telegram id and continues after a unique clash', async () => {
    const h = await createHarness();
    await h.rawStore.insertRegisterPerson({ name: 'Other Owner', telegramId: 999, email: 'amina@uzsu.example', source: 'card', now: NOW });
    const real = h.rawStore.fillRegisterPerson.bind(h.rawStore);
    let calls = 0;
    h.rawStore.fillRegisterPerson = (id, fill, now) => {
      calls += 1;
      if (fill.telegramUsername === 'bekbek') {
        throw new Prisma.PrismaClientKnownRequestError('clash', { code: 'P2002', clientVersion: 'test' });
      }
      return real(id, fill, now);
    };
    const people = {
      all: [
        { name: 'Amina', telegramId: TG.amina.id, telegramUsername: 'aminak', linearEmail: 'amina@uzsu.example' },
        { name: 'Bek', telegramId: TG.bek.id, telegramUsername: 'bekbek', linearEmail: 'bek@uzsu.example' },
        { name: 'Dilnoza', telegramId: TG.dilnoza.id, linearEmail: 'dilnoza@uzsu.example' },
      ],
    } as unknown as typeof PEOPLE;

    const added = await seedRegisterFromPeople(h.rawStore, people, NOW, h.logger);

    expect(calls).toBeGreaterThan(0);
    expect(added).toBe(2);
    const rows = await register_(h);
    expect(rows.map((r) => r.name).sort()).toEqual(['Bek', 'Dilnoza', 'Other Owner']);
    expect(rows.find((r) => r.name === 'Other Owner')).toMatchObject({ telegramId: 999, telegramUsername: null });
    expect(h.logs.join('\n')).not.toContain('amina@uzsu.example');
  });
});

/** Writes a row behind the store's guards, as an older or hand-edited entry would be. */
async function forceRow(h: Harness, id: string, data: { name?: string; team?: string; email?: string }) {
  if (usingPrisma()) {
    await testPrisma().registerPerson.update({ where: { id }, data });
    return;
  }
  Object.assign((h.rawStore as unknown as { register: Map<string, object> }).register.get(id)!, data);
}

describe('register fix round: names, groups and locks', () => {
  it('refuses a name holding an @ at insert, fill and proposal', async () => {
    const h = await createHarness();
    expect(await h.rawStore.insertRegisterPerson({ name: 'a@b.example', source: 'card', now: NOW })).toBeNull();
    const blank = await h.rawStore.insertRegisterPerson({ name: '', source: 'card', now: NOW });
    await h.rawStore.fillRegisterPerson(blank!.id, { name: 'a@b.example' }, NOW);
    expect((await register_(h)).map((r) => r.name)).toEqual(['']);

    const result = await ask(h, 'update_person', { name: 'x@y.example', team: 'T' });
    expect(result.is_error).toBe(true);
    expect(errorOf(result)).toBe('invalid input: name must not contain an @');
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });

  it('refuses an email-like team, role or name before building a card, in a group and in private', async () => {
    const h = await createHarness();
    await addCard(h, { name: 'Ok Name', team: 'x' });

    for (const group of [false, true]) {
      for (const input of [{ team: 'leak2@uzsu.example' }, { role: 'see a@b.example' }, { name: 'a@b.example' }]) {
        const result = await ask(h, 'update_person', { person: 'Ok Name', ...input }, group);
        expect(result.is_error).toBe(true);
      }
    }
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(h.tg.cardsIn(GROUP_ID)).toEqual([]);
  });

  it('shows names, teams and roles as stored in a group, since only the email column holds an @', async () => {
    const h = await createHarness();
    await addCard(h, { name: 'Ok Name', team: 'InfoCom', email: 'ok@example.com' });

    const found = await ask(h, 'find_people', { team: 'InfoCom' }, true);

    expect(JSON.parse(found.content as string)).toEqual({
      people: [{ name: 'Ok Name', mention: null, telegram_username: null, country: null, team: 'InfoCom', role: null, email: 'private chat only' }],
    });
  });

  it('refuses an email selector in a group without echoing it', async () => {
    const h = await createHarness();
    await addCard(h, { name: 'Malika', email: 'malika@example.com' });

    const result = await ask(h, 'update_person', { person: 'malika@example.com', team: 'X' }, true);

    expect(result.is_error).toBe(true);
    expect(errorOf(result)).toBe('No one in the register matches that person. Leave person out to add a new entry.');
    expect(result.content as string).not.toContain('malika@example.com');
  });

  it('fails a change card whose before value no longer matches and changes nothing', async () => {
    const h = await createHarness();
    const malika = (await addCard(h, { name: 'Malika', team: 'Events' }))!;
    await ask(h, 'update_person', { person: 'Malika', team: 'InfoCom' });
    const card = h.tg.cardsIn(TG.amina.id).at(-1)!;
    await forceRow(h, malika.id, { team: 'Board' });

    await h.press(TG.amina, card, '✅ Do it');

    expect((await register_(h)).map((r) => r.team)).toEqual(['Board']);
    expect(h.tg.cardsIn(TG.amina.id).at(-1)!.text).toContain('Not saved: the entry changed after this card was posted.');
  });

  it('fails an add card pressed after the same name was added', async () => {
    const h = await createHarness();
    await ask(h, 'update_person', { name: 'Malika', team: 'InfoCom' });
    const card = h.tg.cardsIn(TG.amina.id).at(-1)!;
    await addCard(h, { name: ' malika ' });

    await h.press(TG.amina, card, '✅ Do it');

    expect((await register_(h)).map((r) => [r.name, r.team])).toEqual([[' malika ', null]]);
    expect(h.tg.cardsIn(TG.amina.id).at(-1)!.text).toContain('Not saved: that name, email or Telegram username already belongs to someone else.');
  });

  it('refuses "@" and "@ab" as Telegram usernames before building a card', async () => {
    const h = await createHarness();
    for (const bad of ['@', '@ab']) {
      const result = await ask(h, 'update_person', { name: 'Malika', telegram_username: bad });
      expect(result.is_error).toBe(true);
      expect(errorOf(result)).toBe('invalid input: telegram_username must be 4 to 32 letters, digits or underscores, with an optional leading @');
    }
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    const good = await ask(h, 'update_person', { name: 'Malika', telegram_username: '@malika_y' });
    expect(JSON.parse(good.content as string)).toEqual({ status: 'awaiting_confirmation' });
  });
});

describe('register invariants: one name, one identity', () => {
  const syncOptions = (h: Harness) => ({ store: h.rawStore, linear: h.linear, clock: () => NOW, logger: h.logger });

  it('seeds no second row for a name a card already added', async () => {
    const h = await createHarness();
    await addCard(h, { name: ' amina ' });

    const added = await seedRegisterFromPeople(h.rawStore, PEOPLE, NOW, h.logger);

    expect(added).toBe(2);
    expect((await register_(h)).map((r) => r.name.trim().toLowerCase()).sort()).toEqual(['amina', 'bek', 'dilnoza']);
    expect(h.logs.join('\n')).not.toContain('amina@uzsu.example');
  });

  it('skips a Linear user whose name already belongs to another entry, counting only', async () => {
    const h = await createHarness();
    await addCard(h, { name: 'Dana Good', email: 'other@uzsu.example' });
    h.linear.users.length = 0;
    h.linear.users.push({ id: 'u-9', name: 'dana good', email: 'dana@uzsu.example' });

    await syncRegisterFromLinear(syncOptions(h));

    expect((await register_(h)).map((r) => [r.name, r.email, r.linearId])).toEqual([['Dana Good', 'other@uzsu.example', null]]);
  });

  it('fails a card that renames a person onto an existing name as a conflict and changes nothing', async () => {
    const h = await createHarness();
    await addCard(h, { name: 'Malika' });
    await addCard(h, { name: 'Nodira' });
    await ask(h, 'update_person', { person: 'Nodira', name: ' MALIKA ' });
    const card = h.tg.cardsIn(TG.amina.id).at(-1)!;

    await h.press(TG.amina, card, '✅ Do it');

    expect((await register_(h)).map((r) => r.name)).toEqual(['Malika', 'Nodira']);
    expect(h.tg.cardsIn(TG.amina.id).at(-1)!.text).toContain('Not saved: that name, email or Telegram username already belongs to someone else.');
  });

  it('does not attach a Linear id when the email changed between the match and the fill', async () => {
    const h = await createHarness();
    const dana = (await addCard(h, { name: 'Dana Card', email: 'dana@uzsu.example' }))!;
    h.linear.users.length = 0;
    h.linear.users.push({ id: 'u-9', name: 'Dana Good', email: 'dana@uzsu.example' });
    const find = h.rawStore.findRegisterPersonByContact.bind(h.rawStore);
    h.rawStore.findRegisterPersonByContact = async (contact) => {
      const found = await find(contact);
      if (contact.email !== undefined && found) await forceRow(h, dana.id, { email: 'dana.new@example.com' });
      return found;
    };

    await syncRegisterFromLinear(syncOptions(h));

    expect((await register_(h)).map((r) => [r.email, r.linearId])).toEqual([['dana.new@example.com', null]]);
  });

  it('attaches nothing through a fill whose expected email is stale', async () => {
    const h = await createHarness();
    const dana = (await addCard(h, { name: 'Dana Card', email: 'dana.new@example.com' }))!;

    expect(await h.rawStore.fillRegisterPerson(dana.id, { linearId: 'u-9', expectEmail: 'dana@uzsu.example' }, NOW)).toBe(false);
    expect((await register_(h))[0]!.linearId).toBeNull();
    expect(await h.rawStore.fillRegisterPerson(dana.id, { linearId: 'u-9', expectEmail: 'Dana.New@example.com' }, NOW)).toBe(true);
  });
});

describe('member tier', () => {
  it('refuses both people tools, writes nothing and offers neither', async () => {
    const DE_MEMBERS = -1001000000400;
    const register: AccessRegister = {
      on: true,
      groups: [
        { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
        { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
      ],
      exec: [TG.amina.id, TG.bek.id],
      brief: [],
      mail: new Map(),
      owner: TG.amina.id,
      members: { dailyRequests: 3, maxAnswerTokens: 400 },
    };
    const h = await createHarness({ register });
    h.tg.setStatus(GROUP_ID, TG.member.id, 'left');
    h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
    await addCard(h, { name: 'Malika', email: 'malika@example.com', team: 'InfoCom' });
    h.model.script(tools({ name: 'find_people', input: { team: 'InfoCom' } }, { name: 'update_person', input: { name: 'Evil', team: 'X' } }), text('No.'));

    await h.send(privateText(TG.member, 'who is in InfoCom?'));

    const refused = JSON.stringify({ error: MEMBER_TOOL_REFUSAL });
    expect(h.model.toolResults(1).map((r) => r.content)).toEqual([refused, refused]);
    expect((await register_(h)).map((r) => r.name)).toEqual(['Malika']);
    expect(memberToolList({ knowledge: true }).map((t) => t.name)).not.toContain('find_people');
    expect(memberToolList({ knowledge: true }).map((t) => t.name)).not.toContain('update_person');
  });
});
