# Team boards: browser recheck

Branch `boards`, commit `36dc33f` (the four commits under test end at `cb1e892`). Headless Chromium against the lab with invented data, at 375 (touch), 820 (touch), 1044 and 1280 px (mouse and keys), light and dark. The app's source, tests and docs were not edited.

**Lab setup:** run from a scratch copy in which only the per-address limit of calls per minute (`RATE_LIMIT_PER_MINUTE` in `src/web/server.ts`) was raised. The per-person limits were left as they are; the lab was restarted between groups of checks. The scripted model was used. Refused, slow and lost answers were made by altering replies in the browser; "somebody else" was a second signed-in browser.

**Result: 21 of 23 points hold, point 4 holds in part, point 5 does not hold.** 6 defects: 0 Blocking, 3 Major, 3 Minor.

## 1. The 23 points

| # | Claim, short | Holds | Width | How it was checked |
|---|---|---|---|---|
| 1 | Undo takes back its own batch only; the note waits for every answer | Yes | 1280 | One answer delayed: no note until it came. Later change of one task, then the batch's Undo: that task kept the later status, the other went back. Two batches undone newest first. Reload. |
| 2 | A person picked for several tasks gets each of them | Yes | 1280 | By right click menu and by the selection bar; cards read, then reload. |
| 3 | Refused tasks of a batch are counted in the one note | Yes | 1044, 1280 | All refused, part refused, at the limit, one answer lost. |
| 4 | Changing, losing or leaving the team closes what is open; a press for a task not on the board says so | **In part** | 375, 1044, 1280 | Closing holds (open task, menu, look, choices). A choice in a menu whose task left the board is still sent: defect 4. |
| 5 | Keys act on the card with keyboard focus, else the one under the pointer | **No** | 1044, 1280 | Keyboard focus and no focus behave. After a click on one card the keys stay with it: defect 2. |
| 6 | R and I at once; Y, O, Delete once read; an overtaken press is dropped | Yes | 1280 (Delete), 1044 and 1280 (others) | Task read delayed; Y checked by the clipboard, O by the opened page. |
| 7 | Enter and Space on Assign and on the status mark open the list | Yes | 1044, 1280 | Board, list, and grouped by person. |
| 8 | The open task is read with its board | Yes | 375, 1280 | Status changed by another person, then the page brought back after 31 s. |
| 9 | A refused or slow new task stays as a card, with send again and discard | Yes | 820, 1044, 1280 | Refused, not answered, slow, team changed and back, reload. On the phone a new task goes through the sheet, which keeps the words and says why. |
| 10 | Triage takes no new task and no move; a task there says Triage | Yes | 375, 1044, 1280 | Column head, menu, chips, status choices, drag onto it, C key, new task sheet. |
| 11 | Send to Rais puts its words under those that wait | Yes | 375 to 1280 | Chat free: sent at once, draft kept. Chat unable to take them (375, 1280): added under the draft, once also after a second press. |
| 12 | Nothing is drawn anew while a card is held | Yes | 1044, 1280 | A changed board arrived during the hold; it showed after letting go. |
| 13 | The landing place follows the pointer while the board scrolls, to the right end | Yes | 1044, 1280; 820 finger | Card held still at the edge, marked column compared with the column under the pointer, then dropped. |
| 14 | A second finger does nothing to a drag or a pull | Yes | 375, 820 (drag), 375 (drawer) | Two touch points. |
| 15 | A held finger opens the menu at every width; lifting picks nothing | Yes | all four | Lowest card and rows in the window; no write was sent. |
| 16 | A wide table scrolls sideways in the drawer | Yes | all four | Task text replaced with an 8 column table; wheel or swipe. |
| 17 | Focus stands on the card, or the next, after Undo, Edit, Remove | Yes | 1044, 1280 | Move, assign, cancel, edit, delete; each closed, saved or undone. |
| 18 | A link in the look opens as in the open task | Yes | 820, 1044, 1280 | Same question, same new page, the app stays. |
| 19 | The reader has the same initials everywhere | Yes | 1280 | Two people: card, look, menu list, drawer, person columns, list. |
| 20 | Labels in the look have the card's colour | Yes | 820, 1044, 1280 | Computed colours compared. |
| 21 | The status line drops its last part before it is cut | Yes | 320 to 1280 | Usual line, and a longer one with a copy's age and a long team name. |
| 22 | The place of search and columns is held while loading | Yes | all four | First read delayed, boxes measured before and after. On wide windows the grey cards start 48 px higher than the real ones (no column heads yet). |
| 23 | In the lab labels have colours and a new task stands in its column | Yes | 1044, 1280 | Ten colours; new task in five columns, then reload. In a long column it is not in sight: defect 5. |

## 2. The main ways once more

