import { expect, describe, it } from 'vitest';
import type { PendingKind } from '../../src/store/types';
import type { Started } from '../helpers/chatWeb';
import { text, tool, type Call } from '../helpers/fakeModel';
import { MINUTE } from '../helpers/harness';
import { AMINA, answered, ask, call, exchange, MAIN_ROW, MEMBERS, outcome, start } from '../helpers/webConversations';

// What the Mini App is told of a waiting card as data: one item per action.

interface Listed {
  id: string;
  messageId: number;
  title: string;
  lines: string[];
  notIncluded?: string;
  items: unknown[];
}

const cardsOf = async (s: Started): Promise<Listed[]> => (outcome(await call(s, 'changes', {}))[1] as { cards: Listed[] }).cards;

/** The one card Amina gets for this call in the web chat. */
async function proposed(s: Started, wanted: Call): Promise<Listed> {
  s.h.model.script(tool(wanted.name, wanted.input), text('The card is ready.'));
  answered(await ask(s, 'please prepare this', { clientId: 'client-0001' }));
  const cards = await cardsOf(s);
  expect(cards).toHaveLength(1);
  return cards[0]!;
}

/** A waiting card with this payload, as it is stored. */
async function listed(payload: { kind: PendingKind } & Record<string, unknown>): Promise<Listed> {
  const s = await start();
  await exchange(s.h, null, MAIN_ROW, 'card', AMINA, { card: true });
  const id = '99999999-9999-4999-8999-000000000001';
  await s.h.rawStore.createPending({ id, telegramUserId: AMINA, chatId: AMINA, kind: payload.kind, payload, createdAt: s.h.now.value, expiresAt: new Date(s.h.now.value.getTime() + 10 * MINUTE) });
  await s.h.rawStore.setCardMessage(id, MAIN_ROW + 1);
  const cards = await cardsOf(s);
  expect(cards).toHaveLength(1);
  return cards[0]!;
}

const itemsOf = async (payload: Parameters<typeof listed>[0]): Promise<unknown[]> => (await listed(payload)).items;

const ASKER = { askerName: 'Amina' };
const ISSUE = { issueId: 'issue-OPS-12', identifier: 'OPS-12', title: 'Book the hall' };
const TARGET = { workspace: 'DE', targetId: 'page-de', targetTitle: 'Spring event', targetUrl: 'https://www.notion.so/page-de' };
const INVITE = { kind: 'linear_invite' as const, ...ASKER, email: 'newcomer@example.test', userId: null, personLabel: 'newcomer@example.test', workspace: 'DE', teamId: 'team-ops', teamName: 'Operations', projectId: null, projectName: null, role: 'member' };
const MEETING = { title: 'Planning', startAt: '2026-11-09T09:00:00.000Z', durationMin: 60 };

describe('what is not on a waiting list card', () => {
  it('is told beside its items, without an address and with its link not to be opened', async () => {
    const steps = ['Tea', 'Hall'].map((title) => ({ action: 'create', team: 'OPS', title, no_due_date: true }));

    const card = await proposed(await start(), { name: 'linear_batch', input: { steps, not_included: 'the invite of guest@example.test, see https://a.bc' } });

    expect(card.notIncluded).toBe('the invite of [redacted email] see https[:]//a[.]bc');
    expect(card.lines.at(-1)).toBe('Not included: the invite of [redacted email] see https[:]//a[.]bc');
    expect(card.items).toHaveLength(2);
  });
});

