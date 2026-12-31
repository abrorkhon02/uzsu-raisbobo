import type { BoardQuery, LinearIssue, LinearLabel, LinearProject, LinearState, LinearTeam, LinearUser, TeamBoard } from '../../src/linear/types';
import { emailId } from '../../src/linear/workspaces';
import { FakeLinear } from '../../tests/helpers/fakeLinear';
import type { Authorize, CreatedIssue, IssueQuery, IssueUpdate, NewIssue } from '../../src/linear/types';
import { BOARD_LABELS, BOARD_MEMBERS, BOARD_STATES, BOARD_TEAM, boardIssues, labelColour, LONG_USERS } from './board';
import { ago, dated, dayAt } from './dates';
import { LAB_PEOPLE } from './people';

const TEAMS: LinearTeam[] = [
  { id: 'lab-ops', key: 'OPS', name: 'Operations' },
  { id: 'lab-it', key: 'IT', name: 'Germany IT' },
  { id: 'lab-uk', key: 'UK', name: 'UK' },
];

const statesOf = (team: string): LinearState[] =>
  (
    [
      ['backlog', 'Backlog', 'backlog'],
      ['todo', 'Todo', 'unstarted'],
      ['progress', 'In Progress', 'started'],
      ['review', 'In Review', 'started'],
      ['done', 'Done', 'completed'],
      ['canceled', 'Canceled', 'canceled'],
    ] as const
  ).map(([id, name, type], position) => ({ id: `${team}-${id}`, name, type, position }));

type Row = [team: number, title: string, state: string, who: string | null, due: number | null, priority: number, description: string];

const ROWS: readonly Row[] = [
  [0, 'Pay the second half of the festival hall', 'todo', 'bahrom', 12, 2, '1,300 EUR to Kulturhaus Musterstadt. The invoice is in the finance folder.'],
  [0, 'Request the courtyard permit for the Spring Festival', 'progress', 'bahrom', 3, 1, 'The office needs a site plan. Processing takes four weeks.'],
  [0, 'Sign the offer for sound and light', 'todo', 'bahrom', 3, 2, 'Offer A, 1,450 EUR, two technicians.'],
  [0, 'Find 25 volunteers for the Spring Festival', 'progress', 'bahrom', 14, 3, '14 of 25 so far. Nobody for the children\'s corner yet.'],
  [0, 'Advertise the finance lead position again', 'todo', 'anora', 2, 2, 'Post in both member groups and on the website until {+21}.'],
  [0, 'Renew the agreement with Druckerei Muster', 'backlog', null, 45, 4, 'The discount ends on {+60}.'],
  [0, 'Send the member cards of November', 'done', 'bahrom', -6, 3, '31 cards.'],
  [0, 'Reply to the city about the cooperation week', 'todo', 'anora', -2, 2, 'They asked for a contact person and two dates.'],
  [0, 'Collect ticket prices of other student groups', 'review', null, 1, 3, 'Needed for the decision between 12 and 15 EUR.'],
  [0, 'Archive the photos of the autumn assembly', 'canceled', 'bahrom', null, 0, 'Done by the photographer.'],
  [1, 'Digital member card: first version', 'progress', 'jahon', 10, 2, 'Name, number and a code that changes every minute.\n\nOpen: what the shop sees without network.'],
  [1, 'Alarm 14 days before a certificate ends', 'done', 'sardor', -5, 1, 'The renewal job now reloads the web server as well.'],
  [1, 'Lock accounts without two-step sign-in', 'todo', 'sardor', 6, 2, 'Three officers are left: two in Operations, one in the UK.'],
  [1, 'Two ticket prices in the shop', 'todo', 'sardor', 30, 3, '12 EUR for members, 15 EUR for guests.'],
  [1, 'Translate the housing page into German', 'backlog', null, null, 4, 'A page goes live only in all three languages.'],
  [1, 'Test the backup of the member database', 'done', 'sardor', -9, 2, 'Restored in 11 minutes, counts compared.'],
  [1, 'Contact form sends every message twice', 'review', 'sardor', -1, 2, 'Happens when the button is pressed twice. Steps: open the form, press Send twice.'],
  [1, 'Slow start page on older phones', 'todo', null, 18, 3, 'The large picture weighs 2.4 MB.'],
  [2, 'Confirm the UK share of the artist budget', 'todo', 'malika', 4, 2, '400 GBP, if Sevara and Daler play on stage.'],
  [2, 'One page about the formal dinner', 'progress', 'kamola', 2, 2, '78 guests at 28 GBP on {+52}. Include what guests pay themselves.'],
  [2, 'Film night in Leeds', 'todo', 'kamola', 26, 3, 'Room 2.14, 18:00. Titles are collected until {+5}.'],
  [2, 'Find a regional contact for London', 'todo', 'malika', 20, 2, '121 members without a contact.'],
  [2, 'Reprint the welcome booklet', 'progress', 'kamola', 5, 3, 'The office address on page 4 is old. 200 copies, 95 GBP.'],
  [2, 'Match the new mentoring pairs', 'todo', 'kamola', 9, 3, 'Five students are waiting.'],
  [2, 'Newsletter for November', 'done', 'kamola', -4, 3, 'Sent to 223 people.'],
];

