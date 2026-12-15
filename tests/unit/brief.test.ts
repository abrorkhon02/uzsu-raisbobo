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
    const { details } = formatBrief({ linear: section, github: { configured: false, repos: [] }, health: [] }, NOW, pick);
    expect(details).toContain('\n+2 more');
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

    expect(result.message.summary).toBe(
      [
        "<b>Morning, Sun 8 Nov.</b> Morning. RaisBobo walked the boards so you don't have to. Sit, read, breathe.",
        '',
        '<b>Linear</b>',
        '<b>⚠️ Overdue · 2</b> · <b>🧊 Stuck · 1</b> · 📅 Due today · 1',
        'Top: <a href="https://linear.app/example/issue/IT-7">IT-7</a> Renew the domain · nobody · 10 d',
        '',
        '<b>GitHub</b>',
        '<code>owner/repo</code> 3 open · 1 draft · oldest 9 d · ⚠️ CI failing on main',
        '<code>owner/broken</code> could not be read',
        '',
        '<b>Health</b> · all quiet',
      ].join('\n'),
    );
    expect(result.message.details).toBe(
      [
        '<b>⚠️ Overdue · 2</b>',
        '<b>Germany IT</b>',
        '• <a href="https://linear.app/example/issue/IT-7">IT-7</a> Renew the domain · nobody · 10 d',
        '<b>Operations</b>',
        '• <a href="https://linear.app/example/issue/OPS-12">OPS-12</a> Book the hall · Amina · 3 d',
        '',
        '<b>📅 Due today · 1</b>',
        '<b>Operations</b>',
        '• <a href="https://linear.app/example/issue/OPS-13">OPS-13</a> Order tea · Bek',
        '',
        '<b>🧊 Stuck · 1</b>',
        '<b>Operations</b>',
        '• <a href="https://linear.app/example/issue/OPS-14">OPS-14</a> Archive the old budget files · Amina',
      ].join('\n'),
    );
    expect(result.message.linearUrl).toBe('https://linear.app/example');
    expect(result.counts).toEqual({ overdue: 2, dueToday: 1, stuck: 1, pulls: 3, failingCi: 1, healthDown: 0 });
  });

  it('says all quiet for sections with nothing to report, leaves out zero counts and unconfigured GitHub, and has no details', () => {
    const section = collectLinear([], TODAY, NOW);

    const message = formatBrief({ linear: section, github: { configured: false, repos: [] }, health: [] }, NOW, pick);

    expect(message.summary).toBe(
      ["<b>Morning, Sun 8 Nov.</b> Morning. RaisBobo walked the boards so you don't have to. Sit, read, breathe.", '', '<b>Linear</b> · all quiet', '<b>Health</b> · all quiet'].join('\n'),
    );
    expect(message.summary).not.toContain('· 0');
    expect(message.details).toBeNull();
    expect(message.linearUrl).toBeNull();
  });

  it('never shows a zero count: only overdue and stuck with items appear on the counts line', () => {
    const section = collectLinear(
      [anIssue(1, OPS, 'Late', opsState('ops-todo'), 'Amina K.', '2026-11-05', '2026-11-06T10:00:00.000Z')],
      TODAY,
      NOW,
    );
    const { summary } = formatBrief({ linear: section, github: { configured: false, repos: [] }, health: [] }, NOW, pick);
    expect(summary).toContain('<b>⚠️ Overdue · 1</b>\nTop:');
    expect(summary).not.toContain('Due today');
    expect(summary).not.toContain('Stuck');
  });

  it('escapes Linear titles, assignees and team names, so markup in them stays text', () => {
    const team: LinearTeam = { id: 'x', key: 'XSS', name: 'A & <b>' };
    const section = collectLinear(
      [anIssue(1, team, 'Fix <b>bold</b> & "q"', opsState('ops-todo'), '<a>Eve</a> K.', '2026-11-05', '2026-11-06T10:00:00.000Z')],
      TODAY,
      NOW,
    );
    const { summary, details } = formatBrief({ linear: section, github: { configured: false, repos: [] }, health: [] }, NOW, pick);
    expect(summary).toContain('Fix &lt;b&gt;bold&lt;/b&gt; &amp; &quot;q&quot; · &lt;a&gt;Eve&lt;/a&gt; · 3 d');
    expect(details).toContain('<b>A &amp; &lt;b&gt;</b>');
    expect(summary).not.toContain('<b>bold</b>');
  });

  it('shows a mailbox label only when there is more than one mailbox', () => {
    const section = collectLinear([], TODAY, NOW);
    const base = { linear: section, github: { configured: false, repos: [] }, health: [] };
    const one = formatBrief({ ...base, mail: { mailboxes: [{ label: 'Info', unread: { unread: 12, waiting: 2 } }] } }, NOW, pick);
    expect(one.summary).toContain('<b>Mail</b>\n12 unread · 2 waiting over 2 days');
    const two = formatBrief(
      {
        ...base,
        mail: {
          mailboxes: [
            { label: 'Info', unread: { unread: 4, waiting: 0 } },
            { label: 'IT <x>', unread: null },
          ],
        },
      },
      NOW,
      pick,
    );
    expect(two.summary).toContain('<b>Mail</b>\nInfo: 4 unread\nIT &lt;x&gt;: could not be read');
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

    expect(result.message.summary).toContain('<b>Linear</b> · could not be read');
    expect(result.message.summary).toContain('<code>owner/broken</code> could not be read');
    expect(result.message.summary).toContain('<b>Health</b> · could not be read');
    expect(result.message.details).toBeNull();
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
