import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import type { TitledPlace } from '../../src/positions/types';
import { WorkspaceLinearClient } from '../../src/linear/workspaces';
import { send } from '../helpers/answerPageWeb';
import { signed, startChatServer, TOKEN, type Started } from '../helpers/chatWeb';
import { FakeLinear } from '../helpers/fakeLinear';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, everythingStored, GROUP_ID, MINUTE, submitDetails, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_INFO, callback, edited, groupText, privateText, user, type ShownMessage } from '../helpers/telegram';

// An invite by link from `/start` to the notice of its inviter, over the bot and the form. Invented people.

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DAY = 24 * 60 * MINUTE;
const IT_GROUP = -1001000000401;
const FINANCE_EXEC = -1001000000402;
const LENA = user(7107, 'Lena', 'lena_w'); // leads Germany
const TIMUR = user(7108, 'Timur', 'timur_t'); // leads Germany too
const UMID = user(7301, 'U', 'umid_r'); // in no group
const OTHER = user(7302, 'O', 'other_o');
const OWNER = TG.amina;
const EMAIL = 'umid.rahimov@example.org';
const OFFICER: TitledPlace = { country: 'DE', team: 'it', rank: 'officer', title: null };
const GONE = 'This invite link no longer works.';

const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-it', chatId: IT_GROUP, country: 'DE', kind: 'members', branch: 'DE', team: 'it' },
    { key: 'de-finance', chatId: FINANCE_EXEC, country: 'DE', kind: 'exec', branch: 'DE', team: 'finance-coop' },
  ],
  exec: [OWNER.id, LENA.id, TIMUR.id],
  brief: [],
  mail: new Map(),
  owner: OWNER.id,
  members: { dailyRequests: 20, maxAnswerTokens: 400 },
  leaders: [LENA, TIMUR].map(({ id }) => ({ telegramId: id, country: 'DE' as const })),
};
const people = [LENA, TIMUR].map(({ id, first_name: name }) => ({ name: `${name} Example`, telegramId: id, linearEmail: `${name.toLowerCase()}@uzsu.example` }));

let close: (() => Promise<void>) | null = null;
afterEach(async () => {
  await close?.();
  close = null;
});

async function settle(h: Harness): Promise<void> {
  for (const { id } of [OWNER, LENA, TIMUR]) h.tg.setStatus(GROUP_ID, id, 'member');
  h.tg.accounts.set(LENA.id, { first_name: 'Lena', username: 'lena_w' });
  h.tg.accounts.set(UMID.id, { first_name: 'Umid R', username: 'umid_r' });
  await h.app.positions.load();
  await h.app.positions.fill();
}
async function start(groups = register.groups, listed = people, members = register.members): Promise<Started> {
  const linear = new FakeLinear();
  linear.users.push({ id: 'u-umid', name: 'Umid R', email: EMAIL });
  const started = await startChatServer({ register: { ...register, groups, members }, people: listed, pages: true, newcomers: true, linearClient: new WorkspaceLinearClient([{ label: 'DE_IT', client: linear }]) });
  close = started.close;
  await settle(started.h);
  return started;
}
async function invited(h: Harness, over: { place?: TitledPlace; email?: string; by?: number } = {}): Promise<{ code: string; id: string }> {
  const made = await h.app.inviteDesk.make(over.by ?? LENA.id, { firstName: 'Umid', place: over.place ?? OFFICER, email: over.email ?? null });
  if (made.outcome !== 'made') throw new Error(made.outcome);
  return { code: made.code, id: made.invite.id };
}
async function says(h: Harness, who: typeof UMID, words: string): Promise<ShownMessage> {
  await h.send(privateText(who, words));
  await h.app.idle();
  return h.tg.message(who.id, h.tg.messagesTo(who.id).at(-1)!.messageId!);
}
async function call({ h, port }: Started, action: 'get' | 'save', who: typeof UMID, body: Record<string, unknown>): Promise<[number, Record<string, unknown>]> {
  const res = await send(port, 'POST', `/api/details/${action}`, JSON.stringify({ initData: signed(h, who.id, TOKEN, who.username), ...body }), { 'content-type': 'application/json' });
  await h.app.idle();
  return [res.status, JSON.parse(res.body) as Record<string, unknown>];
}
const FORM = { name: 'Umid Rahimov', email: EMAIL };
const later = (h: Harness, ms: number): void => void (h.now.value = new Date(h.now.value.getTime() + ms));
async function tick(h: Harness): Promise<void> {
  await h.app.invites.tick();
  await h.app.positionService.tick();
}
/** The first message to this person as it is now. */
const first = (h: Harness, who: { id: number }): ShownMessage => h.tg.message(who.id, h.tg.messagesTo(who.id)[0]!.messageId!);
const labels = (message: ShownMessage): string[] => message.buttons.map(({ text }) => text);
async function press(h: Harness, who: typeof LENA, on: ShownMessage, label: string): Promise<string | undefined> {
  await h.send(callback(who, who.id, on.buttons.find(({ text }) => text === label)!.data!, on.messageId, undefined, on.buttons));
  await h.app.idle();
  return h.tg.toasts.at(-1);
}
const states = async (h: Harness, id = UMID.id): Promise<string[]> => (await h.rawStore.positions.of(id)).map(({ state, team, rank }) => `${state} ${team} ${rank}`).sort();

