import { describe, expect, it } from 'vitest';
import { correctedCards } from '../../src/services/corrections';
import type { ActionPayload } from '../../src/tools/actions';
import type { Started } from '../helpers/chatWeb';
import { text, tool, tools, type Call } from '../helpers/fakeModel';
import { createHarness, TG } from '../helpers/harness';
import { BOT_INFO, privateChat, privateText } from '../helpers/telegram';
import { AMINA, answered, ask, call, heard, outcome, seed, speak, start, TRIP, uploaded } from '../helpers/webConversations';

// Which waiting card a new one replaces when the asker changes that card, which the Mini App names, and that a plain reply
// to a card is no change of it.

interface Listed {
  id: string;
  messageId: number;
  kind: string;
  state: string;
  replaced?: true;
  replacedBy?: string;
  items?: { title: string }[];
}
interface Task {
  title: string;
  due_date?: string;
  team?: string;
}

const task = (title: string, extra: Partial<Task> = {}): Task => ({ title, ...extra });
const one = (title: string): Call => ({ name: 'create_issue', input: { team: 'OPS', title } });
const list = (...tasks: Task[]): Call => ({ name: 'linear_batch', input: { steps: tasks.map((each) => ({ action: 'create', team: 'OPS', ...each })) } });
const PARTY = list(task('Print banners'), task('Book the DJ'), task('Print menus'));

const cardsOf = async (s: Started, conversation: object = {}): Promise<Listed[]> => (outcome(await call(s, 'changes', conversation))[1] as { cards?: Listed[] }).cards ?? [];
/** The titles of every card that waits for a yes, oldest first. */
const waiting = async (s: Started, conversation: object = {}): Promise<string[][]> => (await cardsOf(s, conversation)).filter(({ state }) => state === 'waiting').map(({ items }) => items!.map(({ title }) => title));

let sends = 0;
/** One question of Amina's in the web chat that is answered with these cards; the last of the cards then listed. */
async function asked(s: Started, words: string, cards: Call[], body: object = {}): Promise<Listed> {
  s.h.model.script(tools(...cards), text('The card is ready.'));
  sends += 1;
  answered(await ask(s, words, { clientId: `client-r${String(sends).padStart(4, '0')}`, ...body }));
  return (await cardsOf(s, 'conversation' in body ? { conversation: body.conversation } : {})).at(-1)!;
}
const replyTo = ({ messageId }: Listed): object => ({ reply: { messageId } });
/** What the page sends with words from the field of a card. */
const changeOf = (card: Listed): object => ({ change: card.id, ...replyTo(card) });
const created = (s: Started): string[] => s.h.linear.mutations.filter(({ method }) => method === 'createIssue').map(({ args }) => (args[0] as { title: string }).title);

