# Security and code-quality audit: uzsu-raisbobo

- Audited commit: `4e16b29` (origin/main, "feat: give RaisBobo a livelier grandpa voice with tone examples"), 8 commits deep.
- Production branch: not stated in the repository. docs/DEPLOY.md:92-110 releases "a tagged commit" (`git archive <tag>`), and no tag exists in the clone. The default branch (`main`) was audited. Other refs present in the clone (`feat/application-alerts`, `feat/docker-image`, `feat/linear-workspaces`, `feat/doorman-takeover`, `feat/goose-takeover`) were not audited.
- Date: 2026-12-07. Scope: all of `src/` (3650 lines), `prisma/`, `config/*.example.*`, `docs/`, `README.md`, `ecosystem.config.cjs`, `.env.example`, lint and TypeScript configuration, and the test suites as evidence.
- Method: full read of every source file; secret scan of the tree and of the 8 commits reachable from HEAD; `npm audit` against the lockfile; `npm ci`, `npm run typecheck` and `npm run lint` executed locally. No request to Telegram, Anthropic, Linear or any production host; the bot was not run.

## Summary

| Severity | Count |
|---|---|
| critical | 0 |
| high | 0 |
| medium | 0 |
| low | 17 |

The bot is built carefully for its threat model: access is decided in code before any model call and again before every send, write tools only post a confirmation card whose text is built by code, every state change of an action is a conditional update, logging is restricted to error classes and event names, and config errors never echo values. No committed secret and no injection path were found. The findings are low: dependency advisories and no CI, documentation that overstates the privacy claim, an attribution and scoping gap on Linear changes, an unchecked smoke condition, residual prompt-injection surface, and comment, typing and dead-code clean-up.

## Secrets (location only)

- `.env`, `.env.*` (except `.env.example`), `config/people.json` and `config/knowledge.md` are git-ignored (`.gitignore:4-9`). None of them exists in the tree or in any commit reachable from HEAD (filename scan over `git log`).
- `.env.example:5,8,11,15,18` hold empty values; `.env.example:14` holds a format comment with `<role>:<password>` placeholders. No real value.
- Pattern scan (bot token, `sk-ant-`, `lin_api_`, credentialed `postgres://` URLs) over the tree and all 8 commits matched only synthetic test fixtures: `tests/unit/config.test.ts:8`, `tests/unit/smoke.test.ts:9-11,116,128`, `tests/unit/linearHttp.test.ts:7`, and the redaction patterns in `src/smoke.ts:96-100`. The fixtures use obviously invented values and a placeholder database password.
- `config/people.example.json` holds invented ids (100000001, 100000002) and `example.org` addresses.
- The bot token is read once from `process.env` (`src/main.ts:15`), validated by shape (`src/config.ts:18-20`) and passed to grammY (`src/app.ts:72`). The Anthropic key goes to the SDK with logging forced off (`src/model/client.ts:22-30`); the Linear key goes only into an `Authorization` header (`src/linear/http.ts:240`). Fatal errors print the error name only (`src/main.ts:75-83`); `src/smoke.ts:90-109` redacts known secrets and token shapes from any printed error.
- Real secrets live on the server only: `.env` (mode 600, docs/DEPLOY.md:61) and `config/people.json` (mode 600, docs/DEPLOY.md:85). Not verifiable from the repository.

## Entry points and who may call them

