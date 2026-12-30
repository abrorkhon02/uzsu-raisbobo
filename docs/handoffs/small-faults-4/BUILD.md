Grill: not needed, bug fix

# Small known faults, fourth round

Work branch `fix/small-faults-4` from `origin/main`, ends in a draft PR. Commit identity `Asiimov <70336619+abrorkhon02@users.noreply.github.com>`. No tool attribution, no em dashes, objective voice. Read `CLAUDE.md` first. No sub-agents, merge, deploy, server access or phone notifications. Public repository: no names, ids or data of real people.

Each point: first show that the fault still exists on `origin/main` (some may be cured already: then write that with the evidence and go on). Then the smallest fix at its cause. A fix extends the test that covers its rule; a new test only when none exists; each seen failing once. No new screens, no change of design, no new words in the interface except where named.

App pages (`site/chat/assets/`, stamps by `node site/stamp.mjs`):
1. Edit sheet of a task: Tab from the text field never moves on; two hidden buttons count as Tab stops.
2. Copy and Delete under an own message appear only when Rais has answered; they belong there once the message is stored.
3. After a reload within the minute a card that deleted tasks shows no Undo (Telegram still has it): the server sends `restored` but not `undo` in `openCards`, the page needs `holdUndo` for loaded cards.
4. A message that failed offline is lost when the app closes; "Show less" stops 30 px short of the end.
5. A recording waiting behind an answer that loses its picture has no Try again; the old paragraph "The press" in `docs/SPEC.md` goes.
6. One cell budget for all tables of a task page together (`markdown.js`, `tableNode`): 38 small tables in one comment make 76,000 cells today.
7. A quote bar in a thread nobody has written in is lost when one goes back without typing.
8. Quoting a list from an answer can lose the space between its items.
9. The Anonymous switch of the feedback form jumps without its movement; look at the memory and routines switches too. Reduced motion stays without movement.
Text:
10. An honest last line `--- Source: X` without closing dashes is taken off as a cut marker (`src/format/sources.ts`, `trailingMarker`); accept a singular `source` left open only when the first name is an id or an address.
Tests, never by a longer limit alone:
11. `heicPhotos.test.ts` "of noise": a smaller photo. `tests/db/labDatabase.test.ts`: find why DROP DATABASE is slow and cure that. `tests/bot/notionEdit.test.ts` "refuses an unknown page for every tool": split or cheaper. `tests/db/conversationStore.test.ts` line 52: waits for its condition.

Do not touch: `src/tools/runner.ts`, `src/app.ts`, `src/services/*`, `src/linear/*`, `src/bot/voice.ts`, `src/model/transcribe.ts` (others work there). A point that needs one of them is described in the PR and left.
Pages: check points 1 to 9 in Chromium with Playwright at 375 and 1280 px, light and dark, against the lab with invented data; console without errors.
Finish: `npm run typecheck`, `npm run lint`, stamps checked, both test suites (Postgres locally, locale en_US.UTF-8) green.
Done means a draft PR whose text lists the points one by one as fixed (with its test), already cured (with evidence) or left (with the reason). Stop then.
