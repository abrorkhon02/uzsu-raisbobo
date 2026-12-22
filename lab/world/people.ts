import { parseAccessRegister, type AccessRegister } from '../../src/accessRegister';
import { People } from '../../src/people';
import type { LabGroup } from '../telegram';

// Everybody here is invented. The surnames are made from Uzbek words for lab, test, sample and exercise.

export type LabRole = 'exec' | 'officer' | 'member' | 'missing details' | 'stranger';

export interface LabPerson {
  key: string;
  id: number;
  name: string;
  username?: string;
  email: string;
  role: LabRole;
  country: 'DE' | 'UK';
  position: string;
  /** Has an account in the lab's Linear. */
  linear: boolean;
}

const person = (key: string, id: number, name: string, role: LabRole, country: 'DE' | 'UK', position: string, linear = false): LabPerson => ({
  key,
  id,
  name,
  username: `${key}_lab`,
  email: `${key}@lab.example`,
  role,
  country,
  position,
  linear,
});

export const LAB_PEOPLE: readonly LabPerson[] = [
  person('anora', 910001, 'Anora Labzoda', 'exec', 'DE', 'Chairperson', true),
  person('jahon', 910002, 'Jahon Sinovov', 'exec', 'DE', 'Head of IT', true),
  person('malika', 910003, 'Malika Namunaeva', 'exec', 'UK', 'Head of UK', true),
  person('bahrom', 910004, 'Bahrom Mashqov', 'officer', 'DE', 'Operations officer', true),
  person('kamola', 910005, 'Kamola Tajribaeva', 'officer', 'UK', 'Events officer', true),
  person('sardor', 910006, 'Sardor Taxminov', 'officer', 'DE', 'IT officer', true),
  person('nilufar', 910007, 'Nilufar Mashqova', 'member', 'DE', 'Student, Munich'),
  person('otabek', 910008, 'Otabek Namunaev', 'member', 'DE', 'Student, Aachen'),
  person('sevara', 910009, 'Sevara Sinovova', 'member', 'UK', 'Student, Leeds'),
  person('daler', 910010, 'Daler Tajribaev', 'member', 'UK', 'Student, Glasgow'),
  person('madina', 910011, 'Madina Labzodaeva', 'member', 'DE', 'Volunteer, Berlin'),
  { ...person('umida', 910012, 'Umida Taxminova', 'missing details', 'DE', ''), username: undefined },
  person('rustam', 910013, 'Rustam Begonaev', 'stranger', 'DE', ''),
];

export function lab(key: string): LabPerson {
  const found = LAB_PEOPLE.find((each) => each.key === key);
  if (found === undefined) throw new Error(`nobody in the lab is called ${key}`);
  return found;
}

const ids = (...keys: string[]): number[] => keys.map((key) => lab(key).id);

export const CHATS = { leadership: -1009100000001, uk: -1009100000002, members: -1009100000003, ukMembers: -1009100000004, it: -1009100000005, events: -1009100000006 } as const;
export type ChatKey = keyof typeof CHATS;

export const LAB_GROUPS: readonly LabGroup[] = [
  { chatId: CHATS.leadership, title: 'Lab Leadership DE', topics: [{ id: 2, name: 'Finance' }, { id: 3, name: 'Partners' }], members: ids('anora', 'jahon', 'malika', 'bahrom') },
  { chatId: CHATS.uk, title: 'Lab Leadership UK', members: ids('malika', 'kamola', 'anora') },
  { chatId: CHATS.members, title: 'Lab Members Germany', members: ids('anora', 'jahon', 'bahrom', 'sardor', 'nilufar', 'otabek', 'madina', 'umida') },
  { chatId: CHATS.ukMembers, title: 'Lab Members UK', members: ids('malika', 'kamola', 'sevara', 'daler') },
  { chatId: CHATS.it, title: 'Lab IT Team', members: ids('jahon', 'sardor', 'anora') },
  { chatId: CHATS.events, title: 'Lab Spring Festival', members: ids('anora', 'bahrom', 'kamola', 'nilufar', 'madina', 'sevara') },
];

export const LAB_ALLOWLIST = new People(
  LAB_PEOPLE.filter((each) => each.linear).map((each) => ({ name: each.name, telegramId: each.id, telegramUsername: each.username, linearEmail: each.email })),
);

/** The access register, checked by the same rules as the real file. */
export function labRegister(): AccessRegister {
  const file = {
    groups: [
      { key: 'leadership', chatId: CHATS.leadership, country: 'DE', kind: 'exec', branch: 'DE', team: 'leadership', linearTeams: ['OPS', 'IT'] },
      { key: 'uk', chatId: CHATS.uk, country: 'UK', kind: 'exec', branch: 'UK', team: 'leadership', linearTeams: ['UK'] },
      { key: 'members', chatId: CHATS.members, country: 'DE', kind: 'members', branch: 'DE', team: 'other' },
      { key: 'uk-members', chatId: CHATS.ukMembers, country: 'UK', kind: 'members', branch: 'UK', team: 'other' },
      { key: 'it', chatId: CHATS.it, country: 'DE', kind: 'exec', branch: 'DE', team: 'it', linearTeams: ['IT'] },
      { key: 'events', chatId: CHATS.events, country: 'DE', kind: 'members', branch: 'DE', team: 'operations' },
    ],
    globalRoles: [{ telegramId: lab('anora').id, level: 'chairperson', team: 'leadership' }],
    exec: ids('anora', 'jahon', 'malika'),
    brief: ids('anora'),
    mail: { INFO: ids('anora', 'jahon') },
    owner: lab('anora').id,
    members: { dailyRequests: 200 },
  };
  return parseAccessRegister(JSON.stringify(file), { people: LAB_ALLOWLIST, groupChatId: CHATS.leadership });
}