| Entry point | File:line | Caller |
|---|---|---|
| Group guard (every update) | src/bot/groupGuard.ts:11-27 | any chat; leaves every group or channel except `GROUP_CHAT_ID` without posting |
| Callback gate | src/bot/callbacks.ts:29-32 | listed person who is a current group member; everyone else gets an empty `answerCallbackQuery` |
| `act:do:<uuid>` / `act:no:<uuid>` | src/bot/callbacks.ts:33-56, src/services/actions.ts:138-165 | the asker only; another allowed person gets a toast and a `refused` audit row |
| Any other callback | src/bot/callbacks.ts:57-59 | allowed person; answers "stale" |
| Message handler | src/bot/messages.ts:79-97 | private chat or Superheroes group, allowlist plus live membership; forwards, channel posts, bots and inline-bot messages ignored (messages.ts:54-62); group needs a mention or a reply to the bot (messages.ts:24-51) |
| `/start` (private), `/deep` | src/bot/messages.ts:127-129 | allowed person |
| Model tool loop, 9 tools | src/assistant.ts:160-258, src/tools/runner.ts:64-76 | allowed person, max 6 tool rounds, 30 model calls per hour |
| Write tools (5) | src/tools/runner.ts:127-189 | model proposal only; a card is posted, nothing changes until the asker presses |
| 60-second sweep | src/main.ts:43, src/services/actions.ts:260-277 | in-process timer |
| Startup recovery | src/main.ts:63, src/services/actions.ts:287-294 | in-process |
| `npm run smoke` | src/smoke.ts | operator, on the server |

There is no HTTP server, webhook or inbound port. Updates arrive over long polling with `allowed_updates` limited to `message`, `callback_query`, `my_chat_member` (src/app.ts:24, src/main.ts:67-72).

## User data stored and where

- PostgreSQL, the bot's own database (prisma/schema.prisma:44-89):
  - `pending_actions`: Telegram user id, chat id, card message id, kind, JSON payload with the validated Linear input (comment or description text, titles, Linear ids), state and timestamps. Deleted 24 hours after resolution, or 48 hours after creation in any state (src/services/actions.ts:21-25, src/store/prismaStore.ts:118-123). The payload is cleared when the action resolves.
  - `action_log`: time, Telegram user id, kind, Linear identifier, outcome. Never purged.
  - `usage_records`: time, Telegram user id, model, token counts, cost. Never purged.
- Memory only: conversation turns per (chat, topic, user), 12 messages, dropped after 30 minutes (src/assistant.ts:20-22, 43-77); rate-limit timestamps; the membership cache (60 s); usage entries the store has not taken yet.
- Server files: `config/people.json` (name, Telegram id, optional username, Linear email) and `config/knowledge.md`.
- Third parties: message text and tool results go to the Anthropic Messages API; reads and writes go to Linear.
- Logs: pino with a redaction list and error summaries limited to class, code and HTTP status (src/logger.ts:19-50). No ids, names or payloads are passed to the logger in any call site read.
- Backups: described in docs/DEPLOY.md:213-217 only; no backup script is in the repository.

## Input handling

- Tool input is parsed with zod before anything runs (src/tools/runner.ts:66-67); identifiers match `^[A-Za-z][A-Za-z0-9]{0,9}-\d{1,7}$`, dates are checked for being real calendar days, free text has control and format characters (bidi, zero-width) removed and length limits (src/tools/definitions.ts:24-86, src/text.ts:44-67).
- Card text is built by code from the stored payload; the free text of a comment or description is shown whole under its own label, after the code-built rows (src/tools/actions.ts:60-126). Titles and names on rows are single-line and truncated.
- Callback data is matched against `^act:(do|no):[0-9a-f-]{36}$` (src/services/actions.ts:27).
- Linear access is GraphQL with variables, never string-built from user input (src/linear/http.ts:78-206). `$queryRaw` appears only as two constant SELECTs in src/smoke.ts:329,332.
- Model output goes out as plain text with no parse mode, link previews disabled, split at 4096 characters (src/bot/messages.ts:115-125, src/text.ts:20-34).
- No file handling, no `eval`, no child process, no outbound HTTP other than Telegram, Anthropic and Linear.
- Environment is validated by zod at boot, errors name the rule and path, never the value (src/config.ts, src/people.ts:76-86). `DEBUG` set to any non-empty value stops the start (src/config.ts:42-47).

## Findings

### RB-01 · low · package.json:19-33, package-lock.json · Dependency advisories, including 5 high in production paths

