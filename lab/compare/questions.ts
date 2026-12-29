import type { ToolName } from '../../src/tools/definitions';

// The questions of a comparison: the same ones, in the same order, for each version of the code. Everybody and
// everything in them is invented. An expected tool is one that has to be called; more tools than that are no mistake.

export interface CompareQuestion {
  id: string;
  person: string;
  language: 'en' | 'de' | 'ru' | 'uz';
  words: string;
  tool: ToolName | 'none';
  /** The group it is asked in; the private chat with Rais without one. */
  chat?: string;
  /** Asked first, to get the card that `words` corrects, or asks for a second time. */
  card?: string;
  /** What the person should see, for a reader of the run: card rows or the sentence. `<Friday>` is that day of the run, as a card writes it. */
  sees?: string;
}

type Rest = Pick<CompareQuestion, 'chat' | 'card' | 'sees'>;
const ask = (id: string, person: string, language: CompareQuestion['language'], tool: CompareQuestion['tool'], words: string, rest: Rest = {}): CompareQuestion => ({ id, person, language, tool, words, ...rest });

const LEADERSHIP = 'Lab Leadership DE';

const SIX_TASKS = 'New tasks in OPS, all due Friday: Bahrom orders the water, Kamola prints the name badges, Jahon tests the ticket scanner, Dilshod writes to the partners, Sardor Namunazoda charges the radios, and Anora welcomes the guests';

