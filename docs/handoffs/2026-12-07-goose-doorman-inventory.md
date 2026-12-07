# Inventory of Deadline Goose and Do'ppi Doorman against RaisBobo

I read both old repos, the decision log and the RaisBobo worktree. All three are read-only reads, and no secret values appear below.

Notes on the run:
- **Stray file.** I made one slip: a command redirected test-name output to `/tmp/_x`. It is a harmless text file of test titles and I could not delete it under the read-only rules. Please remove it.
- **Personal data on screen.** Goose's local, git-ignored `config/people.json` and `config/departments.json` printed to my tool output because of a glob. I do not repeat any of their emails, usernames or ids here. Only the shape is reported.
- **Sources.** Goose is `GOOSE` = `~/develop/uzsu-task-reminder-bot` at b433583. Doorman is `DOOR` = `~/develop/uzsu-welcome-bot` at 73f019a. RaisBobo is `RB` = `~/develop/_worktrees/raisbobo-linear-workspaces` at 3de73bc. All paths below are relative to those roots.

---

# Part A. Deadline Goose

## A1. User-visible behaviour

### Scheduled and polled jobs

| Job | Schedule | Where |
|---|---|---|
| Daily reminder run | Ticks every 60 s (`GOOSE src/main.ts:11,45`). Runs when `isRunDue` is true: the Berlin clock is at or past `REMINDER_HOUR` (default 9) and no run has completed that Berlin day (`src/domain/dates.ts:132-135`). Timezone `Europe/Berlin` (`dates.ts:8`). | `src/services/reminders.ts:99-115` |
| Catch-up at startup | `app.reminders.runIfDue()` is called once at startup (`main.ts:71`). Missed days are not back-filled. | `reminders.ts:99-115` |
| Retry after a failed run | A run with failures is not retried for 10 minutes (`RETRY_DELAY_MS`, `reminders.ts:19,105`). The day is marked complete only when failures are 0 (`reminders.ts:107-112`). | same |
| 5-minute poll | Every 5 minutes and once at startup (`main.ts:13,46,73`). Order: boards, new tasks, honk sweep, ping cleanup (`src/app.ts:163-173`). Polls never overlap. | `app.ts:163-173` |
| Command menus and profile texts | Synced at startup, only written when they differ (`src/bot/profile.ts:24-48`). | `main.ts:68` |

### Reminder rules (`src/domain/dates.ts:84-96`)
- `BEFORE`: due date is 3 days ahead (`DAYS_BEFORE = 3`).
- `DUE`: due date is today.
- `OVERDUE`: due date was yesterday. It is sent once, not daily (decision 62).
- Days are Berlin calendar days, and the arithmetic uses UTC midnights, so daylight-saving days count as one day (`dates.ts:3-6`).
- Eligible tasks are assigned to the person, have a due date, are not closed, are not in the `DONE_STATE_NAME` state, are not muted, and are not trashed or archived (`reminders.ts:182-199`, `src/services/issues.ts:7-20`).
- Dedup key is (person, issue, kind, due date). A claim row is written before sending and released when the send fails (`reminders.ts:235-264`).
- A 403 from Telegram releases the claim but does not count as a failure (`reminders.ts:261`).
- Pauses: a paused person is skipped, and any snooze falling into the pause is deleted, not postponed (`reminders.ts:147-153`).
- People with no department are skipped and counted (`reminders.ts:141-145`).

### Message templates (`src/copy.ts`, sent in HTML parse mode with link previews off, `src/app.ts:69-85`)

Reminder (`copy.ts:139-174`). `{KIND_HONK}` is `🪿 HONK.` for DUE and `🪿 Honk.` otherwise.
```
{KIND_HONK} <b>{KIND_LINE}</b>
{mention}
<a href="{url}">{identifier} {cutTitle(title, 42)}</a>
Team: {teamName}
Due: {Fri 31 Oct}          (or "No deadline")
                           (OVERDUE only: blank line, then)
If not, maybe move the deadline in Linear.
```
`KIND_LINE` values:
- BEFORE: `Due in 3 days`
- DUE: `Due today`
- OVERDUE: `Was this one finished?`
- SNOOZE: `Snoozed from yesterday:`

New-task notice (`copy.ts:215-223`):
```
🪿 Honk. <b>New task for you:</b>
{mention}
{task link}
Team: {team}
Due: {date} | No deadline
```

Mention (`copy.ts:159-163`): `<a href="tg://user?id={id}">{first name}</a>` once the Telegram id is known, otherwise `@{username}` from `people.json`. It sits on its own line.

Private doorbell ping (`copy.ts:187-189`):
- Text: `🪿 Honk. You have a {reminder|new task} in {Department}: {task link}`
- Sent with sound.
- One URL button: `Open in group` (`copy.ts:49`).
- The link is `https://t.me/c/{chatId without -100}/{topic}/{message}` (`src/services/pings.ts:21-25`).

Buttons (`copy.ts:44-50`, `src/bot/keyboards.ts:5-34`). Callback data is `d:`, `g:`, `z:` and `m:` followed by the Linear issue UUID.

| Row | Left | Right |
|---|---|---|
| 1 | `✅ Done` (`d:`) | `👍 Got it` (`g:`) |
| 2 | `💤 Tomorrow` (`z:`) | `🔕 Stop for this task` (`m:`) |

There is no "Open in Linear" button, because the title is the link (decision 55).

Message edits after a button press:
- **Done** (`copy.ts:202-209`):
  ```
  ✅ <b>Done</b>
  {link}
  Team: {team}
  Moved to <b>{state}</b> in Linear. No more reminders for this task.
  ```
- **Got it** (`copy.ts:192-195`): `👍 {Name} saw it: {link} · {Fri 31 Oct}`. The date part is omitted when Linear is unreachable.
- **Tomorrow** (`copy.ts:198-200`): `💤 {Name} snoozed {link} until tomorrow`
- **Stop** (`copy.ts:211-213`): `🔕 <b>Reminders are off for this task.</b>` then the link.
- All edits remove the keyboard (`src/bot/actions.ts:95-102`).

Callback toasts (`copy.ts:238-251`):
- `This button is out of date.`
- `Marked as done in Linear.`
- `This task is already done in Linear.`
- `Only {firstName} can do this.`
- `This task could not be found in Linear. Nothing was changed.`
- `Linear did not answer. Nothing was changed. Please try again later.`
- `Reminders are off for this task.`
- `Noted.`
- `You will be reminded tomorrow.`
- `The team {team} has no state named {state}. Nothing was changed.` (shown as an alert)

Linear comment written by Done (`copy.ts:236`): `Marked done from Telegram by {name}.`

Shrink texts, used when Telegram refuses a delete (`copy.ts:176-184`):
- `✅ {link} · closed in Linear`
- `↪️ {link} · see the newer reminder`

### Button behaviour (`src/bot/actions.ts`)

**Who may press** (`actions.ts:67-83`): only the assignee.
- Match by stored Telegram id. If none is stored, match the presser's username (case-insensitive) to the `people.json` entry, and store the id (link on first match).
- Anyone else gets the toast `Only {first name} can do this.` and nothing changes.

**Where buttons work** (`actions.ts:51-59`): the department group or a private chat. Anything else is answered "out of date".

**Done** (`actions.ts:111-166`), step by step:
1. Fetch the issue from Linear. If it is missing or trashed, show the issue-gone toast.
2. Check the presser against the issue's current assignee, not the message owner.
3. If the issue is still open, find the team's state named like `DONE_STATE_NAME`, case-insensitive (`:133-134`).
4. Missing state shows an alert and changes nothing.
5. `setIssueState`, then `addComment`. A comment failure is logged only.
6. Mute the issue as `DONE` with the due date at the press.
7. Edit the message to `doneText`.
8. Run `dismiss`: mark the honk handled and delete the ping.
9. A per-issue lock stops double writes (`:48,108`).
10. If the task is already closed, only the message and mute are updated and the toast says "already done".

**Stop** (`actions.ts:195-205`): mute as `STOPPED` (permanent), edit, dismiss.

**Got it** (`actions.ts:208-225`): re-read the due date, edit, dismiss. The next reminders still come.

**Tomorrow** (`actions.ts:228-238`): store a snooze for `addDays(berlinDate(now), 1)`, edit, dismiss.

### Snooze delivery (`reminders.ts:201-217`)
Snoozes due on or before today are sent as kind `SNOOZE`, with the dedup slot date being today. A snooze is dropped, not sent, if the task is:
- closed or in review,
- muted,
- reassigned,
- or already has its regular reminder that day (`regular` set, `:186-189`).

### Done mute lifecycle (`reminders.ts:27-36`, decision 69)
Each daily run calls `liftDoneMutes`. A `DONE` mute is deleted when the issue is open again (not in the done state, not closed) and its `dueDate` differs from the stored mute `dueDate`. A task that gains or loses its date counts as different. A `STOPPED` mute is never touched.

### New-task notices (`src/services/newTasks.ts`)
- Every 5 minutes, per person.
- **Seeding.** A person's first poll records their current tasks silently (`:102-106`). The same happens for a person added later.
- **Pause.** While paused, nothing is announced and nothing is forgotten (`:108-112`).
- **Forgetting.** `pruneSeen` forgets tasks that left the person, so a returning task is new again (`:116`).
- **Skipped states.** Tasks already in the done state or closed are marked seen silently and never announced (`:119-123`).
- **Quiet hours.** 22:00 to 08:00 Berlin (`dates.ts:138-145`). Tasks are held, stay unseen, and go out at the first poll after 08:00 (`newTasks.ts:124-127`).
- **Claim and release.** Claim-then-send. A 403 is not retried. Any other failure releases the claim (`:175-181`).
- **Buttons.** The same four buttons as a reminder.

