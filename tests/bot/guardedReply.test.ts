import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { text } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma } from '../helpers/harness';
import { privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_MEMBERS = -1001000000400;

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

describe('a bot reply that Telegram rate-limits', () => {
  it('waits out a 429 and sends the answer once the asker still has access', async () => {
    const h = await createHarness({ register });
    h.model.script(text('Membership costs 20 EUR a year.'));
    h.tg.rateLimitNext('sendMessage', 5);

    await h.send(privateText(TG.amina, 'what does membership cost?'));

    expect(h.sleeps).toEqual([5000]);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Membership costs 20 EUR a year.']);
  });

  it('sends nothing when the asker lost access during the 429 wait', async () => {
    const h = await createHarness({ register });
    h.model.script(text('Membership costs 20 EUR a year.'));
    h.tg.rateLimitNext('sendMessage', 5);
    h.tg.onCall = (method) => {
      if (method === 'sendMessage') h.revoke(TG.amina);
    };

    await h.send(privateText(TG.amina, 'what does membership cost?'));

    expect(h.sleeps).toEqual([5000]);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([]);
  });
});
