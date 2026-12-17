import { describe, expect, it } from 'vitest';
import { changeSummary, type ActionPayload } from '../../src/tools/actions';

const base = { askerName: 'Amina', issueId: 'issue-OPS-12', identifier: 'OPS-12', title: 'T' };

describe('changeSummary', () => {
  it.each<[string, ActionPayload, string]>([
    ['assign with a name', { kind: 'assign', ...base, assigneeId: 'u1', assigneeName: 'Bek' }, 'assigned to Bek'],
    ['assign with an id and no name', { kind: 'assign', ...base, assigneeId: 'u1', assigneeName: null }, 'assignee changed'],
    ['assign with a null id', { kind: 'assign', ...base, assigneeId: null, assigneeName: null }, 'assignee removed'],
    ['update with an id and no name', { kind: 'update_issue', ...base, assigneeId: 'u1' }, 'assignee changed'],
    ['update with a null id', { kind: 'update_issue', ...base, assigneeId: null }, 'assignee removed'],
    ['update with a state id and no state name', { kind: 'update_issue', ...base, stateId: 's1' }, 'state changed'],
    ['update with a state id and a name', { kind: 'update_issue', ...base, stateId: 's1', stateName: 'Done' }, 'moved to Done'],
    ['set_state with a name', { kind: 'set_state', ...base, stateId: 's1', stateName: 'Done' }, 'moved to Done'],
    ['set_state with an empty name', { kind: 'set_state', ...base, stateId: 's1', stateName: '' }, 'state changed'],
  ])('%s', (_name, payload, expected) => {
    expect(changeSummary(payload)).toBe(expected);
  });
});