### Department boards (`src/services/boards.ts`, `src/copy.ts:253-299`)
- One message per department, in that department's topic. It is sent silently and pinned silently (`boards.ts:216-226`).
- Template (`copy.ts:284-299`):
  ```
  📋 <b>{DEPARTMENT NAME UPPERCASE}</b> · {open} open

  {emoji} <b>{section label}</b>
  {⚠️ if overdue}<b>{31 Oct | Today | No date}</b> · <a href="{url}">{title cut to 42}</a> · {first name}
  and {N} more in Linear          (when over the cap)

  ...next section...

  <i>Updated {HH:MM Berlin}</i>
  ```
- Sections, in this order: `🛠 In progress`, `👀 In review`, `📝 To do`. Empty sections are omitted.
- With nothing open the board shows `Nothing open. 🪿`.
- **Section rules** (`boards.ts:157-161`):
  - "In review" is the `DONE_STATE_NAME` state, matched by name.
  - "In progress" is state type `started` excluding review.
  - "To do" is state type `unstarted` excluding review.
- **Caps.** Line caps are tried in order `12, 10, 8, 6, 4, 3, 2, 1` until the visible text is at most 4000 characters (`boards.ts:14-16,163-171`).
- **Sorting.** By due date, with no-date tasks last (`issues.ts:58-65`).
- **Assignee label.** First word of the `people.json` name, else of the Linear name, else the email local part before any digit or dot. An email is never shown (`issues.ts:29-41`).
- **Edit rule.** Edited only when the SHA-256 of the body without the footer changes (`boards.ts:179,188`). A deleted message is re-posted (`:195-197`). A board stored for another chat or topic is treated as new (`:185`).
- **Pinning.** A pin failure stores `pinned=false` and every poll retries. "Already pinned" counts as pinned (`:204,222-233`).
- **Query.** One workspace-wide query per poll: `listOpenIssues`, state type in `unstarted` and `started`, minus trashed and archived. Tasks with no assignee, or assignees in no department, are counted and ignored (`:104-130`).
- **Missing README details.** The README sample says "no date" and "today" lowercase, while the code emits `No date` and `Today` (`copy.ts:279`). Code is authoritative.

### Honk lifecycle (`src/services/honks.ts`, decisions 60 and 61)
- Every reminder, snooze and new-task notice posted in a topic is a row.
- **Handled.** A button press marks the honk `handled` with `removeAfter = press + 24 h` (`HANDLED_LIFETIME_MS`, `honks.ts:14`; `actions.ts:86-93`). The message has already been edited to its one-liner.
- **Replaced.** A newer honk for the same person and task deletes older live ones at once (`honks.ts:98-104`). The sweep also removes every live honk except the newest per person and task (`:53-65,164-168`). The ping goes with it.
- **Closed.** At each poll, a live honk whose task is no longer in the person's open work is removed (`:169-202`).
  - Open means: not completed or canceled, not in the done state, not trashed or archived, still assigned to that person.
  - A task missing from the list is re-checked via `getIssue` before removal (`:192-198`).
  - Nothing is removed while Linear cannot be read (`:185-188`).
- **Unhandled overdue.** An unhandled day-after honk stays until the task closes, goes to In Review, is deleted or is reassigned.
- **Removal order** (`honks.ts:120-143`):
  - `deleteMessage` first.
  - If not found, count as gone.
  - On a transient error (5xx, 429, network), keep the row live and retry at the next poll.
  - On a definitive 4xx refusal (for example older than 48 hours), cut the message instead. A handled honk only loses its buttons. A closed honk becomes the "closed in Linear" line. A replaced honk becomes the "see the newer reminder" line.
- **Retention.** Gone rows are purged after 7 days (`GONE_KEEP_MS`, `:16,204`).

### Private ping lifecycle (`src/services/pings.ts`, decision 61)
- **Sending.** Sent after each group post for the person concerned. No ping is sent if the person has no `telegram_id` (never pressed Start), and nothing is retried (`pings.ts:38-64`). A 403 or any failure is logged by code only and never affects the group post.
- **Deleting.** The ping is deleted when the assignee handles the group message (`dismissPing`, `:81-88`), when its honk is replaced or closed (`honks.ts:116`), and at the end of its Berlin day. Cleanup is every ping sent before today's Berlin midnight, run at startup and every 5 minutes (`:101-126`).
- **48-hour limit.** A ping older than 48 hours (`DELETE_WINDOW_MS`) is only dropped from the table (`:67,112-115`).
- **No ping** for pause or resume posts or board edits.
- The "press Start note in General" (decision 59) is not produced by any code in the repo. I found no code that posts or maintains it, so it is presumably a manual post.

### Commands

**Private chat** (`src/bot/private.ts`, menu `copy.ts:36-42`):

| Command | Behaviour |
|---|---|
| `/start` | Link the account. Answer `welcome` text first time, `welcomeBack` after, `notForYou` for strangers (`private.ts:31-39`). |
| `/tasks` | Open tasks, soonest first, at most 15, then "and N more in Linear" (`memberCommands.ts:112-125`, `copy.ts:116-125`). |
| `/pause [Nd]` | `memberCommands.ts:89-102`. See pause rules below. |
| `/resume` | `memberCommands.ts:104-109`. |
| `/help` | `copy.help(reminderHour, doneStateName)` (`copy.ts:87-107`). |
| anything else | `hintLinked` for members, `notForYou` for strangers (`private.ts:73-76`). |

Private chat texts:
- `copy.ts:60`: `This bot is for UzSU Germany executives only.`
- `copy.ts:62-83`: welcome and welcome-back variants.
- `copy.ts:109-110`: `tasksLinearDown`, `tasksNone`.
- `copy.ts:229-234`: `pauseUsage`, `pauseConfirmed`, `resumeConfirmed`, `notPaused`.

**Group commands** (`src/bot/groupCommands.ts`, menu `copy.ts:16-22`):
- Commands: `/pause`, `/resume`, `/tasks`, `/board`, `/help`. They also work as `/cmd@botname`.
- They work in the department group only, in any topic including General (`:34`).
- They act on the sender only.
- **Strangers** (not in `people.json`) are ignored without any answer (`:64-75`). Only a Linear outage gets a reply.
- **The command message is deleted at once**, and a deletion failure is ignored (`:54-61`).
- **Answers** are silent, in the topic of the command, and removed by an in-memory `setTimeout` (`:36-51`):
  - `/pause` and `/resume` confirmations, the `/board` hint and bad-length errors: 20 s (`ANSWER_LIFETIME_MS`).
  - `/tasks` and `/help`: 60 s (`LIST_LIFETIME_MS`).
  - A restart inside those windows leaves the message behind.
- **Pause and resume lines.** `⏸ {mention} paused reminders until {Fri 31 Oct}.` and `▶️ {mention}'s reminders are back.` are posted silently in the sender's department topic and removed after 20 s (`src/services/pauses.ts:9,35-50`, `copy.ts:226-227`).
  - When the command came from the same topic, the line is the only message (`groupCommands.ts:82-85`).
  - From another topic, a confirmation is also answered there.
- **`/board`** (`groupCommands.ts:93-105`): in a department topic it refreshes that board and posts no answer. Elsewhere it answers `Use /board in a department topic.` (20 s).
- **`/help` group text** (`copy.ts:24-32`):
  ```
  <b>Commands in this group</b>
  They act on you only, and the answer disappears after a minute.
  /pause: no reminders for 7 days, or 1 to 14 days with /pause 3d
  /resume: end your pause early
  /tasks: your open tasks
  /board: refresh the board of this topic
  /help: this message
  ```

**Pause rules** (`memberCommands.ts:12-13,89-102`):
- Argument `Nd?` with N from 1 to 14, default 7.
- The pause ends at the reminder hour on the end date, Berlin time (`berlinInstant`, `dates.ts:111-119`).
- Pauses suppress reminders, snoozes and new-task messages. Boards are unaffected.
- The expiry is announced once, by the daily run or the poll, whichever sees it first (`pauses.ts:57-65`).

### Group and chat rules
- **Allowed chats** (`src/bot/groupGuard.ts:11-26`): any chat that is not private and is not `departments.chatId` makes the bot call `leaveChat`, with no message. A bot that has already left is ignored.
- **Profile texts** (`copy.ts:53-58`): a short description and a description, set at startup. English only (decision 76).

## A2. Data read and stored

### Linear
Data comes from the GraphQL API, `https://api.linear.app/graphql`, with the bare key in the `Authorization` header (`GOOSE src/linear/http.ts:15,229-`). Everything is polled. There is no webhook anywhere (`grep -i webhook` in `src docs README` returns nothing).

Issue fields (`http.ts:40-51`): `id identifier title url dueDate team{id name} state{id name type} assignee{id name email} trashed archivedAt`.

| Method | Query or mutation | Source |
|---|---|---|
| `viewer` | `viewer { id name email }` | `http.ts:73-78` |
| `findUserByEmail` | `users(filter:{email:{eqIgnoreCase}}, first:5)`, active only | `:80-93` |
| `listAssignedOpenIssues` | `issues` filtered by assignee id and `state.type nin [completed, canceled]`, 100 per page, at most 10 pages | `:95-110` |
| `listOpenIssues` | `issues` filtered by `state.type in [unstarted, started]`, at most 30 pages | `:112-123` |
| `getIssue` | `issue(id)`. `NOT_FOUND` becomes null. A trashed issue is still returned. | `:144-155` |
| `listTeams` | `teams(first:100){id name}` | `:157-166` |
| `listTeamStates` | `team(id){states(first:100){id name type}}` | `:168-177` |
| `setIssueState` | `issueUpdate(input:{stateId})` | `:179-187` |
| `addComment` | `commentCreate` | `:189-197` |

