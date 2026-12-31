import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { toast } from '../../src/copy';
import { callbackData, PENDING_TTL_MS } from '../../src/services/actions';
import type { PendingAction } from '../../src/store/types';
import type { ActionPayload } from '../../src/tools/actions';
import { text, tool, tools } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, MINUTE, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, callback, groupText, privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_MEMBERS = -1001000000400;
const UNREGISTERED = -1001000000999;

const REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  members: { dailyRequests: 50, maxAnswerTokens: 400 },
};

/** Amina is a member of the members group and of the unregistered chat as well: only the chat kind may keep her out. */
async function registered(): Promise<Harness> {
  const h = await createHarness({ register: REGISTER });
  h.tg.setStatus(DE_MEMBERS, TG.amina.id, 'member');
  h.tg.setStatus(UNREGISTERED, TG.amina.id, 'member');
  return h;
}

/** Every membership lookup now fails, as a Telegram outage would, and the cached answers have run out. */
function failLookups(h: Harness): void {
  h.now.value = new Date(h.now.value.getTime() + MINUTE + 1);
  h.tg.onCall = (method) => {
    if (method === 'getChatMember') throw new Error('network down');
  };
}

const PAYLOAD: ActionPayload = {
  kind: 'set_due_date',
  askerName: 'Amina',
  issueId: 'issue-OPS-12',
  identifier: 'OPS-12',
  title: 'Book the hall',
  dueDate: '2026-11-30',
};

