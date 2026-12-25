import { APOSTROPHES } from '../notes/said';

// Whether the person's own words ask to set or to cancel a reminder, in the languages Rais answers in. It decides only in a turn that
// holds words of other people. A sentence missed here only makes Rais ask.

const REMIND =
  /^(?:remind|erinner[en]?|erinnern|erinnerst|напомни(?:те|ть|шь)?|напоминай(?:те)?|напоминать|eslat(?:ing|gin|ib|vor(?:ing)?|a(?:san(?:mi)?|siz(?:mi)?)?|sang(?:iz)?|ish(?:ni|ingni|ingizni)?)?|эслат(?:инг|гин|иб|вор(?:инг)?|а(?:сан(?:ми)?|сиз(?:ми)?)?|санг(?:из)?|иш(?:ни|ингни|ингизни)?)?)$/u;
const REMINDER = /^(?:reminders?|erinnerung(?:en)?|напоминани[еяюй]|напоминалк[аиу]|eslatma(?:ni|lar|larni|mni)?|эслатма(?:ни|лар|ларни|мни)?)$/u;
const SET =
  /^(?:set|add|make|create|schedule|put|give|send|need|want|setz(?:e|en)?|stell(?:e|en)?|erstell(?:e|en)?|mach(?:e|en)?|leg(?:e|en)?|brauche|richte|trage?|поставь(?:те)?|поставить|создай(?:те)?|создать|добавь(?:те)?|добавить|сделай(?:те)?|сделать|установи(?:те|ть)?|нужн[оаы]|хочу|дай(?:те)?|(?:qo'?y|o'rnat|yarat|qo'sh)(?:ing|gin|ib)?|(?:қўй|ўрнат|ярат|қўш)(?:инг|гин|иб)?|kerak|керак)$/u;
const CANCEL =
  /^(?:cancel|delete|remove|drop|stop|clear|lösch(?:e|en)?|stornier(?:e|en)?|entfern(?:e|en)?|streich(?:e|en)?|отмени(?:те|ть)?|удали(?:те|ть)?|убери(?:те)?|убрать|сними(?:те)?|bekor|бекор|o'chir(?:ing|gin|ib)?|ўчир(?:инг|гин|иб)?)$/u;
/** Moving a reminder is to cancel it and set another. */
const CHANGE =
  /^(?:move|change|reschedule|update|postpone|verschieb(?:e|en)?|änder[en]?|ändern|перенеси(?:те)?|перенести|измени(?:те|ть)?|(?:ko'chir|o'zgartir)(?:ing|gin|ib)?|(?:кўчир|ўзгартир)(?:инг|гин|иб)?)$/u;
const NOT = /^(?:don't|dont|not|never|stop|nicht|nie|не|хватит)$/u;
const STILL = /^(?:mehr|больше|надо|нужно|ever)$/u;
const NO_LONGER = /^(?:reminding|eslatmang|эслатманг)$/u;
/** What may stand before the word for a reminder that opens a request: an article, "new" or "please". */
const LEAD = /^(?:a|an|new|please|eine|neue|bitte|новое|пожалуйста|yangi|янги|iltimos|илтимос)$/u;
/** "Bring it to my mind", the other Uzbek way to say it, and "do not let me forget". */
const TO_MIND = /(?:yodimga sol|ёдимга сол|esimga sol|эсимга сол|(?:don't|dont|do not|never) let me forget)/u;
/** Asking for one in words that mean something else alone. */
const WOULD_LIKE = /(?:^| )(?:can i (?:get|have)|(?:i'd|would) like|hätte gerne?)(?= |$)/u;
/** Saying that one is not wanted, often in the words that ask for one. */
const UNWANTED = /(?:^| )(?:(?:don't|dont|do not|no longer) need|brauch[en]* (?:\S+ )*?nicht mehr|не (?:нужн[оаы]|надо)|(?:kerak|керак) (?:emas|эмас))(?= |$)/u;
/** "Forget the reminder" drops it, "don't forget the reminder" does not. */
const DROPPED = /(?:^| )(?<!(?:don't|dont|not|never|me) )(?:(?:turn|switch) off|forget (?:about )?(?:the|that|my))(?= |$)/u;

export type ReminderAsk = 'set' | 'cancel';

export const asksForReminder = (text: string, ask: ReminderAsk): boolean =>
  text
    .normalize('NFC')
    .replace(APOSTROPHES, "'")
    .toLowerCase()
    .split(/[.!?;\n]+/)
    .some((sentence) => asksIn(sentence, ask));

function asksIn(sentence: string, ask: ReminderAsk): boolean {
  const words = sentence.match(/[\p{L}\p{N}']+/gu) ?? [];
  const line = words.join(' ');
  const has = (kind: RegExp): boolean => words.some((word) => kind.test(word));
  const refused = (at: number): boolean => NOT.test(words[at - 1] ?? '') || (STILL.test(words[at - 1] ?? '') && NOT.test(words[at - 2] ?? ''));
  const reminds = words.flatMap((word, at) => (REMIND.test(word) || (word === 'ping' && words[at + 1] === 'me') ? [at] : []));
  const named = words.findIndex((word) => REMINDER.test(word));
  const unwanted = UNWANTED.test(line);
  const dropped = has(CANCEL) || DROPPED.test(line);
  if (named >= 0 && has(CHANGE)) return true;
  if (ask === 'cancel') return (named >= 0 && (dropped || unwanted)) || has(NO_LONGER) || reminds.some((at) => refused(at) || words.slice(at + 1, at + 3).includes('nicht'));
  if (reminds.some((at) => !refused(at)) || TO_MIND.test(line)) return true;
  if (named < 0 || unwanted) return false;
  // Named first, or right after a time of day: "tomorrow at 9 reminder about the mail".
  const opens = words.slice(0, named).every((word) => LEAD.test(word)) || /^\d+$/u.test(words[named - 1] ?? '');
  return has(SET) || WOULD_LIKE.test(line) || (!dropped && opens);
}
