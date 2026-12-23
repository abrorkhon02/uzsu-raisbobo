import type Anthropic from '@anthropic-ai/sdk';
import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { encryptForUser } from '../../src/calendar/crypto';
import { ask as askWeb, signed, startChatServer } from '../helpers/chatWeb';
import { ACCOUNT_EMAIL, ADMIN_ID, FakeGoogle, FULL_SCOPE, testSettings } from '../helpers/fakeGoogle';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, groupText, privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const POLL = { question: 'Lunch?', options: ['Pizza', 'Sushi'] };
const REGISTER: AccessRegister = {
  on: true,
  groups: [{ key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' }],
  exec: [TG.amina.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 10, maxAnswerTokens: 400 },
};
const ISSUE = { team: 'OPS', title: 'Order badges' };

/** The groups the newest request came with before the model said anything. */
function loaded(h: Harness): string[] {
  return h.model.requests.at(-1)!.messages.flatMap(({ role, content }) =>
    role === 'assistant' && Array.isArray(content) ? content.flatMap((block) => (block.type === 'tool_use' && block.name === 'load_tools' ? [(block.input as { group: string }).group] : [])) : [],
  );
}

async function privateCard(h: Harness, name: string, input: unknown): Promise<void> {
  h.model.script(tool(name, input), text(''));
  await h.send(privateText(TG.amina, 'please do that'));
}

async function said(h: Harness, words: string): Promise<string[]> {
  h.model.script(text('One moment.'));
  await h.send(privateText(TG.amina, words));
  return loaded(h);
}

async function withCalendar(): Promise<Harness> {
  const google = new FakeGoogle();
  const settings = testSettings();
  const h = await createHarness({ calendar: { settings, fetch: google.fetch, sleep: () => Promise.resolve() } });
  await h.rawStore.saveCalendarAccount({
    telegramUserId: ADMIN_ID,
    googleEmail: ACCOUNT_EMAIL,
    refreshTokenEnc: encryptForUser(settings.key, ADMIN_ID, 'refresh-seeded'),
    scopes: FULL_SCOPE,
    connectedAt: h.now.value,
    updatedAt: h.now.value,
  });
  return h;
}

describe('a word on a card', () => {
  it.each(['no, at 5pm', 'yes but tomorrow', 'add Bek too', 'и Бека тоже позови'])('"%s" comes with the meeting tools while a meeting card waits in private', async (words) => {
    const h = await withCalendar();
    await privateCard(h, 'create_meeting', { title: 'Planning', start: '2026-11-10T18:00:00+01:00' });
    expect(h.tg.cardsIn(TG.amina.id)).toHaveLength(1);

    expect(await said(h, words)).toEqual(['meetings']);
  });

  it('comes with the tools of the card in a group, for the asker alone', async () => {
    const h = await createHarness();
    h.model.script(tool('create_poll', POLL), text(''));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} please do that`));
    expect(h.tg.cardsIn(GROUP_ID)).toHaveLength(1);

    h.model.script(text('One moment.'));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} add Ramen too`));
    expect(loaded(h)).toEqual(['polls']);
    h.model.script(text('One moment.'));
    await h.send(groupText(TG.bek, GROUP_ID, `${BOT_MENTION} add Ramen too`));
    expect(loaded(h)).toEqual([]);
  });

  it('comes with the tools of the card in the app', async () => {
    const server = await startChatServer({ register: REGISTER });
    try {
      const { h, port } = server;
      h.model.script(tool('create_issue', ISSUE), text(''));
      await askWeb(port, signed(h, TG.amina.id), 'please do that', 'client-card-1');
      h.model.script(text('One moment.'));
      await askWeb(port, signed(h, TG.amina.id), 'add Bek too', 'client-card-2');
      expect(loaded(h)).toEqual(['linear_changes']);
    } finally {
      await server.close();
    }
  });

  it('means the newest card that still waits, not a newer one already cancelled', async () => {
    const h = await createHarness();
    await privateCard(h, 'create_issue', ISSUE);
    await privateCard(h, 'save_to_knowledge', { text: 'Badges cost 2 EUR.' });
    expect(await said(h, 'add Bek too')).toEqual(['memory']);

    await h.press(TG.amina, h.tg.cardsIn(TG.amina.id).at(-1)!, 'Cancel');

    expect(await said(h, 'add Bek too')).toEqual(['linear_changes']);
  });

  it('loads nothing once the card no longer waits, unless the words take it back', async () => {
    const h = await createHarness();
    await privateCard(h, 'create_issue', ISSUE);
    await h.press(TG.amina, h.tg.cardsIn(TG.amina.id).at(-1)!, 'Cancel');

    expect(await said(h, 'good morning')).toEqual([]);
    expect(await said(h, 'no, for Friday')).toEqual(['linear_changes']);
  });

  it('gives the rules of the group beside its tools', async () => {
    const h = await createHarness();
    await privateCard(h, 'create_issue', ISSUE);

    await said(h, 'add Bek too');

    const content = h.model.requests.at(-1)!.messages.at(-1)!.content as Anthropic.ContentBlockParam[];
    expect((content[0] as { content: { tool_name: string }[] }).content.map((part) => part.tool_name)).toContain('create_issue');
    expect((content[1] as Anthropic.TextBlockParam).text).toContain('Make a task from a reply:');
  });
});
