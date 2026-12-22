import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { text } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma } from '../helpers/harness';
import { BOT_MENTION, groupText, privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const UK_EXEC = -1001000000888;
const DE_MEMBERS = -1001000000400;

const REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'uk-exec', chatId: UK_EXEC, country: 'UK', kind: 'exec' },
    { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  members: { dailyRequests: 50, maxAnswerTokens: 400 },
};

describe('a user in no configured group (invariant 1)', () => {
  it('gets one greeting and nothing else in a private chat, whatever they send', async () => {
    const h = await createHarness({ register: REGISTER });
    h.model.script(text('should never be sent'));

    for (const message of ['hello', '/start', '/brief', '/deep tell me everything', '']) {
      await h.send(privateText(TG.stranger, message));
    }

    expect(h.tg.calls.filter((call) => call.method !== 'getChatMember').map((call) => call.method)).toEqual(['sendMessage']);
    expect(h.tg.textsTo(TG.stranger.id).map((sent) => sent.split('\n')[0])).toEqual(["Hey! I don't think we know each other yet."]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('is answered in a configured group chat, as a member in a members group and an officer in an exec group', async () => {
    const h = await createHarness({ register: REGISTER });
    h.model.script(text('Welcome from the members chat.'), text('Welcome from the exec chat.'));
    h.tg.setStatus(DE_MEMBERS, TG.stranger.id, 'member');
    h.tg.setStatus(GROUP_ID, TG.stranger.id, 'member');

    await h.send(groupText(TG.stranger, DE_MEMBERS, `${BOT_MENTION} hello`));
    await h.send(groupText(TG.stranger, GROUP_ID, `${BOT_MENTION} hello`));

    expect(h.tg.textsTo(DE_MEMBERS)).toEqual(['Welcome from the members chat.']);
    expect(h.tg.textsTo(GROUP_ID)).toEqual(['Welcome from the exec chat.']);
  });

  it('while an exec in the Superheroes group is still answered there', async () => {
    const h = await createHarness({ register: REGISTER });
    h.model.script(text('Bek brings the tea.'));

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} who is bringing the tea?`));

    expect(h.tg.textsTo(GROUP_ID)).toEqual(['Bek brings the tea.']);
  });
});