Other behaviour:
- **Timeout and rate limit.** Requests time out at 15 s (`http.ts:17`). A 429 or `RATELIMITED` waits for `Retry-After` (default 2 s, capped at 30 s) and retries once (`:204-216`).
- **Page-cap warning.** The `linear_issue_pages_capped` warning is emitted if a list is cut by the page cap.
- **Telegram events.** The bot asks for `message`, `callback_query` and `my_chat_member` (`src/main.ts:76`).
- **Telegram flood control.** The client retries on 429 through `src/bot/rateLimitRetry.ts`.

### Postgres schema (`GOOSE prisma/schema.prisma`)

| Table | Columns (type) |
|---|---|
| `people` (`:63-81`) | `id uuid PK`, `email varchar(254) unique`, `telegram_id bigint? unique`, `linear_user_id varchar(64)`, `linked_at timestamptz`, `seeded_at timestamptz?`, `paused_until timestamptz?` |
| `sent_reminders` (`:83-106`) | `id uuid PK`, `issue_id varchar(64)`, `kind enum(BEFORE,DUE,OVERDUE,SNOOZE)`, `due_date date`, `person_id` FK, `identifier`, `title varchar(512)`, `url varchar(1024)`, `team_name`, `chat_id bigint?`, `claimed_at`, `sent_at?`, `message_id int?`. Unique on (person, issue, kind, due_date). Indexes on (person, issue) and (chat, message). |
| `issue_mutes` (`:108-121`) | `id uuid`, `person_id`, `issue_id`, `reason enum(STOPPED,DONE)`, `due_date date?`, `created_at`. Unique on (person, issue). |
| `seen_issues` (`:123-140`) | PK (`person_id`, `issue_id`), `first_seen_at`, snapshot columns `identifier/title/url/team_name?`, `chat_id bigint?`, `message_id int?` |
| `snoozes` (`:142-153`) | PK (`person_id`, `issue_id`), `send_on date`, `created_at` |
| `honks` (`:155-174`) | PK (`chat_id`, `message_id`), `person_id`, `issue_id`, `kind enum(BEFORE,DUE,OVERDUE,SNOOZE,NEW_TASK)`, `identifier/title/url`, `posted_at`, `state enum(live,handled,gone)`, `remove_after?` |
| `pings` (`:176-188`) | PK (`group_chat_id`, `group_message_id`), `chat_id`, `message_id`, `sent_at` |
| `department_boards` (`:190-201`) | PK `department_key`, `chat_id`, `topic_id`, `message_id`, `content_hash varchar(64)`, `pinned bool default false`, `updated_at` |
| `bot_state` (`:203-208`) | `key varchar(64) PK`, `value varchar(256)`. Holds `last_completed_run`. |

Seven additive migrations are in `GOOSE prisma/migrations/`.

**In-memory only (lost on restart):**
- the timers for the 20 s and 60 s group answers (`groupCommands.ts:44-47`, `pauses.ts:41-44`),
- the per-key locks.

## A3. Config

**Env vars** (`GOOSE src/config.ts:12-28`, `.env.example`). Empty counts as unset.

| Var | Required | Default / rule |
|---|---|---|
| `BOT_TOKEN` | yes | Telegram bot token pattern |
| `DATABASE_URL` | yes | `postgres(ql)://` |
| `LINEAR_API_KEY` | yes | non-empty |
| `DONE_STATE_NAME` | no | `In Review`, 1 to 64 characters |
| `REMINDER_HOUR` | no | integer 0 to 23, default 9 |
| `LOG_LEVEL` | no | default `info` |

**`config/people.json`** (server-only, git-ignored, example committed): array of
`{ name (1-80), telegramUsername (no @, 5-32 letters/digits/_, starts with a letter), linearEmail }`.
- Strict keys.
- 1 to 100 entries.
- Usernames and emails unique, case-insensitive (`config.ts:33-63`).
- Loaded fatally if missing.
- The real file lists 6 executives.

**`config/departments.json`** (required, server-only, git-ignored): `{ chatId: negative int, departments: [{ key, name, emoji, topicId, members: [linear emails] }] }`.
- `key` is 2 to 32 lowercase characters.
- Keys and topic ids are unique.
- A member may be in one department only.
- 1 to 30 departments.
- The real file has these department keys:
  - `leadership`
  - `operations`
  - `infocom`
  - `global-it`
  - `fincoop`
- Display names: Leadership, Operations, InfoCom, Global IT, Finance & Cooperation.
- Department membership is by assignee email (`config.ts:116-119`).

**Chat and topic ids the bot expects:** one supergroup chat id (`departments.chatId`, the Superheroes group per decision 52) and one topic id per department. I do not repeat the values.

**Bot rights in the group:** administrator with post, pin and delete rights (`docs/DEPLOY.md:238`).

**Linear key** must belong to a user with edit-issue and comment rights in every reminded team (`docs/DEPLOY.md:250`).

**Bot profile:** `/setjoingroups` stays enabled. Private command menu: `tasks, help, pause, resume, start`.

## A4. Decision-log edge rules (entries 49 to 62, 64, 69, 77, 84), with state in code

| # | Rule | Where it is in code |
|---|---|---|
| 49 | Reminder bot for UzSU Germany executives, reminders only, goose voice | `copy.ts:53-58`, `reminders.ts` |
| 50 | 09:00 Berlin; 3 days before, due day, one overdue the day after | `dates.ts:84-96`, `main.ts` |
| 51 | UzSU Germany scope; six executives; departments by task owner | `people.json`, `departments.json`, `config.ts:116` |
| 52 | Department boards pinned in the Superheroes topics, plus new-task notices | `boards.ts`, `newTasks.ts` |
| 53 | Reminders go to group topics, not private | `reminders.ts:251-256` |
| 54 | Group posts silent; only the concerned person pinged privately with sound | `disable_notification: true` (`reminders.ts:253`); `pings.ts:47` (no flag, so it has sound) |
| 55 | Buttons Done, Got it, Tomorrow, Stop; "Open in Linear" removed; `/pause` 1 to 14 days | `keyboards.ts:27-34`, `memberCommands.ts:12-13` |
| 56 | `/pause /resume /tasks /board /help` in the group, acting on sender, silent, auto-deleting | `groupCommands.ts` |
| 57 | Avatar is a copy of the owner's reference image | not in the repo (set in BotFather) |
| 59 | Silent group reminder plus private doorbell with sound; "press Start" note stays in General until all six linked; pause/resume lines and short answers self-remove after 20 s | `pings.ts`; the General note has no code; 20 s at `groupCommands.ts:10`, `pauses.ts:9` |
| 60 | Handled honk removed 24 h after the press; newer honk replaces older; unhandled day-after honk stays until closed, In Review, deleted or reassigned; refused delete shrinks to one line; f5cdc28 adds retries and deleted-task handling | `honks.ts:14,98-104,120-143,169-202` |
| 61 | Doorbell ping deleted when handled or at end of Berlin day; General note kept | `pings.ts:81-126` |
| 62 | Day-after reminder sent once, gentler wording | `copy.ts:137,172`; `dates.ts:90-96` |
| 64 | PR plus review committee and security audit, done | process only |
| 69 | Done mute ends when the task is back in open work with a different due date. Same date, or a new date while In Review, keeps it. Stop mutes permanent. | `reminders.ts:27-36`; `schema.prisma:113` |
| 77 | Bot token not rotated | no code impact |
| 84 | Group reminders stay visible to the whole department topic, silent; per-person filtering of group posts is ruled out | `reminders.ts:251-256` (no filtering) |

## A5. Tests that pin behaviour

Vitest, with a fake Linear client and an offline Telegram stub, and network blocked. All names below are exact `it(...)` titles, abbreviated only where noted.

**`GOOSE tests/bot/reminders.test.ts`**

| Line | Title and what it asserts |
|---|---|
| 60 | "sends one message for each of the three kinds, with its line and its due date" |
| 87 | "uses the Berlin date, also late in the evening when UTC is a day behind" |
| 108 | "skips completed, canceled and done-state tasks, tasks without a due date, and tasks of other people" |
| 127 | "skips a task deleted in Linear, which Linear still lists with its old state and assignee" |
| 164 | "reminds people who never pressed /start too, mentioning them by username" |
| 202 | "puts a reminder in the topic of the assignee's department, with the mention, four buttons in two rows, silently" |
| 234 | "keeps mentioning a linked person by id after their username changed" |
| 243 | "sends nothing, and says how many people were left out, for a person whose department is not configured" |
| 289 / 296 | "sends nothing the second time the same day" / "sends nothing after a restart" |
| 326 | "treats a changed due date as a new task: its reminders follow the new date" |
| 351 | "releases the claim when the message cannot be sent, so the next run sends it" |
| 362 | "does not count a person who blocked the bot as a failure, and still releases the claim" |
| 377 | "keeps the claim when only the delivery record fails, so the reminder is never sent twice" |
| 415 / 441 / 457 / 470 / 492 | the run does nothing before the hour; catches up at startup; does not back-fill missed days; keeps the day open after a failure and retries after the delay without repeats; never runs two at once |

**`tests/bot/journeys.test.ts`**
- **Done** (192-210): the Done test asserts the exact write sequence `[{kind:'state', 'In Review'}, {kind:'comment', value:'Marked done from Telegram by Amina Karimova.'}]`. It also asserts the edited text `✅ Done\nOPS-1 Pay the invoice\nTeam: Operations\nMoved to In Review in Linear. No more reminders for this task.`, empty buttons, toast `Marked as done in Linear.`, and the mute.
- **Done mute** (222-300): stores the due date at press; stays muted on the same date; reminds again on a new date and the mute row is gone; stays muted while in review even with a new date; ends when the task returns with no date and sends nothing; a legacy DONE mute with no date is treated as different; a Stop mute survives any date change.
- **Who may press** (313-428): refuses other members and strangers; refuses after reassignment; username-match link works for an unlinked assignee (Done, Stop); refuses a username that is already linked to another account.
- **Failures** (428-487): no done state changes nothing; Linear move failure keeps the buttons; comment-only failure still finishes; missing task; trashed task; double press writes once; already-finished task only closes the message.
- **Other groups and channels** (676-715): leaves a group, channel, basic group or any command sent in one; does not try again after removal; logs by name only.
- **Command menu** (719): written once for private chats and once for the department group, not rewritten when current.

