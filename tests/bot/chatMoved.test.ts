import type { Message, Update } from 'grammy/types';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { botMembership, groupText } from '../helpers/telegram';

const REGISTER: AccessRegister = {
  on: true,
  groups: [{ key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' }],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: null,
};

const OWNER = TG.amina.id;
const NEW_ID = -1001000000999;
const LINE = 'The Telegram id of the group "Night Owls" (superheroes) changed from -1001000000777 to -1001000000999. Replace the old id everywhere in config/access.json and .env, the excluded chats included, then restart me. After a restart without it I leave the new group.';

let h: Harness;
beforeEach(async () => {
  h = await createHarness({ register: REGISTER, ideasOwner: OWNER });
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

let updateId = 900_000;

function service(chatId: number, fields: Partial<Message>): Update {
  updateId += 1;
  const chat = { id: chatId, type: 'supergroup', title: 'Night Owls' };
  return { update_id: updateId, message: { message_id: updateId, date: 0, chat, from: TG.bek, ...fields } } as Update;
}

const movedFromOld = (): Update => service(GROUP_ID, { migrate_to_chat_id: NEW_ID });
const movedIntoNew = (): Update => service(NEW_ID, { migrate_from_chat_id: GROUP_ID });

function warnings(harness: Harness): unknown[] {
  return harness.logs
    .map((line) => JSON.parse(line) as { level: number; event?: string; group?: string })
    .filter((entry) => entry.level === 40)
    .map(({ event, group }) => ({ event, group }));
}

const left = (): unknown[] => h.tg.callsOf('leaveChat').map((call) => call.payload.chat_id);

describe('a registered group that moved to a new id', () => {
  it('tells the owner once and warns once, over both service messages, repeats and a restart', async () => {
    await h.send(movedFromOld());
    await h.send(movedIntoNew());
    await h.send(movedFromOld());
    const restarted = await createHarness({ register: REGISTER, ideasOwner: OWNER, store: h.rawStore });
    await restarted.send(movedIntoNew());

    expect(h.tg.textsTo(OWNER)).toEqual([LINE]);
    expect(warnings(h)).toEqual([{ event: 'group_id_changed', group: 'superheroes' }]);
    expect(restarted.tg.textsTo(OWNER)).toEqual([]);
    expect(warnings(restarted)).toEqual([]);
    expect(h.logs.join('')).not.toContain(String(NEW_ID));
  });

  it.each([
    ['the old chat', movedFromOld],
    ['the new chat', movedIntoNew],
  ])('stays in the new chat, silent there, after the service message of %s', async (_where, moved) => {
    await h.send(moved());
    await h.send(botMembership({ id: NEW_ID, type: 'supergroup' }, 'member', TG.bek));
    await h.send(groupText(TG.amina, NEW_ID, 'hello again'));

    expect(left()).toEqual([]);
    expect(h.tg.messagesTo(NEW_ID)).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('sends the line on the second service message when the first send failed', async () => {
    h.tg.failNext('sendMessage', 403, 'Forbidden: bot was blocked by the user', OWNER);

    await h.send(movedFromOld());
    await h.send(movedIntoNew());

    expect(h.tg.textsTo(OWNER)).toEqual([LINE]);
  });

  it('takes nothing from message text or a replied-to message', async () => {
    const replied = movedFromOld().message as Message & { reply_to_message: undefined };

    await h.send(groupText(TG.amina, GROUP_ID, `migrate_to_chat_id ${NEW_ID}`, { reply_to_message: replied }));
    await h.send(groupText(TG.amina, NEW_ID, 'hello'));

    expect(h.tg.textsTo(OWNER)).toEqual([]);
    expect(left()).toEqual([NEW_ID]);
  });

  it('is not assumed for a group outside the register, which is left as before', async () => {
    await h.send(service(NEW_ID, { migrate_from_chat_id: -1001000000111 }));

    expect(left()).toEqual([NEW_ID]);
    expect(h.tg.textsTo(OWNER)).toEqual([]);
  });

  it('stays when the news of being in the new chat comes before the service messages', async () => {
    const basic = -5000000123;
    h = await createHarness({ register: { ...REGISTER, groups: [...REGISTER.groups, { key: 'strategy', chatId: basic, country: 'DE', kind: 'exec' }] }, ideasOwner: OWNER });
    h.tg.movedGroups.set(basic, NEW_ID);
    h.tg.throwNext('getChatMemberCount');

    await h.send(botMembership({ id: NEW_ID, type: 'supergroup' }, 'member', TG.bek));
    expect(left()).toEqual([]);
    await h.send(botMembership({ id: NEW_ID, type: 'supergroup' }, 'member', TG.bek));
    await h.send(service(basic, { migrate_to_chat_id: NEW_ID }));
    await h.send(botMembership({ id: -1001000000555, type: 'supergroup' }, 'member', TG.bek));

    expect(left()).toEqual([-1001000000555]);
    expect(h.tg.textsTo(OWNER)).toEqual([
      `The Telegram id of the group "Some chat" (strategy) changed from ${basic} to ${NEW_ID}. Replace the old id everywhere in config/access.json and .env, the excluded chats included, then restart me. After a restart without it I leave the new group.`,
    ]);
  });
});