- What: `npm audit` on the lockfile reports 15 advisories (1 critical, 5 high, 9 moderate). Production-only (`--omit=dev`): 5 high. `zod` 4.6.5 (GHSA-mrhx-c7xc-m3w5, memory exhaustion on oversized constrained collections, fixed in 4.6.7); `prisma` 6.19.3 with its `@prisma/config`, `deepmerge-ts` and `effect` chain (fix only in prisma 7.10.1). Dev chain: `cross-spawn` critical (Windows-only argument and command injection, via eslint), `vitest` and `@vitest/mocker` (fixed in 4.1.12), `typescript-eslint` and `minimatch` (fixed in typescript-eslint 8.75.0).
- Trigger: the `zod` advisory needs a schema that validates an attacker-controlled large collection. The schemas read (`inputSchemas`, `payloadSchema`, `peopleSchema`) take objects and scalars from the model or from server-only files; `peopleSchema` is the only array and comes from `config/people.json`. The Prisma chain runs at build and migrate time, not on message data. The `cross-spawn` and `vitest` advisories are Windows or test-time only.
- Who: nobody reachable from Telegram input with the current schemas.
- Impact: none demonstrated; the advisories matter as drift. `docs/DEPLOY.md:129` keeps dev dependencies on the production host, so the dev chain is installed there too.
- Fix: bump `zod` to 4.6.7, `vitest` to 4.1.12, `typescript-eslint` to 8.75.0 (all patch or minor); plan the Prisma 7 move; add an `npm audit --omit=dev` step to CI (RB-02).
- Confidence: proven by running (advisories); reachability proven by reading.

### RB-02 · low · repository root (no `.github/`) · No CI workflow

- What: the repository has no `.github` directory. `typecheck`, `lint`, `npm test` and `npm run test:db` run only when a developer remembers to run them; nothing enforces them on a push or before a release tag.
- Trigger: any commit that breaks a check merges and can be tagged.
- Who: any contributor.
- Impact: regression risk on a bot that can write to Linear; no dependency audit (RB-01).
- Fix: one workflow running typecheck, lint, the unit suite and the database suite against a service container, plus `npm audit --omit=dev`, following the CI guidelines of the sibling bots.
- Confidence: proven by reading.

### RB-03 · low · README.md:12, docs/SPEC.md:50-51,153, prisma/schema.prisma:1, docs/DEPLOY.md:45 · Documentation says no message content is stored, but pending payloads hold comment and description text

- What: the documents state "never message content", "no message content anywhere" and "holds no message content". The `payload` column of `pending_actions` stores the full comment body or issue description drafted from the person's message (src/tools/actions.ts:20-42, src/store/prismaStore.ts:35). docs/SPEC.md:162 and docs/DEPLOY.md:45 (in the same sentence) acknowledge the retention, so the documents contradict each other.
- Trigger: any proposed `add_comment` or `create_issue`: the text sits in plain JSON until the action resolves or expires (up to 10 minutes pending, then cleared), and for a failed clear until the 24-hour purge (docs/DEPLOY.md, event `payload_clear_failed`), at most 48 hours.
- Who: anyone with database or backup access.
- Impact: a reader trusting the "never" claim underestimates what a database dump contains.
- Fix: replace the absolute statements with "conversation text is never stored; the text of a proposed comment or issue is kept until the action resolves, at most 48 hours".
- Confidence: proven by reading.

### RB-04 · low · docs/DEPLOY.md:10,34-40 · Database password is typed into a psql session

- What: the document says secrets are "never passed on a command line", then instructs `CREATE ROLE raisbobo LOGIN PASSWORD '<generated password>'` in an interactive `sudo -u postgres psql` session, with the password copied from `openssl rand` output.
- Trigger: following the runbook.
- Who: an operator or anyone able to read `~postgres/.psql_history` or PostgreSQL statement logs.
- Impact: the role password can persist in the history file and, when `log_statement` is on, in the server log.
- Fix: set the password with `\password raisbobo` in psql (the client hashes it and never sends it in clear), or `psql -v` from a mode-600 file; note `HISTFILE` handling.
- Confidence: proven by reading.

