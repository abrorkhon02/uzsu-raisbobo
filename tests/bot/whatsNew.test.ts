import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { whatsNewMessage } from '../../src/copy';
import { latestNotes } from '../../src/patchNotes';
import { text } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma } from '../helpers/harness';
import { privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_MEMBERS = -1001000000400;
const REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  members: { dailyRequests: 5, maxAnswerTokens: 400 },
};

describe('/whatsnew', () => {
  it('answers an exec with the three newest notes, newest first, without a model call', async () => {
    const h = await createHarness();
    await h.send(privateText(TG.amina, '/whatsnew'));
    const sent = h.tg.messagesTo(TG.amina.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.text).toBe(whatsNewMessage(latestNotes(3)));
    expect(h.model.requests).toHaveLength(0);
  });

  it('does not answer a member with the notes: the text goes the ordinary question path', async () => {
    const h = await createHarness({ register: REGISTER });
    h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
    h.model.script(text('Ask me about UzSU.'));
    await h.send(privateText(TG.member, '/whatsnew'));
    const sent = h.tg.messagesTo(TG.member.id);
    expect(sent.map((message) => message.payload.text)).not.toContain(whatsNewMessage(latestNotes(3)));
    expect(h.model.requests).toHaveLength(1);
  });

  it('gives a stranger nothing', async () => {
    const h = await createHarness();
    await h.send(privateText(TG.stranger, '/whatsnew'));
    expect(h.tg.messagesTo(TG.stranger.id)).toHaveLength(0);
  });
});
