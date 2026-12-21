import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { toast } from '../../src/copy';
import { encryptForUser } from '../../src/calendar/crypto';
import { ACCOUNT_EMAIL, ADMIN_ID, FakeGoogle, FULL_SCOPE, testSettings } from '../helpers/fakeGoogle';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { user } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_MEMBERS = -1001000000400;
const GONE_ID = '00000000-0000-4000-8000-00000000dead';
const STRANGER = user(9101, 'Stranger', 'stranger_one');

const REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: { telegramId: TG.amina.id, name: 'Amina' } as never,
  members: { dailyRequests: 100, maxAnswerTokens: 400 },
};

async function harness(calendar: boolean): Promise<Harness> {
  const settings = testSettings();
  const h = await createHarness({
    register: REGISTER,
    ...(calendar ? { calendar: { settings, fetch: new FakeGoogle().fetch, sleep: () => Promise.resolve() } } : {}),
  });
  h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
  h.tg.setStatus(DE_MEMBERS, TG.amina.id, 'member');
  if (calendar) {
    await h.rawStore.saveCalendarAccount({
      telegramUserId: ADMIN_ID,
      googleEmail: ACCOUNT_EMAIL,
      refreshTokenEnc: encryptForUser(settings.key, ADMIN_ID, 'refresh-seeded'),
      scopes: FULL_SCOPE,
      connectedAt: h.now.value,
      updatedAt: h.now.value,
    });
  }
  return h;
}

const pressGone = (h: Harness, who: { id: number }, chatId: number) =>
  h.app.actions.press({ fromId: who.id, chatId, messageId: 501, choice: 'do', id: GONE_ID });

describe('a press on a card whose row is gone', () => {
  it('tells an exec in an exec group that the card is stale', async () => {
    const h = await harness(false);
    expect(await pressGone(h, TG.amina, GROUP_ID)).toEqual({ toast: toast.stale });
  });

  it('tells an officer in an exec group that the card is stale', async () => {
    const h = await harness(false);
    expect(await pressGone(h, TG.member, GROUP_ID)).toEqual({ toast: toast.stale });
  });

  it('tells a member of a members group that the card is stale while the calendar is on', async () => {
    const h = await harness(true);
    expect(await pressGone(h, TG.member, DE_MEMBERS)).toEqual({ toast: toast.stale });
  });

  it('answers nothing to a member of a members group while the calendar is off', async () => {
    const h = await harness(false);
    expect(await pressGone(h, TG.member, DE_MEMBERS)).toEqual({});
  });
});

describe('the tier pre-check of a card press', () => {
  it('answers a presser with no tier in a private chat with nothing and reads no row', async () => {
    const h = await harness(false);
    h.storeCalls.length = 0;
    expect(await pressGone(h, STRANGER, STRANGER.id)).toEqual({});
    expect(h.storeCalls).toEqual([]);
  });
});