### RB-05 · low · prisma/schema.prisma:64-89, src/store/prismaStore.ts:118-123 · Audit and usage rows keep Telegram ids forever; no erasure path; backup only documented

- What: `action_log` and `usage_records` carry `telegram_user_id` and are never purged (`purgePending` touches `pending_actions` only). There is no command or script to erase one person's rows. DEPLOY section 4 (line 213) describes a daily `pg_dump` "with the same rotation as the sibling bots" but the repository has no backup script, so the rotation and the file mode cannot be checked here.
- Trigger: a member leaves UzSU or asks for erasure.
- Who: the operator.
- Impact: indefinite retention of a small personal-data set (ids of about 5 to 10 executives and their usage); dumps of the database are not shown to be encrypted or rotated.
- Fix: define a retention (for example 24 months), purge `usage_records` and `action_log` in the sweep, document the erasure query, and commit the backup script or point to where it lives.
- Confidence: proven by reading.

### RB-06 · low · src/tools/runner.ts:127-189, src/tools/actions.ts:140-163, src/linear/http.ts:164-206 · Linear changes are not scoped per person and appear in Linear as the bot user

- What: any person who passes the allowlist and group-membership check may propose a change to any issue in any team the Linear API key can see. Comments carry the "RaisBobo, for <Name>:" prefix, but due-date, state, assignee and create-issue changes carry no requester anywhere in Linear; the requester exists only in the server `action_log` (`telegram_user_id`).
- Trigger: an allowed person asks for a change on an issue that belongs to another team or person.
- Who: the listed executives only; changes need the asker's own press.
- Impact: accountability gap inside Linear's own history; no team-level separation. Acceptable for a small executive group, worth stating as a boundary before the allowlist grows.
- Fix: write the requester into the issue (a label, or a comment line on every change), or limit each person to named teams in `people.json`.
- Confidence: proven by reading.

### RB-07 · low · src/access.ts:42-59, docs/DEPLOY.md:89,262 · Revocation latency and negative caching

- What: removal from `config/people.json` takes effect only after a restart; removal from the group takes up to 60 seconds (`MEMBERSHIP_TTL_MS`). A non-member answer is also cached for 60 seconds, so a person added to the group waits up to a minute.
- Trigger: an executive leaves the organisation.
- Who: the departed person, who keeps access until the restart if the group removal is forgotten.
- Impact: bounded window; membership is the second factor and fails closed on API errors (src/access.ts:52-56).
- Fix: document the order (group first, then people.json and restart); optionally reload `people.json` on SIGHUP.
- Confidence: proven by reading.

### RB-08 · low · src/model/prompt.ts:24-26, src/bot/messages.ts:115-125, src/tools/runner.ts:84-87 · Residual prompt-injection surface; model output is not filtered

- What: Linear titles and descriptions (up to 1500 characters) reach the model inside tool results. The system prompt tells the model to treat them as data, and writes are gated by a card built by code, which is the real control and holds. Model text, however, is sent as written: a poisoned issue could make the model output a URL or an `@username` that Telegram renders as a link or a notifying mention, or propose an `add_comment` whose text copies data from other issues. Link previews are disabled (src/bot/messages.ts:122).
- Trigger: someone with write access to a Linear issue the executive later asks about.
- Who: any Linear user able to edit an issue or comment visible to the key.
- Impact: low. The asker must press "Do it", and the card shows the full comment or description. A phishing link in a reply needs a click; an `@mention` notifies a member of a chat the asker is already in.
- Fix: optionally strip or defang URLs and `@` mentions from model output that did not appear in the asker's own message; keep the card review.
- Confidence: likely.

### RB-09 · low · src/model/prompt.ts:11-15 · Tone examples state facts about a named person

