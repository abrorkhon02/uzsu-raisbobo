import { describe, expect, it } from 'vitest';
import { createBriefBuilder } from '../../src/brief/build';
import { collectLinear } from '../../src/brief/collect';
import { formatBrief } from '../../src/brief/format';
import { LinearError, type LinearIssue, type LinearState, type LinearTeam, type LinearUser } from '../../src/linear/types';
import { WorkspaceLinearClient } from '../../src/linear/workspaces';
import type { Recipient } from '../../src/reminders/directory';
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
const UK: LinearTeam = { id: 'team-uk', key: 'UKOP', name: 'UK Operations' };
const opsState = (id: string): LinearState => STATES[OPS.id]!.find((state) => state.id === id)!;
const itState = (id: string): LinearState => STATES[IT.id]!.find((state) => state.id === id)!;

/** The brief recipient 7001; 7002 has no entry in the reminder directory. */
const READER = (telegramId: number): Promise<Recipient | null> =>
  Promise.resolve(telegramId === 7001 ? { entry: { name: 'Amina K.', telegramId: 7001, linearEmail: 'amina@uzsu.example' }, assigneeEmail: 'amina@uzsu.example', linearId: null } : null);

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
    expect(section.overdue[0]!.lines[0]).toMatchObject({ identifier: 'OPS-1', daysLate: 3 });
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

    expect(section.overdue.map((group) => group.lines.map((line) => line.identifier))).toEqual([['IT-7'], ['OPS-8', 'OPS-9']]);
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
    expect(details[0]).toContain('\n+2 more');
  });
});

const GREETING = "<b>Morning, Sun 8 Nov.</b> Morning. RaisBobo was up early so you don't have to be. Sit, read, breathe.";
const NO_GITHUB = { configured: false, repos: [] };
const issueLink = (key: string): string => `<a href="https://linear.app/example/issue/${key}">${key}</a>`;

/** An issue of a merged Linear: its id carries the workspace label, which names the country. */
function inWorkspace(label: string, issue: LinearIssue): LinearIssue {
  return { ...issue, id: `${label}:${issue.id}` };
}

