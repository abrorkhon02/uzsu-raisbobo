import { describe, expect, it } from 'vitest';
import type { Started } from '../helpers/chatWeb';
import { text, tool, tools, type Call } from '../helpers/fakeModel';
import { createHarness, TG } from '../helpers/harness';
import { BOT_INFO, privateChat, privateText } from '../helpers/telegram';
import { AMINA, answered, ask, call, outcome, seed, start, TRIP } from '../helpers/webConversations';

// Which waiting card a new one replaces when the asker replied to it: the way the Mini App sends a change of a card, and
// a reply in Telegram.

interface Listed {
  id: string;
  messageId: number;
  kind: string;
  state: string;
  replaced?: true;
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
const created = (s: Started): string[] => s.h.linear.mutations.filter(({ method }) => method === 'createIssue').map(({ args }) => (args[0] as { title: string }).title);

describe('a card made on a reply to a waiting card', () => {
  it('takes its place when it holds every step that was not left out, and each task is made once', async () => {
    const s = await start();
    const old = await asked(s, 'banners, a DJ and menus please', [PARTY]);

    const now = await asked(s, 'Print menus: make it due 20 January\nLeave out: Book the DJ', [list(task('Print banners'), task('Print menus', { due_date: '2027-01-20' }))], replyTo(old));

    expect((await cardsOf(s))[0]).toEqual({ id: old.id, messageId: old.messageId, kind: 'linear_batch', state: 'changed', replaced: true });
    expect(await waiting(s)).toEqual([['Print banners', 'Print menus']]);
    const [, pressed] = outcome(await call(s, 'confirm', { cards: [old.id, now.id] }));
    expect(pressed).toEqual({ cards: [{ id: old.id, state: 'changed' }, { id: now.id, state: 'done' }] });
    expect(created(s)).toEqual(['Print banners', 'Print menus']);
  });

  it('takes its place whatever the words are while it writes all of it', async () => {
    const s = await start();
    const old = await asked(s, 'banners, a DJ and menus please', [PARTY]);

    await asked(s, 'also create a task for the cake', [list(task('Print banners'), task('Book the DJ'), task('Print menus'), task('Bake the cake'))], replyTo(old));

    expect(await waiting(s)).toEqual([['Print banners', 'Book the DJ', 'Print menus', 'Bake the cake']]);
  });

  it('takes its place under another title when it holds as many steps', async () => {
    const s = await start();
    const old = await asked(s, 'banners, a DJ and menus please', [PARTY]);

    await asked(s, 'Print menus: call it Order 40 cards\nLeave out: Book the DJ', [list(task('Print banners'), task('Order 40 cards'))], replyTo(old));

    expect(await waiting(s)).toEqual([['Print banners', 'Order 40 cards']]);
  });

  it('does not take the title of the changed step for the words of the person', async () => {
    const s = await start();
    const old = await asked(s, 'a banner and menus please', [list(task('New banner'), task('Print menus'))]);

    await asked(s, 'New banner: call it Order a flag', [list(task('Order a flag'), task('Print menus'))], replyTo(old));

    expect(await waiting(s)).toEqual([['Order a flag', 'Print menus']]);
  });

  it('does not take the title of a step left out for the words of the person', async () => {
    const s = await start();
    const old = await asked(s, 'a banner and menus please', [list(task('New banner'), task('Print menus'))]);

    await asked(s, 'Print menus: call it Order 40 cards\nLeave out: New banner', [one('Order 40 cards')], replyTo(old));

    expect(await waiting(s)).toEqual([['Order 40 cards']]);
  });

  it.each(['another one for the drinks', 'create one for the drinks'])('stands beside it when the words ask for more: %s', async (words) => {
    const s = await start();
    const old = await asked(s, 'menus please', [one('Print menus')]);

    await asked(s, words, [one('Order a drinks board')], replyTo(old));

    expect(await waiting(s)).toEqual([['Print menus'], ['Order a drinks board']]);
  });

  it('stands beside it when it holds fewer steps than are left', async () => {
    const s = await start();
    const old = await asked(s, 'banners, a DJ and menus please', [PARTY]);

    await asked(s, 'Print menus: call it Order 40 cards\nLeave out: Book the DJ', [one('Order 40 cards')], replyTo(old));

    expect(await waiting(s)).toEqual([['Print banners', 'Book the DJ', 'Print menus'], ['Order 40 cards']]);
  });

  it('stands beside it when it is of another kind', async () => {
    const s = await start();
    const old = await asked(s, 'menus please', [one('Print menus')]);

    await asked(s, 'move OPS-12 to the 30th', [{ name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-11-30' } }], replyTo(old));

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

    await asked(s, 'OPS-13 to done', [after], replyTo(old));

    expect(await kinds(s)).toEqual([[kind, 'waiting'], [kind, 'waiting']]);
  });

  it('takes the place of a change of the same task that sets another part', async () => {
    const s = await start();
    const old = await asked(s, 'OPS-12 to done', [state('OPS-12')]);

    await asked(s, 'the 30th is enough', [{ name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-11-30' } }], replyTo(old));

    expect(await kinds(s)).toEqual([['set_state', 'changed'], ['set_due_date', 'waiting']]);
  });

  it('stands beside it when the words ask for the same task in another team too', async () => {
    const s = await start();
    const old = await asked(s, 'menus please', [one('Print menus')]);

    await asked(s, 'also for Germany IT', [{ name: 'create_issue', input: { team: 'IT', title: 'Print menus' } }], replyTo(old));

    expect(await waiting(s)).toEqual([['Print menus'], ['Print menus']]);
  });

  it('takes its place when it holds the task for both teams', async () => {
    const s = await start();
    const old = await asked(s, 'menus please', [one('Print menus')]);

    await asked(s, 'also for Germany IT', [list(task('Print menus'), task('Print menus', { team: 'IT' }))], replyTo(old));

    expect(await waiting(s)).toEqual([['Print menus', 'Print menus']]);
  });

  it('takes its place when the words only name another team for the task', async () => {
    const s = await start();
    const old = await asked(s, 'menus please', [one('Print menus')]);

    await asked(s, 'the new team, Germany IT', [{ name: 'create_issue', input: { team: 'IT', title: 'Print menus' } }], replyTo(old));

    expect(await waiting(s)).toEqual([['Print menus']]);
  });

  it('stands beside it when the message only names steps to leave out and another step is missing too', async () => {
    const s = await start();
    const old = await asked(s, 'banners, a DJ and menus please', [PARTY]);

    await asked(s, 'Leave out: Book the DJ', [list(task('Print banners'), task('Order 40 cards'))], replyTo(old));

    expect(await waiting(s)).toEqual([['Print banners', 'Book the DJ', 'Print menus'], ['Print banners', 'Order 40 cards']]);
  });

  it('stands beside a list of two tasks with one title when it holds that title once', async () => {
    const s = await start();
    const old = await asked(s, 'water for both halls', [list(task('Buy water'), task('Buy water', { due_date: '2026-11-30' }))]);

    await asked(s, 'Buy water: make it 40 bottles', [one('Buy water')], replyTo(old));

    expect(await waiting(s)).toEqual([['Buy water', 'Buy water'], ['Buy water']]);
  });

  it('takes the place of such a list when one of the two was left out', async () => {
    const s = await start();
    const old = await asked(s, 'water for both halls', [list(task('Buy water'), task('Buy water', { due_date: '2026-11-30' }))]);

    await asked(s, 'Buy water: make it 40 bottles\nLeave out: Buy water', [one('Buy water')], replyTo(old));

    expect(await waiting(s)).toEqual([['Buy water']]);
  });

  it('leaves every other waiting card alone', async () => {
    const s = await start();
    await asked(s, 'a hall please', [one('Rent the hall')]);
    const old = await asked(s, 'menus please', [one('Print menus')]);
    await asked(s, 'and a cake', [one('Bake the cake')]);

    await asked(s, 'make it 40 cards', [one('Order 40 cards')], replyTo(old));

    expect(await waiting(s)).toEqual([['Rent the hall'], ['Bake the cake'], ['Order 40 cards']]);
  });

  it('stands beside it when the same words are no reply', async () => {
    const s = await start();
    await asked(s, 'menus please', [one('Print menus')]);

    await asked(s, 'make it 40 cards', [one('Order 40 cards')]);

    expect(await waiting(s)).toEqual([['Print menus'], ['Order 40 cards']]);
  });

  it('takes its place in a separate conversation too', async () => {
    const s = await start();
    await seed(s.h);
    const old = await asked(s, 'menus please', [one('Print menus')], { conversation: TRIP });

    await asked(s, 'make it 40 cards', [one('Order 40 cards')], { conversation: TRIP, ...replyTo(old) });

    expect(await waiting(s, { conversation: TRIP })).toEqual([['Order 40 cards']]);
  });

  it('takes its place on a reply in Telegram', async () => {
    const h = await createHarness();
    h.model.script(tool('create_issue', { team: 'OPS', title: 'Print menus' }), text(''));
    await h.send(privateText(TG.amina, 'menus please'));
    const old = h.tg.cardsIn(AMINA).at(-1)!;
    h.model.script(tool('create_issue', { team: 'OPS', title: 'Order 40 cards' }), text(''));

    await h.send(privateText(TG.amina, 'make it 40 cards', { reply_to_message: { message_id: old.messageId, date: 0, chat: privateChat(TG.amina), from: BOT_INFO, text: 'Print menus' } }));

    expect(h.tg.cardsIn(AMINA).map((card) => [card.text.split('\n')[0], card.buttons.length])).toEqual([
      ['Replaced by the card below.', 0],
      ['Create issue in Operations', 2],
    ]);
  });
});