describe('a card made on a change of a waiting card', () => {
  it('takes its place when it holds every step that was not left out, and each task is made once', async () => {
    const s = await start();
    const old = await asked(s, 'banners, a DJ and menus please', [PARTY]);

    const now = await asked(s, 'Print menus: make it due 20 January\nLeave out: Book the DJ', [list(task('Print banners'), task('Print menus', { due_date: '2027-01-20' }))], changeOf(old));

    expect((await cardsOf(s))[0]).toEqual({ id: old.id, messageId: old.messageId, kind: 'linear_batch', state: 'changed', replaced: true, replacedBy: now.id });
    expect(await waiting(s)).toEqual([['Print banners', 'Print menus']]);
    const [, pressed] = outcome(await call(s, 'confirm', { cards: [old.id, now.id] }));
    expect(pressed).toEqual({ cards: [{ id: old.id, state: 'changed' }, { id: now.id, state: 'done' }] });
    expect(created(s)).toEqual(['Print banners', 'Print menus']);
  });

  it('takes its place whatever the words are while it writes all of it', async () => {
    const s = await start();
    const old = await asked(s, 'banners, a DJ and menus please', [PARTY]);

    await asked(s, 'also create a task for the cake', [list(task('Print banners'), task('Book the DJ'), task('Print menus'), task('Bake the cake'))], changeOf(old));

    expect(await waiting(s)).toEqual([['Print banners', 'Book the DJ', 'Print menus', 'Bake the cake']]);
  });

  it('takes its place under another title when it holds as many steps', async () => {
    const s = await start();
    const old = await asked(s, 'banners, a DJ and menus please', [PARTY]);

    await asked(s, 'Print menus: call it Order 40 cards\nLeave out: Book the DJ', [list(task('Print banners'), task('Order 40 cards'))], changeOf(old));

    expect(await waiting(s)).toEqual([['Print banners', 'Order 40 cards']]);
  });

  it('does not take the title of the changed step for the words of the person', async () => {
    const s = await start();
    const old = await asked(s, 'a banner and menus please', [list(task('New banner'), task('Print menus'))]);

    await asked(s, 'New banner: call it Order a flag', [list(task('Order a flag'), task('Print menus'))], changeOf(old));

    expect(await waiting(s)).toEqual([['Order a flag', 'Print menus']]);
  });

  it('does not take the title of a step left out for the words of the person', async () => {
    const s = await start();
    const old = await asked(s, 'a banner and menus please', [list(task('New banner'), task('Print menus'))]);

    await asked(s, 'Print menus: call it Order 40 cards\nLeave out: New banner', [one('Order 40 cards')], changeOf(old));

    expect(await waiting(s)).toEqual([['Order 40 cards']]);
  });

  it.each(['another one for the drinks', 'create one for the drinks'])('stands beside it when the words ask for more: %s', async (words) => {
    const s = await start();
    const old = await asked(s, 'menus please', [one('Print menus')]);

    await asked(s, words, [one('Order a drinks board')], changeOf(old));

    expect(await waiting(s)).toEqual([['Print menus'], ['Order a drinks board']]);
  });

  it('stands beside it when it holds fewer steps than are left', async () => {
    const s = await start();
    const old = await asked(s, 'banners, a DJ and menus please', [PARTY]);

    await asked(s, 'Print menus: call it Order 40 cards\nLeave out: Book the DJ', [one('Order 40 cards')], changeOf(old));

    expect(await waiting(s)).toEqual([['Print banners', 'Book the DJ', 'Print menus'], ['Order 40 cards']]);
  });

  it('stands beside it when it is of another kind', async () => {
    const s = await start();
    const old = await asked(s, 'menus please', [one('Print menus')]);

    await asked(s, 'move OPS-12 to the 30th', [{ name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-11-30' } }], changeOf(old));

    expect((await cardsOf(s)).map(({ kind, state }) => [kind, state])).toEqual([['create_issue', 'waiting'], ['set_due_date', 'waiting']]);
  });

  const state = (identifier: string): Call => ({ name: 'set_state', input: { identifier, state: 'done' } });
  const comment = (identifier: string, words: string): Call => ({ name: 'add_comment', input: { identifier, text: words } });
  const kinds = async (s: Started): Promise<[string, string][]> => (await cardsOf(s)).map(({ kind, state: at }) => [kind, at]);

  it.each([
    ['a change', state('OPS-12'), state('OPS-13'), 'set_state'],
    ['a comment', comment('OPS-12', 'The hall is booked.'), comment('OPS-13', 'The tea is here.'), 'add_comment'],
  ])('stands beside %s of one task when it is for another task', async (_name, before, after, kind) => {
    const s = await start();
    const old = await asked(s, 'OPS-12 please', [before]);

    await asked(s, 'OPS-13 to done', [after], changeOf(old));

    expect(await kinds(s)).toEqual([[kind, 'waiting'], [kind, 'waiting']]);
  });

  it('takes the place of a change of the same task that sets another part', async () => {
    const s = await start();
    const old = await asked(s, 'OPS-12 to done', [state('OPS-12')]);

    await asked(s, 'the 30th is enough', [{ name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-11-30' } }], changeOf(old));

    expect(await kinds(s)).toEqual([['set_state', 'changed'], ['set_due_date', 'waiting']]);
  });

  it('stands beside it when the words ask for the same task in another team too', async () => {
    const s = await start();
    const old = await asked(s, 'menus please', [one('Print menus')]);

    await asked(s, 'also for Germany IT', [{ name: 'create_issue', input: { team: 'IT', title: 'Print menus' } }], changeOf(old));

    expect(await waiting(s)).toEqual([['Print menus'], ['Print menus']]);
  });

  it('takes its place when it holds the task for both teams', async () => {
    const s = await start();
    const old = await asked(s, 'menus please', [one('Print menus')]);

    await asked(s, 'also for Germany IT', [list(task('Print menus'), task('Print menus', { team: 'IT' }))], changeOf(old));

    expect(await waiting(s)).toEqual([['Print menus', 'Print menus']]);
  });

  it('takes its place when the words only name another team for the task', async () => {
    const s = await start();
    const old = await asked(s, 'menus please', [one('Print menus')]);

    await asked(s, 'the new team, Germany IT', [{ name: 'create_issue', input: { team: 'IT', title: 'Print menus' } }], changeOf(old));

    expect(await waiting(s)).toEqual([['Print menus']]);
  });

  it('stands beside it when the message only names steps to leave out and another step is missing too', async () => {
    const s = await start();
    const old = await asked(s, 'banners, a DJ and menus please', [PARTY]);

    await asked(s, 'Leave out: Book the DJ', [list(task('Print banners'), task('Order 40 cards'))], changeOf(old));

    expect(await waiting(s)).toEqual([['Print banners', 'Book the DJ', 'Print menus'], ['Print banners', 'Order 40 cards']]);
  });

  it('stands beside a list of two tasks with one title when it holds that title once', async () => {
    const s = await start();
    const old = await asked(s, 'water for both halls', [list(task('Buy water'), task('Buy water', { due_date: '2026-11-30' }))]);

    await asked(s, 'Buy water: make it 40 bottles', [one('Buy water')], changeOf(old));

    expect(await waiting(s)).toEqual([['Buy water', 'Buy water'], ['Buy water']]);
  });

  it('takes the place of such a list when one of the two was left out', async () => {
    const s = await start();
    const old = await asked(s, 'water for both halls', [list(task('Buy water'), task('Buy water', { due_date: '2026-11-30' }))]);

    await asked(s, 'Buy water: make it 40 bottles\nLeave out: Buy water', [one('Buy water')], changeOf(old));

    expect(await waiting(s)).toEqual([['Buy water']]);
  });

  it('leaves every other waiting card alone', async () => {
    const s = await start();
    await asked(s, 'a hall please', [one('Rent the hall')]);
    const old = await asked(s, 'menus please', [one('Print menus')]);
    await asked(s, 'and a cake', [one('Bake the cake')]);

    await asked(s, 'make it 40 cards', [one('Order 40 cards')], changeOf(old));

    expect(await waiting(s)).toEqual([['Rent the hall'], ['Bake the cake'], ['Order 40 cards']]);
  });

  it.each([
    'add a task for the drinks',
    'and drinks please',
    'füge die Getränke hinzu',
    'und die Getränke bitte',
    'добавь напитки',
    'и напитки, пожалуйста',
    'ichimliklarni qo‘shing',
    'va ichimliklar',
  ])('stands beside it when the words join one more thing: %s', async (words) => {
    const s = await start();
    const old = await asked(s, 'menus please', [one('Print menus')]);

    await asked(s, words, [one('Order drinks')], changeOf(old));

    expect(await waiting(s)).toEqual([['Print menus'], ['Order drinks']]);
  });

  // An invite is proposed from a message typed in Telegram only, so no message of the web chat makes the second card: the rule is asked itself.
  const invite = (email: string, teamId: string): ActionPayload =>
    ({ kind: 'linear_invite', askerName: 'Amina', workspace: 'ops', email, teamId, teamName: teamId, projectId: null }) as unknown as ActionPayload;
  it.each([
    ['another place for the same address', invite('new@example.org', 'team-it'), ['old']],
    ['another address for the same place', invite('newer@example.org', 'team-ops'), ['old']],
    ['another address and another place', invite('newer@example.org', 'team-it'), []],
  ])('is told from another request by who is invited and where: %s', (_what, next, taken) => {
    const old = { id: 'old', messageId: 5, payload: invite('new@example.org', 'team-ops'), questionId: 4, postedAt: new Date(0), origins: { rank: 'exec' as const } };

    expect(correctedCards([old], next, 6, 'wrong one, fix it', { cardId: 'old', titles: ['new@example.org'] }).map(({ id }) => id)).toEqual(taken);
  });

  it('is the only one of its turn to take the place, and a second one just comes', async () => {
    const s = await start();
    const person = (name: string): Call => ({ name: 'update_person', input: { name, country: 'DE', team: 'Events', role: 'Lampkeeper' } });
    const old = await asked(s, 'put Timur Aliev in the register', [person('Timur Aliev')]);

    await asked(s, 'his name is Temur', [person('Temur Aliev'), person('Tamara Alieva')], changeOf(old));

    const cards = await cardsOf(s);
    expect(cards.map(({ state: at }) => at)).toEqual(['changed', 'waiting', 'waiting']);
    expect(cards[0]!.replacedBy).toBe(cards[1]!.id);
    expect(await waiting(s)).toEqual([['Temur Aliev'], ['Tamara Alieva']]);
  });

  it('takes the place of the newest version when the change names an older one', async () => {
    const s = await start();
    const first = await asked(s, 'banners, a DJ and menus please', [PARTY]);
    const second = await asked(s, 'Print menus: make it due 20 January', [list(task('Print banners'), task('Book the DJ'), task('Print menus', { due_date: '2027-01-20' }))], changeOf(first));

    const third = await asked(s, 'Book the DJ: make it due 10 January', [list(task('Print banners'), task('Book the DJ', { due_date: '2027-01-10' }), task('Print menus', { due_date: '2027-01-20' }))], changeOf(first));

    expect((await cardsOf(s)).map(({ id, state, replacedBy }) => [id, state, replacedBy])).toEqual([
      [first.id, 'changed', second.id],
      [second.id, 'changed', third.id],
      [third.id, 'waiting', undefined],
    ]);
    await call(s, 'confirm', { cards: [first.id, second.id, third.id] });
    expect(created(s)).toEqual(['Print banners', 'Book the DJ', 'Print menus']);
  });

  it('changes the version that a change sent just before it, and still on its way, makes', async () => {
    const s = await start();
    const first = await asked(s, 'menus please', [one('Print menus')]);
    s.h.model.script(tools(one('Order 40 cards')), text('Ready.'), tools(one('Order 60 cards')), text('Ready.'));

    await Promise.all([
      ask(s, 'make it 40 cards', { clientId: 'client-q0001', ...changeOf(first) }),
      ask(s, 'make it 60 cards', { clientId: 'client-q0002', ...changeOf(first) }),
    ]);

    expect(await waiting(s)).toEqual([['Order 60 cards']]);
  });

  it('stands beside it when the same words are a plain reply', async () => {
    const s = await start();
    const old = await asked(s, 'menus please', [one('Print menus')]);

    await asked(s, 'make it 40 cards', [one('Order 40 cards')], replyTo(old));

    expect(await waiting(s)).toEqual([['Print menus'], ['Order 40 cards']]);
  });

  it('takes its place in a separate conversation too', async () => {
    const s = await start();
    await seed(s.h);
    const old = await asked(s, 'menus please', [one('Print menus')], { conversation: TRIP });

    await asked(s, 'make it 40 cards', [one('Order 40 cards')], { conversation: TRIP, ...changeOf(old) });

    expect(await waiting(s, { conversation: TRIP })).toEqual([['Order 40 cards']]);
  });

  it('stands beside it on a reply in Telegram', async () => {
    const h = await createHarness();
    h.model.script(tool('create_issue', { team: 'OPS', title: 'Print menus' }), text(''));
    await h.send(privateText(TG.amina, 'menus please'));
    const old = h.tg.cardsIn(AMINA).at(-1)!;
    h.model.script(tool('create_issue', { team: 'OPS', title: 'Order 40 cards' }), text(''));

    await h.send(privateText(TG.amina, 'make it 40 cards', { reply_to_message: { message_id: old.messageId, date: 0, chat: privateChat(TG.amina), from: BOT_INFO, text: 'Print menus' } }));

    expect(h.tg.cardsIn(AMINA).map((card) => [card.text.split('\n')[0], card.buttons.length])).toEqual([
      ['Create issue in Operations', 2],
      ['Create issue in Operations', 2],
    ]);
  });
});

describe('the message that changes a card', () => {
  const words = (s: Started): string => JSON.stringify(s.h.model.requests.at(-1)!.messages);

  it('carries the card to the model, whatever its words are', async () => {
    const s = await start();
    const old = await asked(s, 'menus please', [one('Print menus')]);
    await asked(s, 'a hall please', [one('Rent the hall')]);
    s.h.model.script(text('Done.'));

    answered(await ask(s, '40 cards', { clientId: 'client-m0001', ...changeOf(old) }));

    expect(/This message changes a waiting card[^]*<card>[^]*<\/card>/.exec(words(s))![0]).toContain('Print menus');
    expect(/This message changes a waiting card[^]*<card>([^]*)<\/card>/.exec(words(s))![1]).not.toContain('Rent the hall');
  });

  /** The message is answered as any other, and its card stands beside every other one. */
  const ordinary = async (s: Started, change: string): Promise<void> => {
    s.h.model.script(tools(one('Order 40 cards')), text('Ready.'));
    answered(await ask(s, 'make it 40 cards', { clientId: 'client-o0001', change }));
    expect(words(s)).not.toContain('This message changes a waiting card');
  };

  it('is an ordinary question when the card was cancelled', async () => {
    const s = await start();
    const old = await asked(s, 'menus please', [one('Print menus')]);
    await call(s, 'confirm', { skip: [old.id] });

    await ordinary(s, old.id);
  });

  it('is an ordinary question when no card has that id', async () => {
    const s = await start();
    await asked(s, 'menus please', [one('Print menus')]);

    await ordinary(s, '99999999-9999-4999-8999-999999999999');

    expect(await waiting(s)).toEqual([['Print menus'], ['Order 40 cards']]);
  });

  const ID = '99999999-9999-4999-8999-999999999999';
  it.each([
    ['a quote', { change: ID, reply: { messageId: 5, quote: 'Print menus' } }],
    ['an id that is none', { change: 'menus' }],
    ['no text id', { change: 7 }],
  ])('is refused with %s', async (_what, body) => {
    const s = await start();

    expect((await ask(s, 'make it 40 cards', body)).status).toBe(400);
    expect(s.h.model.requests).toEqual([]);
  });

  it('is refused with a file', async () => {
    const s = await start();
    const file = await uploaded(s, 'the plan');

    expect((await ask(s, 'make it 40 cards', { change: ID, files: [file] })).status).toBe(400);
  });

  it('is refused with a recording', async () => {
    const s = await start(heard('make it 40 cards'));
    await speak(s);

    expect((await call(s, 'send', { voice: true, clientId: 'client-0001', change: ID })).status).toBe(400);
  });

  it('is another request when the same send names another card, or none', async () => {
    const s = await start();
    const old = await asked(s, 'menus please', [one('Print menus')]);
    s.h.model.script(text('Ready.'));
    const body = { clientId: 'client-t0001', change: old.id };
    answered(await ask(s, 'make it 40 cards', body));

    expect((await ask(s, 'make it 40 cards', { ...body, change: ID })).status).toBe(400);
    expect((await ask(s, 'make it 40 cards', { clientId: body.clientId })).status).toBe(400);
    expect((await ask(s, 'make it 40 cards', body)).status).toBe(200);
  });
});
