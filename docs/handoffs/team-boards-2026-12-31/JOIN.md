# Stage JOIN, branch `boards`

`boards-server` and `boards-chat` are built and looked at. Make one branch of them and close what they left open. Read both diffs against `origin/main` in full first.

1. New branch `boards` from `origin/boards-server`, merge `origin/boards-chat` into it. Conflicts lie in `docs/SPEC.md`, `src/services/actions.ts` and `tests/bot/webTasks.test.ts`. Both meanings stay: making and assigning a task in the app is open to every linked member of a team without a card (server), and the daily limit is gone everywhere (chat).
2. The last traces of the daily limit go: `src/web/home.ts` ("20 changes a day"), `day_limit` in `src/` and in `site/` (then `node site/stamp.mjs` and `--check`). In `site/` nothing else is touched.
3. `task_change` can take the person off a task: `assigneeId` null, with Undo, and the board then counts it under nobody. A task for several people keeps today's rule.
4. Status rounds (`STATUS_TOOL_NAMES`) write to other people, so they stay with officers and execs. A plain member gets the read and write tools of Linear, not these. The same for the press.
5. A member's card whose account link ended before the press says the same reason an officer reads, instead of ending without a word.
6. A colleague who gets a task from a member on the board hears of it exactly as from an officer today, once, and nobody is told of a change they made themselves. Say in the last message which changes on the board send a message to whom.
7. Look for ways around the rule with the eyes of an outsider: team ids of another workspace, a task moved to another team between opening and sending, parts of a main task in a team that is not the reader's, `link_target`, Undo after leaving the team, names of other teams in choices or errors, groups. Fix what you can show by a test, name what you leave.

Tests as in `COMMON.md`. A test that fails on `main` in this container too is named, not changed.
Owned: `src/`, `tests/`, `docs/SPEC.md`, in `site/` only point 2.
Done means the gates are green, `boards` is pushed, and the last message is the report.
