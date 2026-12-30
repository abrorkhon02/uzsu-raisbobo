Grill: not needed, bug fix

# Small known faults, fifth round: memory, texts, answers

Work branch `fix/small-faults-5` from `origin/main`, ends in a draft PR. Commit identity `Asiimov <70336619+abrorkhon02@users.noreply.github.com>`. No tool attribution, no em dashes, objective voice. Read `CLAUDE.md` first. No sub-agents, merge, deploy, server access or phone notifications. Public repository: no names, ids or data of real people.

Each point: first show that the fault still exists on `origin/main` (some may be cured: then write that with the evidence and go on). Then the smallest fix at its cause. A fix extends the test that covers its rule; a new test only when none exists; each seen failing once.

1. `context_brief_failed` in the log names no cause: add the class of the error, never its text.
2. `src/memory/contextBrief.ts`: older rows are read again before a brief that starts after a wait, so that a deleted message no longer reaches it; stop is checked again before sending; the 4.5 s timer is cleared after the race.
3. Chat memory: `history_refused` is logged only when the cause is known.
4. `src/conversationTitle.ts`: the title of a thread can hold the transcript of an uploaded audio file, somebody else's words. Such a thread gets a neutral title.
5. An answer whose row failed to be written is not marked unsaved, so its buttons fail with 403 (`src/bot/answerTurn.ts`): recording says whether a row was written.
6. A cancelled card reaches the model as `[card, cancelled] Cancelled.` without its task: the line keeps the title of the card.
7. Somebody who asks Rais about a feedback case gets silence: one fixed line that he does not read feedback, in every language the copy has. Nothing of the case is read for it.
8. A late `/feedback` command joins an unrelated draft.
9. Web links: a pipe cuts a bare address; `**Sources:** (A)` leaves a label behind; links with only punctuation between them lose their space; labels such as Node.js become a site.
10. Files: forwards without a caption that are all dropped still get the empty-mention line; files past the cap of five are dropped without a word (one plain line says so).
11. Tool groups: issue key words match ordinary questions (covid-19, top-10, "what does ping mean").
12. Answer origins: a summary row is told by a stored kind instead of its wording, if a column for it exists already; without one, leave it and say so. No migration.

Do not touch: `src/tools/runner.ts`, `src/app.ts`, `src/services/*`, `src/linear/*`, `src/skills/*`, `src/brief/*`, `src/reminders/*`, `src/nudges/*`, `src/web/task*`, `src/bot/voice.ts`, `src/model/transcribe.ts`, `site/*` (others work there). A point that needs one of them is described in the PR and left.
Finish: `npm run typecheck`, `npm run lint`, both test suites (Postgres locally, locale en_US.UTF-8) green.
Done means a draft PR whose text lists the points one by one as fixed (with its test), already cured (with evidence) or left (with the reason). Stop then.
