import { describe, expect, it } from 'vitest';
import { createBriefBuilder } from '../../src/brief/build';
import { collectLinear } from '../../src/brief/collect';
import { formatBrief } from '../../src/brief/format';
import { LinearError, type LinearIssue, type LinearState, type LinearTeam } from '../../src/linear/types';
import type { Pick } from '../../src/text';
import { FakeGitHub } from '../helpers/fakeGitHub';
import { FakeHealth } from '../helpers/fakeHealth';
import { FakeLinear, STATES, TEAMS } from '../helpers/fakeLinear';

/** Sunday 8 November 2026, 13:00 in Berlin. */
const NOW = new Date('2026-11-08T12:00:00.000Z');
const TODAY = '2026-11-08';
const pick: Pick = (variants) => variants[0]!;

const OPS = TEAMS[0]!;
const IT = TEAMS[1]!;
const opsState = (id: string): LinearState => STATES[OPS.id]!.find((state) => state.id === id)!;
const itState = (id: string): LinearState => STATES[IT.id]!.find((state) => state.id === id)!;

function anIssue(
  number: number,
  team: LinearTeam,
  title: string,
  state: LinearState,
  assigneeName: string | null,
  dueDate: string | null,
  updatedAt: string,
): LinearIssue {
  return {
    id: `${team.key}-uuid-${number}`,
    identifier: `${team.key}-${number}`,
    title,
    url: `https://linear.app/example/issue/${team.key}-${number}`,
    dueDate,
    updatedAt,
    team,
    state,
    assigneeId: assigneeName === null ? null : `u-${number}`,
    assigneeName,
    assigneeEmail: null,
    description: null,
  };
}

describe('the issue classification', () => {
  it('counts overdue days across a month boundary', () => {
    const section = collectLinear(
      [anIssue(1, OPS, 'Late', opsState('ops-todo'), null, '2026-10-31', '2026-11-01T00:00:00.000Z')],
      '2026-11-03',
      new Date('2026-11-03T12:00:00.000Z'),
    );

    expect(section.overdueCount).toBe(1);
    expect(section.overdue[0]!.lines[0]).toMatchObject({ identifier: 'OPS-1', assignee: 'nobody', daysLate: 3 });
  });

  it('treats an issue as stuck only after seven full days in a started state', () => {
    const older = anIssue(1, OPS, 'Older', opsState('ops-progress'), 'Amina K.', null, '2026-11-01T11:59:59.000Z');
    const exactlySeven = anIssue(2, OPS, 'Exactly seven', opsState('ops-progress'), 'Amina K.', null, '2026-11-01T12:00:00.000Z');
    const finished = anIssue(3, OPS, 'Done', opsState('ops-done'), 'Amina K.', null, '2026-10-01T12:00:00.000Z');

    const section = collectLinear([older, exactlySeven, finished], TODAY, NOW);

    expect(section.stuckCount).toBe(1);
    expect(section.stuck[0]!.lines.map((line) => line.identifier)).toEqual(['OPS-1']);
  });

  it('keeps the oldest due and update first and sorts teams by name', () => {
    const section = collectLinear(
      [
        anIssue(9, OPS, 'Newer', opsState('ops-todo'), null, '2026-11-07', '2026-11-07T10:00:00.000Z'),
        anIssue(8, OPS, 'Oldest', opsState('ops-todo'), null, '2026-11-01', '2026-11-01T10:00:00.000Z'),
        anIssue(7, IT, 'Other team', itState('it-todo'), null, '2026-11-03', '2026-11-03T10:00:00.000Z'),
      ],
      TODAY,
      NOW,
    );

    expect(section.overdue.map((group) => group.team)).toEqual(['Germany IT', 'Operations']);
    expect(section.overdue[1]!.lines.map((line) => line.identifier)).toEqual(['OPS-8', 'OPS-9']);
  });

  it('caps a team at eight lines and counts the rest', () => {
    const issues = Array.from({ length: 10 }, (_, index) =>
      anIssue(index + 1, OPS, `Task ${index + 1}`, opsState('ops-todo'), null, '2026-11-01', '2026-11-01T00:00:00.000Z'),
    );

    const section = collectLinear(issues, TODAY, NOW);

    expect(section.overdueCount).toBe(10);
    expect(section.overdue[0]!.lines).toHaveLength(8);
    expect(section.overdue[0]!.more).toBe(2);
    const text = formatBrief({ linear: section, github: { configured: false, repos: [] }, health: [] }, NOW, pick);
    expect(text).toContain('  +2 more');
  });
});

