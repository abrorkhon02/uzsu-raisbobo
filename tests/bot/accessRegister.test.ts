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
  members: { dailyRequests: 20, maxAnswerTokens: 400 },
};

describe('a user in no configured group (invariant 1)', () => {
  it('gets nothing in a private chat or in any configured group, whatever they send', async () => {
    const h = await createHarness({ register: REGISTER });
    h.model.script(text('should never be sent'));

    for (const message of ['hello', '/start', '/brief', '/deep tell me everything', '']) {
      await h.send(privateText(TG.stranger, message));
      for (const chat of [GROUP_ID, UK_EXEC, DE_MEMBERS]) await h.send(groupText(TG.stranger, chat, `${BOT_MENTION} ${message}`));
    }

    expect(h.tg.calls.filter((call) => call.method !== 'getChatMember')).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('while an exec in the Superheroes group is still answered there', async () => {
    const h = await createHarness({ register: REGISTER });
    h.model.script(text('Bek brings the tea.'));

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} who is bringing the tea?`));

    expect(h.tg.textsTo(GROUP_ID)).toEqual(['Bek brings the tea.']);
  });
});
