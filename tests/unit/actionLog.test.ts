import { describe, expect, it } from 'vitest';
import { actionLog, actionLogClauses, createIssueLog } from '../../src/copy';

describe('actionLogClauses', () => {
  it('words a deadline change with and without an old date', () => {
    expect(actionLogClauses.deadline('2026-12-18', '2026-12-20')).toBe('update deadline from 2026-12-18 to 2026-12-20');
    expect(actionLogClauses.deadline(null, '2026-12-20')).toBe('set the deadline to 2026-12-20');
    expect(actionLogClauses.deadline(undefined, '2026-12-20')).toBe('set the deadline to 2026-12-20');
    expect(actionLogClauses.deadline('2026-12-18', null)).toBe('remove the deadline 2026-12-18');
    expect(actionLogClauses.deadline(null, null)).toBe('remove the deadline');
    expect(actionLogClauses.deadline(undefined, null)).toBe('remove the deadline');
  });

  it('words a status change', () => {
    expect(actionLogClauses.status('In Progress', 'Done')).toBe('move the status from In Progress to Done');
    expect(actionLogClauses.status(null, 'Done')).toBe('move the status to Done');
    expect(actionLogClauses.status(undefined, 'Done')).toBe('move the status to Done');
    expect(actionLogClauses.status('Done', 'Done')).toBe('move the status to Done');
    expect(actionLogClauses.status('Todo', undefined)).toBe('change the status');
  });

  it('words an assignee change', () => {
    expect(actionLogClauses.assignee('Madina', 'u2', 'Odil')).toBe('reassign from Madina to Odil');
    expect(actionLogClauses.assignee(null, 'u2', 'Odil')).toBe('assign Odil');
    expect(actionLogClauses.assignee(undefined, 'u2', 'Odil')).toBe('assign Odil');
    expect(actionLogClauses.assignee('Madina', null, null)).toBe('remove the assignee Madina');
    expect(actionLogClauses.assignee(null, null, null)).toBe('remove the assignee');
    expect(actionLogClauses.assignee('Madina', 'u1', null)).toBe('change the assignee');
  });

  it('words a priority change', () => {
    expect(actionLogClauses.priority(4, 2)).toBe('change the priority from Low to High');
    expect(actionLogClauses.priority(undefined, 2)).toBe('change the priority to High');
    expect(actionLogClauses.priority(2, 0)).toBe('change the priority from High to None');
    expect(actionLogClauses.priority(2, 2)).toBe('change the priority to High');
  });
});

describe('actionLog', () => {
  it('joins one, two and three clauses with and', () => {
    expect(actionLog('Abrorkhon', ['update deadline from 2026-12-18 to 2026-12-20'])).toBe(
      'Log: Abrorkhon asked to update deadline from 2026-12-18 to 2026-12-20. Done.',
    );
    expect(actionLog('Abrorkhon', ['move the status from Todo to In Progress', 'update deadline from 2026-12-18 to 2026-12-20'])).toBe(
      'Log: Abrorkhon asked to move the status from Todo to In Progress and update deadline from 2026-12-18 to 2026-12-20. Done.',
    );
    expect(actionLog('Abrorkhon', ['a', 'b', 'c'])).toBe('Log: Abrorkhon asked to a, b and c. Done.');
  });

  it('words the create log', () => {
    expect(createIssueLog('Abrorkhon')).toBe('Log: Abrorkhon asked to create this issue. Done.');
  });
});
