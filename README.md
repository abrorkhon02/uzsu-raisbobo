# RaisBobo

The UzSU Germany assistant in Telegram. It answers questions and manages Linear for allowlisted UzSU executives, in the Superheroes group and in private chat. The contract is `docs/SPEC.md`; deployment is `docs/DEPLOY.md`.

## What it does

- **Access.** `config/access.json` (the access register) decides who RaisBobo serves. Executives (listed in the register and `config/people.json`, and currently in an exec group) get the full assistant. Other members of any configured UzSU group get the member tier: short Haiku answers about UzSU from the knowledge only, a daily request cap, no Linear, mail or brief. Everyone else gets no answer and no typing indicator; in a private chat, while the member tier is on, a person on no record who is in no configured group gets one fixed greeting a day with a link to join. In a group that is not configured the bot leaves at once without posting. Without the file, only `people.json` people in the Superheroes group are served, as before. Membership is checked live, cached for a minute, fail closed.
- **Group.** It answers only a mention of the bot or a reply to one of its messages, in the same forum topic, as a reply. Forwards, channel posts, edits, bots and inline-bot messages are ignored.
- **Answers.** Claude through the Messages API with a manual tool loop (at most 6 tool rounds). `claude-haiku-5-5` at low effort by default; `claude-sonnet-5-5` at medium effort for messages over 800 characters or starting with `/deep`. Plain text only, split at Telegram's 4096-character limit.
- **Linear.** Read tools (`list_issues`, `get_issue`, `list_teams`, `list_people`) run at once. Write tools (`set_due_date`, `set_state`, `assign`, `add_comment`, `create_issue`) only post a confirmation card whose text is built by code from the validated input. The change runs once, when the asker presses Do it within an hour.
- **Reminders.** Each person with a task due in three days, due today or overdue (the day after, then every third day) gets one private message from Rais in the morning, with the buttons Done, Got it, Tomorrow and Stop, and Go through them for several tasks. `REMINDERS_MODE` is `off` (default), `owner` or `all`. In `all` mode, with `config/departments.json`, it takes over the Deadline Goose: each task of a configured Linear board is posted in the group of that board (a topic per department, or the leadership group), with new-task notices, pinned boards, `/pause`, `/resume`, `/tasks`, `/board` and `/help`. Code in `src/reminders/`; the contract is the Goose takeover section of `docs/SPEC.md`.
- **Web search.** Both tiers can use Anthropic's server-side `web_search` tool (up to 5 searches per model call) while the asker has searches left for the Berlin day: `WEB_SEARCH_DAILY_PER_USER` per Telegram user, default 50, `0` turns it off. Searches are counted from the API's usage after each call, so one turn may pass the cap by at most one call's `max_uses`. Each search costs USD 0.01 and is added to the pool of the asker. A link in an answer stays clickable only if its address, query included, is one the search returned in the same turn.
- **Limits.** 30 model calls per person per rolling hour (each call of a tool loop counts), two monthly spend pools per Berlin calendar month (`MONTHLY_BUDGET_USD` for execs and everything but members, default 70; `MEMBER_MONTHLY_BUDGET_USD` for members, default 50), messages up to 4000 characters. Every response's token usage and cost is stored.
- **Privacy.** The bot keeps the text of the chat messages it receives (configured groups, and private messages only from people it serves) and of its own answers for 180 days, then a daily job deletes them. Chats listed in `memory.exclude` of `config/access.json` are never stored. Anyone can have their own message forgotten, execs can have others' in their exec groups forgotten, and edits update the stored text. The newest 100 messages of a chat, within the last 30 days, are the conversation context word for word, the 100 before them reach the model as a short summary, and both survive a restart. Saved facts stay until deleted. The owner's `/dev` messages stay until 30 days after the development session read them. The database otherwise holds pending actions, an action log, token usage and the daily member request counts. Logs carry event names and counts only, never message text. A voice or video message is read into text and never stored: by ElevenLabs (the default), or on our own server (`SPEECH_ENGINE=tinyasr`), where recordings in Uzbek, Russian, German and English leave it for nobody, while one taken for another language, or one the server fails to read or is too busy to read, goes once to ElevenLabs when its key is set.

## Development

```sh
npm ci
npm run typecheck
npm run lint
npm test                      # unit and bot tests; no network, scripted model, fake Linear
TEST_DATABASE_URL=postgresql://<user>@127.0.0.1:<port>/<db>?schema=public npm run test:db
npm run build
```

`npm run test:db` applies the migrations to the database named by `TEST_DATABASE_URL`, which must be on this machine, truncates its tables, runs the store tests and runs the bot suites a second time against the Prisma store.

## Layout

| Path | Contents |
|---|---|
| `src/app.ts` | Wiring: Telegram bot, access, assistant, tools, confirmation cards |
| `src/assistant.ts` | Budget and rate checks, model choice, the tool loop, conversation window |
| `src/tools/` | Tool definitions and validation, the tool runner, action payloads and card text |
| `src/services/actions.ts` | Confirmation cards: propose, press, expire |
| `src/bot/` | Group guard, message and button handlers |
| `src/linear/` | Linear GraphQL client |
| `src/model/` | Messages API client, system prompt, price table |
| `src/store/` | Store interface and the Prisma implementation |
| `src/copy.ts` | Every fixed line the bot says |
| `src/reminders/` | Deadline reminders (the Goose takeover): private run, people from the register, notices, boards, honks, pings, buttons, going through a list, commands |
| `src/runtimeConfig.ts` | The config loader shared by the bot start and the smoke check: people, fact sheets, access register, mailboxes |
| `src/smoke.ts` | Post-deploy check (`npm run smoke`) |