Passed at all four widths, light and dark, unless said otherwise: open from the My tasks title, change team, board and list (kept after reload), by status and by person, search, search with no hit, Mine, drag by mouse (also onto a person) and hold and drag by finger, the drawer from below on the phone (two heights, pulled away, Telegram's Back) and beside the board on wide windows, new task in a column and from the plus, assign, status, priority, deadline, labels and edit, each with Undo and read back after reload, remove with Undo. Right click menu, hold Space, arrows, Enter, Esc, ?, / at 1044 and 1280. Several tasks at once with Undo at 1044 and 1280. My tasks: menu, a choice from it, edit, delete, each with Undo, and a task opened from it.

- **By person** has no switch at 375, at 1044 with the side menu, or below about 780 px of board.
- **New task from the plus at 820** could not be pressed (defect 1); the rest of that way was done with the C key in the list.
- **Several tasks at once** has no way by touch (it needs X, Ctrl or Shift click).
- Delete was offered for some accounts and tasks and not for others, which was taken as the existing rule and not tested further.

## 3. A person without a linked account

At 375, 820, 1044 and 1280 (one member also at 375 and 1280): Tasks shows one line, that tasks come from Linear and the account is not linked yet, and a button "Ask to be linked" (155 x 44). No team names and no tasks. The button opens a sheet with the words and "Send to Rais", which sends them to the main chat at once and leaves a half written message in the field. The way works up to the chat; what Rais then does with it was not tested (the scripted model answers with an unrelated text).

## 4. Beside the drawing (375 and 1280)

Board at 375 matches apart from data. No page scrolls sideways; no target under the size limits on board, menu, look or list.

Visible differences:
- At 1280 the app has its side menu beside the board; the drawing uses the full width.
- People are initials (10.6 px text) instead of pictures.
- "Assign" and "Assign to me" instead of "Take" and "Take it"; in the menu "Assignee", "Edit", "No priority" instead of "Person", "Edit title", "None". A long name in the menu value is cut with an ellipsis.
- Look: the comment count touches its heading ("Comments1", defect 6). The person is shown by first name, the drawing has the full name.
- Drawer (the app's own task page): chips in the order status, priority, person, deadline, labels (drawing: status, person, deadline, priority, labels); "Priority" and "Labels" instead of "No priority" and "No labels"; the text stands on a grey box; Ask Rais has a picture; the comment field shows no send arrow while empty. On the phone the send button measures 36 x 36.
- List rows end in an ellipsis for long titles, mostly at 375. The drawing also keeps a row title to one line.
- At 1280 a column is partly visible and fading at the right edge, in both.

The drawing's menu on the phone did not open by long press or context menu event in headless Chromium, so the phone menu was not compared. No doubled spacing or uneven alignment was seen beyond the above.

## 5. Console errors and failed calls

None during the checks other than:
- the 403, 429 and 500 answers that the tests made on purpose;
- 429 on the read of My tasks after many reads by one person in an hour (the per-person limit, reached by the testing).

## Defects

Each was seen at least twice.

### 1. Major: the New task button is hidden under the Status and Person switch
Picture: `defects/01-new-task-button-hidden-820.jpg`
1. Open a team's board in a window 820 px wide (also: board 781 to about 840 px wide, so windows of about 1093 to 1150 px with the side menu).
2. Look at the head of the board.

Expected: Search, Mine, New task, Status/Person, Board/List. Seen: the plus lies wholly under the Status/Person switch (measured: not reachable at 781 to 820, in part at 834, whole from 850). In the list view there is then no button for a new task, and on touch no other way.

### 2. Major: after a click, the keys act on the clicked card, not the one under the pointer
Picture: `defects/02-key-acts-on-clicked-card-1280.jpg`
1. At 1044 or 1280, click a card A, then close the open task with its cross.
2. Move the pointer onto card B. No focus ring is on any card.
3. Press Space, P or S.

Expected: the look or the choices for B. Seen: for A; its ring appears only with the key press. A change meant for B goes to A. Seen with all three keys at both widths.

### 3. Major: with a task open, most of the selection bar is under it
Picture: `defects/03-selection-bar-under-open-task-1044.jpg`
1. At 1044 or 1280, click a card so that the task opens.
2. Ctrl click two other cards.

Expected: the whole bar over the board. Seen: at 1280 Priority, Deadline, Labels and the cross are under the open task; at 1044 Person too. Closing the task first is the way round.

### 4. Minor: a menu left open acts on a task that somebody has canceled meanwhile
Pictures: `defects/04a-menu-of-canceled-task-1280.jpg`, `defects/04b-canceled-task-brought-back-1280.jpg`
1. At 1280, right click a card.
2. A second person cancels that task.
3. More than 30 s later the first person's page reads the board again (the app comes back to the front). The card is gone, the menu stays.
4. Pick Status and a column.

Expected: a line that the task is not there any more, nothing sent. Seen: the change is sent, the note says "Moved to ..." and the canceled task is back after reload. Seen with two tasks.

### 5. Minor: a new task goes out of sight in a long column
Picture: `defects/05-new-task-out-of-sight-1280.jpg`
1. At 1044 or 1280, press the plus of a column that already shows "Show more" or holds 20 tasks.
2. Type a title, press Enter.

Expected: the new card in sight. Seen: "Created in Todo", the count goes up, and the card is behind "Show 1 more" (a task without a deadline sorts last).

### 6. Minor: no space between "Comments" and its count in the look
Picture: `defects/06-look-comments-count-1280.jpg`
1. At 1280, focus a card that has comments and press Space.

Expected: "Comments 1" with a gap, as drawn (7 px). Seen: "Comments1", gap 0. Same with 2 comments.

## Not tried
A real phone and its keyboard, real Telegram and real Linear, Safari and Firefox, a board cut at 500, the phone menu against the drawing, what Rais answers to the link request.
