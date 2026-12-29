import { describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import type { PositionRank, PositionTeam, TitledPlace } from '../../src/positions/types';
import { LinearError } from '../../src/linear/types';
import { createHarness, GROUP_ID, MINUTE, submitDetails, TG, type Harness, type HarnessOptions } from '../helpers/harness';
import { BOT_MENTION, callback, groupChat, groupText, privateText, user, type ShownMessage } from '../helpers/telegram';
import { text } from '../helpers/fakeModel';

// What people see of a claim in Telegram, and what a press does. Invented people, asked the way the bot asks.

const MEMBERS = -1001000000400;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const OWNER = TG.amina;
const LENA = user(7107, 'Lena', 'lena_w'); // leads Germany
const TIMUR = user(7108, 'Timur', 'timur_t'); // leads Germany too
const DANA = user(7109, 'Dana', 'dana_d'); // nobody by the files
const CLAIMANT = TG.member;
const EMAIL = 'malika@uzsu.example';

const REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [OWNER.id, LENA.id, TIMUR.id],
  brief: [],
  mail: new Map(),
  owner: OWNER.id,
  members: { dailyRequests: 200, maxAnswerTokens: 400 },
  leaders: [LENA, TIMUR].map(({ id }) => ({ telegramId: id, country: 'DE' as const })),
  globalRoles: [{ telegramId: OWNER.id, level: 'chairperson', team: 'leadership' }],
};
const PEOPLE = [LENA, TIMUR].map(({ id, first_name: name }) => ({ name, telegramId: id, linearEmail: `${name.toLowerCase()}@uzsu.example` }));

async function start(options: Partial<HarnessOptions> = {}): Promise<Harness> {
  const h = await createHarness({ register: REGISTER, people: PEOPLE, pages: { origin: 'rais.example', shortName: 'app' }, ...options });
  h.tg.setStatus(GROUP_ID, CLAIMANT.id, 'left');
  h.tg.setStatus(MEMBERS, CLAIMANT.id, 'member');
  for (const { id } of [OWNER, LENA, TIMUR]) h.tg.setStatus(GROUP_ID, id, 'member');
  await h.app.positions.load();
  await h.app.positions.fill();
  return h;
}
const restart = (h: Harness): Promise<Harness> => start({ store: h.rawStore, clock: h.now, world: h.tg.world, newcomers: true });

const place = (rank: PositionRank, team: PositionTeam | null = 'finance-coop'): TitledPlace => ({ country: 'DE', rank, team, title: null });

/** The form as the app sends it. */
async function sends(h: Harness, wish: TitledPlace, over: { fullName?: string; email?: string } = {}): Promise<void> {
  await h.app.positionService.sent(CLAIMANT.id, { fullName: 'Malika Karimova', email: EMAIL, position: 'Finance', username: 'malika_k', ...over }, wish);
  await h.app.idle();
}
async function tick(h: Harness, later = 0): Promise<void> {
  h.now.value = new Date(h.now.value.getTime() + later);
  await h.app.positionService.tick();
}
const chat = (h: Harness, { id }: { id: number }): string[] => h.tg.textsTo(id);
const card = (h: Harness, who: { id: number }): ShownMessage => h.tg.message(who.id, h.tg.messagesTo(who.id)[0]!.messageId!);
const labels = (message: ShownMessage): string[] => message.buttons.map((button) => button.text);

async function press(h: Harness, who: typeof LENA, on: ShownMessage, label: 'Confirm' | 'Not right', chatId = who.id): Promise<string | undefined> {
  const data = on.buttons.find((button) => button.text === label)!.data!;
  await h.send(callback(who, chatId, data, on.messageId, undefined, on.buttons));
  await h.app.idle();
  return h.tg.toasts.at(-1);
}
const states = async (h: Harness): Promise<string[]> => (await h.rawStore.positions.of(CLAIMANT.id)).map(({ state, rank }) => `${state} ${rank}`).sort();
const claimId = async (h: Harness): Promise<string> => (await h.rawStore.positions.of(CLAIMANT.id)).find(({ state }) => state === 'claimed')!.id;
const linkOf = async (h: Harness, id: string) => (await h.rawStore.positionRequests.find(id))!;
/** Everything chat memory keeps of one chat that names this, forwards or the address. */
const remembered = (h: Harness, chatId: number) =>
  h.rawStore.searchChatMessages({ chatIds: [chatId], privateRows: 'all', terms: ['this', 'forwarded', 'uzsu'], match: 'any', since: new Date(0), limit: 50, includeExecRows: true });
