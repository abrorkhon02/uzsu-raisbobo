import type { Message } from 'grammy/types';
import { describe, expect, it } from 'vitest';
import { caseLines, feedbackCopy, QUESTIONS, readerLines } from '../../src/feedback/copy';
import { belongingOf, type Belonging, type Expected } from '../../src/feedback/ownership';
import { asWritten, concerned } from '../../src/feedback/people';
import { readerCard } from '../../src/feedback/readerCard';
import type { RegisterPerson } from '../../src/store/types';
import { BOT_INFO, groupText, photoMessage, plainText, privateChat, privateText, user, type Extra } from '../helpers/telegram';

// Which messages belong to feedback, and whom a written name means.

const BEK = user(7002, 'Bek', 'bekzod_n');
const GROUP = -100200;
const WRITTEN = 'The boats were late';
const DRAFT = `💬 Feedback · Germany\nConcerns: nobody in particular\nSeen by: Amina Testova\n${WRITTEN}`;
const REF = 'UZ-4K2P';
const CASE_CARD = plainText(
  readerCard(
    { id: '1', reference: REF, anonymous: true, kind: 'PERSON', country: 'UK', status: 'RECEIVED', body: WRITTEN, submittedOn: '2026-11-08', submittedAt: null, closedOn: null, route: 'star', subjects: [], subjectNames: [], sender: null, events: [] },
    { concerned: ['Bek Testova'], others: ['Admin Testova'] },
  ).text,
);

const said = (text: string, extra: Extra = {}): Message => privateText(BEK, text, extra).message!;
const inGroup = (text: string): Message => groupText(BEK, GROUP, text).message!;
const captioned = (caption: string): Message => photoMessage(BEK, privateChat(BEK), [{ id: 'photo-1', size: 10, width: 10 }], caption).message!;
const forwarded = (text: string): Message => said(text, { forward_origin: { type: 'hidden_user', sender_user_name: 'Somebody', date: 0 } });
const replyTo = (answered: Extra): Message => said('did they read it?', { reply_to_message: { message_id: 31, date: 0, chat: privateChat(BEK), ...answered } });

const nothing: Expected = { text: false, name: false, taken: [] };
const awaitsText: Expected = { ...nothing, text: true };
const awaitsName: Expected = { ...nothing, name: true };
const reply: Belonging = { as: 'reply' };
const toCard: Belonging = { as: 'to_card' };
const command = (text: string | null): Belonging => ({ as: 'command', text });
const none = (otherCommand = false): Belonging => ({ as: 'none', otherCommand });

describe('a message is to feedback', () => {
  it.each<[string, Message, Belonging, Expected?]>([
    ['the command alone', said('/feedback'), command('')],
    ['the command with a text', said('/feedback The boats were late'), command(WRITTEN)],
    ['the command with a colon', said('/feedback: The boats were late'), command(WRITTEN)],
    ['the command with a comma and a dash', said('/Feedback, \u2013 The boats were late'), command(WRITTEN)],
    ['the command after a mention of the bot', said(`@${BOT_INFO.username} /feedback The boats were late`), command(WRITTEN)],
    ['the command after a mention of somebody else', said('@other_bot /feedback The boats were late'), none()],
    ['a longer word that starts like the command', said('/feedbackx'), none(true)],
    ['the command for this bot in a group', inGroup(`/feedback@${BOT_INFO.username} The boats were late`), command(WRITTEN)],
    ['the command for another bot in a group', inGroup('/feedback@other_bot The boats were late'), none(true)],
    ['the command as a caption', captioned('/feedback The boats were late'), command(null)],
    ['a text that was asked for', said(WRITTEN), { as: 'text', text: WRITTEN }, awaitsText],
    ['a name that was asked for', said('Amina'), { as: 'name', text: 'Amina' }, awaitsName],
    ['a photo while a text is asked for', captioned('Look'), { as: 'text', text: null }, awaitsText],
    ['another command while a text is asked for', said('/help'), none(true), awaitsText],
    ['the own command, forwarded', forwarded('/feedback The boats were late'), reply],
    ['a case card, forwarded', forwarded(CASE_CARD), reply],
    ['a case card passed on without its author', said(CASE_CARD), reply],
    ['an answer to the own command', replyTo({ text: '/feedback The boats were late' }), reply],
    ['an answer to a caption with the command', replyTo({ caption: '/feedback The boats were late' }), reply],
    ['an answer to a draft card', replyTo({ text: plainText(DRAFT) }), reply],
    ['an answer to the line after Send', replyTo({ text: 'Sent. Your case is UZ-4K2P.' }), reply],
    ['an answer to the line with the access key', replyTo({ text: 'Sent anonymously. Your access key, shown only once:\nAAAA-BBBB' }), reply],
    ['the key of a case, sent back', said('My key is 4k2p-7XQ1-aaaa-Z09B, was it read?'), reply],
    ['the key of a case while a text is asked for', said('4K2P-7XQ1-AAAA-Z09B'), reply, awaitsText],
    ['an answer to the key of a case', replyTo({ text: '4K2P-7XQ1-AAAA-Z09B' }), reply],
    ['the key of a case with spaces', said('My key is 4k2p 7XQ1 aaaa Z09B'), reply],
    ['the key of a case without dashes', said('4K2P7XQ1AAAAZ09B'), reply],
    ['words and years of four characters', said('from June 2025 till June 2026 they were late'), none()],
    ['a part of a longer number', said('Order 123e4567-e89b-12d3-a456-426614174000'), none()],
    ['an answer to a text taken before', replyTo({ text: WRITTEN }), reply, { ...nothing, taken: [31] }],
    ['an answer to another message', replyTo({ text: WRITTEN }), none()],
    ['any other text', said(WRITTEN), none()],
  ])('%s', (_what, message, expected, asked) => {
    expect(belongingOf(message, BOT_INFO, asked)).toEqual(expected);
  });
});