describe('the brief text', () => {
  it('renders a busy brief exactly: one line per service, quiet ones folded into the closing line', async () => {
    const own = (issue: LinearIssue): LinearIssue => ({ ...issue, assigneeId: 'u-amina', assigneeEmail: 'amina@uzsu.example' });
    const linear = new WorkspaceLinearClient([{ label: 'MAIN', client: new FakeLinear({
      users: [{ id: 'u-amina', name: 'Amina K.', email: 'amina@uzsu.example' }],
      issues: [
        anIssue(12, OPS, 'Book the hall', opsState('ops-todo'), 'Amina K.', '2026-11-05', '2026-11-06T10:00:00.000Z'),
        anIssue(7, IT, 'Renew the domain', itState('it-todo'), null, '2026-10-29', '2026-11-02T10:00:00.000Z'),
        anIssue(13, OPS, 'Order tea', opsState('ops-todo'), 'Bek N.', '2026-11-08', '2026-11-07T10:00:00.000Z'),
        anIssue(14, OPS, 'Archive the old budget files', opsState('ops-progress'), 'Amina K.', null, '2026-10-20T10:00:00.000Z'),
        anIssue(15, OPS, 'Old completed work', opsState('ops-done'), 'Bek N.', '2026-10-01', '2026-10-01T10:00:00.000Z'),
      ].map(own),
    }) }]);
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
      reader: READER,
      health,
      clock: () => NOW,
      pick,
    });

    const result = await brief.build(7001);

    expect(result.message.summary).toBe(
      [
        GREETING,
        '',
        '<b>Linear</b> ⚠️ 2 overdue · 1 due today · 1 stuck',
        '<b>GitHub</b> <code>owner/repo</code> 3 open · 1 draft · oldest 9 d · ⚠️ CI failing on main',
        '<code>owner/broken</code> could not be read',
        '',
        'Health: all quiet',
      ].join('\n'),
    );
    expect(result.message.details).toEqual([
      [
        '<blockquote expandable><b>Operations</b>',
        '<i>Overdue</i>',
        `• ${issueLink('OPS-12')} Book the hall · 3 d late`,
        '<i>Due today</i>',
        `• ${issueLink('OPS-13')} Order tea`,
        '<i>Stuck</i>',
        `• ${issueLink('OPS-14')} Archive the old budget files · 19 d stuck</blockquote>`,
      ].join('\n'),
      [
        '<blockquote expandable><b>Germany IT</b>',
        '<i>Overdue</i>',
        `• ${issueLink('IT-7')} Renew the domain · 10 d late</blockquote>`,
      ].join('\n'),
    ]);
    expect(result.message.linearUrl).toBe('https://linear.app/example');
    expect(result.message.linearLinks).toBeUndefined();
    expect(result.counts).toEqual({ overdue: 2, dueToday: 1, dueSoon: 0, stuck: 1, pulls: 3, failingCi: 1, healthDown: 0 });
  });

  it('renders a quiet day exactly: only mail has a number, the rest is one closing line', () => {
    const message = formatBrief(
      {
        linear: collectLinear([], TODAY, NOW),
        github: { configured: true, repos: [{ repo: 'owner/repo', ok: true, open: 0, drafts: 0, oldestDays: null, branch: 'main', ciFailing: false, reviews: [] }] },
        health: [],
        mail: { mailboxes: [{ label: 'Info', unread: { unread: 4, waiting: 0 } }] },
      },
      NOW,
      pick,
    );

    expect(message.summary).toBe([GREETING, '', '<b>Mail</b> 4 unread', '', 'Linear, GitHub, Health: all quiet'].join('\n'));
    expect(message.details).toEqual([]);
    expect(message.linearUrl).toBeNull();
  });

  it('folds only the quiet services, leaves out zero counts and an unconfigured GitHub, and has no details when all is quiet', () => {
    const message = formatBrief({ linear: collectLinear([], TODAY, NOW), github: NO_GITHUB, health: [] }, NOW, pick);

    expect(message.summary).toBe([GREETING, '', 'Linear, Health: all quiet'].join('\n'));
    expect(message.summary).not.toContain('· 0');
    expect(message.details).toEqual([]);

    const down = formatBrief(
      { linear: collectLinear([], TODAY, NOW), github: NO_GITHUB, health: [{ label: 'uzsu-postgres', ok: false, detail: '30 h old' }] },
      NOW,
      pick,
    );
    expect(down.summary).toBe([GREETING, '', '<b>Health</b> ⚠️ uzsu-postgres 30 h old', '', 'Linear: all quiet'].join('\n'));

    const onlyHealth = formatBrief(
      {
        linear: collectLinear([anIssue(1, OPS, 'Late', opsState('ops-todo'), 'Amina K.', '2026-11-05', '2026-11-06T10:00:00.000Z')], TODAY, NOW),
        github: NO_GITHUB,
        health: [],
      },
      NOW,
      pick,
    );
    expect(onlyHealth.summary.endsWith('\n\nHealth: all quiet')).toBe(true);
  });

  it('shows the warning sign only when something is overdue, and never a zero count', () => {
    const late = collectLinear([anIssue(1, OPS, 'Late', opsState('ops-todo'), 'Amina K.', '2026-11-05', '2026-11-06T10:00:00.000Z')], TODAY, NOW);
    expect(formatBrief({ linear: late, github: NO_GITHUB, health: [] }, NOW, pick).summary).toContain('<b>Linear</b> ⚠️ 1 overdue\n');

    const stuck = collectLinear([anIssue(2, OPS, 'Idle', opsState('ops-progress'), 'Amina K.', null, '2026-10-20T10:00:00.000Z')], TODAY, NOW);
    const { summary } = formatBrief({ linear: stuck, github: NO_GITHUB, health: [] }, NOW, pick);
    expect(summary).toContain('<b>Linear</b> 1 stuck\n');
    expect(summary).not.toContain('⚠️');
    expect(summary).not.toContain('overdue');
  });

  it('renders Germany and UK as two Linear lines with one link each, and groups the details by country', () => {
    const issues = [
      inWorkspace('DE_OPS', anIssue(151, OPS, 'Catering quote', opsState('ops-todo'), 'Odil R.', '2026-11-06', '2026-11-07T10:00:00.000Z')),
      inWorkspace('DE_OPS', anIssue(144, OPS, 'Flyer print', opsState('ops-todo'), 'Jasurbek T.', '2026-11-02', '2026-11-07T10:00:00.000Z')),
      inWorkspace('DE_IT', anIssue(118, IT, 'Alumni list', itState('it-progress'), 'Umid S.', null, '2026-10-20T10:00:00.000Z')),
      inWorkspace('UK_EXEC', anIssue(77, UK, 'Society forms', opsState('ops-progress'), 'Oyatullo K.', null, '2026-10-21T10:00:00.000Z')),
      inWorkspace('UK_OPS', anIssue(80, UK, 'Budget sheet', opsState('ops-progress'), 'Oyatullo K.', null, '2026-10-22T10:00:00.000Z')),
    ].map((issue) => (issue.team.key === 'UKOP' ? { ...issue, url: issue.url.replace('/example/', '/uzsu-uk/') } : issue));

    const message = formatBrief(
      {
        linear: collectLinear(issues, TODAY, NOW),
        github: { configured: true, repos: [{ repo: 'uzsu_web', ok: true, open: 3, drafts: 0, oldestDays: 5, branch: 'main', ciFailing: false, reviews: [] }] },
        health: [],
        mail: { mailboxes: [{ label: 'Info', unread: { unread: 12, waiting: 2 } }] },
      },
      NOW,
      pick,
    );

    expect(message.summary).toBe(
      [
        GREETING,
        '',
        '<b>Linear DE</b> ⚠️ 2 overdue · 1 stuck',
        '<b>Linear UK</b> 2 stuck',
        '<b>Mail</b> 12 unread · 2 waiting 2 d+',
        '<b>GitHub</b> <code>uzsu_web</code> 3 open · oldest 5 d',
        '',
        'Health: all quiet',
      ].join('\n'),
    );
    expect(message.details).toEqual([
      [
        '<blockquote expandable><b>Operations · Germany</b>',
        '<i>Overdue</i>',
        `• ${issueLink('OPS-144')} Flyer print · 6 d late`,
        `• ${issueLink('OPS-151')} Catering quote · 2 d late</blockquote>`,
      ].join('\n'),
      [
        '<blockquote expandable><b>UK Operations · UK</b>',
        '<i>Stuck</i>',
        `• <a href="https://linear.app/uzsu-uk/issue/UKOP-77">UKOP-77</a> Society forms · 18 d stuck`,
        `• <a href="https://linear.app/uzsu-uk/issue/UKOP-80">UKOP-80</a> Budget sheet · 17 d stuck</blockquote>`,
      ].join('\n'),
      [
        '<blockquote expandable><b>Germany IT · Germany</b>',
        '<i>Stuck</i>',
        `• ${issueLink('IT-118')} Alumni list · 19 d stuck</blockquote>`,
      ].join('\n'),
    ]);
    expect(message.linearLinks).toEqual([
      { label: 'Linear DE', url: 'https://linear.app/example' },
      { label: 'Linear UK', url: 'https://linear.app/uzsu-uk' },
    ]);
  });

  it('keeps one Linear line in the summary while each team block shows its own country when known', () => {
    const team = (key: string, name: string): LinearTeam => ({ id: `${key}:t`, key, name });
    const de = inWorkspace('DE_OPS', anIssue(1, team('DEOP', 'Alpha'), 'Late', opsState('ops-todo'), 'Odil R.', '2026-11-05', '2026-11-06T10:00:00.000Z'));
    const uk = inWorkspace('UK_OPS', anIssue(3, team('UKOP', 'Beta'), 'Idle', opsState('ops-progress'), 'Amina K.', null, '2026-10-20T10:00:00.000Z'));
    const main = inWorkspace('MAIN', anIssue(2, team('MAIN', 'Gamma'), 'Stale', opsState('ops-progress'), 'Bek N.', null, '2026-10-21T10:00:00.000Z'));

    const message = formatBrief({ linear: collectLinear([de, uk, main], TODAY, NOW), github: NO_GITHUB, health: [] }, NOW, pick);

    expect(message.summary).toBe([GREETING, '', '<b>Linear</b> ⚠️ 1 overdue · 2 stuck', '', 'Health: all quiet'].join('\n'));
    expect(message.details).toEqual([
      [
        '<blockquote expandable><b>Alpha · Germany</b>',
        '<i>Overdue</i>',
        `• ${issueLink('DEOP-1')} Late · 3 d late</blockquote>`,
      ].join('\n'),
      [
        '<blockquote expandable><b>Beta · UK</b>',
        '<i>Stuck</i>',
        `• ${issueLink('UKOP-3')} Idle · 19 d stuck</blockquote>`,
      ].join('\n'),
      [
        '<blockquote expandable><b>Gamma</b>',
        '<i>Stuck</i>',
        `• ${issueLink('MAIN-2')} Stale · 18 d stuck</blockquote>`,
      ].join('\n'),
    ]);
    expect(message.linearLinks).toBeUndefined();

    const onlyDe = formatBrief({ linear: collectLinear([de], TODAY, NOW), github: NO_GITHUB, health: [] }, NOW, pick);
    expect(onlyDe.summary).toContain('<b>Linear</b> ⚠️ 1 overdue');
    expect(onlyDe.details).toEqual([
      ['<blockquote expandable><b>Alpha · Germany</b>', '<i>Overdue</i>', `• ${issueLink('DEOP-1')} Late · 3 d late</blockquote>`].join('\n'),
    ]);
  });

  it('orders team blocks by overdue, then due today, then stuck, then name', () => {
    const team = (key: string, name: string): LinearTeam => ({ id: `${key}:t`, key, name });
    const overdue = team('OVD', 'Overdue');
    const today = team('TDY', 'Due today');
    const stuckZ = team('STZ', 'Zeta stuck');
    const stuckA = team('STA', 'Alpha stuck');
    const issues = [
      anIssue(1, stuckZ, 'Zeta late work', opsState('ops-progress'), 'Amina K.', null, '2026-10-20T10:00:00.000Z'),
      anIssue(1, stuckA, 'Alpha late work', opsState('ops-progress'), 'Amina K.', null, '2026-10-20T10:00:00.000Z'),
      anIssue(1, today, 'Due today', opsState('ops-todo'), 'Amina K.', TODAY, '2026-11-07T10:00:00.000Z'),
      anIssue(1, overdue, 'Late', opsState('ops-todo'), 'Amina K.', '2026-11-05', '2026-11-06T10:00:00.000Z'),
    ];

    const { details } = formatBrief({ linear: collectLinear(issues, TODAY, NOW), github: NO_GITHUB, health: [] }, NOW, pick);

    expect(details.map((block) => /<b>(.*?)<\/b>/.exec(block)?.[1])).toEqual(['Overdue', 'Due today', 'Alpha stuck', 'Zeta stuck']);
  });

  it('keeps same-named teams of different workspaces apart, each with its own cap and country', () => {
    const deEvents: LinearTeam = { id: 'DE_OPS:events', key: 'DEEV', name: 'Events' };
    const ukEvents: LinearTeam = { id: 'UK_OPS:events', key: 'UKEV', name: 'Events' };
    const issues = [
      ...Array.from({ length: 10 }, (_, index) =>
        inWorkspace('DE_OPS', anIssue(index + 1, deEvents, `Task ${index + 1}`, opsState('ops-todo'), 'Odil R.', '2026-11-05', '2026-11-06T10:00:00.000Z')),
      ),
      inWorkspace('UK_OPS', anIssue(1, ukEvents, 'Society forms', opsState('ops-todo'), 'Oyatullo K.', '2026-11-06', '2026-11-06T10:00:00.000Z')),
    ];

    const { details, summary } = formatBrief({ linear: collectLinear(issues, TODAY, NOW), github: NO_GITHUB, health: [] }, NOW, pick);

    expect(summary).toContain('<b>Linear DE</b> ⚠️ 10 overdue\n<b>Linear UK</b> ⚠️ 1 overdue');
    expect(details).toEqual([
      [
        '<blockquote expandable><b>Events · Germany</b>',
        '<i>Overdue</i>',
        ...[1, 10, 2, 3, 4, 5, 6, 7].map((n) => `• ${issueLink(`DEEV-${n}`)} Task ${n} · 3 d late`),
        '+2 more</blockquote>',
      ].join('\n'),
      [
        '<blockquote expandable><b>Events · UK</b>',
        '<i>Overdue</i>',
        `• ${issueLink('UKEV-1')} Society forms · 2 d late</blockquote>`,
      ].join('\n'),
    ]);
  });

  it('takes the first valid https workspace page of each country, skipping issues whose link is not usable', () => {
    const bad = inWorkspace('DE_OPS', { ...anIssue(1, OPS, 'Late', opsState('ops-todo'), 'Odil R.', '2026-11-01', '2026-11-06T10:00:00.000Z'), url: 'http://linear.app/de/issue/OPS-1' });
    const good = inWorkspace('DE_OPS', { ...anIssue(2, OPS, 'Later', opsState('ops-todo'), 'Odil R.', '2026-11-02', '2026-11-06T10:00:00.000Z'), url: 'https://linear.app/de-ws/issue/OPS-2' });
    const uk = inWorkspace('UK_OPS', anIssue(3, UK, 'Idle', opsState('ops-progress'), 'Amina K.', null, '2026-10-20T10:00:00.000Z'));

    const section = collectLinear([bad, good, uk], TODAY, NOW);

    expect(section.countries.map((entry) => entry.url)).toEqual(['https://linear.app/de-ws', 'https://linear.app/example']);
    expect(section.url).toBe('https://linear.app/de-ws');
  });

  it('names a quiet country in the closing line when the other one has something to say', () => {
    const issues = [
      inWorkspace('DE_OPS', anIssue(1, OPS, 'Late', opsState('ops-todo'), 'Odil R.', '2026-11-05', '2026-11-06T10:00:00.000Z')),
      inWorkspace('UK_OPS', anIssue(3, UK, 'Fresh', opsState('ops-progress'), 'Amina K.', null, '2026-11-07T10:00:00.000Z')),
    ];
    const { summary } = formatBrief({ linear: collectLinear(issues, TODAY, NOW), github: NO_GITHUB, health: [] }, NOW, pick);

    expect(summary).toBe([GREETING, '', '<b>Linear DE</b> ⚠️ 1 overdue', '', 'Linear UK, Health: all quiet'].join('\n'));
  });

  it('escapes Linear titles, so markup in them stays text', () => {
    const team: LinearTeam = { id: 'x', key: 'XSS', name: 'A & <b>' };
    const section = collectLinear(
      [anIssue(1, team, 'Fix <b>bold</b> & "q"', opsState('ops-todo'), 'Eve K.', '2026-11-05', '2026-11-06T10:00:00.000Z')],
      TODAY,
      NOW,
    );
    const { details } = formatBrief({ linear: section, github: NO_GITHUB, health: [] }, NOW, pick);
    expect(details.join('\n')).toContain('Fix &lt;b&gt;bold&lt;/b&gt; &amp; &quot;q&quot; · 3 d late');
    expect(details.join('\n')).not.toContain('<b>bold</b>');
  });

  it('puts the mailbox label into the heading only when there is more than one mailbox', () => {
    const base = { linear: collectLinear([], TODAY, NOW), github: NO_GITHUB, health: [] };
    const one = formatBrief({ ...base, mail: { mailboxes: [{ label: 'Info', unread: { unread: 12, waiting: 2 } }] } }, NOW, pick);
    expect(one.summary).toContain('<b>Mail</b> 12 unread · 2 waiting 2 d+');
    const two = formatBrief(
      {
        ...base,
        mail: {
          mailboxes: [
            { label: 'Info', unread: { unread: 4, waiting: 0 } },
            { label: 'IT <x>', unread: null },
            { label: 'HR', unread: { unread: 0, waiting: 0 } },
          ],
        },
      },
      NOW,
      pick,
    );
    expect(two.summary).toContain('<b>Mail Info</b> 4 unread\n<b>Mail IT &lt;x&gt;</b> could not be read');
    expect(two.summary).not.toContain('HR');
  });

  it('keeps rendering when a whole section cannot be read', async () => {
    const linear = new FakeLinear();
    linear.failNext = new LinearError('down', 'NETWORK');
    const github = new FakeGitHub();
    github.failing.add('owner/broken');
    const health = new FakeHealth();
    health.fail = true;
    const brief = createBriefBuilder({ linear, reader: READER, github, repos: ['owner/broken'], health, clock: () => NOW, pick });

    const result = await brief.build(7001);

    expect(result.message.summary).toContain('<b>Linear</b> could not be read');
    expect(result.message.summary).toContain('<b>GitHub</b> <code>owner/broken</code> could not be read');
    expect(result.message.summary).toContain('<b>Health</b> could not be read');
    expect(result.message.details).toEqual([]);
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

/** One fake workspace: the recipient's user (unless `known` is false), own issues and a colleague's. */
function workspace(label: string, team: LinearTeam, known: boolean, issues: readonly { n: number; title: string; own: boolean }[]) {
  const me: LinearUser = { id: `${label}-amina`, name: 'Amina K.', email: 'amina@uzsu.example' };
  const other: LinearUser = { id: `${label}-bek`, name: 'Bek N.', email: 'bek@uzsu.example' };
  return {
    label,
    client: new FakeLinear({
      teams: [team],
      users: known ? [me, other] : [other],
      issues: issues.map(({ n, title, own }) => {
        const user = own ? me : other;
        return {
          ...anIssue(n, team, title, opsState('ops-todo'), user.name, '2026-11-05', '2026-11-06T10:00:00.000Z'),
          url: `https://linear.app/${label.toLowerCase()}/issue/${team.key}-${n}`,
          assigneeId: user.id,
          assigneeEmail: user.email,
        };
      }),
    }),
  };
}

const DE_TEAM: LinearTeam = { id: 'de-team', key: 'DEOP', name: 'Germany Ops' };
const UK_TEAM: LinearTeam = { id: 'uk-team', key: 'UKOP', name: 'UK Ops' };
const DE_TASKS = [{ n: 1, title: 'Book the hall', own: true }, { n: 2, title: 'Print flyers', own: false }];
const UK_TASKS = [{ n: 3, title: 'Society forms', own: true }, { n: 4, title: 'Budget sheet', own: false }];
const foreign = (tasks: typeof DE_TASKS) => tasks.filter((task) => !task.own);

const deBlock = [
  '<blockquote expandable><b>Germany Ops · Germany</b>',
  '<i>Overdue</i>',
  '• <a href="https://linear.app/de_ops/issue/DEOP-1">DEOP-1</a> Book the hall · 3 d late</blockquote>',
].join('\n');
const ukBlock = [
  '<blockquote expandable><b>UK Ops · UK</b>',
  '<i>Overdue</i>',
  '• <a href="https://linear.app/uk_ops/issue/UKOP-3">UKOP-3</a> Society forms · 3 d late</blockquote>',
].join('\n');

async function briefFor(recipientId: number, workspaces: ReturnType<typeof workspace>[]) {
  const linear = new WorkspaceLinearClient(workspaces);
  const brief = createBriefBuilder({ linear, reader: READER, github: null, repos: [], health: new FakeHealth([]), clock: () => NOW, pick });
  return brief.build(recipientId);
}

const brieftext = (...rows: string[]): string => [GREETING, '', ...rows].join('\n');

describe('whose Linear tasks the brief holds', () => {
  it('lists and counts only the tasks of the recipient in both countries', async () => {
    const result = await briefFor(7001, [workspace('DE_OPS', DE_TEAM, true, DE_TASKS), workspace('UK_OPS', UK_TEAM, true, UK_TASKS)]);

    expect(result.message.summary).toBe(brieftext('<b>Linear DE</b> ⚠️ 1 overdue', '<b>Linear UK</b> ⚠️ 1 overdue', '', 'Health: all quiet'));
    expect(result.message.details).toEqual([deBlock, ukBlock]);
    expect(result.message.linearLinks).toEqual([
      { label: 'Linear DE', url: 'https://linear.app/de_ops' },
      { label: 'Linear UK', url: 'https://linear.app/uk_ops' },
    ]);
    expect(result.counts.overdue).toBe(2);
  });

  it('shows no line, block or link for a country where every task is somebody else\'s', async () => {
    const result = await briefFor(7001, [workspace('DE_OPS', DE_TEAM, true, DE_TASKS), workspace('UK_OPS', UK_TEAM, true, foreign(UK_TASKS))]);

    expect(result.message.summary).toBe(brieftext('<b>Linear</b> ⚠️ 1 overdue', '', 'Health: all quiet'));
    expect(result.message.details).toEqual([deBlock]);
    expect(result.message.linearUrl).toBe('https://linear.app/de_ops');
    expect(result.message.linearLinks).toBeUndefined();
  });

  it('folds Linear into the all quiet line when no task is the recipient\'s', async () => {
    const result = await briefFor(7001, [workspace('DE_OPS', DE_TEAM, true, foreign(DE_TASKS)), workspace('UK_OPS', UK_TEAM, true, foreign(UK_TASKS))]);

    expect(result.message.summary).toBe(brieftext('Linear, Health: all quiet'));
    expect(result.message.details).toEqual([]);
    expect(result.message.linearUrl).toBeNull();
  });

  it('says for one country that the recipient could not be matched, beside the other country\'s own tasks', async () => {
    const result = await briefFor(7001, [workspace('DE_OPS', DE_TEAM, true, DE_TASKS), workspace('UK_OPS', UK_TEAM, false, foreign(UK_TASKS))]);

    expect(result.message.summary).toBe(brieftext('<b>Linear DE</b> ⚠️ 1 overdue', '<b>Linear UK</b> could not match you in Linear', '', 'Health: all quiet'));
    expect(result.message.details).toEqual([deBlock]);
  });

  it('keeps the counts of a matched workspace when another one of the same country has no such user', async () => {
    const exec: LinearTeam = { id: 'exec-team', key: 'DEEX', name: 'Germany Exec' };
    const result = await briefFor(7001, [workspace('DE_EXEC', exec, false, []), workspace('DE_OPS', DE_TEAM, true, DE_TASKS), workspace('UK_OPS', UK_TEAM, true, foreign(UK_TASKS))]);

    expect(result.message.summary).toBe(brieftext('<b>Linear DE</b> ⚠️ 1 overdue · could not match you in Linear', '', 'Linear UK, Health: all quiet'));
  });

  it('shows nobody\'s tasks to a recipient who is not in the people file', async () => {
    const result = await briefFor(7002, [workspace('DE_OPS', DE_TEAM, true, DE_TASKS), workspace('UK_OPS', UK_TEAM, true, UK_TASKS)]);

    expect(result.message.summary).toBe(
      brieftext('<b>Linear DE</b> could not match you in Linear', '<b>Linear UK</b> could not match you in Linear', '', 'Health: all quiet'),
    );
    expect(result.message.details).toEqual([]);
    expect(result.message.linearUrl).toBeNull();
  });

  it('says once that the recipient could not be matched when a workspace names no country', async () => {
    const result = await briefFor(7001, [workspace('MAIN', DE_TEAM, false, foreign(DE_TASKS))]);

    expect(result.message.summary).toBe(brieftext('<b>Linear</b> could not match you in Linear', '', 'Health: all quiet'));
  });

  it('calls Linear unreadable when one workspace fails, even with own tasks in the other', async () => {
    const uk = workspace('UK_OPS', UK_TEAM, true, UK_TASKS);
    uk.client.listIssues = () => Promise.reject(new LinearError('down', 'NETWORK'));

    const result = await briefFor(7001, [workspace('DE_OPS', DE_TEAM, true, DE_TASKS), uk]);

    expect(result.message.summary).toBe(brieftext('<b>Linear</b> could not be read', '', 'Health: all quiet'));
    expect(result.message.details).toEqual([]);
  });
});
