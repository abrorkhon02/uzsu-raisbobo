Grill: done, the Musts are below.

# Team boards in the Rais app, common part

Everybody with a linked Linear account sees the whole board of each Linear team they are a member of, on the phone and on the desktop, and may change its tasks. Three stages on three branches from `main`, joined later by the project chat

- SERVER, branch `boards-server`: the calls behind the page.
- CHAT, branch `boards-chat`: Rais answers and acts on the same boards in chat with the same rights.
- PAGE: the page itself, not part of these runs.

## Musts
1. Whoever is a member of a team in Linear sees its whole board, with or without a rank. A person outside gets nothing, not even the name of the team.
2. Columns are the team's own, in Linear's order, with its names. Cancelled and duplicate are not shown. Done shows the last 14 days and says whether there are more.
3. Every member of the team may change tasks: status, person, date, priority, labels, title, text, comment, new task. Each change can be undone, and the right is read again right before it is sent.
4. No daily limit on changes, anywhere. The limit of 20 a day in chat falls. Guards against a loop (calls per minute) stay, far above what a person does.
5. A person without a linked account is told so with the one step that helps.
6. One read of a team serves everybody for 30 seconds; a change made here is shown at once to whoever made it. Linear's request limit holds.
7. Deleting a task keeps today's rule. Nothing here gives a right to delete, to invite or to remove people.
8. My tasks stays as it is and stays the first view.

## Rules
- Read the code before changing it. The one rule about teams is `TeamAccess` (`src/linear/teamAccess.ts`); do not write a second one. Membership is checked on the server for every call, fresh before every write, and a failed read refuses, never widens.
- Never a match by user name alone. No names, e-mail addresses or ids in logs. Tests use invented people.
- The smallest change that meets the Musts; use what exists. No new dependency, no migration.
- Tests: extend existing files, few and only for access, limits, nothing running twice and data that must survive. Call the code as its users do, compare with literal values. Run each new assertion once without its change and report what failed.
- `docs/SPEC.md` follows the code. `docs/DECISIONS.md` is left to the project chat.
- No em dashes. No tool attribution in commits, code or pull requests. Commit as `Asiimov <70336619+abrorkhon02@users.noreply.github.com>`.
- Gates before the push: `npx tsc --noEmit -p .`, `npx eslint .`, `npx vitest run --shard=1/2` and `--shard=2/2` side by side. Run the database tests (config `vitest.db.config.mts`, a Postgres with locale `en_US.UTF-8`) when a store file changes, else say they were not run.
- Forbidden: merging, deploying, server access, other branches, comments on GitHub, sub-agents, phone push notifications.
- Finish: commits on the stage's branch, pushed, no pull request. The last message says what was built, the gates with their result lines, what failed without each change, and what stayed open. Under 350 words.
