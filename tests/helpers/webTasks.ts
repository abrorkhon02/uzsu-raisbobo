import type { LinearIssue, LinearUser } from '../../src/linear/types';
import { WorkspaceLinearClient } from '../../src/linear/workspaces';
import { FakeLinear, STATES, TEAMS } from './fakeLinear';

// Invented people and their tasks in two workspaces, for the tests of the Settings page and of My tasks.

export const [OPERATIONS, IT] = TEAMS as [(typeof TEAMS)[0], (typeof TEAMS)[0]];
export const amina: LinearUser = { id: 'amina', name: 'Amina K.', email: 'amina@uzsu.example' };
export const bek: LinearUser = { id: 'bek', name: 'Bek N.', email: 'bek@uzsu.example' };
export const lola: LinearUser = { id: 'lola', name: 'Lola T.', email: 'lola@uzsu.example' };

export const urlOf = (n: number): string => `https://linear.app/example/issue/T-${n}`;
export const task = (n: number, title: string, { id, name, email }: LinearUser, dueDate: string | null, team = OPERATIONS, state = 1, extra: Partial<LinearIssue> = {}): LinearIssue => ({
  id: `issue-${n}`,
  identifier: `T-${n}`,
  title,
  url: urlOf(n),
  dueDate,
  updatedAt: '2026-11-01T10:00:00.000Z',
  team,
  state: STATES[team.id]![state]!,
  assigneeId: id,
  assigneeName: name,
  assigneeEmail: email,
  description: null,
  ...extra,
});

/** Two workspaces, DE and UK, with everybody in both. */
export function workspaces(de: LinearIssue[], uk: LinearIssue[] = []): { linearClient: WorkspaceLinearClient; de: FakeLinear; uk: FakeLinear } {
  const users = [amina, bek, lola];
  const fakes = { de: new FakeLinear({ users, issues: de }), uk: new FakeLinear({ users, issues: uk }) };
  return { ...fakes, linearClient: new WorkspaceLinearClient([{ label: 'DE', client: fakes.de }, { label: 'UK', client: fakes.uk }]) };
}