describe('/start with an invite', () => {
  it('greets somebody without a tier by name, with the button into the form', async () => {
    const { h } = await start();
    const { code } = await invited(h);
    const greeting = await says(h, UMID, `/start ${code}`);
    expect(greeting.text).toBe('Umid, Lena invites you as IT officer in Germany.');
    const [call] = h.tg.messagesTo(UMID.id);
    expect(call!.payload.reply_markup).toEqual({ inline_keyboard: [[{ text: 'Join', web_app: { url: expect.stringMatching(new RegExp(`/app/details#invite=${code}$`)) as string } }]] });
  });

  it('says of a withdrawn code that it ended, with its inviter to write to, and names nobody for an unknown one', async () => {
    const { h } = await start();
    const { code, id } = await invited(h);
    await h.app.inviteDesk.withdraw(LENA.id, id);
    const ended = await says(h, UMID, `/start ${code}`);
    expect([ended.text, h.tg.messagesTo(UMID.id)[0]!.payload.reply_markup]).toEqual([GONE, { inline_keyboard: [[{ text: 'Write to Lena', url: 'https://t.me/lena_w' }]] }]);
    const unknown = await says(h, UMID, `/start ${'x'.repeat(43)}`);
    expect([unknown.text, labels(unknown)]).toEqual([GONE, []]);
  });

  it('answers ten codes in ten minutes, says so once at the eleventh, and answers again afterwards', async () => {
    const { h } = await start();
    const { code } = await invited(h);
    const lookup = vi.spyOn(h.rawStore.positionInvites, 'byCode');
    for (let tries = 0; tries < 9; tries += 1) await says(h, UMID, `/start ${'x'.repeat(43)}`);
    expect((await says(h, UMID, `/start ${code}`)).text).toContain('invites you');
    // The count stands before the database: with it failing, a try over the limit still gets the word about the limit.
    lookup.mockRejectedValue(new Error('database down'));
    for (let tries = 0; tries < 3; tries += 1) await says(h, UMID, `/start ${code}`);
    expect(h.tg.textsTo(UMID.id).slice(10)).toEqual(['Too many tries. Try again in ten minutes.']);
    lookup.mockRestore();
    later(h, 10 * MINUTE);
    expect((await says(h, UMID, `/start ${code}`)).text).toContain('invites you');
  });

  it('leaves every other message of somebody without a tier to the greeting of strangers', async () => {
    const { h } = await start();
    expect((await says(h, UMID, '/start')).text).toContain("I don't think we know each other yet");
    expect(h.tg.messagesTo(UMID.id)).toHaveLength(1);
    // A start word of another link is too short to be a code.
    expect((await says(h, OTHER, '/start hello')).text).toContain("I don't think we know each other yet");
  });

  it('opens an invite only for a code the person writes to Rais themselves, not for a forwarded one or one in a group', async () => {
    const { h } = await start();
    const { code } = await invited(h);
    const forward = privateText(UMID, `/start ${code}`);
    Object.assign(forward.message!, { forward_origin: { type: 'user', sender_user: LENA, date: 1 } });
    await h.send(forward);
    await h.send(groupText(UMID, GROUP_ID, `/start ${code}`));
    await h.app.idle();
    expect([...h.tg.textsTo(UMID.id), ...h.tg.textsTo(GROUP_ID)].filter((said) => said.includes('invites you'))).toEqual([]);
  });

  it('keeps the code out of the log and of chat memory, also when a link is shared into a group', async () => {
    const { h } = await start();
    const { code } = await invited(h);
    await says(h, LENA, `/start ${code}`);
    await h.send(groupText(LENA, GROUP_ID, `invitation https://t.me/${BOT_INFO.username}?start=${code}`));
    await h.send(groupText(LENA, GROUP_ID, `invitation https://t.me/share/url?url=${encodeURIComponent(`https://t.me/${BOT_INFO.username}?start=${code}`)}`));
    await h.send(groupText(LENA, GROUP_ID, `invitation https://rais.example/app/details#invite=${code}`));
    await h.send(groupText(LENA, GROUP_ID, `invitation /Start ${code} or https://t.me/share/url?url=${encodeURIComponent(`https://rais.example/app/details#invite=${code}`)}`));
    await h.app.idle();
    const kept = await h.rawStore.searchChatMessages({ chatIds: [GROUP_ID, LENA.id], privateRows: 'all', terms: ['invitation', 'start'], match: 'any', since: new Date(0), limit: 50, includeExecRows: true });
    expect(kept).toHaveLength(4);
    expect(JSON.stringify(kept)).toContain('invitation');
    expect(JSON.stringify(kept)).not.toContain(code);
    expect(h.logs.join('')).not.toContain(code);
  });

  it('keeps a whole code after /start out of memory and the model also in the middle of a text, on a later line and right before a mark', async () => {
    const { h } = await start();
    await submitDetails(h.rawStore, LENA.id);
    const { code } = await invited(h);
    h.model.script(text('A start word.'));
    await h.send(privateText(LENA, `send him /start ${code} please\n/start ${code}\n/start ${code}- or _https://t.me/${BOT_INFO.username}?start=${code}_`));
    h.app.flushBursts();
    await h.app.idle();
    const kept = await h.rawStore.searchChatMessages({ chatIds: [LENA.id], privateRows: 'all', terms: ['send'], match: 'any', since: new Date(0), limit: 50, includeExecRows: true });
    const read = [JSON.stringify(kept), JSON.stringify(h.model.requests)];
    expect(read.map((words) => [words.includes('send him /start'), words.includes(code)])).toEqual([[true, false], [true, false]]);
  });

  it('keeps the code in a text, a quote and the name of a file from the app out of memory, the answer and the model', async () => {
    const { h, port } = await start();
    await submitDetails(h.rawStore, LENA.id);
    const { code } = await invited(h);
    const link = `https://t.me/${BOT_INFO.username}?start=${code}`;
    const initData = signed(h, LENA.id, TOKEN, LENA.username);
    const ask = (body: Record<string, unknown>) => send(port, 'POST', '/api/chat/send', JSON.stringify({ initData, ...body }), { 'content-type': 'application/json' });
    h.model.script(text('It is a link.'), text('A question.'), tool('invite_person', { first_name: 'Olim', country: 'DE', team: 'it', position: 'officer' }), text('Here it is.'), text('Which one?'));

    const fileId = '00000000-0000-4000-8000-000000000001';
    const uploaded = await send(port, 'POST', '/api/chat/upload', 'plan', { 'content-type': 'application/octet-stream', 'content-length': '4', 'x-init-data': initData, 'x-file-id': fileId, 'x-file-name': encodeURIComponent(`invite?start=${code}.txt`) });
    const asked = await ask({ text: `is it good ${link}\n/start ${code}`, clientId: 'client-0001', files: [fileId] });
    const { messageId } = (await h.rawStore.searchChatMessages({ chatIds: [LENA.id], privateRows: 'all', terms: ['good'], match: 'any', since: new Date(0), limit: 5, includeExecRows: true }))[0]!;
    const quoted = await ask({ text: 'and this good one', clientId: 'client-0002', reply: { messageId, quote: `see ${link}` } });
    await ask({ text: 'invite Olim as a good IT officer', clientId: 'client-0003' });
    const listed = await send(port, 'POST', '/api/chat/changes', JSON.stringify({ initData }), { 'content-type': 'application/json' });
    const card = (JSON.parse(listed.body) as { cards: { id: string; messageId: number }[] }).cards.at(-1)!;
    const changed = await ask({ text: `good, as in ${link}`, clientId: 'client-0004', change: card.id, reply: { messageId: card.messageId } });
    await h.app.idle();

    expect([uploaded.status, asked.status, quoted.status, changed.status]).toEqual([200, 200, 200, 200]);
    const kept = await h.rawStore.searchChatMessages({ chatIds: [LENA.id], privateRows: 'all', terms: ['good'], match: 'any', since: new Date(0), limit: 50, includeExecRows: true });
    const [first, second] = h.model.requests;
    expect([JSON.stringify(first).includes('invite?start='), JSON.stringify(second).includes('see https://t.me/'), JSON.stringify(h.model.requests.at(-1)).includes('good, as in https://t.me/')]).toEqual([true, true, true]);
    expect([kept.length, ...[kept, h.model.requests, uploaded.body, asked.body, quoted.body, changed.body].map((held) => JSON.stringify(held).includes(code))]).toEqual([4, false, false, false, false, false, false]);
  });

  it('keeps the code from whatever reads an edited message or a quoted one', async () => {
    const { h } = await start();
    const { code } = await invited(h);
    const link = `https://t.me/${BOT_INFO.username}?start=${code}`;
    const later = groupText(LENA, GROUP_ID, 'invitation soon');
    await h.send(later);
    await h.send(edited({ ...later, message: { ...later.message!, text: `invitation ${link}` } }));
    await submitDetails(h.rawStore, TG.amina.id);
    h.model.script(text('A link.'), text('The same link.'));
    for (const [words, extra] of [['what is this', {}], ['and this part', { quote: { text: `see ${link}`, position: 0, is_manual: true } }]] as const) {
      const reply = privateText(TG.amina, words);
      Object.assign(reply.message!, { reply_to_message: { message_id: 900, date: 1, chat: reply.message!.chat, from: TG.amina, text: `invitation ${link}` }, ...extra });
      await h.send(reply);
      h.app.flushBursts();
      await h.app.idle();
    }
    const kept = await h.rawStore.searchChatMessages({ chatIds: [GROUP_ID, TG.amina.id], privateRows: 'all', terms: ['invitation', 'what'], match: 'any', since: new Date(0), limit: 50, includeExecRows: true });
    const asked = JSON.stringify(h.model.requests);
    expect(asked).toContain('what is this');
    expect(JSON.stringify(h.model.requests[0])).toContain('invitation https://t.me/');
    expect(JSON.stringify(h.model.requests[1])).toContain('see https://t.me/');
    expect(JSON.stringify(kept)).toContain('invitation https://t.me/');
    expect(asked).not.toContain(code);
    expect(JSON.stringify(kept)).not.toContain(code);
  });
});

describe('the form of an invite', () => {
  it('opens for somebody without a tier with the offered place, and nothing else of the app does', async () => {
    const started = await start();
    const { code } = await invited(started.h);
    expect(await call(started, 'get', UMID, { invite: code })).toEqual([
      200,
      { state: 'invite', firstName: 'Umid', words: 'IT officer · Germany', place: { country: 'DE', team: 'it', position: 'officer', title: null }, name: '', email: '', saved: false },
    ]);
    expect((await call(started, 'get', UMID, {}))[0]).toBe(403);
    expect((await call(started, 'get', UMID, { invite: 1 }))[0]).toBe(403);
    expect((await call(started, 'save', UMID, { ...FORM, country: 'DE', team: 'it', position: 'officer' }))[0]).toBe(403);
    const history = await send(started.port, 'POST', '/api/chat/history', JSON.stringify({ initData: signed(started.h, UMID.id) }), { 'content-type': 'application/json' });
    expect(history.status).toBe(403);
  });

  it('confirms the unchanged place, and the code is worthless to the next person', async () => {
    const started = await start();
    const { h } = started;
    const { code } = await invited(h);
    expect(await call(started, 'save', UMID, { invite: code, ...FORM })).toEqual([200, { state: 'joined', text: 'You’re in. IT officer · Germany.', group: null, adds: 'Lena adds you to the IT group', chat: false }]);
    expect((await says(h, UMID, `/start ${code}`)).text).toBe('You’re in. IT officer · Germany.\nLena adds you to the IT group');
    expect(await states(h)).toEqual(['confirmed it officer']);
    expect(await h.rawStore.getMemberDetails(UMID.id)).toMatchObject({ fullName: 'Umid Rahimov', email: EMAIL, position: 'IT officer · Germany' });
    expect(h.logs.join('')).toContain('invite_taken');
    expect(h.logs.join('')).not.toContain(code);

    const next = [200, { state: 'gone', text: GONE, inviter: { name: 'Lena', username: 'lena_w' } }];
    expect(await call(started, 'get', OTHER, { invite: code })).toEqual(next);
    expect(await call(started, 'save', OTHER, { invite: code, ...FORM })).toEqual(next);
    expect(await states(h, OTHER.id)).toEqual([]);
  });

  it('is taken only after what else is stored about the person at that moment', async () => {
    const { h } = await start();
    const { code } = await invited(h);
    const order: string[] = [];
    let release = (): void => undefined;
    const held = h.app.positionService.holding(UMID.id, () => new Promise<void>((resolve) => (release = resolve))).then(() => order.push('stored'));
    const taken = h.app.invites.take(UMID.id, code, { fullName: 'Umid Rahimov', email: EMAIL, position: 'IT officer · Germany', username: null }, OFFICER).then(({ outcome }) => order.push(outcome));
    // Somebody else's taking runs through meanwhile.
    const other = await invited(h);
    await h.app.invites.take(OTHER.id, other.code, { fullName: 'Olim Example', email: 'olim@example.org', position: 'IT officer · Germany', username: null }, OFFICER);
    expect([order, await states(h)]).toEqual([[], []]);
    release();
    await Promise.all([held, taken]);
    expect([order, await states(h)]).toEqual([['stored', 'joined'], ['confirmed it officer']]);
  });

  it('is not for the inviter', async () => {
    const started = await start();
    const { code } = await invited(started.h);
    expect(await call(started, 'save', LENA, { invite: code, ...FORM })).toEqual([200, { state: 'gone', text: GONE, inviter: null }]);
  });

  it('says that the team adds them where the inviter has no name to show', async () => {
    const started = await start(register.groups, people.slice(1));
    const { code } = await invited(started.h);
    expect((await call(started, 'save', UMID, { invite: code, ...FORM }))[1]).toMatchObject({ state: 'joined', adds: 'Your team adds you to the IT group' });
  });

  it('makes a changed place a claim: the card goes to whoever confirms, and the inviter hears of it', async () => {
    const started = await start();
    const { h } = started;
    const { code } = await invited(h);
    const [, answer] = await call(started, 'save', UMID, { invite: code, ...FORM, country: 'UK', team: 'it', position: 'officer' });
    expect(answer).toMatchObject({ state: 'waiting', text: 'Amina confirms', chat: false });
    expect(await states(h)).toEqual(['claimed it officer']);
    await tick(h);
    expect(labels(first(h, OWNER))).toEqual(['Confirm', 'Adjust', 'Not right']);
    expect(h.tg.textsTo(LENA.id)).toEqual(['Umid Rahimov\nIT officer · UK\n\nJoined with another place, waits to be confirmed\nTelegram: @umid_r']);
  });

  it('names whoever confirmed a changed place as the one who adds them, not the inviter', async () => {
    const started = await start();
    const { h } = started;
    const { code } = await invited(h);
    await call(started, 'save', UMID, { invite: code, ...FORM, country: 'UK', team: 'it', position: 'officer' });
    await tick(h);
    await press(h, OWNER, first(h, OWNER), 'Confirm');
    expect((await call(started, 'get', UMID, { invite: code }))[1]).toMatchObject({ state: 'joined', adds: 'Amina adds you to the IT group' });
  });

  it('says of a place they hold already whether the chat is open to them', async () => {
    const started = await start();
    const { h } = started;
    await call(started, 'save', UMID, { invite: (await invited(h)).code, ...FORM });
    const again = async (): Promise<unknown> => (await call(started, 'save', UMID, { invite: (await invited(h)).code, ...FORM }))[1];
    expect(await again()).toEqual({ state: 'held', text: 'Already your position', chat: false });
    h.tg.setStatus(IT_GROUP, UMID.id, 'member');
    expect(await again()).toEqual({ state: 'held', text: 'Already your position', chat: true });
  });

  it('asks the right of the inviter again: without it the invite becomes a claim for somebody else', async () => {
    const started = await start();
    const { h } = started;
    const { code } = await invited(h);
    // Within the minute an answer of Telegram is kept for.
    h.tg.setStatus(GROUP_ID, LENA.id, 'left');
    // In the group of a team already, so the chat is open to them while the claim waits.
    h.tg.setStatus(IT_GROUP, UMID.id, 'member');
    expect((await call(started, 'save', UMID, { invite: code, ...FORM }))[1]).toMatchObject({ state: 'waiting', chat: true });
    expect(await states(h)).toEqual(['claimed it officer']);
  });

  it('takes the details somebody saved before with one press', async () => {
    const started = await start();
    const { h } = started;
    await h.rawStore.saveMemberDetails({ telegramId: UMID.id, fullName: 'Umid Rahimov', email: EMAIL, position: 'Helper', now: h.now.value });
    const { code } = await invited(h);
    expect((await call(started, 'get', UMID, { invite: code }))[1]).toMatchObject({ saved: true, name: 'Umid Rahimov', email: EMAIL });
    expect((await call(started, 'save', UMID, { invite: code, known: true }))[1]).toMatchObject({ state: 'joined' });
  });

  it('names the wrong fields and leaves the invite open', async () => {
    const started = await start();
    const { code } = await invited(started.h);
    expect(await call(started, 'save', UMID, { invite: code, name: 'U', email: 'no', known: true })).toEqual([422, { fields: ['name', 'email'] }]);
    expect(await states(started.h)).toEqual([]);
  });

  it('gives nobody a tier', async () => {
    const started = await start();
    const { code } = await invited(started.h);
    await call(started, 'save', UMID, { invite: code, ...FORM });
    later(started.h, 60 * MINUTE);
    expect((await started.h.app.access.tier(UMID.id, { fresh: true })).kind).toBe('none');
  });
});

describe('the group of the team', () => {
  it('is offered by a link for one person and one day where Rais may invite, and the link is in no log', async () => {
    const started = await start();
    const { h } = started;
    h.tg.setStatus(IT_GROUP, BOT_INFO.id, 'administrator');
    h.tg.mayInvite.add(IT_GROUP);
    const { code } = await invited(h);
    const [, answer] = await call(started, 'save', UMID, { invite: code, ...FORM });
    expect(answer.group).toEqual({ text: 'Join the IT group', url: `https://t.me/+group${IT_GROUP}` });
    const [made] = h.tg.callsOf('createChatInviteLink');
    expect(made!.payload).toEqual({ chat_id: IT_GROUP, member_limit: 1, expire_date: Math.floor((h.now.value.getTime() + DAY) / 1000) });
    expect(h.logs.join('')).not.toContain('+group');
    expect(answer.adds).toBeNull();
    await tick(h);
    expect(h.tg.textsTo(UMID.id)).toEqual(['Confirmed. IT officer · Germany.']);
    expect(first(h, LENA).text).not.toContain('Group:');
  });

  it('is not offered where Rais is an administrator without that right, nor an exec group to an officer', async () => {
    const started = await start();
    const { h } = started;
    for (const chat of [IT_GROUP, FINANCE_EXEC]) h.tg.setStatus(chat, BOT_INFO.id, 'administrator');
    h.tg.mayInvite.add(FINANCE_EXEC);
    const it = await invited(h);
    expect((await call(started, 'save', UMID, { invite: it.code, ...FORM }))[1].group).toBeNull();
    const finance = await invited(h, { place: { ...OFFICER, team: 'finance-coop' } });
    expect((await call(started, 'save', OTHER, { invite: finance.code, name: 'Olim Example', email: 'olim@example.org' }))[1].group).toBeNull();
  });

  it('is offered for no other team and no other country', async () => {
    const started = await start();
    const { h } = started;
    h.tg.setStatus(IT_GROUP, BOT_INFO.id, 'administrator');
    h.tg.mayInvite.add(IT_GROUP);
    const operations = await invited(h, { place: { ...OFFICER, team: 'operations' } });
    expect((await call(started, 'save', UMID, { invite: operations.code, ...FORM }))[1]).toMatchObject({ state: 'joined', group: null });
    const uk = await invited(h, { by: OWNER.id, place: { ...OFFICER, country: 'UK' } });
    expect((await call(started, 'save', OTHER, { invite: uk.code, name: 'Olim Example', email: 'olim@example.org' }))[1]).toMatchObject({ state: 'joined', group: null });
  });

  it('is offered nowhere while two groups fit', async () => {
    const started = await start([...register.groups, { key: 'de-it-2', chatId: FINANCE_EXEC - 1, country: 'DE', kind: 'members', branch: 'DE', team: 'it' }]);
    const { h } = started;
    for (const chat of [IT_GROUP, FINANCE_EXEC - 1]) {
      h.tg.setStatus(chat, BOT_INFO.id, 'administrator');
      h.tg.mayInvite.add(chat);
    }
    const { code } = await invited(h);
    expect((await call(started, 'save', UMID, { invite: code, ...FORM }))[1]).toMatchObject({ state: 'joined', group: null });
    expect(h.tg.callsOf('createChatInviteLink')).toEqual([]);
  });

  it('is neither offered to somebody who is in it nor asked of the inviter', async () => {
    const started = await start();
    const { h } = started;
    h.tg.setStatus(IT_GROUP, BOT_INFO.id, 'administrator');
    h.tg.mayInvite.add(IT_GROUP);
    h.tg.setStatus(IT_GROUP, UMID.id, 'member');
    const { code } = await invited(h);
    expect((await call(started, 'save', UMID, { invite: code, ...FORM }))[1]).toMatchObject({ state: 'joined', group: null, adds: null });
    await tick(h);
    expect(h.tg.textsTo(UMID.id)).toEqual(['Confirmed. IT officer · Germany.']);
    expect(first(h, LENA).text).toContain('Joined as IT officer');
    expect(first(h, LENA).text).not.toContain('Group:');
  });

  it('is promised by nobody to somebody who is in it while the chat is closed to teams', async () => {
    const started = await start(register.groups, people, null);
    const { h } = started;
    h.tg.setStatus(IT_GROUP, UMID.id, 'member');
    const { code } = await invited(h);
    expect((await call(started, 'save', UMID, { invite: code, ...FORM }))[1]).toMatchObject({ state: 'joined', group: null, adds: null, chat: false });
    await tick(h);
    expect(h.tg.textsTo(UMID.id)).toEqual(['Confirmed. IT officer · Germany.']);
  });

  /** A person who joined by an invite, with the link into the group, which Rais may give. */
  async function shown(): Promise<Started & { code: string; id: string }> {
    const started = await start();
    const { h } = started;
    h.tg.setStatus(IT_GROUP, BOT_INFO.id, 'administrator');
    h.tg.mayInvite.add(IT_GROUP);
    const invite = await invited(h);
    await call(started, 'save', UMID, { invite: invite.code, ...FORM });
    await tick(h);
    return { ...started, ...invite };
  }
  const LINK = `https://t.me/+group${IT_GROUP}`;
  const made = (h: Harness): number => h.tg.callsOf('createChatInviteLink').length;
  const revoked = (h: Harness): unknown[] => h.tg.calls.filter(({ method }) => method === 'revokeChatInviteLink').map(({ payload, failed }) => [payload.chat_id, payload.invite_link, failed]);
  const heldGroup = async (h: Harness, id: string) => (await h.rawStore.positionInvites.find(id))?.group ?? null;

  it('is one link for its day at every opening, also two at once, and none is made after seven days', async () => {
    const started = await start();
    const { h } = started;
    const { code } = await invited(h);
    await call(started, 'save', UMID, { invite: code, ...FORM });
    h.tg.setStatus(IT_GROUP, BOT_INFO.id, 'administrator');
    h.tg.mayInvite.add(IT_GROUP);
    const url = async (): Promise<unknown> => ((await call(started, 'get', UMID, { invite: code }))[1].group as { url: string } | null)?.url ?? null;

    const yours = await h.app.inviteDesk.open(UMID.id, code);
    if (yours.outcome !== 'yours') throw new Error(yours.outcome);
    const both = await Promise.all([h.app.invites.standing(UMID.id, yours), h.app.invites.standing(UMID.id, yours)]);
    expect([both.map((standing) => 'group' in standing && standing.group?.url), made(h)]).toEqual([[LINK, LINK], 1]);
    later(h, DAY - 1000);
    expect([(await says(h, UMID, `/start ${code}`)).buttons.map((button) => button.url), made(h)]).toEqual([[LINK], 1]);
    later(h, 1000);
    expect([await url(), made(h)]).toEqual([LINK, 2]);
    later(h, 6 * DAY - 1);
    expect([await url(), made(h)]).toEqual([LINK, 3]);
    await h.app.invites.tick();
    later(h, DAY);
    expect([await url(), made(h)]).toEqual([null, 3]);
    const elsewhere = await everythingStored(h, { invites: false });
    expect([h.logs.join(''), elsewhere, JSON.stringify(h.tg.textsTo(LENA.id)), JSON.stringify(h.model.requests)].map((held) => held.includes('+group'))).toEqual([false, false, false, false]);
  });

  it('is revoked also when "Not them" is pressed while it is being made', async () => {
    const started = await start();
    const { h } = started;
    const { code, id } = await invited(h);
    await call(started, 'save', UMID, { invite: code, ...FORM });
    await tick(h);
    h.tg.setStatus(IT_GROUP, BOT_INFO.id, 'administrator');
    h.tg.mayInvite.add(IT_GROUP);
    let release: (() => void) | undefined;
    h.tg.onCall = (method) => (method === 'createChatInviteLink' ? new Promise<void>((resolve) => (release = resolve)) : undefined);

    const opening = call(started, 'get', UMID, { invite: code });
    await vi.waitFor(() => expect(release).toBeDefined());
    const holding = vi.spyOn(h.app.positionService, 'holding');
    const pressed = press(h, LENA, first(h, LENA), 'Not them');
    // Until the press is done, or waits for the opening.
    await Promise.race([pressed, vi.waitFor(() => expect(holding).toHaveBeenCalled())]);
    release!();
    await Promise.all([opening, pressed]);

    expect([revoked(h), await heldGroup(h, id)]).toEqual([[[IT_GROUP, LINK, false]], null]);
  });

  it('is closed by "Not them" before the notice is written again, and opens nowhere after it', async () => {
    const started = await shown();
    const { h, code, id } = started;
    const before = await h.app.inviteDesk.open(UMID.id, code);
    if (before.outcome !== 'yours') throw new Error(before.outcome);
    await press(h, LENA, first(h, LENA), 'Not them');
    await tick(h);
    expect([revoked(h), await heldGroup(h, id)]).toEqual([[[IT_GROUP, LINK, false]], null]);
    const order = h.tg.calls.map(({ method }) => method).filter((method) => method === 'revokeChatInviteLink' || method === 'editMessageText');
    expect(order[0]).toBe('revokeChatInviteLink');
    expect(first(h, LENA).text).toBe('Umid R\nJoined as IT officer · Germany\n\nTelegram: @umid_r\nStatus: Not them');
    expect((await call(started, 'get', UMID, { invite: code }))[1]).toMatchObject({ state: 'gone' });
    // Also for an opening that began while the position still stood.
    expect(await h.app.invites.standing(UMID.id, before)).toMatchObject({ group: null });
    expect(made(h)).toBe(1);
  });

  it('is revoked again by the tick until that comes off, and the notice then says who came in meanwhile', async () => {
    const { h, id } = await shown();
    h.tg.failNext('revokeChatInviteLink', 500, 'Internal Server Error');
    await press(h, LENA, first(h, LENA), 'Not them');
    // While the link is still kept with the invite.
    expect([first(h, LENA).text.includes('Group:'), first(h, LENA).text.includes('+group')]).toEqual([false, false]);
    expect((await heldGroup(h, id))?.url).toBe(LINK);
    h.tg.setStatus(IT_GROUP, UMID.id, 'member');
    await tick(h);
    await tick(h);
    expect([revoked(h), await heldGroup(h, id)]).toEqual([[[IT_GROUP, LINK, true], [IT_GROUP, LINK, false]], null]);
    expect(first(h, LENA).text).toContain('Status: Not them\nGroup: Remove from IT Germany');
    expect(h.logs.join('')).not.toContain('+group');
  });

  it('says who came in also when a stop comes while the link is forgotten', async () => {
    const { h, id } = await shown();
    for (let i = 0; i < 2; i += 1) h.tg.failNext('revokeChatInviteLink', 500, 'Internal Server Error');
    await press(h, LENA, first(h, LENA), 'Not them');
    await tick(h);
    expect(first(h, LENA).text).toBe('Umid R\nJoined as IT officer · Germany\n\nTelegram: @umid_r\nStatus: Not them');
    h.tg.setStatus(IT_GROUP, UMID.id, 'member');
    vi.spyOn(h.rawStore.positionRequests, 'drew').mockRejectedValueOnce(new Error('stopped'));
    await h.app.invites.tick();
    await tick(h);
    await tick(h);
    expect([await heldGroup(h, id), first(h, LENA).text.includes('Group: Remove from IT Germany')]).toEqual([null, true]);
  });

  it('is left out of the notice while Telegram does not say who is in it or what Rais may do there, and the notice is written again until it does', async () => {
    const started = await start();
    const { h } = started;
    const { code } = await invited(h);
    h.tg.silent.add(`${IT_GROUP}:${BOT_INFO.id}`);
    await call(started, 'save', UMID, { invite: code, ...FORM });
    await tick(h);
    expect(first(h, LENA).text).toContain('Joined as IT officer');
    expect(first(h, LENA).text).not.toContain('Group:');
    h.tg.silent.clear();
    await tick(h);
    expect(first(h, LENA).text).toContain('Group: Add to IT Germany');
    expect(await h.rawStore.positionRequests.staleNotices()).toEqual([]);

    h.tg.setStatus(IT_GROUP, UMID.id, 'member');
    h.tg.silent.add(`${IT_GROUP}:${UMID.id}`);
    await press(h, LENA, first(h, LENA), 'Not them');
    await tick(h);
    expect(first(h, LENA).text).toBe('Umid R\nJoined as IT officer · Germany\n\nTelegram: @umid_r\nStatus: Not them');
    h.tg.silent.clear();
    await tick(h);
    expect(first(h, LENA).text).toContain('Status: Not them\nGroup: Remove from IT Germany');
    expect(await h.rawStore.positionRequests.staleNotices()).toEqual([]);

    // A refusal is an answer: nothing is asked again without an end.
    h.tg.failNext('getChatMember', 403, 'Forbidden: bot is not a member of the supergroup chat', IT_GROUP);
    const [claim] = await h.rawStore.positions.of(UMID.id);
    await h.rawStore.positionRequests.drew(claim!.id, LENA.id, null);
    await tick(h);
    expect(await h.rawStore.positionRequests.staleNotices()).toEqual([]);
  });

  it('is ended by "Not them" together with every earlier link of the person into the group, by the tick where that failed, and no other is', async () => {
    const INFOCOM = IT_GROUP - 100;
    const started = await start([...register.groups, { key: 'de-infocom', chatId: INFOCOM, country: 'DE', kind: 'members', branch: 'DE', team: 'infocom' }]);
    const { h } = started;
    for (const chat of [IT_GROUP, INFOCOM]) {
      h.tg.setStatus(chat, BOT_INFO.id, 'administrator');
      h.tg.mayInvite.add(chat);
    }
    const taken = async (place: TitledPlace, by: number): Promise<string> => {
      later(h, MINUTE);
      const { code, id } = await invited(h, { place, by });
      await call(started, 'save', UMID, { invite: code, country: 'DE', team: place.team, position: place.rank, ...FORM });
      await tick(h);
      return id;
    };
    const earlier = await taken({ ...OFFICER, rank: 'member' }, LENA.id);
    const elsewhere = await taken({ ...OFFICER, team: 'infocom' }, LENA.id);
    const wrong = await taken(OFFICER, TIMUR.id);
    const held = async (): Promise<boolean[]> => Promise.all([earlier, elsewhere, wrong].map(async (id) => (await heldGroup(h, id)) !== null));
    expect(await held()).toEqual([true, true, true]);

    later(h, MINUTE);
    h.tg.failNext('revokeChatInviteLink', 500, 'Internal Server Error');
    await press(h, TIMUR, first(h, TIMUR), 'Not them');
    expect([await held(), revoked(h)]).toEqual([[true, true, false], [[IT_GROUP, LINK, true], [IT_GROUP, LINK, false]]]);
    // The earlier one still let them in.
    h.tg.setStatus(IT_GROUP, UMID.id, 'member');
    await tick(h);
    expect([await held(), revoked(h).length]).toEqual([[false, true, false], 3]);
    expect(first(h, TIMUR).text).toContain('Status: Not them\nGroup: Remove from IT Germany');

    h.tg.setStatus(IT_GROUP, UMID.id, 'left');
    const again = await taken(OFFICER, LENA.id);
    expect([(await heldGroup(h, again))?.url, revoked(h).length]).toEqual([LINK, 3]);
  });

  it('stays for a position confirmed after "Not them" about an earlier one', async () => {
    const started = await start();
    const { h } = started;
    h.tg.setStatus(IT_GROUP, BOT_INFO.id, 'administrator');
    h.tg.mayInvite.add(IT_GROUP);
    const earlier = await invited(h, { place: { ...OFFICER, rank: 'member' } });
    await call(started, 'save', UMID, { invite: earlier.code, country: 'DE', team: 'it', position: 'member', ...FORM });
    await tick(h);
    later(h, MINUTE);
    const next = await invited(h, { by: TIMUR.id });
    const form = { fullName: 'Umid Rahimov', email: EMAIL, position: 'IT', username: null };
    expect((await h.app.invites.take(UMID.id, next.code, form, { ...OFFICER, title: 'Lead developer' })).outcome).toBe('claimed');
    later(h, MINUTE);
    await press(h, LENA, first(h, LENA), 'Not them');
    later(h, MINUTE);
    const { claimId } = (await h.rawStore.positionInvites.find(next.id))!;
    expect((await h.app.positionDesk.confirm(TIMUR.id, claimId!)).outcome).toBe('confirmed');
    await call(started, 'get', UMID, { invite: next.code });
    await tick(h);
    expect([await heldGroup(h, earlier.id), (await heldGroup(h, next.id))?.url]).toEqual([null, LINK]);
  });

  it('is emptied by the tick without losing one made at the same time', async () => {
    const { h, code, id } = await shown();
    later(h, DAY);
    const yours = await h.app.inviteDesk.open(UMID.id, code);
    if (yours.outcome !== 'yours') throw new Error(yours.outcome);
    let release: (() => void) | undefined;
    const hold = h.rawStore.positionInvites.holdGroup.bind(h.rawStore.positionInvites);
    vi.spyOn(h.rawStore.positionInvites, 'holdGroup').mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => (release = resolve));
      await hold(...args);
    });

    const ticking = h.app.invites.tick();
    await vi.waitFor(() => expect(release).toBeDefined());
    const opening = h.app.invites.standing(UMID.id, yours);
    // Time for the opening to run to its end, if nothing held it up.
    await new Promise((resolve) => setImmediate(resolve));
    release!();
    await Promise.all([ticking, opening]);

    expect(await opening).toMatchObject({ group: { url: LINK } });
    expect((await heldGroup(h, id))?.until.getTime()).toBeGreaterThan(h.now.value.getTime());
  });

  it('is ended by the tick for everybody else when that fails for one person', async () => {
    const started = await shown();
    const { h, id } = started;
    later(h, MINUTE);
    const other = await invited(h);
    await call(started, 'save', OTHER, { invite: other.code, name: 'Olim Example', email: 'olim@example.org' });
    const held = async (): Promise<boolean[]> => [(await heldGroup(h, id)) !== null, (await heldGroup(h, other.id)) !== null];
    expect(await held()).toEqual([true, true]);
    later(h, DAY);
    vi.spyOn(h.rawStore.positionInvites, 'holdGroup').mockRejectedValueOnce(new Error('down'));

    await h.app.invites.tick();
    expect(await held()).toEqual([true, false]);
    await h.app.invites.tick();
    expect(await held()).toEqual([false, false]);
  });

  it('leaves the invite when its day is over or the person is in, and not before', async () => {
    const { h, id } = await shown();
    later(h, DAY - 1000);
    await tick(h);
    expect((await heldGroup(h, id))?.url).toBe(LINK);
    later(h, 1000);
    await tick(h);
    expect([await heldGroup(h, id), revoked(h)]).toEqual([null, []]);
    await close?.();

    const again = await shown();
    again.h.tg.setStatus(IT_GROUP, UMID.id, 'member');
    expect((await call(again, 'get', UMID, { invite: again.code }))[1]).toMatchObject({ state: 'joined', group: null });
    await tick(again.h);
    // Somebody else could still come in by it.
    expect([await heldGroup(again.h, again.id), revoked(again.h)]).toEqual([null, [[IT_GROUP, LINK, false]]]);
    expect(first(again.h, LENA).text).not.toContain('Remove from');
  });
});

const NOTICE = `Umid Rahimov\nJoined as IT officer · Germany\n\nTelegram: @umid_r\nEmail: ${EMAIL}\nGroup: Add to IT Germany`;
async function joined(over: { email?: string } = {}): Promise<Started> {
  const started = await start();
  const { code } = await invited(started.h, over);
  await call(started, 'save', UMID, { invite: code, ...FORM });
  return started;
}
const linkedTo = async (h: Harness): Promise<string | null> => (await h.rawStore.findRegisterPersonByContact({ telegramId: UMID.id }))?.linearId ?? null;

describe('after joining', () => {
  it('tells each of the two once while the link waits, also after a restart', async () => {
    const { h } = await joined();
    await tick(h);
    const again = await createHarness({ register, people, pages: { origin: 'rais.example', shortName: 'app' }, newcomers: true, store: h.rawStore, clock: h.now, world: h.tg.world });
    await settle(again);
    await tick(again);
    expect([h.tg.textsTo(UMID.id), again.tg.textsTo(UMID.id)]).toEqual([['Confirmed. IT officer · Germany.\nLena adds you to the IT group'], []]);
    expect([h.tg.textsTo(LENA.id), again.tg.textsTo(LENA.id)]).toEqual([[NOTICE], []]);
    expect(labels(first(h, LENA))).toEqual(['Link Linear', 'Not them']);
    expect(h.logs.join('')).not.toContain(EMAIL);
  });

  it('links Linear only after the press of the inviter, and writes the notice again', async () => {
    const { h } = await joined();
    later(h, DAY);
    await tick(h);
    expect(await linkedTo(h)).toBeNull();
    const notice = first(h, LENA);
    await press(h, TIMUR, notice, 'Link Linear');
    expect([h.tg.toasts.at(-1), await linkedTo(h)]).toEqual(['You can’t confirm this', null]);
    expect(await press(h, LENA, notice, 'Link Linear')).toBeUndefined();
    await tick(h);
    expect(await linkedTo(h)).toBe('DE_IT:u-umid');
    expect(first(h, LENA).text).toBe(`Umid Rahimov\nJoined as IT officer · Germany\n\nTelegram: @umid_r\nLinear: Linked\n${EMAIL}\nGroup: Add to IT Germany`);
    expect(labels(first(h, LENA))).toEqual(['Not them']);
    expect(first(h, UMID).text).toBe('Confirmed. IT officer · Germany. Linear linked.\nLena adds you to the IT group');
    expect(await press(h, LENA, notice, 'Link Linear')).toBe('Already decided');
  });

  it('writes the notice again when a stop comes right after "Link Linear"', async () => {
    const { h } = await joined();
    await tick(h);
    expect(await h.rawStore.positionRequests.staleNotices()).toEqual([]);
    const linkLinear = h.app.inviteDesk.linkLinear.bind(h.app.inviteDesk);
    vi.spyOn(h.app.inviteDesk, 'linkLinear').mockImplementationOnce(async (...pressed) => {
      await linkLinear(...pressed);
      throw new Error('stopped');
    });
    await press(h, LENA, first(h, LENA), 'Link Linear');
    expect(await h.rawStore.positionRequests.staleNotices()).toMatchObject([{ recipient: LENA.id }]);
  });

  it('links Linear at once for the address the inviter typed', async () => {
    const { h } = await joined({ email: EMAIL });
    expect(await linkedTo(h)).toBe('DE_IT:u-umid');
    expect(labels(first(h, LENA))).toEqual(['Not them']);
  });

  it('ends the position and the link with "Not them", and takes address and buttons from the notice', async () => {
    const { h } = await joined({ email: EMAIL });
    expect(await press(h, LENA, first(h, LENA), 'Not them')).toBeUndefined();
    await tick(h);
    expect([await states(h), await linkedTo(h)]).toEqual([['ended it officer'], null]);
    expect([first(h, LENA).text, labels(first(h, LENA))]).toEqual(['Umid R\nJoined as IT officer · Germany\n\nTelegram: @umid_r\nStatus: Not them', []]);
  });

  it('writes the notice without address and buttons when its seven days end while it is written', async () => {
    const { h } = await joined({ email: EMAIL });
    later(h, 7 * DAY - 1);
    await tick(h);
    const [taken] = await h.rawStore.positionInvites.settling(h.now.value);
    await h.rawStore.positionRequests.drew(taken!.claimId!, LENA.id, null);
    // The end and the tidying come between the reading of the notice and the word that it was written.
    const drew = h.rawStore.positionRequests.drew.bind(h.rawStore.positionRequests);
    const during = vi.spyOn(h.rawStore.positionRequests, 'drew').mockImplementationOnce(async (...args) => {
      later(h, 1);
      await h.app.invites.tick();
      await drew(...args);
    });
    await h.app.positionService.tick();
    expect(during).toHaveBeenCalled();
    during.mockRestore();
    expect(first(h, LENA).text).toContain(EMAIL);
    await tick(h);
    expect([first(h, LENA).text.includes(EMAIL), labels(first(h, LENA))]).toEqual([false, []]);
  });

  it('writes the notice again without address and buttons when "Not them" comes while it is written', async () => {
    const { h } = await joined();
    const [claim] = await h.rawStore.positions.of(UMID.id);
    const invite = (await h.rawStore.positionInvites.byClaim(claim!.id))!;
    const { messageId } = first(h, LENA);
    let release: (() => void) | undefined;
    h.tg.onCall = (method) => (method === 'editMessageText' && release === undefined ? new Promise<void>((resolve) => (release = resolve)) : undefined);
    await h.rawStore.positionRequests.drew(claim!.id, LENA.id, null);

    const writing = h.app.positionService.tick();
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(await h.app.invites.press({ userId: LENA.id, messageId }, invite.id, 'notThem')).toBe('done');
    release!();
    await writing;
    await tick(h);

    expect([first(h, LENA).text.includes('Status: Not them'), first(h, LENA).text.includes(EMAIL), labels(first(h, LENA))]).toEqual([true, false, []]);
  });

  it('writes the first notice again without address and buttons when its seven days ended before it was noted', async () => {
    const started = await start();
    const { h } = started;
    const { code } = await invited(h, { email: EMAIL });
    const sent = h.rawStore.positionRequests.noticeSent.bind(h.rawStore.positionRequests);
    vi.spyOn(h.rawStore.positionRequests, 'noticeSent').mockImplementation(async (...args) => {
      if (args[1] === LENA.id) {
        later(h, 7 * DAY);
        await h.app.invites.tick();
      }
      await sent(...args);
    });
    await call(started, 'save', UMID, { invite: code, ...FORM });
    expect(h.tg.textsTo(LENA.id)[0]).toContain(EMAIL);
    await tick(h);
    expect([first(h, LENA).text.includes(EMAIL), labels(first(h, LENA))]).toEqual([false, []]);
  });

  it('writes a notice of unknown arrival again when its press is stopped half way', async () => {
    const started = await start();
    const { h } = started;
    const { code, id } = await invited(h);
    h.tg.failNext('sendMessage', 500, 'Internal Server Error', LENA.id);
    await call(started, 'save', UMID, { invite: code, ...FORM });
    await tick(h);
    expect(await h.rawStore.positionRequests.staleNotices()).toEqual([]);
    vi.spyOn(h.app.inviteDesk, 'notThem').mockRejectedValueOnce(new Error('stopped'));
    await expect(h.app.invites.press({ userId: LENA.id, messageId: 77 }, id, 'notThem')).rejects.toThrow('stopped');
    expect(await h.rawStore.positionRequests.staleNotices()).toMatchObject([{ recipient: LENA.id, messageId: 77 }]);
  });

  it('gives up a notice whose message is gone, also while Telegram does not say who is in the group', async () => {
    const started = await start();
    const { h } = started;
    const { code } = await invited(h);
    h.tg.silent.add(`${IT_GROUP}:${UMID.id}`);
    await call(started, 'save', UMID, { invite: code, ...FORM });
    await tick(h);
    expect(await h.rawStore.positionRequests.staleNotices()).toHaveLength(1);
    h.tg.markGone(LENA.id, h.tg.messagesTo(LENA.id)[0]!.messageId!);
    await tick(h);
    expect(await h.rawStore.positionRequests.staleNotices()).toEqual([]);
  });

  it('refuses a press of an inviter who lost the right', async () => {
    const { h } = await joined();
    h.tg.setStatus(GROUP_ID, LENA.id, 'left');
    expect(await press(h, LENA, first(h, LENA), 'Not them')).toBe('You can’t confirm this');
    expect(await states(h)).toEqual(['confirmed it officer']);
  });

  it('takes buttons and address from the notice after seven days', async () => {
    const { h } = await joined();
    later(h, 7 * DAY - 1);
    await tick(h);
    expect(labels(first(h, LENA))).toEqual(['Link Linear', 'Not them']);
    later(h, 1);
    await tick(h);
    expect([first(h, LENA).text.includes(EMAIL), labels(first(h, LENA))]).toEqual([false, []]);
    expect(await linkedTo(h)).toBeNull();
  });

  it('takes the linked address from the notice after seven days', async () => {
    const { h } = await joined({ email: EMAIL });
    await tick(h);
    expect(first(h, LENA).text).toContain(EMAIL);
    later(h, 7 * DAY);
    await tick(h);
    expect([first(h, LENA).text.includes(EMAIL), labels(first(h, LENA))]).toEqual([false, []]);
    expect(await linkedTo(h)).toBe('DE_IT:u-umid');
  });

  it('keeps the address of the notice out of chat memory when it is quoted or forwarded', async () => {
    const { h } = await joined();
    const notice = first(h, LENA);
    const shown = { message_id: notice.messageId, date: 1, chat: { id: LENA.id, type: 'private', first_name: 'Lena' }, from: BOT_INFO, text: notice.text };
    const forward = privateText(LENA, notice.text);
    Object.assign(forward.message!, { forward_origin: { type: 'user', sender_user: BOT_INFO, date: 1 } });
    await h.send(forward);
    const reply = groupText(LENA, GROUP_ID, 'who is this umid');
    Object.assign(reply.message!, { reply_to_message: { ...shown, forward_origin: { type: 'user', sender_user: BOT_INFO, date: 1 } } });
    await h.send(reply);
    await h.app.idle();
    const kept = await h.rawStore.searchChatMessages({ chatIds: [GROUP_ID, LENA.id], privateRows: 'all', terms: ['umid'], match: 'any', since: new Date(0), limit: 50, includeExecRows: true });
    expect(JSON.stringify(kept)).toContain('who is this umid');
    expect(JSON.stringify(kept)).not.toContain(EMAIL);
  });

  const STAYS = 'The Linear link of Umid Rahimov stays, please look.';
  /** "Not them" where another confirmed position stands on the entry, so that the link stays. */
  async function disownedWithLink(): Promise<Harness> {
    const { h } = await joined({ email: EMAIL });
    const other = await h.app.positionDesk.claim(UMID.id, { country: 'DE', team: 'operations', rank: 'member', title: null });
    if (other.outcome !== 'claimed') throw new Error(other.outcome);
    expect((await h.app.positionDesk.confirm(TIMUR.id, other.position.id)).outcome).toBe('confirmed');
    await press(h, LENA, first(h, LENA), 'Not them');
    return h;
  }

  it('tells the owner once of a link that stays', async () => {
    const h = await disownedWithLink();
    await tick(h);
    await tick(h);
    expect(h.tg.textsTo(OWNER.id)).toEqual([STAYS]);
    expect(await h.rawStore.positionInvites.owing()).toEqual([]);
  });

  it('tells the owner nothing a second time when a stop came before that was noted', async () => {
    const h = await disownedWithLink();
    vi.spyOn(h.rawStore.positionInvites, 'settled').mockRejectedValueOnce(new Error('stopped'));
    await tick(h);
    await tick(h);
    expect(h.tg.textsTo(OWNER.id)).toEqual([STAYS]);
    expect(await h.rawStore.positionInvites.owing()).toEqual([]);
  });

  it('tries again a word to the owner that did not arrive', async () => {
    const h = await disownedWithLink();
    h.tg.failNext('sendMessage', 400, 'Bad Request: chat not found', OWNER.id);
    await tick(h);
    await tick(h);
    const tried = h.tg.calls.filter(({ method, payload }) => method === 'sendMessage' && payload.chat_id === OWNER.id);
    expect(tried.map(({ failed }) => failed)).toEqual([true, false]);
    expect(await h.rawStore.positionInvites.owing()).toEqual([]);
  });
});
