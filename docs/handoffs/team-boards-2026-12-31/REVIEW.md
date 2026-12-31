# Review of branch `boards` (head b7d85c40) against `origin/main`

An access change. Everybody with a linked Linear account now sees and changes the tasks of the Linear teams they are a member of, in the app and in chat, without a rank and without a daily limit. Nothing else may widen. The Musts and what was decided are in `COMMON.md`, `SERVER.md`, `CHAT.md` and `JOIN.md` beside this file; decided things are not reopened.

Read the whole diff line by line, and the code it leans on. Look for, in this order
1. A way for somebody outside a team to see or change anything of it, its name, people, counts or existence included: app calls, chat tools, cards and their press, Undo, links, parts of a main task, several workspaces, groups, copies kept in memory, answers that differ between "not yours" and "does not exist".
2. A write that is sent though the right ended before it, or is sent twice, or overwrites a newer change; a failed read that widens.
3. What the fallen daily limit protected besides the count, for example two presses at once or a stop after a failed log row.
4. Rights that grew by accident: deleting, inviting, removing, status rounds, messages to other people.
5. Load on Linear and on the model: requests a board needs, loops, what the added tools cost.
6. Structure: one rule for teams in one place, needless code, tests that would pass without the change, documentation that says something else.
Known and accepted: a board can still be shown up to 10 minutes after leaving a team, changes are checked fresh; `parts` counts sub-tasks of other teams as a number; `fileTextSafety` fails in some containers on `main` too.

Each finding: file and line, how to reach it step by step or a failing test, what happens, the smallest cure, and one of Blocking, Major, Minor. No finding without steps, except for access and data loss, where a well founded suspicion counts and is marked as such. Say what was checked and found sound. End with Approve or Changes needed. Read only: no edits, no pushes, no comments on GitHub.
