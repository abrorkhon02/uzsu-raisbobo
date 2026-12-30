# Stage FAULTS: seven known small faults

Grill: not needed, bug fix

Line numbers are old. For each fault FIRST check on the current code whether it still exists, with a failing test or exact steps. One that is gone or cannot be shown is not touched and is reported as such.

1. `toTelegramHtml` in `src/format/html.ts` takes about 28 seconds on a text of 16,000 characters made of `a*_` repeated. Goal: linear behaviour, the same output for ordinary texts (existing tests unchanged).
2. Two waiting cards in one separate chat: after the newer one is confirmed, `noCard` in `src/assistant.ts` looks only at the newest card, so Rais says there is none. Goal: any card of this conversation that still waits counts.
3. `src/memory/chatMemory.ts`, `personOf`: people who are only in the register read as unregistered in recent messages, the context brief, ask_chat_history and recall. Goal: their register name is used. This changes a displayed name only; nobody gains access to anything.
4. Reminders: a snooze set with Tomorrow on a group post that half failed yesterday can be lost the next morning, because the late rule finds the slot taken and deletes the snooze. Read in code, never reproduced. Goal: the snooze survives and is sent once, never twice.
5. Chat page: while the browser still asks for the microphone, Escape or Back leaves the thread and the recording then starts in the chat underneath. Goal: leaving cancels the pending recording and releases the microphone.
6. Mini App, `markdown.js`: a line starting with `>` shows the sign itself. Goal: a quote, built with text nodes, never with HTML from the text.
7. Files past the limit of five in one message are dropped without a word. Goal: one short line says how many were not read, in the language of the other file lines.

Finish: push the branch and open ONE draft PR against `main` titled `fix: small known faults in formatting, cards, names, reminders and the chat page`, with a table (fault, still there or gone, cause, fix, proof).

Done means the four gates pass on the pushed commit and the draft PR lists all seven faults. Stop for one fault, and report it, when its fix would need a migration or a change to access rules.
