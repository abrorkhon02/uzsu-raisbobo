import type { Message } from 'grammy/types';
import { describe, expect, it } from 'vitest';
import { caseLines, feedbackCopy, QUESTIONS, readerLines, senderLines } from '../../src/feedback/copy';
import { hashKey } from '../../src/feedback/keys';
import { askedOf, belongingOf, type Belonging, type Expected, type Stored } from '../../src/feedback/ownership';
import { asWritten, concerned } from '../../src/feedback/people';
import { readerCard } from '../../src/feedback/readerCard';
import { routeOf, type Circle } from '../../src/feedback/routes';
import { newsOf, senderCard } from '../../src/feedback/senderCard';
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
const BOARD = `📋 Open feedback (1)\n${REF} · 💬 Feedback · Seen · 2 days · Bek\n\nClosed in the last 30 days: ✅ 2 · ❌ 1 · ↩️ 0`;

const SENDER_CARD = plainText(
  senderCard({ id: '1', reference: REF, anonymous: true, kind: 'PERSON', country: 'UK', status: 'RECEIVED', body: WRITTEN, submittedOn: '2026-11-08', submittedAt: null, closedOn: null, events: [] }),
);

const said = (text: string, extra: Extra = {}): Message => privateText(BEK, text, extra).message!;
const inGroup = (text: string): Message => groupText(BEK, GROUP, text).message!;
const captioned = (caption: string): Message => photoMessage(BEK, privateChat(BEK), [{ id: 'photo-1', size: 10, width: 10 }], caption).message!;
const forwarded = (text: string): Message => said(text, { forward_origin: { type: 'hidden_user', sender_user_name: 'Somebody', date: 0 } });
const replyTo = (answered: Extra): Message => said('did they read it?', { reply_to_message: { message_id: 31, date: 0, chat: privateChat(BEK), ...answered } });

/** Words that come from another chat. */
const quoting = (text: string): Message =>
  said('he hit the table', { external_reply: { origin: { type: 'user', sender_user: BOT_INFO, date: 0 } }, quote: { text, position: 0 } });

