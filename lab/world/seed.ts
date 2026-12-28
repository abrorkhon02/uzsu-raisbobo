import { randomUUID } from 'node:crypto';
import { addDays, berlinDate, berlinDayStart } from '../../src/clock';
import { encryptForUser } from '../../src/calendar/crypto';
import type { CalendarSettings } from '../../src/calendar/config';
import { newEventId } from '../../src/calendar/meetings';
import type { LinearClient } from '../../src/linear/types';
import type { Logger } from '../../src/logger';
import { seedRegisterFromPeople, syncRegisterFromLinear } from '../../src/register/seed';
import type { Store } from '../../src/store/types';
import { FULL_SCOPE, type FakeGoogle } from '../../tests/helpers/fakeGoogle';
import type { LabTelegram } from '../telegram';
import { ago, dated } from './dates';
import { labTalks } from './messages';
import { CHATS, lab, LAB_ALLOWLIST, LAB_GROUPS, LAB_PEOPLE } from './people';
import { seedQuestions } from './questions';

export interface SeedDeps {
  store: Store;
  telegram: LabTelegram;
  linear: LinearClient;
  google: FakeGoogle;
  calendar: CalendarSettings;
  logger: Logger;
  now: Date;
}

/** Writes the invented world into the empty database, and the same past into the stand-ins. */
export async function seedWorld(deps: SeedDeps): Promise<void> {
  await seedPeople(deps);
  await seedChats(deps);
  await seedMeetings(deps);
  await seedQuestions(deps);
}

/** The register as it grows live: people.json first, then everyone else, who gains a Linear link from the sync. */
export async function seedPeople({ store, linear, logger, now }: Pick<SeedDeps, 'store' | 'linear' | 'logger' | 'now'>): Promise<void> {
  await seedRegisterFromPeople(store, LAB_ALLOWLIST, now, logger);
  for (const person of LAB_PEOPLE) {
    if (person.role === 'stranger') continue;
    const details = person.role !== 'missing details';
    if (!person.listed) {
      await store.insertRegisterPerson({ name: person.name, telegramId: person.id, telegramUsername: person.username ?? null, email: details ? person.email : null, country: person.country, source: 'telegram', now });
    }
    if (details) await store.saveMemberDetails({ telegramId: person.id, fullName: person.name, email: person.email, position: person.position, now });
  }
  await syncRegisterFromLinear({ store, linear, clock: () => now, logger });
}

async function seedChats({ store, telegram, now }: SeedDeps): Promise<void> {
  const joined = ago(now, 30);
  for (const group of LAB_GROUPS) {
    for (const topic of group.topics ?? []) await store.saveForumTopic({ chatId: group.chatId, threadId: topic.id, name: topic.name, now });
    for (const telegramId of group.members) {
      await store.recordGroupMembership({ chatId: group.chatId, telegramId, status: 'member', source: 'import', at: joined, allowNewPerson: false });
    }
  }
  let messageId = 1000;
  for (const talk of labTalks()) {
    const chatId = CHATS[talk.chat];
    const chatTitle = LAB_GROUPS.find((group) => group.chatId === chatId)!.title;
    for (const [at, line] of talk.lines.entries()) {
      const [, key, words] = /^(\w+): (.*)$/.exec(line)!;
      const sender = lab(key!);
      const text = dated(words!, now);
      const date = ago(now, talk.daysAgo, at * 4);
      messageId += 1;
      telegram.past(chatId, sender.id, messageId, date, text, talk.threadId);
      await store.recordChatMessage({ chatId, conversationId: null, threadId: talk.threadId ?? null, messageId, senderId: sender.id, senderName: sender.name, chatTitle, date, text });
    }
  }
}

interface LabMeeting {
  title: string;
  /** Days from today, then hours and minutes of the Berlin day. */
  day: number;
  at: readonly [hour: number, minute: number];
  minutes: number;
  chat: number;
  creator: string;
  invited: readonly string[];
}

const MEETINGS: readonly LabMeeting[] = [
  { title: 'Leadership call', day: 1, at: [19, 0], minutes: 60, chat: CHATS.leadership, creator: 'anora', invited: ['jahon', 'malika', 'bahrom'] },
  { title: 'Spring Festival: stage and sound', day: 3, at: [18, 30], minutes: 45, chat: CHATS.events, creator: 'anora', invited: ['bahrom', 'kamola', 'madina'] },
  { title: 'Member card: first test', day: 6, at: [20, 0], minutes: 30, chat: CHATS.it, creator: 'jahon', invited: ['sardor', 'anora'] },
];

async function seedMeetings({ store, google, calendar, now }: SeedDeps): Promise<void> {
  const admin = calendar.adminTelegramId;
  await store.saveCalendarAccount({
    telegramUserId: admin,
    googleEmail: calendar.accountEmail,
    refreshTokenEnc: encryptForUser(calendar.key, admin, 'lab-refresh-token'),
    scopes: FULL_SCOPE,
    connectedAt: now,
    updatedAt: now,
  });
  for (const { title, day, at: [hour, minute], minutes, chat, creator, invited } of MEETINGS) {
    const startAt = new Date(berlinDayStart(addDays(berlinDate(now), day)).getTime() + (hour * 60 + minute) * 60_000);
    const endAt = new Date(startAt.getTime() + minutes * 60_000);
    const meeting = { id: randomUUID(), eventId: newEventId(), title, startAt, endAt, inviteeCount: invited.length, creatorTelegramId: lab(creator).id, chatId: chat, threadId: null, createdAt: ago(now, 2) };
    google.events.set(meeting.eventId, {
      id: meeting.eventId,
      etag: `"lab-${meeting.eventId}"`,
      summary: title,
      start: { dateTime: startAt.toISOString() },
      end: { dateTime: endAt.toISOString() },
      attendees: invited.map((key) => ({ email: lab(key).email })),
    });
    await store.reserveCalendarMeeting(meeting, null);
    await store.activateCalendarMeeting(meeting.id, 'https://meet.google.com/abc-defg-hij');
  }
}
