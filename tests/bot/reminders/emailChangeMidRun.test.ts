import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../../src/accessRegister';
import { RETRY_DELAY_MS } from '../../../src/reminders/reminders';
import { createHarness, GROUP, makeIssue, NINE_BERLIN, qid, testPrisma, TG, usingPrisma, type Harness } from '../../helpers/reminderHarness';

// People of the register alone, whose reminder state is kept under the register's e-mail; a card changes it while the run is under way.

const NODIR = { id: 7500, email: 'nodir@example.org', linear: 'lu-nodir', name: 'Nodir Example' };
const MALIKA = { id: 7501, email: 'malika@example.org', linear: 'lu-malika', name: 'Malika Example' };
type Someone = typeof NODIR;

const REGISTER: AccessRegister = {
  on: true,
  groups: [{ key: 'superheroes', chatId: GROUP.chatId, country: 'DE', kind: 'exec' }],
  exec: [],
  brief: [],
  owner: TG.bek.id,
  mail: new Map(),
  members: { dailyRequests: 50, maxAnswerTokens: 400 },
};

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

/** A register person with one task due today and another they pressed Stop for. */
async function add(h: Harness, who: Someone, number: number): Promise<string> {
  h.tg.setStatus(GROUP.chatId, who.id, 'member');
  h.linear.addUser({ id: who.linear, name: who.name, email: who.email });
  const row = (await h.store.insertRegisterPerson({ name: who.name, telegramId: who.id, linearId: qid(who.linear), email: who.email, source: 'linear', now: NINE_BERLIN }))!;
  const assignee = { assigneeId: who.linear, assigneeEmail: who.email };
  h.linear.setIssue({ ...makeIssue({ id: `due-${number}`, identifier: `OPS-${number}`, title: `Task of ${who.name}`, dueDate: '2026-10-28' }), ...assignee });
  h.linear.setIssue({ ...makeIssue({ id: `stopped-${number}`, identifier: `OPS-${number}0`, title: 'Stopped', dueDate: '2026-10-28' }), ...assignee });
  await h.store.muteIssue((await h.store.ensurePerson(who.email)).id, qid(`stopped-${number}`), 'STOPPED');
  return row.id;
}

async function changeEmail(h: Harness, personId: string, before: string, after: string): Promise<void> {
  const actionId = randomUUID();
  await h.store.createPending({ id: actionId, telegramUserId: 5, chatId: GROUP.chatId, kind: 'update_person', payload: {}, createdAt: NINE_BERLIN, expiresAt: new Date(NINE_BERLIN.getTime() + 600_000) });
  await h.store.claimPending(actionId, NINE_BERLIN);
  expect(await h.store.applyRegisterChange({ actionId, personId, before: { email: before }, after: { email: after }, updatedBy: 5, now: NINE_BERLIN, stateKeptFor: [] })).toBe('done');
}

/** Runs `change` once, right after the run has read the register for its list of people. */
function afterTheRegisterRead(h: Harness, change: () => Promise<void>): void {
  const read = h.store.findRegisterPeople.bind(h.store);
  h.store.findRegisterPeople = async (query) => {
    const rows = await read(query);
    h.store.findRegisterPeople = read;
    await change();
    return rows;
  };
}

const emails = async (h: Harness): Promise<string[]> => (await h.store.listPeople()).map((person) => person.email).sort();
const taskLines = (h: Harness, who: Someone): string[] => h.tg.textsTo(who.id).map((text) => text.split('\n')[1]!);

describe('an e-mail changed while the run is under way', () => {
  it('leaves the person to the next try, which honours their Stop and leaves no row under the old e-mail', async () => {
    const h = await createHarness({ register: REGISTER });
    const row = await add(h, NODIR, 1);
    afterTheRegisterRead(h, () => changeEmail(h, row, 'nodir@example.org', 'nodir.new@example.org'));

    expect(await h.app.reminders.runIfDue()).toMatchObject({ sent: 0, failures: 1 });
    expect(await emails(h)).toEqual(['nodir.new@example.org']);

    h.now.value = new Date(NINE_BERLIN.getTime() + RETRY_DELAY_MS);
    expect(await h.app.reminders.runIfDue()).toMatchObject({ sent: 1, failures: 0 });
    expect(taskLines(h, NODIR)).toEqual(['OPS-1 Task of Nodir Example']);
    expect(await emails(h)).toEqual(['nodir.new@example.org']);
  });

  it('during the access check writes no row under the old e-mail for a person without state', async () => {
    const h = await createHarness({ register: REGISTER });
    h.linear.addUser({ id: NODIR.linear, name: NODIR.name, email: NODIR.email });
    const row = (await h.store.insertRegisterPerson({ name: NODIR.name, telegramId: NODIR.id, linearId: qid(NODIR.linear), email: NODIR.email, source: 'linear', now: NINE_BERLIN }))!;
    h.tg.setStatus(GROUP.chatId, NODIR.id, 'member');
    h.linear.setIssue({ ...makeIssue({ id: 'due-1', identifier: 'OPS-1', title: 'Pay the invoice', dueDate: '2026-10-28' }), assigneeId: NODIR.linear, assigneeEmail: NODIR.email });
    let changed = false;
    h.app.bot.api.config.use(async (prev, method, payload, signal) => {
      if (method === 'getChatMember' && !changed) {
        changed = true;
        await changeEmail(h, row.id, 'nodir@example.org', 'nodir.new@example.org');
      }
      return prev(method, payload, signal);
    });

    expect(await h.app.reminders.runIfDue()).toMatchObject({ sent: 0, failures: 1 });
    expect(changed).toBe(true);
    expect(await emails(h)).toEqual([]);

    h.now.value = new Date(NINE_BERLIN.getTime() + RETRY_DELAY_MS);
    expect(await h.app.reminders.runIfDue()).toMatchObject({ sent: 1, failures: 0 });
    expect(await emails(h)).toEqual(['nodir.new@example.org']);
  });

  it('by two people who swap theirs over a third keeps each Stop with its person', async () => {
    const h = await createHarness({ register: REGISTER });
    const nodir = await add(h, NODIR, 1);
    const malika = await add(h, MALIKA, 2);
    afterTheRegisterRead(h, async () => {
      await changeEmail(h, nodir, 'nodir@example.org', 'third@example.org');
      await changeEmail(h, malika, 'malika@example.org', 'nodir@example.org');
      await changeEmail(h, nodir, 'third@example.org', 'malika@example.org');
    });

    expect(await h.app.reminders.runIfDue()).toMatchObject({ sent: 0, failures: 2 });
    h.now.value = new Date(NINE_BERLIN.getTime() + RETRY_DELAY_MS);
    expect(await h.app.reminders.runIfDue()).toMatchObject({ sent: 2, failures: 0 });

    expect(taskLines(h, NODIR)).toEqual(['OPS-1 Task of Nodir Example']);
    expect(taskLines(h, MALIKA)).toEqual(['OPS-2 Task of Malika Example']);
    expect(await emails(h)).toEqual(['malika@example.org', 'nodir@example.org']);
  });
});
