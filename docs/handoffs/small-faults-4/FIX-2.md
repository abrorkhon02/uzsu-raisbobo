Grill: not needed, fix round

# Second fix round, PR 215 and PR 216

Rules, bounds and gates as in `BUILD.md` beside this file. Each fault first shown by a failing assertion in an existing test.

A. `fix/small-faults-4`
1. `site/chat/assets/chat.js`, `loadOlder`: a message kept without its files whose first send the server stored is found only on an older page. Then too its "Not sent" bubble and its entry in `failed` go, as `load` does it, and nothing is sent again.
2. `site/chat/assets/waiting.js`, `unsentStore.write`: `held` names only what was really stored, so a message that did not fit is written once there is room.

B. `fix/small-faults-5` (start from its newest commit)
1. `src/memory/chatMemory.ts`, `insert`: `writeAnswer` says true only when the store wrote the row (`recordChatMessage` gives that back).
2. `src/bot/answerTurn.ts`: the type of `told` names `unsaved`.
3. Text of PR 216: add that a long row of asterisks behind a source mark no longer hangs the reading of an answer (test in `citations.test.ts`).

Finish on each branch: typecheck, lint, stamps, both suites green, PR texts updated by the points, no footer and no tool names in them. Both stay drafts. Done means both branches are pushed with every point fixed (test seen failing first) or refuted with evidence. Stop then.
