# Stage SERVER, branch `boards-server`

The calls the page needs, beside those of My tasks in `src/web/taskCalls.ts` and `src/web/taskEdits.ts`. The page is built against this contract at the same time, so names and shapes hold exactly. All answers have `state`: `ok`, `down` (Linear could not be read) or, for `board_teams`, `nolink`.

1. `board_teams` {} gives `{state:'ok', teams:[{id, name}]}`, the person's teams by name. Without a linked account `{state:'nolink'}`. The owner of the register gets every team (that is what `TeamAccess` says).
2. `board` {teamId, fresh?:true} gives
   `{state:'ok', team:{id,name}, at, me: <linear user id or null>, columns:[{id, name, type}], tasks:[...], done:{more}, open, late, nobody}`
   - `columns` in Linear's order, `type` is Linear's state type. No cancelled, no duplicate.
   - a task is `{id, ref, title, stateId, assignee:{id,name}|null, mine?:true, due, late?:true, priority, labels:[{id,name,color?}], comments?, parts?:{done,total}, updatedAt}`; `mine` marks the reader's own. Comments and parts only where Linear gives them in the same request.
   - open tasks all, up to 500; more than that: `cut:true` and a log line with the count. Done ones of the last 14 days, newest first, at most 50, `done.more` true when there are more.
   - `fresh` reads past the 30 second copy at most once in 5 seconds a team.
3. A team that is not the person's gives the same refusal as an unknown id.
4. `task`, `task_state`, `task_comment`, `task_choices`, `task_change`, `task_undo` and `task_create` work for every task of the person's teams, not for own ones alone. Today they go through `ownTask` and `stillOwnTask`; give them one wider way in that finds the task as own, or as a task of a team the person is in. What only an own task shows (part of a task for several people, reminders) stays right for both. `task` says `mine` and `assignee`. `task_delete` keeps its rule.
5. `task_state` for a task of a team takes every state of `columns`. An own task outside the person's teams keeps today's choice.
6. A change of title or text on top of a newer one from Linear is refused as `textVersion` does it today; status, person, date, priority and labels are simply set.
7. The copy of a board is held in memory, one per team, without any reader's marks; `mine` is worked out per reader. A change made here updates or drops the copy, so that the next `board` shows it. Two readers at once make one request to Linear.
8. The Linear request: a list with what the cards need, in pages, in `src/linear/http.ts` through `workspaces.ts`, with the number of requests for 100 open tasks in the last message.

Tests, in `tests/bot/webTasks.test.ts` or where the calls are tested today: a member with no rank sees the board and changes a task of a colleague; an outsider gets the refusal for `board`, `task` and every change; membership that ends between opening and changing refuses; membership that cannot be read refuses; two readers, one request; a change is seen at once; undo gives the old value back; delete is still refused where it was.
Owned: `src/web/`, `src/linear/` without `officerScope.ts`, `src/services/` without `linearWrites.ts`, their tests, the part of `docs/SPEC.md` on tasks in the app. Not `src/tools/`, `src/model/`, `site/`.
Done means the gates are green and the branch is pushed.