/** The store holds one case with this key. */
const stored: Stored = { keys: new Set([hashKey('4K2P7XQ1AAAAZ09B')!]), card: false };
const nothing: Expected = { text: false, name: false, taken: [] };
const awaitsText: Expected = { ...nothing, text: true };
const awaitsName: Expected = { ...nothing, name: true };
const reply: Belonging = { as: 'reply' };
const key = (...keys: string[]): Belonging => ({ as: 'key', keys });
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
    ['the link to feedback for another bot in a group', inGroup('/start@other_bot feedback'), none(true)],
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
    ['an answer to the line after Send', replyTo({ text: 'Sent. Your feedback is UZ-4K2P.' }), reply],
    ['an answer to the line with the access key', replyTo({ text: 'Sent anonymously. Rais cannot write to you about it.\nOptional: keep this key to read replies here. It is shown only once.\nAAAA-BBBB' }), reply],
    ['the key of a case, sent back', said('My key is 4k2p-7XQ1-aaaa-Z09B, was it read?'), key('4k2p7XQ1aaaaZ09B')],
    ['the key of a case while a text is asked for', said('4K2P-7XQ1-AAAA-Z09B'), key('4K2P7XQ1AAAAZ09B'), awaitsText],
    ['an answer to the key of a case', replyTo({ text: '4K2P-7XQ1-AAAA-Z09B' }), reply],
    ['the key of a case with spaces', said('My key is 4k2p 7XQ1 aaaa Z09B'), key('4k2p7XQ1aaaaZ09B')],
    ['the key of a case without dashes', said('4K2P7XQ1AAAAZ09B'), key('4K2P7XQ1AAAAZ09B')],
    ['the key of a case with one part per line', said('My key\n4K2P\n7XQ1\nAAAA\nZ09B\nThanks'), key('4K2P7XQ1AAAAZ09B')],
    ['the key of a case with other dashes and wide spaces', said('4K2P \u2013 7XQ1\u2014AAAA\u00A0 Z09B'), key('4K2P7XQ1AAAAZ09B')],
    ['the key of a case in two halves, with a misread letter', said('4K2P7XQ1-AAAAZO9B'), key('4K2P7XQ1AAAAZO9B')],
    ['an answer to the key of a case with spaces', replyTo({ text: 'My key is 4K2P 7XQ1 AAAA Z09B' }), reply],
    ['a key with dashes that no case has beside one of a case', said('4K2P-7XQ1-AAAA-Z09C and 4K2P 7XQ1 AAAA Z09B'), key('4K2P-7XQ1-AAAA-Z09C', '4K2P7XQ1AAAAZ09B')],
    ['a date and a time', said('Remind me on June 26th from 10am'), none()],
    ['the command with two times', said('/feedback The meeting ran from 10am till 12pm'), command('The meeting ran from 10am till 12pm')],
    ['the number of a bank account', said('DE89 3704 0044 0532 0130 00'), none()],
    ['a card quoted from another chat', quoting(CASE_CARD.slice(0, 60)), reply],
    ['a draft card quoted from another chat', quoting(plainText(DRAFT)), reply],
    ['a board passed on without its author', said(BOARD), reply],
    ['an answer to a board without an open case', replyTo({ text: 'No open feedback.\n\nClosed in the last 30 days: ✅ 2 · ❌ 1 · ↩️ 0' }), reply],
    ['a line of a board quoted from another chat', quoting(BOARD.split('\n')[1]!), reply],
    ['an answer to a reminder', replyTo({ text: `⏳ Feedback ${REF} has been waiting for 12 days.` }), reply],
    ['other words of Rais quoted from another chat', quoting('Lunch is at noon'), none()],
    ['a part of a longer number', said('Order 123e4567-e89b-12d3-a456-426614174000'), none()],
    ['an answer to a text taken before', replyTo({ text: WRITTEN }), reply, { ...nothing, taken: [31] }],
    ['an answer to another message', replyTo({ text: WRITTEN }), none()],
    ['any other text', said(WRITTEN), none()],
  ])('%s', (_what, message, expected, asked) => {
    expect(belongingOf(message, BOT_INFO, stored, asked)).toEqual(expected);
  });

  it('with at most 20 keys, however many are written in it', () => {
    const written = Array.from({ length: 21 }, (_, at) => `4K2P-7XQ1-AAAA-Z${100 + at}`);
    expect(belongingOf(said(written.join(' ')), BOT_INFO, stored)).toEqual(key(...written.slice(0, 20)));
  });

  it('asked of the store only for what may be a key, at most 100 of them, and what looks most like a key first', () => {
    expect(askedOf(said('Lunch at noon'), BOT_INFO)).toEqual({ hashes: [], card: null });
    const words = [...'ABCDE'].flatMap((first) => [...'ABCDEFGHJKMNPQRSTVWXYZ'].map((letter) => `${first}${letter.repeat(15)}`)).join(' ');
    expect(askedOf(said(`${words} 4K2P 7XQ1 AAAA Z09B`), BOT_INFO).hashes[0]).toBe(hashKey('4K2P7XQ1AAAAZ09B'));
    const numbers = Array.from({ length: 110 }, (_, at) => `4000000000000${100 + at}`).join(' ');
    expect(askedOf(said(`${numbers} 4K2P 7XQ1 AAAA Z09B`), BOT_INFO).hashes[0]).toBe(hashKey('4K2P7XQ1AAAAZ09B'));
    expect(askedOf(said(words), BOT_INFO).hashes).toHaveLength(100);
  });
});

