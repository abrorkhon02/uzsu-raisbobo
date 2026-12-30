# Common rules

- Read `CLAUDE.md` first. TypeScript, Node 22, vitest. `npm ci`, then `npx prisma generate`.
- Start from the current `origin/main`. Work branch `fix/small-faults-3`, one commit per fault.
- Commit identity by export: `GIT_AUTHOR_NAME=Asiimov GIT_COMMITTER_NAME=Asiimov GIT_AUTHOR_EMAIL=70336619+abrorkhon02@users.noreply.github.com GIT_COMMITTER_EMAIL=70336619+abrorkhon02@users.noreply.github.com`.
- No tool attribution anywhere, no em dashes, objective voice in commits and the PR.
- Forbidden: merging, marking the PR ready, deploying, any server, changes to migrations, workflows, dependencies, access rules or permissions, phone push notifications, sub-agents. Only invented people in tests.
- A file in `site/chat/assets/` that changes needs `node site/stamp.mjs`, then `node site/stamp.mjs --check`.
- Tests: a fix extends the test that covers its rule, a new test only when none exists (D-105). Call the code the way its users do and assert a literal result. Show each new or changed test failing once without the fix and quote that output. No fixed waits, no retries.
- Gates on the final commit: `npm run typecheck`, `npm run lint`, `npx vitest run`, `node site/stamp.mjs --check`. Database tests with a local Postgres when one can be started (`en_US.UTF-8` database), otherwise say they were not run.
