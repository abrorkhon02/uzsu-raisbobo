import { APOSTROPHES } from '../notes/said';

// Whether the person's own words ask to set or to cancel a reminder, in the languages Rais answers in. It decides only in a turn that
// holds words of other people. A sentence missed here only makes Rais ask.

const REMIND =
  /^(?:remind|erinner[en]?|erinnern|erinnerst|напомни(?:те|ть|шь)?|напоминай(?:те)?|напоминать|eslat(?:ing|gin|ib|sang(?:iz)?|ish(?:ni|ingni|ingizni)?)?|эслат(?:инг|гин|иб|санг(?:из)?|иш(?:ни|ингни|ингизни)?)?)$/u;
const REMINDER = /^(?:reminders?|erinnerung(?:en)?|напоминани[еяюй]|напоминалк[аиу]|eslatma(?:ni|lar|larni|mni)?|эслатма(?:ни|лар|ларни|мни)?)$/u;
const SET =
  /^(?:set|add|make|create|schedule|put|give|send|need|want|setz(?:e|en)?|stell(?:e|en)?|erstell(?:e|en)?|mach(?:e|en)?|leg(?:e|en)?|brauche|поставь(?:те)?|поставить|создай(?:те)?|создать|добавь(?:те)?|добавить|сделай(?:те)?|сделать|установи(?:те|ть)?|нужн[оаы]|(?:qo'y|o'rnat|yarat|qo'sh)(?:ing|gin|ib)?|(?:қўй|ўрнат|ярат|қўш)(?:инг|гин|иб)?|kerak|керак)$/u;
const CANCEL =
  /^(?:cancel|delete|remove|drop|stop|clear|lösch(?:e|en)?|stornier(?:e|en)?|entfern(?:e|en)?|streich(?:e|en)?|отмени(?:те|ть)?|удали(?:те|ть)?|убери(?:те)?|убрать|сними(?:те)?|bekor|бекор|o'chir(?:ing|gin|ib)?|ўчир(?:инг|гин|иб)?)$/u;
/** Moving a reminder is to cancel it and set another. */
const CHANGE =
  /^(?:move|change|reschedule|update|postpone|verschieb(?:e|en)?|änder[en]?|ändern|перенеси(?:те)?|перенести|измени(?:те|ть)?|(?:ko'chir|o'zgartir)(?:ing|gin|ib)?|(?:кўчир|ўзгартир)(?:инг|гин|иб)?)$/u;
const NOT = /^(?:don't|dont|not|never|stop|nicht|nie|не|хватит)$/u;
const STILL = /^(?:mehr|больше|надо|нужно|ever)$/u;
const NO_LONGER = /^(?:reminding|eslatmang|эслатманг)$/u;
const A = /^(?:a|an|new|eine|neue|новое|yangi|янги)$/u;
/** "Bring it to my mind", the other Uzbek way to say it. */
const TO_MIND = /(?:yodimga sol|ёдимга сол)/u;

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
  const has = (kind: RegExp): boolean => words.some((word) => kind.test(word));
  const refused = (at: number): boolean => NOT.test(words[at - 1] ?? '') || (STILL.test(words[at - 1] ?? '') && NOT.test(words[at - 2] ?? ''));
  const reminds = words.flatMap((word, at) => (REMIND.test(word) ? [at] : []));
  if (has(REMINDER) && has(CHANGE)) return true;
  if (ask === 'cancel') return (has(REMINDER) && has(CANCEL)) || has(NO_LONGER) || reminds.some((at) => refused(at) || words.slice(at + 1, at + 3).includes('nicht'));
  if (reminds.some((at) => !refused(at)) || TO_MIND.test(words.join(' ')) || (has(REMINDER) && has(SET))) return true;
  return !has(CANCEL) && REMINDER.test(words[A.test(words[0] ?? '') ? 1 : 0] ?? '');
}
