import { describe, expect, it } from 'vitest';
import { execMenu, groupMenu, memberMenu } from '../../src/commandMenu';
import type { Reader } from '../../src/mentions/mentions';
import { skillsOf } from '../../src/mentions/skills';
import { nextRun } from '../../src/skills/due';
import { PAGE_COMMANDS } from '../../site/chat/assets/mention.js';
import { skillName } from '../../src/skills/names';
import { memberToolList, officerToolList, toolList } from '../../src/tools/definitions';
import { AT, DE_LEADS, EXEC, MEMBER, MentionRig, OFFICER } from '../helpers/mentions';

const names = (tools: { name: string }[]): ReadonlySet<string> => new Set(tools.map((tool) => tool.name));
const ids = async (rig: MentionRig, reader: Reader, offered: ReadonlySet<string>): Promise<string[]> => (await skillsOf(rig, reader, offered)).map((skill) => skill.id);

/** The one group a head of its team may summarise. */
const TAGGED = [{ key: 'de-infocom', chatId: DE_LEADS, country: 'DE', kind: 'exec', branch: 'DE', team: 'infocom' }] as const;

describe('the "/" list', () => {
  it('offers an exec with a role every skill, each with a text to send or to finish', async () => {
    const rig = new MentionRig({ globalRoles: [{ telegramId: EXEC.userId, level: 'chairperson', team: 'other' }] });
    expect(await skillsOf(rig, EXEC, names(toolList({ calendar: true })))).toEqual([
      { id: 'tasks', name: 'tasks', title: 'My tasks', line: 'Your open tasks', run: 'What are my open tasks?' },
      { id: 'summary', name: 'summary', title: 'Summarize a chat', line: 'Sum up a chat', start: 'Summarize ', pick: 'group' },
      { id: 'search', name: 'search', title: 'Search UzSU documents', line: 'Search UzSU documents', start: 'Search the UzSU documents for ', hint: 'topic' },
      { id: 'meeting', name: 'meeting', title: 'Schedule a meeting', line: 'Plan a meeting', start: 'Schedule a meeting with ', hint: 'who and when' },
      { id: 'meetings', name: 'meetings', title: 'Coming meetings', line: 'Coming meetings', run: 'What meetings are coming up?' },
      { id: 'reminder', name: 'remind', title: 'Set a reminder', line: 'Set a reminder', start: 'Remind me to ', hint: 'what and when' },
      { id: 'reminders', name: 'reminders', title: 'My reminders', line: 'Your reminders', run: 'What are my reminders?' },
      { id: 'person', name: 'find', title: 'Find a person', line: 'Find a person', start: 'Who is ', hint: 'name' },
      { id: 'issue', name: 'issue', title: 'Create a Linear issue', line: 'New Linear task', start: 'Create a Linear issue: ', hint: 'what needs doing' },
      { id: 'projects', name: 'projects', title: 'Linear projects', line: 'Linear projects', run: 'Which Linear projects are there?' },
      { id: 'news', name: 'new', title: "What's new", line: "What's new", run: "What's new?" },
    ]);
  });

  it('offers a member no people, no Linear and no meeting while the calendar is off', async () => {
    expect(await ids(new MentionRig(), MEMBER, names(memberToolList()))).toEqual(['search', 'reminder', 'reminders', 'news']);
  });

  it('offers a linked officer the Linear skills, and still no people', async () => {
    expect(await ids(new MentionRig(), OFFICER, names(officerToolList({ calendar: true })))).toEqual(['tasks', 'search', 'meeting', 'meetings', 'reminder', 'reminders', 'issue', 'projects']);
  });

  it('offers a summary only to someone whose role opens a group', async () => {
    const rig = new MentionRig({ groups: TAGGED });
    await rig.person('Head Person', { telegramId: OFFICER.userId });
    await rig.store.replaceStructureRoles('DE', [{ name: 'Head Person', branch: 'DE', team: 'infocom', role: 'Executive', level: 'executive', toConfirm: false }], AT, AT);
    // Only execs may name groups, so an officer types the name of the chat.
    expect(await skillsOf(rig, OFFICER, new Set(['summarize_chat']))).toEqual([{ id: 'summary', name: 'summary', title: 'Summarize a chat', line: 'Sum up a chat', start: 'Summarize the chat ' }]);
    expect(await ids(rig, MEMBER, new Set(['summarize_chat']))).toEqual([]);
  });

  it('offers no summary when the only group is kept out of the memory', async () => {
    const globalRoles = [{ telegramId: EXEC.userId, level: 'chairperson', team: 'other' }] as const;
    expect(await ids(new MentionRig({ groups: TAGGED, globalRoles, memory: { exclude: [DE_LEADS] } }), EXEC, new Set(['summarize_chat']))).toEqual([]);
    expect(await ids(new MentionRig({ groups: TAGGED, globalRoles }), EXEC, new Set(['summarize_chat']))).toEqual(['summary']);
  });
});

describe('the name of a skill', () => {
  it.each([
    ['Monday', { name: 'monday' }],
    [' душанба ', { name: 'душанба' }],
    ['uk_2-week', { name: 'uk_2-week' }],
    ['a'.repeat(24), { name: 'a'.repeat(24) }],
    ['a'.repeat(25), null],
    ['two words', null],
    ['/monday', null],
    ['', null],
    ['Issue', 'taken'],
    ['feedback-notes', 'taken'],
    ['feedbacks', { name: 'feedbacks' }],
  ])('reads %j', (typed, name) => {
    expect(skillName(typed)).toEqual(name);
  });

  it('is taken by every command the Mini App answers itself, other spellings included', () => {
    const names = PAGE_COMMANDS.flatMap(({ name, also = [] }) => [name, ...also]);
    expect(names).toEqual(expect.arrayContaining(['feedback', 'my_feedback', 'my-cases', 'routines', 'reminders', 'settings', 'commands']));
    expect(names.filter((name) => skillName(name) !== 'taken')).toEqual([]);
  });

  it('is taken by every command of the menus', () => {
    const commands = [...memberMenu, ...groupMenu, ...execMenu(true, true, true, true, true)].map(({ command }) => command);
    expect(commands.filter((command) => skillName(command) !== 'taken')).toEqual([]);
  });
});

describe('the next date of a scheduled skill', () => {
  const MONDAY = [1];
  const SUNDAY = [7];
  const next = (days: number[], minuteOfDay: number, after: string): string => nextRun(days, minuteOfDay, new Date(after)).toISOString();

  it('comes an hour later on the day the clocks skip its time, and at the wall-clock time again after it', () => {
    // Berlin moves from 02:00 to 03:00 on 28 March 2027, so 02:30 does not exist that night.
    expect(next(SUNDAY, 2 * 60 + 30, '2027-03-27T12:00:00.000Z')).toBe('2027-03-28T01:30:00.000Z');
    expect(next(MONDAY, 9 * 60, '2027-03-28T01:30:00.000Z')).toBe('2027-03-29T07:00:00.000Z');
  });

  it('is next week at the time itself and today one minute before it', () => {
    expect(next(MONDAY, 9 * 60, '2026-11-09T08:00:00.000Z')).toBe('2026-11-16T08:00:00.000Z');
    expect(next(MONDAY, 9 * 60, '2026-11-09T07:59:00.000Z')).toBe('2026-11-09T08:00:00.000Z');
  });
});
