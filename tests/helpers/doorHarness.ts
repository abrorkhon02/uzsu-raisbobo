import type { User } from 'grammy/types';
import { expect } from 'vitest';
import {
  createHarness as createBaseHarness,
  HOUR,
  MEMBER_GROUP_ID,
  MINUTE,
  testPrisma,
  TG as BASE_TG,
  usingPrisma,
  type Harness as BaseHarness,
  type HarnessOptions as BaseOptions,
} from './harness';
import type { Pick } from '../../src/text';
import type { Store } from '../../src/store/types';
import { TEST_LINKS } from './doorSpec';
import { chatMemberUpdate, groupCallback, type ShownMessage } from './telegram';

// The Doorman's test harness, on top of the RaisBobo harness: a bot with the
// door switched on for the member chat. The ported tests keep the Doorman's
// names, so GROUP_ID here is the member chat.

export { HOUR, MINUTE, testPrisma, usingPrisma };
export const GROUP_ID = MEMBER_GROUP_ID;
export const TG = BASE_TG;
export type Harness = BaseHarness;

/** Wednesday 28 October 2026, 09:00 in Berlin (CET, UTC+1: daylight saving ended on 25 October). */
export const START_TIME = new Date('2026-10-28T08:00:00.000Z');

export interface DoorHarnessOptions {
  /** Reuse a store as it is, as after a restart; otherwise a fresh, empty one. */
  store?: Store;
  now?: Date;
  /** Default 48, the value the reminder text promises. */
  reminderHours?: number;
  /** Reuse the clock of an earlier harness. */
  clock?: { value: Date };
  /** Chooses among text variants; default is the first variant of every family. */
  pick?: Pick;
  /** Telegram user id of the old Wachter bot; default: unset. */
  wachterUserId?: number;
  /** Telegram user ids the door ignores completely; default: none. */
  observerUserIds?: readonly number[];
}

/** A bot on the offline Telegram stub with the door on for the member chat. */
export async function createHarness(options: DoorHarnessOptions = {}): Promise<Harness> {
  const base: BaseOptions = {
    now: options.now ?? START_TIME,
    ...(options.store ? { store: options.store } : {}),
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.pick ? { pick: options.pick } : {}),
    door: {
      memberChatId: MEMBER_GROUP_ID,
      reminderHours: options.reminderHours ?? 48,
      links: TEST_LINKS,
      ...(options.wachterUserId === undefined ? {} : { wachterUserId: options.wachterUserId }),
      ...(options.observerUserIds === undefined ? {} : { observerUserIds: options.observerUserIds }),
    },
  };
  return createBaseHarness(base);
}

/** A person joins through a chat_member update; returns the welcome the bot posted for them. */
export async function join(h: Harness, who: User): Promise<ShownMessage> {
  const before = h.tg.messagesTo(GROUP_ID).length;
  await h.send(chatMemberUpdate(GROUP_ID, who, 'left', 'member'));
  expect(h.tg.messagesTo(GROUP_ID).length).toBe(before + 1);
  return h.tg.latestShown(GROUP_ID);
}

/** A person leaves through a chat_member update. */
export async function leave(h: Harness, who: User): Promise<void> {
  await h.send(chatMemberUpdate(GROUP_ID, who, 'member', 'left'));
}

/** Presses the Done button of a message in the member chat. */
export async function press(h: Harness, who: User, message: ShownMessage): Promise<void> {
  const data = message.buttons[0]?.data;
  if (data === undefined) throw new Error('the message has no callback button');
  await h.send(groupCallback(who, message.chatId, data, message.messageId));
}

/** The members table as the store holds it. */
export async function memberOf(h: Harness, who: User) {
  const member = await h.store.findMember(who.id);
  if (!member) throw new Error('no member row');
  return member;
}
