import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { botMembership } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_MEMBERS = -1001000000400;
const STRANGER = -1001000000999;

const EXEC_LEAD =
  "👴 Assalomu alaykum, leadership. I'm RaisBobo, the grandpa of UzSU. I read your Notion, keep an eye on your Linear, and touch nothing until you press the button. Everything I can do is below; it's a long list, I've lived a long time.";
const MEMBER_LEAD =
  "👴 Assalomu alaykum. I'm RaisBobo, the grandpa of UzSU. Ask me anything about UzSU and I'll answer briefly, which at my age is a miracle. Everything I can do is below.";
const HOW_TO_ASK = "In here, mention me or reply to one of my messages, otherwise I assume you're talking to someone younger.";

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
    expect(messages[0]!.startsWith(`${EXEC_LEAD}\n\n${HOW_TO_ASK}\n\n<blockquote expandable>`)).toBe(true);
    expect(messages[0]).toContain('- Show Linear tasks and deadlines, for you, a person or a team. Example: "What is due this week for me?"');
    expect(messages[0]).toContain('<b>How it works</b>');
    expect(messages[0]).not.toContain('mailboxes');
    expect(h.tg.callsOf('leaveChat')).toHaveLength(0);
    expect(h.tg.payloadErrors).toEqual([]);
  });

  it('posts the member introduction without Linear abilities in a member group', async () => {
    const h = await createHarness({ register });
    await h.send(botMembership({ id: DE_MEMBERS, type: 'supergroup' }, 'administrator', TG.admin));

    const messages = sent(h, DE_MEMBERS);
    expect(messages).toHaveLength(1);
    expect(messages[0]!.startsWith(`${MEMBER_LEAD}\n\n${HOW_TO_ASK}\n\n<blockquote expandable>`)).toBe(true);
    expect(messages[0]).toContain('- Answer questions about UzSU. Example: "What is UzSU?"');
    expect(messages[0]).not.toContain('Show Linear tasks');
  });

  it('posts nothing on a promotion from member to administrator', async () => {
    const h = await createHarness({ register });
    await h.send(botMembership({ id: GROUP_ID, type: 'supergroup' }, 'administrator', TG.admin, 'member'));

    expect(h.tg.callsOf('sendMessage')).toHaveLength(0);
  });

  it('leaves an unknown group after the wrong-door behaviour, with no introduction', async () => {
    const h = await createHarness({ register });
    await h.send(botMembership({ id: STRANGER, type: 'supergroup' }, 'member', TG.admin));

    expect(sent(h, STRANGER).some((text) => text.includes("I'm RaisBobo"))).toBe(false);
    expect(h.tg.callsOf('leaveChat')).toHaveLength(1);
  });

  it('logs a failed send as intro_failed and does not throw', async () => {
    const h = await createHarness({ register });
    h.tg.failNext('sendMessage', 403, 'Forbidden: not enough rights');
    await h.send(botMembership({ id: GROUP_ID, type: 'supergroup' }, 'member', TG.admin));

    expect(h.logs.join('')).toContain('intro_failed');
  });
});