**`tests/bot/buttons.test.ts`**
- Got it (55): asserts text `👍 Amina saw it: OPS-1 Book the hall · Sat 31 Oct`, no buttons, no Linear writes, no mute, no snooze.
- Tomorrow (106-223): schedules one reminder for the next Berlin day. Exactly one message is sent the next day, and none the day after. A repeated run after a failure does not repeat it. It collapses with the day's regular reminder. It sends nothing when the task is done, in the done state, closed, muted or reassigned. A second press replaces the first snooze. Refused to non-assignees.

**`tests/bot/honks.test.ts`**
- Records: reminder, snooze and new-task honks (74).
- Handled: `it.each` over Done, Got it, Tomorrow and Stop (92). Not deleted at 23 h 59 m, deleted at exactly 24 h. A press by someone else leaves it `live`. The 24 h timer survives the task closing.
- Replaced: BEFORE then DUE then OVERDUE; new-task then reminder; snoozed reminder; handled honks are untouched (141-182).
- Unhandled overdue (195): stays while the task is open, then goes.
- Closed in Linear (212-256): `it.each` over completed, canceled, done-state, trashed, reassigned. Left alone while Linear is unreadable. A task only missing from the list is re-checked via `getIssue`.
- Telegram refuses delete (259-358): closed becomes "closed in Linear", replaced becomes "see the newer reminder", handled loses buttons only. Not found counts as gone. Transient errors retry at the next poll. A rate limit is not final. Counts are logged.
- Single live honk per person and task (408-516): the newest survives, including races and out-of-order arrival.
- Restart (568-): handled, closed and replaced removals survive a process restart on the same database.

**`tests/bot/pingCleanup.test.ts` and `tests/bot/pings.test.ts`**
- Ping deleted on Done, Got it, Tomorrow and Stop.
- A press by someone else leaves the ping.
- Not at 23:59, but at the first poll after midnight (102).
- Survives a restart.
- Only pings older than 48 h are dropped.
- Today's pings are left alone.
- A replaced or closed message takes its ping with it.
- No row for a person with no Telegram id or for a failed ping.
- `pings.test.ts`: URL builder (`groupMessageUrl`), ping text with department name, "new task" and "reminder" wording, a repeated run sends no second ping, a 403 is logged and forgotten, no ping for pause, resume or boards.

**`tests/bot/newTasks.test.ts`**
- First poll seeds silently, whether or not the person pressed `/start` (54).
- Added later: seeded on their own first poll (69).
- New assignment is posted silently in the department topic with mention, task, team, due date and four buttons (98).
- Reassignment and return are announced (176).
- Done-state and finished tasks are not announced (194).
- A person in no department gets nothing (207).
- A failed send is retried at the next poll (223), a 403 is not retried (233), and an unreadable person is skipped while others go on (242).
- Quiet hours (253-300): hold 22:00 to 08:00, send up to 21:59, follow summer time, still seed silently.
- Buttons on a notice (308-): remember whom the notice was for; Done and Stop work from the stored snapshot, by username for an unlinked person.

**`tests/bot/pause.test.ts` and `tests/bot/groupCommands.test.ts`**
- `/pause`: 7 days by default; 1 to 14 days with or without `d`; `it.each` of `0 15 99d -2 1.5 3x abc "3 days" "3d 4d"` refused with the usage line.
- Paused: no reminders or snoozes. New-task notices are held and announced after the pause, still outside quiet hours. Boards are untouched.
- Expiry is announced once, by the daily run or the poll.
- Group (53-285): the line goes to the sender's department topic; confirmation removed after 20 s; only the line when sent from that topic; `/tasks` and `/help` removed after 60 s; strangers ignored for every command (`it.each` over seven forms, 259); command removed even when the bot cannot delete; the private chat is unchanged.

**`tests/bot/boards.test.ts`**
- Silent post and silent pin; sections, lines, counts and the Berlin time; HTML form; deleted and archived tasks omitted; "Nothing open."; stored message is edited after a restart.
- Pinning (167-275): a refused pin is retried silently every poll until it works; "already pinned" counts; a board stored unpinned is pinned later.
- Keeping current (276-362): no edit when unchanged, however much time passed; an edit only for the department that changed; re-post when deleted; leave alone when Linear is unreadable; re-post when stored for another topic.
- Contents (363-462): closed and other-state tasks excluded; counts logged for ignored tasks; done state matched ignoring case; sorted with no-date last and overdue marked; 12-line cap with "and N more in Linear"; 42-character title cut; email never shown; stays inside Telegram's limit.
- Group and `/board` (464-558): leaves other groups; ignores non-commands; refreshes only its own topic; removes the command; strangers ignored; hint outside a department topic.

**`tests/unit/`**
- `dates.test.ts`: Berlin date vs UTC date; 09:00 Berlin is 07:00 or 08:00 UTC; month and leap-year arithmetic; `reminderKindFor` including the daylight-saving weeks (25 h and 23 h days count as one day); `formatDueDate`; `isRunDue`; `isQuietHour`; `berlinInstant`.
- `boardNames.test.ts`: `assigneeLabel` and `cutTitle`.
- `text.test.ts`: truncate and cutTitle never split an emoji.
- `config.test.ts`: env defaults and refusal messages never echo values; people and departments validation.
- `linearHttp.test.ts`: auth header, pagination, filters, trashed and archived fields, rate-limit retry once, key never logged.
- `profile.test.ts`: description sync.
- `smoke.test.ts`: smoke checks.

**`tests/db/store.test.ts`** (runs against Postgres): people, link rules, message-owner lookup, one claim wins, mute due-date refresh, seen-issue seeding, boards, snoozes, honk transitions, pings, pauses, cascade delete.

---

# Part B. Do'ppi Doorman

## B1. User-visible behaviour

### Bot identity and scope
- Name `Do'ppi Doorman`, username `@uzsu_doppi_doorman_bot` (`DOOR src/copy.ts:9`, decision 70). Avatar is `assets/avatar/doppi-doorman.png`. Profile texts are not set by code (no `setMy*` call in `src`). Decision 76 says they were set once through the Bot API by hand.
- One supergroup, the UzSU Germany member chat, from env `GROUP_CHAT_ID` (`src/config.ts:23-26`). The bot is an administrator with Delete messages only (`docs/DEPLOY.md:206`).
- **No timezone use** except `/pending` join dates in `Europe/Berlin` (`src/bot/private.ts:20-25`). Everything else is relative time.
- **Scheduler:** one 60-second sweep plus one at startup (`src/main.ts:9,42,64`). It sends due reminders, then deletes due messages (`src/services/welcome.ts:211-242`).
- **Updates requested** (`main.ts:68`): `message`, `callback_query`, `chat_member`, `my_chat_member`.

### Join flow (`src/services/welcome.ts:82-116`, `src/bot/joins.ts`)
- **Detection.** `chat_member` update (`joins.ts:37-42`) with the fallback `new_chat_members` service message (`:44-46`). Both go through one handler. An existing row with `left_at` null means the same join, so it is ignored (`welcome.ts:87`). A key lock serialises per user.
- **Skipped:** bots and observers (`welcome.ts:83`).
- **Person counted as inside:** member, administrator, owner, or restricted with `is_member` (`joins.ts:9-12`). So join requests and un-restricts count.
- **First join or a rejoin before Done:** post the full welcome with ONE button and normal notification (`welcome.ts:104-106`). A previous welcome and reminder are deleted first (`:100-103`). The row stores user id, first name, username, join time, welcome message id, and `reminder_due_at = now + REMINDER_HOURS` when hours is above 0 (`:108-113`).
- **Rejoin after Done:** post one welcome-back variant, schedule its deletion in 10 minutes, `saveRejoin` clears `left_at` (`:92-98`).
- **Mention rule** (`copy.ts:20-23`): `@username` when there is one, otherwise `<a href="tg://user?id=…">First</a>`.

### Welcome template (`src/copy.ts:52-102`)
Exact structure, with `{opening}` and `{closing}` picked independently at random. The `{href.*}` placeholders are the six env links after `escapeHtml`:

```
{opening(mention)}

🇺🇿

Dastlabki 24 soat ichida 4 ta qisqa qadamni bajaring:

1️⃣ <b>Anketa</b>: jamoamiz ro'yxati uchun <a href="${form}">Google-formani</a> to'ldiring

2️⃣ <a href="${notion}">Notion</a>ni <b>saqlab qo'ying</b>: tashkiliy ma'lumotlar uchun

3️⃣ <b>O'z jamoangiz chatiga qo'shiling:</b>
• <a href="${infocomTeam}">InfoCom Team</a> → ijtimoiy tarmoqlar boshqaruvi va Content Creation
• <a href="${operationsTeam}">Operations Team</a> → tadbirlarni tashkil etish jamoasi
• <a href="${infocomContent}">InfoCom Content</a> → media-kontent guruhi
• <a href="${itTeam}">Germany IT Team</a> → UzSU IT jamoasi

4️⃣ <b>UzSU'ni ijtimoiy tarmoqlarda kuzatib boring:</b>
<a href="https://www.linkedin.com/company/uzbekistan%E2%80%99s-students-union-in-germany/">LinkedIn</a> | <a href="https://www.instagram.com/uzsu.germany">Instagram</a> | <a href="https://t.me/uzbek_su">Telegram Channel</a> | <a href="http://linktr.ee/uzsugermany">Linktree</a>

Savollar? 👉 @asiimovA

🇬🇧

Please complete 4 short steps within your first 24 hours:

1️⃣ <b>Form</b>: complete the <a href="${form}">Google Form</a> for our internal list

2️⃣ <b>Bookmark our</b> <a href="${notion}">Notion</a>: for organizational details

3️⃣ <b>Join your team chat:</b>
• <a href="${infocomTeam}">InfoCom Team</a> → social media management and Content Creation
• <a href="${operationsTeam}">Operations Team</a> → event organization team
• <a href="${infocomContent}">InfoCom Content</a> → media content group
• <a href="${itTeam}">Germany IT Team</a> → UzSU IT Team

4️⃣ <b>Follow UzSU on social media:</b>
<a href="https://www.linkedin.com/company/uzbekistan%E2%80%99s-students-union-in-germany/">LinkedIn</a> | <a href="https://www.instagram.com/uzsu.germany">Instagram</a> | <a href="https://t.me/uzbek_su">Telegram Channel</a> | <a href="http://linktr.ee/uzsugermany">Linktree</a>

Questions? 👉 @asiimovA

{closing}
```

