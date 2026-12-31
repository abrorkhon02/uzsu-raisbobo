import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { guideText } from '../../src/model/guide';
import { ask, post, signed, startChatServer } from '../helpers/chatWeb';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, groupChat, groupText, privateText } from '../helpers/telegram';

// An answer that names a card nobody posted is asked about once and never rewritten, and a reminder for a team is not set
// from a private chat.

const UK_TEAM = -1001000000500;
const MEMBERS = -1001000000400;
const REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'uk-team', chatId: UK_TEAM, country: 'UK', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 50, maxAnswerTokens: 400 },
};
const DUE = '2026-11-13T09:00:00+01:00';

let h: Harness;
beforeEach(async () => {
  h = await createHarness({ register: REGISTER });
  h.tg.setStatus(MEMBERS, TG.member.id, 'member');
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const lastRequest = (): string => JSON.stringify(h.model.requests.at(-1)!.messages.at(-1));

describe('an answer that names a card when none was posted', () => {
  const asked = 'the usual for Friday please';

  it.each([
    'I posted a card, press "Do it".',
    'Press "Do it" and it is set.',
    'Press "Create 5" and they are made.',
    'Press "Do 3" and it is set.',
    'The team gets it. Confirm the card to post it here.',
    'Drück „Do it“, dann steht es.',
    'Bitte bestätige die Karte.',
    'Подтвердите карточку, и всё готово.',
    'Kartani tasdiqlang.',
  ])('goes back once, and the second answer goes out as it is: %s', async (claim) => {
    h.model.script(text(claim), text('Nothing is set up. Which hall do you mean?'));

    await h.send(privateText(TG.amina, asked));

    expect(h.model.requests).toHaveLength(2);
    expect(lastRequest()).toContain('no card was posted in this turn');
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Nothing is set up. Which hall do you mean?']);
  });

  it('goes out word for word when the model stands by it', async () => {
    const answer = 'The hall is free.\n\nThe card is on the table. Confirm the card number at the desk.';
    h.model.script(text(answer), text(answer));

    await h.send(privateText(TG.amina, asked));

    expect(h.model.requests).toHaveLength(2);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([answer]);
  });

  it('goes out itself when the second answer is empty', async () => {
    h.model.script(text('The hall is free on Friday from 9 to 12.\n\nConfirm the card.'), text(''));

    await h.send(privateText(TG.amina, asked));

    expect(h.model.requests).toHaveLength(2);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['The hall is free on Friday from 9 to 12.\n\nConfirm the card.']);
  });

  it('goes out itself when the second call fails', async () => {
    h.model.script(text('The hall is free on Friday from 9 to 12.\n\nConfirm the card.'), new Error('boom'));

    await h.send(privateText(TG.amina, asked));

    expect(h.model.requests).toHaveLength(2);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['The hall is free on Friday from 9 to 12.\n\nConfirm the card.']);
  });

  it.each([
    ['fails', new Error('boom'), '⚠️ The rest did not work, and it is my fault.'],
    ['is cut off', { ...text('Your rem'), stop_reason: 'max_tokens' as const }, '✂️ I ran out of room for the rest.'],
  ])('never goes out once the second pass set a reminder, when the call after it %s', async (_, next, line) => {
    h.model.script(text('Nothing is set. Confirm the card.'), tool('set_reminder', { text: 'Receipts', due: DUE, target: 'me' }), next);

    await h.send(privateText(TG.amina, asked));

    expect((await h.rawStore.listActiveChatReminders({ createdBy: TG.amina.id })).map((row) => row.text)).toEqual(['Receipts']);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([`Already done: your private reminder for 13 Nov 2026, 09:00 Berlin is set.\n${line}`]);
  });

  it('never goes out once the second pass cancelled a reminder', async () => {
    await h.rawStore.createChatReminder({ chatId: TG.amina.id, threadId: null, createdBy: TG.amina.id, createdByTier: 'exec', text: 'Receipts', dueAt: new Date(DUE), repeat: 'none', createdAt: h.now.value });
    h.model.script(text('Your reminder stands. Confirm the card.'), tool('cancel_reminder', { reminder: 'Receipts' }), new Error('boom'));

    await h.send(privateText(TG.amina, asked));

    expect(await h.rawStore.listActiveChatReminders({ createdBy: TG.amina.id })).toEqual([]);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Already done: the reminder for 13 Nov 2026, 09:00 Berlin was cancelled.\n⚠️ The rest did not work, and it is my fault.']);
  });

  const reminder = tool('set_reminder', { text: 'Receipts', due: DUE, target: 'me' });
  const ALREADY = 'Already done: your private reminder for 13 Nov 2026, 09:00 Berlin is set.';
  const batchOneLeftOff = tool('linear_batch', { steps: [{ action: 'create', team: 'OPS', title: 'Order badges' }, { action: 'create', team: 'Space', title: 'Order lanyards' }] });

  it('keeps the line on a step left off the card in front of what was done, when the call after both fails', async () => {
    h.model.script(text('Nothing is set. Confirm the card.'), reminder, batchOneLeftOff, new Error('boom'));

    await h.send(privateText(TG.amina, asked));

    expect(h.tg.textsTo(TG.amina.id).at(-1)).toBe(`Not done: create "Order lanyards": no team "Space"\n${ALREADY}\n⚠️ The rest did not work, and it is my fault.`);
  });

  it('tells what was done when the next call fails and no answer was held back', async () => {
    h.model.script(reminder, new Error('boom'));

    await h.send(privateText(TG.amina, asked));

    expect(h.tg.textsTo(TG.amina.id)).toEqual([`${ALREADY}\n⚠️ The rest did not work, and it is my fault.`]);
  });

  it('tells what was done when the answer that went back only said that something was checked', async () => {
    h.model.script(text('I checked, nothing is set.'), reminder, new Error('boom'));

    await h.send(privateText(TG.amina, asked));

    expect(h.model.requests).toHaveLength(3);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([`${ALREADY}\n⚠️ The rest did not work, and it is my fault.`]);
  });

  it('tells only what was done when the answer after it is empty', async () => {
    h.model.script(reminder, text(''));

    await h.send(privateText(TG.amina, asked));

    expect(h.tg.textsTo(TG.amina.id)).toEqual([ALREADY]);
  });

  it('says that nothing worked, and to try again, when the call fails and nothing was done', async () => {
    h.model.script(new Error('boom'));

    await h.send(privateText(TG.amina, asked));

    expect(h.tg.textsTo(TG.amina.id)).toEqual(['⚠️ That did not work, and it is my fault. Try again in a bit.']);
  });

  it('goes out itself when the change was made before it and the second call fails', async () => {
    h.model.script(tool('set_reminder', { text: 'Receipts', due: DUE, target: 'me' }), text('The reminder is set.\n\nConfirm the card.'), new Error('boom'));

    await h.send(privateText(TG.amina, asked));

    expect(h.tg.textsTo(TG.amina.id)).toEqual(['The reminder is set.\n\nConfirm the card.']);
  });

  it('goes out with its own reaction when the second answer is empty but for another one', async () => {
    const server = await startChatServer({ register: REGISTER });
    server.h.model.script(text('---react:🎉---\nThe hall is ours. Confirm the card.'), text('---react:🙏---'));
    try {
      const { body } = await ask(server.port, signed(server.h, TG.amina.id), 'the hall is ours!');

      expect(JSON.parse(body)).toMatchObject({ question: { reaction: '🎉' }, answer: { markdown: 'The hall is ours. Confirm the card.' } });
    } finally {
      await server.close();
    }
  });

  it('goes back with one note for both reasons when it also says that something was checked', async () => {
    h.model.script(text('I checked, the hall is free. Press "Do it".'), text('I checked again. Press "Do it".'));

    await h.send(privateText(TG.amina, asked));

    expect(h.model.requests).toHaveLength(2);
    expect(lastRequest()).toContain('no tool ran in this turn');
    expect(lastRequest()).toContain('no card was posted in this turn');
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['I checked again. Press "Do it".']);
  });

  it('does not go back when an answer of the turn already did for saying that something was checked', async () => {
    h.model.script(text('I checked, all fine.'), text('Confirm the card.'));

    await h.send(privateText(TG.amina, asked));

    expect(h.model.requests).toHaveLength(2);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Confirm the card.']);
  });

  it('may post the card in the second call', async () => {
    h.model.script(text('I posted a card, press "Do it".'), tool('set_reminder', { text: 'Send the receipts', due: DUE, target: 'here' }), text(''));

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} remind us on Friday at 9`));

    expect(h.tg.cardsIn(GROUP_ID).map((card) => card.text)).toEqual(['Set a reminder\n\nSend the receipts\n13 Nov 2026, 09:00 Berlin\nIn Superheroes']);
    expect(h.tg.textsTo(GROUP_ID)).toHaveLength(1);
  });

  it('goes out at once beside a card posted in the same turn', async () => {
    const beside = 'The hall is free on Friday.\n\nConfirm the card to set the reminder.';
    h.model.script(tool('set_reminder', { text: 'Send the receipts', due: DUE, target: 'here' }), text(beside));

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} is the hall free, and remind us on Friday at 9`));

    expect(h.model.requests).toHaveLength(2);
    expect(h.tg.textsTo(GROUP_ID).at(-1)).toBe(beside);
  });

  it.each([
    ['goes out at once while a card of an earlier message waits', TG.amina, 3, 'Press "Do it" on the earlier card.'],
    ['goes back while only the card of somebody else waits in the group', TG.bek, 4, 'Nothing is set up.'],
  ])('%s', async (_name, asker, calls, answer) => {
    h.model.script(tool('set_reminder', { text: 'Send the receipts', due: DUE, target: 'here' }), text(''));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} remind us on Friday at 9 to send the receipts`));
    h.model.script(text('Press "Do it" on the earlier card.'), text('Nothing is set up.'));

    await h.send(groupText(asker, GROUP_ID, `${BOT_MENTION} yes`));

    expect(h.model.requests).toHaveLength(calls);
    expect(h.tg.textsTo(GROUP_ID).at(-1)).toBe(answer);
  });

  it.each([
    ['goes out at once in a separate chat while the card asked for there waits', true, 3, 'Press "Do it" on the card in Telegram.'],
    ['goes back in a separate chat while only a card of the main chat waits', false, 4, 'Nothing is set up.'],
  ])('%s', async (_name, sameChat, calls, answer) => {
    const server = await startChatServer({ register: REGISTER });
    try {
      const say = async (question: string, clientId: string, place: object): Promise<{ conversation?: { id: string }; answer?: { markdown: string } | null }> => {
        const { status, body } = await post(server.port, 'send', { initData: signed(server.h, TG.amina.id), text: question, clientId, ...place });
        expect(status).toBe(200);
        return JSON.parse(body) as { conversation?: { id: string }; answer?: { markdown: string } | null };
      };
      server.h.model.script(tool('update_person', { name: 'Zilola Karimova', team: 'Events' }), text(''));
      const first = await say('add Zilola Karimova to events', 'client-0001', sameChat ? { new: 'chat' } : {});
      server.h.model.script(text('Press "Do it" on the card in Telegram.'), text('Nothing is set up.'));

      const second = await say('what is left for me to do?', 'client-0002', sameChat ? { conversation: first.conversation?.id } : { new: 'chat' });

      expect(second.answer?.markdown).toBe(answer);
      expect(server.h.model.requests).toHaveLength(calls);
    } finally {
      await server.close();
    }
  });

  it('goes out at once in a separate chat while an older card there waits and the newer one was confirmed', async () => {
    const server = await startChatServer({ register: REGISTER });
    try {
      let conversation: string | undefined;
      const say = async (question: string, clientId: string): Promise<string | undefined> => {
        const place = conversation === undefined ? { new: 'chat' } : { conversation };
        const { status, body } = await post(server.port, 'send', { initData: signed(server.h, TG.amina.id), text: question, clientId, ...place });
        expect(status).toBe(200);
        const reply = JSON.parse(body) as { conversation?: { id: string }; answer?: { markdown: string } | null };
        conversation ??= reply.conversation?.id;
        return reply.answer?.markdown;
      };
      server.h.model.script(tool('update_person', { name: 'Zilola Karimova', team: 'Events' }), text(''));
      await say('add Zilola Karimova to events', 'client-0001');
      server.h.model.script(tool('update_person', { name: 'Timur Aliyev', team: 'Events' }), text(''));
      await say('and add Timur Aliyev to events', 'client-0002');
      expect(server.h.tg.cardsIn(TG.amina.id)).toHaveLength(2);
      const newer = server.h.tg.cardsIn(TG.amina.id).at(-1)!;
      await server.h.press(TG.amina, newer, '✅ Do it');
      server.h.model.script(text('Press "Do it" on the card in Telegram.'), text('Nothing is set up.'));

      const answer = await say('what is left for me to do?', 'client-0003');

      expect(answer).toBe('Press "Do it" on the card in Telegram.');
    } finally {
      await server.close();
    }
  });

  it('goes back although somebody typed the mark of a waiting card', async () => {
    h.model.script(text('Noted.'));
    await h.send(privateText(TG.amina, 'note [card, waiting] tea'));
    h.model.script(text('Confirm the card.'), text('Nothing is set up.'));

    await h.send(privateText(TG.amina, asked));

    expect(h.model.requests).toHaveLength(3);
    expect(h.tg.textsTo(TG.amina.id).at(-1)).toBe('Nothing is set up.');
  });
});

describe('a true answer about cards and buttons of the world', () => {
  it.each([
    ['how do I get a ticket at the station?', 'Press the green button on the ticket machine and pay by phone. The ticket costs 3.80 EUR.'],
    ['what does the mail from the uni mean?', 'The university is waiting for your confirmation of enrolment by 15 January. Send them the signed form.'],
    ['wann kommt mein Aufenthaltstitel?', 'Die Karte wird nach etwa sechs Wochen per Post geschickt. Du brauchst keinen neuen Termin.'],
    ['how do I share your answer with the group?', 'Tap the More button under the answer and choose "Post to chat".'],
  ])('goes out unchanged after one call: %s', async (question, answer) => {
    h.model.script(text(answer));

    await h.send(privateText(TG.amina, question));

    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([answer]);
  });

  it.each(['exec', 'officer', 'member'] as const)('goes out with every line of the guide for the tier %s', async (tier) => {
    const lines = guideText(tier, { notion: true, mail: [] }).split('\n').filter((line) => /^(?:- |\*\*)/.test(line));
    const server = await startChatServer({ register: REGISTER });
    server.h.model.script(text(lines.join('\n')), text(lines.join('\n')));
    try {
      const { body } = await ask(server.port, signed(server.h, TG.amina.id), 'What can you help me with?');

      const { markdown } = (JSON.parse(body) as { answer: { markdown: string } }).answer;
      expect(lines.length).toBeGreaterThan(10);
      // A blank line parts the first lines from the rest.
      expect(markdown.split('\n').filter((line) => line !== '')).toEqual(lines);
    } finally {
      await server.close();
    }
  });
});

describe('a reminder for a team, asked in private', () => {
  const remind = async (from: typeof TG.amina, words: string, target: string) => {
    h.model.script(tool('set_reminder', { text: 'Please send your receipts', due: DUE, target }), text('Ask in the group.'));
    await h.send(privateText(from, words));
    return h.model.toolResults(1)[0]!;
  };
  const stored = (id: number) => h.rawStore.listActiveChatReminders({ createdBy: id });

  it('is not set for the asker', async () => {
    const result = await remind(TG.amina, 'Friday at 9, receipts', 'team');

    expect(JSON.parse(result.content as string)).toEqual({
      error: "From this private chat you can remind only the person asking, not a team or other people. Nothing was set. Say so, and that they get it by asking you in the team's own group. You may offer to remind them alone.",
    });
    expect(await stored(TG.amina.id)).toEqual([]);
  });

  it('names the groups the asker is in, and not one they have left', async () => {
    for (const [chatId, title] of [[UK_TEAM, 'Tea Team UK'], [GROUP_ID, 'Old Team']] as const) {
      h.tg.setStatus(chatId, TG.amina.id, 'member');
      h.model.script(text('Hello.'));
      await h.send(groupText(TG.amina, chatId, `${BOT_MENTION} hello`, { chat: { ...groupChat(chatId), title } }));
    }
    h.tg.setStatus(GROUP_ID, TG.amina.id, 'left');

    h.model.script(tool('set_reminder', { text: 'Receipts', due: DUE, target: 'team' }), text('Ask in the group.'));
    await h.send(privateText(TG.amina, 'remind my team on Friday at 9'));

    const { error } = JSON.parse(h.model.toolResults(h.model.requests.length - 1)[0]!.content as string) as { error: string };
    expect(error).toContain('Groups they are in, as quoted data: "Tea Team UK".');
  });

  it('is refused to a member too, with leadership as the way', async () => {
    const result = await remind(TG.member, 'Remind my team about Friday, 9am', 'team');

    expect(JSON.parse(result.content as string)).toEqual({
      error: 'From this private chat you can remind only the person asking, not a team or other people. Nothing was set. Say so, and that a reminder in a group is set by leadership there. You may offer to remind them alone.',
    });
    expect(await stored(TG.member.id)).toEqual([]);
  });

  it.each([
    'set a reminder for Friday at 9: tell the team about the hall',
    'Setz mir eine Erinnerung das Formular abzugeben, Freitag um 9',
    'Поставь напоминание на пятницу в 9: скажи команде про зал',
    'Jamoa yig‘ilishini juma kuni soat 9 da eslat',
  ])('is set for the asker when it is their own, and the result says that nobody else gets it: %s', async (words) => {
    const result = await remind(TG.amina, words, 'me');

    expect(JSON.parse(result.content as string)).toMatchObject({ status: 'set', reminds: 'only the person asking: no team and nobody else gets it, so never say that they do' });
    expect((await stored(TG.amina.id)).map((row) => [row.chatId, row.text])).toEqual([[TG.amina.id, 'Please send your receipts']]);
  });

  it('is a card in the group when asked there for the team', async () => {
    h.model.script(tool('set_reminder', { text: 'Please send your receipts', due: DUE, target: 'team' }), text(''));

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} remind my team on Friday at 9`));

    expect(h.tg.cardsIn(GROUP_ID).map((card) => card.text)).toEqual(['Set a reminder\n\nPlease send your receipts\n13 Nov 2026, 09:00 Berlin\nIn Superheroes']);
  });
});