const LABELS: Record<string, LinearLabel[]> = {
  '*': [{ id: 'lab-label-festival', name: 'Festival' }, { id: 'lab-label-urgent', name: 'Waiting for others' }],
  'lab-it': [{ id: 'lab-label-bug', name: 'Bug' }, { id: 'lab-label-members', name: 'Members' }, { id: 'lab-label-design', name: 'Design' }],
  'lab-uk': [{ id: 'lab-label-event', name: 'Event' }],
};

/** The lab's Linear: FakeLinear with the lab's tasks, where a confirmed change also shows in the next read. */
export class LabLinear extends FakeLinear {
  /** My tasks asks for a person by the id made of their address. */
  override listIssues(query: IssueQuery): Promise<LinearIssue[]> {
    const person = this.users.find((user) => emailId(user.email) === query.assigneeId);
    return super.listIssues(person === undefined ? query : { ...query, assigneeId: person.id });
  }

  /** As the real one reads a board: five labels a card, and no number past what one request tells. */
  override async teamBoard(teamId: string, query: BoardQuery): Promise<TeamBoard> {
    const board = await super.teamBoard(teamId, query);
    const cut = ({ comments, parts, ...card }: TeamBoard['open'][number]) => ({
      ...card,
      labels: card.labels.slice(0, 5).map((label) => ({ ...label, color: labelColour(label.id) })),
      ...(comments !== undefined && comments < 10 ? { comments } : {}),
      ...(parts !== undefined && parts.total < 6 ? { parts } : {}),
    });
    return { ...board, open: board.open.map(cut), done: board.done.map(cut) };
  }

  override async updateIssue(issueId: string, update: IssueUpdate, authorize?: Authorize): Promise<void> {
    await super.updateIssue(issueId, update, authorize);
    const issue = this.issues.find((each) => each.id === issueId);
    if (issue === undefined) return;
    if (update.title !== undefined) issue.title = update.title;
    if (update.dueDate !== undefined) issue.dueDate = update.dueDate;
    if (update.priority !== undefined) issue.priority = update.priority;
    if (update.stateId !== undefined) issue.state = this.states[issue.team.id]!.find((state) => state.id === update.stateId) ?? issue.state;
    if (update.assigneeId !== undefined) this.assign(issue, update.assigneeId);
    issue.updatedAt = new Date().toISOString();
  }

  override async createIssue(input: NewIssue, authorize?: Authorize): Promise<CreatedIssue> {
    const made = await super.createIssue(input, authorize);
    // As in Linear, the issue has the id it was sent with.
    const created = { ...made, id: input.id ?? made.id };
    if (created.found !== undefined) return created;
    const team = this.teams.find((each) => each.id === input.teamId)!;
    const issue: LinearIssue = {
      id: created.id,
      identifier: created.identifier,
      url: created.url,
      title: input.title,
      description: input.description ?? null,
      dueDate: input.dueDate ?? null,
      updatedAt: new Date().toISOString(),
      team,
      state: this.states[team.id]!.find((state) => (input.stateId === undefined ? state.type === 'unstarted' : state.id === input.stateId))!,
      assigneeId: null,
      assigneeName: null,
      assigneeEmail: null,
      priority: input.priority ?? 0,
      labelIds: input.labelIds ?? [],
      labels: (input.labelIds ?? []).map((id) => Object.values(this.labels).flat().find((label) => label.id === id)?.name ?? id),
    };
    this.assign(issue, input.assigneeId ?? null);
    this.issues.push(issue);
    return created;
  }

  private assign(issue: LinearIssue, userId: string | null): void {
    const user = this.users.find((each) => each.id === userId);
    issue.assigneeId = user?.id ?? null;
    issue.assigneeName = user?.name ?? null;
    issue.assigneeEmail = user?.email ?? null;
  }
}