The only Doorman text carrying hardcoded external URLs is this one: the LinkedIn, Instagram, Telegram channel and Linktree links, plus the `@asiimovA` contact. The six `LINK_*` values are the env links (`docs/SPEC.md:84-89`, decision 146).

**Welcome openings** (`copy.ts:36-41`, each ends `Welcome to UzSU Germany 🇺🇿🤝🇩🇪`):
1. `🕶 {mention}, you made it past the rope.`
2. `🕶 {mention}, name's on the list, do'ppi's on the head.`
3. `🚪 {mention}, the door opened. Don't let it go to your head.`
4. `🍵 {mention}, fresh face, fresh tea.`

**Welcome closings** (`copy.ts:44-49`):
1. `Done all 4? Press <b>Done</b> below. I'll be standing right here. Obviously.`
2. `All 4 done? Press <b>Done</b>. I'll know if you're lying. I won't, but still.`
3. `Finished? Press <b>Done</b> below. The button doesn't bite. I might.`
4. `Done with all 4? Press <b>Done</b>. I've got nowhere else to be.`

**Done button label** (`copy.ts:11`): `✅ Tayyor / Done`. Callback data is `done:{userId}` (`welcome.ts:20,48`).

### Done flow (`welcome.ts:170-208`, `src/bot/done.ts`)
- Only the person the welcome is for may press. Anyone else, including admins, gets a **show_alert** toast and nothing changes (`welcome.ts:172`, `done.ts:18-20`).
- A stale button (no row, person left, or a message id that is neither the welcome nor the reminder) gets `This button is out of date.` (`welcome.ts:175-176`).
- A second press gets a toast. If done is already recorded, it tries the thanks edit again, which heals a failed first edit (`:177-188`).
- On the right press (`:190-206`):
  - `markDone` sets `done_at`.
  - The pressed message is edited in place to one thanks variant with the keyboard removed (`reply_markup: {inline_keyboard: []}`).
  - A deletion is scheduled for the pressed message at press + 48 h (`THANKS_LIFETIME_MS`).
  - The other message (welcome or reminder) is deleted at once, so the chat shows one thanks line (decision 83).
- Done is never repeated and nothing new is posted.

**Thanks variants** (`copy.ts:106-111`):
1. `✅ {mention}, you're on the list. Welcome in. Tea's on the left. 🍵`
2. `✅ {mention}, checked, stamped, approved. Don't make me regret it.`
3. `✅ {mention}, you're officially in. I'll stop staring now. Mostly.`
4. `✅ {mention}, all 4 steps? Look at you. Welcome in.`

**Toasts** (`copy.ts:136-150`):
- Not new member (alert), 4 variants: `Nice try. This button has someone else's name on it.` / `Not your button. I'm watching.` / `This one's reserved. Get your own welcome.` / `Hands off. That's somebody else's door.`
- Already done, 4 variants: `You're already in. The door doesn't open wider.` / `Already done. Pressing harder won't make it more done.` / `You're in. Relax.` / `Still in. Still welcome. Still not opening twice.`
- Stale: `This button is out of date.`
- Any unrecognised callback also gets the stale toast (`src/app.ts:116-118`).

### Reminder (`welcome.ts:211-232`)
- Optional, controlled by `REMINDER_HOURS` (0 to 720, default 0, `config.ts:27-32`).
- Decision 73 says production uses 48 h (overruling 0). The value lives in the server `.env`, which I did not read.
- Due when the member is present, not done, unclaimed and `reminder_due_at <= now` (`prismaStore.ts:65-71`).
- Claim then send. A transient failure (429, 5xx, no answer) releases the claim and retries at the next sweep. A 4xx refusal is given up (`welcome.ts:226-229`).
- Posted as a reply to the welcome (`reply_parameters`, `allow_sending_without_reply`), with the same Done button, normal notification (`:220-223`).
- At most one per join. It is counted from the latest welcome when the person left and rejoined before Done.

**Reminder variants** (`copy.ts:120-125`):
1. `📋 {mention}, you're on the list, but there's no tick next to your name. Even my do'ppi is confused. 4 steps, Done button below.`
2. `⏰ {mention}, two days at the door. The tea has gone cold twice. 4 steps, then Done.`
3. `🕶 {mention}, I've been holding this door for 48 hours. My arm is tired. 4 steps, Done below.`
4. `📋 {mention}, the list has your name and a very sad empty box. 4 steps, Done fixes it.`

Variants 2 and 3 hardcode "two days" and "48 hours", which assumes `REMINDER_HOURS=48`.

### Leaving (`welcome.ts:122-136`)
- `markLeft` sets `left_at` once.
- **Before Done:** the welcome and reminder messages are deleted.
- **After Done and voluntary:** one goodbye line, with the name as escaped plain text (never a mention), deleted after 10 minutes via the deletion table (`:159-168`, `GOODBYE_LIFETIME_MS`). A thanks line is never deleted early, it keeps its own 48 h schedule.
- **Voluntary** means actor equals subject (`joins.ts:41,49`). Removal or ban by someone else gives no goodbye.
- **Observers** are skipped.
- **Bots:** only the Wachter id gets a farewell (`welcome.ts:123,144-157`).

**Goodbye variants** (`copy.ts:128-133`):
1. `🚪 {name} has left the building. The tea is still warm. We'll pretend we're fine.`
2. `🕯 {name} walked out. I held the door, as always. Nobody holds the door for me.`
3. `📋 {name} is off the list. I crossed it out slowly, for dramatic effect.`
4. `🥀 {name} left UzSU Germany. The do'ppi stays on, but my heart is off duty for five minutes.`

**Welcome-back variants** (`copy.ts:113-118`):
1. `👋 {mention}, back already? Don't worry, I remember your face.`
2. `👋 {mention}, couldn't stay away, huh. Your spot was still warm.`
3. `👋 {mention}, look who's back. I never took you off the list. Emotionally.`
4. `👋 {mention}, welcome back. Same door, same doorman, same tea.`

### Wachter farewell (`welcome.ts:144-157`, `copy.ts:162`)
When `WACHTER_USER_ID` (optional) is seen leaving or removed, by anyone, post once and never delete:
`🚪 Wachter just left the building. Didn't greet anyone on the way out either. Consistent to the end.`
A second signal within 60 s (`FAREWELL_DEDUPE_MS`, an in-memory timestamp) is ignored. A failed send is logged and ignored.

### Arrival line (`joins.ts:24-35`, `copy.ts:159`)
When the bot's own `my_chat_member` update in the member group goes from `left` or `kicked` to `member` or `administrator`, post once, with a normal notification:
`🕶 Evening. I'm Do'ppi Doorman, the new face at the door. My predecessor Wachter has been let go: he kept dozing off on shift and letting people walk in unannounced. New members get greeted, the list gets checked, the tea stays hot. Carry on, I'm watching.`
A promotion from member to administrator posts nothing. Decision 75 lists the Wachter jab as "not started", but it is already in `copy.ts:159` (the decision log is stale there).

### Wrong door (`src/bot/groupGuard.ts:13-35`, `copy.ts:165`)
For any other group or supergroup the bot was just added to: send `🚪 Wrong door. I only work one club. Bye.` and then leave. A channel gets no message. Any other update from an unknown chat makes the bot leave silently. The member group is never left.

### Private commands (`src/bot/private.ts`)
- **`/start` and `/help`:** one random line from `privateHelp` (`copy.ts:152-156`):
  1. `I'm Do'ppi Doorman. I stand at the UzSU Germany door, greet new members and make sure they do their 4 steps. That's it. That's the job.`
  2. `Do'ppi Doorman. UzSU Germany. I greet, I check the list, I remind. I do not do small talk.`
  3. `I'm the doorman of UzSU Germany. New members get a welcome and 4 steps. Everyone else gets a nod.`
- **`/pending`** (`private.ts:48-68`): only for a current administrator or owner of the group, checked live with `getChatMember` on every call.
  - A failed check refuses (`isGroupAdmin`, `:28-36`).
  - Refusal variants (`copy.ts:168-172`): `Staff only. Nice do'ppi though.` / `That list is for admins. You're not on that list.` / `Staff only. I don't make the rules. I just enforce them, smugly.`
  - None-pending variants (`copy.ts:173-177`): `Nobody's waiting at the door. Suspiciously quiet.` / `Everyone's done. I'm almost disappointed.` / `Zero pending. Even the tea is bored.`
  - Otherwise: header `Not done yet: {count}`, then `{n}. {mention} · {DD.MM.YYYY}` lines, oldest first.
  - Observers are filtered out.
  - A 3500-character budget cuts the list and appends `and {count} more`.
- **Group:** commands do nothing in the group. In the group, the bot is silent apart from join, leave and button events.
- The BotFather command list (`/setcommands`) is manual and optional (`docs/DEPLOY.md:194-200`).

