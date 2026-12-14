# RaisBobo takeover of the Deadline Goose and Do'ppi Doorman: common rules

Owner decision 150(a): RaisBobo replaces the Deadline Goose (reminders, department boards, new-task notices) and Do'ppi Doorman (welcomes). Nothing the old bots do may be lost. The full feature inventory, with exact templates, rules, tests and file:line references into the old repos, is in
`docs/handoffs/2026-12-07-goose-doorman-inventory.md` in this repository.
Read the part for your bot fully, and read the old bot's source wherever the inventory points; the old code and its tests are the spec. Old repos (read-only, clone them next to this one with `gh repo clone`): Goose `abrorkhon02/uzsu-task-reminder-bot`, Doorman `abrorkhon02/uzsu-welcome-bot` (check the names with `gh repo list abrorkhon02 --limit 100` if a clone fails). Their `.env` and real config files are not in git.

## Architecture decisions (judge's, do not reopen)

1. Port behaviour one to one: schedules, claims, lifecycles, button rules, deletion rules, quiet hours, caps, edge rules from the decision log, and every pinning test (port the old tests as behaviour tests against RaisBobo, same literal expected values except the voice changes below).
2. Voice: RaisBobo is the grandpa. Self-references change, structure does not:
   - Goose: `🪿 HONK.` becomes `👴 PSST.`, `🪿 Honk.` becomes `👴 Psst.`, `Nothing open. 🪿` becomes `Nothing open. 👴`. All other Goose wording stays exactly as written (button labels, edit lines, toasts, help, pause lines, board layout).
   - Doorman: every line that names "Do'ppi Doorman" or "doorman" as the speaker is rewritten to RaisBobo in the same dry tone; the arrival line becomes one line saying RaisBobo now minds the door and Do'ppi Doorman has retired. The bilingual four-step welcome body (Uzbek and English), the button label `✅ Tayyor / Done`, the links and `@asiimovA` stay verbatim.
3. Telegram output for these features uses HTML parse mode with link previews off, through the existing send helpers (add an HTML variant if needed); every interpolated value is HTML-escaped. Existing RaisBobo plain-text features are not changed.
4. RaisBobo's people file (`telegramId` required) replaces Goose's username linking: match presses by Telegram id only. Keep the mention rule: `tg://user?id=` link with the first name.
5. Linear: RaisBobo is multi-workspace (`src/linear/workspaces.ts`). A person's work is the union across workspaces, matched by their `linearEmail`. A Done press moves the issue to the done state of the issue's own team in its own workspace. Add only the Linear reads you need (for example open issues with `state.type in [unstarted, started]`, trashed and archived excluded) to `LinearClient`, `HttpLinearClient`, `WorkspaceLinearClient` and the test fakes.
6. Scheduling goes through `scheduleEvery(..., { runNow: true })` with its in-flight guard. Once-per-day or once-per-slot work uses the existing `JobRun` claim state machine (`claimJobRun`, `retryJobRun`, `finishJobRun`, `failJobRun`; never touch a `running` row). Per-item dedup (reminders, notices) uses its own claim rows like the old bot.
7. Store: new Prisma models in ONE new migration folder for your stage (name given in your brief). Store methods go in `Store`, `PrismaStore` and `tests/helpers/memoryStore.ts`.
8. Access: the Superheroes membership rule in `src/access.ts` stays the one rule for RaisBobo's Q&A. Goose features act only for people in `people.json`; Doorman features act on any new member of the member group (they are not executives).
9. Group guard: RaisBobo stays in `GROUP_CHAT_ID` (Superheroes, which is also where the department topics are) and, only when configured, the member group (see the Doorman brief). It leaves every other chat.
10. Docs: `docs/SPEC.md` gets one section per taken-over feature in plain sentences; `docs/DEPLOY.md` gets the new env vars, config files, required admin rights (pin, delete) and the cutover order (stop the old bot before starting RaisBobo's feature, never both). Update `.env.example` and add example config files. Remove the SPEC line saying the Goose keeps running unchanged.

## Rules

- Your own worktree and branch only (given in your brief). Another agent builds the other bot's takeover in another worktree at the same time; shared files (`src/app.ts`, `src/main.ts`, `src/config.ts`, `src/copy.ts`, `prisma/schema.prisma`, `src/store/*`, `tests/helpers/*`, docs) will be merged by the judge, so keep your additions there compact and grouped, and put your logic in your own module folder.
- Read source before editing; follow the repo's lint and style; no new dependencies; no network except none at all (tests use fakes); never print secrets.
- Tests: `npx vitest run --maxWorkers=2` while working (keep memory use modest). `npm run test:db` once at the end on a throwaway Postgres on your port (install and start a local PostgreSQL 16 in the cloud environment, create a database whose name contains test, and pass its URL as both TEST_DATABASE_URL and DATABASE_URL). If the full db suite times out under load, rerun with `--testTimeout=120000 --hookTimeout=120000` and say so.
- Commit on your branch (objective voice, no em dashes, no Claude attribution or Co-Authored-By trailer). Push only your own branch, never force-push, never push to `feat/application-alerts` or `feat/linear-workspaces`. Open a draft PR from your branch into `feat/application-alerts` in `abrorkhon02/uzsu-raisbobo` and put the report below in its body (Context, Description, Decisions, Changes, Validation). Never merge. No deploy, no server, no real Telegram or Linear call. No sub-delegation.

## Checks

`npm run typecheck`, `npm run lint`, `npm test`, `npx prisma validate`, `npm run test:db`.

## Report (the draft PR body)

Per behaviour row of your bot's gap table in the inventory (D1 or D2): ported, with RaisBobo file and the test name that pins it; or not ported, with the reason. Commit SHAs, each check command with its result line, assumptions, risks, not verified.
