Team boards, round 3 (31 Dec 2026). Check: `node shots.js` (570 checks, about 22 s). Pictures: `shots/overview-3.png`.

Built
- One card design (round 2's card 2). Card 1 and its switch are gone.
- Phone: the task is a drawer from below. Two thirds, then full; follows the finger; flick, pull, dim, Esc and Back close; Back closes only the topmost.
- Desktop: the task is a drawer over the board, 420 to 720 px, kept. Columns keep width and place. One click shows another card. The open card is never under it.
- Right click menu, hold Space and the keys work with the drawer open.

Faults found and cured
- Half column after opening a card near the end (1000 px): a fault in the drawing, not in the check. The room behind the last column was too short and the scroll was cut off mid column. The room now ends on a column start.
- Sideways swipe on the phone, and sideways trackpad scroll over cards on desktop, did not move the board (also in round 2). Each column contained scrolling on both axes. It now contains only up and down.
- Header buttons peeked over the full drawer.

Weak or open
- Not tried on a real phone: finger feel, the real keyboard (only a shorter window), browser Back gesture.
- At full height only 10 px of dim stays above, too thin to tap; close by pull, the cross or Back.
- Scrolled to the very end with the drawer open, some empty board shows after the last column (widest at 1600 px).
- A board scrolled by hand may stop mid column; only opening and the app's own moves align.
- "Open in Linear" is only a note in the drawing. Dropped cards land in deadline order.

Checks seen failing (broken once in a copy, then run)
- Card 1 class brought back: "one card design" failed.
- Sheet at half height: two thirds and handover checks failed.
- Dim lets touches through: "board stays seen" and dim tap failed.
- Grab bar hidden: "grab bar" failed.
- Comment bar not lifted: "reachable at two thirds" failed.
- Finger followed at 0.7: "follows the finger" failed.
- Always settles full: "goes back to two thirds" failed.
- No flick: flick checks failed.
- No close on a long pull: "slow pull closes" failed.
- Dim without action: "tap on the dim closes" failed.
- Back ignores the task: "Back closes the task" failed.
- Back closes two layers: "Back closes only the menu" failed.
- Comment focus keeps the height: "takes it to full" failed.
- Sheet of fixed height: "field seen with the keyboard" failed.
- Text not scrolled back first: handover checks failed.
- Desktop board narrowed: covered card checks failed.
- Dim added on desktop: "without a dim" failed.
- Card not brought out: "covered" checks failed.
- Empty board click ignored: "closes" failed.
- Drawer enters on each card: "without coming again" failed.
- Narrowest width 300: "narrowest is 420" failed.
- Board opened scrolled: "no half column when the board opens" failed.
- Room not rounded to a column: "no half column after making room" failed.
- Entrance of 400 ms: "200 to 280 ms" failed.
- Reduced motion ignored: "only fades" failed.
- Right click ignored over the drawer: "the menu, and the task stays" failed.
- S ignored over the drawer: "S opens the status menu" failed.
- Esc closes menu and task: "Esc closes only the menu" failed.
- Esc leaves the task open: "Esc closes" failed.
- Columns contain both axes: sideways wheel and sideways swipe control failed.
- Phone page cannot scroll: swipe up control failed.
- Dim cut away and board not inert: both dim swipes and "past the end" failed.
- Pull past the end moves the board: "past the end" failed.
- Header padding removed: "no header button peeks" failed.
