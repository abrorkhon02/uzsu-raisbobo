import type { Meetings } from '../calendar/meetings';
import { berlinDate } from '../clock';
import type { Store } from '../store/types';
import { guestMeetings } from '../tools/guestMeetings';
import type { BriefToday } from './types';

/** The meetings of today that this person asked for or is a guest of and that have not ended, soonest first. */
export async function meetingsToday(store: Store, meetings: Meetings, userId: number, now: Date): Promise<BriefToday> {
  const [own, guest, person] = await Promise.all([
    store.listCalendarMeetings({ endsAfter: now, creatorTelegramId: userId }),
    guestMeetings(store, meetings, null, userId, now),
    store.findRegisterPersonByContact({ telegramId: userId }),
  ]);
  const rows = [...own, ...guest.meetings.map(({ meeting }) => meeting)]
    .filter(({ startAt }) => berlinDate(startAt) <= berlinDate(now))
    .toSorted((a, b) => a.startAt.getTime() - b.startAt.getTime())
    .map(({ title, startAt, meetLink }) => ({ title, startAt, meetLink }));
  return { meetings: rows, complete: !guest.unchecked, uk: person?.country === 'UK' };
}