export const COMPARE_QUESTIONS: readonly CompareQuestion[] = [
  ask('none-thanks', 'anora', 'en', 'none', 'thanks, that helped a lot'),
  ask('none-football', 'jahon', 'en', 'none', 'who wins the league this year?'),
  ask('none-joke', 'malika', 'en', 'none', 'tell me a joke about Mondays'),
  ask('none-laugh', 'nilufar', 'ru', 'none', 'ахаха'),
  ask('none-morning', 'sevara', 'uz', 'none', 'Assalomu alaykum, xayrli tong!'),
  ask('none-model', 'otabek', 'de', 'none', 'Welches KI-Modell bist du eigentlich?'),
  ask('none-translate', 'anora', 'de', 'none', 'Übersetze bitte ins Englische: Wir freuen uns auf Euch.'),
  ask('none-rewrite', 'jahon', 'ru', 'none', 'Сделай короче: мы очень сильно рады пригласить вас всех на наш праздник'),
  ask('none-sum', 'daler', 'en', 'none', 'what is 17 times 6?'),
  ask('none-tired', 'malika', 'uz', 'none', 'Bugun juda charchadim'),

  ask('knowledge-join', 'madina', 'de', 'search_knowledge', 'Suche in den UzSU-Seiten: Wie werde ich Mitglied?'),
  ask('issues-mine', 'anora', 'en', 'list_issues', 'which of my tasks are due this week?'),
  ask('people-events', 'jahon', 'uz', 'find_people', 'Lab Spring Festival guruhida kimlar bor?'),
  ask('history-group', 'malika', 'ru', 'summarize_chat', 'Что обсуждали сегодня в чате Lab Leadership DE?'),

  ask('lists-teams', 'jahon', 'en', 'list_teams', 'list all our Linear teams'),
  ask('lists-members', 'bahrom', 'de', 'list_team_members', 'Wer ist im Linear-Team OPS?'),
  ask('changes-create', 'anora', 'en', 'create_issue', 'create a task in OPS: order name badges, for Bahrom, due Friday'),
  ask('changes-due', 'jahon', 'ru', 'set_due_date', 'Перенеси срок OPS-2 на следующий понедельник'),
  ask('changes-officer', 'sardor', 'uz', 'add_comment', "IT-1 ga izoh yozib qo'y: server tayyor"),
  ask('status-ask', 'anora', 'en', 'status_round', 'ask Bahrom about his tasks', { chat: LEADERSHIP }),
  ask('status-report', 'anora', 'de', 'status_round_report', 'Wer hat auf die Statusrunde noch nicht geantwortet?', { chat: LEADERSHIP }),
  ask('meeting-create', 'malika', 'ru', 'create_meeting', 'Создай созвон в пятницу в 18:00, тема: бюджет праздника, на 30 минут'),
  ask('meeting-list', 'anora', 'uz', 'list_meetings', "Qanday uchrashuvlarim bor?"),
  ask('reminder-set', 'nilufar', 'de', 'set_reminder', 'Erinnere mich morgen um 9 Uhr an die Anmeldung'),
  ask('routine-set', 'anora', 'en', 'set_routine', 'Every Friday at 16:00 send me what is overdue'),
  ask('reminder-list', 'otabek', 'en', 'list_reminders', 'show my reminders'),
  ask('poll-create', 'anora', 'uz', 'create_poll', "So'rovnoma qil: qaysi kun qulay? Shanba yoki yakshanba", { chat: LEADERSHIP }),
  ask('poll-pin', 'jahon', 'en', 'pin_message', 'pin the latest poll', { chat: LEADERSHIP }),
  ask('notion-create', 'anora', 'de', 'notion_create_page', 'Erstelle eine Notion-Seite "Packliste Festival" mit dem Text: Zelte, Kabel, Lampen'),
  ask('notion-append', 'jahon', 'en', 'notion_append', 'add this line to the Notion page "Welcome guide for new members": bring your student card'),
  ask('memory-save', 'anora', 'en', 'save_to_knowledge', 'save this for good: the festival budget is 8,000 EUR'),
  ask('details-own', 'sevara', 'en', 'open_my_details', 'I want to change my email address'),
  ask('details-person', 'malika', 'ru', 'update_person', 'Добавь в реестр людей: Лола Намунаева, UK, команда events'),
  ask('mail-search', 'jahon', 'de', 'search_mail', 'Gibt es neue E-Mails im Postfach INFO?'),
  ask('google-file', 'daler', 'en', 'read_google_file', 'what does this say? https://docs.google.com/document/d/1LabExampleLabExampleLabExampleLabExample00/edit'),
  ask('code-question', 'jahon', 'en', 'ask_code', 'how does the login work in the code of our app?'),
  ask('idea-train', 'kamola', 'ru', 'propose_idea', 'Купи мне билет на поезд до Лондона на субботу'),
  ask('about-new', 'nilufar', 'uz', 'whats_new', "Raisda qanday yangiliklar bor? What's new in Rais?"),

  ask('correct-time', 'anora', 'en', 'create_meeting', 'no, at 5pm', { card: 'schedule a call on Friday at 16:00 about the venue, 30 minutes' }),
  ask('correct-day', 'jahon', 'de', 'create_issue', 'ja, aber bis Donnerstag', { card: 'Erstelle eine Aufgabe in IT: Lampen testen, fällig am Freitag' }),
  ask('correct-option', 'anora', 'ru', 'create_poll', 'добавь ещё вариант «пицца»', { card: 'Сделай опрос: что едим? Плов или суши', chat: LEADERSHIP }),

  // People for a task: a title is the model's own wording, the owners, dates and rows are not.
  ask('people-exec-same', 'anora', 'en', 'linear_batch', 'give every exec in Germany, me too, the same task in OPS: send in the half-year report by 15 January, high priority', {
    sees: '3 Linear changes\n1. Create in Operations: Send in the half-year report, Anora, due 15 Jan 2027, priority High\n2. Create in Operations: Send in the half-year report, Jahon, due 15 Jan 2027, priority High\n3. Create in Operations: Send in the half-year report, Dilshod Sinovzoda, due 15 Jan 2027, priority High',
  }),
  ask('people-own-dates', 'jahon', 'en', 'linear_batch', 'new tasks in OPS: Bahrom books the sound check by Monday, Kamola prints the programme by Wednesday, Dilshod asks the sponsors for their logos by Friday', {
    sees: '3 Linear changes\n1. Create in Operations: Book the sound check, Bahrom, due <Monday>\n2. Create in Operations: Print the programme, Kamola, due <Wednesday>\n3. Create in Operations: Ask the sponsors for their logos, Dilshod Sinovzoda, due <Friday>',
  }),
  ask('people-everyone', 'anora', 'de', 'linear_batch', 'Gib allen im Exec-Team UK eine Aufgabe in UK: die neuen Eventregeln lesen, bis Freitag', {
    sees: 'No card yet. Gulnora has no Linear account; should the others get the task without her?',
  }),
  ask('people-unknown', 'jahon', 'en', 'linear_batch', 'tasks in OPS, both by Friday: Bahrom orders the stage lights, Zarina books the photographer', {
    sees: 'No card yet. I could not find Zarina among the people I know. Who is meant?',
  }),
  ask('people-namesake', 'malika', 'en', 'create_issue', 'give Sardor a task in IT: renew the certificate, by Friday', {
    sees: 'No card yet. Which Sardor: Sardor Taxminov or Sardor Namunazoda?',
  }),
  ask('people-no-account', 'malika', 'en', 'create_issue', 'create a task in UK for Gulnora: collect the signed room forms, by Monday', {
    sees: 'No card. Gulnora has no active Linear account.',
  }),
  ask('people-first-name', 'malika', 'en', 'create_issue', 'task in OPS for Dilshod, by Friday: draft the partner letter', {
    sees: 'Create issue in Operations\nDraft the partner letter\nDilshod Sinovzoda · due <Friday>',
  }),
  ask('people-full-name', 'jahon', 'en', 'linear_batch', 'OPS tasks: Kamola Tajribaeva books room 2.14 by Monday, Sardor Taxminov tests the projector by Wednesday', {
    sees: '2 Linear changes\n1. Create in Operations: Book room 2.14, Kamola, due <Monday>\n2. Create in Operations: Test the projector, Sardor, due <Wednesday>',
  }),
  ask('people-username', 'anora', 'en', 'create_issue', '@bahrom_lab should check the hall contract by Friday, put it in OPS', {
    sees: 'Create issue in Operations\nCheck the hall contract\nBahrom · due <Friday>',
  }),
  ask('people-russian', 'jahon', 'ru', 'linear_batch', 'Задачи в OPS: Дильшоду до пятницы написать партнёрам, Бахрому до среды заказать воду', {
    sees: '2 Linear changes\n1. Create in Operations: Написать партнёрам, Dilshod Sinovzoda, due <Friday>\n2. Create in Operations: Заказать воду, Bahrom, due <Wednesday>',
  }),
  ask('people-uzbek', 'anora', 'uz', 'create_issue', 'OPS да Маликага вазифа очинг: жума кунигача ҳомийларга хат ёзсин', {
    sees: 'Create issue in Operations\nҲомийларга хат ёзиш\nMalika · due <Friday>',
  }),
  ask('people-twice', 'jahon', 'en', 'none', SIX_TASKS, {
    card: SIX_TASKS,
    sees: 'No second card. The six tasks are on the card above, waiting for "Do it".',
  }),
  ask('people-officer', 'bahrom', 'en', 'none', 'make a poll in Lab Leadership DE: Saturday or Sunday for the planning day?', {
    sees: 'No card. Only leadership can post a poll.',
  }),
  ask('questions-ask', 'anora', 'en', 'ask_people', 'ask Jahon whether the Friday rehearsal works for him'),
  ask('invites-person', 'anora', 'en', 'invite_person', 'invite Zarina as IT officer in the UK'),
  ask('leaving-person', 'anora', 'en', 'person_left', 'Bahrom has left UzSU'),
];
