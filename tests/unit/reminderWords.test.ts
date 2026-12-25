import { expect, it } from 'vitest';
import { asksForReminder } from '../../src/reminders/words';

it.each([
  ['Remind me about this tomorrow', ['set']],
  ['Can you set a reminder for Friday?', ['set']],
  ['Reminder tomorrow at 9, call Bek', ['set']],
  ["Don\u2019t forget to remind me", ['set']],
  ['Erinnere mich morgen um neun daran', ['set']],
  ['Kannst Du mir eine Erinnerung stellen?', ['set']],
  ['напомни мне об этом завтра', ['set']],
  ['Не забудь напомнить мне в пятницу', ['set']],
  ['Поставь напоминание на завтра', ['set']],
  ['Ertaga shuni eslatib qo\u2018ying', ['set']],
  ['Shuni ertaga yodimga soling', ['set']],
  ['Эртага эслатгин', ['set']],
  ['cancel the poster reminder', ['cancel']],
  ["please don't remind me of this", ['cancel']],
  ['stop reminding me', ['cancel']],
  ['Lösch bitte die Erinnerung', ['cancel']],
  ['Больше не напоминай об этом', ['cancel']],
  ['Eslatmani bekor qil', ['cancel']],
  ['move the reminder to Monday', ['set', 'cancel']],
  ['what is missing here?', []],
  ['did Bek see the reminder?', []],
  ['что здесь написано?', []],
  ['Bu yerda nima yetishmaydi?', []],
])('"%s" asks to %j a reminder', (typed, asked) => {
  expect((['set', 'cancel'] as const).filter((ask) => asksForReminder(typed, ask))).toEqual(asked);
});
