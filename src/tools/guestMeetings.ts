import { invitedAs, MeetingError, type Meetings } from '../calendar/meetings';
import { containsEmail } from '../notion/write';
import type { CalendarMeeting, Store } from '../store/types';
import { singleLine, truncate } from '../text';

/** Said when Google could not tell whether the asker is a guest of a meeting; it names no meeting. */
export const GUEST_CHECK_FAILED = 'Whether this person is a guest of other meetings could not be checked at Google just now. Say so, and that they can try again later; never say that they are not invited.';
/** The meetings of others an asker is a guest of, each with who can cancel it, and whether some guest list could not be read. */
interface GuestMeetings {
  meetings: { meeting: CalendarMeeting; managers: string }[];
  unchecked: boolean;
}
export const NOT_A_GUEST: GuestMeetings = { meetings: [], unchecked: false };
/** Meetings whose guests one call looks up at Google, soonest first. */
const MAX_GUEST_CHECKS = 25;

/**
 * The upcoming meetings someone else asked for that the asker is a guest of. Google's guest list is compared with the
 * asker's own address in the people register, taken by their Telegram id and never from the message. A private chat
 * (`group` null) covers every meeting, a group only those asked for in it, so no answer tells a group about a meeting elsewhere. A
 * meeting whose guests cannot be read, or are read in part without the asker, is left out and only sets `unchecked`.
 */
export async function guestMeetings(store: Store, meetings: Meetings, group: number | null, askerId: number, now: Date): Promise<GuestMeetings> {
  const email = (await store.findRegisterPersonByContact({ telegramId: askerId }))?.email ?? null;
  if (email === null) return NOT_A_GUEST;
  const others = (await store.listCalendarMeetings({ endsAfter: now })).filter(
    (meeting) => meeting.creatorTelegramId !== askerId && meeting.inviteeCount > 0 && (group === null || meeting.chatId === group),
  );
  let unchecked = others.length > MAX_GUEST_CHECKS;
  const found = await Promise.all(
    others.slice(0, MAX_GUEST_CHECKS).map(async (meeting) => {
      try {
        const event = await meetings.event(meeting.eventId);
        if (invitedAs(event, email)) return [meeting];
        if (!event.complete) unchecked = true;
      } catch (error) {
        if (!(error instanceof MeetingError)) throw error;
        // An event gone from Google has no guests.
        if (error.code !== 'gone') unchecked = true;
      }
      return [];
    }),
  );
  const invited: GuestMeetings['meetings'] = [];
  for (const meeting of found.flat()) {
    const creator = await store.findRegisterPersonByContact({ telegramId: meeting.creatorTelegramId });
    const name = creator === null || containsEmail(creator.name) ? 'The person who asked for it' : truncate(singleLine(creator.name), 64);
    invited.push({ meeting, managers: `${name} or leadership` });
  }
  return { meetings: invited, unchecked };
}