### Observers (`welcome.ts:62-71,83,124,216`, `config.ts:38-52`)
Env `OBSERVER_USER_IDS`: comma-separated numeric user ids. For an observer the bot makes no row, welcome, reminder, goodbye or deletion, and no `/pending` entry. A row from before is left untouched. The Done button still answers its owner.

### Link and message policy
- Every message and edit is HTML parse mode with link previews off (`src/app.ts:60-69`).
- Welcome, reminder, welcome-back, goodbye, arrival and farewell are all normal notifications, not silent. Nothing in the Doorman sets `disable_notification`.
- Flood control (429) is retried with `retry_after` (`src/bot/rateLimitRetry.ts`).
- Logs carry event names and counts only.

## B2. Data read and stored

### Telegram events read
- `chat_member` (join and leave, administrator only), `new_chat_members` and `left_chat_member` service messages, `my_chat_member`, `callback_query`, private `message` for commands.
- `getChatMember` for `/pending` administrator checks.

### Linear
None. Doorman does not use Linear. There are no webhooks either (`grep` for `webhook` in `src docs README` returns nothing).

### Postgres schema (`DOOR prisma/schema.prisma`)

| Table | Columns |
|---|---|
| `members` (`:20-36`) | `user_id bigint PK`, `first_name varchar(256)`, `username varchar(64)?`, `joined_at timestamptz`, `welcome_message_id int`, `reminder_due_at timestamptz?`, `reminder_claimed_at timestamptz?`, `reminder_message_id int?`, `done_at timestamptz?`, `left_at timestamptz?`. Index on `reminder_due_at`. |
| `scheduled_deletions` (`:38-45`) | `message_id int PK`, `delete_at timestamptz`. Index on `delete_at`. |

Store semantics (`src/store/prismaStore.ts`):
- `saveJoin` is an upsert that resets done, left, claim and reminder.
- `saveRejoin` clears `left_at` and keeps `done_at`.
- `PENDING` is `done_at null and left_at null`.
- The reminder claim is one conditional update.

**In memory only:** the Wachter farewell timestamp (`welcome.ts:60`) and the per-user locks.

## B3. Config

**Env vars** (`src/config.ts:16-60`, `.env.example`):

| Var | Required | Rule / default |
|---|---|---|
| `BOT_TOKEN` | yes | token pattern |
| `DATABASE_URL` | yes | `postgres(ql)://` |
| `GROUP_CHAT_ID` | yes | negative integer, 5 or more digits |
| `LINK_FORM` | yes | `https://` URL with no spaces, quotes or angle brackets |
| `LINK_NOTION` | yes | same rule |
| `LINK_INFOCOM_TEAM` | yes | same rule |
| `LINK_OPERATIONS_TEAM` | yes | same rule |
| `LINK_INFOCOM_CONTENT` | yes | same rule |
| `LINK_IT_TEAM` | yes | same rule |
| `REMINDER_HOURS` | no | integer 0 to 720, default 0 |
| `WACHTER_USER_ID` | no | numeric Telegram user id |
| `OBSERVER_USER_IDS` | no | comma-separated numeric ids |
| `LOG_LEVEL` | no | default `info` |

There are no JSON config files and no people or team mapping. The only chat id is the one member group; no topics are used.

## B4. Decision-log edge rules (entries 66, 70 to 76, 82, 83, 146)

| # | Rule | State against code |
|---|---|---|
| 66 | Replaces Wachter with the same welcome texts and a Done button instead of `#whois done`; `#whois` length, `#update` and in-Telegram text editing dropped. Wachter sometimes missed members. | Matches `docs/SPEC.md:15-16`. Member-group cutover was pending at log time. |
| 70 | Name `Do'ppi Doorman`, username `@uzsu_doppi_doorman_bot` | `copy.ts:9` |
| 71, 72 | Door-mascot avatar; white UzSU logo SVG | `assets/avatar/`, `assets/logo/` (not used by code) |
| 73 | Reminder after 48 h, one per join; overrules `REMINDER_HOURS=0` | Config only. Reminder variants 2 and 3 hardcode "two days" and "48 hours". |
| 74 | Sarcastic doorman voice, English only; four bilingual steps kept; arrival post on being added; wrong-door line before leaving other groups | `copy.ts`, `joins.ts`, `groupGuard.ts` |
| 75 | Arrival line includes the Wachter jab | Already in `copy.ts:159` despite the log saying not started. |
| 76 | Bot profile about and description in English | Set by hand through the Bot API. Not in the repo. |
| 82 | InfoCom Team link to one chat, InfoCom Content link to another; already posted welcomes edited in place | Links are env-driven now (`config.ts:53-58`). Editing already-posted welcomes was a one-off, not a feature in code. |
| 83 | Done after a reminder leaves one thanks line, not two; overrules "Done then edits both messages" | `welcome.ts:193-204`. The pressed message is edited, the other is deleted. |
| 146 | Welcome bot reads form, Notion and four team-chat links from six required env vars; public source holds placeholders | `config.ts:53-58`, `.env.example:15-21` |

Other log context: 142 (repo made public), 156 is unrelated (legacy Python bot shutdown), 150 says RaisBobo replaces Goose and Doorman.

## B5. Tests that pin behaviour

**`DOOR tests/bot/joins.test.ts`**
- Greets with welcome text, mention and one Done button (25).
- Notifies normally, HTML, no link preview (33).
- `tg://user` mention with no username (42).
- Name escaped in the mention (48).
- Records user id, first name, join time, welcome message id (57).
- Greeted once however the signals arrive (service message only; both orders; at the same moment) (72-93).
- Greets on join-request approval, restricted but inside, and someone let back in (102-114).
- Greets each person of a multi-user service message (120).
- Ignores bots in both signals (142).

**`tests/bot/done.test.ts`**
- Edits the welcome in place to the thanks line, no buttons, posts nothing new (15).
- Records `done_at` (33).
- `tg://user` mention for no-username members (42).
- Refuses anyone else and refuses the group administrator (50, 64).
- A second press toast changes nothing (73).
- Two simultaneous presses count as one Done (87).
- An unknown button gets the out-of-date toast (96).
- Retries the thanks edit at the next press when the first edit failed (103); still counts as done when the welcome cannot be edited (116).
- The thanks line is deleted at 48 h from the press, not the join, and not before (128, 139).
- A failed deletion is logged and not retried (151); a restart still deletes it (164).

**`tests/bot/reminder.test.ts`**
- Off by default and at 0 hours (10, 19).
- Posted once as a reply to the welcome with the same Done button after the configured hours (29).
- Never twice for one join; not twice from two simultaneous sweeps (47, 58).
- Not to someone who pressed Done or left (68, 78).
- Posted after a restart (88).
- Counted from the latest welcome after a leave and rejoin (99).
- Retried after a server error; given up on a permanent refusal; flood control waited out (114, 127, 138).
- Done after a reminder (150-190): pressed on the reminder it becomes the one thanks line and the welcome is deleted; pressed on the welcome it becomes the thanks line and the reminder is deleted; deleted 48 h later; refused to others.

**`tests/bot/leaveRejoin.test.ts`**
- Leave before Done: welcome (and reminder) deleted and `left_at` recorded, by either signal, by removal, handled once (14-75).
- Leave after Done keeps the thanks line until its own deletion time (84).
- Rejoin after Done: one-line welcome back and no full welcome; deleted after 10 minutes; once for two signals; current username (100-146).
- Rejoin before Done: full welcome again, old welcome deleted first, even if already gone; old button becomes out of date; old reminder deleted (156-201).

**`tests/bot/goodbye.test.ts`**
- One goodbye, first name as plain text, deleted 10 minutes later (21).
- Escaped and never a link, even with no username (39).
- Works from the `left_chat_member` service message alone (50).
- `it.each` of 4 variants (58); rotation (72); a failed send is logged and ignored (84).
- No goodbye on admin removal by either signal, or on leaving before Done (97-115).

**`tests/bot/wachter.test.ts`**
- Farewell on admin removal and on self-leave, and never scheduled for deletion.
- From the service message alone.
- One farewell for both signals in either order.
- None for another bot.
- None when `WACHTER_USER_ID` is unset.
- A failed send is logged.

**`tests/bot/arrival.test.ts`**
- Posted once as `member` or `administrator`; again if re-added.
- Nothing on promotion, removal or ordinary member updates.
- A failed send is logged.

**`tests/bot/otherChats.test.ts`**
- Wrong door then leave for groups; basic group as administrator.
- Still leaves when the line cannot be sent.
- A channel gets no message.
- Leaves on messages, joins and button presses there.
- Does not leave twice.
- The member group is never left.

**`tests/bot/pending.test.ts`**
- Oldest-first list with join dates as mentions (16).
- None-pending line; refused to non-admins and non-members; allowed to the owner (45-67).
- Checks the group live every call; refused when Telegram cannot confirm (75, 87).
- Does nothing in the group (95).
- Stays under the message limit and says how many more (104).
- `/start` and `/help` answer with one line, not in the group (123-134).

**`tests/bot/observers.test.ts`**
- Nothing on join or rejoin; no row; no reminder; no leave handling; no deletions.
- A pre-existing row yields no reminder, no leave handling, no `/pending` entry.
- Other members are unaffected.

**`tests/bot/reliability.test.ts`**
- Flood control waited out for sends and edits; an over-long wait passes on and the other signal still greets (10-32).
- A failed welcome leaves no row so a repeated signal greets (47).
- A restart loses nothing (61-76).
- Every message is HTML with previews off (88).
- Logs hold event names and counts, no names, ids or usernames (108).
- A rowless button is ignored; the row is kept after Done so rejoin is recognised (133, 141).

**`tests/bot/variants.test.ts`**
- Opening and closing picked independently; each family uses the injected picker (the fourth reminder variant, the third welcome-back variant); popups and `/start`, `/help` and `/pending` variants.
- The thanks pick appears once, on the pressed reminder, with the welcome gone.