describe('every message of Rais about a sent case', () => {
  const asked = (action: keyof typeof QUESTIONS): string => `Bek\n${QUESTIONS[action](REF)}`;
  const answer = (action: keyof typeof QUESTIONS): Belonging => ({ as: 'answer', action, reference: 'UZ-4K2P', text: 'did they read it?' });

  it.each<[string, string, Belonging]>([
    ['the card', CASE_CARD, toCard],
    ['the question for the result', asked('IMPLEMENTED'), answer('IMPLEMENTED')],
    ['the question for the reason', asked('DECLINED'), answer('DECLINED')],
    ['the question for a reply', asked('REPLY'), answer('REPLY')],
    ['the question for a note', asked('NOTE'), answer('NOTE')],
    // The sender wrote the last line, so an answer to it must not close another case.
    ['the notice of an addition', `${caseLines.added(REF)}\n\n${WRITTEN}\n${QUESTIONS.DECLINED('UZ-9999')}`, toCard],
    ['the notice of a withdrawal', caseLines.withdrew(REF), toCard],
    ['the line about a closed case', caseLines.closed(REF), toCard],
    ['the line about the access', readerLines.notAvailable, toCard],
    ['the line about the buttons', readerLines.useButtons, toCard],
    ['the line about an answer without text', readerLines.textOnly, toCard],
    ['the line about a long answer', readerLines.tooLong(801), toCard],
    ['the line about an answer that was not saved', readerLines.notSaved, toCard],
    ['the line to an anonymous administrator', readerLines.anonymousAdmin, toCard],
    ['the line to the operator about a card', feedbackCopy.uncertain(REF, 'star', 1), reply],
    ['the line to the operator about the readers', feedbackCopy.operator, reply],
  ])('is known when it is answered in private or in a group, and when it is passed on: %s', (_what, sent, expected) => {
    const answered = { message_id: 31, date: 0, chat: privateChat(BEK), from: BOT_INFO, text: sent };
    expect(belongingOf(replyTo(answered), BOT_INFO)).toEqual(expected);
    expect(belongingOf(groupText(BEK, GROUP, 'did they read it?', { reply_to_message: answered }).message!, BOT_INFO)).toEqual(expected);
    expect(belongingOf(said(sent, { forward_origin: { type: 'user', sender_user: BOT_INFO, date: 0 } }), BOT_INFO)).toEqual(reply);
  });

  it.each<[string, Message, Belonging]>([
    ['a question that somebody else wrote', replyTo({ from: BEK, text: asked('DECLINED') }), toCard],
    ['the words of such a line from somebody else', replyTo({ from: BEK, text: 'Not available' }), none()],
    ['an answer that holds an access key', said('Their key is 4K2P-7XQ1-AAAA-Z09B', { reply_to_message: { message_id: 31, date: 0, chat: privateChat(BEK), from: BOT_INFO, text: asked('NOTE') } }), reply],
  ])('is not mistaken: %s', (_what, message, expected) => {
    expect(belongingOf(message, BOT_INFO)).toEqual(expected);
  });
});

describe('a written name', () => {
  const global = [
    { telegramId: 1, name: 'Amina Testova' },
    { telegramId: 2, name: 'Olim Karimov' },
    { telegramId: 3, name: null },
  ];
  const aboutGlobal = [
    { telegramId: 4, name: 'Bek Testova' },
    { telegramId: 5, name: 'Dilnoza Rahimova' },
    { telegramId: 6, name: null },
  ];
  const meant = (...ids: (number | null)[]) => ids.map((telegramId) => ({ telegramId, country: null }));

  it.each<[string, string, (number | null)[]]>([
    ['one matching word of the two', 'Amina opa', [1, 3, 6]],
    ['a word of address alone', 'opa', [null]],
    ['the first three letters of a word', 'Ami', [1, 3, 6]],
    ['two letters', 'Am', [null]],
    ['the end of a word', 'mina', [null]],
    ['a word that a reader of such feedback shares', 'Bek Testova', [1, 3, 4, 6]],
    ['the name of such a reader alone', 'Dilnoza', [null]],
    ['other case and accents', 'AM\u00CDNA', [1, 3, 6]],
    ['two of them', 'Amina and Olim', [1, 2, 3, 6]],
  ])('means these people by %s: %j', (_what, written, ids) => {
    expect(asWritten(written, { global, aboutGlobal })).toEqual({ name: written, subjects: meant(...ids), nameTravels: true });
  });

  it('counts besides an account that only a username gave', () => {
    const entry = { name: 'Amina Linear', telegramId: 9, telegramIdByUsername: true, country: 'DE' } as RegisterPerson;
    expect(concerned(entry, { global, aboutGlobal }).subjects).toEqual([{ telegramId: 9, country: 'DE' }, { telegramId: null, country: 'DE' }, ...meant(1, 3, 6)]);
  });

  it('is kept with single spaces', () => {
    expect(asWritten('  Amina \n  opa ', { global, aboutGlobal }).name).toBe('Amina opa');
  });
});
