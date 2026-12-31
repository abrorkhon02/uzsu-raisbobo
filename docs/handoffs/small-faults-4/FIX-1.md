Grill: not needed, fix round

# Fix round after the review of PR 215 and PR 216

Rules, bounds and gates as in `BUILD.md` beside this file. Two branches, one after the other, each with its own commits and push: `fix/small-faults-4` (part A), then `fix/small-faults-5` (part B). Show each fault first with a failing assertion (extend the test that covers the rule); where a point does not hold in the code, write the evidence and leave it.

## A. `fix/small-faults-4`, messages that failed without a connection (`site/chat/assets/chat.js`, `waiting.js`, `conversations.js`)
1. A message whose reply was lost (status 0) but that the server stored: after closing and opening the app it must not stand there again as "Not sent". `restoreUnsent` knows only `state.failed`; it also has to know the ids of the rows the server gave, and drop the kept copy then. Trying again never sends a second question.
2. The first message of a new chat or a new thread fails, the app closes and opens, Try again: it has to create that chat or thread, not land in the main chat. `kindOf` sets `start.names` to `{}`; the names of the place have to be there on the retry.
3. Two open windows of one account: what one window keeps must not be erased by the other, and what one has sent must not come back through the other. Merge by `clientId` against what is stored now.
4. One key per account in storage instead of one list for all, nothing kept or read without an account id, and when storage refuses a write no message already sent stays behind.
Left as it is: the deletes in `tests/helpers/harness.ts` (one statement, the keys are checked at its end) and the longer wait in `conversationStore.test.ts` (it waits for a condition).

## B. `fix/small-faults-5`
1. `unsaved: true` also on the two other ways an answer leaves `src/bot/answerTurn.ts` (after a change was already done, and the fallback answer) when no row was written. `ChatMemory.recordAnswer` gives back whether it wrote, instead of a callback; `keepAnswer.ts` passes that on.
2. `src/assistant.ts`, brief beside the first step: after the wait and the second read, nothing is asked of the model when the step was stopped or its time is up. When all waiting messages were deleted meanwhile, the answer names no gap and keeps no Meet link from them. Keep a name for the timer instead of `timers.at(-1)`.
3. `src/format/citations.ts`: the space before a link in brackets or in emphasis stays too (`[a](https://a.de) [[s1]] ([b](https://b.de))`, `**[b](https://b.de)**`).
Left as it is: a person who types the marker of a recording themselves, and rows stored before the marker existed.

Check A in Chromium at 375 and 1280 px: fail offline, close, open, try again, in the main chat, a new chat and a new thread, and with two windows. Stamps by `node site/stamp.mjs`.
Finish on each branch: `npm run typecheck`, `npm run lint`, stamps checked, both test suites green. Update the PR texts by the points; no tool names or footers in them. The PRs stay drafts.
Done means both branches are pushed with every point fixed (test seen failing first) or refuted with evidence, and the PR texts say so. Stop then.
