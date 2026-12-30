import { describe, expect, it } from 'vitest';
import {
  dailyQuestions,
  MAX_ANSWER_CHARS,
  MAX_OPEN_PER_PERSON,
  MAX_QUESTION_CHARS,
  MAX_QUESTION_FILE_BYTES,
  MAX_QUESTION_FILES,
  MAX_QUESTION_PEOPLE,
  mayAsk,
  QUESTION_CLOSE_AFTER_MS,
  QUESTION_KEEP_MS,
  type QuestionRank,
  type QuestionRole,
} from '../../src/questions/rules';
import { asksToChange } from '../../src/questions/words';

const who = (userId: number, rank: QuestionRank, countries: QuestionRole['countries'] = ['DE']): QuestionRole => ({ userId, rank, countries });

describe('who may ask whom', () => {
  it.each<[QuestionRank, QuestionRank, boolean]>([
    ['leadership', 'leadership', true],
    ['leadership', 'exec', true],
    ['leadership', 'officer', false],
    ['leadership', 'member', false],
    ['exec', 'leadership', false],
    ['exec', 'exec', true],
    ['exec', 'officer', true],
    ['exec', 'member', false],
    ['officer', 'leadership', false],
    ['officer', 'exec', false],
    ['officer', 'officer', true],
    ['officer', 'member', false],
    ['member', 'leadership', false],
    ['member', 'exec', false],
    ['member', 'officer', false],
    ['member', 'member', false],
  ])('%s asks %s: %s', (asker, asked, allowed) => {
    expect(mayAsk(who(1, asker), who(2, asked))).toBe(allowed);
  });

  it.each<[QuestionRank, QuestionRank, QuestionRole['countries'], QuestionRole['countries'], boolean]>([
    ['officer', 'officer', ['DE'], ['UK'], false],
    ['officer', 'officer', ['DE', 'UK'], ['UK'], true],
    ['officer', 'officer', [], [], false],
    ['exec', 'officer', ['DE'], ['UK'], true],
    ['exec', 'exec', ['DE'], ['UK'], true],
    ['leadership', 'exec', ['UK'], ['DE'], true],
  ])('%s asks %s from %j to %j: %s', (asker, asked, from, to, allowed) => {
    expect(mayAsk(who(1, asker, from), who(2, asked, to))).toBe(allowed);
  });

  it.each<QuestionRank>(['leadership', 'exec', 'officer'])('nobody of rank %s asks themselves', (rank) => {
    expect(mayAsk(who(1, rank), who(1, rank))).toBe(false);
  });
});

describe('question limits', () => {
  it.each<[QuestionRank, number]>([['leadership', 10], ['exec', 10], ['officer', 3], ['member', 0]])('%s may send %i a day', (rank, limit) => {
    expect(dailyQuestions(rank)).toBe(limit);
  });

  it('are 10 people, 10 open per person, 1000 and 4000 characters, 5 files of 20 MB, 14 days open and 180 days kept', () => {
    expect([MAX_QUESTION_PEOPLE, MAX_OPEN_PER_PERSON, MAX_QUESTION_CHARS, MAX_ANSWER_CHARS, MAX_QUESTION_FILES, MAX_QUESTION_FILE_BYTES]).toEqual([10, 10, 1000, 4000, 5, 20971520]);
    expect([QUESTION_CLOSE_AFTER_MS, QUESTION_KEEP_MS]).toEqual([1_209_600_000, 15_552_000_000]);
  });
});

describe('a sentence that asks to close a question', () => {
  it.each([
    'close the question',
    'close it',
    'Please close that one.',
    'close my last question',
    "close Timur's question",
    'you can stop asking',
    'schließ die Frage',
    'Kannst du die Frage bitte schließen?',
    'закрой вопрос',
    'вопрос можно закрыть',
    'savolni yop',
    'savolni yoping',
    "I don't need more answers, close it",
    'They did not, so please, close it',
  ])('is "%s"', (words) => {
    expect(asksToChange(words, 'close')).toBe(true);
  });

  it.each([
    'what did they say about the closing time?',
    'were the closed doors a problem for anybody?',
    'who answered by the end of the week?',
    'did anybody mention when they finish?',
    'what did Malika say about the bus stop?',
    'wer hat etwas zur Schließzeit gesagt?',
    'что они сказали про закрытые двери?',
    "don't close it",
    'don’t close the question yet',
    'do not close the question',
    'Bitte schließ die Frage nicht.',
    'не закрывай вопрос',
    'savolni yopma',
    "savolni yopib qo'yma",
    'Do not, whatever happens, close it',
    'Bitte nicht, egal was kommt, die Frage schließen',
    'Не, что бы ни случилось, закрывай вопрос',
  ])('is not "%s"', (words) => {
    expect(asksToChange(words, 'close')).toBe(false);
  });
});

describe('a sentence that asks to send a question again', () => {
  it.each<[string, boolean]>([
    ['send it to Timur again', true],
    ['He did not answer, send it again', true],
    ['Er antwortet nicht, schick sie nochmal', true],
    ['отправь ещё раз', true],
    ['qayta yubor', true],
    ['Do not send it again', false],
    ["don't send it again", false],
    ['Do not, whatever he says, send it again', false],
    ['Schick sie nicht nochmal', false],
    ['не отправляй ещё раз', false],
    ['qayta yuborma', false],
  ])('"%s": %s', (words, asks) => {
    expect(asksToChange(words, 'send_again')).toBe(asks);
  });
});