export function labLinear(now: Date): LabLinear {
  const users: LinearUser[] = [...LAB_PEOPLE.flatMap(({ key, linearName, email }) => (linearName === null ? [] : [{ id: `lab-user-${key}`, name: linearName, email }])), ...LONG_USERS];
  const states = { ...Object.fromEntries(TEAMS.map((team) => [team.id, statesOf(team.id)])), [BOARD_TEAM.id]: BOARD_STATES };
  const numbers = [0, 0, 0];
  const issues = ROWS.map(([at, title, state, who, due, priority, description], row): LinearIssue => {
    const team = TEAMS[at]!;
    const number = (numbers[at] = numbers[at]! + 1);
    const user = users.find((each) => each.id === `lab-user-${who}`);
    const label = title.includes('estival') ? LABELS['*']![0] : undefined;
    return {
      id: `lab-issue-${team.key}-${number}`,
      identifier: `${team.key}-${number}`,
      title,
      url: `https://linear.app/lab-example/issue/${team.key}-${number}`,
      dueDate: due === null ? null : dayAt(now, due),
      updatedAt: ago(now, (row % 9) + 0.5).toISOString(),
      team,
      state: states[team.id]!.find((each) => each.id === `${team.id}-${state}`)!,
      assigneeId: user?.id ?? null,
      assigneeName: user?.name ?? null,
      assigneeEmail: user?.email ?? null,
      description: dated(description, now),
      priority,
      labels: label === undefined ? [] : [label.name],
      labelIds: label === undefined ? [] : [label.id],
    };
  });
  const project = (id: string, name: string, team: LinearTeam, lead: string, target: number, progress: number, description: string): LinearProject => ({
    id,
    name,
    status: 'In Progress',
    statusType: 'started',
    leadName: lead,
    targetDate: dayAt(now, target),
    progress,
    teams: [team],
    url: `https://linear.app/lab-example/project/${id}`,
    description,
  });
  const by = (...keys: string[]): string[] => keys.map((key) => `lab-user-${key}`);
  // What the cards of a team's board show beside the title: labels, comments and sub-tasks.
  const tagged = (title: string, ...labelIds: string[]): string => {
    const issue = issues.find((each) => each.title === title)!;
    issue.labelIds = labelIds;
    issue.labels = labelIds.map((id) => LABELS['lab-it']!.concat(LABELS['*']!).find((label) => label.id === id)!.name);
    return issue.id;
  };
  const card = tagged('Digital member card: first version', 'lab-label-members', 'lab-label-design');
  const form = tagged('Contact form sends every message twice', 'lab-label-bug');
  const said = (id: string, name: string, days: number, body: string) => ({ id, body, createdAt: ago(now, days).toISOString(), authorName: name, own: false });
  const full = boardIssues(now, users);
  const linear = new LabLinear({
    comments: {
      ...full.comments,
      [card]: [said('lab-comment-1', 'Sardor Namunazoda', 2, 'Photos for one branch are still missing.'), said('lab-comment-2', 'Jahon Sinovov', 1, 'They come tonight. The rest is ready.')],
      [form]: [said('lab-comment-3', 'Jahon Sinovov', 1, 'Who can check it on an older phone?')],
    },
    teams: [...TEAMS, BOARD_TEAM],
    states,
    users,
    issues: [...issues, ...full.issues],
    labels: { ...LABELS, [BOARD_TEAM.id]: BOARD_LABELS },
    members: { 'lab-ops': by('anora', 'bahrom', 'dilshod'), 'lab-it': by('jahon', 'sardor', 'anora', 'sardorn'), 'lab-uk': by('malika', 'kamola'), [BOARD_TEAM.id]: BOARD_MEMBERS },
    projects: [
      project('spring-festival', 'Spring Festival', TEAMS[0]!, 'Bahrom Mashqov', 88, 0.3, 'Everything for the festival: hall, food, stage, tickets.'),
      project('digital-card', 'Digital member card', TEAMS[1]!, 'Jahon Sinovov', 40, 0.45, 'A card on the phone that a shop can check.'),
      project('uk-events', 'UK events this term', TEAMS[2]!, 'Malika Namunaeva', 60, 0.6, 'Film night, formal dinner and mentoring.'),
    ],
    projectMembers: { 'spring-festival': by('bahrom', 'anora'), 'digital-card': by('jahon', 'sardor'), 'uk-events': by('malika', 'kamola') },
  });
  Object.assign(linear.parents, full.parents);
  for (const title of ['Two ticket prices in the shop', 'Alarm 14 days before a certificate ends']) linear.parents[issues.find((each) => each.title === title)!.id] = card;
  return linear;
}