describe('every message of Rais about a sent case', () => {
  const asked = (action: keyof typeof QUESTIONS): string => `Bek\n${QUESTIONS[action](REF)}`;
  const under = (question: string, words: string): Message => said(words, { reply_to_message: { message_id: 31, date: 0, chat: privateChat(BEK), from: BOT_INFO, text: question } });
  const answer = (action: keyof typeof QUESTIONS): Belonging => ({ as: 'answer', action, reference: 'UZ-4K2P', text: 'did they read it?' });

  it.each<[string, string, Belonging]>([
    ['the card', CASE_CARD, reply],
    ['the question for the result', asked('IMPLEMENTED'), answer('IMPLEMENTED')],
    ['the question for the reason', asked('DECLINED'), answer('DECLINED')],
    ['the question for a reply', asked('REPLY'), answer('REPLY')],
    ['the question for a note', asked('NOTE'), answer('NOTE')],
    // The sender wrote the last line, so an answer to it must not close another case.
    ['the notice of an addition', `${caseLines.added(REF)}\n\n${WRITTEN}\n${QUESTIONS.DECLINED('UZ-9999')}`, reply],
    ['the notice of a withdrawal', caseLines.withdrew(REF), reply],
    ['the line about a closed case', caseLines.closed(REF), reply],
    ['the card for the sender', SENDER_CARD, reply],
    ['the news for the sender', plainText(newsOf({ telegramId: 1, reference: REF, status: 'SEEN', events: [{ id: '1', seq: 1, kind: 'STATUS_CHANGE', text: null, from: 'RECEIVED', to: 'SEEN', on: '2026-11-08', at: null }] })!), reply],
    ['the line after Send', feedbackCopy.sent(REF), reply],
    ['the question what to add', caseLines.askDetails(REF), { as: 'details', reference: 'UZ-4K2P', text: 'did they read it?', keys: [] }],
    ['the list', senderLines.cases, reply],
    // The wording until 25 December 2026, which stands in messages sent before.
    ['What was the result of case UZ-4K2P?', 'Bek\nWhat was the result of case UZ-4K2P?', answer('IMPLEMENTED')],
    ['Why is case UZ-4K2P declined?', 'Bek\nWhy is case UZ-4K2P declined?', answer('DECLINED')],
    ['What should the sender of case UZ-4K2P read?', 'Bek\nWhat should the sender of case UZ-4K2P read?', answer('REPLY')],
    ['Internal note on case UZ-4K2P', 'Bek\nInternal note on case UZ-4K2P', answer('NOTE')],
    ['the old question what to add', 'What do you want to add to case UZ-4K2P?', { as: 'details', reference: 'UZ-4K2P', text: 'did they read it?', keys: [] }],
    ['The sender added to case UZ-4K2P', 'The sender added to case UZ-4K2P\n\nThe boats were late', reply],
    ['News on your case UZ-4K2P', 'News on your case UZ-4K2P\nSeen', reply],
    ['The sender withdrew case UZ-4K2P.', 'The sender withdrew case UZ-4K2P.', reply],
    ['Case UZ-4K2P is already closed.', 'Case UZ-4K2P is already closed.', reply],
    ['Feedback case UZ-4K2P for Bek', 'Feedback case UZ-4K2P for Bek', reply],
    ['⏳ Case UZ-4K2P has been waiting for 12 days.', '⏳ Case UZ-4K2P has been waiting for 12 days.', reply],
    ['Sent. Your case is UZ-4K2P.', 'Sent. Your case is UZ-4K2P.', reply],
    ['A feedback case has no reader. Check the feedback settings.', 'A feedback case has no reader. Check the feedback settings.', reply],
    ['Use the buttons under the case.', 'Use the buttons under the case.', reply],
    ['Open the case again to add details.', 'Open the case again to add details.', reply],
    ['This case takes 5 additions a day. Try again tomorrow.', 'This case takes 5 additions a day. Try again tomorrow.', reply],
    ['No case has this key.', 'No case has this key.', reply],
    ['The case did not open. Send the key again.', 'The case did not open. Send the key again.', reply],
    ['Your cases', 'Your cases', reply],
    ['the line to open the case again', senderLines.openAgain, reply],
    ['the line about long details', senderLines.tooLong(1201), reply],
    ['the line about the limit of a day', senderLines.limit, reply],
    ['the line about a key that no case has', senderLines.noCaseWithKey, reply],
    ['the line about a case that did not open', senderLines.notOpened, reply],
    ['the line about a message with more than a key', senderLines.moreThanKey, reply],
    ['the line in place of a closed card', senderLines.cardClosed, reply],
    ['the line about the access', readerLines.notAvailable, reply],
    ['the line about the buttons', readerLines.useButtons, reply],
    ['the line about an answer without text', readerLines.textOnly, reply],
    ['the line about a long answer', readerLines.tooLong(801), reply],
    ['the line about an answer that was not saved', readerLines.notSaved, reply],
    ['the line about an answer with a key', readerLines.removeKey, reply],
    ['the line to an anonymous administrator', readerLines.anonymousAdmin, reply],
    ['the line to the operator about a card', feedbackCopy.uncertain(REF, 'star', 1), reply],
    ['the line to the operator about the readers', feedbackCopy.operator, reply],
  ])('is known when it is answered in private or in a group, and when it is passed on: %s', (_what, sent, expected) => {
    const answered = { message_id: 31, date: 0, chat: privateChat(BEK), from: BOT_INFO, text: sent };
    expect(belongingOf(replyTo(answered), BOT_INFO, stored)).toEqual(expected);
    expect(belongingOf(groupText(BEK, GROUP, 'did they read it?', { reply_to_message: answered }).message!, BOT_INFO, stored)).toEqual(expected);
    expect(belongingOf(said(sent, { forward_origin: { type: 'user', sender_user: BOT_INFO, date: 0 } }), BOT_INFO, stored)).toEqual(reply);
  });

  it.each<[string, Message, Belonging]>([
    ['a question that somebody else wrote', replyTo({ from: BEK, text: asked('DECLINED') }), reply],
    ['the same question of the model without a case', replyTo({ from: BOT_INFO, text: 'What do you want to add?' }), none()],
    ['the question what to add quoted from another chat', quoting('What do you want to add to feedback UZ-4K2P?'), reply],
    ['a photo as the answer what to add', photoMessage(BEK, privateChat(BEK), [{ id: 'photo-1', size: 10, width: 10 }], 'Look', { reply_to_message: { message_id: 31, date: 0, chat: privateChat(BEK), from: BOT_INFO, text: 'What do you want to add to feedback UZ-4K2P?' } }).message!, { as: 'details', reference: 'UZ-4K2P', text: null, keys: [] }],
    ['the words of such a line from somebody else', replyTo({ from: BEK, text: 'Not available' }), none()],
    ['an answer that holds an access key', said('Their key is 4K2P-7XQ1-AAAA-Z09B', { reply_to_message: { message_id: 31, date: 0, chat: privateChat(BEK), from: BOT_INFO, text: asked('NOTE') } }), { as: 'answer_with_key', reference: 'UZ-4K2P' }],
    ['/feedback under a question to a reader', under(asked('REPLY'), '/feedback The boats were late'), command(WRITTEN)],
    ['/feedback after a mention under the question what to add', under(caseLines.askDetails(REF), `@${BOT_INFO.username} /feedback The boats were late`), command(WRITTEN)],
    ['another command under a question to a reader', under(asked('NOTE'), `@${BOT_INFO.username} /help`), { as: 'none', otherCommand: true, underQuestion: true }],
    ['another command under the question what to add', under(caseLines.askDetails(REF), '/help'), { as: 'none', otherCommand: true, underQuestion: true }],
    ['a command with a key under a question to a reader', under(asked('NOTE'), '/feedback 4K2P-7XQ1-AAAA-Z09B'), key('4K2P7XQ1AAAAZ09B')],
    ['a command with a key under the question what to add', under(caseLines.askDetails(REF), '/feedback 4K2P-7XQ1-AAAA-Z09B'), key('4K2P7XQ1AAAAZ09B')],
  ])('is not mistaken: %s', (_what, message, expected) => {
    expect(belongingOf(message, BOT_INFO, stored)).toEqual(expected);
  });
});

