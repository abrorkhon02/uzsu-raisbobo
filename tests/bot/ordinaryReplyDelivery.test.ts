import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { text } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness, type HarnessOptions } from '../helpers/harness';
import { MemoryStore } from '../helpers/memoryStore';
import { BOT_MENTION, groupText, privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const MEMBERS = -1001000000400;
const PAGES = { origin: 'rais.example.org', shortName: 'rais_app' };
const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 20, maxAnswerTokens: 400 },
};

async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const h = await createHarness({ register, ...options });
  h.tg.setStatus(MEMBERS, TG.stranger.id, 'member');
  return h;
}

/** The rows of the bot's own answers stored for a chat. */
async function answerRows(h: Harness, chatId: number): Promise<number> {
  const rows = await h.rawStore.searchChatMessages({ chatIds: [chatId], privateRows: { only: null }, terms: [], match: 'any', since: new Date(0), limit: 50, includeExecRows: true });
  return rows.filter((row) => row.bot === true).length;
}

/** Makes the model answer `reply` after running `during`, as a turn whose asker changes standing while it generates. */
function answerAfter(h: Harness, during: () => void, reply: string): void {
  h.model.script(() => {
    during();
    return Promise.resolve(text(reply));
  });
}

describe('an answer whose asker left within the membership cache window', () => {
  it('is not sent in a private chat to an exec who left the exec group while it was generated', async () => {
    const h = await harness();
    await h.app.access.tier(TG.amina.id);
    answerAfter(h, () => h.tg.setStatus(GROUP_ID, TG.amina.id, 'left'), 'The ladder is in the cellar.');

    await h.send(privateText(TG.amina, 'where is the ladder?'));

    expect(h.tg.messagesTo(TG.amina.id)).toEqual([]);
    expect(await answerRows(h, TG.amina.id)).toBe(0);
  });

  it('is not sent in a private chat to a member who left the members group while it was generated', async () => {
    const h = await harness();
    await h.app.access.tier(TG.stranger.id);
    answerAfter(h, () => h.tg.setStatus(MEMBERS, TG.stranger.id, 'left'), 'The ladder is in the cellar.');

    await h.send(privateText(TG.stranger, 'where is the ladder?'));

    expect(h.tg.messagesTo(TG.stranger.id)).toEqual([]);
    expect(await answerRows(h, TG.stranger.id)).toBe(0);
  });

  it('is not sent to the group when the asker left it while the answer was generated', async () => {
    const h = await harness();
    answerAfter(h, () => h.tg.setStatus(GROUP_ID, TG.amina.id, 'left'), 'The ladder is in the cellar.');

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} where is the ladder?`));

    expect(h.tg.messagesTo(GROUP_ID)).toEqual([]);
    expect(await answerRows(h, GROUP_ID)).toBe(0);
  });
});

describe('an answer sent in several pieces', () => {
  const links = Array.from({ length: 60 }, (_, i) => `[s${i}](https://linear.app/uzsu/issue/${'a'.repeat(70)}-${i})`).join(' ');

  it('stops after the first plain piece when the asker leaves right after it', async () => {
    const h = await harness();
    h.model.script(text(links));
    h.tg.failNext('sendMessage', 400, "Bad Request: can't parse entities: Unsupported start tag");
    let sends = 0;
    h.tg.onCall = (method) => {
      if (method !== 'sendMessage') return;
      sends += 1;
      if (sends === 2) h.tg.setStatus(GROUP_ID, TG.amina.id, 'left');
    };

    await h.send(privateText(TG.amina, 'list the issues'));

    expect(h.tg.messagesTo(TG.amina.id)).toHaveLength(1);
    expect(sends).toBe(2);
  });
});

describe('the page of a group answer', () => {
  const NOTES = Array.from({ length: 24 }, (_, i) => `- Note ${String(i).padStart(2, '0')}: padding that keeps the details long`).join('\n');
  const LONG = `**4 people, 2 things open**: catering and the poster.\n---details---\n**Notes**\n${NOTES}`;
  const ask = (h: Harness): Promise<void> => h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} who is on the Bonn team?`));
  const events = (h: Harness, event: string): number => h.logs.filter((line) => line.includes(`"event":"${event}"`)).length;

  it('is deleted when the answer was refused before its button message went out', async () => {
    const store = new MemoryStore();
    const h = await harness({ pages: PAGES, store });
    answerAfter(h, () => h.tg.setStatus(GROUP_ID, TG.amina.id, 'left'), LONG);

    await ask(h);

    expect(events(h, 'answer_page_created')).toBe(1);
    expect(events(h, 'answer_page_dropped')).toBe(1);
    expect(store.answerPages.size).toBe(0);
  });

  it('is kept when sending the button message failed without an answer from Telegram', async () => {
    const store = new MemoryStore();
    const h = await harness({ pages: PAGES, store });
    h.model.script(text(LONG));
    h.tg.throwNext('sendMessage');

    await ask(h);

    expect(events(h, 'answer_page_created')).toBe(1);
    expect(events(h, 'answer_page_dropped')).toBe(0);
    expect(store.answerPages.size).toBe(1);
  });
});

describe('an exec in a private chat whose exec group lookup fails', () => {
  /** Every lookup of the exec group fails from now on; the members group keeps answering. */
  function execGroupDown(h: Harness): void {
    h.tg.onCall = (method) => {
      if (method === 'getChatMember') h.tg.failNext('getChatMember', 500, 'Internal Server Error', GROUP_ID);
    };
  }

  it('is admitted at member rank and receives a member rank answer', async () => {
    const h = await harness();
    h.tg.setStatus(MEMBERS, TG.amina.id, 'member');
    execGroupDown(h);
    h.model.script(text('Members meet on Friday.'));

    await h.send(privateText(TG.amina, 'when do members meet?'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Members meet on Friday.']);
    const rows = await h.app.memory.dmHistory(TG.amina.id, null, 'member');
    expect(rows.filter((row) => row.bot).map((row) => row.text)).toEqual(['Members meet on Friday.']);
  });

  it('is refused an exec rank answer when the lookup fails while it is generated', async () => {
    const h = await harness();
    h.tg.setStatus(MEMBERS, TG.amina.id, 'member');
    answerAfter(h, () => execGroupDown(h), 'The budget is 40 000 EUR.');

    await h.send(privateText(TG.amina, 'what is the budget?'));

    expect(h.tg.messagesTo(TG.amina.id)).toEqual([]);
    expect(await answerRows(h, TG.amina.id)).toBe(0);
  });
});
