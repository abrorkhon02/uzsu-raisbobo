# RaisBobo: slice 1 specification

RaisBobo is the UzSU Germany AI assistant in Telegram. Concept and decisions:
the "UzSU RaisBobo" concept doc (claude.ai artifact 47sV18eM44mT7kH2gr7Uag) and
decision entries 65, 78, 79 and 80 in `~/develop/_checkpoints/verify_uzsu-decisions.md`.

Slice 1 scope: RaisBobo answers questions and manages Linear for allowlisted UzSU
executives, in the Superheroes group and in private chat. Mail, calendar, Notion,
reminders and the other bots are later slices and are out of scope here. The
Deadline Goose keeps running unchanged.

## Stack

Same shape as the sibling bots (`uzsu-task-reminder-bot`, `uzsu-welcome-bot`):
Node >= 20.19, TypeScript (strict), grammY, Prisma with Postgres, pino, zod,
vitest, ESLint, PM2 in production. Claude through the official
`@anthropic-ai/sdk` (Messages API, manual tool loop). No other runtime
dependencies without a stated reason.

## Access: only UzSU people, everyone else gets silence

Access is decided in code, before any model call, on every update.

- `config/people.json` (server-only, gitignored; `config/people.example.json`
  committed) lists the people allowed to talk to RaisBobo: `name`,
  `telegramId` (number), optional `telegramUsername`, `linearEmail`.
- A person is allowed only when both hold:
  1. their Telegram user id is in `people.json`, and
  2. they are currently a member of the Superheroes group (`GROUP_CHAT_ID`):
     `getChatMember` status `creator`, `administrator`, `member`, or
     `restricted` with `is_member: true`. The answer is cached for 60 seconds
     per user. A failed or refused check denies (fail closed) and is not cached
     as an allow.
- Private chat from anyone not allowed: no reply at all, no typing indicator,
  no error. `/start` from a stranger gets nothing either.
- Groups: RaisBobo works only in `GROUP_CHAT_ID`. Added to any other group or
  channel, it leaves at once without posting.
- In the Superheroes group it answers only when the message mentions
  `@<bot username>` or replies to one of its messages, and only when the
  sender is allowed. Everything else in the group is ignored. Answers go to the
  same forum topic (`message_thread_id`) as a reply to the asking message.
- Inline buttons act only for the person who asked; other allowed people get a
  short toast; anyone else gets nothing. Nothing happens in either case.
- Forwarded messages, messages from channels, from bots and via inline bots are
  ignored.

## Conversation

- Context is kept in memory only, per (chat, topic, user): the last 12 turns,
  dropped after 30 minutes of silence. Nothing of the conversation is written
  to the database or the logs. A restart forgets it.
- Per-user rate limit: 30 model requests per rolling hour. Over the limit, one
  fixed line from `copy.ts`, no model call.
- Messages longer than 4000 characters are refused with a fixed line.
- Model output is sent as plain text (no parse mode), split at Telegram's 4096
  character limit. The model never produces markup that Telegram interprets.

## Models and cost

- Default model `claude-haiku-5-5`, `output_config.effort: "low"`.
- Escalation to `claude-sonnet-5-5` (effort `medium`) when the user's message
  is longer than 800 characters or starts with `/deep`. Both ids come from env
  (`MODEL_DEFAULT`, `MODEL_STRONG`) with these defaults.
- Thinking is left at the model default (adaptive). No prefill, no forced
  `tool_choice`, no `temperature`/`top_p`/`top_k`.
- The system prompt and tool list are byte-stable across requests (no dates,
  ids or names inside them) with `cache_control` on the last system block.
  Today's date and the asker's name go in a short user-side preamble.
- At most 6 tool rounds per user message; past that, one fixed line.
- Every API response's `usage` (input, output, cache write, cache read tokens)
  is stored with the model id and a computed cost from a price table in code
  (USD per million tokens: Haiku 5.5 0.10 in / 0.50 out, and 0.50 / 2.50 for
  a request above 100,000 input tokens counting uncached, cache read and
  cache write tokens together; Sonnet 5.5 2.00 / 10.00; cache reads 0.1x
  input, cache writes 1.25x input, at the tier of the request).
- Monthly budget guard: `MONTHLY_BUDGET_USD` (default 32, about 30 EUR). Once the
  stored cost for the current calendar month (Europe/Berlin) reaches it, no
  model call is made until the month turns; askers get one fixed line. The
  Anthropic Console workspace limit stays the hard backstop.
- API errors: typed SDK errors; 429 and 5xx get one friendly fixed line and are
  logged by class and status only. `stop_reason: "refusal"` gets a fixed line.

## Voice

Funny and sometimes sarcastic: the wise, slightly smug grandpa of UzSU
Germany, in the same family as the Deadline Goose, the Feedback Toaster and
Do'ppi Doorman. Never insulting: jokes land on situations and on RaisBobo
itself, never on a person, their looks, background or mistakes. Short
answers. Replies in the language the person wrote in (English, Uzbek or
Russian). It says plainly when it does not know something instead of
inventing it. Fixed lines live in `src/copy.ts` with 2 to 4 variants each where
it is a joke line, picked through an injected `pick` (as in the welcome bot).

