# Deploying RaisBobo

RaisBobo runs on the UzSU Hetzner server (SSH alias `verifier-hetzner`) under its own Linux user, its own PM2 process and its own PostgreSQL database and role. It shares nothing with the Verify app or the other bots. It replaces the Deadline Goose; stop the Goose before starting RaisBobo's reminders (see "Reminders, notices and boards"). It uses Telegram long polling, so it needs no domain, nginx or inbound port.

Placeholders used below:

- `<tag>`: the release tag, for example `v0.1.0`.
- `<host>`: the SSH destination of the server (`verifier-hetzner`).

Secrets (the bot token, the Anthropic and Linear keys, the database password, the mailbox passwords) exist only in the server-side `.env`. They are never committed, never pasted into chat or tickets, and never passed on a command line.

## 1. One-time host setup

### Linux user

```sh
sudo adduser --disabled-password --gecos "" raisbobo
sudo -u raisbobo mkdir -p /home/raisbobo/app/config
```

Node 22 (22.13 or later) and PM2 must be on the user's `PATH`. On the shared host the system Node is older, so Node 22 lives in `~/.local/node` (official tarball, checksum checked), `~/.profile` puts `~/.local/node/bin` first, the `pm2-raisbobo` systemd unit gets the same `PATH` through a drop-in (`/etc/systemd/system/pm2-raisbobo.service.d/node22.conf`), and the stop-alert cron line calls `~/.local/node/bin/node`:

```sh
sudo -u raisbobo -i sh -c 'node -v && pm2 -v'
```

If PM2 is not installed for this user, install it for the user only (`npm install -g pm2` with a user-level npm prefix), not as root.

### Database and role

Generate the password on the server (hex, so it needs no URL encoding) and keep it only in the `.env` file. Set it with `\password`, which hashes it in the client, so the clear text never reaches the server log or a statement in `~postgres/.psql_history`.

```sh
openssl rand -hex 32          # copy the output into the `\password` prompt below
sudo -u postgres env PSQL_HISTORY=/dev/null psql
```

```sql
CREATE ROLE raisbobo LOGIN;
\password raisbobo
CREATE DATABASE raisbobo OWNER raisbobo;
REVOKE ALL ON DATABASE raisbobo FROM PUBLIC;
\q
```

The role owns its database and nothing else. The database holds chat message text (`chat_messages`, 180 days), the owner's messages to the development session (`dev_messages`, until 30 days after they were read), saved facts and reminder text, and the text of a proposed comment or issue in `pending_actions` until the action resolves (rows older than 48 hours are deleted by the sweep, and a missed sweep can keep them longer), the texts of feedback cases (until 12 months after a case is closed), plus the action log and token usage (both kept 24 months, then deleted by the sweep).

### Anthropic workspace

Use a dedicated Anthropic Console workspace for RaisBobo with a monthly spend limit of USD 200 or lower. USD 200 is the sum of the two pool maxima the bot accepts (`MONTHLY_BUDGET_USD` at most 150 plus `MEMBER_MONTHLY_BUDGET_USD` at most 50), so the provider limit is the backstop behind the pools, never above them. The bot makes a call for a pool only when the call's maximum possible cost, together with the cost reserved for calls in flight, the usage not yet stored and the stored cost of the Berlin calendar month, fits under that pool's budget. Create the API key in that workspace.

### Linear user

Create a dedicated Linear user for RaisBobo (for example `raisbobo@<domain>`), with access to the teams it should manage, and create a personal API key for it. Every change made through RaisBobo appears in Linear as this user, every change leaves a comment such as `Log: <Name> asked to update deadline from X to Y. Done.`, and a comment written on someone's behalf starts with `RaisBobo, for <Name>:`. With more than one Linear workspace, create the user and its key once per workspace: RaisBobo matches people across workspaces by email, so the same person needs the same email in each.

### Notion integration

There is one integration per Notion workspace, UzSU Germany and UzSU UK. An
integration belongs to the workspace it is created in, so the UK integration
is created in UzSU UK's Notion workspace, not in the Germany one. In each
workspace create an internal integration at `https://www.notion.so/my-integrations`
with the Read content, Update content and Insert content capabilities and no access to comments or users. To enable them on an existing integration, open it at `https://www.notion.so/my-integrations`, go to Capabilities (Configuration), tick Read content, Update content and Insert content, and save; do this in each workspace (UzSU Germany and UzSU UK) for its own integration. Without Update and Insert content the editing cards fail with a Notion refusal and the bot's reads keep working. In Notion open that
country's UzSU page, use the page menu under "Connections" and add the
integration: it then reads that page and every page below it, and nothing else.
Copy the Germany integration token into `NOTION_TOKEN_DE` and the UK one into
`NOTION_TOKEN_UK`. Either may be left unset: the bot then reads the other
workspace only. The legacy `NOTION_TOKEN` still works and means Germany;
setting it together with `NOTION_TOKEN_DE` stops the start.

Go-live: the UK connection is created in UzSU UK's own Notion workspace by someone who can add integrations there, and the UK pages are shared with it as described above; a connection created in the Germany workspace cannot see them. Run the smoke check after setting `NOTION_TOKEN_UK`: it reports the page count and the Notion workspace name of each token separately, and fails the UK line when both tokens read the same workspace. The bot reads (search and block
contents) and, only after an exec confirms a card, creates pages, appends text and changes properties of indexed pages with the token of that page's workspace. To rotate the token, replace the value,
`pm2 restart uzsu-raisbobo` and run the smoke check.

Rollback: once UK rows exist in `knowledge_pages`, a rollback to a build older
than the two-workspace sync must run with `NOTION_TOKEN_UK` unset and Notion
disabled (no `NOTION_TOKEN*` variable set) until the UK rows are cleaned,
because the older sync deletes rows by id without a workspace filter.

### Environment file

```sh
sudo -u raisbobo -i
cd ~/app
cp .env.example .env          # after the first release is unpacked (step 2)
chmod 600 .env
```

Set in `.env`:

- `BOT_TOKEN`: the token from BotFather (section 5).
- `ANTHROPIC_API_KEY`: the key of the RaisBobo workspace.
- `LINEAR_API_KEY`: the key of the RaisBobo Linear user in a single workspace (label `MAIN`), or `LINEAR_API_KEY_<LABEL>` per workspace, with LABEL 1 to 20 characters of `A-Z`, `0-9` and `_`. At least one key is required; `LINEAR_API_KEY` and `LINEAR_API_KEY_MAIN` together stop the start.
- `DATABASE_URL`: `postgresql://raisbobo:<generated password>@127.0.0.1:5432/raisbobo?schema=public`
- `GROUP_CHAT_ID`: the chat id of the Superheroes group (section 5).
- `MONTHLY_BUDGET_USD`: the exec pool in USD a month (exec answers, the morning brief, mail summaries and every other model call), optional, default `70`. A host that sets `32` or `50` from an earlier release keeps that value until it is changed: set the wanted value on such hosts when upgrading. The most is `150` (`70` before the release with D-090): raise the Anthropic workspace limit first, set a value above 70 only once that release runs, and set `70` or less before a rollback past it, or the older build refuses to start.
- `MEMBER_MONTHLY_BUDGET_USD`: the member pool in USD a month (member answers only), optional, default `50`.
- `WEB_SEARCH_DAILY_PER_USER`: web searches one Telegram user may make per Berlin day, optional, default `50`, at most `1000`; `0` turns web search off. Each search costs USD 0.01 and counts against the pool of the asker. Migration `20261218110000_web_search_daily_usage` adds the counter table.
- `ELEVENLABS_API_KEY`: optional, the ElevenLabs key for voice messages (Scribe speech to text, about USD 0.20 per hour of audio plus USD 0.05 per hour for the name keyterms, counted against the pool of the sender). Unset: RaisBobo replies that he cannot listen to voice messages yet and downloads nothing. With `SPEECH_ENGINE=tinyasr` it is used only for a recording in another language than Uzbek, Russian, German and English, one whose decoded sound runs over two minutes (the server needs 38 s for 120 s of speech and stops at 60 s, so it is handed over once decoded without being tried), or one TinyASR fails to read; without it another language and a failed recording are not heard, and long recordings are still tried.
- `SPEECH_ENGINE`: optional, `elevenlabs` (default) or `tinyasr`, speech to text on this server without any cost or outside service for Uzbek, Russian, German and English, up to two minutes when `ELEVENLABS_API_KEY` is set; keep the key set so that other languages keep working and longer recordings are heard. Before setting `tinyasr`: install `ffmpeg` (`apt install ffmpeg`), then as the user of the bot, in the release folder after `npm ci`, run `node --experimental-strip-types --env-file=.env scripts/fetch-speech.ts` (about 106 MB, checked by SHA-256; a second run does nothing), build and restart. It needs up to 400 MB of free memory while it reads. Run the script again after a release that changes `src/speech/files.json`. Back to ElevenLabs: unset it and restart.
- `SPEECH_DIR`: optional, the folder of those files, outside the release; default `~/.raisbobo/speech`.
- `MODEL_DEFAULT`, `MODEL_STRONG`: optional, defaults `claude-haiku-5-5` and `claude-sonnet-5-6`. Only ids of the price table in `src/model/cost.ts` are accepted; another id stops the start, because its cost could not be counted.
- `LOG_LEVEL`: `info`.
- `BRIEF_TELEGRAM_ID`: fallback only, for a server without `config/access.json`: the Telegram user id that receives the morning brief and may ask for it with `/brief`. Optional; unset turns the brief off. With `config/access.json` present the start is refused while this is set: remove it and list the recipients in the register's `brief` field (section "Access register").
- `BRIEF_HOUR`: optional, the Berlin hour (0 to 23) at or after which the brief goes out to whoever set no days and time of their own; default `8`.
- `NOTION_TOKEN_DE`: optional, the token of the read-only Notion integration of the UzSU Germany workspace (section "Notion integration"). `NOTION_TOKEN` is the legacy name of the same variable and cannot be set together with it.
- `NOTION_TOKEN_UK`: optional, the token of the read-only Notion integration of the UzSU UK workspace, created in UzSU UK's own Notion workspace. With neither token set, the two-hourly sync and the two knowledge tools are off; with one, only that workspace is read.
- `MAIL_PASSWORD_<LABEL>`: one per mailbox, named by that mailbox's `passwordEnv` field in `config/mailboxes.json` (section "Mailboxes"). Required whenever the mailbox map exists; never commit a value.
- `MAIL_WATCH_HOURS`: optional, comma-separated Berlin hours (0 to 23) at which the mail summary runs, at most four; default `7,18`.
- `GITHUB_TOKEN` and `GITHUB_REPOS`: optional and both or neither. The token is a personal access token with read access; `GITHUB_REPOS` is a comma-separated `owner/repo` list, at most 20.
- `CODE_REPOS` and `CODE_TOKEN_<OWNER>`: optional, they turn on the code questions (`ask_code`, SPEC.md "Code questions"). `CODE_REPOS` is a comma-separated `owner/repo` list, at most 20 (never the infrastructure repository). Each repo owner needs one fine-grained token with read-only access to those repositories (Contents and Metadata), in `CODE_TOKEN_<OWNER in upper snake case>`, for example `CODE_TOKEN_UZBEKISTANSTUDENTSUNION` and `CODE_TOKEN_ABRORKHON02`; a listed repo whose owner has no token stops the start. Never commit a value.
- `ASK_LEFT`: optional. `on`, then a restart, has Rais ask whoever is above, when somebody with a position leaves a group, whether they have left UzSU; unset or `off` asks nobody, and any other value stops the start. Leave it off until leaving was tried on the test account.
- `HEALTH_URLS`: optional, comma-separated `https://` endpoints, at most 10.
- `ALERT_TELEGRAM_ID`: optional, the Telegram user id that receives the stop alert (section 3, "Stop alert"); default is the `owner` of `config/access.json`.
- `HEARTBEAT_FILE`: optional, the file the bot touches every minute; default `~/.raisbobo/heartbeat`, outside the app folder so the release `rsync --delete` leaves it alone. The stop alert reads the same variable.
- `HEALTH_ALERT_STATE_FILE`: optional, where the stop alert keeps its last state; default `~/.raisbobo/health-alert-state`. Both folders are created on first write.
- `HEALTH_FILES`: optional, comma-separated `<absolute path>@<max age in hours>` entries, at most 10 (for example `/var/backups/uzsu-postgres@26`).

Leave `DEBUG` unset: the bot refuses to start when it is set, because the debug output of grammY and Prisma prints update payloads and query arguments, which contain identities and message text.

### People and fact sheet

`config/people.json` lists who may talk to RaisBobo; `config/knowledge.md` is an optional short UzSU fact sheet appended to the system prompt. `config/knowledge.members.md` is the optional fact sheet of the member tier (at most 20,000 characters); members never see `config/knowledge.md`. All three are server-only: they are gitignored, excluded from the release `rsync`, and edited in place on the server. The committed `config/people.example.json` and `config/knowledge.example.md` show the format.

```sh
sudo -u raisbobo -i
cd ~/app
cp config/people.example.json config/people.json
chmod 600 config/people.json
# edit: one entry per person, with name, telegramId (number), optional telegramUsername, linearEmail
```

Without `config/access.json` a person is allowed only while they are also a member of the Superheroes group; with it, the register decides (next section). Restart the bot after editing either file (`pm2 restart uzsu-raisbobo`); a broken `people.json` stops the start with a message that names the rule, never a value.

### Access register

`config/access.json` decides who RaisBobo serves: the executives, the groups by country and kind, the brief recipients, the mailbox readers, the application alert copy target, the owner of `/access` and the limits of the member tier. It is server-only: gitignored, excluded from the release `rsync`, edited in place. The committed `config/access.example.json` shows the format; every id in it is a placeholder.

```sh
sudo -u raisbobo -i
cd ~/app
cp config/access.example.json config/access.json
chmod 600 config/access.json
# edit: real chat ids and Telegram ids
```

Fields:

- `groups`: every UzSU chat RaisBobo works in, each `{ key, chatId, country, kind }` with `country` `DE` or `UK` and `kind` `exec` or `members`. Each group may also carry `branch` (`DE`, `UK` or `Global`) and `team` (`leadership`, `operations`, `infocom`, `finance-coop`, `it`, `strategy` or `other`) for chat summaries; set both or neither. `GROUP_CHAT_ID` (Superheroes) must be listed as a `DE` `exec` group. Mail topics, reminders and boards still post only to `GROUP_CHAT_ID`; other exec groups only widen who may talk to RaisBobo.
- `leaders`: optional list of `{ telegramId, country }`, the top leadership of Germany (`DE`) and the UK (`UK`), each an exec and named once. It decides who may delete tasks and act on the people of a whole country in Linear. Without the list only the `owner` may. Added after the release that knows the field, since an older one refuses an unknown key.
- `globalRoles`: optional list of `{ telegramId, level, team }`, with `telegramId` required (a Telegram id, matched by id only), `level` `chairperson` or `executive` and one of the team values above. The branch is always `Global`. A listed person may summarise the chats their global role covers: a chairperson every chat, tagged or not, a global team executive that team in every branch.
- `exec`: Telegram ids of the executives; each must be in `config/people.json`.
- `brief`: Telegram ids that receive the morning brief; each must be an exec.
- `mail`: `{ "<LABEL>": [telegramIds] }`, the readers of each mailbox; each must be an exec.
- `alerts`: `{ chatKey, topicId }`, an exec group by key and an optional topic (greater than 1) that gets a copy of each new application alert.
- `owner`: the Telegram id that may run `/access` in private chat; must be an exec.
- `members`: `{ dailyRequests, maxAnswerTokens }`, defaults 200 (1 to 200) and 600 (100 to 600). Members are everyone in a configured group who is not an exec; they get short Haiku answers from `config/knowledge.members.md` and the Notion pages published to the web.

