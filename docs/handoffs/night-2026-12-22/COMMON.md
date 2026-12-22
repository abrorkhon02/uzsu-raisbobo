# Common rules, night of 22 December 2026

Repository: abrorkhon02/uzsu-raisbobo (Rais, a Telegram bot: grammy, TypeScript, Prisma, vitest). Read CLAUDE.md, then docs/SPEC.md and docs/DECISIONS.md only where the stage touches them.

- Start: `git fetch origin && git switch -c <work branch of the stage> origin/main`. Commit identity: `git config user.name abrorkhon02 && git config user.email 98744547+abrorkhon02@users.noreply.github.com`; keep the identity already configured when there is one.
- Keep the change inside the stage. No new dependency, service or environment variable unless the stage names it.
- Never: merge, deploy, contact a server, Telegram, Google, Linear or another live service, print secrets, push to main, force-push, send phone or push notifications, start sub-agents. No tool or AI attribution anywhere, and no em dashes in code, commits or documents.
- Text written in the repository states facts in an objective voice. Comments only for what the code cannot show.
- Logs carry event names, ids, states and counts only: never names, emails, links, message text or tokens.
- Tests: a test calls the code the way its users do and asserts a literal result; every new or changed test is shown failing once (break the rule, run, red, restore), reported per test; no fixed waits or retries; stubs only for services the project does not own; invented people only.
- Gates, all exit 0 before the push: `npm ci`, `node site/stamp.mjs --check`, `npm run typecheck`, `npm run lint`, `npx vitest run tests/unit tests/bot`, and the database suite with `TEST_DATABASE_URL` on a local PostgreSQL (`npx vitest run -c vitest.db.config.mts`; create the database with `TEMPLATE template0 LOCALE 'en_US.UTF-8'`; apply the migrations as the config expects).
- Finish: push the work branch and open a DRAFT pull request with `gh` (when `gh` is missing, push only). Body in this order, bold headers: Context, Description, Decisions, Changes, Validation (commands with real results, the fail proof per test, what was not verified, cost effect).
- Stop and report in the pull request, or in the run's last message, when the stage contradicts the code or needs a product decision.
