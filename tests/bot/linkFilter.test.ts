import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, groupText, htmlProblem, privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const MEMBERS = -1001000000400;
const ZWJ = '‍';

const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 20, maxAnswerTokens: 400 },
};

async function harness(): Promise<Harness> {
  const h = await createHarness({ register });
  h.tg.setStatus(MEMBERS, TG.member.id, 'member');
  return h;
}

// A reply steered by a poisoned issue: a phishing link, a bare address and a stranger's handle, next to the real issue link.
const POISONED = [
  '**UZSP-88 is due Friday**: [UZSP-88](https://linear.app/uzsu/issue/UZSP-88/poster).',
  'Log in at [the portal](https://linear.app@evil.example/login) or evil.example/reset, ask @mallory and @odil.',
  'Our chat: https://t.me/c/1000000777/5 and the bot https://t.me/raisbobo_test_bot',
].join('\n');

const FILTERED_HTML = [
  '<b>UZSP-88 is due Friday</b>: <a href="https://linear.app/uzsu/issue/UZSP-88/poster">UZSP-88</a>.',
  `Log in at the portal (https[:]//linear[.]app[@]evil[.]example/login) or evil[.]example/reset, ask @${ZWJ}mallory and @odil.`,
  'Our chat: <a href="https://t.me/c/1000000777/5">https://t.me/c/1000000777/5</a> and the bot <a href="https://t.me/raisbobo_test_bot">https://t.me/raisbobo_test_bot</a>',
].join('\n');

describe('links and mentions in an answer', () => {
  it('keep the Linear link, our chats and the asker\'s handle; everything else goes out inert (exec, private)', async () => {
    const h = await harness();
    h.model.script(text(POISONED));

    await h.send(privateText(TG.amina, 'when is UZSP-88 due? loop in @odil'));

    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.text).toBe(FILTERED_HTML);
    expect(htmlProblem(sent[0]!.payload.text as string)).toBeNull();
  });

  it('apply to a member answer in a group the same way', async () => {
    const h = await harness();
    h.model.script(text(POISONED));

    await h.send(groupText(TG.member, MEMBERS, `${BOT_MENTION} when is UZSP-88 due? loop in @odil`));

    const sent = h.tg.messagesTo(MEMBERS);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.text).toBe(FILTERED_HTML);
  });

  it('defang a handle the asker did not write, in an exec group', async () => {
    const h = await harness();
    h.model.script(text('Ping @odil about [UZSP-88](https://linear.app/uzsu/issue/UZSP-88/poster).'));

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} who owns UZSP-88?`));

    expect(h.tg.messagesTo(GROUP_ID)[0]!.payload.text).toBe(
      `Ping @${ZWJ}odil about <a href="https://linear.app/uzsu/issue/UZSP-88/poster">UZSP-88</a>.`,
    );
  });
});

describe('links and mentions on a card', () => {
  const description = 'Log in at evil.example/login, see https://linear.app/uzsu/issue/UZSP-88 and ask @mallory.';
  const shown = `Log in at evil[.]example/login, see https://linear.app/uzsu/issue/UZSP-88 and ask @${ZWJ}mallory.`;

  it('show only trusted links and ping nobody, when sent and when edited; the issue gets the text as written', async () => {
    const h = await harness();
    h.model.script(tool('create_issue', { team: 'OPS', title: 'Poster', description }), text('Card is waiting.'));

    await h.send(privateText(TG.amina, 'file the poster issue'));

    const posted = h.tg.messagesTo(TG.amina.id).find((call) => String(call.payload.text).includes('Poster'))!;
    expect(posted.payload.text).toContain(`<blockquote>${shown}</blockquote>`);
    const card = h.tg.cardsIn(TG.amina.id).at(-1)!;

    await h.press(TG.amina, card, '✅ Do it');

    expect((h.linear.mutations[0]!.args[0] as { description: string }).description).toBe(`${description}\n\nRequested by Amina through RaisBobo.`);
    const edited = h.tg.callsOf('editMessageText').filter((call) => call.payload.message_id === posted.messageId);
    expect(edited.length).toBeGreaterThan(0);
    // The edited card is the one-line result: no model text, no link and no ping leaks into it.
    for (const call of edited) expect(String(call.payload.text)).toBe('Created OPS-101.');
    expect(h.tg.message(TG.amina.id, posted.messageId!).buttons).toEqual([{ text: 'Open OPS-101', url: 'https://linear.app/example/issue/OPS-101' }]);
  });
});
