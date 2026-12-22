import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, groupChat, groupText, privateText } from '../helpers/telegram';

// A card, a button or a confirmation is named only when a card was posted in the turn, and a reminder for a team is never
// set for the asker alone.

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

const said = (id: number): string => h.tg.textsTo(id).join('\n');
const lastRequest = (): string => JSON.stringify(h.model.requests.at(-1)!.messages.at(-1));

describe('an answer that names a card nobody posted', () => {
  it.each([
    'The team gets it. Confirm the card to post it here.',
    'Done, press "Do it" to set it.',
    'I posted a card for the team.',
    'Bitte bestätige die Karte.',
    'Die Karte wartet auf dich.',
    'Drück auf den Knopf, dann steht es.',
    'Подтвердите карточку, и всё готово.',
    'Нажмите кнопку ниже.',
    'Kartani tasdiqlang.',
    'Tugmani bosing.',
  ])('sends back "%s" and sends the second answer', async (claim) => {
    h.model.script(text(claim), text('That is not set up.'));

    await h.send(privateText(TG.amina, 'the usual for Friday please'));

    expect(h.model.requests).toHaveLength(2);
    expect(lastRequest()).toContain('no card was posted in this turn');
    expect(said(TG.amina.id)).toBe('That is not set up.');
  });

  it.each([
    ['The hall is free.\n\nThe team gets the reminder. Confirm the card to post it here.', 'The hall is free.\n\nNothing is set up yet, no card was posted.'],
    ['Der Saal ist frei.\n\nBestätige die Karte. Drück auf den Knopf.', 'Der Saal ist frei.\n\nEs ist noch nichts eingerichtet, es gibt keine Karte.'],
    ['Зал свободен.\n\nПодтвердите карточку.', 'Зал свободен.\n\nПока ничего не настроено, карточки нет.'],
    ['Zal bu kun uchun bo‘sh.\n\nKartani tasdiqlang.', 'Zal bu kun uchun bo‘sh.\n\nHali hech narsa sozlanmadi, karta yo‘q.'],
  ])('replaces the paragraph of the claim when the second answer repeats it: %s', async (claim, shown) => {
    h.model.script(text(claim), text(claim));

    await h.send(privateText(TG.amina, 'the usual for Friday please'));

    expect(h.model.requests).toHaveLength(2);
    expect(said(TG.amina.id)).toBe(shown);
  });

  it('says it once when several paragraphs claim a card, and keeps the others', async () => {
    const claim = 'The team gets the reminder. Confirm the card.\n\nThe hall is free.\n\nPress the button below.\n\nBring tea.';
    h.model.script(text(claim), text(claim));

    await h.send(privateText(TG.amina, 'the usual for Friday please'));

    expect(said(TG.amina.id)).toBe('Nothing is set up yet, no card was posted.\n\nThe hall is free.\n\nBring tea.');
  });

  it('keeps the details under a summary whose paragraph is replaced', async () => {
    const claim = 'The team gets it. Confirm the card.\n---details---\nThe hall is booked.';
    h.model.script(text(claim), text(claim));

    await h.send(privateText(TG.amina, 'the usual for Friday please'));

    expect(said(TG.amina.id)).toContain('Nothing is set up yet, no card was posted.');
    expect(said(TG.amina.id)).toContain('The hall is booked.');
    expect(said(TG.amina.id)).not.toContain('The team gets it');
  });

  it.each(['how do your cards work?', 'wie funktionieren deine Karten?', 'what is that button for?'])('sends the answer back once but never replaces it when asked about them: %s', async (words) => {
    const answer = 'I post a card. Press its button and the change is made.';
    h.model.script(text(answer), text(answer));

    await h.send(privateText(TG.amina, words));

    expect(h.model.requests).toHaveLength(2);
    expect(said(TG.amina.id)).toBe(answer);
  });

  it.each(['can you do it for Friday?', 'my residence card came, the usual for Friday please'])('still replaces the claim when the person speaks of no card of this kind: %s', async (words) => {
    h.model.script(text('Press the button below.'), text('Press the button below.'));

    await h.send(privateText(TG.amina, words));

    expect(said(TG.amina.id)).toBe('Nothing is set up yet, no card was posted.');
  });

  it('lets an answer name the card posted in the same turn', async () => {
    const beside = 'The hall is free on Friday.\n\nConfirm the card to set the reminder.';
    h.model.script(tool('set_reminder', { text: 'Send the receipts', due: DUE, target: 'here' }), text(beside));

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} is the hall free, and remind us on Friday at 9`));

    expect(h.model.requests).toHaveLength(2);
    expect(h.tg.textsTo(GROUP_ID).at(-1)).toBe(beside);
  });

  it('lets an answer name the button to the own details posted in the same turn', async () => {
    h = await createHarness({ register: REGISTER, pages: { origin: 'rais.example.org', shortName: 'rais_app' } });
    h.model.script(tool('open_my_details', {}), text('Press the button below.'));

    await h.send(privateText(TG.amina, 'i want to change my email'));

    expect(h.model.requests).toHaveLength(2);
    expect(said(TG.amina.id)).toContain('Press the button below.');
  });

  it('keeps the line of what was not done under a claim that is replaced', async () => {
    const claim = 'The team gets it. Confirm the card.\nNot done: the poster, no page names it.';
    h.model.script(text(claim), text(claim));

    await h.send(privateText(TG.amina, 'set up the receipts and the poster'));

    expect(said(TG.amina.id)).toBe('Nothing is set up yet, no card was posted.\nNot done: the poster, no page names it.');
  });

  it('drops only the claim when a private reminder was set in the turn, and keeps the time beside it', async () => {
    const claim = 'Friday at 9. Confirm the card.';
    h.model.script(tool('set_reminder', { text: 'Send the receipts', due: DUE, target: 'me' }), text(claim), text(claim));

    await h.send(privateText(TG.amina, 'remind me on Friday at 9 to send the receipts'));

    expect(said(TG.amina.id)).toBe('Friday at 9.');
  });

  it('lets an answer name the card of an earlier message that still waits', async () => {
    h.model.script(tool('set_reminder', { text: 'Send the receipts', due: DUE, target: 'here' }), text(''));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} remind us on Friday at 9 to send the receipts`));
    h.model.script(text('Press "Do it" on the card.'), text('Press "Do it" on the earlier card.'));

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} yes`));

    expect(h.tg.textsTo(GROUP_ID).at(-1)).toBe('Press "Do it" on the earlier card.');
  });

  it.each([
    'Your residence card is ready within a week. The card is sent by post.',
    'Die Gesundheitskarte kommt per Post, die Karte wird in zwei Wochen geschickt.',
    'Click the Apply button on the website.',
    'There is no card for this, so nothing waits for you.',
    'Bring the tea and the cake.',
  ])('leaves alone "%s"', async (answer) => {
    h.model.script(text(answer));

    await h.send(privateText(TG.amina, 'what now?'));

    expect(h.model.requests).toHaveLength(1);
    expect(said(TG.amina.id)).toBe(answer);
  });
});

describe('a reminder for a team, asked in private', () => {
  const remind = async (from: typeof TG.amina, words: string, target: string) => {
    h.model.script(tool('set_reminder', { text: 'Please send your receipts', due: DUE, target }), text('Ask in the group.'));
    await h.send(privateText(from, words));
    return h.model.toolResults(1)[0]!;
  };
  const stored = (id: number) => h.rawStore.listActiveChatReminders({ createdBy: id });

  it.each([
    ['Remind my team about Friday, 9am', 'me'],
    ['9am, tell them to send receipts', 'me'],
    ['Erinnere mein Team am Freitag um 9', 'here'],
    ['Напомни команде в пятницу в 9', 'me'],
    ['Jamoamga juma kuni 9 da eslat', 'me'],
    ['Friday at 9, receipts', 'team'],
  ])('is not set for the asker: %s, target %s', async (words, target) => {
    const result = await remind(TG.amina, words, target);

    expect(result.is_error).toBe(true);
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
    const result = await remind(TG.member, 'Remind my team about Friday, 9am', 'me');

    expect(JSON.parse(result.content as string)).toEqual({
      error: 'From this private chat you can remind only the person asking, not a team or other people. Nothing was set. Say so, and that a reminder in a group is set by leadership there. You may offer to remind them alone.',
    });
    expect(await stored(TG.member.id)).toEqual([]);
  });

  it.each(['Remind me to tell my team about Friday, 9am', 'Remind me on Friday at 9, then I tell them the room', 'Set a reminder for 9am to tell them about Friday', 'Erinnere mich Freitag um 9 an das Team'])('is still set for the asker when it is theirs: %s', async (words) => {
    const result = await remind(TG.amina, words, 'me');

    expect(result.is_error).toBeUndefined();
    expect((await stored(TG.amina.id)).map((row) => row.text)).toEqual(['Please send your receipts']);
  });

  it('is a card in the group when asked there for the team', async () => {
    h.model.script(tool('set_reminder', { text: 'Please send your receipts', due: DUE, target: 'team' }), text(''));

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} remind my team on Friday at 9`));

    expect(h.tg.cardsIn(GROUP_ID).map((card) => card.text)).toEqual(['Set a reminder\n\nPlease send your receipts\n13 Nov 2026, 09:00 Berlin\nIn Superheroes']);
  });
});
