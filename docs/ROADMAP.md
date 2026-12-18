# RaisBobo roadmap

State on 2026-12-15. The concept is the "UzSU RaisBobo" doc (claude.ai artifact
47sV18eM44mT7kH2gr7Uag); owner decisions live in
`~/develop/_checkpoints/verify_uzsu-decisions.md` (entries headed "RaisBobo").
This file is the build order. SPEC.md stays the description of what is built.

## Built and merged into main (not running yet)

| Capability | Where it goes today |
|---|---|
| Answers from the fact sheet and the Notion search index (one workspace) | Superheroes group (on mention) and private chat with people in `people.json` |
| Linear in all six workspaces, every change behind a confirm card | Same |
| Morning brief (Linear, GitHub, health, mail section) | Private chat of `BRIEF_TELEGRAM_ID` only |
| Mail summaries, read-only | Private chat of each mailbox's `readers` in `config/mailboxes.json` |
| Application alerts from the Verify database | Private chat of the routed team lead (`config/application-routes.json`) |
| Reminders, notices, boards (Deadline Goose takeover) | Superheroes topics only (`departments.json` `chatId` must equal `GROUP_CHAT_ID`) |
| Member chat door (Do'ppi Doorman takeover) | `MEMBER_GROUP_CHAT_ID` |
| Allowlist, action log, two monthly spend pools (USD 70 exec, USD 50 member) | Everywhere |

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
| 1 | **Built, on branch `feat/access-register`, not merged.** Access register: one server-only `config/access.json` (who is exec, who reads which mailbox, who gets the brief, alerts copy to an exec group topic), members tier from UzSU DE and UK group membership, per-member daily request cap, off-topic answered short and sarcastic, `/access` for the owner | Opus high: the access boundary | nothing |
| 2 | Notion for two workspaces: one token per workspace (`NOTION_TOKEN_DE`, `NOTION_TOKEN_UK`), one index, source shown in answers | pro-run Sonnet | 1 only for who may search |
| 3 | Application alerts also to the exec circle topic in Superheroes | pro-run Sonnet, small | 1 |
| 4 | Notion write tools (create page, append, update a property) behind the confirm card | pro-run Sonnet, Sol review | 2 |
| 5 | Mail drafts in UzSU style, sent by RaisBobo only after the asker presses Send | Opus high: leaves UzSU | 1 |
| 6 | **Built, on branch `feat/calendar-meetings`, not merged.** Calendar: create, list, move and cancel Google Calendar meetings from chat, each write behind the confirm card, with an open Meet link, for every member; the asker or leadership may change or cancel (see "Calendar meetings" in SPEC.md) | pro-run Sonnet | decided: the Rais account |
| 7 | Feedback intake front door; confidential cases stay in the Toaster | design first (Fable or Opus), then build | owner: Toaster hand-off rules |
| 8 | KPI nudges and monthly summaries on the scheduler | pro-run Sonnet | owner: which KPIs |
| 9 | 17 low findings of the 2026-12-07 audit | ds-run, bulk | none |
| 10 | Docker image, PR 2 | finish or close, owner's call | none |
| 11 | Live status while answering: the native typing indicator kept alive, one status message edited in place with the real steps (searching knowledge, reading a page) and playful grandpa lines, replaced by the answer | pro-run Sonnet | 1 |
| 12 | Knowledge: UK Notion, decks and PDFs attached in Notion, a fuller fact sheet; no Global source exists | pro-run Sonnet | 2, owner: sources |
| later | Reminders for Operations, InfoCom, then UK | | owner |

## Go-live checklist (main as of 2026-12-15)

- Notion: UzSU Germany connection "RaisBobo" shares the HQ teamspace and the shared pages. Its token goes to the Keychain as `raisbobo-notion-de` (owner copies it). The UK connection still has to be created in UzSU UK's workspace (owner signs in to that account).
- Superheroes: RaisBobo added as an administrator (owner).
- Server: verifier-hetzner, user `raisbobo`, `~/app`, current release d398d64, not running. Deploy main by the DEPLOY.md runbook (rsync of a git archive, `.release-commit`, chown, `npm ci`, stop, `prisma migrate deploy`, start), then the smoke check and a test in the Rais QA group.
- Until stage 1 ships: leave `config/mailboxes.json` absent (mail off) and keep `people.json` to the executives.