**`tests/unit/`**
- `copy.test.ts`: each welcome step points at its given link in both languages; a link is HTML-escaped.
- `config.test.ts`: required and optional variables, bad links (non-https, quotes, angle brackets, other schemes), `GROUP_CHAT_ID` rules, reminder range 0 to 720, observer list rules, no value echoed.
- `text.test.ts`: `escapeHtml`, `mention`, `visibleLength`.
- `smoke.test.ts`: smoke checks.

**`tests/db/store.test.ts`**
- Round trips (user id above 32 bits); resets on full re-welcome; one-time `markLeft` and `markDone`; `saveRejoin` keeps `done_at`; pending list order.
- Reminders due only for present, undone, unclaimed members; one claimer; release only before a message is stored.
- Scheduled deletions due, oldest first, rescheduled.

---

# Part C. Deploy facts

| | Goose | Doorman |
|---|---|---|
| Process | PM2 `uzsu-task-reminder-bot`, one instance, `dist/main.js`, `node --env-file=.env`, `kill_timeout 10000` (`GOOSE ecosystem.config.cjs:6-19`) | PM2 `uzsu-welcome-bot`, same shape (`DOOR ecosystem.config.cjs:6-19`) |
| Linux user | `taskreminderbot` (`docs/DEPLOY.md:15`) | `welcomebot` (`docs/DEPLOY.md:15`) |
| Host | "the UzSU Hetzner server" (`docs/DEPLOY.md:3`) | same server, SSH alias `verifier-hetzner` (`docs/DEPLOY.md:3,8`) |
| Path | `/home/taskreminderbot/app` (`docs/DEPLOY.md:16,88`) | `/home/welcomebot/app` (`docs/DEPLOY.md:16,79`) |
| Database | role `taskreminderbot`, db `uzsu_task_reminder` (`:37-38`) | role `welcomebot`, db `uzsu_welcome` (`:37-38`) |
| Backups | `scripts/backup.sh`, cron `15 3 * * *` to `~/backups/uzsu_task_reminder-YYYY-MM-DD.sql.gz`, 14 days kept (`:209-215`) | same pattern, `uzsu_welcome-…` (`:173-179`) |
| Release | tagged `git archive`, rsync with `--exclude .env`, `config/people.json`, `config/departments.json`, `node_modules`, `dist`; chown; `npm ci`, `npm run build`, `npx prisma migrate deploy`; `pm2 restart` (`:73-110`) | same, excluding `.env`, `node_modules`, `dist` only (`:66-100`) |
| Smoke | `npm run smoke`, read-only (`:183-205`) | `npm run smoke` (`:151-169`) |
| Telegram transport | long polling, no domain, nginx or inbound port | same |
| Linear transport | GraphQL over HTTPS, polling only, **no webhooks** | not used |

- Both runbooks say to run exactly one instance (two pollers on one token conflict).
- Both say to never set `DEBUG=grammy*` (it would log update payloads).
- The Doorman runbook includes a Wachter cutover section: do not start the bot until Wachter's welcome is off (`DOOR docs/DEPLOY.md:210-220`).
- Decision 146 says the six welcome-link env values were added to the server `.env` but not yet deployed at that time.

**RaisBobo, for comparison** (`RB`):
- PM2 `uzsu-raisbobo`, user `raisbobo`, path `/home/raisbobo/app`, host `verifier-hetzner` (`docs/DEPLOY.md:3,8,17-18`; `ecosystem.config.cjs:7`).
- Runs one instance with `kill_timeout 30000`.
- Uses long polling.
- Linear is read by polling at request time and in jobs. No webhook code exists (`grep webhook src` returns nothing).
- Decision 81 says staged but not started, blocked on Linear identity, group admin status and the Console limit.

---

# Part D. What RaisBobo already has

Source: `RB docs/SPEC.md`, `src/linear/*`, `src/access.ts`, `src/people.ts`, `src/scheduler.ts`, `src/app.ts`, `src/store/*`, `prisma/schema.prisma`, `src/main.ts`, `src/config.ts`, `src/bot/*`, `src/brief/*`.

Scope note: `docs/SPEC.md:11-12` says "The Deadline Goose keeps running unchanged". RaisBobo has no reminder, board, new-task, pause, honk, ping or welcome code. Decision 150(a) says it should replace both bots. Searching `src` for `honk|doorbell|pause|snooze|board|welcome|chat_member|new_chat_members|reminder|pinChat|deleteMessage|webhook|quiet` finds only prose in `copy.ts` and `prompt.ts`, not behaviour (`pause_turn` in `assistant.ts:241` is an unrelated Anthropic stop reason).

RaisBobo facts relevant to porting:
- **People file** (`src/people.ts:13-18,20-43`): `{ name, telegramId (positive int, required), telegramUsername?, linearEmail }`. Telegram id is required, so no username-based linking is needed. Names are normalised and unique.
- **Access** (`src/access.ts`):
  - A person must be in `people.json` and a current member of the Superheroes group (`GROUP_CHAT_ID`), cached 60 s, failing closed (`:7,43-72`).
  - Strangers get silence.
- **Group guard** (`src/bot/groupGuard.ts:11-26`): leaves every chat that is not private and not `GROUP_CHAT_ID`. This one-chat rule would also remove the Doorman's member group.
- **Updates requested** (`src/app.ts:30`): `message`, `callback_query`, `my_chat_member`. No `chat_member`.
- **Buttons today** (`src/bot/callbacks.ts`): only confirmation-card buttons `Do it` and `Cancel` (`src/copy.ts:10-11`), usable by the asker only.
- **Linear access** (`src/linear/http.ts`):
  - Issue fields: `id identifier title url dueDate updatedAt team{id key name} state{id name type position} assignee{id name email}` (`:40-51`).
  - `getIssue` also loads `description trashed archivedAt` and returns null for trashed or archived (`:102-106`).
  - `listIssues` filters by assignee, unassigned, team, `state.type nin [completed, canceled]` and `dueDate lte`, ordered by `updatedAt` (`:115-134`). It has no trashed or archived check and no `state.type in` filter.
  - Writes: `updateIssue` (due date, state, assignee), `addComment`, `createIssue` (`:176-200`).
  - Multi-workspace composite client by email across workspaces (`src/linear/workspaces.ts:36-60`, env `LINEAR_API_KEY_<LABEL>` at `src/config.ts:14-17,79-116`).
- **Jobs** (`src/scheduler.ts:18-38`): `scheduleEvery` with a `runNow` option and an in-flight guard. `JobRun` claim state machine for once-per-slot work (`prisma/schema.prisma:88-95`, `src/store/types.ts:102-117`).
- **Morning brief** (`src/brief/*`): sends once per Berlin day to a single `BRIEF_TELEGRAM_ID` private chat.
  - Hour: `BRIEF_HOUR`, default 8 (`config.ts:156-161`).
  - Tick: every 5 minutes with `runNow` (`schedule.ts:7,33-65`).
  - Content: overdue, due today and stuck over 7 days, at most 8 lines per team (`collect.ts:11-51`, `format.ts:39-46`).
- **Mail summaries** (`src/mail/watch.ts`): twice a day, to readers and to non-confidential group topics. Not relevant to Goose or Doorman, but it shows `message_thread_id` posting to a topic exists (`src/main.ts:125-132`).

## D1. Goose gap table

