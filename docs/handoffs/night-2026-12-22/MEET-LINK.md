# Stage: schedule a meeting with a Google Meet link that already exists

Grill: done, below
Work branch: `feat/existing-meet-link`

## The story
An executive posts a Meet link for a call on 25 December in the operations group. A colleague replies to it, "@Rais put this in the calendar for 7 pm and invite the ops team". Today Rais creates a second, different Meet link, so people end up in two rooms. Wanted: the card shows the link that was posted, and after "Do it" everyone gets a calendar invitation that leads to that room.

## Musts found
1. The link comes from people, never from the model: it is accepted only when it stands in the asker's message, in the message replied to, or in a message of the same chat that is in this turn's context. Otherwise the tool refuses and says to paste the link.
2. Google Meet links only: `https://meet.google.com/abc-defg-hij`, also written without https or with a query, normalised to that form (the code pattern exists as `MEETING_CODE` in src/calendar/meetings.ts). Any other link is refused in one plain sentence.
3. Rais does not own that room: he creates no conference and does not change who may join (skip `openAccess`). The event carries the link as its `location`, and also as the first line of the description, so it can be tapped in every calendar app. The card says once that the room's host decides who gets in.
4. The stored meeting has this link as its Meet link, so list, change, cancel, clean-up after a crash and the short id work as for any other meeting. A change of time or title keeps the location and the description line. Check every path that reads a conference id from Google.
5. The same rules as today for the card, the fresh access check at the press, the daily limit, invitees and visibility. A card posted by the previous build still works after a deploy.
6. The answer after "Do it" gives that link.

Out of scope: changing the link of an existing meeting, Zoom or Teams, moving an event out of someone's own calendar.

## Work
`create_meeting` gets an optional `meet_link` in src/tools/definitions.ts, checked in src/tools/runner.ts, carried in the card's payload to src/services/actions.ts and src/calendar/meetings.ts. No database change is expected; stop when one seems needed. Update "Calendar meetings" in docs/SPEC.md and add a patch note at the end of src/patchNotes.ts (next version number, date 2026-12-22, plain words). Add D-057 to docs/DECISIONS.md: owner's idea of 21 December, "accept an existing Google Meet link when scheduling a meeting instead of always creating a new one"; D-056 is taken on another branch.

Done means the story runs in a bot test from the group reply to the Google request body and the final message, each Must has a test with its fail proof, all gates exit 0, and the draft pull request is open.
