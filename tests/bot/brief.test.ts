import { afterAll, describe, expect, it } from 'vitest';
import type { BriefProvider } from '../../src/brief/types';
import { text } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, groupText, privateText } from '../helpers/telegram';

const BRIEF: BriefProvider = {
  build: () =>
    Promise.resolve({
      message: { summary: '<b>MORNING BRIEF</b>', details: [], linearUrl: null },
      card: { markdown: 'brief', urls: new Set() },
      counts: { overdue: 0, dueToday: 0, dueSoon: 0, stuck: 0, pulls: 0, failingCi: 0, healthDown: 0 },
      tasksRead: true,
    }),
};

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

describe('/brief', () => {
  it('gives the owner the brief in private chat, without a model call', async () => {
    const h: Harness = await createHarness({ brief: BRIEF, briefTelegramId: TG.amina.id });

    await h.send(privateText(TG.amina, '/brief'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual(['MORNING BRIEF']);
    expect(h.tg.messagesTo(TG.amina.id).map((c) => c.payload.parse_mode)).toEqual(['HTML']);
    expect(h.model.requests).toHaveLength(0);
  });

  it('gives another allowed person the ordinary model answer', async () => {
    const h = await createHarness({ brief: BRIEF, briefTelegramId: TG.amina.id });
    h.model.script(text('Ask Amina about the brief.'));

    await h.send(privateText(TG.bek, '/brief'));

    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(TG.bek.id)).toEqual(['Ask Amina about the brief.']);
  });

  it('says nothing for /brief when the brief is off', async () => {
    const h = await createHarness();

    await h.send(privateText(TG.amina, '/brief'));

    expect(h.tg.visibleCalls()).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('treats /brief in the group as an ordinary message', async () => {
    const h = await createHarness({ brief: BRIEF, briefTelegramId: TG.amina.id });
    h.model.script(text('The group answer.'));

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} /brief`));

    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(GROUP_ID)).toEqual(['The group answer.']);
  });
});
