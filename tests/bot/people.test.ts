import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { LinearError } from '../../src/linear/types';
import { memberToolList } from '../../src/tools/definitions';
import { MEMBER_TOOL_REFUSAL } from '../../src/tools/runner';
import { seedRegisterFromPeople, syncRegisterFromLinear } from '../../src/register/seed';
import { text, tool, tools } from '../helpers/fakeModel';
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
      people: [{ name: 'Malika Yusupova', telegram_username: '@malika_y', country: 'DE', team: 'InfoCom', role: 'Head of InfoCom', email: 'malika@example.com' }],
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
    expect(JSON.parse(result.content as string)).toEqual({ error: 'invalid input: give at least one of query, team, role or country' });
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
    expect(await register_(h)).toEqual([]);

    await h.press(TG.amina, card, '✅ Do it');

    const rows = await register_(h);
    expect(rows.map((r) => [r.name, r.email, r.team, r.role, r.source, r.updatedBy])).toEqual([['Malika Yusupova', 'malika@example.com', 'InfoCom', 'Head of InfoCom', 'card', TG.amina.id]]);
    expect(h.tg.cardsIn(TG.amina.id).at(-1)!.text).toContain('Saved in the register');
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
    expect(h.tg.cardsIn(TG.amina.id).at(-1)!.text).toContain('Not saved: that email or Telegram username already belongs to someone else.');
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
    await ask(h, 'update_person', { person: 'Malika', team: 'Board' });
    const second = h.tg.cardsIn(TG.amina.id).at(-1)!;
    await h.press(TG.amina, second, '✅ Do it');

    await h.press(TG.amina, first, '✅ Do it');

    expect((await register_(h)).map((r) => r.team)).toEqual(['Board']);
    expect(h.tg.cardsIn(TG.amina.id).find((c) => c.messageId === first.messageId)!.text).toContain('Not saved: the entry changed after this card was posted.');
  });

  it('refuses an add whose exact name exists, an ambiguous name and an unknown person', async () => {
    const h = await createHarness();
    await addCard(h, { name: 'Malika Yusupova' });
    await addCard(h, { name: 'Malika', username: 'malika_two' });
    await addCard(h, { name: 'Malika', username: 'malika_three' });

    expect(JSON.parse((await ask(h, 'update_person', { name: 'malika yusupova', team: 'X' })).content as string)).toEqual({
      error: 'malika yusupova is already in the register. Name the person to change that entry.',
    });
    expect(errorOf(await ask(h, 'update_person', { person: 'Malika', team: 'X' }))).toContain('More than one entry matches "Malika"');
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
    h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
    await addCard(h, { name: 'Malika', email: 'malika@example.com', team: 'InfoCom' });
    h.model.script(tools({ name: 'find_people', input: { team: 'InfoCom' } }, { name: 'update_person', input: { name: 'Evil', team: 'X' } }), text('No.'));

    await h.send(privateText(TG.member, 'who is in InfoCom?'));

    const refused = JSON.stringify({ error: MEMBER_TOOL_REFUSAL });
    expect(h.model.toolResults(1).map((r) => r.content)).toEqual([refused, refused]);
    expect((await register_(h)).map((r) => r.name)).toEqual(['Malika']);
    expect(memberToolList(true).map((t) => t.name)).not.toContain('find_people');
    expect(memberToolList(true).map((t) => t.name)).not.toContain('update_person');
  });
});
