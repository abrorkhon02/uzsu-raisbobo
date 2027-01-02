import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { send } from '../helpers/answerPageWeb';
import { MAX_LISTED_HOLDERS } from '../../src/tools/positionTools';
import type { StructureRoleInput } from '../../src/store/types';
import { signed, TOKEN, type Started } from '../helpers/chatWeb';
import { text, tool } from '../helpers/fakeModel';
import { everythingStored, GROUP_ID, START_TIME, submitDetails, testPrisma, usingPrisma, type Harness } from '../helpers/harness';
import { call, confirmed, ends, FARIDA, LENA, MALIKA, NODIR, RUSTAM, SABINA, startPeople } from '../helpers/peopleWorld';
import { BOT_INFO, BOT_MENTION, groupText, privateText, type ShownMessage } from '../helpers/telegram';

// Positions and invites asked of Rais in words. Invented people.

let close: (() => Promise<void>) | null = null;
afterEach(async () => {
  await close?.();
  close = null;
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

async function start(): Promise<Started> {
  const started = await startPeople();
  close = started.close;
  // Rais answers in words only after the details form.
  for (const { id, first_name: name } of [LENA, FARIDA, RUSTAM, MALIKA, NODIR, SABINA]) {
    await submitDetails(started.h.rawStore, id);
    await started.h.rawStore.saveMemberDetails({ telegramId: id, fullName: `${name} Karimov`, email: `${name.toLowerCase()}@example.org`, position: 'Helper', now: START_TIME });
  }
  return started;
}

type Who = typeof LENA;
const UMID = { first_name: 'Umid', country: 'DE', team: 'finance-coop', position: 'officer' };

/** Stores these rows as the Structure page of Germany. */
const structure = (h: Harness, ...rows: Omit<StructureRoleInput, 'toConfirm'>[]) => h.rawStore.replaceStructureRoles('DE', rows.map((row) => ({ ...row, toConfirm: false })), h.now.value, h.now.value);

const resultOf = (h: Harness): string => h.model.toolResults(h.model.requests.length - 1)[0]!.content as string;

/** `who` asks in the private chat and the model calls the tool. Returns what the tool answered. */
async function asks(h: Harness, who: Who, name: string, input: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): Promise<string> {
  h.model.script(tool(name, input), text('Here it is.'));
  await h.send(privateText(who, 'positions, please', extra));
  await h.app.idle();
  return resultOf(h);
}

const cardsOf = (h: Harness, who: Who): ShownMessage[] => h.tg.cardsIn(who.id);
const cardOf = (h: Harness, who: Who): ShownMessage => cardsOf(h, who).at(-1)!;
const shownNow = (h: Harness, who: Who): ShownMessage => h.tg.message(who.id, cardOf(h, who).messageId);

async function open(started: Started, who: Who): Promise<{ firstName: string }[]> {
  const [status, body] = await call(started, who, 'people');
  if (status !== 200) throw new Error(`people answered ${status}`);
  return (body as { invites: { firstName: string }[] }).invites;
}

/** The code inside the address of a share sheet. */
const codeIn = (share: string): string => new URL(new URL(share).searchParams.get('url')!).searchParams.get('start')!;

/** What chat memory holds of a message of Rais. */
const kept = async (h: Harness, { id }: Who, messageId: number) => (await h.rawStore.getChatMessage(id, null, messageId))!;

describe('positions asked in the chat', () => {
  it('gives names, places, counts and vacancies, and an open invite to whoever sent it alone', async () => {
    const started = await start();
    const { h } = started;
    await call(started, LENA, 'invite_make', { firstName: 'Umid', country: 'DE', team: 'finance-coop', position: 'officer', title: null, email: '' });

    const toOfficer = JSON.parse(await asks(h, MALIKA, 'list_positions', { country: 'DE', team: 'finance-coop' })) as Record<string, unknown>;
    const toInviter = JSON.parse(await asks(h, LENA, 'list_positions', { country: 'DE', team: 'finance-coop', vacant: true })) as Record<string, unknown>;

    const held = (name: string, position: string, rank: string) => ({ name, places: [{ position, country: 'DE', team: 'finance-coop', rank, level: rank, since: '2026-11-08' }] });
    expect(toOfficer).toEqual({
      counts: { people: 4, leadership: 0, executive: 2, officer: 2, member: 0 },
      people: [
        held('Farida Karimov', 'Finance executive', 'executive'),
        held('Malika Karimov', 'Finance officer', 'officer'),
        held('Nodir Karimov', 'Finance officer', 'officer'),
        held('Rustam Karimov', 'Finance executive', 'executive'),
      ],
      vacancies: [],
      note: expect.any(String) as string,
    });
    expect(toInviter.open_invites).toEqual([{ first_name: 'Umid', place: 'Finance officer · Germany', sent: '2026-11-08', ends: '2026-11-15' }]);
  });

  it('answers from the page of the app, with those who hold no position apart', async () => {
    const { h } = await start();
    for (const [{ id }, name] of [[MALIKA, 'Malika Example'], [SABINA, 'Sabina Example']] as const) {
      await h.rawStore.insertRegisterPerson({ name, telegramId: id, source: 'card', now: h.now.value });
    }
    await structure(
      h,
      { name: 'Malika Example', branch: 'DE', team: 'infocom', level: 'executive', role: 'InfoCom Executive' },
      { name: 'Sabina Example', branch: 'DE', team: 'it', level: 'officer', role: 'IT Officer' },
      { name: 'Bek Example @bek_secret 100000001', branch: 'UK', team: 'it', level: 'officer', role: 'Regional Coordinator (London) bek@uzsu.example' },
    );
    const read = async (input: Record<string, unknown>) => JSON.parse(await asks(h, LENA, 'list_positions', input)) as Record<string, unknown>;

    const infocom = await read({ country: 'DE', team: 'infocom', rank: 'executive' });
    const uk = await read({ country: 'UK', team: 'it' });
    const named = await read({ name: 'sabina' });
    const vacant = await read({ country: 'DE', team: 'infocom', vacant: true });

    expect([infocom.counts, infocom.people, infocom.named_on_structure_page]).toEqual([
      { people: 1, leadership: 0, executive: 1, officer: 0, member: 0 },
      [{ name: 'Malika Karimov', places: [{ country: 'DE', team: 'infocom', rank: 'executive', level: 'executive', position: 'InfoCom Executive' }] }],
      undefined,
    ]);
    expect([uk.counts, uk.people, uk.named_on_structure_page]).toStrictEqual([
      { people: 0, leadership: 0, executive: 0, officer: 0, member: 0, named_on_structure_page: 1 },
      [],
      [{ name: 'Bek Example', country: 'UK', team: 'it', level: 'officer', position: 'Regional Coordinator', region: 'London', on_rais: false }],
    ]);
    expect(named.named_on_structure_page).toStrictEqual([{ name: 'Sabina Example', country: 'DE', team: 'it', level: 'officer', position: 'IT Officer', on_rais: true }]);
    expect(vacant.vacancies).toEqual([]);
    // A row gives nobody the right to read.
    expect(await asks(h, SABINA, 'list_positions', {})).toContain('the People page is open to people with a confirmed position');
  });

  it(`lists ${MAX_LISTED_HOLDERS} of those without a position and counts the rest`, async () => {
    const { h } = await start();
    await structure(h, ...Array.from({ length: MAX_LISTED_HOLDERS + 1 }, (_, at) => ({ name: `Person Number${'a'.repeat(at + 1)}`, branch: 'UK', team: 'it', level: 'officer', role: 'IT Officer' }) as const));

    const answer = JSON.parse(await asks(h, LENA, 'list_positions', { country: 'UK' })) as { counts: { named_on_structure_page: number }; named_on_structure_page: unknown[]; named_not_listed: number };

    expect([answer.counts.named_on_structure_page, answer.named_on_structure_page.length, answer.named_not_listed]).toEqual([61, 60, 1]);
  });

  it('binds the answer to the person who asked', async () => {
    const { h } = await start();
    await asks(h, LENA, 'list_positions', {});
    const answer = await kept(h, LENA, h.tg.messagesTo(LENA.id).at(-1)!.messageId!);
    expect([answer.text, answer.answerSourceChatIds]).toEqual(['Here it is.', [LENA.id]]);
  });

  it('answers in no group, and nobody who may not read the page', async () => {
    const { h } = await start();

    h.model.script(tool('list_positions', {}), text('Ask me in private.'));
    await h.send(groupText(LENA, GROUP_ID, `${BOT_MENTION} who is in finance?`));
    await h.app.idle();
    const inGroup = resultOf(h);
    const toNobody = await asks(h, SABINA, 'list_positions', {});

    expect([inGroup, toNobody].map((said) => said.includes('Farida'))).toEqual([false, false]);
    expect([inGroup, toNobody]).toEqual([
      '{"error":"Not shown: who holds which position is read only in the private chat with Rais or in the app. Tell the person to ask there."}',
      '{"error":"Not shown: the People page is open to people with a confirmed position and to exec groups, and this person is neither. Tell them so in one line."}',
    ]);
  });
});

describe('an invite asked for in the chat', () => {
  it('makes a card only for a place below the own one', async () => {
    const { h } = await start();
    const tries: [Who, string, string, string][] = [
      [FARIDA, 'DE', 'finance-coop', 'officer'],
      [FARIDA, 'DE', 'finance-coop', 'executive'],
      [FARIDA, 'DE', 'it', 'officer'],
      [MALIKA, 'DE', 'finance-coop', 'member'],
      [LENA, 'DE', 'strategy', 'executive'],
      [LENA, 'UK', 'it', 'member'],
    ];
    const made: boolean[] = [];
    for (const [who, country, team, position] of tries) {
      const before = cardsOf(h, who).length;
      await asks(h, who, 'invite_person', { first_name: 'Umid', country, team, position });
      made.push(cardsOf(h, who).length > before);
    }

    expect(made).toEqual([true, false, false, false, true, false]);
  });

  it('puts the code into the share button and nowhere else', async () => {
    const started = await start();
    const { h } = started;
    await asks(h, FARIDA, 'invite_person', UMID);
    const proposed = shownNow(h, FARIDA);

    await h.press(FARIDA, cardOf(h, FARIDA), 'Create link');
    await h.app.idle();
    // A later turn reads the memory of the chat, the card included.
    h.model.script(text('You are welcome.'));
    await h.send(privateText(FARIDA, 'thank you'));
    await h.app.idle();

    const done = shownNow(h, FARIDA);
    const share = done.buttons.find(({ text: label }) => label === 'Share link')!.url!;
    const code = codeIn(share);
    const [, history] = await call(started, FARIDA, 'history');
    const [, changes] = await call(started, FARIDA, 'changes');
    const texts = h.tg.calls.map((made) => made.payload.text);

    expect(proposed.buttons.map(({ text: label }) => label)).toEqual(['Create link', 'Cancel']);
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect([done.text, await everythingStored(h), h.logs.join(''), JSON.stringify(h.model.requests), JSON.stringify(texts), JSON.stringify(history), JSON.stringify(changes)].map((held) => held.includes(code))).toEqual([false, false, false, false, false, false, false]);
  });

  it('shows the typed address on the open card alone, and keeps it nowhere once the invite is over', async () => {
    const { h } = await start();
    const email = 'umid.typed@example.org';
    await asks(h, FARIDA, 'invite_person', { ...UMID, email });
    const { text: remembered } = await kept(h, FARIDA, cardOf(h, FARIDA).messageId);
    expect([shownNow(h, FARIDA).text.includes(email), remembered.includes('Umid'), remembered.includes(email)]).toEqual([true, true, false]);

    await h.press(FARIDA, cardOf(h, FARIDA), 'Create link');
    await h.app.idle();
    const [made] = await h.app.inviteDesk.list(FARIDA.id);
    expect([made!.email, shownNow(h, FARIDA).text]).toEqual([email, 'Umid\nFinance officer · Germany\n\nShare the link. It works once, until 15 Nov.']);
    await h.app.inviteDesk.withdraw(FARIDA.id, made!.id);
    expect((await everythingStored(h)).includes(email)).toBe(false);
  });

  it('starts from words typed on the card of an invite, but not beside a file, a quote or a mention', async () => {
    const started = await start();
    const { h, port } = started;
    h.model.script(text('Hello.'));
    await h.send(privateText(FARIDA, 'hello'));
    await h.app.idle();
    const elsewhere = { messageId: h.tg.messagesTo(FARIDA.id).at(-1)!.messageId! };
    await asks(h, FARIDA, 'invite_person', UMID);
    const [, listed] = await call(started, FARIDA, 'changes', {});
    const card = (listed as { cards: { id: string; messageId: number }[] }).cards.at(-1)!;
    const reply = { messageId: card.messageId };
    const upload = async (fileId: string): Promise<string[]> => {
      await send(port, 'POST', '/api/chat/upload', 'plan', { 'content-type': 'application/octet-stream', 'content-length': '4', 'x-init-data': signed(h, FARIDA.id, TOKEN, FARIDA.username), 'x-file-id': fileId, 'x-file-name': 'plan.txt' });
      return [fileId];
    };
    const tries = [
      { reply: { ...reply, quote: 'Umid' } },
      { reply, mentions: [{ search: 'ladders' }] },
      { reply, files: await upload('00000000-0000-4000-8000-000000000001') },
      { files: await upload('00000000-0000-4000-8000-000000000002') },
      // The card under change, with a reply that goes to another message.
      { change: card.id, reply: elsewhere },
      { change: card.id, reply },
    ];
    const said: [number, boolean][] = [];
    for (const [at, extra] of tries.entries()) {
      h.model.script(tool('invite_person', { ...UMID, first_name: `Olim ${at}` }), text('Here it is.'));
      const [status] = await call(started, FARIDA, 'send', { text: 'invite another one', clientId: `client-000${at}`, ...extra });
      said.push([status, resultOf(h).startsWith('{"error":')]);
    }
    expect(said).toEqual([[200, true], [200, true], [200, true], [200, true], [200, true], [200, false]]);
  });

  it('makes nothing for a press by somebody else, or once the right is gone', async () => {
    const started = await start();
    const { h } = started;
    await asks(h, FARIDA, 'invite_person', UMID);
    const card = cardOf(h, FARIDA);

    await h.press(RUSTAM, card, 'Create link');
    await h.app.idle();
    const afterOther = [shownNow(h, FARIDA).buttons.map(({ text: label }) => label), (await open(started, LENA)).length];
    // Still an executive, now of another team.
    await ends(h, FARIDA);
    await confirmed(h, FARIDA, { team: 'it', rank: 'executive' });
    await h.press(FARIDA, card, 'Create link');
    await h.app.idle();

    expect([afterOther, shownNow(h, FARIDA).buttons, (await open(started, LENA)).length]).toEqual([[['Create link', 'Cancel'], 0], [], 0]);
    expect(shownNow(h, FARIDA).text).toContain('You can’t invite for this position');
  });

  it.each([['invite_person', UMID], ['person_left', { name: 'Malika' }]])('starts nothing from a forwarded message, nor in a group (%s)', async (name, input) => {
    const { h } = await start();

    const forwarded = await asks(h, FARIDA, name, input, { forward_origin: { type: 'user', date: 0, sender_user: BOT_INFO } });
    h.model.script(tool(name, input), text('Ask me in private.'));
    await h.send(groupText(LENA, GROUP_ID, `${BOT_MENTION} as I say`));
    await h.app.idle();
    const inGroup = resultOf(h);

    expect([cardsOf(h, FARIDA).length, h.tg.cardsIn(GROUP_ID).length, cardsOf(h, LENA).length]).toEqual([0, 0, 0]);
    expect([forwarded, inGroup].map((said) => said.startsWith('{"error":'))).toEqual([true, true]);
  });

  it('shares an open invite again and withdraws it, each on a card of its own', async () => {
    const started = await start();
    const { h } = started;
    await asks(h, FARIDA, 'invite_person', UMID);
    await h.press(FARIDA, cardOf(h, FARIDA), 'Create link');
    await h.app.idle();
    const first = codeIn(shownNow(h, FARIDA).buttons[0]!.url!);

    await asks(h, FARIDA, 'change_invite', { first_name: 'Umid', action: 'share' });
    await h.press(FARIDA, cardOf(h, FARIDA), 'Create link');
    await h.app.idle();
    const second = codeIn(shownNow(h, FARIDA).buttons[0]!.url!);
    const old = await h.app.inviteDesk.open(SABINA.id, first);
    const fresh = await h.app.inviteDesk.open(SABINA.id, second);
    await asks(h, FARIDA, 'change_invite', { first_name: 'Umid', action: 'withdraw' });
    await h.press(FARIDA, cardOf(h, FARIDA), 'Withdraw');
    await h.app.idle();

    expect([second === first, old.outcome, fresh.outcome, (await h.app.inviteDesk.open(SABINA.id, second)).outcome, await open(started, FARIDA)]).toEqual([false, 'bad', 'good', 'bad', []]);
  });

  it('gives the app the link with the press alone', async () => {
    const started = await start();
    const { h } = started;
    h.model.script(tool('invite_person', UMID), text('Here it is.'));
    await call(started, FARIDA, 'send', { text: 'invite Umid as finance officer', clientId: 'client-0001' });
    const [, listed] = await call(started, FARIDA, 'changes');
    const [card] = (listed as { cards: { id: string }[] }).cards;

    const [, pressed] = await call(started, FARIDA, 'confirm', { own: card!.id });
    const [, history] = await call(started, FARIDA, 'history');

    const { invite } = (pressed as { cards: { invite: { link: string; share: string } }[] }).cards[0]!;
    const code = codeIn(invite.share);
    expect(invite.link).toBe(`https://t.me/${BOT_INFO.username}?start=${code}`);
    expect([JSON.stringify(history).includes(code), (await everythingStored(h)).includes(code), signed(h, FARIDA.id).includes(code)]).toEqual([false, false, false]);
  });
});
