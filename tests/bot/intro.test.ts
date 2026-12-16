import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { intro } from '../../src/copy';
import { botMembership } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_MEMBERS = -1001000000400;
const STRANGER = -1001000000999;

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
  members: { dailyRequests: 100, maxAnswerTokens: 400 },
};

const sent = (h: Harness, chatId: number): string[] =>
  h.tg.callsOf('sendMessage').filter((call) => call.payload.chat_id === chatId).map((call) => call.payload.text as string);

describe('the introduction when the bot is added to a group', () => {
  it('posts one exec introduction with the abilities in an expandable quote', async () => {
    const h = await createHarness({ register });
    await h.send(botMembership({ id: GROUP_ID, type: 'supergroup' }, 'member', TG.admin));

    const messages = sent(h, GROUP_ID);
    expect(messages).toHaveLength(1);
    expect(messages[0]!.startsWith(`${intro.execLead(false)}\n\n${intro.howToAsk}\n\n<blockquote expandable>`)).toBe(true);
    expect(messages[0]).toContain('• Show Linear tasks and deadlines, for you, a person or a team. Example: "What is due this week for me?"');
    expect(messages[0]).toContain('<b>How it works</b>');
    expect(messages[0]).not.toContain('mailboxes');
    expect(messages[0]).toContain('• Save a decision or fact from a chat to my knowledge base, on a card. Example: "Save that the spring event is on 20 March."');
    expect(h.tg.callsOf('leaveChat')).toHaveLength(0);
    expect(h.tg.payloadErrors).toEqual([]);
  });

  it('posts the member introduction without Linear abilities in a member group', async () => {
    const h = await createHarness({ register });
    await h.send(botMembership({ id: DE_MEMBERS, type: 'supergroup' }, 'administrator', TG.admin));

    const messages = sent(h, DE_MEMBERS);
    expect(messages).toHaveLength(1);
    expect(messages[0]!.startsWith(`${intro.memberLead}\n\n${intro.howToAsk}\n\n<blockquote expandable>`)).toBe(true);
    expect(messages[0]).toContain('• Answer questions about UzSU. Example: "What is UzSU?"');
    expect(messages[0]).not.toContain('Show Linear tasks');
    expect(messages[0]).toContain('• Recall what was said in chats you are in, up to 90 days back. Example: "What did we decide on the venue?"');
    expect(messages[0]).toContain('• Forget a message of yours, the one you reply to. Example: "Forget this."');
    expect(messages[0]).not.toContain('Save a decision or fact');
  });

  it('drops the Notion claim from the exec lead without Notion and keeps it with Notion', async () => {
    const without = await createHarness({ register });
    await without.send(botMembership({ id: GROUP_ID, type: 'supergroup' }, 'member', TG.admin));
    expect(sent(without, GROUP_ID)[0]).not.toContain('I read your Notion');
    expect(sent(without, GROUP_ID)[0]).toContain("I keep an eye on your Linear, and touch nothing");

    const withNotion = await createHarness({ register, notion: true });
    await withNotion.send(botMembership({ id: GROUP_ID, type: 'supergroup' }, 'member', TG.admin));
    expect(sent(withNotion, GROUP_ID)[0]!.startsWith(intro.execLead(true))).toBe(true);
    expect(sent(withNotion, GROUP_ID)[0]).toContain('I read your Notion, keep an eye on your Linear');
  });

  it('sends nothing when the bot is added to a channel', async () => {
    const h = await createHarness({ register });
    await h.send(botMembership({ id: GROUP_ID, type: 'channel' }, 'administrator', TG.admin));

    expect(h.tg.callsOf('sendMessage')).toHaveLength(0);
  });

  it('posts nothing on a promotion from member to administrator', async () => {
    const h = await createHarness({ register });
    await h.send(botMembership({ id: GROUP_ID, type: 'supergroup' }, 'administrator', TG.admin, 'member'));

    expect(h.tg.callsOf('sendMessage')).toHaveLength(0);
  });

  it('leaves an unknown group and sends it nothing', async () => {
    const h = await createHarness({ register });
    await h.send(botMembership({ id: STRANGER, type: 'supergroup' }, 'member', TG.admin));

    expect(sent(h, STRANGER)).toEqual([]);
    expect(h.tg.callsOf('leaveChat')).toHaveLength(1);
  });

  it('logs a failed send as intro_failed and does not throw', async () => {
    const h = await createHarness({ register });
    h.tg.failNext('sendMessage', 403, 'Forbidden: not enough rights');
    await h.send(botMembership({ id: GROUP_ID, type: 'supergroup' }, 'member', TG.admin));

    expect(h.logs.join('')).toContain('intro_failed');
  });
});