/** The account of the claimant in Linear. */
const account = (h: Harness): void => void h.linear.users.push({ id: 'u-malika', name: 'M. Karimova', email: EMAIL });

const OPEN = `Malika Karimova\nFinance officer · Germany\n\nTelegram: @malika_k\nGroups: Germany\nLinear: Not found\n${EMAIL}`;

describe('the card about a claim', () => {
  it('goes to everybody who may decide, and one confirmation changes every other card and tells the claimant once', async () => {
    const h = await start();
    account(h);
    await sends(h, place('executive'));
    const open = `Malika Karimova\nFinance executive · Germany\n\nTelegram: @malika_k\nGroups: Germany, Not in an exec group\nLinear: Found\n${EMAIL}\nM. Karimova`;
    for (const who of [OWNER, LENA, TIMUR]) expect(chat(h, who)).toEqual([open]);
    expect(labels(card(h, LENA))).toEqual(['Confirm', 'Adjust', 'Not right']);

    expect(await press(h, OWNER, card(h, OWNER), 'Confirm')).toBeUndefined();
    await tick(h);
    for (const who of [OWNER, LENA, TIMUR]) {
      expect(card(h, who).text).toMatch(/^Malika Karimova\nFinance executive · Germany\n\nTelegram: @malika_k\nLinear: Linked\nStatus: Confirmed · Amina · .*Berlin$/);
      expect(labels(card(h, who))).toEqual(['Message']);
      expect(chat(h, who)).toHaveLength(1);
    }
    expect(chat(h, CLAIMANT)).toEqual(['Confirmed. Finance executive · Germany. Linear linked.']);
    expect(await states(h)).toEqual(['confirmed executive']);
  });

  it('goes for the leadership of a branch to the Global chairperson, whose press confirms it', async () => {
    const h = await start({ register: { ...REGISTER, globalRoles: [] } });
    h.tg.setStatus(GROUP_ID, DANA.id, 'member');
    const claimed = await h.app.positionDesk.claim(DANA.id, { country: 'Global', rank: 'leadership', team: null, title: null });
    if (claimed.outcome !== 'claimed') throw new Error(claimed.outcome);
    expect((await h.app.positionDesk.confirm(OWNER.id, claimed.position.id)).outcome).toBe('confirmed');
    await sends(h, place('leadership', null));
    for (const who of [OWNER, LENA, TIMUR]) expect(chat(h, who)).toEqual([]);

    expect(await press(h, DANA, card(h, DANA), 'Confirm')).toBeUndefined();
    expect(await states(h)).toEqual(['confirmed leadership']);
  });

  it('counts the first decision alone', async () => {
    const h = await start();
    await sends(h, place('officer'));
    const [first, second] = [card(h, LENA), card(h, TIMUR)];
    await press(h, LENA, first, 'Not right');
    expect(await press(h, TIMUR, second, 'Confirm')).toBe('Already decided');
    expect(await states(h)).toEqual(['declined officer']);
    expect(card(h, TIMUR).text).toContain('Status: Not confirmed · Lena · ');
  });

  it('takes a press only from somebody told, in their own private chat', async () => {
    const h = await start();
    await sends(h, place('officer'));
    // The owner may decide it, but the card is not with them.
    expect(chat(h, OWNER)).toEqual([]);
    expect(await press(h, OWNER, card(h, LENA), 'Confirm')).toBe('You can’t confirm this');
    expect(await press(h, LENA, card(h, LENA), 'Confirm', GROUP_ID)).toBe('You can’t confirm this');
    expect(await states(h)).toEqual(['claimed officer']);
    expect(await press(h, LENA, card(h, LENA), 'Confirm')).toBeUndefined();
    expect(await states(h)).toEqual(['confirmed officer']);
  });

  it('refuses somebody who left the exec group, closes their card and tells the next ones', async () => {
    const h = await start();
    await sends(h, place('officer'));
    const old = card(h, LENA);
    for (const { id } of [LENA, TIMUR]) h.tg.setStatus(GROUP_ID, id, 'left');
    expect(await press(h, LENA, old, 'Confirm')).toBe('You can’t confirm this');
    expect(await states(h)).toEqual(['claimed officer']);
    expect(card(h, LENA)).toMatchObject({ text: 'Malika Karimova\nFinance officer · Germany\n\nYou can’t confirm this', buttons: [] });
    expect(chat(h, OWNER)).toEqual([OPEN]);
  });

  it('refuses a press on a card from before the address changed, and shows the new one in place', async () => {
    const h = await start();
    await sends(h, place('officer'));
    const old = card(h, LENA);
    await sends(h, place('officer'), { email: 'new@uzsu.example' });
    expect(await press(h, LENA, old, 'Confirm')).toBe('This changed. Look again.');
    expect(await states(h)).toEqual(['claimed officer']);
    expect(card(h, LENA).text).toBe(OPEN.replace(EMAIL, 'new@uzsu.example'));
    expect(chat(h, LENA)).toHaveLength(1);
  });

  it('shows a new claim in the card of the one it replaces, and settles the old one', async () => {
    const h = await start();
    await sends(h, place('executive'));
    const [old, before] = [card(h, LENA), await claimId(h)];
    await sends(h, place('officer'));
    expect(card(h, LENA).text).toBe(OPEN);
    expect(chat(h, LENA)).toHaveLength(1);
    // The owner decides about executives, no longer about this one.
    expect(card(h, OWNER).text).toContain('Status: Changed · Malika Karimova · ');
    expect(await press(h, LENA, old, 'Confirm')).toBe('Already decided');
    expect(await linkOf(h, before)).toMatchObject({ link: 'skipped', email: null });
    expect(chat(h, CLAIMANT)).toEqual([]);
  });

  it('closes a claim whose place its person has by now', async () => {
    const h = await start();
    await sends(h, place('officer'));
    const [id, claim] = [await claimId(h), (await h.rawStore.positions.of(CLAIMANT.id))[0]!];
    const at = h.now.value;
    await h.app.positions.locked([CLAIMANT.id], (positions) =>
      positions.add({ ...claim, id: '00000000-0000-4000-8000-000000000001', state: 'confirmed', decidedBy: OWNER.id, decidedAt: at, since: '2026-01-01' }),
    );
    expect(await press(h, LENA, card(h, LENA), 'Confirm')).toBe('Already decided');
    expect(card(h, TIMUR).text).toContain('Status: Already confirmed · Amina · ');
    expect(await linkOf(h, id)).toMatchObject({ link: 'skipped', email: null });
  });

  it('tells a refused claimant once, with the way back and to who said no, and settles the claim', async () => {
    const h = await start();
    await sends(h, place('officer'));
    const id = await claimId(h);
    await press(h, LENA, card(h, LENA), 'Not right');
    await tick(h);
    expect(chat(h, CLAIMANT)).toEqual(['Not confirmed']);
    expect(card(h, CLAIMANT).buttons.map(({ text: label, url }) => [label, url])).toEqual([['Change position', undefined], ['Message', 'https://t.me/lena_w']]);
    expect(await linkOf(h, id)).toMatchObject({ link: 'skipped', email: null });
  });
});