An invalid file stops the start with one message that names every field and rule that failed, never a value. Startup logs `access_register_on` (or `access_register_off` when the file is absent, which keeps the behaviour from before the register: `people.json` plus the Superheroes group, the member tier off).

Telegram setup for the register: the bot must be an administrator in every configured group, because the membership checks (`getChatMember`) run against each of them and Telegram guarantees `getChatMember` answers about other people only to administrators. It has real rights only in the Superheroes group (pin and delete messages, see the group section); in every other configured group, the group of the alert copy topic included, turn every right off. The one exception is the members chat shared with the door (see the door section), where only "Delete messages" stays on. After adding the bot to a members group, send a test message from a known member and from a stranger and confirm the member is answered and the stranger is not: in the group the stranger gets nothing, and in a private chat at most the fixed greeting with the "Join UzSU" button, never an answer. A lookup that fails denies, so an unanswerable group shows up as silence for its members. A group that is not listed makes the bot leave.

- `memory`: `{ "exclude": [chatIds] }`, optional, default nothing excluded. A chat listed here is never stored and never recalled, and has no conversation window: the bot answers there without earlier context. Every id is a whole number, no duplicates; a private chat is excluded by the person's Telegram id. Existing rows of a chat added later stay until the 180-day purge or until forgotten; delete them by hand in `chat_messages` if they must go at once. Restart the bot after changing it.

Chat summaries (`summarize_chat`) read the newest 200 stored messages (at most 60,000 characters), or those of the asked days, and the saved facts of another group chat; a group needs both `branch` and `team` to be summarised by anyone other than the Global Chairperson, who may summarise every chat, tagged or not. The access rule reads the Structure roles stored for the asker's register entry and the register's `globalRoles` at request time, plus a live Telegram membership check of the target chat; changing a role or membership takes effect on the next request. Askers may name the chat by its key, by its branch and team (for example `DE InfoCom`), or by its stored title; chats they may not summarise are never named or listed. Emails are removed from the material and the summary. A summary asked in a third group is sent to the asker privately, never posted in that group, and exec-only rows and facts are included only in a private delivery to an exec.

Upgrade from `people.json` plus `BRIEF_TELEGRAM_ID` plus mailbox readers:

1. Copy the example and fill `groups` (at least Superheroes with `GROUP_CHAT_ID`), `exec` (everyone who is in `people.json` today and should stay an exec), `owner` and `members`.
2. Move the brief: put the id from `BRIEF_TELEGRAM_ID` into `brief`, then delete the `BRIEF_TELEGRAM_ID` line from `.env`. The start is refused while both exist.
3. Move the readers: for each mailbox in `config/mailboxes.json`, copy its `readers` into `mail` under the same label and delete `readers` from the mailbox entry (`config/mailboxes.example.json` shows the register format, without `readers`; `config/mailboxes.fallback.example.json` shows the format without the register, with `readers`). A mailbox that keeps `readers`, a mailbox missing from `mail` and a label in `mail` that names no mailbox each stop the start.
4. Application alert team leads in `config/application-routes.json` must all be execs in the register.
5. Optional: write `config/knowledge.members.md`, the fact sheet of the member tier (at most 20,000 characters; the exec sheet `config/knowledge.md` is never shown to members). Without it members are answered from the Notion pages published to the web only.
6. Set the Anthropic workspace spend limit to USD 200 or lower, the backstop behind the two pools.
7. Check the limits before the start: `MONTHLY_BUDGET_USD` at most 150, `MEMBER_MONTHLY_BUDGET_USD` at most 50, and in the register `dailyRequests` 1 to 200 and `maxAnswerTokens` 100 to 600. A value above its maximum stops the start.
8. Deploy the release (section 2). Run `npx prisma migrate deploy` before the start: migration `20261215140000_knowledge_page_public` adds `public_url`, a nullable link, to `knowledge_pages`. Members see nothing until the next sync reads it; the next sync (every two Berlin hours) does.
9. Restart, check the log for `access_register_on`, run `/access` as the owner in private chat and run the smoke check.

To go back, delete `config/access.json`, restore `BRIEF_TELEGRAM_ID` and the mailbox `readers`, and restart.

### Reminders, notices and boards (the Deadline Goose takeover)

RaisBobo takes over the Deadline Goose: the daily deadline reminders, the new-task notices and the department boards. Each person gets one private message a day, and each task of a configured board is posted in the group of that board. `REMINDERS_MODE` in `.env` switches them:

- `off`, or unset: nothing is read and nothing is sent.
- `owner`: only the `owner` of `config/access.json`, only in private. The start is refused without an `owner`.
- `all`: everyone in the people register with a Telegram id and a Linear account.

The boards, the group commands and the posts in the topics exist only in `all` mode with `config/departments.json`. That file is server-only: gitignored, excluded from the release `rsync`, and edited in place. The committed `config/departments.example.json` shows the format.

```sh
sudo -u raisbobo -i
cd ~/app
cp config/departments.example.json config/departments.json
chmod 600 config/departments.json
# edit: every chatId, topicId, board and email
```

The form for several groups, with invented ids:

```json
{
  "groups": [
    {
      "chatId": -1001111111111,
      "boards": [{ "workspace": "DE_IT", "team": "UZSP" }],
      "departments": [
        { "key": "de_operations", "name": "Operations", "emoji": "🛠", "topicId": 11, "members": ["amina@example.org"] }
      ],
      "leadershipFor": ["lead.de@example.org"]
    },
    {
      "chatId": -1002222222222,
      "boards": [{ "workspace": "UK_EXEC", "team": "UZC" }],
      "departments": [
        { "key": "uk_operations", "name": "Operations", "emoji": "🛠", "topicId": 21, "members": ["bek@example.org"] }
      ]
    }
  ],
  "leadership": {
    "DE": { "chatId": -1003333333333 },
    "UK": { "chatId": -1004444444444, "topicId": 31 }
  }
}
```