describe('a written name', () => {
  const global = [
    { telegramId: 1, name: 'Amina Testova' },
    { telegramId: 2, name: 'Olim Karimov' },
  ];
  const aboutGlobal = [
    { telegramId: 4, name: 'Bek Testova' },
    { telegramId: 5, name: 'Dilnoza Rahimova' },
    { telegramId: 6, name: null },
  ];
  const meant = (...ids: (number | null)[]) => ids.map((telegramId) => ({ telegramId, country: null }));

  it.each<[string, string, (number | null)[]]>([
    ['one matching word of the two', 'Amina opa', [1, 6]],
    ['a word of address alone', 'opa', [null]],
    ['the first three letters of a word', 'Ami', [1, 6]],
    ['two letters', 'Am', [null]],
    ['the end of a word', 'mina', [null]],
    ['a word that a reader of such feedback shares', 'Bek Testova', [1, 4, 6]],
    ['the name of such a reader alone', 'Dilnoza', [null]],
    ['other case and accents', 'AM\u00CDNA', [1, 6]],
    ['two of them', 'Amina and Olim', [1, 2, 6]],
  ])('means these people by %s: %j', (_what, written, ids) => {
    expect(asWritten(written, { global, aboutGlobal })).toEqual({ name: written, subjects: meant(...ids), nameTravels: true });
  });

  it('may mean a leader of UzSU Global whose own name is not known now, though it fits nobody else', () => {
    const unknown = { telegramId: 3, name: null };
    expect(asWritten('Farrukh', { global: [...global, unknown], aboutGlobal }).subjects).toEqual(meant(3, 6));
  });

  it('of an account that only a username gave leads to readers it does not mean, and travels with the case', () => {
    const entry = { name: 'Amina Linear', telegramId: 9, telegramIdByUsername: true, country: 'DE' } as RegisterPerson;
    const { subjects, nameTravels } = concerned(entry, { global, aboutGlobal });
    const nobody: Circle = { place: null, members: new Set() };
    const circles = { global: [1, 2], aboutGlobal: { DE: [4, 5, 6, 9], UK: [], Global: [] }, globalOnlyAbout: [], starChamber: nobody, countries: { DE: { team: nobody, confidential: null }, UK: { team: nobody, confidential: null } } };
    expect(routeOf({ kind: 'FEEDBACK', country: 'DE', subjects, globalOnly: false }, circles)).toMatchObject({ route: 'about_global', readers: [4, 5] });
    expect(nameTravels).toBe(true);
  });

  it('is kept with single spaces', () => {
    expect(asWritten('  Amina \n  opa ', { global, aboutGlobal }).name).toBe('Amina opa');
  });
});