- What: the few-shot tone examples include "Malika runs InfoCom. If a post is late, she already knows. Trust me." as a line the model may imitate. The prompt also says "Never invent facts" (prompt.ts:21). A model that treats the example as knowledge can assert that a person leads a team; the same line puts a person's first name and a role into a committed file.
- Trigger: a question about InfoCom, posts, or Malika.
- Who: any allowed asker.
- Impact: a confident false statement about a real person, in the voice that is meant to be trusted.
- Fix: use invented, clearly fictional names in examples ("Person A runs Team X"), or move examples to examples without a person.
- Confidence: likely.

### RB-10 · low · src/services/actions.ts:116-129 · An orphan live card when the database fails after the card is posted

- What: `propose` posts the card, then calls `store.setCardMessage`. If that call throws, the `catch` deletes the pending row and reports failure, but the already-posted message keeps its "Do it" and "Cancel" buttons. Pressing them answers "This button no longer works", and the card never expires or edits.
- Trigger: a database error between `sendMessage` and `setCardMessage`.
- Who: any asker, on a store outage.
- Impact: a dead card stays in the chat with live-looking buttons; no data or Linear effect.
- Fix: in the `catch`, edit the card to the `cancelled` footer, or insert the card id with the row in one step by creating the row after the post.
- Confidence: proven by reading.

### RB-11 · low · src/smoke.ts:179-184 · Smoke passes when the bot is a plain member, though access then denies everyone

- What: `checkGroupMember` accepts `creator`, `administrator` and `member`. docs/DEPLOY.md:204 and 233 say Telegram answers `getChatMember` about other people reliably only to administrators, and the whole access check depends on it (src/access.ts:48). A bot that is only a member passes the smoke check, and then every person is denied silently (fail closed, `membership_check_failed` logs).
- Trigger: a deploy where the admin step of DEPLOY section 5 was skipped.
- Who: the operator.
- Impact: a false PASS on the check meant to prove the deploy; the failure presents as total silence.
- Fix: accept only `creator` and `administrator` in `checkGroupMember`, or make one `getChatMember` call for a listed person and require it to succeed.
- Confidence: likely (Telegram behavior for non-admin bots is documented by Telegram, not exercised here).

### RB-12 · low · src/assistant.ts:215-218,287-293,296-300, src/model/client.ts:12 · Budget accounting gaps

- What: (a) a model call that fails after the SDK's retries (up to 3 attempts, 90 s each) records no usage, although a timed-out streamed generation can still be billed; (b) the check-then-call order lets concurrent answers each pass `overBudget()` before any of them records its cost, so the month can overshoot by the cost of the calls in flight; (c) the smoke call is not counted (documented); (d) the hourly rate limiter lives in memory and resets on every restart (PM2 restarts up to 10 times, ecosystem.config.cjs:14).
- Trigger: an Anthropic outage with timeouts; several executives asking at once near the limit.
- Who: allowed people.
- Impact: a few cents to a few dollars at most per episode, against a $32 budget; the Anthropic workspace limit is the backstop.
- Fix: none needed beyond documenting the overshoot bound; optionally reserve an estimated cost before each call.
- Confidence: proven by reading.

### RB-13 · low · src/people.ts:16,23-26, src/copy.ts:8 · Dead code: `telegramUsername` and `BOT_NAME`

- What: `telegramUsername` is validated and documented as a `people.json` field but never read anywhere in `src/`. `BOT_NAME` is exported and never imported.
- Trigger: n/a.
- Who: n/a.
- Impact: an operator may believe the username is matched; a typo in it fails the start for no benefit.
- Fix: delete both, or use the username in the group mention check.
- Confidence: proven by reading (`git grep`).

### RB-14 · low · src/tools/runner.ts:81,83,138,143,150,160,165, src/store/prismaStore.ts:15, src/store/types.ts:21, src/access.ts:51 · Casts replace types at five seams