- `boards` names the Linear boards of the group: the workspace label as configured for Linear and the team key. The label starts with `DE_` or `UK_` where the leadership rule applies. A group with an unknown workspace gets nothing and the start logs `group_posts_off`.
- Each department has `key` (2 to 32 lower-case characters, unique in the file), `name`, `emoji`, `topicId` (the forum topic, unique in its group) and `members`, the Linear emails of its people. Within a group a person is in one place only, a department or `leadershipFor`.
- `leadershipFor` lists the people whose tasks from these boards go to the leadership group of the country. A task with the label `leadership` goes there too.
- `leadership` has one entry per country, `topicId` only for a group with topics. A leadership chat must not be one of the `groups`.
- Every `chatId`, those of the leadership groups included, must be a group of kind `exec` in `config/access.json`. The start refuses the file otherwise.
- A group with one `topic` in place of `departments` stops the start: department groups are not supported yet.
- The form for one group (`chatId`, `workspace`, `departments`) keeps working. Its `chatId` must equal `GROUP_CHAT_ID`. It has no leadership group, so a task with the label `leadership` is shown in no group.
- New-task notices go only to people listed in `config/people.json`; reminders, the buttons, `/pause` and `/resume` use the people register, with that file as the addition for people the register does not hold.
- Optional variables in `.env`: `DONE_STATE_NAME` (default `In Review`: the Linear state that the Done button moves a task to, matched by name ignoring case, and the board's "In review" section) and `REMINDER_HOUR` (Berlin hour of the daily run, 0 to 19, default 9).
- Linear is read as the union of every configured workspace, by each person's Linear email. Each Linear key must belong to a user with edit-issue and comment rights in every team that gets reminders. Done uses the state of the issue's own team, so every team needs a state named like `DONE_STATE_NAME`, otherwise the press answers with an alert and changes nothing.
- Rights of the bot in every group of the file: administrator with **pin messages**, **manage topics** and **delete messages** (the pin of the boards, posting in closed topics, the deletion of handled, replaced, moved and closed messages, the removal of commands and of short answers). Without the pin right every board poll retries the pin and logs it; without the delete right Telegram refuses and the messages are cut to one line instead.
- With the access register, the private message goes to anyone who may use RaisBobo right now. The posts and the new-task notices in groups go only to execs, in groups of kind `exec`.
- A person presses Start in a private chat with the bot once. Until then Telegram refuses private messages (403) and only the posts in the groups reach them; a task without a post counts them as `unreached`.

**Check the file before a start.** As `raisbobo` in `~/app`, after the build of the release, run the loader the bot starts with. It prints the chats that may show tasks, or the rule that the file breaks:

```sh
node --env-file=.env -e '
const { parseEnv } = require("./dist/config");
const { loadRuntimeConfig } = require("./dist/runtimeConfig");
const { loadDepartments, taskChats } = require("./dist/reminders/departments");
const env = parseEnv(process.env);
const { register } = loadRuntimeConfig(env, process.env);
const file = loadDepartments(env.GROUP_CHAT_ID, register.groups.filter((group) => group.kind === "exec").map((group) => group.chatId));
console.log(file ? "valid, chats: " + taskChats(file).join(" ") : "no config/departments.json");
'
```

**Teams by position.** Who stands in which department comes from the confirmed positions (SPEC, "People and departments"); the `members` and `leadershipFor` lists stay the fallback, so keep them filled. From then on a change of team is a confirmed position in Rais, not an edit of the lists: for somebody with a position in that country an edit of `members` moves them only in the cases SPEC names. Before the first start of the release that brings this, run as `raisbobo` in `~/app`:

```sh
npm run teams:dry-run
```

It builds first, so it writes `dist/`. It reads the database and the users of Linear, writes nothing and prints counts only, each person once a country: `same place`, `moved`, `placed anew`, `without a place`. It counts the positions as the next start leaves them. `moved` is 0 before the first filling; later it counts those whose position says another place than the lists. `without a place` counts holders of a position whom no group shows: nothing lists them and no Linear account or department fits, or their position ended. Read a number that nobody expects before the start.

**Back to the member lists.** Release the build before this one; the change has no migration and writes no data. That build places everybody by `departments.json` alone, so somebody who moved or left by a position shows where the lists still name them: correct the lists first.

**The owner's trial morning.** Set `REMINDERS_MODE=owner` in `.env` and restart RaisBobo before the reminder hour. The Goose keeps running for everybody else; the owner hears from both, and in this mode gets the reminder besides the morning brief. Nothing is posted in the group. When the start falls after the reminder hour, the first message comes the next morning. Check after the hour: the private message, its buttons (`Go through them` on a message with several tasks) and the `reminder_run` log line (`sent` 1, `failures` 0).

**The switch to everybody, in this order, never both at once.** Stop the Goose the same morning as RaisBobo starts in `all` mode, before 09:00 Berlin time (or before `REMINDER_HOUR` when it is set otherwise), so that the Goose has not sent that day's reminders and RaisBobo does.

1. Release RaisBobo (section 2) with its migrations first. Then copy `config/departments.json` to RaisBobo, with every chat, board and topic set, and make RaisBobo an administrator of each group with the rights above. The release comes before the file because an older build posts in the group whenever the file exists.
2. Stop the Goose: `pm2 stop uzsu-task-reminder-bot` as `taskreminderbot`, then `pm2 save` so a server restart does not bring it back. Confirm with `pm2 list` that it is stopped.
3. Set `REMINDERS_MODE=all` in `.env` and restart RaisBobo (section 3). Its first poll records every person's current tasks silently (seeding), so nobody gets a flood of "new task" notices, and posts and pins the boards.
4. After the reminder hour read the `reminder_run` log line: `sent` and `posted` are the messages, `unreached` got nothing, `briefed` had their tasks in the morning brief, `failures` is 0 or falls to 0 in a run ten minutes later. From the next morning the owner's brief names those not reached in the last run (`Could not reach: ...`). Brief recipients get one message in the morning, not two: the brief, or the reminder when the brief failed or is off. Who set the brief later than the reminder, or not on that weekday, gets the reminder at its own hour and still gets a later brief.
5. Check one board and one button press with the people concerned. The Goose's old boards and messages stay in the topics; delete them by hand once.

When the first start in `all` mode falls after the reminder hour, RaisBobo marks the day as done and begins the next morning, so nobody hears twice. This protection works once per mode: on a later switch back to `all` after the hour, the day's reminders go out at once unless that day's run has already finished.

The Goose's state is not imported: its sent reminders, mutes and snoozes stay in its own database (`uzsu_task_reminder`), which RaisBobo never reads. A task that someone had stopped or marked done in the Goose is reminded again under RaisBobo; tell the people concerned.

**A release that brings the form for several groups, over a running build with the form for one group.** In this order:

1. Stop the old build. It refuses to start with the new file.
2. Put the new `config/departments.json` in place and check it with the command above. Keep the existing `key` of every department of the Superheroes group: a board is stored under its key, so with a new key the old pinned board stays in the topic with its titles. When a key has to change, delete the old pinned board by hand.
3. Start the new build. Started with the old file, it would post the due tasks of every board of the workspace in the Superheroes group.

**The way back from several groups.** Put the form for one group back into `config/departments.json`, or remove the file, and restart RaisBobo. The posts and pinned boards in groups that left the file stay there; delete them by hand. A build that does not know the form for several groups refuses to start with such a file.

**The way back.** Before any rollback of the code to an older build, remove `config/departments.json` (move it out of `config/`), because an older build posts in the group whenever the file exists. After a new release, the file is put back second. The older build answers a press on a button under a post of the newer build that the button is out of date. To stop the reminders, set `REMINDERS_MODE=off`, restart RaisBobo and confirm the log line `reminders_off`; the morning brief keeps running. Then start the Goose: `pm2 start uzsu-task-reminder-bot` and `pm2 save` as `taskreminderbot`. If RaisBobo has already sent that day's reminders, start the Goose the next morning before the reminder hour, because its start may send the day's reminders again. RaisBobo's reminder tables can stay, and the rest of RaisBobo keeps running. Going back from `all` to `owner` works the same way, with the Goose started again for everybody else.

### Mailboxes

Mail is read-only and off until `config/mailboxes.json` exists. The file is server-only: gitignored, excluded from the release `rsync`, and edited in place. Two committed files show the format: `config/mailboxes.example.json` for a server with `config/access.json` (no `readers`; the readers come from the register) and `config/mailboxes.fallback.example.json` for a server without it (`readers` on every mailbox).

```sh
sudo -u raisbobo -i
cd ~/app
cp config/mailboxes.example.json config/mailboxes.json   # or config/mailboxes.fallback.example.json without the register
chmod 600 config/mailboxes.json
# edit: one entry per mailbox
```

Each entry names:

- `label`: 1 to 20 characters of `A-Z`, `0-9` and `_`, unique across the file.
- `address`: the mailbox address.
- `imap`: `host`, `port` (usually 993), `user` (usually the full address) and `passwordEnv`, the name of the `.env` variable holding the password (`MAIL_PASSWORD_<LABEL>`). The connection always uses TLS.
- `readers`: Telegram ids of the people who may read this mailbox; each must also be in `config/people.json`. Set only without `config/access.json` (the fallback example); with the register the readers come from its `mail` field and this key is refused.
- `confidential`: `true` keeps the mailbox out of the Superheroes digest topic (it does not limit `alerts`); default `true`, so a mailbox is private unless the file says otherwise.
- `groupTopicId`: optional forum topic (greater than 1; topic 1 is General) of the Superheroes group that also receives the summary of a mailbox marked `"confidential": false`. Not allowed on a confidential mailbox.

Set each password in `.env` under the name its `passwordEnv` gives, for example `MAIL_PASSWORD_IT`. Use the mailbox's own IMAP credentials; the bot opens `INBOX` read-only and has no code path that stores, flags, moves, copies, deletes or appends a message. Restart the bot after editing either file (`pm2 restart uzsu-raisbobo`). A malformed map, a reader missing from `people.json` (or, with the register, not an exec) or an unset password variable stops the start with the mailbox label and the rule, never a value.

With mail configured, the bot reads each mailbox twice a day (`MAIL_WATCH_HOURS`, default 07:00 and 18:00 Berlin), summarises new mail privately to the readers, posts a non-confidential mailbox's summary to its group topic, and adds a MAIL section to the morning brief for the mailboxes the access rule returns for each brief recipient. A mailbox with no eligible reader and no group topic is skipped: envelopes are listed and the cursor moves, but no body is fetched and no model call is made. First run after a new mailbox is added reads the last 24 hours.

- `alerts`: optional `{ "chatId": -100..., "topicId": n }`. A mailbox with `alerts` is read every 15 minutes and posts its important mail (applications in full, other mail as a masked summary, spam dropped) to that chat and topic; it gets no digest. The first run of an alerts mailbox only baselines the cursor and posts nothing. Alerts on a confidential mailbox are allowed and deliberate: `confidential` blocks only the Superheroes digest topic. Each mailbox and 15-minute slot is claimed in the `job_runs` table (`mail-alerts:<LABEL>:<slot>`), one small row per slot, so two overlapping processes never post the same mail.

### Application alerts

Alerts about new team applications are off until both `VERIFY_DATABASE_URL` and `config/application-routes.json` exist. The file is server-only: gitignored, excluded from the release `rsync`, and edited in place. The committed `config/application-routes.example.json` shows the format.

```sh
sudo -u raisbobo -i
cd ~/app
cp config/application-routes.example.json config/application-routes.json
chmod 600 config/application-routes.json
# edit: one entry per branch and team
```

Each entry names `branch` (`germany` or `uk`), `team` (`leadership`, `operations`, `infocom`, `finance_cooperation` or `it`) and `telegramIds`, the people who are alerted. Each id must be in `config/people.json`, and a branch and team may appear once. A branch and team with no entry gets no alert.

The bot reads the Verify database through a read-only role limited to the columns it uses. On the Verify database host, as a superuser:

```sql
CREATE ROLE raisbobo_reader LOGIN PASSWORD '<set on server>';
GRANT CONNECT ON DATABASE <verify db> TO raisbobo_reader;
GRANT USAGE ON SCHEMA public TO raisbobo_reader;
GRANT SELECT (id, reference, branch, team, position, city, "fullName", "hoursPerWeek", "createdAt") ON "ApplicationSubmission" TO raisbobo_reader;
```

The role has no access to the contact, motivation, portfolio or CV columns. Then set, in `.env`:

```sh
VERIFY_DATABASE_URL=postgresql://raisbobo_reader:<password>@127.0.0.1:5432/<verify db>?schema=public
VERIFY_ADMIN_BASE_URL=https://verify.studentsunion.uz
APPLICATION_BASELINE_LIMIT=1000
```

`VERIFY_ADMIN_BASE_URL` is optional and must be an https URL without credentials, query or fragment; with it, each alert ends with `<base>/applications`, the admin applications list, where the reference can be searched. Delivery state lives in the bot's own table `application_alert_deliveries` (created by `prisma migrate deploy`): a failed send is retried with backoff for about 8 hours, then logged as `application_alert_gave_up` and left as `failed_permanent`. Restart the bot (`pm2 restart uzsu-raisbobo`). The start is one read of the Verify database plus one transaction in the bot's database that stores the cursor and records the applications read (the newest one and those up to 10 minutes before it, for routed recipients) as already sent; alerts begin with applications that commit after that read. A failed start leaves nothing behind and is retried on the next tick. Afterwards each tick alerts every routed recipient that has no delivery row yet for an application in the scan range (the applications after the cursor and those up to 10 minutes before it), so a recipient routed later is alerted once for applications still in that range, and never for older ones. A start that would suppress more than `APPLICATION_BASELINE_LIMIT` applications (optional, a whole number from 1 to 100000, default 1000) is refused: nothing is written or sent and `application_alert_baseline_too_large` is logged on every tick. Raise `APPLICATION_BASELINE_LIMIT` above the number of applications in the Verify table window and restart; the start then goes through the same single transaction. There is no manual SQL start: it would skip the suppression rows and replay old alerts. The scan after the start reads at most 1000 older rows of the lookback window per tick, so a recipient routed later can be missed for a pair when more than 1000 older applications sit in the window while fresher ones advance the cursor; the same cap can delay or hide a late-committing (backdated) application when more than 1000 earlier rows sit in the lookback window. A malformed routes file or a recipient missing from `people.json` stops the start with the entry index and the rule, never a value.

### Feedback

Feedback is on while `config/feedback.json` exists (server-only, mode 600; `config/feedback.example.json` shows the format, SPEC "Feedback" the rules). Move the file out of `config/` and restart before going back to a version without the feedback pages of the Mini App (D-111): there `/feedback` and access keys typed in the Mini App reach the model and chat memory.

### Stickers

Rais sends stickers only while `config/stickers.json` names them (server-only, gitignored; `config/stickers.example.json` shows the format, SPEC "Stickers" the rules). The pack is made or updated from a folder of `.webm` files (at least 30 pictures a second, the script refuses less) with `node --env-file=.env scripts/sticker-pack.ts <folder> --pack <name> --title <title> --owner <Telegram user id> --apply`, which prints the contents of the file; without `--apply` it only lists what it would send. A wrong file stops the start with the name of the field.

### Google Calendar connection

Rais owns every calendar event: one UzSU Google account creates the meetings and sends the invitations. Members connect nothing. The account is connected once, by one admin, with `/calendar connect` in a private chat with the bot.

The calendar is off until all five settings are present: `RAIS_HTTP_PORT` (default 3390; `0` turns it off), `CALENDAR_TOKEN_KEY`, `CALENDAR_ADMIN_TELEGRAM_ID` (the Telegram user id of the admin, the only person `/calendar` answers; for everyone else and in groups the command is an ordinary message), `CALENDAR_ACCOUNT_EMAIL` (the Rais Google account, the only one the sign-in accepts; a grant from any other account is revoked and not stored) and the OAuth client file `GOOGLE_OAUTH_CLIENT_FILE` (default `config/google-oauth.json`). A missing setting logs `calendar_off` with the reason and `/calendar` is not installed; a malformed value stops the start with the variable name, never the value. With the calendar on, the bot serves `/`, `/privacy` and the Google sign-in on `127.0.0.1:<RAIS_HTTP_PORT>` only, and logs `calendar_on`.

The client file is the Google Cloud "Web application" client JSON of the "Rais" project, copied to the server and never committed (gitignored, excluded from the release `rsync`). Its first redirect URI must be `https://rais.studentsunion.uz/oauth/google/callback`. The project's OAuth consent screen must be "In production": in "Testing" Google expires refresh tokens after 7 days.

```sh
sudo -u raisbobo -i
cd ~/app
chmod 600 config/google-oauth.json
# Append a fresh 32-byte key to .env without printing it.
umask 077
printf 'CALENDAR_TOKEN_KEY=%s\n' "$(openssl rand -base64 32)" >> .env
grep -c '^CALENDAR_TOKEN_KEY=' .env   # must print 1
```

The key encrypts the stored Google refresh token. Keep it across releases: a new key makes the stored token unreadable, and the admin then has to connect again. Add the admin and the account to `.env` the same way, for example `CALENDAR_ADMIN_TELEGRAM_ID=123456789` and `CALENDAR_ACCOUNT_EMAIL=rais@example.org`. `prisma migrate deploy` creates the tables `calendar_links` and `calendar_link_requests`.

nginx terminates TLS for `rais.studentsunion.uz` and proxies to the bot (one hop; the bot reads no proxy header):

```nginx
server {
    listen 443 ssl http2;
    server_name rais.studentsunion.uz;
    # ssl_certificate and ssl_certificate_key from certbot
    add_header Strict-Transport-Security "max-age=31536000" always;
    client_max_body_size 1k;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    location / {
        limit_except GET { deny all; }
        proxy_pass http://127.0.0.1:3390;
        proxy_read_timeout 20s;
    }
    location /api/answers/ {
        limit_except POST { deny all; }
        client_max_body_size 16k;
        proxy_pass http://127.0.0.1:3390;
        proxy_read_timeout 20s;
    }
    location /api/chat/ {
        limit_except POST { deny all; }
        client_max_body_size 16k;
        proxy_pass http://127.0.0.1:3390;
        proxy_read_timeout 20s;
    }
    # The one-time address of a question's file holds a key: it is kept out of the access log.
    location /app/file/ {
        limit_except GET { deny all; }
        access_log off;
        proxy_pass http://127.0.0.1:3390;
        proxy_read_timeout 60s;
    }
    location ~ ^/api/chat/(send|confirm|question_answer|question_card|question_file)$ {
        limit_except POST { deny all; }
        client_max_body_size 16k;
        proxy_pass http://127.0.0.1:3390;
        proxy_read_timeout 600s;
    }
    location ~ ^/api/chat/(upload|voice)$ {
        limit_except POST { deny all; }
        client_max_body_size 21m;
        proxy_request_buffering off;
        proxy_http_version 1.1;
        client_body_timeout 60s;
        proxy_send_timeout 60s;
        proxy_read_timeout 150s;
        proxy_pass http://127.0.0.1:3390;
    }
    location = /api/chat/picture {
        limit_except POST { deny all; }
        client_max_body_size 256k;
        proxy_request_buffering off;
        proxy_http_version 1.1;
        client_body_timeout 60s;
        proxy_send_timeout 60s;
        proxy_pass http://127.0.0.1:3390;
        proxy_read_timeout 20s;
    }
    location /api/details/ {
        limit_except POST { deny all; }
        client_max_body_size 16k;
        proxy_pass http://127.0.0.1:3390;
        proxy_read_timeout 20s;
    }
    location /oauth/ {
        access_log off;
        error_log /dev/null crit;
        limit_except GET { deny all; }
        proxy_pass http://127.0.0.1:3390;
        proxy_read_timeout 20s;
    }
}
server {
    listen 80;
    server_name rais.studentsunion.uz;
    access_log off;
    error_log /dev/null crit;
    return 301 https://rais.studentsunion.uz/;
}
```

The answer pages, the Mini App chat and the details form post their Telegram sign-in to `/api/answers/`, `/api/chat/` and `/api/details/`; nothing else accepts a POST. `/api/chat/send` waits for the model and its steps, and `/api/chat/confirm` runs up to 100 cards one after the other, so these two get 600 seconds. `/api/chat/upload` takes one file of up to 20 MB and `/api/chat/voice` one recording of up to 6 MB, so these two alone share a block with a larger body limit; unbuffered, the bot refuses a file or a recording on its headers before it has arrived and nginx writes no copy to disk. The 60 seconds of `client_body_timeout` and `proxy_send_timeout` are the longest pause between two reads, for a phone on a slow connection; the bot ends an upload after five minutes in all. `proxy_read_timeout` is 150 seconds because `/api/chat/voice` answers only after the transcription, which has a 60 second timeout and may be repeated once without keyterms. An upload shares the limit: files are read one after the other, a HEIC photo for up to 30 seconds, so behind a long queue of slow photos the page may show the upload as failed; the bot then drops the file. Waiting files hold at most 80 MB; when all of it is asked about at once, the base64 copies and request bodies for the model bring the estimated peak to 400 to 500 MB. Eight recordings of 6 MB may be heard at the same time: 48 MB as received and up to two copies of each on the way to ElevenLabs add about 150 MB, for an estimated peak of 550 to 650 MB (not measured), which the server must have free. The bot keys its request limit on `X-Real-IP`, which nginx sets from the connecting address and overwrites whatever the client sent.

### Mini App registration

The answer pages and the chat open as a Telegram Mini App. In BotFather, send `/newapp`, pick the Rais bot, and give: title `Rais`, a one-line description, a 640x360 photo, no GIF, the web app URL `https://rais.studentsunion.uz/app`, and a short name (production uses `rais`). Set the same short name as `RAIS_WEBAPP_SHORTNAME` in the server `.env`, with `RAIS_PAGES_ORIGIN=https://rais.studentsunion.uz`, then restart the bot. Without the short name, "Open Rais" under a group task leads to the private chat instead of the app. Also, a group gets the standard in-chat reply, details cut at the usual tier limits, and no page; private chats still open pages.

The details form needs both `RAIS_PAGES_ORIGIN` and `RAIS_WEBAPP_SHORTNAME`; without either, nobody is asked for details, no note or welcome is sent and the two details tools are not offered. Its page is `/app/details`, and nginx needs the `location /api/details/` block above. `RAIS_DETAILS=off` in the server `.env`, then a restart, switches the rule, the note, the welcome and the two tools off without touching the pages; unset or `on` keeps them on, and any other value stops the start. The rule is also off while the web server does not listen (`http_listen_failed`, then `details_off`).

The one post that asks the existing members of a group for their details is run per group, from the app directory: `npm run details:post -- <group chat id>` prints what would be sent and to which group, and the same command with `--send` sends it. It builds first and reads `.env`.

Access and error logging are off for `/oauth/`, and the plain-HTTP redirect logs nothing and always goes to the site root, dropping the path and query string: the path is never copied into the `Location` header, so an encoded line break cannot inject a header, and OAuth query strings carry the one-time start secret, the authorization code and the state.

Restart the bot (`pm2 restart uzsu-raisbobo`) and check `https://rais.studentsunion.uz/privacy` in a browser. The admin then sends `/calendar connect` and signs in with the Rais account; `/calendar status` shows the account, the granted access and the connection time, and `/calendar disconnect` revokes the token.

After connecting, check that the account can open the Meet calls it creates:

```sh
cd ~/app
npm run calendar:probe
```

The probe creates a 30-minute event with no attendees on the primary calendar, sets its Meet call to open access, reads the setting back and deletes the event. It prints only each step, its HTTP status, the access type and Google's canonical error status, never Google's error message, a token, a link, a meeting code or an email. It exits 0 only when Google reports `OPEN` and the throwaway event is deleted.

## 2. Release

A release that changes what Rais can do adds a patch note to `src/patchNotes.ts` with its version and date; the bot sends it to the owner at the next start (the alert recipient: `ALERT_TELEGRAM_ID`, else the `owner` of `config/access.json`), and anyone can read every version with `/whatsnew` (the same as `/whatsnew all`, one version with `/whatsnew 0.1`) in private chats and in every group.

On the workstation, from the repository, for a tagged commit:

```sh
git fetch --tags
rm -rf /tmp/raisbobo-release && mkdir /tmp/raisbobo-release
git archive <tag> | tar -x -C /tmp/raisbobo-release
test ! -e /tmp/raisbobo-release/lab || exit 1
git rev-parse <tag>^{commit} > /tmp/raisbobo-release/.release-commit
rsync -rlptv --delete \
  --exclude .env \
  --exclude node_modules \
  --exclude dist \
  --exclude config/people.json \
  --exclude config/knowledge.md \
  --exclude config/knowledge.members.md \
  --exclude config/access.json \
  --exclude config/mailboxes.json \
  --exclude config/application-routes.json \
  --exclude config/departments.json \
  --exclude config/feedback.json \
  --exclude config/stickers.json \
  --exclude config/google-oauth.json \
  /tmp/raisbobo-release/ <host>:/home/raisbobo/app
```

The test lab (`docs/LAB.md`) never goes to the server: `.gitattributes` keeps `lab/` out of `git archive`, and the `test` line fails when it is there anyway. Stop the release in that case.

Notes on the `rsync` call:

- `--delete` removes files that left the repository. The excludes protect the server-only `.env`, `config/people.json`, `config/knowledge.md`, `config/knowledge.members.md`, `config/access.json`, `config/mailboxes.json`, `config/application-routes.json`, `config/departments.json`, `config/feedback.json`, `config/stickers.json`, `config/google-oauth.json` and the build output. Write each exclude without a trailing slash.
- rsync from macOS keeps the local uid. Fix ownership afterwards:

```sh
ssh <host> 'sudo chown -R raisbobo:raisbobo /home/raisbobo/app'
```

On the server, as `raisbobo`:

```sh
sudo -u raisbobo -i
cd ~/app
export CHECKPOINT_DISABLE=1   # no Prisma update check
npm ci                        # also runs prisma generate
npm run build
pm2 stop uzsu-raisbobo        # only when the release applies a migration; skip on first install
npx prisma migrate deploy     # applies prisma/migrations; never migrate dev here
```

Before the restart of a release that brings the details form, add the `location /api/details/` block of "Mini App registration" to the nginx site, then test and reload:

```sh
sudo nginx -t && sudo systemctl reload nginx
```

Then restart (section 3) and check that the request reaches the bot. The answer is the API's JSON `403`; an HTML page means nginx answered and the block is not in effect:

```sh
curl -si -X POST -H 'content-type: application/json' -d '{}' https://rais.studentsunion.uz/api/details/get
```

Before the restart of a release that brings files in the web chat, nginx must have the `location ~ ^/api/chat/(upload|voice)$` block of the same section. Without it every file over 16 KB is refused by nginx with an HTML `413`. After the reload and the restart, this answers the API's JSON `403`:

```sh
head -c 100000 /dev/zero | curl -si -X POST -H 'content-type: application/octet-stream' --data-binary @- https://rais.studentsunion.uz/api/chat/upload
```

A release that brings voice messages in the web chat needs that block too: without `voice` in it, every recording over 16 KB is refused with the same HTML `413`, and a slow transcription ends after 20 seconds with a `504`. This answers the API's JSON `403` as well:

```sh
head -c 100000 /dev/zero | curl -si -X POST -H 'content-type: application/octet-stream' --data-binary @- https://rais.studentsunion.uz/api/chat/voice
```

Before the restart of the release that brings the People page, nginx must have the `location = /api/chat/picture` block of the same section: an own photo has up to 220 KB, and without the block nginx refuses every photo over 16 KB with an HTML `413`. After the reload and the restart, this answers the API's JSON `403`:

```sh
head -c 100000 /dev/zero | curl -si -X POST -H 'content-type: application/octet-stream' --data-binary @- https://rais.studentsunion.uz/api/chat/picture
```

Before the restart of the release that brings questions, change the nginx site as in "Mini App registration": add the `location /app/file/` block and the three `question_` names to the `location ~ ^/api/chat/(send|confirm|...)$` block, then `sudo nginx -t && sudo systemctl reload nginx`. Without the first, the key of a file's address is written to the access log; without the second, a slow answer with files can end in a `504` although it was saved. This shows both blocks as nginx reads them:

```sh
sudo nginx -T | grep -A4 -E 'location /app/file/|question_answer'
```

`npm ci` keeps the dev dependencies, because the build needs TypeScript and `migrate deploy` needs the Prisma CLI.

Rollback past the release that added `meet_link` to meetings (patch note 0.20): the previous build drops the link from an open meeting card and would create a new room on "Do it". Before the rollback, leave the open cards to expire (an hour), or expire their rows:

```sql
UPDATE pending_actions SET state = 'expired', resolved_at = now() WHERE state = 'pending' AND kind = 'meeting_create';
```

An upgrade that applies a migration stops the running bot before `npx prisma migrate deploy` and starts it again after the migration succeeded (`pm2 restart uzsu-raisbobo`), because a running older build can write rows back that the migration just reset.

Every schema change is its own folder under `prisma/migrations`, and a migration file is never edited once applied. Prisma applies them in folder order:

- `20261108120000_init`: `pending_actions`, `action_log` and `usage_records`.
- `20261108130000_interrupted_actions`: the `interrupted` state and outcome and the `claimed_at` column of `pending_actions`.
- `20261206120000_job_runs`: `job_runs`, the one claim table every scheduled job uses (`brief:<date>:<telegram id>`, `knowledge:<workspace>:<date>`, `mail:<date>@<HH>:<LABEL>`, `reminders:<date>`, `reminders:<date>:<person id>`, `reminders-started:<mode>`, `reminder-intro:<person id>`, `brief:<date>:<telegram id>:tasks-open`, `reminder-unreached:<date>:<person id>`).
- `20261206130000_knowledge_pages`: `knowledge_pages`, the synced Notion pages behind the search index.
- `20261215180000_knowledge_page_workspace`: adds `workspace` (`VARCHAR(2)`, not null, default `DE`) to `knowledge_pages`; existing rows become `DE`. Run `npx prisma migrate deploy` before the start. Today's `knowledge:<date>` claim of the old release is not reused: after the deploy each workspace claims `knowledge:<workspace>:<date>`, so the Germany sync runs once more that day.
- `20261206140000_mail`: `mail_cursors`, the last read position per mailbox.
- `20261207120000_application_cursor`: `application_cursors`, the position of the application scan.
- `20261207140000_goose_takeover`: `reminder_people`, `sent_reminders`, `issue_mutes`, `seen_issues`, `snoozes`, `honks`, `pings` and `department_boards`. They hold Linear titles and links and Telegram message ids, never message text.
- `20261207150000_doorman_takeover`: `members` and `scheduled_deletions`.
- `20261211120000_door_cleanup_ledger`: the owner (`user_id`) and the thanks cutoff (`thanks_until`) on `scheduled_deletions`, which makes it the cleanup ledger of the door.
- `20261213120000_mail_failed_uids`: drops the `stalled_runs` counter of `mail_cursors` and adds `failed_uids`, the per-uid count of failed body reads. This is the one migration that removes a column.
- `20261213130000_application_alert_deliveries`: `application_alert_deliveries`, one row per application and recipient, and `baseline_done` on `application_cursors`.
- `20261214120000_mail_owed_after`: `owed_after`, where the owed round-robin resumes; it resets every cursor's `failed_uids` and `owed_after` (counts written by the earlier rule have another meaning) while keeping the read position.
- `20261215120000_member_daily_usage`: `member_daily_usage`, one row per member Telegram id and Berlin date with the requests counted and whether the over-cap line was sent. Additive; it holds no message content.
- `20261215130000_usage_pool`: `pool` on `usage_records` (`exec` or `member`, default `exec`) and an index on `(pool, at)`. Additive; existing rows count as `exec`.
- `20261216120000_discussion_memory`: `chat_messages` (every received chat message and the bot's own answers, with the columns that tie an answer to its question, asker, tier and card flag, and a generated text-search column) and `saved_facts`. Additive. Run `npx prisma migrate deploy` before the start. The tables are empty after the deploy; the bot stores what arrives from then on, nothing from before. The daily purge deletes messages older than 180 days; saved facts stay.
- `20261217120000_polls`: `polls` (the polls Rais created, with their question and options) and `poll_answers` (one current vote per person and poll, with the Telegram display name at vote time; a retracted vote deletes the row). Additive; both tables are empty after the deploy. Run `npx prisma migrate deploy` before the start. The daily memory purge deletes polls, and their votes, created more than 180 days ago. Anonymous polls store counts only.
- `20261217160000_poll_answer_persistent_ids`: `option_persistent_ids` (text array, default empty) on `poll_answers`, the Telegram persistent ids of the options a vote chose; empty for votes stored before it. Additive. Rollback past this migration: an older build can change `option_ids` of a row and leave its persistent ids behind, so run `UPDATE poll_answers SET option_persistent_ids = '{}';` before upgrading again (those votes are then unattributed: poll results count them in the totals but list no voter and place them under no option).
- `20261217150000_chat_reminders`: `chat_reminders`, one row per reminder (chat id, topic, creator and tier, text up to 500 characters, due time, repeat `none`, `daily` or `weekly`, status `active`, `sent`, `canceled` or `missed`, send attempts, claim time). Additive; the table is empty after the deploy. Run `npx prisma migrate deploy` before the start. A private reminder is stored with the person's Telegram id as `chat_id`. The daily memory purge deletes `sent`, `canceled` and `missed` rows older than 180 days.
- `20261218100000_member_voice_cap`: `voice_notes` (default 0) on `member_daily_usage`, the voice messages a member sent on a Berlin date. Additive; it holds no audio or text.
- `20261215140000_knowledge_page_public`: `public_url` on `knowledge_pages` (nullable link, NULL when the page is not published). Additive; members read only pages that have a link and get that link, and existing rows stay hidden from them until the next sync reads it.
- `20261218120000_people_sync`: `group_memberships` (one row per Telegram person and known group: chat id, Telegram id, status `member` or `left`, first and last seen, left time and source `join`, `leave`, `message` or `import`), `structure_roles` (the roles extracted from each workspace's Structure page, matched to a register person when the name is unique) and the `telegram` value in the `source` CHECK of `register_people`. Additive; the tables are empty after the deploy. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs fine on the new schema, but reverting the `source` CHECK fails once any `telegram` row exists; delete or change those rows first.
- `20261218130000_status_round`: `forum_topics` (one row per chat and topic: chat id, thread id, name up to 128 characters, update time; the General topic is thread 1) and `status_asks` (one row per status ask Rais posted: chat id, message id, topic, the person asked, the issue identifiers asked about, who asked, ask time and the time the person answered). Additive; both tables are empty after the deploy. Run `npx prisma migrate deploy` before the start. Topic names are learned from group messages from then on, so a team topic is found only after it has had a message. Rollback: an older build runs fine on the new schema.
- `20261221200000_dev_messages`: `dev_messages`, the messages the owner sent with `/dev` or as a reply to a "Dev: " message (text, replied-to text, file id and kind, read time). Additive; the table is empty after the deploy. Run `npx prisma migrate deploy` before the start. The development session reads unread rows and sets `read_at`; the sweep deletes rows read more than 30 days ago. Rollback: an older build runs fine on the new schema.
- `20261222010000_linear_write_audit`: the `unconfirmed` outcome, and `action_id`, `step`, `write_id` and `write_key` (all nullable, `write_key` indexed) on `action_log`. Additive; the previous build runs on it, but does not count `unconfirmed` rows toward an officer's daily limit. Run `npx prisma migrate deploy` before the start. The name sorts before `20261222120000_member_details`, which production already has; `migrate deploy` applies it anyway. After a rollback the smoke check of the older build fails its "database migrations" line with "applied but not in this release: 20261222010000_linear_write_audit"; the older build itself runs.
- `20261222120000_member_details`: `member_details` (what a person typed into the details form), `before_details` and `details_note_at` on `register_people`. Additive. Every register entry present at the migration is marked `before_details` and is answered without the form; entries added later are not. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs fine on the new schema; an entry it adds is not marked, so that person fills in the form after the next upgrade. To stop only the form, set `RAIS_DETAILS=off` and restart first: the page and the buttons already sent keep working, which they do not on an older build.
- `20261222130000_chat_reactions`: `reaction` on `chat_messages` (nullable, up to 16 characters), the one reaction a message holds; empty for existing rows. Additive. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs fine on the new schema.
- `20261222150000_summary_pages`: `kind` on `answer_pages` (`answer` or `summary`, `answer` for existing rows). Additive. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs, but it takes a summary page for an ordinary one: it offers it for posting into a group and stores the answer to a follow-up on it as text in `chat_messages`. Delete the summary pages before starting it: `delete from answer_pages where kind = 'summary';`.
- `20261222160000_conversations`: `conversations` (kind, title and origin of a private conversation besides the main chat, and when it was last written to, seen and deleted) and `conversation_id` on `chat_messages` (nullable; empty, for every existing row, means the main chat). Additive. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs on the new schema, but it knows no conversations: it shows their rows, those of deleted ones included, in the main chat of the same person, and gives them to the model there, in Telegram too. Once a conversation was created, run "Rollback past separate conversations" below before the older build starts.
- `20261222170000_conversation_delete`: `deleted_with` and `title_chosen` on `conversations` (which delete an undo brings back, and whether the person chose the title) and `conversation_id` on `answer_pages` (nullable; empty for every existing page). Additive. Run `npx prisma migrate deploy` before the start. Rollback: a build from before `20261222160000_conversations` needs "Rollback past separate conversations" below. A build between the two migrations knows conversations but shows no list, never removes deleted ones for good, opens the pages of their answers and purges conversation messages one by one by age, so go back past both.
- `20261222180000_answer_sources`: `sources` on `chat_messages` (nullable JSON), the sources an answer lists; empty for existing rows, which show none. Additive. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs fine on the new schema; answers it writes have no stored sources.
- `20261222190000_origin_group`: `origin_chat_id` on `answer_pages` and `chat_messages` (nullable; the group whose page an answer was drawn from; empty for every existing row, so an answer drawn from a group page before this migration stays as it was). Additive. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs on the new schema, but it opens and posts such an answer for a person who has left the group. "Rollback past separate conversations" below takes the pages of such answers away too; a short one in the main chat stays, as a message of the person's own chat, and an answer drawn from a group page while the older build runs stays without the group.
- `20261222200000_posted_page_sources`: `sources` on `answer_pages` (nullable JSON), the sources of a page posted to a group; empty for existing rows, which show none. Additive. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs fine on the new schema; it lists no sources on a posted page, and pages it posts have none stored. The column stays.
- `20261223100000_conversation_memory`: `conversation_memory` (one row a private conversation and one a main chat: the time and id of the message its history starts with, and an empty summary with its rank, which is written from `20261223200000_conversation_summary` on). Additive; the table is empty after the deploy and fills with the next question of each chat. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs fine on the new schema and does not read the table.
- `20261223200000_conversation_summary`: `summary_to_sent_at`, `summary_to_message_id`, `summary_view`, `summary_epoch` and `summary_claimed_at` on `conversation_memory` (how far the running summary reaches, the rank of the reader it was written for, and the claim of the call that writes it), and two triggers on `chat_messages` that clear the summary in the same transaction when a message it covers is deleted or its text changes. Additive; no summary exists after the deploy, each is written when the history of its chat next leaves something out. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs on the new schema and neither reads nor writes a summary. The triggers stay and go on clearing the stored ones, so leave them in place. To remove the stored summaries at once: `update conversation_memory set summary = null, summary_rank = null, summary_view = null, summary_to_sent_at = null, summary_to_message_id = null, summary_claimed_at = null, summary_epoch = summary_epoch + 1;`, which also ends a step still being written.
- `20261224100000_answer_source_chats`: `source_chat_ids` on `chat_messages` (bigint array, default empty), the chats an answer was drawn from; filled for existing answers from their page while it exists, so an older answer without a page stays without a mark. Additive. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs on the new schema, but it gives the text of such an answer to a person who has left the chat, in the history, to the model and in a post, and the answers it writes have no mark, also after the next upgrade, until `scripts/mark-answer-sources.sql` ran (section 3).
- `20261224110000_question_mentions`: `mentions` on `chat_messages` (nullable JSON), what a question of the web chat names with "@", without any name; empty for existing rows, which name nothing. Additive. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs fine on the new schema; questions it stores have no mentions. The column stays.
- `20261224120000_memory_notes`: `memory_notes`, `memory_changes` and `memory_settings`, what Rais keeps about a person, the changes an arrow takes back, and whether the person has it on; empty after the deploy. Additive. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs on the new schema and uses none of it, but a conversation deleted while it runs keeps its notes. Before going forward again delete the notes of deleted conversations, or they show once more.
- `20261224130000_feedback_cases`: `feedback_cases`, `feedback_senders` (named cases only), `feedback_events`, `feedback_copies` and `feedback_notices`, with the checks and triggers that hold their rules. The text of a case and of its events stays until 12 months after the case is closed. Additive; the tables are empty after the deploy. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs on the new schema and does not read the tables, and it does not purge closed cases, which then stay past their 12 months until a newer build runs.
- `20261224140000_feedback_claim`: `claimed` on `feedback_copies` (boolean, default false), set before the first card of a copy is sent, so that one whose sending has no known end is never sent twice; true for every copy that already has a message. `subject_names` on `feedback_cases` (default empty), the names a sender wrote for persons whose account is not known. Additive. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs on the new schema and sends no feedback cards, so what is owed waits until a newer build runs. The columns stay; without `claimed` a card of unknown fate would be sent again. Before `config/feedback.json` is put in place, everybody who reads cases by private message (`global`, `aboutGlobal`, `confidential` and the members of the leadership groups) starts the chat with Rais once, or their cards stay owed. In each group of the file Rais is made an administrator with the right to delete messages; without it the questions to a reader come in the private chat instead of the group.
- `20261224150000_feedback_reminder`: `reminded_seq` on `feedback_copies` (nullable), the quiet stretch of a case its readers were last reminded of. Additive. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs on the new schema and sends no reminder; the boards of open cases stay pinned as they were. To pin the board Rais needs the right to pin messages in each group of `config/feedback.json`; without it the board stands unpinned.
- `20261224160000_app_recaps`: `app_recaps`, the recaps of what a person asked in the Mini App: ids and times, no text. Additive; the table is empty after the deploy, and nothing asked before the first start is recapped. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs on the new schema and sends no recaps; what is deleted in the app while it runs is taken out of the chat once a newer build runs again. That build does not know what was written in the private chats meanwhile, so before going forward again, with the bot stopped, seal the open recaps, or a recap above newer messages is edited: `UPDATE app_recaps SET sealed_at = now() WHERE sealed_at IS NULL AND state IN ('claimed', 'sent');`.
- `20261224170000_skills`: `skills`, the skills people write: a name and a sentence, private to each person. Additive; the table is empty after the deploy. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs on the new schema and answers `/name` as an ordinary message; the skills stay.
- `20261224180000_skill_schedules`: `skill_schedules`, when a skill runs by itself; `brief` on `memory_settings` (default true), the switch of the morning brief; the status `off` for `chat_reminders`. Additive; nothing is scheduled after the deploy. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs on the new schema, runs no schedule and leaves reminders that are off alone, but it sends the morning brief to people who switched it off. Dates that pass meanwhile are skipped by the next newer build once they are 6 hours old. The older build also deletes switched-off reminders that are more than 180 days old, repeating ones included. An app page that is still open keeps asking for calls the older build does not have and shows that they did not work until it is opened again.
- `20261224190000_routines`: `routines`, the work Rais does at a set time, filled from `skill_schedules`, and `brief_days`, `brief_minute` and `brief_set_at` on `memory_settings`, a person's own days and time of the morning brief. Additive; `skill_schedules` stays and is no longer read or written. Run `npx prisma migrate deploy` before the start. Rollback: with the bot stopped run `scripts/routines-back.sql` before the older build starts, or it sends an answer of the last 6 hours again and runs what was stopped since. It does not run routines in a person's own words, sends an answer even when "only when it matters" is on, and sends every brief at `BRIEF_HOUR`. Going forward again run `scripts/routines-forward.sql`, also with the bot stopped, for the same reasons the other way round. The release script runs neither. Each way, with the bot stopped, in the app folder: `npx prisma db execute --file scripts/routines-back.sql --schema prisma/schema.prisma` (or `routines-forward.sql`); then bring back the build, the database client and the pages of one release together (`dist.prev`, `backups/client.prev`, `site.prev`), and start. When the migration itself failed, `npx prisma migrate resolve --rolled-back 20261224190000_routines` comes before the next deploy.
- `20261225100000_card_shown_text`: `shown_text` on `chat_messages`, the text with addresses of an invite or meeting card in a private chat, which only the Mini App shows its asker. Additive. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs on the new schema and shows cards without addresses; a text it edits no longer matches its `shown_text`, which is then not shown.
- `20261227160000_register_email_by`: `email_by` on `register_people`, who last wrote the address of an entry, filled from `updated_by`. Additive. Run `npx prisma migrate deploy` before the start. Rollback: with the bot stopped, expire the open cards about people first, since an older build runs an invite for several workspaces in the first one only: `UPDATE pending_actions SET state = 'expired', resolved_at = now() WHERE state = 'pending' AND kind IN ('linear_invite', 'linear_remove', 'linear_suspend', 'linear_reactivate', 'linear_cancel_invite')`. An older build changes addresses without this column, so note the time it starts, and before going forward again, with the bot stopped, run `UPDATE register_people SET email_by = 0 WHERE updated_at >= '<start of the older build, with its time zone>'`: 0 means that the writer is not known. Do not copy `updated_by`, which may be somebody who changed another field later, and an address an exec wrote would count as proven. For these entries, unless the person is in `people.json`, everybody but the owner then gets the refusal for a person whose rank is not known when they remove, suspend or reactivate them. The proof comes back when the owner has Rais write the address of the entry again, the same one too, and presses the card.
- `20261228000000_shared_tasks`: `shared_tasks`, one row per task for several people: the id, identifier, title and link of its main issue, the Telegram id of whoever asked, and its post in the group (for a reminder post also its kind, day and due date, and the post it replaced until that one is removed). No names and no e-mail addresses. Additive; the table is empty after the deploy. Run `npx prisma migrate deploy` before the start. The daily purge deletes a row 180 days after its main task was closed. Rollback: an older build runs on the new schema and does nothing with the table. Open shared posts stay as they are and are no longer edited, no main task is closed and nobody who asked is told; "Done" under such a post answers "Only the assignee can do this.", the other buttons answer that they are out of date, and each person's part stays an ordinary task of theirs. Before the older build starts, with the bot stopped, expire the waiting cards of such tasks, since it would make the missing parts as tasks of their own: `UPDATE pending_actions SET state = 'expired', resolved_at = now() WHERE state = 'pending' AND kind = 'linear_batch' AND payload ? 'main';`. After the next upgrade the posts are brought up to date at the first poll.
- `20261228180000_questions`: `questions` and `question_people`, the questions people send through Rais: the Telegram ids of the asker and of those asked, the question and answer texts, and for each file its Telegram file id, name, kind and size, never its bytes. A withdrawn question stays as a row without text or files, so that it still counts for its day. Additive; the tables are empty after the deploy. Run `npx prisma migrate deploy` before the start. The daily purge deletes questions made more than 180 days ago, answers and file ids with them. Rollback: an older build runs on the new schema and does not use the tables; nothing more is sent and no asker is told an end while it runs. Before the older build starts, with the bot stopped, expire the waiting question cards: `UPDATE pending_actions SET state = 'expired', resolved_at = now() WHERE state = 'pending' AND kind IN ('ask_people', 'withdraw_question');`. After a rollback a reply to a question or to one of its files is an ordinary message again, which the older build reads like any reply to Rais, a replied file included.
- `20261228200000_positions`: `positions`, who has which position in which country and team, as Telegram ids, the rank, the person's own words for it (up to 64 characters) and who claimed, decided and ended it when. No names and no e-mail addresses. Rows are never deleted. Additive; the table is empty after the deploy. Order: `npx prisma migrate deploy`, then `npm run positions:dry-run`, then the start. The dry run builds first, so it writes `dist/`; it writes nothing to the database and prints counts only. It counts the positions the start will write from `access.json`, `people.json`, `departments.json` and the stored Structure roles, those it will end because the files no longer name their holder, and the people whose country or team the files do not say (an executive without one, an officer of two teams of one country), who keep their rights and get no position. Read the counts against the files before the start. The start writes these positions and changes nobody's rights; a second start writes nothing. From then on rights are read from the table and the files together. The bot reads the table at the start, which fails without it, and again every minute. Rollback: an older build runs on the new schema and ignores the table, so somebody whose position was ended gets the rights of the files back, and an officer's rights in any exec group they are still in. Before it starts, take such a person out of the `exec`, `leaders` and `globalRoles` lists of `access.json` and out of the exec groups. Without `access.json` the older build sends the morning brief to `BRIEF_TELEGRAM_ID` whatever groups that person is in, so also remove `BRIEF_TELEGRAM_ID` from `.env` when it names such a person. Going forward again, the start adds what the files name since and brings back nobody whose position was ended.
- `20261228210000_position_requests`: `position_requests` and `position_notices`, what a claimed position needs beside itself: the address it was made with, who was told and where the link to Linear stands. Also `position_asked_at` on `member_details`. Additive; both tables are empty after the deploy. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs on the new schema and uses none of it. While it runs, nobody is told or reminded of a claim, the cards already sent are not edited any more, nothing is linked to Linear, and an open request keeps its address until a newer build runs again.
- `20261228230000_person_pictures`: `person_pictures`, the picture somebody chose for the People page, an avatar by its key or an own photo with its thumbnail, by Telegram id. Additive; the table is empty after the deploy. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs on the new schema and does not read the table, so no chosen picture shows. The rows stay, also those of people whose last position ends meanwhile, which only a newer build deletes.
- `20261228233000_position_invites`: `position_invites`, the invites by link: the hash of each code (never the code), the inviter and whoever took it as Telegram ids, the place offered, a first name and an address that are emptied when nobody needs them any more, and in `form_before` the details form the person had before joining, emptied with "Not them" or an hour after the seven days. Also `link_until` on `position_requests` and the link state `waiting`, a link to Linear that waits for the word of the inviter. Additive; the table is empty after the deploy. Run `npx prisma migrate deploy` before the start. The calls `invite_make`, `invite_share` and `invite_withdraw` go through `location /api/chat/` like `people`, so the nginx site needs no change. Rollback: an older build cannot read `waiting` and fails on such a row, and it retries an open link past `link_until`, which the database refuses. Only for an older build that has `position_requests`, and with the bot stopped, run both statements in this order before it starts: `UPDATE position_requests SET link = 'skipped', link_next = NULL, email = NULL WHERE link = 'waiting';` then `UPDATE position_requests SET link_until = NULL WHERE email IS NOT NULL;`. Nothing is linked for the skipped ones; link those people by hand. While the older build runs, no invite link works, and open invites keep their first name and address until a newer build runs again. Also expire the waiting invite cards before the older build starts: `UPDATE pending_actions SET state = 'expired', resolved_at = now() WHERE state = 'pending' AND kind IN ('invite_person', 'change_invite');`. The notices to inviters about people who joined keep their buttons and the address on Telegram. A build without positions (any from before `20261228210000_position_requests`) knows no such notice and never writes one again, so address and buttons stay there until a newer build runs, which takes them away once the seven days are over. Where that is too long, do it by hand: `SELECT recipient, message_id FROM position_notices n JOIN position_invites i ON i.claim_id = n.claim_id AND i.inviter = n.recipient WHERE n.state = 'sent' AND i.state = 'taken';` lists them, and each is either deleted by its inviter in the chat with Rais or overwritten with one `editMessageText` call of the Bot API for that `chat_id` and `message_id`, which also takes the buttons away. `form_before` holds the form somebody had before joining, for "Not them" to put back; no older build empties it, so clear it with the bot stopped: `UPDATE position_invites SET form_before = NULL;`. "Not them" then deletes the form of such a joining instead of putting the earlier one back. A link into a group made for somebody who joined stays valid until its own day ends, since the older build does not revoke it; revoke it in the group's invite link settings where that day is too long.
- `20261229000000_stickers`: `sticker_offs` (who switched stickers off), `sticker_sends` (the one sticker a Berlin day of a chat and of a person) and `sticker_finishes` (tasks finished on a day, for the third one). Ids and days only; rows older than yesterday are deleted. Additive; the tables are empty after the deploy. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs on the new schema and does nothing with the tables.
- `20261229100000_task_nudges`: `task_nudges`, the reminders of a task somebody asks Rais to send: the Telegram ids of the asker and the receiver, the id, identifier, title and link of the task, the first name of the receiver, the line of the card, the day and time, and the state. No e-mail addresses. Also the type `NudgeState`. Rows are deleted 30 days after their day. Additive; the table is empty after the deploy. Run `npx prisma migrate deploy` before the start. Rollback: an older build runs on the new schema and does not use the table, so nothing that waits is sent meanwhile; a newer build drops what is past its day and tells the asker. Before the older build starts, with the bot stopped, expire the waiting cards: `UPDATE pending_actions SET state = 'expired', resolved_at = now() WHERE state = 'pending' AND kind = 'remind_task';`.
- `20261229120000_departures`: `departures`, somebody leaving UzSU in one country: the Telegram ids of the person, of whoever started it and of whoever it runs for, and step by step which positions, claims, invites, questions, reminders, routines and Linear accounts it ended or switched off, as ids. For the 24 hours in which it can be taken back it also holds the person's picture. `group_leavings`, somebody with a position who left a group, by Telegram id, and who was asked about it; it stays empty while `ASK_LEFT` is not `on`. Also the value `left` for why a question closed. A leaving also ends the waiting rows of `task_nudges` to and from the person, with the reason `left`. No names, addresses, titles or texts. Rows are never deleted. Additive; both tables are empty after the deploy. Run `npx prisma migrate deploy` before the start. Rollback: an older build ignores both tables, but it cannot read the value `left` and fails on such a question. With the bot stopped, run this before it starts: `UPDATE questions SET closed_why = 'time' WHERE closed_why = 'left';`. The value itself stays in the type. In the same stop, expire the waiting cards of a leaving, which it cannot read: `UPDATE pending_actions SET state = 'expired', resolved_at = now() WHERE state = 'pending' AND kind = 'person_left';`. Give the reminders that ended with a leaving a reason it has words for: `UPDATE task_nudges SET reason = 'right' WHERE reason = 'left';`. What has ended stays ended, and the older build neither goes on with a departure nor takes one back. List the unfinished ones with `SELECT telegram_id, country, state, stopped, steps->'linear' AS linear, back_steps->'linear' AS linear_back FROM departures WHERE state IN ('leaving', 'returning');` and suspend or reactivate those Linear accounts by hand, or a person who left keeps the account; `linearInvites` in the same column lists the open invites, which are cancelled by hand where they are not `cancelled`, `closed` or `none`. A build from before `20261228200000_positions` also gives the rights of the files back, as described there. No older build deletes the kept pictures, so empty them with the bot stopped: `UPDATE departures SET avatar = NULL, photo = NULL, thumb = NULL, picture_type = NULL;`. A departure taken back later then brings no picture. Going forward again, the first tick goes on with every unfinished departure that did not stop, except that it ends nothing more of somebody with a position in that country again. Set one that must not go on to stopped before the start: `UPDATE departures SET stopped = 'refused' WHERE id = '<id>';`.
- One-line list cards, no migration: after a rollback the older build shows the line "It held: ..." with the task titles in the person's own Mini App history, for each list card that expired or was interrupted under the newer build. Nobody else sees it, and it needs no repair.

Only `chat_messages` (the discussion memory, 180 days), `dev_messages` (the owner's `/dev` messages) and the feedback tables (`feedback_cases` and `feedback_events`, until 12 months after a case is closed) hold message text; no other table holds a message as it was sent. `answer_pages` holds answers and, as pages of kind `summary`, what a summary says of a chat's messages, both for 30 days. `conversation_memory` holds the running summary of a private conversation, some 350 words on what its earlier messages say; it is cleared when a message it covers is deleted or changed, and goes with its conversation, that of the main chat after 180 days at the latest. The title in `conversations` holds the first words of its first question or what the person typed. `polls` and `poll_answers` hold poll texts and the votes of named polls for the same 180 days. `chat_reminders` holds the text of each reminder a person asked for, and `routines` the request of each routine in the person's own words. `questions` and `question_people` hold the text of each question and its answers for 180 days.

### Rollback past separate conversations

A build from before `20261222160000_conversations` reads every row of a private chat as the main chat. Stop the bot, then, in `psql -v ON_ERROR_STOP=1`, move the rows of all conversations and the pages an older build would open into two side tables. `conversations` itself stays: no older build reads it. The first statement fails, and nothing is moved, when the side tables are already there.

```sql
-- away: before the older build starts
BEGIN;
CREATE TABLE "rollback_chat_messages" (LIKE "chat_messages");
CREATE TABLE "rollback_answer_pages" (LIKE "answer_pages");
INSERT INTO "rollback_chat_messages" SELECT * FROM "chat_messages" WHERE "conversation_id" IS NOT NULL;
-- The pages threads started from are copied only: they stay readable, and the older build deletes them after 30 days.
INSERT INTO "rollback_answer_pages" SELECT * FROM "answer_pages" p
  WHERE p."conversation_id" IS NOT NULL OR p."origin_chat_id" IS NOT NULL
    OR EXISTS (SELECT 1 FROM "conversations" c WHERE c."origin_page_id" = p."id");
DELETE FROM "chat_messages" WHERE "conversation_id" IS NOT NULL;
DELETE FROM "answer_pages" WHERE "conversation_id" IS NOT NULL OR "origin_chat_id" IS NOT NULL;
COMMIT;
```

On the way forward stop the bot, run `npx prisma migrate deploy` and move everything back before the new build starts. Message ids come from a counter that never goes back, so no id was used again meanwhile.

```sql
-- back: before the newer build starts
BEGIN;
INSERT INTO "chat_messages" ("chat_id", "message_id", "thread_id", "sender_id", "sender_name", "chat_title", "sent_at", "text", "reply_to", "asker_id", "tier", "card", "revision", "page_id", "answer_rank", "quoted_message_id", "quote_text", "quote_rank", "reaction", "conversation_id", "origin_chat_id", "sources")
  SELECT "chat_id", "message_id", "thread_id", "sender_id", "sender_name", "chat_title", "sent_at", "text", "reply_to", "asker_id", "tier", "card", "revision", "page_id", "answer_rank", "quoted_message_id", "quote_text", "quote_rank", "reaction", "conversation_id", "origin_chat_id", "sources"
  FROM "rollback_chat_messages";
INSERT INTO "answer_pages" SELECT * FROM "rollback_answer_pages" ON CONFLICT ("id") DO NOTHING;
DELETE FROM "answer_page_tombstones" WHERE "id" IN (SELECT "id" FROM "rollback_answer_pages");
DROP TABLE "rollback_chat_messages", "rollback_answer_pages";
COMMIT;
```

The side tables hold message text and answers that no purge reaches, deleted conversations of the last 10 minutes among them. The first purge of the newer build takes what is past its time. When there is no way forward, drop both tables and empty `conversations`.

### People import

`npm run import:members -- <file>` imports the current memberships of the known groups from a JSON file kept outside the repository. It is a dry run unless `--apply` is passed, and both runs print counts only, including the count of unmapped group titles, never a title, a name or a username. Only exec-kind groups may add a new register person; a row in a member group or the door chat adds the membership only. After applying, delete the file from the server (`rm <file>`).

```sh
npm run import:members -- /tmp/members.json          # dry run, nothing written
npm run import:members -- /tmp/members.json --apply  # writes memberships and register people
rm /tmp/members.json
```

### Move from the Feedback Toaster

Once, on an evening between 20:00 and 09:00 Berlin, so that no reminder of a waiting case follows the new cards before step 7 is done. SPEC "The move from the Toaster" holds the rules. All commands run on the server from an account with `sudo`, and none of them prints a text, a name, an id, a reference or a key.

Before that evening
- The release with `import:toaster` runs, and `config/feedback.json` is in place. The Toaster runs its release with the handover, still without `HANDOVER_BOT`.
- Compare the readers with `config/routing.json` of the Toaster. `countries.DE.team` is the chat and topic of `team`. The members of `countries.DE.confidential` are all in `sensitiveReviewers`. Everybody in `global` is in `globalReviewers`, and also in `sensitiveReviewers` and in the team chat, since UzSU Global reads any case whose group cannot be read. Stop when one of these does not hold.
- The log of Rais shows no `feedback_members_unread` in the last 20 minutes. Otherwise the cards of that group go to UzSU Global alone.

1. Stop the Toaster, so that nothing changes there any more. The count has to be 0, since news the Toaster still owes a sender is not taken over. Otherwise start it, wait two minutes and stop it again.

```sh
sudo -u feedbackbot -i pm2 stop uzsu-feedback-bot
sudo -u postgres psql -XAtq -d uzsu_feedback_test -c "SELECT count(*) FROM case_events WHERE push_pending"
```

2. Export into a file that only `raisbobo` can read.

```sh
sudo install -m 600 -o raisbobo -g raisbobo /dev/null /home/raisbobo/toaster.json
sudo -u postgres env PGTZ=UTC psql -XAtq -v ON_ERROR_STOP=1 -d uzsu_feedback_test <<'SQL' | sudo tee /home/raisbobo/toaster.json > /dev/null
SELECT json_build_object(
  'cases', (SELECT coalesce(json_agg(c), '[]') FROM (
    SELECT id, reference, access_key_hash, anonymous, type, department, region, sentiment, status, body, solution,
           route_key, submitted_on, submitted_at, closed_on, event_seq, submitter_id FROM cases ORDER BY id) c),
  'submitters', (SELECT coalesce(json_agg(s), '[]') FROM (
    SELECT id, telegram_user_id, chat_id, username, display_name FROM submitters ORDER BY id) s),
  'events', (SELECT coalesce(json_agg(e), '[]') FROM (
    SELECT id, case_id, seq, kind, text, from_status, to_status, actor_reviewer_id, actor_name, occurred_on, occurred_at
    FROM case_events ORDER BY id) e));
SQL
```

3. Count in the Toaster and make the dry run. The numbers have to agree. A refusal names the place in the file and the rule; then nothing is imported, the export is deleted as in step 8, and the Toaster is started again as it was.

```sh
sudo -u postgres psql -X -d uzsu_feedback_test <<'SQL'
SELECT route_key, closed_on IS NULL AS open, anonymous, count(*) FROM cases GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;
SELECT (SELECT count(*) FROM submitters) AS senders, (SELECT count(*) FROM case_events) AS events;
SQL
sudo -u raisbobo -i sh -c 'cd ~/app && npm run -s import:toaster -- ~/toaster.json'
```

4. Import. The counts are those of the dry run.

```sh
sudo -u raisbobo -i sh -c 'cd ~/app && npm run -s import:toaster -- ~/toaster.json --apply'
```

5. Start the Toaster in handover. From here on it only leads to Rais. Its own DEPLOY, "Handover to another bot", says what it does. The count has to be 1 before the start.

```sh
echo 'HANDOVER_BOT=uzsu_raisbobo_bot' | sudo -u feedbackbot tee -a /home/feedbackbot/app-test/.env > /dev/null
sudo grep -c '^HANDOVER_BOT=uzsu_raisbobo_bot$' /home/feedbackbot/app-test/.env
sudo -u feedbackbot -i pm2 start uzsu-feedback-bot
```

6. Wait for the cards. The tick of each minute sends them. Go on when both numbers are 0. When `cases` stays above 0, the members of a group could not be read (`feedback_members_unread` in the log), and UzSU Global has the cards of that group for now. Repair that before going on. When only `cards` stays above 0, a card could not be sent and the operator is told.

```sh
sudo -u postgres psql -X -d raisbobo <<'SQL'
SELECT (SELECT count(*) FROM feedback_cases WHERE delivery_pending) AS cases, (SELECT count(*) FROM feedback_copies WHERE delivery_pending) AS cards;
SQL
```

7. Mark the new cards as reminded, or each case that has waited for 3 days gets its reminder at 09:00. Then compare the counts with step 3.

```sh
ids=$(sudo -u postgres psql -XAtq -d uzsu_feedback_test -c "SELECT string_agg(quote_literal(id), ',') FROM cases")
sudo -u postgres psql -X -v ON_ERROR_STOP=1 -d raisbobo <<SQL
UPDATE feedback_copies c SET reminded_seq = coalesce((SELECT max(e.seq) FROM feedback_events e
  WHERE e.case_id = c.case_id AND e.kind IN ('STATUS_CHANGE', 'PUBLIC_REPLY', 'INTERNAL_NOTE')), 0)
  WHERE c.message_id IS NOT NULL AND c.case_id IN ($ids);
SELECT route, closed_on IS NULL AS open, anonymous, count(*) FROM feedback_cases WHERE id IN ($ids) GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;
SQL
```

8. Delete the export.

```sh
sudo rm /home/raisbobo/toaster.json
```

Take Rais out of the confidential group first, so that nobody there presses a card of a case that is about to go. The way back deletes the imported cases with their senders, events and cards from the database and starts the Toaster with its old setting. What people did with these cases in Rais is lost. The first query counts it by kind, to compare with the same count in `case_events` of the Toaster, and a case withdrawn in Rais would be open there again. Stop the Toaster first, delete the export if it is still there, and start the Toaster without `HANDOVER_BOT` last (the last block). Its cards have no buttons after the handover until each case is touched again. The cards of Rais stay in Telegram with buttons that answer "Not available", so delete them by hand.

```sh
ids=$(sudo -u postgres psql -XAtq -d uzsu_feedback_test -c "SELECT string_agg(quote_literal(id), ',') FROM cases")
sudo -u postgres psql -X -v ON_ERROR_STOP=1 -d raisbobo <<SQL
SELECT kind, count(*) FROM feedback_events WHERE case_id IN ($ids) GROUP BY 1 ORDER BY 1;
BEGIN;
DELETE FROM feedback_cases WHERE id IN ($ids);
DELETE FROM feedback_senders s WHERE NOT EXISTS (SELECT 1 FROM feedback_cases c WHERE c.sender_id = s.id);
COMMIT;
SQL
```

```sh
sudo -u feedbackbot sed -i '/^HANDOVER_BOT=/d' /home/feedbackbot/app-test/.env
sudo -u feedbackbot -i pm2 start uzsu-feedback-bot
```

### Chat reminders tick

The `chat_reminders` timer runs inside the bot process every minute, including once at startup, and needs no configuration or extra process. Each tick claims up to 20 active reminders that are due, sends the text as `⏰ <text>` to the chat and topic of the reminder (a private reminder goes to the person's private chat, which needs the person to have started the bot), and marks it `sent`. A repeat moves to its next Berlin wall-clock time instead. A claim older than 10 minutes is taken over by the next tick (a crashed tick). A reminder more than 6 hours past due (the bot was down) is not sent: a one-time reminder ends as `missed`, a repeat skips to its next time. A send that fails 3 times ends as `missed`; a chat the bot can no longer write to (Telegram 403, or chat not found) ends the reminder as `canceled`. Run one instance only, as for every other timer.

## 3. Start and update with PM2

First start:

```sh
cd ~/app
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup                   # prints one sudo command; run it once
```

Later releases, after step 2 (a release that applied a migration stopped the bot before it, so this starts it again once the migration succeeded):

```sh
pm2 restart uzsu-raisbobo
```

Right after the build that brings `20261224100000_answer_source_chats` is up, and again after every upgrade that follows a rollback to a build from before it, mark the answers the older build stored after the migration. Until then their text stays open to a person who left the chat it was drawn from. The script changes unmarked rows only and may be repeated; an answer the older build stored without a page stays unmarked.

```sh
npx prisma db execute --file scripts/mark-answer-sources.sql --schema prisma/schema.prisma
```

Run exactly one instance. Two processes polling the same token conflict, and the rate limits live in the memory of one process. Conversation history is read from the stored messages (last 7 days per person, chat and topic), so a restart keeps it; pending actions survive in the database.

The bot asks Telegram for `message`, `edited_message`, `callback_query`, `my_chat_member`, `poll`, `poll_answer` and `chat_member` updates (`allowed_updates` is passed on every start); `chat_member` feeds the group membership register and the door whether or not the door is on. An edited message only updates the stored text of the message and is never answered. Channel posts, inline queries and business messages are never delivered, so they are never answered.

At startup, before polling begins, every action still marked running is left over from a stopped process (rows with no claim time, from before the second migration, included): it is marked `interrupted`, its payload is cleared, and its card shows "Interrupted, nothing confirmed. Check Linear before asking again." The Linear change may or may not have happened, so the asker checks Linear before asking again. Every `job_runs` row still `running` is deleted at the same point, so a claim cut off by the stop never blocks the next run; `failed` and `finished` rows stay: a failed mail slot is retried only inside its own Berlin hour, a failed brief or Notion sync only on the same day, and a finished run never runs again. The scheduled timers start only after the database is connected, the recovery above is done and the bot is initialised; each job's startup tick runs under the same in-flight guard as its interval ticks, so a slow startup run turns the next interval tick into a no-op.

When a Notion token is set, the search index is loaded from `knowledge_pages` at startup, and every Notion listing and every sync runs inside the knowledge tick: it ticks every 10 minutes, the first tick when the timers start, in the background, so a slow first sync never delays the bot, and the in-flight guard runs one tick at a time, so no two listings or syncs overlap. While no listing is applied, a tick reads the pages table first, at any time: an empty table gets the claimed sync at once, a filled one one Notion listing, with no database write and no claim. Members see no Notion page after a restart until the first accepted listing: that tick listing, retried on every tick while none is applied, or a sync's listing. A failed listing (`knowledge_startup_listing_failed`) or an empty one is retried on the next tick, and a failed empty-table sync is retried on the next tick while no listing is applied, or, once its listing was applied, by the usual same-slot retry; either retry needs the claim's `failed` status to be recorded. Otherwise the sync runs at most once per Berlin two-hour slot (even Berlin hours), with no hour gate. The pages table and the index hold Notion text; the log lines carry counts only.

When `config/mailboxes.json` exists, the mail watch ticks every 5 minutes. Each mailbox of each run slot (`YYYY-MM-DD@HH`, one per hour in `MAIL_WATCH_HOURS`) has its own claim in `job_runs` (`mail:<date>@<HH>:<LABEL>`), so a healthy mailbox runs once per slot and a failing one never blocks the others. A failed mailbox moves its claim to `failed`: a later tick inside the same Berlin hour retries it with one conditional update, and after that hour the `failed` row stays and blocks the slot. A start after a slot's hour whose mailbox was never claimed runs it once, so a late restart can send two slots' summaries in one go. A reader whose membership lookup failed rather than being refused fails that mailbox attempt, with no fetch and no cursor move, so the same hour retries it. A new mailbox's first run reads the last 24 hours; a changed IMAP `UIDVALIDITY` resets the position to the last 24 hours the same way. A message whose own body read fails is recorded as owed and the mail behind it is summarised in the same run. An owed message is read again each run; it is reported as unreadable once its own read has failed in three runs in which a text was read after it. A run that reads no text gives nothing up; it fails its claim and is retried inside the slot hour while mail is unread or owed without a counted failure. At most 50 messages are owed; beyond that the cursor holds. A summary already accepted by Telegram can be sent again when the cursor write after it fails and the same hour retries. When a body read finds another `UIDVALIDITY` than the listing, the batch is discarded before any delivery or cursor write and the run is retried. Mail is opened read-only and nothing of a message is stored.

Every minute, and once at startup, the bot expires confirmation cards nobody answered within an hour, interrupts actions that have been running for more than 5 minutes in the same way (an action whose Linear call has already started is never interrupted; a run makes no Linear call when its row was interrupted meanwhile or its claim is already 5 minutes old, and interrupts the row itself in the second case), deletes actions that resolved more than 24 hours ago, and forgets conversations idle for more than 30 minutes (this happens first, so a database failure in the sweep cannot keep them). A card whose asker is no longer allowed expires or is interrupted without an edit.

Logs: `pm2 logs uzsu-raisbobo`. The Anthropic SDK's own logging is switched off in code, so `ANTHROPIC_LOG` has no effect. The bot and the smoke check refuse to start when `DEBUG` is set at all, because the debug output of Prisma and grammY prints message content to stderr outside the logger. Log lines carry event names, counts, and error classes, codes and HTTP statuses only: no names, Telegram ids, usernames, chat ids, message text, tool payloads or keys. Install `pm2-logrotate` if it is not already active on the host.

Events worth knowing:

| Event | Meaning |
|---|---|
| `answered` | A question was answered by the model; carries the model id and the number of tool rounds. |
| `action_proposed` | A write tool posted a confirmation card; carries the kind. |
| `action_done`, `action_failed` | The asker pressed Do it and Linear accepted or refused the change. |
| `rate_limited` | Someone passed 30 model calls in an hour (each call of a tool loop counts) and got the fixed line. |
| `budget_reached` | The month's stored exec-pool cost reached `MONTHLY_BUDGET_USD`; no exec model calls until the month turns. |
| `member_budget_reached` | The month's stored member-pool cost reached `MEMBER_MONTHLY_BUDGET_USD`; members get the fixed line until the month turns, execs are unaffected. |
| `tool_rounds_capped` | The model kept calling tools past 6 rounds; the asker got the fixed line. |
| `model_refused`, `model_cut_off` | The model refused, or ran out of output tokens or context. |
| `model_call_failed` | The Messages API failed; the line carries the error class and status. 429 and 5xx get a friendly retry line. |
| `stranger_answered` | A person with no access wrote in private and got the fixed greeting; carries no id, name or text. |
| `stranger_record_failed` | The records of a person without access could not be read, so no greeting was sent; carries the error class. Checked again after a minute. |
| `stranger_answer_failed` | That greeting could not be sent (for example the bot is blocked); carries the error class and code. Not retried. |
| `membership_check_failed` | `getChatMember` failed; the person was treated as not allowed (fail closed). |
| `membership_chat_unreachable` | Telegram refused a membership check because the bot is not in this access chat, the chat id is wrong, or the group moved to a new id. A warning with the group key, at most once an hour per chat; the person was treated as not allowed. |
| `group_id_changed` | A registered group became a supergroup and got a new Telegram id. The owner got a private message with both ids. By hand: replace the old id in `config/access.json` (groups and `memory.exclude`) and `.env`, move the rows of the old id if they are wanted (`chat_messages`, `group_memberships`, `chat_reminders`, `saved_facts`), then restart. A restart before that makes the bot leave the new group. |
| `group_id_change_notice_failed` | The message about a changed group id did not go out; it is sent with Telegram's second service message, or not at all. Look for `group_id_changed`. |
| `card_post_failed`, `card_edit_failed` | A confirmation card could not be posted (the action was dropped) or edited. |
| `pending_finish_failed`, `payload_clear_failed` | After a Linear change the outcome or the payload clearing could not be stored. The card still shows the outcome; a row left running is marked `interrupted` by the sweep after 5 minutes, and rows older than 48 hours are deleted by the sweep (a missed sweep keeps them longer). |
| `access_lost` | The asker lost access while a question was being answered; the answer stopped with no further model call, typing or reply. |
| `action_dropped_access_lost` | The asker pressed Do it but no longer held the role the press ran with right before the first Linear write (lost access, a changed role, or a failed membership lookup); nothing was written, the action is `cancelled` and the card is left as it was. |
| `actions_interrupted` | At startup, actions left running by a stopped process were marked `interrupted`; carries the count. |
| `press_answer_failed` | A button press could not be answered (for example an old query); the change it started runs anyway, without waiting for the answer. |
| `action_interrupted_before_dispatch` | The claim was 5 minutes old when its Linear call was about to start; no Linear call, the action is `interrupted`. |
| `action_dropped_not_running`, `pending_read_failed` | Right before the Linear call the action was no longer running (recovery interrupted it) or could not be read; no Linear call, no card edit. |
| `linear_issue_list_capped` | An issue list reached the 500-issue scan limit; the soonest-due issues among those 500 were shown. |
| `tool_failed` | A tool failed, for example because Linear was out of reach or rejected the request; `tool` names it, `reason` holds Linear's code. The model got an error result. |
| `summary_held` | A chat summary was not made because the question also needed other lookups; the answer goes on without it. |
| `usage_record_failed` | A usage row could not be stored. The answer stops with the fixed failure line, and every later question gets that line without a model call until the held rows are written, oldest first. |
| `left_unknown_chat` | The bot was added to another group or channel and left it. |
| `sweep` | One sweep expired cards, interrupted stranded actions or deleted old actions; carries the `expired`, `interrupted` and `purged` counts. |
| `conversations_swept` | The minute's sweep removed deleted Mini App conversations for good after 10 minutes; carries the conversation, message and page counts. |
| `conversation_sweep_failed` | That sweep failed; carries the error class. The next minute tries again. |
| `conversations_evicted` | The sweep forgot conversations idle for more than 30 minutes; carries the count. |
| `brief_sent` | The morning brief (scheduled or `/brief`) went out; carries the overdue, due-today, stuck, pull-request, failing-CI and down-health counts. |
| `brief_failed` | Building or sending the brief failed; carries the error class. The claim is marked `failed`, so a later tick the same day retries. |
| `brief_finish_failed` | The brief went out but recording it failed; carries the error class. The claim stays `running`, so no tick repeats the brief. |
| `knowledge_sync` | Count summary of one Notion sync, written only when a run reaches its report step, after its reads, writes and deletes; carries the workspace (`DE` or `UK`) and the listed, read, unchanged, published, deleted and failed counts, never a title or page text. A run with a failed page or link write writes this line and then fails (`knowledge_sync_failed`), so the line can precede a failed run; a run whose delete fails stops before this line. |
| `knowledge_sync_empty` | The Notion listing came back empty while the pages table still had rows and the probe of one stored page did not prove access is gone; carries the row count. The rows are kept and the run fails, so a later tick retries. |
| `knowledge_sync_all_refused` | Every page read in one run was refused with 403 or 404; carries the page count. Nothing is deleted and the run fails, so one mistaken answer cannot empty the table. |
| `knowledge_sync_failed` | Listing the Notion pages failed, the run was empty or all refused, a web link write, a page write or a delete failed (each write also logged on its own, see `knowledge_publish_write_failed` and `knowledge_page_write_failed`), or the sync claim could not be stored or marked failed; carries the error class. The claim is marked `failed`, so a later tick the same day retries. The retry depends on that status being recorded: when marking the claim failed fails too (a second `knowledge_sync_failed`), the claim stays `running` and no tick retries it that day; the next start deletes `running` claims. |
| `knowledge_sync_delete_failed` | A delete of stored pages failed in a run whose page write had already failed; carries the error class. The run fails with the page write (`knowledge_sync_page_write_failed`) and the claim is retried, as long as its `failed` status is recorded (see `knowledge_sync_failed`). |
| `knowledge_publish_write_failed` | Writing one page's web link (clear, relink or first publish without a re-read) failed; carries the error class. The sync goes on with the other pages, then fails, and the claim is retried as long as its `failed` status is recorded; the listing keeps the page hidden from members while its stored link differs from the listed one. |
| `knowledge_page_write_failed` | Storing a page whose re-read succeeded failed; carries the error class. The old row stays, the sync goes on with the other pages, then fails, and the claim is retried as long as its `failed` status is recorded; the listing keeps the page hidden from members while its stored link differs from the listed one. |
| `knowledge_startup_listing` | The listing a tick takes over a filled pages table while no listing is applied (the first tick after a start, then every tick until one is applied) returned; carries the listed count and whether it was applied (an empty listing is not). |
| `knowledge_startup_listing_failed` | That listing failed; carries the error class. Members see no Notion page until the next tick's listing or a sync's listing is applied. |
| `knowledge_startup_failed` | A tick could not read the pages table while no listing is applied; carries the error class. The tick goes on as over a filled table: one listing, then the claimed run at or after the sync hour. |
| `mail_watch` | One mailbox's summary went out; carries the label, the message count, the delivered, undelivered (403) and failed counts, and the unreadable-message count. Never a subject or a piece of mail text. |
| `mail_watch_stalled`, `mail_watch_uidvalidity_reset` | A run read no text and left mail unread or owed without a counted failure (carries the label, the listed and owed counts and whether the owed limit holds the cursor), or the mailbox was renumbered between the listing and a body read and the batch was discarded. |
| `mail_watch_skipped` | A mailbox had no eligible destination (no reader passes the access rule and no group topic); carries the label and the message count. The cursor moves and no body is read. |
| `mail_watch_deferred` | A batch was deferred: held only by other calls in flight on the spend pool (`budget_held`), or exec usage could not be stored (`usage_unrecorded`). Logged at info, with no notice sent and the cursor unmoved; carries the label, the reason and the covered count. The mailbox run is marked failed, so a later tick in the same Berlin hour retries it. |
| `mail_watch_mailbox_failed` | Reading one mailbox failed; carries the label and the error class. The other mailboxes still run; the claim is marked `failed`, so a later tick in the same Berlin hour retries it and one after the hour leaves it. |
| `mail_watch_delivery_failed` | Sending one summary failed for a reason other than a 403; carries the label and the error class. The summary is not retried. |
| `mail_watch_failed` | A mail watch tick failed outside one mailbox's run; carries the error class. |
| `tool_call` (debug) | One tool call; carries the tool name, or `unknown_tool` for a name that is not one of the bot's tools. |

### Stop alert

The bot writes the current time to its heartbeat file every minute, from the same event loop that serves Telegram, so a stuck loop stops the heartbeat; a failed write is logged and never stops the bot. `dist/health/stopAlertMain.js` runs outside the bot, from the `raisbobo` user's crontab every 5 minutes. It sends the owner one Telegram message when `pm2 jlist` does not show `uzsu-raisbobo` as online, or when the heartbeat is older than 5 minutes or missing, and one message when the bot is back. A `pm2` call that fails (missing executable, timeout, unreadable output) is not a stop on its own: a fresh heartbeat counts as healthy, a stale or missing one counts as a stop, but it never confirms a recovery. "Rais is back" is sent only when `pm2` lists the bot online and the heartbeat is newer than the recorded stop. The state (`ok` or `stopped`, with its time) is kept in a small file written atomically before the message is sent, so an incident is announced once; when the state cannot be written nothing is sent and the log shows the failure (exit code 1), and a message Telegram did not accept restores the previous state so the next run tries again. An unreadable state file prints a line to the log and sends no recovery message. The script exits with code 2 and a fixed message, before any request, when `NODE_DEBUG` is set or `NODE_OPTIONS` contains `--trace`, since those print request URLs, which hold the bot token. The `pm2` child gets only `PATH`, `HOME` and `PM2_HOME`, never the secrets of `.env`. The script reads `BOT_TOKEN` from `.env`, never prints it and prints only the action taken.

Install once, after the release that contains the script is unpacked and built, as the `raisbobo` user:

1. Find the absolute paths of `node` and `pm2` in the same login shell the cron job will use, and write them down: `sudo -u raisbobo -i`, then `command -v node` and `command -v pm2`.
2. Open `crontab -e` and add the block below. `<node-dir>` is the directory of the `node` path from step 1 (for example `/home/raisbobo/.nvm/versions/node/v22.x.x/bin`): `pm2` starts with `#!/usr/bin/env node`, which cron's short `PATH` cannot resolve otherwise. `<node>` and `<pm2>` stay absolute paths.

```
PATH=<node-dir>:/usr/local/bin:/usr/bin:/bin
*/5 * * * * cd /home/raisbobo/app && flock -n /home/raisbobo/stop-alert.lock env PM2_BIN=<pm2> <node> --env-file=.env dist/health/stopAlertMain.js >> /home/raisbobo/stop-alert.log 2>&1
```

3. Check delivery once, in `~/app`: `<node> --env-file=.env dist/health/stopAlertMain.js --test`. It sends "Rais stop alert test: delivery works." to the alert recipient and exits non-zero when Telegram does not accept it.

`flock -n` skips a run while the previous one still holds the lock, so two runs never decide on the same state. The first bot start after the release creates the heartbeat file; install the cron line after that start, or the first run reports a missing heartbeat. Stop the alert by removing the cron line. A planned `pm2 stop` also alerts; remove the line or expect the two messages.

### Smoke check

A few seconds after the restart, still as `raisbobo` in `~/app`:

```sh
npm run smoke
```

It reads `.env` as the bot does, prints one `PASS` or `FAIL` line per check, plus `INFO` lines that never fail, and exits non-zero when any check fails. It sends, edits and deletes no Telegram message, opens each mailbox read-only without fetching a message, and writes nothing to the database, to Linear, to Notion or to a mailbox. The Anthropic check is one real call with the bot's own system prompt and tools, `max_tokens` 256 and effort `low` (a fraction of a cent; the smoke check has no database, so the cost is printed as an info line and not recorded in the spend pools, and it counts against the Anthropic workspace limit). Tokens, keys and the database URL never appear in its output, errors included.

| Check | Passes when |
|---|---|
| `environment` | every required variable is set and well-formed; a failure names the variables, never values |
| `config files` | the files load through the same loader the bot starts with: `config/people.json` is present and valid, `config/knowledge.md` and `config/knowledge.members.md`, when present, are within their size limit, `config/access.json`, when present, is valid, and `config/mailboxes.json`, when present, is valid for the register in force; the detail line says `mailboxes off` or `mailboxes N configured`, and `access register on` or `access register off (fallback)` |
| `telegram getMe` | Telegram accepts the token |
| `group membership` | the bot is an administrator (or the owner) in `GROUP_CHAT_ID`; a plain member fails, because Telegram answers `getChatMember` about other people only to administrators (see section 5) |
| `database reachable` | `SELECT 1` answers |
| `database migrations` | every directory of `prisma/migrations` is finished in `_prisma_migrations` |
| `linear viewer` | Linear accepts the API key |
| `github access` | only when `GITHUB_TOKEN` and `GITHUB_REPOS` are set: the token reads the first configured repository |
| `notion access DE`, `notion access UK` | one line per configured workspace: its token lists the pages shared with that integration, and the detail gives the page count |
| `mail login <LABEL>` | only when mail is configured, one per mailbox: a read-only IMAP login with that mailbox's credentials succeeds; no message is fetched and nothing is changed |
| `anthropic call` | one small Messages API call with `MODEL_DEFAULT` succeeds |
| `anthropic prompt cache` (INFO) | prints the cache write and read tokens of that call; a second run within five minutes should show a cache read when the prompt is long enough to cache |
| `anthropic smoke cost` (INFO) | prints the cost of that call in micro-USD; it is not recorded in the spend pools and it counts against the Anthropic workspace limit |

A `FAIL` on the migrations line means `npx prisma migrate deploy` has not run for this release.

## 4. Backups

The database holds no mail content. It holds the stored chat messages and saved facts (see the privacy note in the README) and state that cannot be rebuilt from Telegram or Linear: the usage rows feed the monthly budget, the action log is an audit trail, the reminder tables hold the reminder, mute and snooze state, and with the member chat door on, `members` (who got a welcome, who pressed Done, pending reminders) and `scheduled_deletions` (messages the sweep still has to delete). Rows of members who left are purged after 90 days. Restoring an old dump brings back old Done states and deletions, so restore the newest one. The host's nightly backup covers it: `/etc/cron.d/uzsu-pg-backup` runs `/usr/local/sbin/uzsu-pg-backup.sh` at 02:40 UTC, which dumps `raisbobo` with the sibling databases into `/var/backups/uzsu-postgres/raisbobo/raisbobo-day-<DD>.dump` (custom format, mode 600, one slot per day of the month, each dump checked with `pg_restore --list` before it replaces the slot) and logs to `/var/log/uzsu-pg-backup.log`. The dumps stay on the host; there is no off-site copy yet. Losing the usage rows of the current month only resets the budget guard; the Anthropic workspace limit still holds. Losing `mail_cursors` only makes the next mail run read the last 24 hours again, and a slot already sent stays claimed in `job_runs`. Losing `sent_reminders` or `issue_mutes` makes reminders that already went out, and tasks people stopped or finished, come back.

## 5. Telegram setup

### Bot in BotFather

1. `/newbot`: name `RaisBobo`, a username of your choice; copy the token into `.env`.
2. Groups: `/setjoingroups` stays enabled, because the bot has to be added to the Superheroes group. It leaves every other group or channel it is added to, without posting (with the member chat door on, a group first gets the one-line wrong-door message).
3. Privacy: leave `/setprivacy` on `Enabled`. As a group administrator the bot receives every group message anyway (Telegram turns privacy mode off for administrators), and it ignores, in code, every group message that does not mention it or reply to it. Nothing of an ignored message is stored or logged.
4. Optional, `/setcommands`:

```
start - What RaisBobo does
deep - Ask with more thinking (slower)
tasks - Your open Linear tasks, soonest deadline first
whatsnew - What is new in Rais
help - What this bot does
pause - Pause reminders for a few days
resume - Switch reminders back on
```

With `REMINDERS_MODE=all` and `config/departments.json` in place the bot writes the group menu itself at every start, where they differ, and the private menus (every exec: `start, deep, brief` for brief recipients, `tasks, whatsnew, help`; other private chats and all groups: `whatsnew`) whether or not that file exists; this step is then only needed for the profile.

### Group

1. Add the bot to the Superheroes group and make it an administrator with the rights of the reminder boards (pin messages and delete messages, see the reminders section). Telegram guarantees `getChatMember` answers about other people only to administrators, and the access check asks it about every asker. In every other group of the register the bot is an administrator with every right turned off, except the members chat shared with the door, where only "Delete messages" is on (see the door section).
2. Find the group's chat id (a negative number, `-100` followed by the number in a `https://t.me/c/<number>/...` link) and set it as `GROUP_CHAT_ID`.
3. Check with a real message from an allowlisted person: a mention of the bot in a topic is answered in that topic as a reply; a message without a mention gets nothing; a press of Do it by another allowed person shows a short toast and changes nothing; a press by anyone else gets no toast and leaves no trace.

### Member chat door (replaces Do'ppi Doorman)

RaisBobo greets new members of the UzSU Germany member chat, takes their Done button, sends the 48 hour reminder and tidies up, as Do'ppi Doorman did. It is off until `MEMBER_GROUP_CHAT_ID` is set.

Environment variables (all in the server-side `.env`, see `.env.example`):

- `MEMBER_GROUP_CHAT_ID`: the member chat id, a negative number other than `GROUP_CHAT_ID`. Unset means the door is off and nothing else changes.
- `LINK_FORM`, `LINK_NOTION`, `LINK_INFOCOM_TEAM`, `LINK_OPERATIONS_TEAM`, `LINK_INFOCOM_CONTENT`, `LINK_IT_TEAM`: required when the door is on; each an `https://` URL without spaces, quotes or angle brackets. Copy the values from the Doorman's `.env`.
- `REMINDER_HOURS`: only 48 is accepted, and unset means 48, because the reminder text says two days and 48 hours. Any other value stops the start with a config error.
- `WACHTER_USER_ID`: optional, the old Wachter bot's Telegram user id; its departure gets a farewell line.
- `OBSERVER_USER_IDS`: optional, comma-separated Telegram user ids the door ignores completely.

There are no config files for the door.

Required rights in the member chat: add RaisBobo as an administrator with only "Delete messages" turned on. Telegram sends `chat_member` updates (joins and leaves) only to an administrator, and the bot deletes welcomes, reminders, thanks lines and goodbyes. This holds even when the chat is a `members` group of the register: only "Delete messages" stays on. RaisBobo does not need to pin in the member chat. RaisBobo asks Telegram for `chat_member` updates always, door on or off, because joins, leaves and messages feed the group membership register; the Superheroes group needs no extra right for it.

Behaviour to expect: in the member chat RaisBobo does the door work. When the register lists that chat as a `members` group, addressed text there (a mention, or a reply to RaisBobo's own answer) is answered by the member tier; a reply to a door message is not a question, and the ids of RaisBobo's answers are kept in memory, so after a restart only a mention works for older answers; otherwise it takes no questions there. In a group that is neither chat it posts one "wrong door" line and leaves; a channel gets nothing. `/pending` works in a private chat for current administrators of the member chat; `/start` stays RaisBobo's own.

Cutover order (never both bots at once). Do the environment first: while `MEMBER_GROUP_CHAT_ID` is unset, RaisBobo treats the member chat as an unknown group and leaves it silently.

1. Deploy the release (`prisma migrate deploy` creates `members` and `scheduled_deletions`, and `20261211120000_door_cleanup_ledger` adds the ledger columns). Do not restart yet.
2. Stop the Doorman first: `pm2 stop uzsu-welcome-bot` as the `welcomebot` user. Do not delete it yet, so it stays available for rollback. Both bots in the member chat would greet every member twice, and rows it writes after the copy are lost.
3. Stop the old RaisBobo process too: `pm2 stop uzsu-raisbobo` as the `raisbobo` user. A running process without `MEMBER_GROUP_CHAT_ID` would take the add event for an unknown chat and leave the member chat at once.
4. Set `MEMBER_GROUP_CHAT_ID` first, then the six links, `REMINDER_HOURS=48` (or leave it unset) and the optional ids in `.env`. Do not start yet.
5. Give RaisBobo access before it starts: add it to the member chat as an administrator with only "Delete messages" turned on. Confirm it: `getChatMember` for the bot in the member chat must show status `administrator` with `can_delete_messages` true. Started without it, the first sweep is refused on every copied row and pushes still-deletable messages out by 24 hours, past Telegram's 48 hour deletion window.
6. Copy the Doorman's `members` and `scheduled_deletions` tables into the RaisBobo database (same column names; for example `pg_dump --data-only --table=members --table=scheduled_deletions` from the Doorman's database, restored into `raisbobo`). This is the default step, not optional: without it, scheduled deletions never run and the buttons the Doorman posted answer "This button is out of date." and the people behind them are missing from `/pending`. The copied rows are ownerless (no `user_id`, no thanks cutoff). RaisBobo cannot edit messages the Doorman posted; it deletes those younger than 48 hours when they come due and drops the rest from the ledger. Any Doorman message RaisBobo cannot delete or edit stays in the chat as residue. Empty `scheduled_deletions` before pointing `MEMBER_GROUP_CHAT_ID` at another chat: ledger rows carry no chat id.
7. Reconcile the copy before the start (one time, reviewed by a person). Two groups need it.

   Group A: copied members who have left (`left_at` set) or pressed Done (`done_at` set) may have Doorman welcome or reminder ids with no `scheduled_deletions` row; nothing would ever remove those messages. Group B: copied pending members (`left_at` and `done_at` both NULL). Telegram delivers a press on a button the Doorman posted to the Doorman, and it stops in step 2, so those buttons are dead. Group B gets a RaisBobo reminder with a working Done button instead. Their Doorman welcome stays in the chat: a pending welcome is not cleaned up until the member presses Done or leaves, and its button no longer works. The Doorman reminder, when there is one, is queued for deletion.

   Run the dry-runs first and read every row. Group A:

   ```sql
   SELECT m.user_id, ids.message_id, ids.kind
   FROM members m
   CROSS JOIN LATERAL (VALUES (m.welcome_message_id, 'welcome'), (m.reminder_message_id, 'reminder')) AS ids(message_id, kind)
   WHERE (m.left_at IS NOT NULL OR m.done_at IS NOT NULL)
     AND ids.message_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM scheduled_deletions d WHERE d.message_id = ids.message_id);
   ```

   Group B:

   ```sql
   SELECT user_id, reminder_message_id, reminder_claimed_at, reminder_due_at
   FROM members
   WHERE left_at IS NULL AND done_at IS NULL;
   ```

   Then count the ids the two inserts should add, the distinct union of both groups without ids already queued, and the Group B rows:

   ```sql
   SELECT
     (SELECT count(DISTINCT c.message_id) FROM (
        SELECT ids.message_id FROM members m
        CROSS JOIN LATERAL (VALUES (m.welcome_message_id), (m.reminder_message_id)) AS ids(message_id)
        WHERE (m.left_at IS NOT NULL OR m.done_at IS NOT NULL) AND ids.message_id IS NOT NULL
        UNION
        SELECT reminder_message_id FROM members
        WHERE left_at IS NULL AND done_at IS NULL AND reminder_message_id IS NOT NULL
      ) c WHERE NOT EXISTS (SELECT 1 FROM scheduled_deletions d WHERE d.message_id = c.message_id)) AS expected_inserts,
     (SELECT count(*) FROM members WHERE left_at IS NULL AND done_at IS NULL) AS expected_updates;
   ```

   When the lists are right, run the statements inside a transaction that stays open (the block ends without a commit):

   ```sql
   BEGIN;

   -- Group A: ownerless ledger rows due now
   INSERT INTO scheduled_deletions (message_id, delete_at, user_id, thanks_until)
   SELECT ids.message_id, now(), NULL, NULL
   FROM members m
   CROSS JOIN LATERAL (VALUES (m.welcome_message_id), (m.reminder_message_id)) AS ids(message_id)
   WHERE (m.left_at IS NOT NULL OR m.done_at IS NOT NULL)
     AND ids.message_id IS NOT NULL
   ON CONFLICT (message_id) DO NOTHING;

   -- Group B, part 1: queue the Doorman reminder (must run before the reset)
   INSERT INTO scheduled_deletions (message_id, delete_at, user_id, thanks_until)
   SELECT reminder_message_id, now(), NULL, NULL
   FROM members
   WHERE left_at IS NULL AND done_at IS NULL AND reminder_message_id IS NOT NULL
   ON CONFLICT (message_id) DO NOTHING;

   -- Group B, part 2: make the first sweep send RaisBobo's own reminder
   UPDATE members
   SET reminder_message_id = NULL, reminder_claimed_at = NULL, reminder_due_at = now()
   WHERE left_at IS NULL AND done_at IS NULL;
   ```

   Compare the reported counts: the two `INSERT` counts together must equal `expected_inserts`, and the `UPDATE` count must equal `expected_updates`. If anything differs, run `ROLLBACK;` and review again. If the counts match, run:

   ```sql
   COMMIT;
   ```

   or, to discard everything:

   ```sql
   ROLLBACK;
   ```

   The first sweep then deletes each queued message inside Telegram's 48 hour window, or logs it as abandoned and drops the row, and sends each Group B member a RaisBobo reminder with a working Done button. Doorman messages RaisBobo cannot delete or edit stay in the chat as residue.
8. Start the release: `pm2 start uzsu-raisbobo` (or restart it with `--update-env`). RaisBobo posts an introduction when it is added to a group, not when it starts.
9. Check with a real join: one welcome, the Done button edits it to a thanks line, `/pending` lists the person before Done. Check a second case: an imported pending member receives a RaisBobo reminder on the first sweep, and its Done button works (thanks line, then the member leaves `/pending`).
10. Only after both checks in step 9 pass, the imported case on a pending member whose Doorman reminder had already been sent: `pm2 delete uzsu-welcome-bot` and remove the Doorman from the member chat so it cannot start again.

### Rollback

`pm2 stop uzsu-raisbobo`. Nothing else depends on the bot; the database can stay, and a later start continues where it stopped. Unanswered cards expire at the next sweep after the start.

If the member chat door was cut over, also restart the Doorman (`pm2 start uzsu-welcome-bot` as the `welcomebot` user) and, if it was already deleted or removed, re-add it to the member chat and start it from its own directory. Never run both bots in the member chat at once.

## 6. Operating notes

All statements run as the `raisbobo` role against the `raisbobo` database.

**Spend this month** (Europe/Berlin calendar month, in USD):

```sql
SELECT model, count(*) AS responses, sum(cost_micro_usd) / 1e6 AS usd
FROM usage_records
WHERE at >= date_trunc('month', now() AT TIME ZONE 'Europe/Berlin') AT TIME ZONE 'Europe/Berlin'
GROUP BY model;
```

**Recent outcomes of confirmation cards:**

```sql
SELECT at, kind, action_id, step, linear_identifier, outcome FROM action_log ORDER BY at DESC LIMIT 20;
```

**Raise the budget for the rest of the month.** Set `MONTHLY_BUDGET_USD` (exec pool) or `MEMBER_MONTHLY_BUDGET_USD` (member pool) in `.env`, whichever ran out, raise the Anthropic workspace limit to match, and `pm2 restart uzsu-raisbobo`.

**Add or remove a person.** Edit `config/people.json` (and, with `config/access.json`, the register) and restart. Membership answers are cached for 60 seconds, so a Telegram membership change takes effect within a minute without a restart, and a person added to a group may wait as long.

- Without `config/access.json` (fallback): remove the person from the Superheroes group, which cuts access within a minute. Then, before the restart, clear every other reference to their id: `BRIEF_TELEGRAM_ID` in `.env` (the brief otherwise keeps going to them), their entry in the `readers` of every mailbox in `config/mailboxes.json` and in the `telegramIds` of every route in `config/application-routes.json` (the start is refused while either names someone missing from `people.json`). Remove them from `people.json` last and restart. To add a person: add the `people.json` entry, add them to the Superheroes group, restart.
- With `config/access.json`: access is not tied to the Superheroes group alone. A listed exec stays an exec while they are in any group of `kind` `exec`, and anyone in any listed group who is not an exec is served at the member tier, so membership in another exec group or in a members group keeps access. To revoke:
  1. Remove the person from every group the register lists, `exec` and `members` kinds alike (Superheroes, the other exec groups and every members group). This cuts access within 60 seconds.
  2. Remove their Telegram id from the register's `exec` list, and from `brief`, every `mail` reader list and `owner` if present (the start is refused while any of those names a person who is not an exec). Remove their id from the `telegramIds` of every route in `config/application-routes.json` too (the start is refused while a route names a non-exec).
  3. Remove them from `people.json` last: the start is refused while an id in `exec` has no entry there.
  4. `pm2 restart uzsu-raisbobo`.
  To add a person: add the `people.json` entry, add their id to the register's `exec` list, add them to an exec group, restart.

In both modes, a list may never be left empty: an empty `exec` list, mailbox reader list or route recipient list refuses the start. If the person is the only exec, the only reader of a mailbox or the only recipient of a route, add the replacement first. To retire that mailbox or route instead, remove its entry from `config/mailboxes.json` or `config/application-routes.json` (and, with the register, the mailbox label from `mail`); if it is the last entry, delete the file, since both files are optional and an empty one is refused.

**Rotate a key, the token or a mailbox password.** Replace the value in `.env`, `pm2 restart uzsu-raisbobo`, run `npm run smoke`.

**Add, remove or change a mailbox.** Edit `config/mailboxes.json` and the matching `MAIL_PASSWORD_<LABEL>` in `.env`, then restart. A new mailbox starts from the last 24 hours. Removing a mailbox leaves its old cursor and claim rows behind; they are never read again and can be deleted from `mail_cursors` and `job_runs` by label.