| Behaviour | Old bot file:line | RaisBobo status | RaisBobo file:line |
|---|---|---|---|
| Daily 09:00 Berlin reminder run with catch-up | `GOOSE src/main.ts:11,45,71`; `reminders.ts:99-115`; `dates.ts:132` | Lacks. Brief is a different single-recipient job. | `RB src/brief/schedule.ts:33-65` |
| Reminder kinds BEFORE (3 days), DUE, OVERDUE (+1 day, once) | `dates.ts:84-96` | Lacks | none |
| Reminder text templates and honk voice | `copy.ts:139-174` | Lacks | none (`copy.ts` has no reminder lines) |
| Dedup claim per (person, issue, kind, due date); release on failed send; 403 not a failure | `reminders.ts:235-264` | Lacks (a `JobRun` claim pattern exists but no per-reminder table) | `prisma/schema.prisma:88-95` |
| Run retry no sooner than 10 min after failures | `reminders.ts:19,105` | Lacks | none |
| Post into department topics with mention, silent | `reminders.ts:251-256` | Lacks. Posting to a topic exists for mail. | `RB src/main.ts:125-132` |
| Department mapping by assignee email, with chat id and topic ids | `config.ts:67-119` | Lacks | none (`people.json` has no department) |
| People mapping: name, username, email | `config.ts:33-63` | Partly: `people.json` has name, telegramId, username, email. No department. | `RB src/people.ts:13-43` |
| Done mute / Stop mute / Done-mute lift rule (decision 69) | `reminders.ts:27-36`; `actions.ts:160,201` | Lacks | none |
| Four-button keyboard and callback prefixes `d: g: z: m:` | `keyboards.ts:5-34` | Lacks | `RB copy.ts:10-11` has only Do it / Cancel |
| Assignee-only press rule, username-then-id linking | `actions.ts:67-83` | Partly: asker-only press with a person-bound card; no unlinked-username path needed because `telegramId` is stored. | `RB src/bot/callbacks.ts:22-30`; `src/people.ts:13-18` |
| Done: move to team's done state, comment, edit, mute | `actions.ts:111-166` | Partly: `set_state` (including `done` and `in_review`) and `add_comment` exist behind a confirmation card, not as one tap. Comment prefix is `RaisBobo, for {name}:`. | `RB tools/definitions.ts:198-243`; `copy.ts:14` |
| Got it (acknowledge, edit, dismiss) | `actions.ts:208-225` | Lacks | none |
| Tomorrow (snooze) and SNOOZE delivery | `actions.ts:228-238`; `reminders.ts:201-217` | Lacks | none |
| Stop for this task | `actions.ts:195-205` | Lacks | none |
| Edit texts after press (done, saw it, snoozed, stopped) | `copy.ts:192-213` | Lacks | none |
| New-task notices with seeding, quiet hours 22:00 to 08:00, claim-then-send | `newTasks.ts:60-183`; `dates.ts:138-145` | Lacks | none |
| Department boards: query, sections, 42-char titles, caps, hash-based edit, pin retry | `boards.ts:79-233`; `copy.ts:253-299` | Lacks. Brief groups by team in a one-off text. | `RB src/brief/format.ts:39-76` |
| Board query uses state types `unstarted`/`started` and excludes trashed/archived | `http.ts:112-123`; `boards.ts:104` | Lacks (lists use `nin closed`, no trash filter) | `RB src/linear/http.ts:115-134` |
| Honk lifecycle: handled +24 h, replaced, closed, shrink lines, gone purge 7 d | `honks.ts:14-209` | Lacks | none |
| Private doorbell ping with "Open in group" URL button, no ping without Telegram id | `pings.ts:38-64`; `copy.ts:187-189` | Lacks. Private messages to a person exist for the brief and mail. | `RB src/main.ts:105-110` |
| Ping deleted on handle, on replace/close, and at end of Berlin day; 48 h limit | `pings.ts:81-126` | Lacks | none |
| `/pause [Nd]`, `/resume`, pause announcement lines, expiry announcement | `memberCommands.ts:89-109`; `pauses.ts:28-65` | Lacks | none |
| `/tasks` (open tasks, soonest first, cap 15) | `memberCommands.ts:112-125`; `copy.ts:116-125` | Partly: `list_issues` tool answers it in natural language, no fixed command or format. | `RB tools/definitions.ts:159-182` |
| `/help` (private and group) and `/start` link flow | `private.ts:31-65`; `copy.ts:24-32,62-107` | Partly: `/start` gives a greeting only. No `/help`. | `RB src/bot/messages.ts:134`; `copy.ts:17-20` |
| `/board` refresh | `groupCommands.ts:93-105` | Lacks | none |
| Group commands deleted at once, answers silent and self-deleting (20 s / 60 s) | `groupCommands.ts:36-75` | Lacks. Group replies stay and are not silent. | `RB src/bot/messages.ts:122-132` |
| Stranger handling: ignored silently in group, `notForYou` line in private | `groupCommands.ts:64-75`; `private.ts:60-75` | Partly: strangers get silence everywhere, no `notForYou` line. | `RB src/access.ts:43-47` |
| Chat restriction: leave every other chat (except the department group) | `groupGuard.ts:11-26` | Has (leaves all but `GROUP_CHAT_ID`) | `RB src/bot/groupGuard.ts:11-26` |
| Command menu sync and profile description sync at startup | `profile.ts:24-48`; `copy.ts:53-58` | Lacks | none |
| Bot needs pin and delete admin rights in the group | `docs/DEPLOY.md:238` | Lacks. No `pinChatMessage` or `deleteMessage` call. | none |
| Linear polling only, no webhooks | `http.ts`; `docs/DEPLOY.md:3,147` | Same: polling only | `RB src/linear/http.ts`; no webhook code |
| Multi-workspace Linear | single key `LINEAR_API_KEY` | Has (extra capability) | `RB src/config.ts:79-116`; `linear/workspaces.ts` |
| Linear rate-limit retry once, 15 s timeout, key never logged | `http.ts:17,204-216` | Not verified for RaisBobo. Its `http.ts` shares the same shape but I did not read its request loop. | `RB src/linear/http.ts` |
| Per-user locks, `scheduleEvery`, graceful shutdown | `keyedLock.ts`; `scheduler.ts`; `main.ts:48-64` | Has | `RB src/scheduler.ts:18-38`; `src/main.ts:198-213` |
| Smoke check | `src/smoke.ts` | Present in the repo; I did not read its checks | `RB src/smoke.ts` |
| Backup script | `scripts/backup.sh` | Lacks in the file list (`RB` has no `scripts/`) | none |

## D2. Doorman gap table

| Behaviour | Old bot file:line | RaisBobo status | RaisBobo file:line |
|---|---|---|---|
| Detect joins via `chat_member` with `new_chat_members` fallback | `joins.ts:37-46` | Lacks. `chat_member` is not requested. | `RB src/app.ts:30` |
| Welcome post with mention, bilingual 4 steps, openings and closings, `✅ Tayyor / Done` button | `welcome.ts:104-106`; `copy.ts:11,36-102` | Lacks | none |
| Welcome links from six env vars | `config.ts:53-58` | Lacks | none |
| Done press: edit welcome to thanks line, mark done, only the new member, 4 thanks variants | `welcome.ts:170-208`; `copy.ts:106-111` | Lacks | none |
| Popups: not-your-button (alert), already-done, out-of-date | `done.ts:11-27`; `copy.ts:136-150` | Partly: card toasts (not yours, expired, handled, stale) exist with different wording. | `RB copy.ts:91-96`; `bot/callbacks.ts` |
| Thanks line deleted 48 h after the press | `welcome.ts:11,202`; `prismaStore.ts:94-105` | Lacks | none |
| One thanks line when Done is pressed on a reminder (decision 83) | `welcome.ts:193-204` | Lacks | none |
| Reminder after `REMINDER_HOURS` (48 in production), reply to welcome with Done, one per join | `welcome.ts:211-232`; `copy.ts:120-125` | Lacks | none |
| Rejoin before Done: full welcome again; old welcome and reminder deleted | `welcome.ts:100-114` | Lacks | none |
| Rejoin after Done: welcome back, deleted after 10 min | `welcome.ts:92-98`; `copy.ts:113-118` | Lacks | none |
| Leave before Done: welcome and reminder deleted | `welcome.ts:129-132` | Lacks | none |
| Voluntary leave after Done: goodbye line, deleted after 10 min | `welcome.ts:134,159-168`; `copy.ts:128-133` | Lacks | none |
| Wachter departure farewell (optional id), 60 s dedupe | `welcome.ts:144-157`; `copy.ts:162` | Lacks | none |
| Arrival post when the bot is added to the member group | `joins.ts:24-35`; `copy.ts:159` | Lacks. `my_chat_member` exists but is only used to leave other chats. | `RB src/bot/groupGuard.ts:17-18` |
| Wrong-door line, then leave other groups | `groupGuard.ts:13-35`; `copy.ts:165` | Partly: leaves other chats but posts nothing. | `RB src/bot/groupGuard.ts:11-26` |
| Member group must stay allowed | `groupGuard.ts:13-16` | Conflict: only `GROUP_CHAT_ID` (Superheroes) is allowed, so the member group would be left. | `RB src/bot/groupGuard.ts:15-16`; `src/config.ts:131-134` |
| `/pending` for current group administrators, live check, oldest first, 3500-char budget | `private.ts:27-68`; `copy.ts:167-180` | Lacks | none |
| `/start` and `/help` one-liner in private | `private.ts:44-46`; `copy.ts:152-156` | Partly: RaisBobo `/start` has its own text, no `/help`. | `RB src/bot/messages.ts:134`; `copy.ts:17-20` |
| Observer ids ignored completely | `welcome.ts:62-71`; `config.ts:38-52` | Lacks | none |
| Members table with welcome, reminder, done and left times | `schema.prisma:20-36` | Lacks | `RB prisma/schema.prisma` has no members table |
| `scheduled_deletions` table with minute sweep | `schema.prisma:38-45`; `main.ts:9,42` | Lacks. Sweep exists for pending actions only. | `RB src/main.ts:27,181`; `src/app.ts:173-183` |
| Normal (non-silent) notifications for welcome and reminder | `welcome.ts:104-106,220-223` | Not applicable yet | none |
| HTML parse mode with previews off | `app.ts:60-69` | Differs: RaisBobo sends plain text with previews off. A port needs HTML for the welcome. | `RB src/copy.ts:3-6`; `bot/messages.ts:129` |
| 429 retry with `retry_after` | `bot/rateLimitRetry.ts` | Has | `RB src/bot/rateLimitRetry.ts`; `app.ts:94-100` |
| Bot needs Delete messages admin right in the member group | `docs/DEPLOY.md:206` | Lacks | none |
| Doorman uses no Linear and no webhooks | n/a | n/a | n/a |
| BotFather profile texts set by hand (decision 76) | not in repo | Lacks | none |

## D3. Cross-cutting facts

- **Decision numbering.** The log's number series is reused: entries 79 to 89 appear twice, once around line 345-440 and once around 389-448. The Goose and Doorman entries are in the first block (59 to 78) and the later block (82 to 84). I treated "entries 59 to 84" as those items plus 49 to 58 for Goose context.
- **Docs vs code discrepancies found**
  - Goose README sample board lines say "no date" and "today" lowercase. Code emits `No date` and `Today` (`GOOSE src/copy.ts:279`).
  - Doorman SPEC says reminder is optional with `REMINDER_HOURS` unset. Production runs 48 (decision 73), and two of the four reminder variants say "two days" and "48 hours" in text.
  - Decision 75 says the Wachter jab was not started. The text is already in `DOOR src/copy.ts:159`.
  - Doorman README line 10 still says "Done then edits both messages". The code deletes the other message and edits one (`welcome.ts:193-204`), matching decision 83.
- **Telegram events used by each bot**
  - Goose: `message`, `callback_query`, `my_chat_member`.
  - Doorman: `message`, `callback_query`, `chat_member`, `my_chat_member`.
  - RaisBobo: `message`, `callback_query`, `my_chat_member`.
- **Linear webhooks vs polling.** All three bots use polling only. Goose polls every 5 minutes (boards, new tasks, honk sweep, ping cleanup) and once a day for reminders. RaisBobo reads at question time and in a daily brief. No repo contains webhook code or a webhook endpoint, and none needs an inbound port.