describe('the delivery', () => {
  it('goes on to the next ones when Telegram takes none of the first messages', async () => {
    const h = await start();
    for (const { id } of [LENA, TIMUR]) h.tg.notStarted.add(id);
    await sends(h, place('officer'));
    expect(chat(h, OWNER)).toEqual([OPEN]);
  });

  it('never repeats a send whose end is unknown, and the reminder after two days brings the card', async () => {
    const h = await start();
    h.tg.setStatus(GROUP_ID, TIMUR.id, 'left');
    h.tg.failNext('sendMessage', 502, 'Bad Gateway', LENA.id);
    await sends(h, place('officer'));
    await tick(h);
    const again = await restart(h);
    again.tg.setStatus(GROUP_ID, TIMUR.id, 'left');
    await tick(again, 2 * DAY - 1);
    expect([chat(again, LENA), chat(again, OWNER)]).toEqual([[], []]);
    await tick(again, 1);
    expect(chat(again, LENA)).toEqual([`Still waiting\n\n${OPEN}`]);
    expect(await press(again, LENA, card(again, LENA), 'Confirm')).toBeUndefined();
    expect(await states(again)).toEqual(['confirmed officer']);
  });

  it('reminds once after two days and tells the owner after seven', async () => {
    const h = await start();
    await sends(h, place('officer'));
    await tick(h, 2 * DAY - 1);
    expect(chat(h, LENA)).toHaveLength(1);
    await tick(h, 1);
    await tick(h, DAY);
    expect(chat(h, LENA).slice(1)).toEqual(['Still waiting\n\nMalika Karimova\nFinance officer · Germany']);
    await tick(h, 4 * DAY - 1);
    expect(chat(h, OWNER)).toEqual([]);
    await tick(h, 1);
    expect(chat(h, OWNER)).toEqual([OPEN]);
    await tick(h, DAY);
    expect(chat(h, OWNER)).toHaveLength(1);
    expect(chat(h, LENA)).toHaveLength(2);
  });

  it('waits an hour for Telegram to say who is in the exec groups before it tells the next ones', async () => {
    const h = await start();
    await sends(h, place('officer'));
    const silent = new Set([LENA.id, TIMUR.id]);
    h.app.bot.api.config.use((prev, method, payload, signal) =>
      method === 'getChatMember' && silent.has((payload as { user_id: number }).user_id) ? Promise.resolve({ ok: false, error_code: 500, description: 'Internal Server Error' }) : prev(method, payload, signal),
    );
    await tick(h);
    await tick(h, HOUR - 1);
    expect([labels(card(h, LENA)).length, chat(h, OWNER)]).toEqual([3, []]);
    await tick(h, 1);
    expect([labels(card(h, LENA)).length, chat(h, OWNER)]).toEqual([3, [OPEN]]);
  });

  it('keeps the address from the model, chat memory and the log when somebody replies to the card or quotes it', async () => {
    const h = await start();
    await sends(h, place('officer'));
    const { messageId, buttons, text: shown } = card(h, LENA);
    // Whoever has not filled in the form gets no answer.
    await submitDetails(h.rawStore, LENA.id);
    h.model.repeat(text('Hello'));
    // As old as the card is: Rais leaves out the words of a message older than chat memory anyway.
    const reply = { message_id: messageId, date: h.now.value.getTime() / 1000, chat: { id: LENA.id, type: 'private', first_name: 'Lena' }, from: h.app.bot.botInfo, text: shown, reply_markup: { inline_keyboard: [buttons.map((b) => ({ text: b.text, callback_data: b.data ?? 'x' }))] } };
    await h.send(privateText(LENA, 'Who is this?', { reply_to_message: reply }));
    await h.app.idle();
    await h.send(privateText(LENA, 'And this part?', { reply_to_message: reply, quote: { text: EMAIL, position: shown.indexOf(EMAIL) } }));
    await h.app.idle();
    h.tg.failNext('editMessageText', 400, `Bad Request: ${EMAIL}`);
    await press(h, LENA, card(h, LENA), 'Confirm');
    const asked = JSON.stringify(h.model.requests);
    const kept = JSON.stringify(await remembered(h, LENA.id));
    for (const words of ['Who is this?', 'And this part?']) {
      expect(asked).toContain(words);
      expect(kept).toContain(words);
    }
    for (const seen of [asked, kept, JSON.stringify(h.logs)]) expect(seen).not.toContain(EMAIL);
  });

  it('keeps the address from the model, chat memory and the log when the card is forwarded to Rais, in private and in a group', async () => {
    const h = await start();
    await sends(h, place('officer'));
    const { text: shown } = card(h, LENA);
    await submitDetails(h.rawStore, LENA.id);
    h.model.repeat(text('Hello'));
    const forwarded = { forward_origin: { type: 'user', sender_user: h.app.bot.botInfo, date: 1 } };
    await h.send(privateText(LENA, shown, forwarded));
    h.app.flushBursts();
    await h.app.idle();
    expect(JSON.stringify(h.model.requests)).toContain('Forwarded by the person asking, written by RaisBobo Test');
    await h.send(groupText(LENA, GROUP_ID, shown, forwarded));
    // Under the forward, by somebody who names Rais.
    const under = { message_id: 900, date: 1, chat: groupChat(GROUP_ID), from: LENA, text: shown, ...forwarded };
    await h.send(groupText(LENA, GROUP_ID, `${BOT_MENTION} who is this?`, { reply_to_message: under }));
    h.app.flushBursts();
    await h.app.idle();
    const asked = JSON.stringify(h.model.requests);
    const kept = JSON.stringify([await remembered(h, LENA.id), await remembered(h, GROUP_ID)]);
    expect(asked).toContain('who is this?');
    expect(kept).toContain('who is this?');
    for (const seen of [asked, kept, JSON.stringify(h.logs)]) expect(seen).not.toContain(EMAIL);
  });
});

