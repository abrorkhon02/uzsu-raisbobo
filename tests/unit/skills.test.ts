import { describe, expect, it } from 'vitest';
import type { Reader } from '../../src/mentions/mentions';
import { skillsOf } from '../../src/mentions/skills';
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
      { id: 'tasks', title: 'My tasks', line: 'Your open Linear issues', run: 'What are my open tasks?' },
      { id: 'summary', title: 'Summarize a chat', line: 'What happened in a UzSU group', start: 'Summarize ', pick: 'group' },
      { id: 'meeting', title: 'Schedule a meeting', line: 'With a Google Meet link', start: 'Schedule a meeting with ', hint: 'who and when' },
      { id: 'reminder', title: 'Set a reminder', line: 'A private message at the right time', start: 'Remind me to ', hint: 'what and when' },
      { id: 'person', title: 'Find a person', line: 'By name, team or role', start: 'Who is ', hint: 'name' },
      { id: 'issue', title: 'Create a Linear issue', line: 'On a card you confirm', start: 'Create a Linear issue: ', hint: 'what needs doing' },
      { id: 'news', title: "What's new", line: 'The latest changes to Rais', run: "What's new?" },
    ]);
  });

  it('offers a member no people, no Linear and no meeting while the calendar is off', async () => {
    expect(await ids(new MentionRig(), MEMBER, names(memberToolList()))).toEqual(['reminder', 'news']);
  });

  it('offers a linked officer the Linear skills, and still no people', async () => {
    expect(await ids(new MentionRig(), OFFICER, names(officerToolList({ calendar: true })))).toEqual(['tasks', 'meeting', 'reminder', 'issue']);
  });

  it('offers a summary only to someone whose role opens a group', async () => {
    const rig = new MentionRig({ groups: TAGGED });
    await rig.person('Head Person', { telegramId: OFFICER.userId });
    await rig.store.replaceStructureRoles('DE', [{ name: 'Head Person', branch: 'DE', team: 'infocom', role: 'Executive', level: 'executive', toConfirm: false }], AT, AT);
    // Only execs may name groups, so an officer types the name of the chat.
    expect(await skillsOf(rig, OFFICER, new Set(['summarize_chat']))).toEqual([{ id: 'summary', title: 'Summarize a chat', line: 'What happened in a UzSU group', start: 'Summarize the chat ' }]);
    expect(await ids(rig, MEMBER, new Set(['summarize_chat']))).toEqual([]);
  });

  it('offers no summary when the only group is kept out of the memory', async () => {
    const globalRoles = [{ telegramId: EXEC.userId, level: 'chairperson', team: 'other' }] as const;
    expect(await ids(new MentionRig({ groups: TAGGED, globalRoles, memory: { exclude: [DE_LEADS] } }), EXEC, new Set(['summarize_chat']))).toEqual([]);
    expect(await ids(new MentionRig({ groups: TAGGED, globalRoles }), EXEC, new Set(['summarize_chat']))).toEqual(['summary']);
  });
});