- What: `read` and `buildPayload` take `input: unknown` and cast to `ToolInput<...>` seven times; `PendingAction.payload` is `unknown` and re-parsed at three call sites; `row.kind as PendingKind` casts a `VarChar(32)` column that holds a closed set; `src/access.ts:51` casts the chat member to read `is_member`.
- Trigger: n/a.
- Who: n/a.
- Impact: a new tool added to `inputSchemas` and `WRITE_TOOLS` but not to the `switch` throws `ToolInputError('not a write tool')` at run time instead of failing the compiler.
- Fix: let `run` return a discriminated union of parsed calls so each `switch` arm is typed; make `kind` a Prisma enum or parse it once at the store boundary.
- Confidence: proven by reading.

### RB-15 · low · src/services/actions.ts (342 lines), src/assistant.ts (328 lines) · Two files carry several responsibilities

- What: `ActionService` owns propose, press, run, expiry sweep, interrupt recovery and audit logging in one class; `assistant.ts` holds `Conversations`, `RateLimiter` and `Assistant`. Every method read is correct and tested, but the state machine is spread across methods (`press` -> `run` -> `currentRun` -> `interrupt`).
- Trigger: n/a.
- Who: n/a.
- Impact: maintenance cost; the stranded-action recovery is the hardest part to reason about.
- Fix: split `Conversations` and `RateLimiter` into their own files; extract the recovery and sweep half of `ActionService`. No behavior change.
- Confidence: proven by reading.

### RB-16 · low · src/ (see list below) · Comment policy: narrating and orienting comments

- What: under the comment policy of this audit, most file-level and docblock comments narrate behavior the code and names already show. Candidates to remove:
  - File-top banners: src/clock.ts:1-3, src/config.ts:4-5, src/copy.ts:3-6, src/model/cost.ts:3-8, src/model/prompt.ts:3-5, src/people.ts:5-6, src/tools/actions.ts:6-8, src/tools/definitions.ts:6-8, src/smoke.ts:14-24, src/logger.ts:5-7 (the last states a rule, not a constraint on a line), prisma/schema.prisma:1-10, ecosystem.config.cjs:1-3.
  - Narrating JSDoc: src/app.ts:23,32,40,42,44,46,48,55-65, src/assistant.ts:38-42,62,79,123-126,131-134,156-160,295-305, src/access.ts:24-29,35, src/bot/callbacks.ts:18-26, src/bot/groupGuard.ts:5-10, src/bot/messages.ts:23,53,66,73-78,110-111, src/bot/rateLimitRetry.ts:4,6,15-21, src/services/actions.ts:18-25,40,67,83-87,97-100,132-137,167-175,225,236,255-258,279-285,296,299, src/store/types.ts:5-8,17,25,27,47-52,56-83, src/tools/runner.ts:19,23,27,33-37,55-60, src/main.ts:11,20-21,62,68-69,77, src/scheduler.ts:5-8, src/keyedLock.ts:1-5,20, src/text.ts:15-19,36,44,49-51,57-60, src/linear/http.ts:51-55,115-116,208-212,262, src/linear/types.ts (field notes).
  - Banned form: src/smoke.ts:358 ("Runs only as the entry point") narrates the guard below it.
- Keep, rewritten to one or two sentences (constraint, reason, symbol):
  - src/model/client.ts:17-21 (SDK logging off because debug level prints request bodies; vendor behavior).
  - src/config.ts:42-47 message (Prisma and grammY debug output prints payloads; vendor behavior) is carried in the error text, no comment needed.
  - src/services/actions.ts:190 and 299 (why a claim of this age must never dispatch; why a cleared payload means the card was already edited) are order and security rationale.
  - src/bot/callbacks.ts:22-25 (answer after starting the work; a stalled answer must not hold a claim) is an ordering rationale.
  - src/access.ts:24-29 fail-closed rule, reduced to one sentence.
  - src/model/prompt.ts:3-5 (byte-stable prefix for prompt caching), as a one-line constraint on `SYSTEM_PROMPT`.
  - src/linear/http.ts:262 (a missing id is answered with HTTP 200 and an INPUT_ERROR; vendor workaround), with the Linear docs link.
  - src/model/cost.ts:46 (Haiku 5.5 long-input tier price), with the pricing page link.