describe('the press', () => {
  it('is refused to a claimed executive while the positions cannot be read, and counts when they can again', async () => {
    const h = await start();
    h.tg.setStatus(GROUP_ID, DANA.id, 'member');
    await h.app.positionDesk.claim(DANA.id, place('executive'));
    await h.app.positionDesk.confirm(OWNER.id, (await h.rawStore.positions.of(DANA.id))[0]!.id);
    await sends(h, place('officer'));
    const { positions } = h.rawStore;
    const all = positions.all.bind(positions);
    positions.all = () => Promise.reject(new Error('store unavailable'));
    await h.app.positions.refresh();
    positions.all = all;
    expect(await press(h, DANA, card(h, DANA), 'Confirm')).toBe('You can’t confirm this');
    expect(await states(h)).toEqual(['claimed officer']);
    await h.app.positions.refresh();
    expect(await press(h, DANA, card(h, DANA), 'Confirm')).toBeUndefined();
    expect(await states(h)).toEqual(['confirmed officer']);
  });
});

describe('the link after a confirmation', () => {
  it('is finished with the cards after a stop right behind the press', async () => {
    const h = await start();
    account(h);
    await sends(h, place('executive'));
    await h.app.positionDesk.confirm(OWNER.id, await claimId(h));
    const again = await restart(h);
    account(again);
    await tick(again);
    expect(again.tg.message(LENA.id, card(h, LENA).messageId).text).toContain('Linear: Linked\nStatus: Confirmed · Amina');
    expect(chat(again, CLAIMANT)).toEqual(['Confirmed. Finance executive · Germany. Linear linked.']);
    expect(await again.rawStore.findRegisterPersonByContact({ telegramId: CLAIMANT.id })).toMatchObject({ email: EMAIL });
  });

  it('is tried again after 1, 5 and 30 minutes and then hourly for a day, and then the owner reads that it failed', async () => {
    const h = await start();
    await sends(h, place('officer'));
    const id = await claimId(h);
    let down = 0;
    h.linear.accountByEmail = () => { down += 1; return Promise.reject(new LinearError('down', 'NETWORK')); };
    await press(h, LENA, card(h, LENA), 'Confirm');
    const tries: number[] = [];
    for (let minute = 1; minute <= 24 * 60 + 40; minute += 1) {
      const before = down;
      await tick(h, MINUTE);
      if (down > before) tries.push(minute);
    }
    expect(tries.slice(0, 5)).toEqual([1, 6, 36, 96, 156]);
    expect(tries.at(-1)).toBe(36 + 24 * 60);
    expect(await linkOf(h, id)).toMatchObject({ link: 'failed', email: null });
    expect(chat(h, OWNER)).toHaveLength(1);
    expect(chat(h, OWNER)[0]).toContain('Linear: Not linked\nStatus: Confirmed · Lena');
    expect(card(h, CLAIMANT).text).toBe('Confirmed. Finance officer · Germany. Linear not linked. Ask Lena.');
    expect(chat(h, CLAIMANT)).toHaveLength(1);
  });

  it('looks for an account once a day for thirty days and then settles', async () => {
    const h = await start();
    await sends(h, place('officer'));
    const id = await claimId(h);
    await press(h, LENA, card(h, LENA), 'Confirm');
    await tick(h, 30 * DAY - 1);
    expect(await linkOf(h, id)).toMatchObject({ link: 'none', email: EMAIL });
    await tick(h, DAY);
    expect(await linkOf(h, id)).toMatchObject({ link: 'none', linkNext: null, email: null });
  });
});

describe('the sticker with the first private word of a newly confirmed person', () => {
  const stickers = { stickers: { peek: 'F-peek' } };
  const sent = (h: Harness): unknown[] => h.tg.callsOf('sendSticker').map((call) => call.payload);
  async function confirm(h: Harness, wish: TitledPlace): Promise<void> {
    await sends(h, wish);
    await press(h, LENA, card(h, LENA), 'Confirm');
    await tick(h);
  }

  it('comes once, after the words, to somebody who held no position before', async () => {
    const h = await start({ stickers });

    await confirm(h, place('officer'));
    await tick(h, DAY);

    expect(sent(h)).toEqual([{ chat_id: CLAIMANT.id, sticker: 'F-peek', disable_notification: true }]);
    const methods = h.tg.calls.filter((call) => call.payload.chat_id === CLAIMANT.id).map((call) => call.method);
    expect(methods).toEqual(['sendMessage', 'sendSticker']);
  });

  it('does not come with a further position', async () => {
    const h = await start({ stickers });
    await h.app.positionDesk.claim(CLAIMANT.id, place('officer'));
    await h.app.positionDesk.confirm(OWNER.id, await claimId(h));

    await confirm(h, place('officer', 'operations'));

    expect(sent(h)).toEqual([]);
  });
});
