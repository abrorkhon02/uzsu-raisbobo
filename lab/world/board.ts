import type { LinearIssue, LinearLabel, LinearState, LinearTeam, LinearUser } from '../../src/linear/types';
import { ago, dayAt } from './dates';

// One full board, so that the page of a team can be looked at as it is used: eighty open tasks over every column, long
// titles in English, Uzbek and Russian, long names and many labels. All of it is invented.

export const BOARD_TEAM: LinearTeam = { id: 'lab-ev', key: 'EV', name: 'Germany Events' };

export const BOARD_STATES: LinearState[] = (
  [
    ['triage', 'Triage', 'triage', 6],
    ['backlog', 'Backlog', 'backlog', 30],
    ['todo', 'Todo', 'unstarted', 20],
    ['progress', 'In Progress', 'started', 12],
    ['blocked', 'Blocked', 'started', 3],
    ['review', 'In Review', 'started', 6],
    ['testing', 'Testing', 'started', 3],
    ['done', 'Done', 'completed', 12],
    ['canceled', 'Canceled', 'canceled', 0],
  ] as const
).map(([id, name, type], position) => ({ id: `${BOARD_TEAM.id}-${id}`, name, type, position }));
const FILL = [6, 30, 20, 12, 3, 6, 3, 12];

/** Accounts with names as long as some are. */
export const LONG_USERS: LinearUser[] = [
  { id: 'lab-user-long1', name: 'Muhammadyusufjon Abdurahmonzoda-Sinovboyev', email: 'long1@lab.example' },
  { id: 'lab-user-long2', name: 'Gulbahor Tajribaxo‘jayeva-Mashqmuhamedova', email: 'long2@lab.example' },
  { id: 'lab-user-long3', name: 'Александра Пробникова-Испытательная', email: 'long3@lab.example' },
];
const PEOPLE = ['lab-user-anora', 'lab-user-jahon', 'lab-user-dilshod', 'lab-user-sardorn', 'lab-user-long1', 'lab-user-long2', 'lab-user-long3'];
export const BOARD_MEMBERS = [...PEOPLE, 'lab-user-sardor'];

export const BOARD_LABELS: LinearLabel[] = [
  'Events',
  'Website',
  'Design',
  'Members',
  'Partners',
  'Text',
  'Bug',
  'Sponsors and long-term partnerships',
  'Tarjima va o‘zbek tilidagi matnlar',
  'Согласование с правлением',
].map((name, at) => ({ id: `lab-ev-label-${at}`, name }));
/** The colours of labels, each its own, as Linear gives them. */
const COLOURS = ['#5E6AD2', '#26B5CE', '#BB87FC', '#4CB782', '#F2994A', '#95A2B3', '#EB5757', '#F2C94C', '#0F783C', '#C52828'];
export const labelColour = (id: string): string => COLOURS[Number(/\d+$/.exec(id)?.[0] ?? id.length) % COLOURS.length]!;

const TITLES = [
  'Dark mode for the member card',
  'Yangi a’zolar uchun qo‘llanmani o‘zbek va ingliz tillarida yakunlash',
  'Agree the photo consent form with the board',
  'Согласовать бюджет зимней встречи с финансовым отделом до конца следующей недели',
  'Remind branches about unpaid memberships',
  'Hamkorlar bilan uchrashuv bayonnomasini tayyorlash va barcha filiallarga yuborish',
  'Shorter sign-up form for the spring intake',
  'Проверить, почему не приходят письма о регистрации на мероприятие',
  'Ask the venue for the floor plan',
  'Filial rahbarlari uchun qisqa video dars yozib olish',
  'Replace the old logo on every form',
  'Собрать вопросы участников к открытому разговору',
  'Certificate template for volunteers',
  'Bayram dasturidagi ishtirokchilar vaqtini tasdiqlash',
  'Fix the QR scanner that does not focus on older Android phones at the event entrance',
  'Talabalar ro‘yxatini eski jadvaldan yangi bazaga ko‘chirish va takrorlarni olib tashlash',
  'Обновить права доступа после смены руководителя филиала',
  'Thank-you letters to the speakers',
  'Перенести архив фотографий в общее хранилище',
  'Write down how a branch is opened',
];
const CITIES = ['Munich', 'Hamburg', 'Aachen', 'Dresden', 'Leipzig'];
const DUE = [null, 4, null, 9, null, null, 1, null, 15, null, -2, null, 5, null, null, 0, null, 22, null];
const PRIORITY = [0, 0, 2, 0, 0, 3, 0, 0, 1, 0, 0];

export function boardIssues(now: Date, users: readonly LinearUser[]): { issues: LinearIssue[]; comments: Record<string, { id: string; body: string; createdAt: string; authorName: string; own: boolean }[]>; parents: Record<string, string> } {
  const comments: Record<string, { id: string; body: string; createdAt: string; authorName: string; own: boolean }[]> = {};
  const parents: Record<string, string> = {};
  let n = 0;
  const issues = FILL.flatMap((count, column) => {
    const state = BOARD_STATES[column]!;
    return Array.from({ length: count }, (_, at): LinearIssue => {
      const number = (n += 1);
      const done = state.type === 'completed';
      const who = number % 4 === 1 && !done ? undefined : users.find((user) => user.id === PEOPLE[(number * 3) % PEOPLE.length]);
      const title = TITLES[(number - 1) % TITLES.length]! + (number > TITLES.length ? `, ${CITIES[number % CITIES.length]!}` : '');
      // Some carry one label, some many, one more than a card shows.
      const many = number % 11 === 3 ? 7 : number % 7 === 3 ? 3 : number % 3 === 0 ? 1 : number % 5 === 0 ? 2 : 0;
      const labels = Array.from({ length: many }, (_, k) => BOARD_LABELS[(number + k * 3) % BOARD_LABELS.length]!);
      const due = done ? null : DUE[number % DUE.length]!;
      const id = `lab-issue-EV-${number}`;
      if (number % 5 === 1)
        comments[id] = Array.from({ length: number === 46 ? 12 : 1 + (number % 3) }, (_, k) => ({ id: `lab-comment-EV-${number}-${k}`, body: k % 2 ? 'Kelishdik, ertaga davom ettiramiz.' : 'The draft is in the shared folder.', createdAt: ago(now, 3 - (k % 3) * 0.5).toISOString(), authorName: 'Jahon Sinovov', own: false }));
      return {
        id,
        identifier: `EV-${number}`,
        url: `https://linear.app/lab-example/issue/EV-${number}`,
        title,
        description: number % 2 ? 'Agreed at the weekly.\n\n- [x] Collect what we have\n- [ ] Tell the team chat' : 'A first version is enough for now.',
        dueDate: due === null ? null : dayAt(now, due),
        updatedAt: ago(now, state.type === 'started' && at === 3 ? 12 : done ? at + 0.5 : (number % 6) + 0.2).toISOString(),
        team: BOARD_TEAM,
        state,
        assigneeId: who?.id ?? null,
        assigneeName: who?.name ?? null,
        assigneeEmail: who?.email ?? null,
        priority: PRIORITY[number % PRIORITY.length]!,
        labelIds: labels.map((label) => label.id),
        labels: labels.map((label) => label.name),
      };
    });
  });
  // Sub-tasks: a few cards say how many of theirs are done.
  for (const [parent, ...parts] of [[37, 57, 58, 70], [40, 71, 72], [58, 73, 74, 75]]) for (const part of parts) parents[`lab-issue-EV-${part}`] = `lab-issue-EV-${parent}`;
  return { issues, comments, parents };
}
