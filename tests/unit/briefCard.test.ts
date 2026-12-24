import { describe, expect, it } from 'vitest';
import { briefCard } from '../../src/brief/card';
import { meetingsToday } from '../../src/brief/today';
import type { BriefData, BriefIssueLine, BriefLinearSection, BriefTeamGroup } from '../../src/brief/types';
import type { Meetings } from '../../src/calendar/meetings';
import { MemoryStore } from '../helpers/memoryStore';

/** Thursday 24 December 2026, 08:00 in Berlin. */
const NOW = new Date('2026-12-24T07:00:00.000Z');
const url = (number: number): string => `https://linear.app/example/issue/OPS-${number}`;
const line = (number: number, title: string, rest: Partial<BriefIssueLine> = {}): BriefIssueLine => ({ identifier: `OPS-${number}`, title, url: url(number), ...rest });
const group = (...lines: BriefIssueLine[]): BriefTeamGroup => ({ teamId: 'DE_OPS:ops', team: 'Operations', country: 'DE', lines, more: 0 });
const linear = (rest: Partial<BriefLinearSection> = {}): BriefLinearSection => ({
  overdue: [],
  overdueCount: 0,
  dueToday: [],
  dueTodayCount: 0,
  dueSoon: [],
  dueSoonCount: 0,
  snoozed: [],
  snoozedCount: 0,
  stuck: [],
  stuckCount: 0,
  url: null,
  countries: [],
  workspaces: [{ country: 'DE', matched: true }],
  ...rest,
});
const data = (rest: Partial<BriefData> = {}): BriefData => ({ linear: linear(), github: { configured: false, repos: [] }, health: [], mail: null, ...rest });

describe('the brief as the app shows it', () => {
  it('lists meetings by time, then tasks with the longest late first, then what waits for a review', () => {
    const card = briefCard(
      data({
        today: { meetings: [{ title: 'Crew stand-up', startAt: new Date('2026-12-24T09:00:00Z'), meetLink: 'https://meet.google.com/abc-defg-hij' }], complete: true, uk: false },
        linear: linear({ dueToday: [group(line(1, 'Confirm the caterer'))], overdue: [group(line(2, 'Room booking', { daysLate: 1 })), group(line(3, 'Sponsor contract', { daysLate: 3 }))] }),
        github: {
          configured: true,
          repos: [{ repo: 'site', ok: true, open: 1, drafts: 0, oldestDays: 1, branch: 'main', ciFailing: false, reviews: [{ title: 'Ticket page fix', url: 'https://github.com/example/site/pull/4', author: 'timur' }] }],
        },
      }),
      NOW,
    );

    expect(card.markdown).toBe(
      [
        '### Thursday, 24 December\u2060',
        '#### Today\n- **10:00** [Crew stand-up](https://meet.google.com/abc-defg-hij)',
        `#### Due today\n- [Confirm the caterer](${url(1)})`,
        `#### Late\n- [Sponsor contract](${url(3)}) *3 days*\n- [Room booking](${url(2)}) *1 day*`,
        '#### To review\n- [Ticket page fix](https://github.com/example/site/pull/4) *timur*',
      ].join('\n\n'),
    );
  });

  it('gives a person in the UK the time in London', () => {
    const today = { meetings: [{ title: 'Call', startAt: new Date('2026-12-24T09:00:00Z'), meetLink: null }], complete: true, uk: true };

    expect(briefCard(data({ today }), NOW).markdown).toContain('- **09:00** Call');
  });

  it('shows a title as it was written, never as formatting or a link', () => {
    const title = 'Fix *all* [here](https://bad.example) `now` #1';

    expect(briefCard(data({ linear: linear({ dueToday: [group(line(1, title))] }) }), NOW).markdown).toContain(
      `- [Fix \\*all\\* \\[here\\](https:\u2060//bad.example) \\\`now\\\` \\#1](${url(1)})`,
    );
  });

  it.each([
    [8, 8, null],
    [9, 8, '- 1 more'],
  ])('shows %i tasks of a section as %i rows and a count of the rest', (tasks, rows, more) => {
    const lines = Array.from({ length: tasks }, (_, at) => line(at + 1, `Task ${at + 1}`));
    const listed = briefCard(data({ linear: linear({ dueToday: [group(...lines)] }) }), NOW)
      .markdown.split('\n')
      .filter((row) => row.startsWith('- '));

    expect(listed.filter((row) => row.startsWith('- [Task'))).toHaveLength(rows);
    expect(listed.find((row) => row.endsWith('more')) ?? null).toBe(more);
  });

  it('says so when nothing waits, and names what could not be read', () => {
    expect(briefCard(data(), NOW).markdown).toBe('### Thursday, 24 December\u2060\n\nNothing is waiting for you today.');
    expect(briefCard(data({ linear: null, today: { meetings: [], complete: false, uk: false } }), NOW).markdown).toMatch(/^#### Also\n- Not every meeting could be checked\n- Linear /m);
  });
});

describe('the meetings of the day', () => {
  it('takes what is left of this Berlin day, asked for or invited to, soonest first', async () => {
    const store = new MemoryStore();
    const add = async (id: string, startAt: string, endAt: string, creatorTelegramId = 7001): Promise<void> => {
      const meeting = { id, eventId: id, title: id, startAt: new Date(startAt), endAt: new Date(endAt), inviteeCount: 1, creatorTelegramId, chatId: 7001, threadId: null, createdAt: NOW };
      await store.reserveCalendarMeeting(meeting, null);
      await store.activateCalendarMeeting(id, `https://meet.google.com/${id}`);
    };
    await add('late', '2026-12-24T22:30:00Z', '2026-12-24T22:50:00Z');
    await add('early', '2026-12-24T09:00:00Z', '2026-12-24T09:30:00Z');
    await add('ended', '2026-12-24T06:00:00Z', '2026-12-24T06:30:00Z');
    await add('tomorrow', '2026-12-24T23:00:00Z', '2026-12-24T23:30:00Z');
    await add('invited', '2026-12-24T10:00:00Z', '2026-12-24T10:30:00Z', 7002);
    await add('of-others', '2026-12-24T11:00:00Z', '2026-12-24T11:30:00Z', 7002);
    await store.insertRegisterPerson({ name: 'Amina Example', source: 'people', now: NOW, telegramId: 7001, email: 'amina@example.org' });
    const google: Pick<Meetings, 'event'> = {
      event: (eventId) => Promise.resolve({ attendees: [{ email: eventId === 'invited' ? 'amina@example.org' : 'bek@example.org' }], complete: true, etag: 'e' }),
    };

    const today = await meetingsToday(store, google as Meetings, 7001, NOW);

    expect(today.meetings.map(({ title }) => title)).toEqual(['early', 'invited', 'late']);
  });
});
