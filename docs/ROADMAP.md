# RaisBobo roadmap

State on 2026-12-19. The concept is the "UzSU RaisBobo" doc (claude.ai artifact
47sV18eM44mT7kH2gr7Uag); owner decisions live in
`~/develop/_checkpoints/verify_uzsu-decisions.md` (entries headed "RaisBobo").
This file is the build order. SPEC.md stays the description of what is built.

## Built and merged into main

| Capability | Where it goes today |
|---|---|
| Answers from the fact sheet and the Notion search index (UzSU Germany and UzSU UK workspaces) | Configured groups of the access register and private chats with execs and members |
| Linear across the configured workspaces, every change behind a confirm card; officers change Linear issues of their own teams only | Same |
| Morning brief (Linear, GitHub, health, mail section) | Private chat of each `brief` recipient in `config/access.json` (`BRIEF_TELEGRAM_ID` without the register) |
| Mail summaries, read-only | Private chat of each mailbox's readers in the register `mail` field (`readers` in `config/mailboxes.json` without the register) |
| Application alerts from the Verify database | Private chat of the routed team lead (`config/application-routes.json`), with a copy to the register's `alerts` group and topic |
| Reminders, notices, boards (Deadline Goose takeover) | Superheroes topics only (`config/departments.json` `chatId` must equal `GROUP_CHAT_ID`) |
| Member chat door (Do'ppi Doorman takeover); questions there when the chat is a `members` group of the register | `MEMBER_GROUP_CHAT_ID` |
| Access register (exec, member and officer tiers), action log, two monthly spend pools (USD 70 exec, USD 50 member) | Everywhere |
| Chat memory, other-chat summaries, polls and pins, private pings, Notion writes, Google Calendar meetings, public Google files, status rounds, voice transcription, live status | Per tier and configuration (see SPEC.md) |

## Owner decisions of 2026-12-15 that change the plan

1. Launch for UzSU Germany and UzSU UK together, Notion of both workspaces.
2. One access register decides who may do what (Linear, which mailbox summaries, the brief, alerts). Mail summaries do not go live before it.
3. Members of the UzSU Germany and UzSU UK groups may talk to RaisBobo; nobody else. Token waste is not allowed: stupid or unrelated messages get a short, funny, sarcastic answer.
4. Application alerts also go to the exec circle (Superheroes chat), not only the team lead.
5. Reminders and boards stay in Superheroes for now; Operations, InfoCom, then UzSU UK later.
6. Writing to Notion approved, both workspaces.
7. The rest of the concept starts now, one stage at a time.

## Build order

Each stage: own branch from main, own PR, writer per the routing in the owner's
CLAUDE.md and the worker order (pro-run Sonnet first; access, money, security and
data-integrity logic on Opus high), second-family review on the final head,
independent test runs, owner's word per merge.

| # | Stage | Tier and why | Depends on |
|---|---|---|---|
| 1 | **Merged in #8.** Access register: one server-only `config/access.json` (who is exec, who reads which mailbox, who gets the brief, alerts copy to an exec group topic), members tier from UzSU DE and UK group membership, per-member daily request cap, off-topic answered short and sarcastic, `/access` for the owner | Opus high: the access boundary | nothing |
| 2 | **Merged in #13.** Notion for two workspaces: one token per workspace (`NOTION_TOKEN_DE`, `NOTION_TOKEN_UK`), one index, source shown in answers | pro-run Sonnet | 1 only for who may search |
| 3 | **Merged.** Application alerts also to the exec circle topic in Superheroes | pro-run Sonnet, small | 1 |
| 4 | **Merged in #35.** Notion write tools (create page, append, update a property) behind the confirm card | pro-run Sonnet, Sol review | 2 |
| 5 | **Not started.** Mail drafts in UzSU style, sent by RaisBobo only after the asker presses Send | Opus high: leaves UzSU | 1 |
| 6 | **Merged in #73, #76 and #79.** Calendar: create, list, move and cancel Google Calendar meetings from chat, each write behind the confirm card, with an open Meet link, for every member; the asker or leadership may change or cancel (see "Calendar meetings" in SPEC.md) | pro-run Sonnet | decided: the Rais account |
| 7 | **Built locally, not merged; stages open.** Feedback intake front door (D-111): cases, delivery, readers and senders in Telegram, the board of open cases and the reminder exist; the form in the Mini App and the move from the Toaster are open | design first (Fable or Opus), then build | owner: Toaster hand-off rules |
| 8 | **Not started.** KPI nudges and monthly summaries on the scheduler | pro-run Sonnet | owner: which KPIs |
| 9 | **Merged in #41.** 17 low findings of the 2026-12-07 audit | ds-run, bulk | none |
| 10 | **Undecided (draft PR 2).** Docker image; finish or close, owner's call | | none |
| 11 | **Merged in #40 and #45.** Live status while answering: the native typing indicator kept alive, one status message edited in place with the real steps and playful grandpa lines, replaced by the answer | pro-run Sonnet | 1 |
| 12 | **Partial (#13).** UK Notion is indexed. Decks and PDFs attached in Notion are not indexed; a fuller fact sheet remains. No Global source exists | pro-run Sonnet | 2, owner: sources |
| later | Reminders for Operations, InfoCom, then UK | | owner |
