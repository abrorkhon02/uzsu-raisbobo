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
  /** On people.json, which holds the first name only. */
  listed: boolean;
  /** What the lab's Linear calls their account; null without one. */
  linearName: string | null;
}

/** On people.json with an account in Linear under `linearName`, the full name when it is not given. */
const person = (key: string, id: number, name: string, role: LabRole, country: 'DE' | 'UK', position: string, gaps: { listed?: boolean; linearName?: string | null } = {}): LabPerson => ({
  key,
  id,
  name,
  username: `${key}_lab`,
  email: `${key}@lab.example`,
  role,
  country,
  position,
  listed: gaps.listed ?? true,
  linearName: gaps.linearName === undefined ? name : gaps.linearName,
});

/** Neither on people.json nor in Linear. */
const OUTSIDE = { listed: false, linearName: null } as const;

// The gaps of real use, so that the list, the register and Linear do not all hold the same full names.
export const LAB_PEOPLE: readonly LabPerson[] = [
  person('anora', 910001, 'Anora Labzoda', 'exec', 'DE', 'Chairperson'),
  person('jahon', 910002, 'Jahon Sinovov', 'exec', 'DE', 'Head of IT'),
  person('malika', 910003, 'Malika Namunaeva', 'exec', 'UK', 'Head of UK'),
  person('bahrom', 910004, 'Bahrom Mashqov', 'officer', 'DE', 'Operations officer'),
  // Linear knows these two by a first name only and by the address.
  person('kamola', 910005, 'Kamola Tajribaeva', 'officer', 'UK', 'Events officer', { linearName: 'Kamola' }),
  person('sardor', 910006, 'Sardor Taxminov', 'officer', 'DE', 'IT officer', { linearName: 'sardor@lab.example' }),
  person('nilufar', 910007, 'Nilufar Mashqova', 'member', 'DE', 'Student, Munich', OUTSIDE),
  person('otabek', 910008, 'Otabek Namunaev', 'member', 'DE', 'Student, Aachen', OUTSIDE),
  person('sevara', 910009, 'Sevara Sinovova', 'member', 'UK', 'Student, Leeds', OUTSIDE),
  person('daler', 910010, 'Daler Tajribaev', 'member', 'UK', 'Student, Glasgow', OUTSIDE),
  person('madina', 910011, 'Madina Labzodaeva', 'member', 'DE', 'Volunteer, Berlin', OUTSIDE),
  { ...person('umida', 910012, 'Umida Taxminova', 'missing details', 'DE', '', OUTSIDE), username: undefined },
  person('rustam', 910013, 'Rustam Begonaev', 'stranger', 'DE', '', OUTSIDE),
  // An exec with a Linear account who was never put on people.json.
  person('dilshod', 910014, 'Dilshod Sinovzoda', 'exec', 'DE', 'Head of Partners', { listed: false }),
  // An exec without a Linear account.
  person('gulnora', 910015, 'Gulnora Mashqzoda', 'exec', 'UK', 'UK Secretary', { linearName: null }),
  // Shares the first name of `sardor`.
  person('sardorn', 910016, 'Sardor Namunazoda', 'officer', 'DE', 'Web officer', { listed: false }),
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
  { chatId: CHATS.leadership, title: 'Lab Leadership DE', topics: [{ id: 2, name: 'Finance' }, { id: 3, name: 'Partners' }], members: ids('anora', 'jahon', 'malika', 'bahrom', 'dilshod') },
  { chatId: CHATS.uk, title: 'Lab Leadership UK', members: ids('malika', 'kamola', 'anora', 'gulnora') },
  { chatId: CHATS.members, title: 'Lab Members Germany', members: ids('anora', 'jahon', 'bahrom', 'sardor', 'nilufar', 'otabek', 'madina', 'umida') },
  { chatId: CHATS.ukMembers, title: 'Lab Members UK', members: ids('malika', 'kamola', 'sevara', 'daler') },
  { chatId: CHATS.it, title: 'Lab IT Team', members: ids('jahon', 'sardor', 'anora', 'sardorn') },
  { chatId: CHATS.events, title: 'Lab Spring Festival', members: ids('anora', 'bahrom', 'kamola', 'nilufar', 'madina', 'sevara') },
];

export const LAB_ALLOWLIST = new People(
  LAB_PEOPLE.filter((each) => each.listed).map((each) => ({ name: each.name.split(' ')[0]!, telegramId: each.id, telegramUsername: each.username, linearEmail: each.email })),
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
    exec: ids('anora', 'jahon', 'malika', 'gulnora'),
    brief: ids('anora'),
    mail: { INFO: ids('anora', 'jahon') },
    owner: lab('anora').id,
    members: { dailyRequests: 200 },
  };
  return parseAccessRegister(JSON.stringify(file), { people: LAB_ALLOWLIST, groupChatId: CHATS.leadership });
}
