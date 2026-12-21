import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { text } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness, type HarnessOptions } from '../helpers/harness';
import { privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const MEMBERS = -1001000000400;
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
  members: { dailyRequests: 2, maxAnswerTokens: 400 },
};

async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const h = await createHarness({ register, ...options });
  h.tg.setStatus(MEMBERS, TG.member.id, 'member');
  return h;
}

describe('the private chat keeps its answers', () => {
  it('sends an exec the model answer as written', async () => {
    const h = await harness();
    h.model.script(text('The hall is booked for **Friday**.'));

    await h.send(privateText(TG.amina, 'when is the hall booked?'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual(['The hall is booked for Friday.']);
    expect(h.model.requests).toHaveLength(1);
  });

  it('sends a member the model answer as written', async () => {
    const h = await harness();
    h.model.script(text('Membership costs **20 EUR** a year.'));

    await h.send(privateText(TG.member, 'how much is membership?'));

    expect(h.tg.textsTo(TG.member.id)).toEqual(['Membership costs 20 EUR a year.']);
    expect(h.model.requests).toHaveLength(1);
  });
});