describe('the items of a waiting card', () => {
  it('are one per step of a list of Linear changes, in the order of the steps, with the old values of a change', async () => {
    const s = await start();
    const steps = [
      { action: 'create', team: 'OPS', title: 'Order the tea', description: 'Green and black.', assignee: 'Bek', due_date: '2026-12-04', priority: 'high' },
      { action: 'update', identifier: 'OPS-12', due_date: '2026-11-30', state: 'done', person: 'Bek' },
      { action: 'comment', identifier: 'OPS-14', text: 'The kites are packed.' },
    ];

    const card = await proposed(s, { name: 'linear_batch', input: { steps } });

    expect(card.items).toEqual([
      { what: 'New task in Linear', title: 'Order the tea', text: 'Green and black.', facts: [{ label: 'Team', value: 'Operations' }, { label: 'Assignee', value: 'Bek' }, { label: 'Due', value: '4 Dec' }, { label: 'Column', value: 'Todo' }, { label: 'Priority', value: 'High' }] },
      {
        what: 'Change a task in Linear',
        title: 'Book the hall for the winter meetup',
        facts: [{ label: 'Task', value: 'OPS-12' }, { label: 'Status', value: 'Done', before: 'Todo' }, { label: 'Due', value: '30 Nov', before: '20 Nov' }, { label: 'Assignee', value: 'Bek', before: 'Amina' }],
      },
      { what: 'Comment in Linear', title: 'Archive old photos', text: 'The kites are packed.', facts: [{ label: 'Task', value: 'OPS-14' }] },
    ]);
    const shown = s.h.tg.message(AMINA, card.messageId).text;
    expect(shown).toContain('2. Change OPS-12 Book the hall for the winter meetup\nMove to Done (was Todo) · Move due date to 30 Nov (was 20 Nov) · Assign to Bek (was Amina)');
  });

  it('are one for a task for several people, with its title once and all their names', async () => {
    const steps = ['Amina', 'Bek'].map((assignee) => ({ action: 'create', team: 'OPS', title: 'Prepare the hall', assignee, due_date: '2026-12-04' }));

    const card = await proposed(await start(), { name: 'linear_batch', input: { steps } });

    expect(card.items).toEqual([{ what: 'New task in Linear', title: 'Prepare the hall', facts: [{ label: 'People', value: 'Amina, Bek' }, { label: 'Due', value: 'Fri 4 Dec' }, { label: 'Team', value: 'Operations' }] }]);
  });

  it.each([
    ['set_due_date', { identifier: 'OPS-12', due_date: null }, { label: 'Due', value: 'None', before: '20 Nov' }],
    ['set_state', { identifier: 'OPS-12', state: 'done' }, { label: 'Status', value: 'Done', before: 'Todo' }],
    ['assign', { identifier: 'OPS-12', person: 'nobody' }, { label: 'Assignee', value: 'None', before: 'Amina' }],
  ])('show the old and the new value of %s', async (name, input, change) => {
    const s = await start();

    const card = await proposed(s, { name, input });

    expect(card.items).toEqual([{ what: 'Change a task in Linear', title: 'Book the hall for the winter meetup', facts: [{ label: 'Task', value: 'OPS-12' }, change] }]);
  });

  it('have the old values from when the card was proposed, not from Linear now', async () => {
    const s = await start();
    await proposed(s, { name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-11-30' } });
    await s.h.linear.updateIssue('issue-OPS-12', { dueDate: '2026-11-25' });

    expect((await cardsOf(s))[0]!.items).toMatchObject([{ facts: [{ label: 'Task' }, { label: 'Due', value: '30 Nov', before: '20 Nov' }] }]);
  });

  it.each<[string, { kind: PendingKind } & Record<string, unknown>, object]>([
    ['a due date change stored before old values were kept', { kind: 'set_due_date', ...ASKER, ...ISSUE, dueDate: '2026-11-30' }, { what: 'Change a task in Linear', title: 'Book the hall', facts: [{ label: 'Task', value: 'OPS-12' }, { label: 'Due', value: '30 Nov' }] }],
    [
      'a new title, labels and a priority',
      { kind: 'update_issue', ...ASKER, ...ISSUE, newTitle: 'Book the big hall', addedLabelIds: ['a'], addedLabelNames: ['Venue'], removedLabelIds: ['b'], removedLabelNames: ['Idea'], priority: 2, priorityBefore: 3 },
      {
        what: 'Change a task in Linear',
        title: 'Book the hall',
        facts: [{ label: 'Task', value: 'OPS-12' }, { label: 'Title', value: 'Book the big hall', before: 'Book the hall' }, { label: 'Add labels', value: 'Venue' }, { label: 'Remove labels', value: 'Idea' }, { label: 'Priority', value: 'High', before: 'Medium' }],
      },
    ],
    [
      'a change of a task with an address in its title, without the address',
      { kind: 'update_issue', ...ASKER, ...ISSUE, title: 'Ask bek@example.test', newTitle: 'Ask Bek' },
      { what: 'Change a task in Linear', title: 'Ask [redacted email]', facts: [{ label: 'Task', value: 'OPS-12' }, { label: 'Title', value: 'Ask Bek', before: 'Ask [redacted email]' }] },
    ],
    [
      'a comment on a task with an address in its title, without the address',
      { kind: 'add_comment', ...ASKER, ...ISSUE, title: 'Ask bek@example.test', body: 'Done.' },
      { what: 'Comment in Linear', title: 'Ask [redacted email]', text: 'Done.', facts: [{ label: 'Task', value: 'OPS-12' }] },
    ],
    ['a new task with nothing but its title', { kind: 'create_issue', ...ASKER, teamId: 'team-ops', teamName: 'Operations', title: 'Buy kites', description: null, assigneeId: null, assigneeName: null, dueDate: null }, { what: 'New task in Linear', title: 'Buy kites', facts: [{ label: 'Team', value: 'Operations' }] }],
    [
      'an invite, with its address',
      INVITE,
      { what: 'Invite to Linear', title: 'newcomer@example.test', act: 'invite', facts: [{ label: 'Workspace', value: 'DE' }, { label: 'Team', value: 'Operations' }, { label: 'Role', value: 'member' }] },
    ],
    [
      'a message to forget, without its text',
      { kind: 'forget_message', ...ASKER, chatId: AMINA, messageId: 5, chatTitle: null, senderName: 'Bek', sentAt: '2026-11-07T09:00:00.000Z' },
      { what: 'Forget a stored message', title: expect.stringMatching(/^From .*7 Nov/) as string, facts: [{ label: 'Sent by', value: 'Bek' }] },
    ],
    [
      'a register change',
      { kind: 'update_person', ...ASKER, personId: 'p1', personName: 'Bek', changes: [{ field: 'team', before: null, after: 'IT' }] },
      { what: 'Change in the people register', title: 'Bek', facts: [{ label: 'Team', value: 'IT', before: '(empty)' }] },
    ],
    ['a Notion text', { kind: 'notion_append', ...ASKER, ...TARGET, text: 'Bring kites.' }, { what: 'Add to a Notion page', title: 'Spring event', text: 'Bring kites.', facts: [{ label: 'Workspace', value: 'DE' }] }],
    [
      'a Notion removal',
      { kind: 'notion_remove_text', ...ASKER, ...TARGET, blocks: [{ id: 'b-1', type: 'paragraph', text: 'Bring kites.', parent: null, below: false }, { id: 'b-2', type: 'to_do', text: 'Ask bek@example.test', parent: null, below: false }] },
      { what: 'Remove from a Notion page', title: 'Spring event', text: 'Bring kites.\nAsk [redacted email]', facts: [{ label: 'Workspace', value: 'DE' }] },
    ],
    [
      'a Notion text change',
      { kind: 'notion_change_text', ...ASKER, ...TARGET, block: { id: 'b-1', type: 'paragraph', text: 'Bring kites.', parent: null, below: false }, old: 'kites', new: 'boats', after: 'Bring boats.' },
      { what: 'Change text on a Notion page', title: 'Spring event', text: 'Before: Bring kites.\nAfter: Bring boats.', facts: [{ label: 'Workspace', value: 'DE' }] },
    ],
    [
      'a Notion property',
      { kind: 'notion_update_property', ...ASKER, ...TARGET, property: 'Status', propertyType: 'status', value: 'Done', before: 'Open', after: 'Done' },
      { what: 'Change a Notion page property', title: 'Spring event', facts: [{ label: 'Workspace', value: 'DE' }, { label: 'Status', value: 'Done', before: 'Open' }] },
    ],
    [
      'a poll',
      { kind: 'create_poll', ...ASKER, question: 'Kites or boats?', options: ['Kites', 'Boats'], anonymous: false, multiple: true },
      { what: 'Post a poll', title: 'Kites or boats?', facts: [{ label: 'Option 1', value: 'Kites' }, { label: 'Option 2', value: 'Boats' }, { label: 'Answers', value: 'Several allowed' }] },
    ],
  ])('show %s', async (_, payload, item) => {
    expect(await itemsOf(payload)).toEqual([item]);
  });

  it('keep every link in a text that is not trusted from being one', async () => {
    const [item] = await itemsOf({ kind: 'add_comment', ...ASKER, ...ISSUE, body: 'See https://evil.example/login now' });

    expect(JSON.stringify(item)).not.toContain('https://evil.example');
  });

  it('mark the steps left out of a card that runs', async () => {
    const s = await start();
    const steps = ['OPS-12', 'OPS-13'].map((identifier) => ({ action: 'update', identifier, due_date: '2026-11-30' }));
    const { id } = await proposed(s, { name: 'linear_batch', input: { steps } });
    let seen: Listed[] = [];
    const updateIssue = s.h.linear.updateIssue.bind(s.h.linear);
    s.h.linear.updateIssue = async (...args) => {
      seen = await cardsOf(s);
      return updateIssue(...args);
    };

    await call(s, 'confirm', { cards: [id], without: { [id]: [1] } });

    expect(seen[0]!.items).toMatchObject([{ leftOut: true }, { what: 'Change a task in Linear' }]);
    expect(seen[0]!.items[1]).not.toHaveProperty('leftOut');
  });
});

describe('the lines of a waiting card', () => {
  it('show the address of an invite', async () => {
    const { title, lines } = await listed(INVITE);

    expect([title, ...lines]).toEqual(['Invite to Linear', 'newcomer@example.test', 'Workspace: DE', 'Team: Operations', 'Role: member']);
  });

  it('leave out an address in the title of a task, which the card in Telegram keeps', async () => {
    const s = await start();
    s.h.linear.issues.find(({ identifier }) => identifier === 'OPS-12')!.title = 'Ask bek@example.test for the keys';

    const { messageId, title, lines } = await proposed(s, { name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-11-30' } });

    expect([title, ...lines]).toEqual(['Move due date to 30 Nov (was 20 Nov)', 'Ask [redacted email] for the keys OPS-12']);
    expect(s.h.tg.message(AMINA, messageId).text).toContain('Ask bek@example.test for the keys OPS-12');
  });
});

it('says Nobody for the new task without a person in a list that gives the others to someone', async () => {
  const step = { action: 'create', title: 'Order tea', description: null, teamId: 'team-ops', teamName: 'Operations', dueDate: null };
  const card = await listed({ kind: 'linear_batch', ...ASKER, steps: [{ ...step, assigneeId: 'lu-bek', assigneeName: 'Bek' }, { ...step, assigneeId: null, assigneeName: null }] });

  expect((card.items as { facts: unknown[] }[]).map(({ facts }) => facts[1])).toEqual([{ label: 'Assignee', value: 'Bek' }, { label: 'Assignee', value: 'Nobody' }]);
});

describe('an address in what an action is about', () => {
  const [WITH, WITHOUT] = ['Ask bek@example.test', 'Ask [redacted email]'];
  const SOURCE = { sourceChatId: MEMBERS, sourceMessageId: 5, sourceRevision: 0, sourceDate: '2026-11-07T09:00:00.000Z' };
  const step = { action: 'create', title: WITH, description: null, teamId: 'team-ops', teamName: 'Operations', assigneeId: null, assigneeName: null, dueDate: null };

  it.each<[string, { kind: PendingKind } & Record<string, unknown>, string, string]>([
    ['the title of a new task', { kind: 'create_issue', ...ASKER, teamId: 'team-ops', teamName: 'Operations', title: WITH, description: null, assigneeId: null, assigneeName: null, dueDate: null }, WITHOUT, WITHOUT],
    ['the title of a changed task', { kind: 'set_due_date', ...ASKER, ...ISSUE, title: WITH, dueDate: '2026-11-30' }, WITHOUT, `${WITHOUT} OPS-12`],
    ['the title of a new task in a list', { kind: 'linear_batch', ...ASKER, steps: [step] }, WITHOUT, `1. Create in Operations: ${WITHOUT}`],
    ['the chat of a fact', { kind: 'save_fact', ...ASKER, ...SOURCE, sourceChatTitle: WITH, text: 'Kites fly.' }, `From ${WITHOUT}, 7 Nov 2026, 10:00 Berlin`, `From ${WITHOUT}, 7 Nov 2026, 10:00 Berlin`],
    ['the chat of a message to forget', { kind: 'forget_message', ...ASKER, chatId: MEMBERS, messageId: 5, chatTitle: WITH, senderName: 'Bek', sentAt: '2026-11-07T09:00:00.000Z' }, `From ${WITHOUT}, 7 Nov 2026, 10:00 Berlin`, `From ${WITHOUT}, 7 Nov 2026, 10:00 Berlin`],
    ['the name of a register change', { kind: 'update_person', ...ASKER, personId: 'p1', personName: WITH, changes: [{ field: 'team', before: null, after: 'IT' }] }, WITHOUT, WITHOUT],
    ['the title of a new Notion page', { kind: 'notion_create_page', ...ASKER, ...TARGET, targetKind: 'page', title: WITH, text: '' }, WITHOUT, WITHOUT],
    ['the Notion page of a text', { kind: 'notion_append', ...ASKER, ...TARGET, targetTitle: WITH, text: 'Bring kites.' }, WITHOUT, WITHOUT],
    ['the Notion page of a removal', { kind: 'notion_remove_text', ...ASKER, ...TARGET, targetTitle: WITH, blocks: [{ id: 'b-1', type: 'paragraph', text: 'Bring kites.', parent: null, below: false }] }, WITHOUT, WITHOUT],
    ['the Notion page of a change', { kind: 'notion_change_text', ...ASKER, ...TARGET, targetTitle: WITH, block: { id: 'b-1', type: 'paragraph', text: 'Bring kites.', parent: null, below: false }, old: 'kites', new: 'boats', after: 'Bring boats.' }, WITHOUT, WITHOUT],
    ['the Notion page of a property', { kind: 'notion_update_property', ...ASKER, ...TARGET, targetTitle: WITH, property: 'Status', propertyType: 'status', value: 'Done', before: 'Open', after: 'Done' }, WITHOUT, WITHOUT],
    ['the question of a poll', { kind: 'create_poll', ...ASKER, question: WITH, options: ['Kites', 'Boats'], anonymous: false, multiple: false }, WITHOUT, WITHOUT],
    ['the question of a poll to close', { kind: 'close_poll', ...ASKER, pollId: 'poll-1', question: WITH }, WITHOUT, WITHOUT],
    ['the question of a poll to pin', { kind: 'pin_message', ...ASKER, chatId: AMINA, messageId: 5, pollQuestion: WITH }, `Poll: ${WITHOUT}`, `Poll: ${WITHOUT}`],
    ['the text of a reminder', { kind: 'chat_reminder', ...ASKER, text: WITH, dueAt: '2026-11-30T09:00:00.000Z', repeat: 'none' }, WITHOUT, WITHOUT],
    ['the title of an idea', { kind: 'send_idea', title: WITH, summary: 'Kites.', tier: 'exec' }, WITHOUT, WITHOUT],
    ['the title of a meeting', { kind: 'meeting_create', ...ASKER, ...MEETING, title: WITH, description: null, invitees: [], inviteeLabels: [] }, WITHOUT, WITHOUT],
  ])('is left out of %s, in the lines as in the item', async (_what, payload, title, line) => {
    const card = await listed(payload);

    expect((card.items as { title: string }[]).map((item) => item.title)).toEqual([title]);
    expect(card.lines).toContain(line);
    expect(JSON.stringify(card)).not.toMatch(/bek(@|\[@\])example/);
  });

  it('is left out of the old title of a meeting, in the lines as in the item', async () => {
    const card = await listed({ kind: 'meeting_update', ...ASKER, ...MEETING, title: WITH, newTitle: 'Ask Bek', meetingId: 'meeting-1', revision: 0, addInvitees: [], addLabels: [], removeInvitees: [], removeLabels: [] });

    expect(card.items).toEqual([{ what: 'Change a meeting', title: WITHOUT, facts: [{ label: 'Title', value: 'Ask Bek', before: WITHOUT }] }]);
    expect(card.lines).toEqual([WITHOUT, `Title: ${WITHOUT} → Ask Bek`]);
  });
});

describe('the guests in the items of a meeting card', () => {
  const CANCEL = { kind: 'meeting_cancel' as const, ...ASKER, ...MEETING, meetingId: 'meeting-1', revision: 0, invitees: ['bek@example.test', 'olim@example.test'], inviteeLabels: ['Bek', 'Olim'] };

  it.each([
    ['are their labels', {}, 'Bek, Olim'],
    ['are only counted when the card hides them', { hideInvitees: true }, '2 people'],
    ['are not named when the list is not whole', { partialInvitees: true }, 'Everyone invited is told.'],
  ])('%s', async (_, over, guests) => {
    const items = await itemsOf({ ...CANCEL, ...over });

    expect(items).toMatchObject([{ what: 'Cancel a meeting', title: 'Planning', facts: [{ label: 'When' }, { label: 'Invitees', value: guests }] }]);
  });
});
