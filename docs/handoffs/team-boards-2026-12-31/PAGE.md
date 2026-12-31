# Stage PAGE, branch `boards-page`

Build the approved drawing into the app, one to one. `drawing.html` beside this file (phone by default, `#m=desk` for the desktop), what was found while drawing it in `DRAWING-NOTES.md`, its 570 checks in `drawing-checks.cjs` (Playwright from the container, `PLAYWRIGHT=<path>`). The owner chose version A for the phone, card 2, and the task as a drawer. No feature less and no look changed. The people in it are invented.

New branch `boards-page` from `origin/boards-server`, whose calls are the ones in `SERVER.md`. `src/` is read only. Something missing there is named in the last message, never worked around.

Read first: `site/chat/assets/tasks.js`, `task.js`, `taskSurface.js`, `taskChanges.js`, `taskActions.js`, `taskForms.js`, `menu.js`, `motion.js`, `layers.js`, `formSheet.js`, the page tests, and `lab/` with its `compare` folder, which runs the app with invented data.

1. My tasks stays the first view of Tasks and unchanged. The team selector leads to a team's board and back. The last team and view (board or list) are kept on the device.
2. Phone: version A with card 2, the task as a drawer from below in two heights that follows the finger. Desktop: columns, dragging, right click menu, hold Space for the look inside, the keys of the drawing, the task as a drawer over the board. The board keeps its width and place.
3. Inside the drawer is the app's task page as it is, not a second one: status, person, date, priority, labels, text, sub-tasks, comments, Ask Rais, delete only where the server says so. The app's own sheet, menu, toast, icons, colours and motion are used where they exist.
4. A change shows at once, goes back with a word when the server refuses, and gives Undo. No change is sent twice, also on a double click or a slow line. The words of Undo fit what was changed; today's page says "Task canceled" for all but a new person.
5. The last seen board opens at once from a copy on the device and is then refreshed. The copy belongs to one person and one team: signed in as somebody else, or in a team the server no longer names, it is never shown and is deleted.
6. States: loading, empty team, no team, no linked account with its one step, Linear not answering with "Try again", a refused change, a board cut at 500.
7. Telegram's Back and Esc close the topmost layer only.
8. Design rules of the project: calm and quiet, one job a screen, no explanations on the page, nothing cut off or running over, no half column when a board opens, tap targets of 44 px on the phone, visible focus, names for screen readers, less motion respected, light and dark, long words and names, no pulsing. No badge, hint or text the drawing does not have.
9. Speed: 200 open tasks open without a stutter; nothing polls while the page is hidden.
10. `node site/stamp.mjs`, then `--check`. The patch note is left to the project chat.

Tests: extend the page tests, few: another person's or another team's data never shown from the copy, nothing sent twice, a refused change going back, Back closing one layer. Each shown failing once.
Pictures of the built page from the lab at 375, 430, 1000, 1280 and 1600, dark and light, laid beside the drawing's; look at them, cure what differs or name it. Commit the ones worth showing, at most twelve and each under 300 KB, to the extra branch `boards-page-pictures`, never to `boards-page`.
Owned: `site/`, the page tests, `lab/` as far as the boards need data there.
Commit and push after each finished part, so that nothing is lost. Done means `tsc`, `eslint`, both shards and the stamps are green, the pictures were looked at, `boards-page` is pushed, and the last message is the report with what differs from the drawing.