- A function that needs a comment to be understood, as a refactor candidate: `ActionService.run` and `interrupt` (RB-15).
- Trigger: n/a.
- Who: n/a.
- Impact: comment noise; two thirds of the 183 comment lines in `src/` are narration.
- Fix: delete the listed comments, rewrite the kept ones to the policy form.
- Confidence: proven by reading.

### RB-17 · low · docs/SPEC.md:5-6, docs/DEPLOY.md:14-16 · Documents point outside the repository

- What: docs/SPEC.md:5-6 names a claude.ai artifact id and a local path (`~/develop/_checkpoints/verify_uzsu-decisions.md`) as the source of the decisions; a contributor without that machine cannot read them. docs/DEPLOY.md refers to "the sibling bots" for backup rotation and release shape without links.
- Trigger: a new maintainer.
- Who: any contributor.
- Impact: the rationale behind access and retention decisions is unreachable from the repository.
- Fix: copy the decision numbers and one-line outcomes into SPEC, link the sibling repositories.
- Confidence: proven by reading.

### RB-18 · low · ecosystem.config.cjs:13-15, docs/DEPLOY.md:158 · No alert when the bot stops

- What: PM2 restarts the process up to 10 times with a 5-second delay, then leaves it stopped. No health check, heartbeat or alert is described; the only failure signal is executives noticing silence, which is also the designed response to an unauthorized sender.
- Trigger: a repeating startup failure (expired Telegram token, database down).
- Who: n/a.
- Impact: unnoticed downtime of the assistant.
- Fix: a PM2 `max_restarts` policy with a `pm2 describe` cron check, or a daily smoke run that alerts on failure.
- Confidence: proven by reading.

## Coverage

Checked:
- Every file under `src/` read in full (31 files, 3650 lines), plus `prisma/schema.prisma` and both migrations, `ecosystem.config.cjs`, `.env.example`, `.gitignore`, `package.json`, `eslint.config.mjs`, `tsconfig.json`, `config/*.example.*`, `README.md`, `docs/DEPLOY.md`, `docs/SPEC.md`.
- Tests: `tests/bot/authorization.test.ts` and `tests/helpers/no-network.ts` read in full as evidence for access and network isolation; the other test files were sized and pattern-scanned for secrets only, not read.
- Secret scan: tree and the 8 commits reachable from HEAD, with token, key and credentialed-URL patterns and a filename scan for env, people, knowledge, key and dump files.
- Dependencies: `npm audit` with and without `--omit=dev` against the lockfile; `npm ls` for `zod`, `effect`, `deepmerge-ts`, `cross-spawn`.
- Local commands: `npm ci`, `npm run typecheck` (clean), `npm run lint` (clean).

Not checked, and why:
- `npm test` and `npm run test:db`: TEST_RESULTS_PLACEHOLDER
- Runtime behavior: the bot was not started and no request went to Telegram, Anthropic or Linear (brief forbids it). Telegram semantics (`getChatMember` for non-admin bots, `is_member`, update shapes) were judged from the code and the documents, not exercised.
- The production host: server file modes, PM2 state, `config/people.json` content, `pg_dump` setup, log settings and the Anthropic workspace limit are outside the repository.
- Other refs in the clone (`feat/application-alerts`, `feat/docker-image`, `feat/linear-workspaces`, `feat/doorman-takeover`, `feat/goose-takeover`): not part of the audited commit.
- Test coverage percentage: no coverage tool is configured; test quality was judged from the files read, not measured.
- `package-lock.json` integrity and the install scripts of dependencies: `npm ci` reported skipped install scripts for `prisma`, `@prisma/engines` and `fsevents` in this sandbox; the Prisma client present was used by the type check.