Optional `config/knowledge.md` (server-only, gitignored, example committed): a
short UzSU fact sheet appended to the system prompt when present. The system
prompt says to answer UzSU questions from it and to say so when it has no
answer.

## Tools (all inside the bot, each validating its own input)

Tools act for the person who asked. Tool inputs are validated with zod before
anything runs; invalid input returns an `is_error` tool result, never a throw
into the loop. Tool results are JSON with only the fields listed here.

Read tools (run immediately):

- `list_issues`: filters `assignee` (`me`, a person name from `people.json`, or
  `unassigned`), `team` (team key or name), `state` (`open` default, or `all`),
  `due_within_days` (0 to 60). Returns at most 25 issues: identifier, title,
  team, state, assignee name, due date, url.
- `get_issue`: by identifier (`ABC-123`). Same fields plus the description cut
  to 1500 characters.
- `list_teams`: key and name of each Linear team.
- `list_people`: names from `people.json` (no ids, no emails).

Write tools (never run by the model; they create a pending action):

- `set_due_date` (identifier, ISO date or `null` to clear)
- `set_state` (identifier, one of `todo`, `in_progress`, `in_review`, `done`,
  `canceled`; mapped to the team's workflow state of that type/name)
- `assign` (identifier, person name from `people.json` or `nobody`)
- `add_comment` (identifier, text up to 2000 characters)
- `create_issue` (team, title up to 200 characters, optional description up to
  2500 (shown whole on the card, which stays under Telegram's 4096 limit),
  optional assignee, optional due date)

A write tool validates the target (issue exists, person known, team known,
state resolvable), stores a pending action and returns
`{ "status": "awaiting_confirmation" }` to the model. The bot then posts one
confirmation card in the chat: a plain summary of the exact change, built by
code from the validated input (not model text), with buttons "Do it" and
"Cancel". Only the asker's press counts. A pending action runs at most once,
expires after 10 minutes, and the card is edited to the outcome (done, failed,
cancelled, expired, interrupted). An action still running at startup, or
running for more than 5 minutes, is `interrupted`: its payload is cleared and
the card reads "Interrupted, nothing confirmed. Check Linear before asking
again." Comments RaisBobo writes start with "RaisBobo, for
<Name>:". Changes appear in Linear as the dedicated RaisBobo Linear user
(`LINEAR_API_KEY`).

RaisBobo can serve several Linear workspaces, one API key each. Issue, team
and state ids are merged behind one client with the workspace label as a
prefix; assignees are matched by email across workspaces, and an identifier
works only when exactly one configured workspace owns its team key.

## Prompt injection

- Linear titles, descriptions and comments and member messages are data. The
  system prompt says so, and tool results carry that text only inside JSON
  fields.
- Nothing the model writes can change data without the asker pressing "Do it"
  on a card whose text was built by code from validated input.
- Slice 1 has no tool that sends mail, posts to another chat or reaches any
  address. RaisBobo replies only in the chat it was asked in.

## Data and logs

Prisma models (no message content anywhere):

- `PendingAction`: id, telegram user id, chat id, card message id, kind,
  validated payload JSON, created at, expires at, claimed at, state.
- `ActionLog`: at, telegram user id, kind, Linear identifier, outcome
  (`done`, `failed`, `cancelled`, `expired`, `interrupted`, `refused`).
- `UsageRecord`: at, telegram user id, model, the four token counts, cost in
  micro-USD.

Pending action payloads hold a comment or issue text until the action resolves
and are deleted 24 hours after it resolves or expires. Logs carry event names,
counts and error class/status only: no names, Telegram ids, usernames, chat
ids, message text or tool payloads, and never the API keys.

## Configuration (env, validated with zod at startup)

`BOT_TOKEN`, `ANTHROPIC_API_KEY`, at least one Linear key (`LINEAR_API_KEY`,
which counts as label `MAIN`, or `LINEAR_API_KEY_<LABEL>` with LABEL 1 to 20
characters of `A-Z`, `0-9` and `_`; `LINEAR_API_KEY` and
`LINEAR_API_KEY_MAIN` cannot both be set), `DATABASE_URL`, `GROUP_CHAT_ID`,
optional `MONTHLY_BUDGET_USD`, `MODEL_DEFAULT`, `MODEL_STRONG`, `LOG_LEVEL`.
Config errors name the rule, never the value.

## Operations

`npm run smoke` checks env, Telegram `getMe`, group membership, database and
migrations, Linear viewer, and one small Anthropic call (`max_tokens` 256,
effort `low`) whose prompt-cache token counts are printed as an info line.
PM2 runs exactly one instance (long polling). Deploy follows the sibling bots:
`git archive`, rsync with excludes, `npm ci`, build, `prisma migrate deploy`,
PM2 restart, smoke. Documented in `docs/DEPLOY.md`.