let counter = 0;
/** A pending card of Amina's in `chatId`, shown as message `cardMessageId`, as the store would hold it. */
async function storedCard(h: Harness, chatId: number, over: { expiresAt?: Date } = {}): Promise<{ id: string; messageId: number }> {
  counter += 1;
  const id = `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
  const messageId = 900 + counter;
  const now = h.now.value;
  await h.rawStore.createPending({
    id,
    telegramUserId: TG.amina.id,
    chatId,
    kind: PAYLOAD.kind,
    payload: PAYLOAD,
    createdAt: now,
    expiresAt: over.expiresAt ?? new Date(now.getTime() + PENDING_TTL_MS),
  });
  await h.rawStore.setCardMessage(id, messageId);
  return { id, messageId };
}

const sentCalls = (h: Harness) => h.tg.calls.filter((c) => c.method === 'sendMessage');
const editCalls = (h: Harness) => h.tg.calls.filter((c) => c.method === 'editMessageText');

describe('a card whose chat is not an exec chat (invariant 1)', () => {
  it.each([
    ['a members group', DE_MEMBERS],
    ['a chat the register does not know', UNREGISTERED],
  ])('makes no card when it is proposed with a placement in %s', async (_name, chatId) => {
    const h = await registered();

    const proposed = await h.app.actions.propose(PAYLOAD, TG.amina.id, { chatId });

    expect(proposed).toBe(false);
    expect(h.storeCalls).not.toContain('createPending');
    expect(sentCalls(h)).toEqual([]);
  });

  it('makes no card for an exec whose membership lookup fails, and one when the lookup works again', async () => {
    const h = await registered();
    failLookups(h);

    expect(await h.app.actions.propose(PAYLOAD, TG.amina.id, { chatId: GROUP_ID })).toBe(false);
    expect(await h.app.actions.propose(PAYLOAD, TG.amina.id, { chatId: TG.amina.id })).toBe(false);
    expect(h.storeCalls).not.toContain('createPending');
    expect(sentCalls(h)).toEqual([]);

    h.tg.onCall = null;
    expect(await h.app.actions.propose(PAYLOAD, TG.amina.id, { chatId: TG.amina.id })).toBe(true);
    expect(h.tg.cardsIn(TG.amina.id)).toHaveLength(1);
  });

  it.each([
    ['a members group', DE_MEMBERS],
    ['a chat the register does not know', UNREGISTERED],
  ])('changes nothing on a press (do or cancel) in %s', async (_name, chatId) => {
    const h = await registered();
    const { id, messageId } = await storedCard(h, chatId);

    for (const choice of ['do', 'no'] as const) {
      const result = await h.app.actions.press({ fromId: TG.amina.id, chatId, messageId, choice, id });
      expect(result).toEqual({});
    }

    expect(await h.rawStore.getPending(id)).toMatchObject({ state: 'pending' });
    expect(h.linear.mutations).toEqual([]);
    expect(await h.actionLog()).toEqual([]);
    expect(editCalls(h)).toEqual([]);
  });

  it('is run in an exec chat by the same press, which is what the two tests above hold back', async () => {
    const h = await registered();
    const { id, messageId } = await storedCard(h, GROUP_ID);

    const result = await h.app.actions.press({ fromId: TG.amina.id, chatId: GROUP_ID, messageId, choice: 'do', id });
    await result.after?.();

    expect(h.linear.mutations.map((m) => m.method)).toEqual(['updateIssue', 'addComment']);
    expect(h.linear.mutations[1]!.args[1]).toBe('Log: Amina asked to update deadline from 2026-11-20 to 2026-11-30. Done.');
    expect(await h.rawStore.getPending(id)).toMatchObject({ state: 'done' });
  });

  it('gets no Linear call and no card edit when the asker is not an exec in the card chat at the moment of the run', async () => {
    const h = await registered();
    const { id, messageId } = await storedCard(h, DE_MEMBERS);
    const row = (await h.rawStore.getPending(id)) as PendingAction;
    expect(await h.rawStore.claimPending(id, h.now.value)).toBe(true);
    const run = (h.app.actions as unknown as { run(row: PendingAction, payload: ActionPayload): Promise<void> }).run.bind(h.app.actions);

    await run(row, PAYLOAD);

    expect(h.linear.mutations).toEqual([]);
    expect(await h.rawStore.getPending(id)).toMatchObject({ state: 'cancelled', payload: {} });
    expect(editCalls(h)).toEqual([]);
    expect(messageId).toBeGreaterThan(0);
  });

  it('gets no Linear call when the membership lookup fails between the claim and the run, and the card is left alone', async () => {
    const h = await registered();
    const { id, messageId } = await storedCard(h, GROUP_ID);
    h.onStore('claimPending', () => failLookups(h));

    const result = await h.app.actions.press({ fromId: TG.amina.id, chatId: GROUP_ID, messageId, choice: 'do', id });
    await result.after?.();

    expect(h.linear.mutations).toEqual([]);
    expect(await h.rawStore.getPending(id)).toMatchObject({ state: 'cancelled', payload: {} });
    expect(editCalls(h)).toEqual([]);
  });

  it.each([
    ['a members group', DE_MEMBERS],
    ['a chat whose lookup fails', GROUP_ID],
  ])('leaves an unanswered card in %s unedited when the sweep expires it', async (name, chatId) => {
    const h = await registered();
    const { id } = await storedCard(h, chatId, { expiresAt: new Date(h.now.value.getTime() + MINUTE) });
    if (chatId === GROUP_ID) failLookups(h);
    else h.now.value = new Date(h.now.value.getTime() + 2 * MINUTE);

    await h.app.sweep();

    expect(await h.rawStore.getPending(id), name).toMatchObject({ state: 'expired' });
    expect(editCalls(h)).toEqual([]);
  });

  it('edits the expired card of an exec in an exec chat, as the sweep does for anyone allowed', async () => {
    const h = await registered();
    const { id } = await storedCard(h, GROUP_ID, { expiresAt: new Date(h.now.value.getTime() + MINUTE) });
    h.now.value = new Date(h.now.value.getTime() + 2 * MINUTE);

    await h.app.sweep();

    expect(await h.rawStore.getPending(id)).toMatchObject({ state: 'expired' });
    expect(editCalls(h)).toHaveLength(1);
  });

  it('is answered with nothing at all on a press in a members group, not even the stale toast', async () => {
    const h = await registered();
    h.tg.reset();

    await h.send(callback(TG.amina, DE_MEMBERS, 'garbage', 77));
    await h.send(callback(TG.amina, DE_MEMBERS, callbackData('do', '00000000-0000-4000-8000-00000000abcd'), 77));

    expect(h.tg.answers).toEqual([
      { text: undefined, alert: false },
      { text: undefined, alert: false },
    ]);
    // She holds a tier here, so the row is read to learn its kind, and whether a member may press a Linear card; that is all the press does.
    expect(h.storeCalls).toEqual(['getPending', 'findRegisterPersonByContact']);
  });

  it('still gets the stale toast for a press in her private chat, where she is an exec', async () => {
    const h = await registered();

    await h.send(callback(TG.amina, TG.amina.id, 'garbage', 77));

    expect(h.tg.answers).toEqual([{ text: toast.stale, alert: false }]);
  });
});

/** How access is taken away in the middle of an answer. */
const LOSSES = [
  ['leaves the group', (h: Harness) => {
    h.tg.setStatus(GROUP_ID, TG.amina.id, 'left');
    h.now.value = new Date(h.now.value.getTime() + MINUTE + 1);
  }],
  ['cannot be looked up any more', failLookups],
] as const;

describe('access lost between the model call and the tool dispatch (invariant 1)', () => {
  describe.each(LOSSES)('an exec who %s', (_name, lose) => {
    it('has no read tool run in her private chat and gets no reply', async () => {
      const h = await registered();
      h.model.script(() => {
        lose(h);
        return tool('list_teams', {});
      }, text('never sent'));

      await h.send(privateText(TG.amina, 'which teams are there?'));

      expect(h.model.requests).toHaveLength(1);
      expect(h.linear.reads).toEqual([]);
      expect(sentCalls(h)).toEqual([]);
    });

    it('has no write tool run, no card posted and nothing stored in her private chat', async () => {
      const h = await registered();
      h.model.script(() => {
        lose(h);
        return tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' });
      }, text('never sent'));

      await h.send(privateText(TG.amina, 'move OPS-12 to the 30th'));

      expect(h.linear.reads).toEqual([]);
      expect(h.linear.mutations).toEqual([]);
      expect(h.storeCalls).not.toContain('createPending');
      expect(sentCalls(h)).toEqual([]);
    });

    it('has no tool run in the exec group and gets no reply there', async () => {
      const h = await registered();
      h.model.script(() => {
        lose(h);
        return tool('list_teams', {});
      }, text('never sent'));

      await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} which teams are there?`));

      expect(h.model.requests).toHaveLength(1);
      expect(h.linear.reads).toEqual([]);
      expect(sentCalls(h)).toEqual([]);
    });

    it('gets no reply for a finished answer either', async () => {
      const h = await registered();
      h.model.script(() => {
        lose(h);
        return text('an answer for someone who is gone');
      });

      await h.send(privateText(TG.amina, 'hello'));

      expect(h.model.requests).toHaveLength(1);
      expect(sentCalls(h)).toEqual([]);
    });

    it('has the second tool of one round skipped when access goes during the first', async () => {
      const h = await registered();
      h.model.script(tools({ name: 'list_teams', input: {} }, { name: 'list_teams', input: {} }), text('never sent'));
      const original = h.linear.listTeams.bind(h.linear);
      h.linear.listTeams = () => {
        lose(h);
        return original();
      };

      await h.send(privateText(TG.amina, 'two lookups please'));

      expect(h.linear.reads.filter((read) => read === 'listTeams')).toHaveLength(1);
      expect(sentCalls(h)).toEqual([]);
    });

    it('makes no second model call when access goes while the first tool runs', async () => {
      const h = await registered();
      h.model.script(tool('list_teams', {}), text('never sent'));
      const original = h.linear.listTeams.bind(h.linear);
      h.linear.listTeams = () => {
        lose(h);
        return original();
      };

      await h.send(privateText(TG.amina, 'which teams are there?'));

      expect(h.model.requests).toHaveLength(1);
      expect(sentCalls(h)).toEqual([]);
    });
  });

  it('keeps answering an exec whose access holds, with the same tools and the same chat', async () => {
    const h = await registered();
    h.model.script(tool('list_teams', {}), text('Linear is napping.'));

    await h.send(privateText(TG.amina, 'which teams are there?'));

    expect(h.linear.reads).toEqual(['findUserByEmail', 'userTeams', 'listTeams']);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Linear is napping.']);
  });

  it('checks the exec rule in the question\'s own chat right before each tool call', async () => {
    const h = await registered();
    let answered = false;
    // Only the rule asked about this group and this exec refuses once the model has answered.
    const execIn = h.app.access.execIn.bind(h.app.access);
    h.app.access.execIn = (userId, chatId) => (answered && userId === TG.amina.id && chatId === GROUP_ID ? Promise.resolve(null) : execIn(userId, chatId));
    h.model.script(() => {
      answered = true;
      return tool('list_teams', {});
    }, text('never sent'));

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} which teams are there?`));

    expect(h.model.requests).toHaveLength(1);
    expect(h.linear.reads).toEqual([]);
    expect(sentCalls(h)).toEqual([]);
  });
});