describe('the brief text', () => {
  it('renders a full brief exactly', async () => {
    const linear = new FakeLinear({
      issues: [
        anIssue(12, OPS, 'Book the hall', opsState('ops-todo'), 'Amina K.', '2026-11-05', '2026-11-06T10:00:00.000Z'),
        anIssue(7, IT, 'Renew the domain', itState('it-todo'), null, '2026-10-29', '2026-11-02T10:00:00.000Z'),
        anIssue(13, OPS, 'Order tea', opsState('ops-todo'), 'Bek N.', '2026-11-08', '2026-11-07T10:00:00.000Z'),
        anIssue(14, OPS, 'Archive the old budget files', opsState('ops-progress'), 'Amina K.', null, '2026-10-20T10:00:00.000Z'),
        anIssue(15, OPS, 'Old completed work', opsState('ops-done'), 'Bek N.', '2026-10-01', '2026-10-01T10:00:00.000Z'),
      ],
    });
    const github = new FakeGitHub();
    github.pulls['owner/repo'] = [
      { number: 1, title: 'One', draft: false, createdAt: '2026-11-05T12:00:00.000Z' },
      { number: 2, title: 'Two', draft: true, createdAt: '2026-11-07T12:00:00.000Z' },
      { number: 3, title: 'Three', draft: false, createdAt: '2026-10-30T12:00:00.000Z' },
    ];
    github.branches['owner/repo'] = 'main';
    github.conclusions['owner/repo'] = 'failure';
    github.failing.add('owner/broken');
    const health = new FakeHealth([
      { label: 'verify.studentsunion.uz', ok: true, detail: 'ok' },
      { label: 'uzsu-postgres', ok: true, detail: 'ok, 5 h old' },
    ]);
    const brief = createBriefBuilder({
      linear,
      github,
      repos: ['owner/repo', 'owner/broken'],
      health,
      clock: () => NOW,
      pick,
    });

    const result = await brief.build(7001);

    expect(result.text).toBe(
      [
        "Morning. RaisBobo walked the boards so you don't have to. Sit, read, breathe.  ·  Sun, 8 Nov",
        '',
        'LINEAR',
        '⚠️ Overdue (2)',
        'Germany IT',
        '  IT-7 Renew the domain · nobody · 10 d late',
        'Operations',
        '  OPS-12 Book the hall · Amina · 3 d late',
        '📅 Due today (1)',
        'Operations',
        '  OPS-13 Order tea · Bek',
        '🧊 Stuck over 7 days (1)',
        'Operations',
        '  OPS-14 Archive the old budget files · Amina',
        '',
        'GITHUB',
        'owner/repo: 3 open (1 draft), oldest 9 days · CI on main failing',
        'owner/broken: could not be read',
        '',
        'HEALTH',
        'verify.studentsunion.uz ok · uzsu-postgres ok, 5 h old',
      ].join('\n'),
    );
    expect(result.counts).toEqual({ overdue: 2, dueToday: 1, stuck: 1, pulls: 3, failingCi: 1, healthDown: 0 });
  });

  it('says "nothing" for empty sections and names unconfigured GitHub', () => {
    const section = collectLinear([], TODAY, NOW);

    const text = formatBrief({ linear: section, github: { configured: false, repos: [] }, health: [] }, NOW, pick);

    expect(text).toContain('⚠️ Overdue (0)\nnothing');
    expect(text).toContain('📅 Due today (0)\nnothing');
    expect(text).toContain('🧊 Stuck over 7 days (0)\nnothing');
    expect(text).toContain('GitHub: not configured');
    expect(text).toContain('HEALTH\nnothing');
  });

  it('keeps rendering when a whole section cannot be read', async () => {
    const linear = new FakeLinear();
    linear.failNext = new LinearError('down', 'NETWORK');
    const github = new FakeGitHub();
    github.failing.add('owner/broken');
    const health = new FakeHealth();
    health.fail = true;
    const brief = createBriefBuilder({ linear, github, repos: ['owner/broken'], health, clock: () => NOW, pick });

    const result = await brief.build(7001);

    expect(result.text).toContain('Linear: could not be read');
    expect(result.text).toContain('owner/broken: could not be read');
    expect(result.text).toContain('Health: could not be read');
  });

  it('cuts a long title at 60 characters', () => {
    const title = 'A very long title that keeps going far past the sixty character limit of the brief';
    const section = collectLinear(
      [anIssue(1, OPS, title, opsState('ops-todo'), 'Amina K.', '2026-11-01', '2026-11-01T00:00:00.000Z')],
      TODAY,
      NOW,
    );

    expect(section.overdue[0]!.lines[0]!.title).toBe('A very long title that keeps going far past the sixty chara…');
  });
});
