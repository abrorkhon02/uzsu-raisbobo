# RaisBobo decisions

The durable record of owner and technical decisions for RaisBobo. The newest
entry on a topic overrules older ones. Each entry gives the decision, why it
was made, its status (in force, partly built or deferred) and what it overrules,
if anything.

## Access and roles

### D-010 2026-12-19 Linear reads and invites limited to execs and higher

Decision: Linear reads and invites are for execs and higher only, behind a confirmation card, in private chat only, with a fresh exec check at the press and before every write. Invite routing points to the IT exec, else Global IT.
Why: Reads and invites reach workspace data and people, so they stay on the trusted tier and are checked again at the moment of use.
Status: in force.
Overrules: none.

### D-011 2026-12-19 Linear invites accepted only from an own voice note or a reply to Rais

Decision: Invites are accepted from the asker's own voice note or from a reply to Rais's own text; forwards, quotes and edits are refused.
Why: Accepting only those two sources ties the invite to the asker without opening the door to forwarded or edited content.
Status: in force; accepted residual risks are speaker attribution and captions.
Overrules: none.

### D-023 2026-12-20 Structure roles never match a self-chosen Telegram name

Decision: Structure roles attach to register entries by normalized name only for entries of source `people`, `linear` or `card`. Entries of source `telegram` neither match a role nor make a name ambiguous. An entry whose Telegram id was attached because its username matched (`telegram_id_by_username`) never matches a role either, a username never attaches a Telegram id to an entry that already holds a role, and a migration clears any role bound to a telegram-source entry. Such an entry never gains a Linear link either, checked under the register lock. Entries attached before this flag existed count as trusted.
Why: A telegram-source name is the person's own Telegram profile name and follows renames, so anyone in a synced chat could rename themselves to an unmatched role holder and gain that role, a chairperson role included, which allows summarising every chat.
Status: in force once this PR ships.
Overrules: the earlier matching against every register entry.

## Linear

### D-019 2026-12-21 Unshared Linear views only for execs in a private chat

Decision: Linear views that are not shared with the whole team are shown only to execs and higher, and only in a private chat. Officers do not see them, in groups or in private.
Why: Owner answer, 2026-12-21.
Status: in force since #99.
Overrules: the earlier rule that hid unshared views in groups only.

### D-020 2026-12-21 Linear admin keys come from a separate Rais admin account

Decision: The Linear API keys with admin rights belong to a separate Rais admin account, invited as Admin in each workspace, not to a person's own account. The owner creates the keys and places them on the server.
Why: Owner answer, 2026-12-21. Keys survive staff changes and every admin action shows as Rais.
Status: waiting on the owner to invite the account and place the keys.
Overrules: none.

### D-021 2026-12-21 Every Linear write is checked right before it is sent

Decision: Every Linear write on behalf of a person (team or project add, issue create, update, comment) asks again whether that person still holds the role right before each send attempt, retries included. A batch never continues under a different role than the one it started with. A write whose answer was lost is reported as possibly done and never sent again.
Why: Access can change while a card runs; a resend after a lost answer could create a duplicate issue.
Status: in force since #99 (grants) and #100 (batch cards). Single cards (create, update, comment, and their log comments) check before each send too since fix/d021-exec-card-recheck.
Overrules: none.

### D-013 2026-12-20 Batch cards show every step's full content

Decision: Batch cards show every step's full content, with descriptions and comments in full.
Why: The person pressing the card must see exactly what each step will do.
Status: in force.
Overrules: none.

### D-014 2026-12-20 A Linear batch stops at the first unknown outcome

Decision: A Linear batch stops at the first step whose outcome is unknown, such as a network error, and the unrun steps get interrupted audit rows.
Why: Continuing past an unknown result could repeat or compound a change in Linear.
Status: in force.
Overrules: continue-on-failure.

### D-015 2026-12-20 Linear batch card step limits by tier

Decision: A batch card holds up to 100 steps for execs and higher, and up to 10 steps for members and officers.
Why: Execs run bulk Linear work in one request; members and officers keep the short card (owner, 2026-12-20).
Status: in force since #100.
Overrules: none.

### D-016 2026-12-20 Accepted: a batch card near Telegram's length cap may be refused

Decision: Accepted risk that a batch card close to Telegram's length cap may be refused although it would just fit.
Why: Cards are allowed to approach the cap, so a refusal at the margin is tolerated.
Status: in force; accepted risk.
Overrules: none.

### D-012 2026-12-19 Multi-step Linear changes use one batch card

Decision: Several Linear changes in one message go on one `linear_batch` card.
Why: The owner asked for proper multi-step actions logic, with one card for the whole request.
Status: in force.
Overrules: one card per change.

### D-004 2026-12-18 Linear search reads up to 500 issues

Decision: Linear search reads up to 500 issues.
Why: One search returns the full set of matching issues instead of stopping early.
Status: in force.
Overrules: none.

## Answers and tone

### D-008 2026-12-19 PDF reads cover 30 pages for every tier

Decision: PDF reads cover up to 30 pages for every tier.
Why: Every tier gets the same PDF limit.
Status: in force.
Overrules: none.

### D-007 2026-12-18 Group tone allows longer answers and jokes; unaddressed media is ignored

Decision: In groups Rais may give longer answers, with the long part inside the Details spoiler, and may make jokes. Voice notes and files that do not address Rais are never answered or transcribed.
Why: Groups can hold fuller discussion without flooding the chat, and media not aimed at Rais is left alone.
Status: in force.
Overrules: none.

### D-006 2026-12-18 Answer label is "Details:" with a colon

Decision: The answer label reads "Details:" with a colon.
Why: One fixed label keeps the answer format the same everywhere.
Status: in force.
Overrules: the label without the colon.

## Media and voice

### D-022 2026-12-20 Voice notes use Scribe v3 with name hints

Decision: Speech-to-text runs on ElevenLabs Scribe v3 with a list of product terms and member names sent as hints, which raises its price from 0.20 to 0.25 USD per hour of audio. When the API rejects the hints, the note is read again without them and no later note sends any.
Why: Scribe v1 ignored hints and misspelled names (Rais, UzSU, ORZU, people). The owner approved the cost on 2026-12-20, about 0.04 USD a month at current use.
Status: in force once the keyterm PR ships.
Overrules: Scribe v1 without hints.

### D-018 2026-12-21 Videos and video files are transcribed like voice notes

Decision: A video, or a video sent as a file, that addresses Rais is transcribed and answered like a voice note, with the same caps, spend accounting and trust rules. A video nobody addresses to Rais is never downloaded or transcribed.
Why: Owner request, 2026-12-21.
Status: in force since #97.
Overrules: none.

### D-005 2026-12-18 Recorder keeps audio and transcript only for 30 days

Decision: The recorder keeps audio plus transcript only, with no video, and keeps it for 30 days.
Why: Audio and transcript are enough for the record, and retention stays limited.
Status: in force.
Overrules: none.

## Mail

### D-003 2026-12-18 Mail alerts are read-only and routed by country

Decision: Mail alerts are read-only notifications routed per country: UK mailboxes to UK, Germany mailboxes to Germany, and the info mailbox to Global. Code, Canva and spam are filtered out.
Why: Each country sees only its own mailboxes, and noise from code, Canva and spam is removed.
Status: in force for the read-only alerts; sending access stays deferred until careful setup and the owner's word.
Overrules: none.

### D-024 2026-12-20 Mail alerts pass the link rule before they are posted

Decision: Every mail alert text (applications, correspondence summaries and the fixed lines) is escaped and then passes the link rule with no asker, as the mail digest does. A link to a site outside the trusted list is made inert.
Why: Application alerts post the raw mail body and correspondence alerts post a model summary the mail can steer, so an outsider writing to a watched inbox could otherwise get a clickable link posted to staff under Rais's name.
Status: in force once this PR ships.
Overrules: none.

## Calendar and meetings

### D-001 2026-12 Calendar meetings use Rais's own Google account

Decision: Calendar meetings run through Rais's own Google account, and Meet links are shown in exec groups.
Why: One dedicated account owns Rais's calendar, and exec groups get the Meet link to join.
Status: in force.
Overrules: none.

## Code questions

### D-009 2026-12-19 Code questions get plain-words answers only

Decision: Code questions get plain-words answers only, for everyone, with no code in replies for anyone. The uzsu-infra repository is excluded, and Rais never reads .env, key or credential-like files.
Why: Answers stay readable for every tier, and secrets never reach the model or a reply.
Status: in force.
Overrules: an earlier IT and leadership split.

## Idea box

### D-025 2026-12-21 The idea inbox belongs to the register owner

Decision: the owner of the idea box (digest, `/ideas`, Take and Skip) is the access register's `owner`, never the alert recipient. With no owner the idea box is off.
Why: Owner's word, 2026-12; ideas are a product backlog for the developer, not an alert stream for the chats.
Status: in force.
Overrules: none.

### D-026 2026-12-21 The owner's idea digest is sent without protect_content

Decision: the daily idea digest and the `/ideas` list are sent without protect_content.
Why: Owner's word, 2026-12; the owner is the only reader, so forwarding and saving stay possible for his own planning.
Status: in force.
Overrules: none.

### D-027 2026-12-21 Idea text is never logged

Decision: no log line carries an idea's title or summary; idea events log ids, counts, tier and status only.
Why: Owner's word, 2026-12; ideas are member-written text, kept only in the `ideas` table.
Status: in force.
Overrules: none.

## Privacy

Related rules sit under their own topics: the recorder keeps audio and transcript only for 30 days (D-005); code questions never read .env, key or credential-like files (D-009); forwarded, quoted and edited invites are refused, with speaker attribution and captions accepted as residual risks (D-011); idea text is never logged (D-027).

### D-028 2026-12-21 One answer path stores pages and history

Decision: Telegram private chats, groups, the web chat and Post all store pages and history through one function, so the link policy and ranks apply everywhere.
Why: technical ruling from the PR #108 review; a second path would skip the link filter or the rank.
Status: in force.
Overrules: none.

### D-029 2026-12-21 Access is checked fresh at every read and send

Decision: pages, history, send and post check Telegram membership without the cache. An unknown exec-group lookup denies on the posting path and lowers a reader to member elsewhere.
Why: technical ruling from the PR #108 review; a cached membership could outlive a person's removal from a chat.
Status: in force.
Overrules: none.

### D-030 2026-12-21 Answer rows carry their rank and history keeps the summary only

Decision: every answer row carries its rank, and rows from before ranks post as officer (exec groups only). History rows keep the summary only, so the 30-day deletion removes the details.
Why: technical ruling from the PR #108 review; a rank on the row keeps a lower reader and a lower group from seeing a higher answer, and the summary-only history makes the deletion complete.
Status: in force.
Overrules: none.

### D-031 2026-12-21 Page follow-ups are split out of this release

Decision: follow-up questions on a page are not part of this release and ship as their own change.
Why: technical ruling from the PR #108 review; the page and chat release stays small enough to review.
Status: Superseded by D-041.
Overrules: none.

### D-032 2026-12-21 One delivery authority decides every answer send

Decision: every answer send, in Telegram and in the web chat, goes through one delivery authority that checks access fresh for each attempt. All the reads of one attempt start inside it and run together, the decision is taken once they have all settled, and the send follows with no wait in between. A failed or unknown read refuses, except that a confirmed grant is never cancelled by an unknown read elsewhere and an unknown exec lookup only lowers a private asker to member. A summary is shown only while the asker's scope over every chat it names still holds, on new and replayed web results too.
Why: technical ruling from the PR #108 security review (Sol rounds 5 to 9). Reads to Telegram can never be simultaneous, so a revocation that lands while a sibling read of the same attempt is in flight is the accepted window.
Status: in force for ordinary replies, Post, summaries and the web chat. Scheduled briefs, cards, batch pages, status rounds and mail move onto it in the follow-up PR (D-035).
Overrules: D-029 where they differ.

### D-033 2026-12-21 Private chats and replies stay private

Decision: Mini App chats and their follow-ups are private to the asker. Posting to a group is an explicit "Post to chat" action. Public threads may come later.
Why: owner's word, 2026-12-21.
Status: in force.
Overrules: none.

### D-034 2026-12-21 Chat screen colours

Decision: the chat screen uses the approved board colours in light and dark, with no green, and the user bubble in #50709b.
Why: owner's word, 2026-12-21 ("Colors are right").
Status: in force.
Overrules: none.

### D-035 2026-12-21 Delivery authority lands in two PRs

Decision: PR #108 carries the delivery authority for ordinary replies, Post, summaries and the web chat. Scheduled briefs, cards, batch pages, status rounds and mail move onto it in a follow-up PR, which also removes the old send hook and adds a lint and architecture test that forbids raw answer sends.
Why: owner's word, 2026-12-21 ("Proceed"), on the proposed split.
Status: #108 part in review; follow-up not started.
Overrules: none.

### D-036 2026-12-21 The answer page uses the chat screen's blue accent

Decision: the answer page drops its green accent and uses the chat screen's blue (#1a64a5 light, #6ab3f3 dark), so the Mini App has one colour scheme with no green.
Why: owner's word, 2026-12-21, after browser QA found the page still green beside the approved chat screen.
Status: in force.
Overrules: the green accent of the earlier answer page design.

### D-037 2026-12-21 Answer pages from groups open for the asker only

Decision: an answer page opens only for the person who asked, in groups as in private chats. Other members of the group, execs included, are refused with the same 403. The asker must still be in the group and hold the page's rank.
Why: owner's word, 2026-12-21 ("keep all private"), on the question whether officers in exec groups may read exec answers.
Status: in force from the PR that carries this entry.
Overrules: the group rule of PR #108 (any current member of the group holding the rank).

## Site

### D-002 2026-12-17 Site shows Rais's real Telegram photo and name

Decision: The site shows Rais's real Telegram photo and name; any other people shown are invented.
Why: The owner asked for the real photo and name; private people never appear on a public page.
Status: in force.
Overrules: none.

## Process

### D-017 2026-12-20 Process: no human reviewers, merge under carte blanche until the first public version is tested

Decision: Rais has no human reviewers. RaisBobo PRs are merged and deployed under the owner's carte blanche until the first public version is tested, and after that each PR needs the owner's word again.
Why: Owner's word, 2026-12; the project has no human reviewers, so the review committee is the review of record.
Status: in force.
Overrules: none.

### D-038 2026-12-21 Server fixes S-01, S-02, S-03 applied

Decision: the plain-HTTP redirect goes to the site root instead of copying the decoded path (S-01); the host's nightly Postgres backup dumps `raisbobo` (S-02); Rais runs on Node 22 from `~/.local/node`, leaving the shared system Node 20 to the other apps on the host (S-03).
Why: owner's word, 2026-12-21 ("all"), on scheduling the three server findings of the 2026-12-20 security audit.
Status: applied on the production server 2026-12-21; DEPLOY.md updated in the same PR as this entry.
Overrules: none.

### D-039 2026-12-21 A different-family reviewer stands in during DeepSeek peak hours

Decision: when DeepSeek is in its peak hours, the review seat it would fill goes to a reviewer from another model family instead of waiting.
Why: owner's word, 2026-12-21 ("Use a different family reviewer if the deepseek is on its peak hours").
Status: in force; recorded in the review-committee skill.
Overrules: none.

### D-040 2026-12-21 A posted answer page opens for its group

Decision: a page created by the Mini App's Post to chat action opens for any current member of the group it was posted to who holds at least the page's rank. Every other page, including a page Rais made by answering in a group, stays for its asker only.
Why: owner's word, 2026-12-21 ("if you don't want it posted, don't post it").
Status: in force from the PR that carries this entry.
Overrules: D-037, for Post to chat pages only.

### D-041 2026-12-21 Follow-ups from an answer page continue in the main chat

Decision: a follow-up question asked from an answer page continues in the one main chat thread (`/app`), with the page's question and Markdown given to the model as the earlier answer it follows up on. The send carries the page id from sessionStorage, never a URL; the server checks the page's own access rule fresh on every send, replays included, and refuses a missing, expired or unreadable page with the common 403. The follow-up answer's rank is at least the page's required tier, so it hides again whenever the page does. In Telegram the page shows the WebApp back button back to the chat, and the answer footer reads "Kept until <date>".
Why: owner's word, 2026-12-21, closing the split D-031; everything stays private to the asker (D-033).
Status: in force from the PR that carries this entry.
Overrules: D-031.

### D-042 2026-12-21 Final chat design ships in three stages

Decision: the owner-approved round-4 chat board is built in three stages. Stage 1 covers the Dot palette in light and dark, the board motion, the action row under the newest answer with Copy, Reply and More, the Reply and Quote flows, a sent quote that scrolls to and highlights its original, and the Post to chat sheet; it adds `quoted_message_id`, `quote_text` and `quote_rank` to `chat_messages` and accepts an optional `reply: { messageId, quote? }` on send, with quotes trimmed and refused above 500 characters (the client cuts them first), passed to the model only as labelled data and never read back by message id. A stored quote is hidden from a reader below the rank the asker held when sending it, as exec and officer answers are. Accepted limit: a person demoted while an old answer is still on screen can quote it once more, the same as pasting it. The More menu shows only actions that work in this stage, so Post to chat and Posted stand alone and no reaction button appears until stage 2. Mic and plus stay hidden until stage 3. Follow-up, access, tier and posting logic do not change.
Why: owner's approved board and stage split, 2026-12-21; the stages keep the change small enough to review and stop dead controls shipping.
Status: stage 1 implemented on `feat/chat-final`; stages 2 and 3 not started.
Overrules: none.

### D-043 2026-12-21 Chat palette is the Dot black and grey, with a matching light version

Decision: the web chat drops the Telegram-blue dark tokens (`#0e1621`, `#17212b`) for a Dot-style black and grey dark palette and a matching light palette. The finished chat carries voice, files, reactions both ways, reply and quote, and message actions visible by default. Post to chat sits under More, the asker's bubble is `#50709b`, and the mic records voice messages only.
Why: owner, 2026-12-21, "I don't like the coloring" and approval of the round-4 board ("The design looks good, by the way. I like it.").
Status: palette, actions, reply and quote shipped in stage 1 (D-042); reactions, files and voice follow in stages 2 and 3.
Overrules: the round-3c Telegram-blue chat tokens.

### D-044 2026-12-21 Star Chamber and Supreme People's Council hold the top rank

Decision: The Star Chamber and the Supreme People's Council are the highest rank, above the exec groups; Superheroes and the Executive Circle are on the same level.
Why: owner, 2026-12-21.
Status: rank order recorded only; what the top rank unlocks beyond exec is open with the owner, and no access change is built.

### D-045 2026-12-21 Meeting invitees by name, group or chat, for every meeting creator

Decision: anyone allowed to create a meeting may name invitees by email, name, @username, "me", a branch leadership group ("UK leadership", "DE leadership": every branch-leadership role of that branch plus the Global chair) or the members of a chat the asker is in. Names resolve from the people register and prefer the branch of the chat the request came from, or the asker's own branch in a private chat. One entry that does not resolve refuses the whole list with the reason, so a meeting is never created without the people asked for. Cards show register names; only leadership in a private chat also sees addresses. The Do-it card stays. Google showing invitees to each other is accepted.
Why: owner's word, 2026-12-21 ("Marjona when sending msg from UK Groups is obviously Marjona (UK)", "Star Chamber members, it's 4 ppl", "There's no need for this kind of protection send mail etc").
Status: in force from the PR that carries this entry.
Overrules: none; D-011's exec-only rule stays for Linear invites and is not applied to meetings.

### D-046 2026-12-21 Group rosters are kept current

Decision: Rais is an admin without rights in the UzSU groups so it sees joins, leaves and every message; all groups were backfilled once from the owner's Telegram account (people who wrote recently); a nightly check confirms each known member is still in the group, and a monthly report names the gaps (register people without a group, group members without a register entry). Rais answers who is in a group from the same list (find_people with chat), for a group the asker is in at that moment.
Why: owner's word, 2026-12-21 ("do the same for other groups just in case", "good", "keeping track of come&gos is nice").
Rosters upfront: when an exec's message names one of their groups by its title, the member list (names, teams and roles, no emails, groups of up to 30) is looked up before the model answers and given with the question, because the model repeated an earlier "I cannot see it" from the chat history without trying the tool. A one-word title counts only in a question about who is there.
Status: backfill done on production 2026-12-21; the nightly check and monthly report are not built yet.
Overrules: none.

### D-047 2026-12-21 New members introduce themselves to Rais

Decision: newcomers fill in a short get-to-know-you form with Rais (full name, email, position; Telegram id and handle are taken automatically, nothing more private). Answers update the existing register entry when the person is already there. Existing members get the same form through a button posted once in each group. Rais itself sends the welcome and the form by default; the separately staged welcome bot is not used for it.
Why: owner's word, 2026-12-21 ("the welcome msg ... will be a direct questionnaire", "nothing too private", "exactly", "good", "Rais sends the welcome questionnaire; we'll use him as the default").
Status: not built yet.
Overrules: none.

### D-048 2026-12-21 PDFs up to 20 MiB and voice messages up to 10 MiB

Decision: A Telegram PDF may be up to 20 MiB and a voice message, audio message or round video note up to 10 MiB; all files of one turn together stay at or under 20 MiB. The owner's 50 MiB PDF limit applies to Mini App uploads later and is pending.
Why: Owner's word, 2026-12-21 (PDFs up to 50 MiB, voice up to 10 MiB). Two ceilings hold in the Telegram chat: the Bot API downloads files up to 20 MiB, so 20 MiB is the most a Telegram PDF can be; files go to the model inline as base64 (about +33%) and the Claude API refuses requests over 32 MB, so one turn's files stay at or under 20 MiB, leaving room for the prompt, history and tool rounds.
Status: in force from the PR that carries this entry; the 50 MiB PDF for Mini App uploads is pending a separate change with the Files API.
Overrules: none.

### D-049 2026-12-21 The chat gets motion and an independent second design to compare

Decision: a motion round follows the final chat design (wave typing dots with a "Still working on it" line, a progressive answer reveal capped at about 1.2 s, bubble rise, jump to latest, composer growth and send morph, copy check). Separately, Sonnet 5.6 high designs its own version of the chat and the stage 2 screens without seeing the approved one; both are shown side by side and the owner picks. The approved design ships first and does not wait; a winning redesign follows as its own PR.
Why: owner, 2026-12-21, "add animations for typing, revealing text and other QoL changes and UI/UX additions to the mini apps chat"; the redesign comparison is part of the work plan the owner approved the same day.
Status: motion in progress on `feat/chat-motion`. The second design was shown next to the approved one and the owner kept the approved one (2026-12-21, "A is great"); the second is not built.
Overrules: none.

### D-050 2026-12-21 Rais is a message channel between the owner and the development session

Decision: Rais sends the owner a private message when a piece of work he asked about is live or blocked. In the other direction, a private message starting with `/dev`, from the owner's verified Telegram id only, is stored for the development session instead of being answered. Approvals for deploys, deletions and spending stay in the development chat.
Why: owner, 2026-12-21, "can we set up Raisbobo as a communication channel between us?" and "yes" to the `/dev` replies after the chat design and the animations.
Both directions carry anything he wants to send, ideas and files included (owner, 2026-12-21, "send you stuff and ideas from there directly to you here ... and the other way around too").
Status: `/dev` and replies to a message starting with `Dev: ` are stored for the development session; live with its release.
Overrules: none.

### D-051 2026-12-21 Order of Rais work until 3 January

Decision: first the PRs in review (meeting guests, final chat design, larger files), then chat stage 2 (reactions and files), then making a replied-to message a Linear task. Alongside, a scope only, no build, for a UzSU meeting recorder connected to Rais. The nightly roster check, the status round, polls and reminders are not approved to start in this window.
Why: owner approval of the plan, 2026-12-21, relayed ("I fully approve all of that").
Status: meeting guests live; the rest in progress or not started. Making a task from a reply already exists as `create_issue` with `from_reply` and needs a check, not a build.
Changed by D-053: the get-to-know-you form comes right after `/dev`, before chat stage 2.
Overrules: the start of the nightly check and the gap report in D-046, which wait until after the window.

### D-052 2026-12-21 Rais checks a claim before he makes it, and runs on Sonnet 5.6

Decision: Rais states the current state of a meeting, task, list or group only when it was looked up in the same turn, and says he checked only when he did. The strong model moves from Sonnet 5.5 to Sonnet 5.6.
Why: owner, 2026-12-21, "he needs to check claims before saying them; update the model to Sonnet 5.6 since new models are out". Rais had said a meeting had no invitees from an old answer in the chat history, and explained the difference with a cause nobody had shown him.
How: the rule stands right before the person's message. In code, an answer written without any lookup that names a task key or meeting id the person did not write, speaks of invited people or overdue work, or says it checked (English, German, Russian, Uzbek), goes back to the model once and the person never sees it. The web search tool stays offered for a whole turn once offered, because Sonnet 5.6 refuses a conversation whose tools changed. A turn can therefore pass the daily search cap by up to 5 searches per model call (USD 0.05 each call, rare). The code reader keeps its tools on its last round for the same reason.
Cost: the price per token is the same as Sonnet 5.5. One extra model call only when an answer is sent back.
Status: built, live with its release.
Overrules: Sonnet 5.5 as the strong model.

### D-053 2026-12-21 Every member's email belongs in the register, and the form collects what is missing

Decision: the server register holds an email for every person of the UK, Germany and global teams, because meeting invites depend on it. Emails already known from membership applications, Linear and calendar invites are filled in once by hand. The form of D-047 collects the rest and moves ahead of chat stage 2. It also shows who has not answered yet, lets a person open it again to change an answer, and matches the answer to the existing entry by Telegram account. The owner sees the group message before it is posted.
Why: owner, 2026-12-21, "We need all those emails in the mapping and the registry", and that invites were built without asking where the addresses come from.
Status: live since 2026-12-22. The one-time fill is done, and the form collects what is missing.
Overrules: the order of D-051.

### D-054 2026-12-21 The form comes before Rais

Decision: a person fills in the get-to-know-you form of D-047 before Rais answers them, newcomers and existing members alike. Later changes are made by opening the form again or by asking Rais, who opens it.
Why: owner, 2026-12-21, "we're going to make them fill out the form first before using the bot. If they want to change something, they can do it, or prompt the agent to open up the form and edit some things".
Follows from it: the form shows what the register already holds, so most people only confirm and add their position. On the day of the decision 54 of 62 people with a Telegram account had an email in the register and 4 had a team and a role. A question asked before the form is kept and answered after it. A position typed into the form is information only and never grants access, which still comes from group membership.
Status: live since 2026-12-22, as changed by D-055.
Overrules: none; extends D-047 and D-053.

### D-055 2026-12-22 Known people are answered and teased, newcomers fill in the form first

Decision: a newcomer Rais knows nothing about fills in the form before he answers. A person already in the register on the day the form goes live is answered as before; when details are missing, Rais adds a short, funny note with a button, at most once in three days for each person. The form design and its four Telegram messages are approved.
Why: owner, 2026-12-22, "if we don't have information about the user, newcomer, okay, fill in the form ... concerning the users that are already there, how about Rais will be still answering them ... a button or a short note ... in a funny way". The three days are a choice of the build, so that the note stays funny.
Storage: what a person types about themselves is kept apart from the register. The Linear sync links accounts by the register's email and roles are matched by the register's name, so a typed value there could widen access.
Newcomers are found by the name in their form while they are in a team group; the card says that nobody confirmed the name. Decided by: Personal Agent stand-in (D-186).
Status: live since 2026-12-22.
Overrules: D-054 for people already in the register.

### D-056 2026-12-22 Rais accepts GIFs and stickers

Decision: Rais looks at PNG, JPEG, PDF and GIF files and at stickers sent in Telegram. A GIF or an animated sticker is read from its still preview picture, a sticker also by its emoji. The web chat gets files later, with the second chat stage.
Why: owner, 2026-12-22, "We need to allow accepting the PNG files, JPEG, PDF, and also GIF files ... because GIFs are really sent often. And what are stickers?". The web chat order was accepted the same day ("it's fine").
Rules out: reading the motion of a GIF; the server has no video tool.
Status: live since 2026-12-22 in Telegram; the web chat part is D-059.
Overrules: the earlier behaviour that ignored animations and stickers.

### D-057 2026-12-22 A meeting can use a Meet link that already exists

Decision: Rais accepts an existing Google Meet link when scheduling a meeting instead of always creating a new one. The link comes from a message people wrote, never from the model. A link in a message somebody forwarded here counts, wherever the forwarded message came from, and the card shows the link before the press. Links in Rais's own messages do not count. Rais creates no conference for it and does not change who may join.
Why: owner's idea of 21 December, "accept an existing Google Meet link when scheduling a meeting instead of always creating a new one". A second link puts people in two rooms.
Status: live since 2026-12-22.
Overrules: none.

### D-058 2026-12-22 Reactions in the web chat

Decision: a person puts one emoji on an answer of Rais in the web chat and takes it off again, and Rais sometimes puts one on the person's message. The emojis are one list of sixteen on the server, the first six as the quick row. A message holds one reaction, and a reaction sends no message to anyone. Rais's reaction comes as a marker line in the answer, so it costs no extra model call.
Why: decided within D-051. Decided by: Personal Agent stand-in (D-186).
Status: live since 2026-12-22.
Overrules: none.

### D-059 2026-12-22 Files in the web chat

Decision: a person adds up to five images (PNG, JPEG, GIF, WebP) or PDFs to a question in the web chat, under the limits of the private chat. A file is uploaded before the question and waits in memory for ten minutes at most; nothing is written to disk or to the database. History shows the kind and name of a file, never the file.
Why: owner, 2026-12-22, "We need to allow accepting the PNG files, JPEG, PDF, and also GIF files". Two calls, because the page shows the progress of an upload and can cancel it before the question is sent. Memory only, because the private chat keeps no files either; the caps (20 MB a person, 80 MB for everyone) follow from one process on a server with 1.6 GB free.
Follows from it: a restart or ten minutes of waiting loses an upload, and the page is told so. nginx needs its own location for the upload before the release.
Status: live since 2026-12-22.
Overrules: none; completes the web chat part of D-056.

### D-060 2026-12-22 Technical rulings on Linear changes, chat files and names

Decision, Linear: a repeated request is reported as already in Linear only when Linear refused the second send. A change that may have been sent before a crash counts as unconfirmed, and one known to be unsent does not. An officer's change stands when the check for its "who asked" comment cannot be made.
Decision, web chat: the page names each upload itself, so a lost answer never blocks the next upload. A draft during an upload survives a reload but not closing the app. Several photos show as a grid of two columns until the owner has seen it. Reacting to an older answer keeps the buttons in place.
Decision, names: a register entry with an email or a role no longer follows the name of its Telegram profile; its username still follows. A guest nobody knows is named "a guest outside the register" wherever addresses are not shown.
Why: each is the reversible option. Decided by: Personal Agent stand-in (D-186).
Status: Linear and web chat rulings live since 2026-12-22; the names ruling is live with its release.
Overrules: none.

### D-061 2026-12-22 Rais's reaction shows only the emoji

Decision: the chip of a reaction Rais puts on a person's message in the web chat shows the emoji without his name. The name stays in the label a screen reader reads.
Why: owner, 2026-12-22, "if rais sends an emoji, no need to show that it was from him, there's no one else there".
Status: live since 2026-12-22.
Overrules: the chip drawn on the board for D-058.

### D-062 2026-12-22 More file types, read as text

Decision: Rais also reads TXT, MD, CSV, TSV, LOG and RTF; XLSX, DOCX and PPTX; ODT, ODS and ODP; JSON, XML, YAML, HTML, ICS, VCF and EML; and HEIC photos, converted to JPEG. This holds in Telegram and in the web chat. Google Docs, Sheets and Slides stay readable by link. Refused: the old DOC, XLS and PPT, Apple's Pages, Numbers and Keynote (the person is asked for a PDF or the newer format), Office files with macros, archives, programs, scripts, and key or `.env` files.
Safety: the kind is decided from the content, not from the name alone. Only text is taken out; formulas, macros and links never run, and nothing outside the file is loaded. Limits on size and unpacking stop files built to exhaust the server. The file is not stored.
Limit: charts, pictures and layout inside Office files are not read; a PDF is better for those.
Why: owner, 2026-12-22, "allow all safe and sanitizable files including txt, sheets, gdocs, xlsx, csv etc", and "approved, go" to the list and the safety rules.
Status: built in Telegram and in the web chat, live with its release. HEIC photos follow by D-071. Voice, audio and video in the web chat are a later step.
Overrules: the file kinds of D-056 and D-059.

### D-063 2026-12-22 Group rollout after beta

Decision: Rais joins the remaining groups after beta testing. The group post that asks existing members to fill in the form is not sent yet.
Why: owner, 2026-12-22, "let's get out of beta testing first", "not yet" and "hm, no".
Status: active.
Overrules: none.

### D-064 2026-12-22 Voice messages in the web chat come next

Decision: voice messages in the web chat are built right after the file types of D-062, by the recording design of the approved board (one tap records, one tap sends, the transcript stands under the message). The last check is the owner's own phone, because access to the microphone inside Telegram is not documented.
Why: owner, 2026-12-22, "I dont see voice input, why&where is it?" and "ok proceed".
Status: live, 2026-12-22, version 0.24, tried by the owner on his phone inside Telegram.
Overrules: the order in the status of D-062, which left voice for later. Audio and video files in the web chat stay a later step.

### D-065 2026-12-22 Rais gets his own meeting bot on a separate server

Decision: the meeting recorder of D-005 is served by a bot of our own on a separate small server of about 6 USD a month. No recording service is rented. Meetings are open to anyone with the link, so nobody admits the bot, and Rais posts nothing when it could not join. The first step is a join test from that server, before anything else is built.
Why: owner, 2026-12-22, a spending cap on a rented bot is "not nearly enough", "we need our own version of that bot and I would rather rent out another VPS4 w 6$ a month for that".
Status: approved, not started. It starts after beta (owner, 2026-12-22), who orders the server then. Audio and transcript are kept for 30 days as in D-005.
Overrules: none.

### D-066 2026-12-22 Rais opens a file posted in a group

Decision: in the private chat Rais opens a photo, PDF or document posted in a group the person may read. The message is forwarded silently to the person and read like a file they forward themselves, and the file can be used again for one hour. Access is the discussion memory rule, checked again on every use. The limits are in SPEC, "Files posted in a group". A short answer keeps no source chat; a page does.
Cost: one more model call that carries the file each time someone asks for it (about 0.06 to 0.18 USD for a 20-page PDF on Sonnet 5.5, estimated from the SPEC figures, not measured), inside the existing per-person and monthly limits. No new service or storage; one nullable column.
Why: owner, 2026-12-22, a transcript posted in The Star Chamber could be found but not opened, and the summary that followed was of the chat instead of the file.
Status: live, 2026-12-22, version 0.25, tried with a PDF posted in a group.
Overrules: none.

### D-067 2026-12-22 Follow-ups to a full answer stay on its page as a thread

Decision: a follow-up to a full answer is asked and answered on that page, as a thread of its own. The main chat shows only that the thread exists, and a menu lists the main chat and all threads so each can be continued. Threads are private to the asker.
Why: owner's word, 2026-12-22. Today the follow-up lands in the main chat under unrelated messages.
Status: design approved (owner, 2026-12-22, "amazing, great job"), released 2026-12-22 with #144. A thread and its full answer are kept for 180 days after the last message (owner, 2026-12-22, "keep for 180 days"); a full answer without a thread is still deleted after 30 days. A chat summary is the exception: its page ends after 30 days whatever thread hangs on it (D-077).
Overrules: the hand-over of page follow-ups to the main chat, once built.

### D-068 2026-12-22 People can open their own separate chats

Decision: besides the main chat a person can start separate chats in the Mini App, each a completely new conversation with its own context. A thread is only the follow-up to one of Rais's answers. The main chat stays the private Telegram chat and is listed first as RaisBobo with his profile photo; the photo at the top of the menu stays. Separate chats are kept for 180 days after the last message, like threads, and count toward the same daily limits.
Why: owner, 2026-12-22, people may want to concentrate on something else there, as in ChatGPT or Claude.
Status: design approved (owner, 2026-12-22, "Yes, it's great. BUT, START ASAP"); released 2026-12-22 with #144. Started at once instead of on 25 December.
Overrules: the round-5 board where the top right button opens an empty thread and the menu says "Main chat".

### D-069 2026-12-22 Files sent in the Mini App are kept

Decision: photos and files sent in the Mini App are kept on the server for 180 days, visible to the sender only, with a storage limit, so that they can be opened again from the chat.
Why: owner, 2026-12-22, everything sent from either side should open, and the 180 days with a limit are confirmed.
Status: approved, not built.
Overrules: the rule that the bytes stay in memory only until the question is answered, once built.

### D-070 2026-12-22 Knowledge pages by role in the Mini App

Decision: a person picks a role in the newcomers form, checked against the groups they are in; leadership roles are never picked. The menu of the Mini App lists the few Notion pages that matter for that role, each opens as a full page, and a page can start a thread.
Why: owner, 2026-12-22, people should see the most important pages without having to ask for them.
Status: idea approved, design in work, nothing built. Members may read the pages listed for their role inside Rais even when a page is not public, and only the listed ones (owner, 2026-12-22, "Yes"); this is an exception to the rule that members read published pages only. Leadership keeps the list (owner, 2026-12-22). It follows separate chats and threads.

### D-071 2026-12-22 HEIC photos are converted by libheif in WebAssembly

Decision: a HEIC photo is turned into a JPEG on the server by libheif-js 1.23.7, in the file worker. The library is under LGPL-3.0 and is loaded unmodified as its own module, so it can be replaced. Limits: 20 MB a file, 50 megapixels, 256 MB of memory for the module, a longest side of 2576 pixels, a JPEG of up to 2 MB and 30 seconds a photo, where any other file has 10. A photo in tiles is decoded tile by tile. The JPEG encoder is our own (`src/files/jpeg.ts`), because it is small and needs no native package on the server.
Why: HEIC is part of D-062, and the model does not take it. A flaw in the decoder reaches the memory of the module and nothing else. Decoding by tiles keeps a 48 megapixel photo of an iPhone within the memory of a small server. Measured there, 12 megapixels take 3.6 s, 24 take 7.7 s and 48 (20 MB) take 13.5 s, so 10 seconds would refuse every photo of 48 megapixels.
Limit: a 48 megapixel photo that is cropped in the file has to be decoded whole and is refused as too big. The colour profile is dropped, so wide gamut colours look slightly paler.
Status: built in Telegram and in the web chat, live with release 0.28.
Overrules: none.

### D-072 2026-12-22 The Mini App is the default way in

Decision: with the release of threads, opening the bot leads to the Mini App, and everyone gets one message with a button to it. Forwarding messages and files to Rais in Telegram stays. A private answer without buttons or sources carries an "Open chat" button; answers in groups do not. Telegram offers no way to open a Mini App by itself when a chat is tapped, so the start message and the menu button lead there.
Why: owner, 2026-12-22, people should use the app version by default, while forwarding has to keep working. Leaving groups out is a technical ruling.
Status: approved, not built.
Overrules: none.

### D-073 2026-12-22 The details form takes over the Germany member form

Decision: the form is the first screen of the Mini App while details are missing, and the reminders alternate per person. It also asks what the Germany Google form asked: university and program for people studying or graduated, city, phone, date of birth, and optionally workplace and LinkedIn. The home address is not asked. The new fields live only in the server table, never in Notion, a log, a model prompt or an answer to somebody else, and are visible only to the Secretary-General and the team executives.
Why: owner, 2026-12-22, "we will still have all the information"; "we don't need their home address. Ask for the city"; date of birth "Yes, add that".
Status: fields approved, design in work, nothing built. The answers of the Google form are imported once the owner sends the sheet.
Overrules: the short list of fields in D-047 and D-055, once built.

### D-074 2026-12-22 Rais congratulates people on their birthday

Decision: on the day Rais sends the person one private message. The team's group hears of it only when the person switched that on in the form, off by default, with the first name and never the age or the year. Group posts start after beta (D-063), private ones with the form.
Why: owner's idea, 2026-12-22. The switch and the hidden year are a ruling, since not everyone wants the day announced.
Status: not built.
Overrules: none.

### D-075 2026-12-22 The Mini App shows Rais at work, with a slash list and topics

Decision: while Rais works, the app shows a moving mark with his playful verbs and, for a request with several steps, the list of steps. The composer opens a list of actions on a slash and a search for topics on a hash sign, both also in the plus menu. The server decides what is listed, and a choice never widens access.
Why: owner, 2026-12-22.
Refined the same day (owner, on the drawn screens): the plan stands on a card of its own; action cards are full width and come one at a time with a count, to swipe through or skip; a step that failed or was not done shows an icon and explains itself on a tap; an error offers Try again; a removed topic shows its icon only.
Status: designs approved, nothing built.
Overrules: none.

### D-076 2026-12-22 A changed group id is reported, not moved

Decision: when a basic group becomes a supergroup, Rais tells the owner both ids once and moves nothing by himself.
Why: technical ruling. Few such groups are left, and moving access and memory automatically is a large change for a rare event.
Status: built, goes live with the small fixes of 2026-12-22. Steps by hand are in DEPLOY, event `group_id_changed`.
Overrules: none.

### D-077 2026-12-22 A chat summary asked in private is a page kept 30 days

Decision: a chat summary asked in private is a page of kind `summary`, kept 30 days, and its text is stored nowhere else. An answer drawn from such a page is a summary page too. A rollback to older code applies the file rule to summary pages.
Why: a summary holds other people's messages, so its text stays behind the page's access rule and leaves with the page.
Status: built.
Overrules: none.

### D-078 2026-12-22 People Rais does not know get one greeting

Decision: a person proven to be in no UzSU chat who writes to Rais in private gets a short greeting that says how to get added by their team or how to join, with a "Join UzSU" button to studentsunion.uz/join, at most once in 24 hours. Nobody Rais has on record is greeted: listed in people.json or the exec list, held in the register of people by Telegram id, or recorded as a member of a chat, the door included, and not as having left it. So somebody who left every group but is still in the register gets silence. A lookup that could not be made gives silence, groups stay silent, and no model is called and nothing is stored about the person. A walkthrough demo for such people comes later, with no real actions.
Why: owner, 2026-12-22, silence left a newcomer with no way to learn who Rais is or how to get in. A group the bot was removed from cannot be asked, so without the record rule its members would be told they are unknown.
Status: built; the walkthrough demo is deferred.
Overrules: silence toward people without access in a private chat.

### D-079 2026-12-22 Real user testing before every visible release

Decision: before every release a person can see, the app is used from start to finish the way its users do, on a private copy with the real server, page and model and an invented world. Each feature has written stories with expected results, and the run is part of the release evidence. All releases so far are tested the same way once, the Mini App first. One run spends at most 3 USD.
Why: owner, 2026-12-22, features were not user tested with different cases, and he met plain flaws first himself.
Status: approved with its cost (about 10 to 15 USD once, then 20 to 30 USD a month, estimated). The private copy is being built.
Overrules: none.

### D-080 2026-12-22 Unknown links open after a question

Decision: every web link in the Mini App can be opened. A link to a site that is not known asks first, shows the whole address and says that Rais has not checked it. Nothing loads from the site before the yes. Only http and https addresses are links.
Why: owner, 2026-12-22, breaking an address into text protects nobody, since people open it anyway.
Status: design approved by the owner on 2026-12-22, built, not released. On a phone the question is a sheet, in Telegram on a desktop a dialog. Copying the link leaves it open.
Overrules: the rule that an unknown address is not clickable, for the Mini App only. Mail alerts (D-024) stay as they are.

### D-081 2026-12-22 The Mini App becomes the place to use Rais

Decision: people move from the Telegram chat to the Mini App, where new functions appear first. The Telegram chat later points to the app, and forwarding to Rais stays possible. Long own messages fold with Show more. A demonstration for people outside UzSU, on Haiku and without real actions, comes later.
Why: owner, 2026-12-22, one place is easier to build well and pleasant to use.
Status: direction set. The full move needs its own walk through groups, forwards, reminders and voice first.
Overrules: none.

### D-082 2026-12-22 An answer keeps the sources it names

Decision: an answer names the sources it rests on, and they are stored with it. They are shown again after a reload and on the page of a long answer, by the reader's rights at the moment of reading: a Notion page closed to members since then disappears for a member and stays for an exec. Web results are listed under the name of their site, at most three in all, only where the text shown has no link. A page posted to a group, a summary and an answer drawn from one list none.
Why: the first user test, 2026-12-22. Sources were gone after a reload, and pages the answer did not use were listed.
Status: done with the release of this change.
Overrules: none.

### D-083 2026-12-22 Every web address in an answer is a link

Decision: every http or https address in an answer to a person is a link, in Telegram and in the Mini App, also when the asker posts the answer to a group. In the Mini App a site that is not known asks first, and so does every t.me address except a message of a group. In Telegram the label of such a site is followed by its address written out. A label that names another site is replaced. Addresses with a user name or password, other schemes and Telegram links to chats that are not ours stay text. In code an address stands exactly as written. Text nobody asked for (cards, reminders, mail, summaries) keeps the closed rule.
Why: owner, 2026-12-22, shop links in a web answer came out as broken text, which helped nobody. The remaining risk is that a text planted in a page, mail or document Rais reads puts a harmful address into an answer, and in Telegram one tap opens it without a question from Rais.
Status: released. The question used Telegram's own pop-up until the drawn sheet and dialog of D-080 replaced it.
Overrules: the limit of D-080 to the Mini App, and for answers the rule that only trusted sites and addresses the turn found are links. Mail alerts (D-024) stay as they are.

How it is written: every accepted address is its own anchor in Telegram, and Telegram's own link detection does not decide what is a link. Where that detection starts and stops is not documented, so a raw address could be read together with what follows it, such as a handle, a chat of another owner or a second host. An anchor fixes both ends. Where no anchor is possible (the plain fallback, and links past the 100 entities Telegram keeps in one message), an address stays raw only when it stands alone with a sure end and holds no handle or Telegram address, and is inert otherwise. Telegram links most raw addresses itself, not all; one it leaves out is harmless text.

### D-084 2026-12-22 An answer promises only what happened

Decision: an answer that names Rais's own card when none was posted and none waits goes back to the model once, with a note. Code never cuts or replaces what a person gets: the second answer goes out as it is, and the first one when the second is empty or fails. This and the rule for unchecked claims together add at most one model call to a turn. A reminder with the target `team` is not set in private: Rais says so and names the group to ask in. A reminder for the asker says that only they get it; code does not guess from their words whom they mean. A refused summary costs the same Telegram lookups whether the chat exists or not. Pages of the asker's own country rank first. A page that is not found is never said not to exist, only that it is not among the pages the person may read.
Why: user test 3, 2026-12-22, answers told people to confirm a card that was not there, set a reminder for the asker alone and called it the team's, sent UK members to German pages and denied pages that exist.
Status: released 2026-12-22 with #142.
Overrules: none.

### D-085 2026-12-22 A posted answer shows the sources its whole group may read

Decision: an answer posted to a group lists its sources in the group text and on the posted page. A source shows only if every member of the group may read it: a web result, or a Notion page members may read. It is judged at posting for the group text and at every reading for the page, and a Notion page is listed by its published address, also when an exec posts. A page only execs may read never shows in a group, whatever the group's rank, and the poster is not told that one was left out.
Why: user test 3, 2026-12-22, posted answers carried no sources, so the group could not check them.
Status: released 2026-12-22 with #142. Needs the additive migration `20261222200000_posted_page_sources`.
Overrules: the part of D-082 by which a page posted to a group lists no sources. A summary and an answer drawn from one still list none.

### D-086 2026-12-22 "@" selects anything in the Mini App chat

Decision: one sign, "@", selects people, pages, runbooks, teams and groups, or a search for typed words. The server decides the list per person, by the rights of the tools that read the same things. A pick carries kind and id only, never a name, and is judged fresh at sending; one that does not stand is left out without saying why. A group Telegram cannot be asked about is not one the person is not in: the list or the question answers busy, and a question already sent shows the kind alone. A picked group reaches the tools by its id, which opens nothing its title would not. "Summarize a chat" opens the list of groups for whoever may name groups. Deleting the words of a message keeps its picks; each goes by its own button, or by Backspace in the empty field. Routines and a daily brief are not in the "/" list yet. An "@" pick never pings anyone. "/" lists what the person may ask Rais to do.
Why: owner, 2026-12-22, "@" for every kind of thing with a suggestion list, instead of "#", and a search still possible when nothing is found.
Status: released 2026-12-23 with #164.

### D-087 2026-12-22 The Mini App shows Rais at work and confirms cards

Decision: while an answer is being made, the Mini App shows its asker what Rais is doing, as fixed sentences per step without a word of the question. It lists the cards that wait, and they are confirmed there one by one or together with Do all. Linear comments, invites, polls, pins, ideas, saved facts, forgetting, changes to a meeting and meetings with invitees keep their own press, also in the app. Who may read a saved fact is chosen in Telegram only. Only a card that was never started can be pressed again. A card that failed with nothing made is asked of Rais again; one made in part, or possibly made, is reported as such and not as failed. A change that happened is reported as done, whatever fails or lapses after it. A save or forget card whose source message could not be looked up waits again and Telegram says so, unless a newer card corrected it meanwhile. A card shows only to an asker whose rank now opens its stored row. The regular check of an open page takes a membership answer up to 30 seconds old and, without one, says that the cards are unknown; loading the history asks fresh. How a card ended is told by the server, for 30 minutes after its end, and never read from the text of the chat. The work of an answer is shown for as long as the turn runs, and a page takes its line away after two minutes without news.
Why: owner, 2026-12-22, "allow confirm all and confirm one by one". Cards that reach other people or delete something must not leave on a press meant for several.
Status: released 2026-12-23 with #159. Overruled in part by D-104.
Overrules: none.

### D-088 2026-12-22 Rais sends the deadline reminders, in private

Decision: Rais takes the deadline reminders over from the Deadline Goose, for the German and UK workspaces, as one private message per person per morning. Someone Rais cannot write to gets the tasks of the group's own workspace in the department topic, and counts as not reached for the others. People come from the people register, matched to Linear by Linear id, then by email; a Linear user two people match equally is left out. An open overdue task is asked about the day after its due date and then every third day. Off by a setting, first on for the owner, then for everybody.
Why: the owner's word, 2026-12-22. The Goose serves six people in one group and stops asking after one day.
Status: released 2026-12-23 with #147, running for everyone since 2026-12-23 (`REMINDERS_MODE=all`), with the first morning run on 24 December; Deadline Goose is off. Built: the private run and its setting (`REMINDERS_MODE`), the overdue rhythm, people from the register for the run, the buttons and `/pause` and `/resume`, going through several tasks, the shared morning with the brief (the brief stands for the reminder, which goes out when the brief does not) and the owner's line of those not reached. Officers may press Done on tasks assigned to themselves. Open: new-task notices, `/tasks` and `/help` in private still know `config/people.json` only; the command menus do not list `/pause` and `/resume` in private chats. Overruled in part by D-112: reminders are no longer private first, with the group only as the way back.
Overrules: none.

### D-089 2026-12-23 A private chat remembers by tokens, not by 100 messages

Decision: the main chat and every separate chat send their history as a growing conversation of up to 50,000 estimated tokens instead of the newest 100 messages. It is cut to the newest 15,000 when it passes that, or when the person comes back after more than an hour. What was sent before is read from the prompt cache. Groups and follow-ups on a page keep the 100 messages, and so does a question whose stored start cannot be read. A turn that cannot read the cache (`/deep`, a long text, a picture or a PDF) sends the newest 15,000 tokens without 1 hour marks on them; the stored start moves only as it would for any question. A question and its answer stay together even when they are larger than that. Only cards that wait, run or ended in the last 24 hours are told with their text; an older one is `[card]`. A request with history that the API refuses with a 400 is sent once more without it, never after the turn changed something or posted a card.
Why: owner, 2026-12-23, "A concrete tokens number would be a more sensible number here". Measured before the change, on production from 15 to 22 December: the first model call of a question wrote the whole chat context anew, up to 12,515 tokens, and never read it from the cache.
Status: released with #148 (2026-12-23).
Overrules: the 100 messages and 60,000 characters of the recent messages, for private conversations only.

### D-090 2026-12-23 The leadership pool may go up to USD 150 a month

Decision: `MONTHLY_BUDGET_USD` may be set up to 150, the member pool stays at 50, so both together end at USD 200 a month. The default stays 70 and the server sets 150.
Why: owner, 2026-12-23, "We can raise that up to 200$ if needed, no worries". The exec pool cost USD 17 in eight days and 4.29 on the busiest one, at which pace 70 would end after about 16 days.
Status: released 2026-12-23 with #146; the server value follows with the next restart.
Overrules: the exec ceiling of USD 70.

### D-091 2026-12-23 Numbers in an answer show which source a sentence rests on

Decision: under an answer stands one quiet line with its sources, and small numbers in the text show which sentence rests on which source. Code gives each source its id, so a number is never invented. A source with a valid mark counts even when the model's sources line leaves it out. The app shows up to eight sources, Telegram the first three in the order of the numbers and no numbers in the text. A source the reader may not see goes with its numbers, and the rest is numbered again. With one source there are no numbers.
Why: owner, 2026-12-23, "B for sure but add citation numbers too why not". B is the drawn quiet line with its sheet and popover.
Status: released 2026-12-23 with #152. Twenty questions on the real model were checked by hand, 114 marks: one mark stands at the wrong sentence, and three sentences misread the page their mark names (all by Haiku, for members). The bar was at most 1 mark in 20, so the numbers ship. A mark shows where a sentence comes from, not that it is right.
Overrules: the limit of D-082 to three sources, for the Mini App.

### D-092 2026-12-23 Tools load in groups when a question needs them

Decision: a request carries a few tools and `load_tools`; the other tools wait in named groups and come with their rules when a question needs them. Words of a question that plainly name a group, and a card that waits, load the group before the first model call.
Why: owner, 2026-12-23, on the 30,551 tokens of instructions sent with every call: "gotta do smth here even my opus claude code agents dont use that much for instructions".
Status: released 2026-12-23 with #150. Forty questions on the real model called the expected tool in 40 of 40 cases, with 42% fewer tokens sent. The idea offer stays in every request: inside a group the model never loaded it.
Overrules: none.

### D-093 2026-12-23 A private chat keeps a running summary of what left its history

Decision: when the start of a private chat's history moves, one Haiku call adds the leaving messages, up to 160,000 characters a step, to a stored summary, asked for at most 350 words and cut at 1,500 tokens, which then stands unchanged ahead of the history until the next move. It takes the place of the brief written for every question. A brief starts beside a step that takes longer than 4.5 seconds, and a brief that is ready before the step ends the wait; the step is then stored for the next question. After a step whose call was sent and gave nothing the conversation is left alone for 10 minutes and the brief stands in. It carries the highest rank of its sources, holds nothing of an answer bound to a group, and goes in the same transaction as any message it covers. A database trigger does that, so that no way to delete a message can miss it, an older server after a rollback included.
Why: owner, 2026-12-23, layer 1 of the personal memory: a question two days later about something settled earlier gets the decision with its date, without a search.
Status: released 2026-12-23 with #153. Measured on the real model on 2026-12-23: six steps, with 17,000 and 66,000 tokens in, took 3.3 to 4.0 seconds, so a brief after 3 seconds would have started beside nearly every step for nothing; hence 4.5. Not measured on the real model: the quality of the summaries.
Overrules: the brief of D-089 for private conversations, wherever the summary reaches.

### D-094 2026-12-23 A message sent while Rais answers waits for the answer

Decision: in the Mini App a message sent while Rais answers waits in a slim row above the field and is sent by itself once the answer is on the page. One waits per conversation; a second one joins it as a new line. The pencil takes it back into the field and the x removes it with Undo. After a failure, a refusal, the details form or a fixed line in place of an answer the row says "Not sent" and it is never sent by itself, except when Try again on the question it waited for is answered. After a reload its words are a draft and are not sent. A question that was not sent can be removed on its own.
Why: owner, 2026-12-23, "yes!" to a waiting line and "B" to the drawn row. A correction such as "make it 20:00" has to reach the card it corrects, so it goes after the answer and never into a failure.
Status: released 2026-12-23 with #156. A "Send now" that stops the running answer may come later; a queue of several messages and reordering are dropped.
Overrules: none.

### D-095 2026-12-23 Whole answers in the main chat, threads for the long ones

Decision: in the Mini App the main chat shows an answer of up to 1,200 characters whole. A longer one shows its summary and the button "Continue in a thread", which replaces "Open full answer". An answer of 600 to 1,200 characters that covers several points (a list of four or more items, a table, or two or more headings, judged by code) is whole and offers a thread with the same button in a quiet colour, but not right after an offer that was ignored. Separate chats and threads show every answer whole. Chat summaries follow the same rule and stay stored only on their page. Telegram keeps its limits. What the reader sees in the main chat or a separate chat, Rais remembers there: the row holds it, not only a page. So an answer in a separate chat gets no page, and one in the main chat gets a page only when it is shown in part and longer than 1,500 characters with its details. A row without a page holds the whole answer for as long as the conversation keeps its messages; from 1,201 characters on the chat shows its first part and the thread the whole. The first part is cut at a line within 600 characters, or at a word when the line is long, and never ends with a heading. An answer drawn from other chats or from the page of a group is the exception: with details and longer than 1,200 characters, or with a table or a long list, it stands on a page that closes with them, and its row holds the summary only. On a post into a group an answer without a page gets one when it is long, except a text with a code block and an answer that came through Telegram, which may be code and go out without a page.
Why: owner, 2026-12-23, "He's now showing short answer instead of full one and forcing users to use threads".
Status: released 2026-12-23 with #155. No migration.
Overrules: the first part with "Open full answer" for answers with a table or a long list in the Mini App, and for every long answer in a separate chat.

### D-096 2026-12-23 Everything in the Mini App moves, and one place moves the list

Decision: every change on the chat page has a transition. The message list keeps the node of each row, and `site/chat/assets/motion.js` alone moves it: a change is applied at once with its final scroll place, and the rows in view travel there in one move. A bottom sheet follows the finger from its handle and closes past a third or on a flick; a finger from the left edge pulls the menu in. An answer no taller than half the view comes up with its words in one move, a longer one is walked down, and while a message waits only as far as its start stays under the header. The bar above the field and the height of the composer change at once, since their travel would lay the list out on every frame. The row of a waiting message is the exception: it opens and closes its height within 240 ms, and the list holds its reader.
Why: owner, 2026-12-22: "everything needs an animation and transition", "we need to make the mini app as smooth as possible".
Status: released 2026-12-23 with #154. Not tried in Telegram on a phone.
Overrules: nothing.

### D-097 2026-12-23 A thread shows its answers whole and can quote them

Decision: a thread always shows an answer in full. It starts no thread of its own, and links to useful pages stay. Every answer in it, the one it grew from included, can be quoted and replied to. A quote made in a thread goes with the page of the answer the thread belongs to.
Why: owner, 2026-12-22, "threads do not create another inner threads, always show a full answer in a thread unless it leads to useful pages", and "quotes in replys in threads are created right? apparently the init thread answer doesnt have that".
Status: released 2026-12-23 with #149.
Overrules: nothing.

### D-098 2026-12-23 The row of an answer closes with the chats it was drawn from

Decision: every stored message of an answer names the chats whose files it was drawn from and the group whose page it follows, not only its page. Its text is given out, in the Mini App, to the model, in a thread, in a post and as a quote, only while the reader is still in them. Otherwise a neutral line stands in its place. One function decides it for rows and pages alike, and a lookup that failed counts as not open. An answer to a reply that quotes such an answer, on Telegram or in the Mini App, takes its chats on. Confirmation cards belong to the rule: a card proposed from such an answer closes with its chats, in the list and at a press in the Mini App, at a page turn in Telegram and in what the model is told of it. A summary of a group leaves out Rais's answers there that were drawn from another chat, whoever asks for it.
Why: a short answer has no page and kept no source chat, so a person who left a group could still read, search and quote what Rais had told them from its files.
Limits: an answer without a page from before the migration has no mark and stays readable. A later question that quotes nothing takes over no chats, although the history it is asked with may hold such an answer, because most later answers would then be bound. A card proposed in a thread is not marked. An answer that rests on group messages found by a search, not on a file, is not marked. On Telegram the "Already done" lines and the "Not done: step" notes ahead of them are not marked unless they are part of a marked answer, and the step titles in the notes may hold words from a chat's file. A message already sent on Telegram stays there. "Do it" and "Cancel" on a card in Telegram stay usable after its asker left the chat, because their message already shows the text. A long card whose message has no row, such as an officer's in an exec group, turns no page after a restart. When its row was forgotten or never stored, a reply to it within 180 days still hands its text to the model. A saved fact an exec confirmed from a group's file goes by its own visibility, so it stays readable to someone who left that group.
Status: released 2026-12-23 with #160. Migration `20261224100000_answer_source_chats`, then `scripts/mark-answer-sources.sql` once the new build is up.
Overrules: the limit that a short answer keeps no source chat and stays in the person's own memory after they lost access to the group.

### D-099 2026-12-23 Section cards in the chat

Decision: in the Mini App an answer with two or more sections shows as cards in the main chat, in separate chats and among the follow-ups of a thread, as a thread shows it, one step smaller. The text before the first section stays a bubble. With one section or none the answer stays the bubble it was. A quote made in a card belongs to the whole answer, and the jump back marks the whole answer. Telegram messages, the answer page and the model's instructions are unchanged.
Why: owner, 2026-12-23, "Can we have the formatting from threads in normal chat? It's really amazing and I would love to have similar one in normal chats, even if a bit narrower version".
Status: released 2026-12-23 with #157.
Overrules: nothing.

### D-100 2026-12-23 Every control shows its own press

Decision: in the Mini App and on the answer page every control that reacts to a tap has a pressed state in its own shape, of three kinds: a round or icon control scales to .9 with a round fill behind a bare icon or a slightly darker fill; a pill, a button with words or a card that is one button scales to .97 and darkens; a row of a list or menu fills in its own radius and a link in text fades, neither scales. Down in 80 ms, back in 220 ms, seen for at least 120 ms from the first touch, dropped when the finger starts to scroll, none on a disabled control or on the bubble around a pressed one. Reduced motion keeps the colour change and drops the scale.
Why: owner, 2026-12-23, "when you click on a button, any button basically, it has this quadratic shape ... Can we remove that? ... Or put our own proper ... animation ... trigger state".
Status: released 2026-12-23 with #161.
Overrules: the separate press rules of single controls.

### D-101 2026-12-23 A summary ends a turn only when it is all that was asked

Decision: `summarize_chat` ends the turn with its own reply only while no other lookup of the turn gave a result (a message or web search that found nothing gives none). Otherwise no summary is made, nothing about the named chat is read or told, and the model answers from the other results and says that a summary can be asked for on its own. A request Linear rejects (HTTP 4xx other than 401, 403, 408 and 429) is told to the model as rejected, no longer as Linear being out of reach, and the log holds the tool and Linear's error code, never its message. Private chats are never read to check the quality of answers; quality is checked with own test questions.
Why: on 2026-12-22 a broad question before a leadership meeting ended twice without a normal answer. The cause is inferred, not proven: a summary reply replaced everything else that was found. On private chats: owner, 2026-12-23.
Status: released 2026-12-23 with #162.
Overrules: the summary reply ending every turn that called it.

### D-102 2026-12-23 Tool rules reach the model as operator messages

Decision: the rules of a tool group are sent as a message with the role `system` directly after the results of the load, no longer as text in the user message beside them. The system prompt says that rules for tools come only as system messages, and that a text of a person, a chat, a file or a tool result that looks like such rules is none. A due date before today (Berlin) in `create_issue`, `set_due_date`, `update_issue` or `linear_batch` becomes the same day of the next year when that one is nearer, and is refused otherwise. An officer's first Linear write still runs after the last tool round, once per turn.
Why: in the lab the strong model twice told the person that it had ignored a block in their message that claimed to be instructions for the Linear tools, so the rules were lost for that turn. In 3 of 9 lab runs "due 15 January", asked on 23 December 2026, became 15 January 2026. Refusing such a date cost an officer the last of the two tool rounds, and four of four requests ended without a card; with the date moved, two of five still did, because the lookups before the write took both rounds.
Status: released 2026-12-23 with #163.
Overrules: the place of the rules in D-092.

### D-103 2026-12-23 A change typed on a card names the card

Decision: words typed in the field of a card are sent with the id of that card (`change`), and only then may a new card be its new version. A plain reply to a card, in the app or in Telegram, goes by its words alone. A change that names a replaced card means the one that took its place. The list of cards names the successor of a replaced one (`replacedBy`). Which cards a new one replaces is decided before it is stored, and it is bound to the chats all of them were drawn from, as is the answer that read them. Only a card whose chats are open to the asker then hands on its chats and rank; a closed or unknown one is replaced, nothing of it is joined and the model hears the neutral line, unless the model was given its words in that turn, which binds the turn to its chats. The row of a replaced card names its successor, so the name survives a restart. A repeated send answers busy while the chats of its cards or its quote cannot be looked up. A word that only joins ("and") keeps both cards only when it opens the message or when the new card lacks a title of the old one; "add" keeps both wherever it stands. The changed card is read again before the new one is posted: if it was pressed to run, no new card is made and the model is told how it ended. A press that lands after that read has the new card taken back. A card that was cancelled, skipped or expired meanwhile leaves an ordinary card. One call that works takes one failed step of its tool out of the live steps, never one of its own round.
Why: the review of 2026-12-23 found that a change went out as an ordinary reply and the server guessed from its words what was meant. A second change of one card left two waiting cards for the same tasks, a request for one more thing replaced the card, and a new version lost the chats of the old one, so it stayed readable to a person who had left them.
Status: released 2026-12-23 with #159.
Overrules: nothing.

### D-104 2026-12-23 Cards say what will happen

Decision: one action is a card about the task with its field always above Do it and Skip. Several actions are always a plain list with leave out, open in place at full width, Do all and One by one. Steps and results fold to a quiet line. A change is typed on the card itself.
Why: owner, 2026-12-23.
Status: released 2026-12-23 with #159.
Overrules: D-087 in part.

### D-105 2026-12-23 Few tests, each for something a person would notice

Decision: a fix extends the test that covers its rule; it brings a new test only when none exists. Tests stay for access, private words, limits and money, nothing running twice, and data that must survive. Looks, fades and timings get one test per kind of surface. A test file is trimmed when it is next worked on.
Why: owner, 2026-12-23, on the number of tests. The suite had grown past the product code, partly with one test per review finding.
Status: in force. The first seven files of the page and the web chat are trimmed.
Overrules: nothing.

### D-106 2026-12-23 Rais knows the person's other app chats

Decision: a search of the chat memory asked in a person's main chat or a separate chat reads all their own conversations that are not deleted, threads included; asked in a thread or a group it reads what it read before. A hit of another conversation carries the name of that chat, and an answer that rests on it names the chat and the day. The prompt lists up to 8 other separate chats by title and date. Rank and origins are still judged per message, and an answer drawn from a group or its files is found only in the conversation it is in. A message is forgotten or saved only from the conversation it is in.
Why: owner, 2026-12-23, use of other chats "yes". What was settled in a separate chat was not found from the main chat.
Status: released 2026-12-24 with #166.
Overrules: none.

### D-107 2026-12-23 The menu stands open on a wide window

Decision: from 872 px of width and 600 px of height the Mini App's menu stands open beside the chat as a column of 312 px. It can be hidden with its button, and the device remembers that. Under either limit it is the drawer, unchanged. Ctrl or Cmd with the full stop is not bound.
Why: owner, 22 Dec 2026, approved board of the wide screens. A wide window has room for the list and the chat at once.
Status: released 2026-12-24 with #167.
Overrules: nothing.

### D-108 2026-12-23 The phone keyboard stays as it is, and a thread is offered in blue

Decision: with the phone keyboard open, the plus menu opens and closes over it, so nothing moves. Opening the card of a person named in a sent message never opens the keyboard. The Quote and Reply pop-up is gray in the dark scheme and stays blue in the light one. "Continue in a thread" is a blue button with the thread icon, the same under a cut answer and under a full one. It stands under the answer, leftmost, before the actions.
Why: owner, 2026-12-23, after using the app on the phone. The gray text link was easy to miss.
Status: released 2026-12-24 with #167.
Overrules: the gray style of the offered thread link.

### D-109 2026-12-23 No jokes in answers about UzSU work

Decision: a concrete question about working with or in UzSU gets a friendly, plain answer without a joke, for every rank, in private and in groups. The TL;DR of an opinion on UzSU work is serious too. Banter, small talk and questions that are not fully serious may be joked with. In doubt the answer is serious.
Why: owner, 2026-12-23.
Status: released 2026-12-24 with #167.
Overrules: the rule that every answer carries a little humour, and D-007 for concrete work questions.

### D-110 2026-12-23 Rais keeps notes about a person, private to them

Decision: Rais notes lasting things a person says about themselves on his own, says so under the answer, and one press takes it back. The notes are private to that person, the same in Telegram and in the app, and never used in a group. Memory is a page of its own in the app. Taking something back is shown as a curved arrow, never as a word.
Why: owner, 2026-12-23. People should not have to tell Rais the same thing twice, and must stay in control of what he keeps.
Status: released 2026-12-24 with #168.
Overrules: the word "Undo" wherever the app showed it.

### D-111 2026-12-23 Feedback goes through Rais, and rules in code choose the readers

Decision: everyone sends feedback to Rais. Fixed rules in code choose the readers from the kind, the persons concerned and the country, and nobody reads feedback about themselves. The model only proposes kind and persons, and in doubt the narrower audience reads. Anonymous is a setting of the case, never a second way of sending, and nothing about the sender of such a case is stored. Feedback about a person listed in `globalOnlyAbout` goes to UzSU Global only, which is the owner alone for now. Feedback about UzSU Global itself goes by private message to the heads of the country the case is about, for Germany the two German heads, otherwise two members of the Star Chamber, for now. The form is a page of its own, and each kind has an icon.
Why: owner, 2026-12-23. People did not know whom to tell, the Feedback Toaster serves Germany only, and leaders sit in the very groups that would read feedback about them.
Status: released 2026-12-24, the move from the Toaster is open. The tables, the rules, the store, `/feedback`, the proposal by the model, the draft card, the delivery to the readers and what readers and senders do with a case in Telegram, the pinned board of open cases in each group and the reminder after 3 quiet days, the form and "My cases" exist. Names of the register are shown only to people Rais serves. A name that fits nobody is kept as the sender wrote it and shown to the readers only; one word of it, of three letters or more, that begins a word in the name of somebody of UzSU Global is enough to count the case as about that person, so in doubt it does not reach them. The same word then takes out the readers of feedback about UzSU Global whom it fits. The price is a wrong match: a case about somebody who shares such a name goes to those readers instead of UzSU Global, or cannot be sent when nobody is left. A case about UzSU Global itself cannot be sent while `aboutGlobal` names nobody for its country.
Overrules: nothing.

### D-112 2026-12-24 Tasks are reminded in the group of their board

Decision: the Linear board of a task names the group that shows it.

| Linear board | Goes to |
|---|---|
| Superheroes (workspace DE_IT, team UZSP) | Superheroes group, topic of the person's department |
| Executive Circle (workspace UK_EXEC, team UZC) | UK Executive Circle group, topic of the person's department |
| Either board, with the label "leadership" (any case) | DE: Supreme Council. UK: Star Chamber |
| Either board, person listed in `leadershipFor` | the leadership group of that country |
| Any other board | private message only, never one of these groups |

Each task gets a silent post in its place, and the person gets one private message with sound that links to the posts of the groups they are in. Tasks are sorted by person. The exec and leadership groups come first; department groups with a "Task Mgmt" topic come after the test. The Global team is not part of the leadership rule. A task with the label "leadership" is never shown in a department topic, also with the settings form for one group: without a leadership group it is shown in no group. Only groups of kind `exec` in the access register may show tasks.
Why: owner, 2026-12-24. A task belongs where its team talks, and the private message alone was not seen by the team.
Only tasks with a due date are reminded, so a new assigned task without one is asked about once before its card is posted.
Status: released 2026-12-24 with #169.
Overrules: private reminders only (2026-12-22) and the private-first part of D-088.

### D-113 2026-12-23 Email addresses are written normally

Decision: Rais writes an email address the way it is typed, in every chat, the app and plain text. Web addresses keep the link rule.
Why: owner, 2026-12-23. Addresses came out as `name[@]site[.]com`, which nobody can copy.
Status: released 2026-12-24 with #167.
Overrules: the part of the link rule that made email addresses inert.

### D-114 2026-12-23 A German phrase now and then

Decision: where joking is allowed, Rais mixes a short, funny German phrase into about one reply in four, at random, whatever the language of the chat, without a translation. The phrase is decoration and never carries information, because many readers, in the UK above all, know no German. Never in an answer to a serious question (D-109).
Why: owner, 2026-12-23, to show that Rais is made in Germany.
Status: released 2026-12-24 with #167.

### D-115 2026-12-24 A sitting in the app is recapped in Telegram

Decision: what a person asked in the app comes to their private chat as one short silent message, like the summary after a call. It is sent after 15 quiet minutes, also when the app is still open. Its button carries ids only. The next sitting is added to it by an edit until something else is sent or written in the chat, which seals it. Answers that rest on a group or on a chat summary are told by the title of their chat only. When something it tells is deleted in the app, the whole recap is taken away once the deletion can no longer be undone, never reworded. Cards that still wait get no line, since a card lives ten minutes.
Why: owner, 22 Dec 2026, recaps like a call summary. Somebody who scrolls through Telegram sees what was asked in the app and gets back to that place, and what a person deletes must not live on in a message already sent.
Status: released 2026-12-24 with #172.
Overrules: nothing.

### D-116 2026-12-24 A task set in a leadership group goes to the exec team of its country

Decision: a new Linear issue asked for in the Star Chamber goes to the UK Executive Circle team, and Rais does not ask for the team. Another team is used when the person names one. The Supreme Council follows the same rule with the Superheroes team. The label "leadership" stays the person's choice; where the reminders are shown follows D-112 as before.
Why: owner, 2026-12-24. The team is read from `config/departments.json`, so no group is named in the code.
Status: released 2026-12-24 with #173.
Overrules: nothing.

### D-117 2026-12-24 Rais signs with the detective, never with the old man

Decision: the emoji of reminders, boards and introductions is 🕵️. The old man face is not used anywhere, and the prompts forbid it.
Why: owner, 2026-12-24, it did not look right.
Status: released 2026-12-24 with #173.
Overrules: the emoji of the Goose takeover.

### D-118 2026-12-24 No morning list per topic

Decision: Rais posts no morning list of due and late tasks in the topics. The pinned board and the reminder of each task are enough.
Why: owner, 2026-12-24.
Status: decided, nothing to build.
Overrules: nothing.

### D-119 2026-12-24 "Open Rais" in a group opens the app

Decision: the button under a task in a group opens the Mini App, not the private chat. Without a short name for the app it still opens the chat. The app asks once per device, through Telegram's own question, whether Rais may write, because somebody who never started the bot would get no private reminders.
Why: owner, 2026-12-24. Telegram allows only links under a group message, and the link of the app opens it in one press.
Status: released 2026-12-24 with #174.
Overrules: the button to the private chat in D-112.

### D-120 2026-12-24 The Feedback Toaster moves to Rais with its cases

Decision: all cases of the Toaster, open and closed, are imported into Rais in one evening, and the Toaster then only leads to Rais. The same people read each case as before. An anonymous case keeps its key and gets no sender and no time. What Rais has no field for goes below the text. Nobody is told again of what happened before the move. `/start feedback` opens the question of `/feedback`, so the link from the Toaster takes one press.
Why: owner, 2026-12-24, "Toaster, move it fully". Cases that are still open keep their readers, their senders and their keys, so the Toaster does not have to run on for them.
Status: the import and `/start feedback` are built 2026-12-24. The handover is built in the repository of the Toaster. The move itself is postponed by the owner on 2026-12-24 ("we can skip that part", "for now") and starts only when the owner names it again. The Toaster keeps its own copies until the owner decides on their deletion.
Overrules: Must 7 of the feedback plan (D-111), by which the Toaster ran on until its open cases were closed.

### D-121 2026-12-24 A skill is a name and a sentence

Decision: people write skills as a name and a plain sentence and send them as `/name`. There is no command language and no code editor. A skill is private to its person and works in the app and the private Telegram chat, never in a group.
Why: owner, 2026-12-24, "it feels like sending commands", "Setting up skills must be as easy as possible for everyone". The drawing was approved the same day ("Proceed").
Status: built 2026-12-24.
Overrules: the reading of 2026-12-23 by which skills were runnable code.

### D-122 2026-12-24 Scheduling is said to Rais, and Routines lists it

Decision: a skill is scheduled by telling Rais when it runs. The Routines page lists the daily brief, the scheduled skills and the private reminders, each with a switch. Execs may schedule three skills each. A run only looks things up and answers in the own private chat.
Why: owner, 2026-12-24, "Yes" to scheduling by telling Rais with the Routines page and the daily brief of the first drawing.
Status: built 2026-12-24.
Overrules: nothing.

### D-123 2026-12-24 Skills run on Haiku

Decision: every skill is answered by Haiku, the built-in ones and scheduled runs included. Other questions of execs stay on Sonnet while the monthly API credits cover it, and go to Haiku when they end.
Why: owner, 2026-12-24, "ofc use haiku for skills", "the fact that I have 200$ API creds is what allows use to use sonnet instead". Ten daily runs cost about 1 USD a month (estimate).
Status: built 2026-12-24. A comparison in the lab on invented data gave 14 of 15 good answers each, at 0.022 USD with Haiku and 0.347 USD with Sonnet. Haiku answered two Uzbek requests in English.
Overrules: nothing.

### D-124 2026-12-24 Order up to release 0.5

Decision: the Toaster's cases move first, then skills with the daily brief and Routines, then the app opens first everywhere, then release 0.5 with a feature list and a video for testers.
Why: owner, 2026-12-24, "I would add them before making the video".
Status: in progress.
Overrules: release 0.5 and the video before these features (2026-12-23).

### D-126 2026-12-24 The "/" list shows everything Rais can do

Decision: the "/" list shows every capability the person can use, sending feedback and one's cases included. `/skills` shows the whole list, in the app and in the private Telegram chat. `/cases`, `/my-cases` and spellings like them open one's cases.
Why: owner, 2026-12-24, "All functionalities of the app must be able to be looked up using /skills", "/cases /my-cases etc should all lead and show cases". Rais recommended `/feedback`, which the list did not suggest, and could not say how a case is checked.
Status: built 2026-12-24.
Overrules: nothing.

### D-127 2026-12-24 A jump from a quote marks the quoted words

Decision: a press on a quote or a reply marks the quoted words, or the one card that was replied to, and not the whole message.
Why: owner, 2026-12-24, "a whole msg is accented instead of the actual quote".
Status: built 2026-12-24.
Overrules: the mark on the whole message.

### D-128 2026-12-24 Facts about people and accounts the task and feedback features rest on

Decision: the shared account @uzsu_germany belongs to the executives and counts like a bot in the member check. The Deadline Goose is obsolete, Rais has taken over its reminders. The Finance and Cooperation executive post is vacant until a successor is named, its reminders wait until then.
Why: owner, 2026-12-24, "Only us, that's our own exec acc", "Goose is obsolete now, right?", "Madina is out of fincoop exec position".
Status: in force. The successor is open.
Overrules: the Finance and Cooperation holder on the Notion structure page, which is corrected once the successor is decided.

### D-125 2026-12-24 A recap is a heading and a short summary

Decision: a recap reads "Summary of your conversation in the app", then in one or two sentences what came out and what is still open, written to the person and in the language of the chat. The title of a chat stands there only when the recap covers more than one. A summary is not cut in the middle of a sentence. Without the model the newest question stands there after "You asked:", cut at a word. Every recap with an answer is written by the brief model, also one of a single short question.
Why: owner, 2026-12-24, after the first recap in real use. It was headed "Main chat", told the conversation again as "the person asked, the assistant said", and broke off in the middle of a word.
Status: built 2026-12-24.
Overrules: the form of the recap in #172 (D-115): the chat title as the heading, one line of at most 200 characters, the first sentence of the answer for a short question.

### D-129 2026-12-24 The access key of an anonymous case is an optional extra

Decision: an anonymous report is done when it is sent. The key to read replies stands below as an offer, "Want to read replies? Keep this key.", and closing the page asks nothing.
Why: owner, 2026-12-24, "as landed as optional thing".
Status: built 2026-12-24.
Overrules: the question before closing about a key that was not copied (D-111).

### D-130 2026-12-24 People for a task come from the register, and a list of cards can be cancelled

Decision: for the exec team, the person a task is for is found by the e-mail of the register in the Linear workspace of the task, and by the name in Linear when the register has nobody. Rais asks when two people fit and never shows an e-mail. When a person of a request for several tasks is not found, no card opens until that is settled. A list of cards carries "Cancel" from the start, under "Do" and "One by one", and it skips every card still open. It replaces "Skip all". A single card keeps "Skip".
Why: owner, 2026-12-24. Tasks for exec members failed because Rais only knew nine names, although the register and Linear know them all, and a list with failed rows could only be left card by card.
Status: built 2026-12-24.
Overrules: "Skip all" at the end of a list.

### D-131 2026-12-24 The private message for a new task leads to the post in the group

Decision: a new task is posted silently in the group of its board first. Then the person gets one short private message with sound and one button, "Open in group". The buttons for the task stay on the post. Several new tasks come in one message with a linked line each. Where there is no post, or the person is not in that group, the card with its buttons comes as before. Morning reminders do not change.
Why: owner, 2026-12-24, "The personal notificaiton is a link to the tasks card in the group". The private message was a second full card with no way to the post.
Status: built 2026-12-24.
Overrules: the private card of a new task in D-112.

### D-132 2026-12-24 The Telegram card for several tasks is short

Decision: what all tasks share stands once at the top, then one line per person or per task. The same task for several people has the heading "New task for 5 people" and the buttons "Create 5" and "Cancel". Different tasks are numbered with person and date. Descriptions are folded, no workspace key and no name in a title, and a task without a person says so. Mixed lists use a verb per line and "Do 3".
Why: owner, 2026-12-24, "tg card looks terrible", then "yup" to the layout. The same title and description stood there five times.
Status: built 2026-12-24.
Overrules: the numbered lines of the `linear_batch` card in Telegram.

### D-133 2026-12-24 An idea card is the wish of the person

Decision: title and text are written as the person's own wish, in their language, in one or two short sentences. They never name "the user", "the bot" or a tool, nor what Rais cannot do. The button says "Send".
Why: owner, 2026-12-24, on a card that read like a note to a developer.
Status: built 2026-12-24.
Overrules: the neutral summary in English.

### D-134 2026-12-24 Who reads a feedback case, three changes

Decision: "Seen by" gets the choice "Top leadership only". A case for UzSU Global about nobody in particular is read by UzSU Global only, no longer by the Star Chamber. A spectator in the German leadership group is not listed as a reader for Germany, gets no private message and no buttons, and stays in the group, where cases are still posted. The line under the names says that the case is posted in the group. A case about that person is never posted there.
Why: owner, 2026-12-24, "top leadership only is missing here", "in global it's only global", "let her stay as is, just remove from the options data".
Status: not started. An access rule, so it gets a full review.
Overrules: the readers of the route Global in D-111. Ruled out: taking the person out of the group, and listing the person as a bot.

### D-135 2026-12-24 Rais can delete Linear tasks for the top leadership

Decision: eight named leaders may delete tasks through Rais, several on one card, at most 10 a day per person, with a log comment before each delete and a confirmation of its own, never as part of "Do all". The rights are checked again right before each delete.
Why: owner, 2026-12-17 and 2026-12-24, "allow deleting issues too, to the highest leadership only".
Status: done in the app since 2026-12-27 for own tasks (D-197, D-201). The names stand in `leaders` of the access register, each with a country. Deleting in the chat with Rais, several on one card, is not started. Trial in the real Linear on 2026-12-27: a delete takes the sub-tasks of every level to the trash, a restore brings back all of them, also one that was in the trash before.
Overrules: no delete at all. Ruled out: deleting for all executives, and deleting projects or comments.

### D-136 2026-12-24 The private chat leads into the app

Decision: in the private Telegram chat a long answer and everything to confirm lead into the app with one button. Groups keep their action cards.
Why: owner, 2026-12-24, so that people use the app.
Status: not started. A plan review first, then the owner sees the private messages before the build.
Overrules: action cards in the private chat, once built.

### D-137 2026-12-24 The lab holds realistic and edge cases

Decision: the people and requests of the lab have the same kinds of gaps as real data, and every feature is tried under the conditions for people, amounts, wording, dates, rights, cards, interruptions, repeats, display and words before its release. Somebody reads the cards and answers as a person would. Only invented people; from real data only counts and kinds of gaps.
Why: owner, 2026-12-24, "you were doing happy paths only". The lab gave everybody the same name in every list and so missed the bug of D-130.
Status: partial. Built for tasks for several people. Open: the other conditions, the everyday requests of a team lead and the list in `docs/LAB.md`.
Overrules: nothing.

### D-138 2026-12-24 Rais may read a feedback case in the group where it is posted

Decision: Rais may read a feedback case when he is asked in the group where the case was posted. These groups are the UK Executive Circle, the Star Chamber, the Superheroes and the Supreme People's Council, and each case stays in its own group. A case that was only sent privately stays closed, with one fixed line. Nothing of a case reaches private chats, other groups, summaries, memory or logs. Keys never reach the model, and Rais never guesses who wrote an anonymous case.
Why: owner, 2026-12-24, "no allow him to read feedback, that's fine. keep it in the starchamber tho ofc", then "no, exec circle + starchamber, same for germany".
Status: not started. A plan review and a full review of the access rule come first. The owner sees the wording of the form before the build, and it holds for new cases only.
Overrules: cases never reach the model.

### D-139 2026-12-24 The buttons of a list in the app say Confirm all, Check each and Cancel

Decision: "Do all 6" becomes "Confirm all", "One by one" becomes "Check each", "Cancel" stays. When something is left out, or a card asks for its own yes, the first button counts, "Confirm 5". A card or an answer that gets the focus from the code shows no blue border. Buttons and fields keep theirs for the keyboard.
Why: owner, 2026-12-24, on a picture of the list, and on the blue border around "7 skipped, nothing changed".
Status: built 2026-12-24.
Overrules: the button texts in D-104 and D-130.

### D-140 2026-12-24 Nothing is released while Rais is being shown

Decision: Rais was shown live to the Superheroes in the app on the evening of 2026-12-24, as a preview. No release runs between the announcement of a preview and the owner's word that it is over.
Why: the owner announced the preview ("is in 10 mins, live chat app"). The pause of releases was set by the project chat, since a restart would interrupt it.
Status: done. The preview is over, and the "/" commands went live the same evening on the owner's word.
Overrules: nothing.

### D-141 2026-12-24 Rais makes no jokes about Linear

Decision: Rais never jokes about Linear, tickets or the task board, in any tier and also not by a hint. When a person says that a joke annoys them, he drops its subject. The waiting lines about tasks are plain.
Why: a member of the team complained in a group, and the owner agreed on 2026-12-24 that it annoys everybody and is to stop. The instructions themselves had named Linear as a target for jokes.
Status: built 2026-12-24.
Overrules: Linear as a target for jokes.

### D-142 2026-12-24 A routine is work Rais does at a set time

Decision: a routine is a request in the person's own words with days and a time. It needs no skill. The daily brief is one of them, with its own days and time per person. Execs may run five at once. "Only when it matters" keeps a routine quiet when there is nothing to tell. In the chat Rais shows a card with Save, Edit and Cancel. Reminders leave the Routines page and get their own, where they can be deleted.
Why: owner, 2026-12-24, "why is a routine is a reminder?", "we need a proper routines like: 1. Send me morning briefs at 9 AM everyday about my tasks for the day 2. Send me summaries of Superheroes chat everyday what happened the day before", "yes build the routines as drawn, plus only when it matters".
Status: done, live since 2026-12-24. Later, not decided: posting a routine to a group, watching a chat, preparing actions, preparation before each meeting, sharing a routine.
Overrules: D-122 where it lists reminders under Routines, needs a skill for a schedule, sets a schedule without a card and allows three.

### D-143 2026-12-24 Tasks of the Supreme Council go to its Planning thread

Decision: the board, the new tasks and the reminders of the German leadership group stand in its thread "Planning", not in General.
Why: owner, 2026-12-24, "supreme council send tasks in planning thread plz".
Status: done 2026-12-24 in the server's `config/departments.json`; the board moved.
Overrules: D-112 where it names the group without a thread.

### D-144 2026-12-24 The Deadline Goose is removed for good

Decision: the bot left the Superheroes group, its server account, backups and database are deleted, its repository is archived. One last copy of the database and the code is kept on the server. Rais said goodbye in the group.
Why: owner, 2026-12-24, "yes remove goose for good, keep the last copy", "let raisbobo say bye bye to him".
Status: done 2026-12-24. The restore of the last copy was tested. The bot in BotFather and its own Linear key are left to the owner.
Overrules: nothing. It ends the takeover of D-088.

### D-145 2026-12-24 Open tasks without a post are posted once in their group

Decision: open assigned tasks that never had a post in the group of their board get one, silently and without private messages.
Why: owner, 2026-12-24, "could you backfill all curr tasks once again that weren't sent into groups?"
Status: done 2026-12-24, 14 posts. A single run, no feature.
Overrules: the silent start of D-112 for the tasks that were there before.

### D-146 2026-12-24 The two leadership groups are not named in Notion

Decision: the Notion workspaces mention neither the Star Chamber nor the Supreme People's Council.
Why: owner, 2026-12-24, "find & remove all mentions of Star Chamber or Supreme Ppls Council from notion workspaces".
Status: done 2026-12-24, 7 mentions on two UK pages removed, none found in the German workspace. Pages that no connected account can open were not checked.
Overrules: nothing.

### D-147 2026-12-24 Rais changes and removes text in Notion

Decision: Rais finds every mention of something in the Notion workspaces and changes or removes it, with a card that shows the old and the new text before anything changes. Notion can also be updated by hand through the account of UzSU UK.
Why: owner, 2026-12-24, sent as an idea, "I want to ask Rais to find every mention of something in the Notion workspaces and remove it, with a card to confirm."
Status: not started. It follows the routines. Today Rais adds a page, adds text at the end and changes one database field, for execs, and no live edit has been made yet.
Overrules: nothing.

### D-148 2026-12-24 The promo video follows the routines

Decision: the video of Rais is recorded right after the routines are live.
Why: owner, 2026-12-24, "can we record the video after that finally? PROMO TIME".
Status: superseded by D-150.
Overrules: D-124 where the app opening first everywhere comes before the video.

### D-149 2026-12-24 One Settings page

Decision: a Settings page, opened from the person's name in the menu, holds everything: "My tasks" on top, what runs by itself (morning brief, routines, reminders), what is about the person (memory, details, Google Calendar) and more (skills, what Rais can do, "My feedback", giving feedback). Members see it without the parts for execs. "My cases" becomes "My feedback", and the word "cases" goes from the app.
Why: owner, 2026-12-24, "host all settings and possibilities here too!", "yes build the settings page as drawn; put my tasks (call tasks not cases everywhere) to up top".
Status: done, live since 2026-12-25; name and order superseded by D-229. Without the Google Calendar row: there is no calendar connection per person.
Overrules: the Memory page as the only page behind the name.

### D-150 2026-12-24 The video follows the Settings page

Decision: the video, 90 seconds in phone format with calm motion graphics, is made after the Settings page and shows it.
Why: owner, 2026-12-24, "video after the settings page we'll show it tehre too".
Status: superseded by D-157, 2026-12-25.
Overrules: the order in D-148.

### D-151 2026-12-24 One task on several boards, and a shorter list

Decision: the same new task for people on several boards is one card with a line of names per board. A list that comes back shorter because the person took something out replaces the card it came from. A title or nickname counts only while a note or the current message asks for it.
Why: owner, 2026-12-24, "we could've formatted it better", "it should've canceled the earlier version of the confirm card here", "I had removed memory of addressing my your highness it still does tho".
Status: done, live since 2026-12-24.
Overrules: D-132 where different boards made a numbered list.

### D-152 2026-12-25 Linear invites as admin on the Free plan

Decision: Rais may invite a new person to a Linear workspace as an admin while that workspace is on the Free plan, where every member is an admin. The card says so. On a paid plan or a trial the person joins as a member, and when Linear does not say the plan nothing is sent.
Why: owner, 2026-12-25, "yes, it's fine, we've been doing this anyways".
Rules out: an admin invite on a paid plan, a guest invite on the Free plan.
Status: done, live since 2026-12-25.

### D-153 2026-12-25 An Allow button at the refused microphone

Decision: the line "Microphone, Not allowed" takes the whole width and has an Allow button that opens the switch in the bot's Telegram profile. Where Telegram offers no such way, the line stays as it was.
Why: owner, 2026-12-25, "make it full width if there's an allow button there, so that would be better".
Status: done, live since 2026-12-25. Not yet tried on an iPhone.

### D-154 2026-12-25 No retyping for a Linear invite

Decision: for someone of the people register, Rais takes the person, team, project and role of a Linear invite from the conversation, so "try again" or "yes" is enough. The card names all of it (in the Mini App with the address masked) and only an exec's press sends it. Another team than the one the message names is refused, and a bare retry ("try again") after a guest invite asks for the role. An address the register does not know must still come from the exec's own messages in that private chat, and the message that asks for the card must be a plain one.
Why: owner, 2026-12-25, about "the name has to be in your new message": "could you remove this stupid rules plz, it's obvious what I mean".
Rules out: a card for an unknown address that came from a forward, file, web page or another person's message. Text the exec pasted into an earlier message of their own counts as theirs: the card shows the address before the press.
Status: done, live since 2026-12-25. Replaces the typing rules of R2 and R3 in the specification for people of the register.

### D-155 2026-12-25 My tasks replaces Linear on the phone

Decision: My tasks lists a person's own Linear tasks by status, with what is done lately and the most pressing one on top. A task opens inside the app with its text and comments, and its status can be changed, a comment written and Rais asked about it there. The look is calm. Only status marks and late dates carry color, with no gradients, tinted groups or emoji.
Decided by: owner. Why: "the mobile version of Line sucks ass"; on the colorful version, "less colorfullness that doesnt fit the task mgmt tool my man". The calm drawing (tasks-board-3) was approved the same day.
Overrules: in D-149, the list by due date with a tap to Linear.
Rules out: replacing Linear itself ("that one is too much tho. I'd keep it as is").
Status: done, live since 2026-12-25.

### D-156 2026-12-25 The Notion pages are shown in the app

Decision: the app shows the Notion pages as a part of their own, in the colorful look of the approved drawing (notion-pages-board-2). Every team member of a branch reads the pages of that branch, and Global reads both branches in full. Notion stays the place where they are written. Ask Rais opens to a member the pages the member can read in the app. An answer drawn from such a page may be posted to a chat by the person who asked, as with a task.
Decided by: owner. Why: "show in the app Notion pages. That's it."; "for notion that's why we need eye candy"; "all team members of the branch ofc + global full, germany same + global full".
Rules out: moving Notion pages into Linear, and a split of the pages by topic. Hosting the pages in Rais in place of Notion was considered and put aside the same day ("leave notion as is for now").
The access register stays open to leadership only (owner, 2026-12-25, "if it's leadership only, well then keep it that way").
Status: done, live since 2026-12-25. Left for later: the short summary at the top of a page.

### D-157 2026-12-25 The video follows My tasks and the Notion pages

Decision: the promo video is made only after My tasks and the Notion pages are in the app.
Decided by: owner. Why: "concerning video, it now goes only after we'r done w Notion and Linear features".
Overrules: D-150 on the order. Its length, format and style stay.
Status: superseded by D-161 on style and length, 2026-12-25; the order was kept.

### D-158 2026-12-25 Cards in the app show the real address

Decision: the Mini App shows the person who asked for a card the real e-mail address in that card, on the waiting card and the finished one, for invites and meetings, only in their own private chat and only to them. The text kept in chat memory, prompts, groups, logs and exports keeps the address masked. A quote of such a card in a question loses its addresses too.
Why: owner, 2026-12-25, "the email is not being shown in the app itself". Follows D-113.
Rules out: addresses in memory, prompts, groups and logs.
Status: done, live since 2026-12-25.
Overrules: the masked address in the app's cards.

### D-159 2026-12-25 My tasks in the side menu, with search and filters

Decision: the side menu shows "Notion pages" and right below it "My tasks", which leaves Settings. The list gets a search, filters by due date, workspace, team, status and priority, a sort order, and "Show more" in long groups. Workspace and team are offered only to a person who has more than one. The drawing (boards-25dec, tasks) is approved.
Decided by: owner. Why: "move my tasks to the sidebar besides the pages, call pages, Notion pages"; "when you have 100, it doesn't show all 100 at once"; "add all filters options that make sense".
Overrules: in D-149 and D-155, My tasks as the first row of Settings.
Status: done, 2026-12-25.

### D-160 2026-12-25 Asking about selected words on a page

Decision: selected words on a Notion page get one small button, Ask, in the look of the selection bar in the chat, and the big Ask Rais button hides meanwhile. Ask opens a field at the words. The question goes to the main chat with the quoted words, the reader stays on the page, and a note says when it was sent and when Rais answered, with a way to the chat. The drawing (boards-25dec, ask) is approved with one button in place of two.
Decided by: owner. Why: "the user stays on the page"; "not the same ask raise button, because then you have two buttons"; "Isn't quote and ask the same thing there?".
Rules out: a second Ask Rais button at the words, and Quote beside Ask.
Status: done, 2026-12-25.

### D-161 2026-12-25 The Rais film: one line, one picture, calm, no voice

Decision: the film follows the look of the reel the owner sent: one line and one picture per shot, black and white cut-outs on flat grounds, large and easy to read text, Rais as the hero. It is calm: no beat, nothing that pulses, no voiceover, no loose arcs or marks. App cards stand upright and follow the real screens. Its story is "Who is this old man?": one day of his as clues, partly a walkthrough of what he does, the name at the end, then the invitation to ask him. English, for UzSU UK and Germany, about 70 seconds.
Decided by: owner. Why: the first cut "does the job, but it's really boring"; on the voices "They all suck"; on the beat "we'r gonna be showing that to UzSU Students, not on a party rave"; on the story of the key "doesnt make sense to me I don't get it neither will others"; a 30 second film "kinda doesnt tell about most things"; on the new story "I like it".
Overrules: in D-150, the calm film of about 90 seconds with the app in a phone; in D-157, "Its length, format and style stay".
Rules out: a voiceover, a beat, film characters of others, the paid $30 set, a story only insiders understand.
Status: partial, 2026-12-25. Story, words, language and audience hold; look, sound and length changed by D-163.

### D-162 2026-12-25 Our own video editor, outside this repository

Decision: films are made with an own setup in ~/develop/video-studio after the five steps of the owner's second reference video, on HyperFrames (Apache-2.0). Remotion was allowed by the owner as a nonprofit; HyperFrames was taken because it is free for everybody and renders web pages as the present film setup does ("use the one that's best, I guess"). ElevenLabs is approved for sound to text and, if ever wanted, voices; the owner adds money when needed.
Decided by: owner. Why: "good baseline for our overall video editing setup"; "we will need it for later".
Status: done, 2026-12-25, tried on a made clip and one finished video. Not tried on a raw phone recording; music is mixed by hand.

### D-163 2026-12-25 The Rais film as one moving picture, with real 3D objects and music

Decision: the film of D-161 is told in full-screen moving pictures, each scene turning into the next. App cards stand in few scenes and are redesigned as solid objects with one main thing each. Real 3D objects (tea, alarm clock, parcels, calendar, pillars, RAIS letters) stand beside the flat drawn Rais. It has background music without a party beat and recorded sounds, no ringing tone. Nothing moves while words are read; about 75 seconds.
Decided by: owner. Why: on the first version "now it's slow and boring, shake it up", "most of the views here are text + card and no other motion graphics", "transitions between slides so to speak is also very boring"; on the second "Great job. That is the exact direction", "a bit too fast I can't read", "Bg music is missing", "The generic claude TIIING needs to be replaced", "We need to upgrade their UI + layout", "real nice 3d graphics are missing ... gave a bit more professional look", "Puring tea is horrendous".
Overrules: in D-161, "calm" as few movements, silence in place of music, about 70 seconds.
Rules out: scenes that are only a headline over a card, plain fades and slides, bell sounds, the drawn tea.
Changed the same day after the first joined version: page, task, summary and briefing are real objects too, no screens of the app are shown ("A, those are reaal nice; we dont need to show app's UI"); the opening shows him looking into a room from every side before the question; the music is energetic, one of two short samples (funk or brass band), the first three ideas are rejected; the clock is new, whole in the picture and quiet; the people smile; "He doesn't judge. Usually." joins the scene in which he listens and reads.
Status: partial, 2026-12-25. A first joined version exists; the parts named above are being built. Nothing is posted without the owner's word.

### D-164 2026-12-25 A card waits one hour, and its end is one line in the same message

Decision: a confirmation card can be pressed for one hour instead of ten minutes. A later sentence replaces the card Rais was told it means for that whole hour, any other card only within ten minutes. A card of several changes that ends without results (expired, stopped) is edited to one line that says how many changes were not made and what to do, not one line per change. What Rais could not include stands in the card's own message, not in a second one.
Decided by: owner, 2026-12-25 ("residue text is very messy, we need a summary instead of that + 1 msg update if possible; also change it to 1 hrs"). Why: seven tasks proposed in a team group expired unseen after ten minutes and left seven lines "Expired" and a second message.
Rules out: 24 hours, which was proposed. Access is still checked fresh at the press.
Status: done with the release of this change.

### D-165 2026-12-25 Rais becomes a buddy with a new figure, built once in 3D

Decision: Rais is a helpful buddy, cuter and funny, alive and not a toy: do'ppi, big curled moustache, big beard, round glasses, striped robe. One rigged 3D figure serves the film, the Mini App and other web apps. Pictures and gag storyboards come from ChatGPT (Astra), the movement from the 3D figure.
Decided by: owner, 2026-12-25 ("It shouldn't be like a strict grandfather. It should be a helpful buddy", "our rais shouldn't be a toy", "ok we stopped at this version", "not funny enough", "not nearly enough frames", "let's go w that, we can reuse it later in webapps too"). Why: people should want to use him.
Overrules: the grumpy flat Rais of the film (D-163).
Rules out: felt, stitches, plush and plastic looks; played frame sheets as the final animation.
Status: partial, 2026-12-25. The figure and one gag are being built as a test. Nothing in the film or the app uses it yet; use in the app needs a plan and the owner's design approval.

### D-166 2026-12-25 Film changes after version 9

Decision: "Ask about this" is a real input field; the task card reads as a task with the date above the title; "The group talked all day?" is a question and stays longer; the late note and the reminder get more time; in the opening Rais is smaller and looks longer, with a pause between the looks.
Decided by: owner, 2026-12-25; the other new objects are approved ("rest is good").
Rules out: the black "Ask about this" tag.
Status: partial, 2026-12-25. The opening exists as a clip; the rest is not built yet.

### D-167 2026-12-25 An account Telegram does not know is an answer for the reminders

Decision: when every failed membership check of a person is a refusal that names the person or the chat, the morning reminders count the person as without access for that run and the day can finish. A real failure (network, rate limit) is still tried again. The refusal only ever withholds, it never gives access. The same reading serves the new-task notices, commands and buttons of the reminders. Accepted: when the bot cannot see a group at the time of the run, the day closes without reminders for everybody whose only access is that group, and the next morning does not catch up. Counting only refusals of the person was rejected: 19 of 24 configured groups are never visible to the bot, so the run would still never end.
Decided by: technical decision under the standing release approval. Why: one saved account that Telegram no longer knows kept the run failing every ten minutes all day.
Status: done with the release of this change.

### D-168 2026-12-25 Rais and Mosh, the mascot duo of UzSU
Decision: the orange tabby Mosh is the permanent companion of Rais, unimpressed by everything, in film, stickers, Mini App and website, and stands in every scene. Old solo storyboards are not redrawn, Mosh is placed in 3D. The movement is funny: whole body, a surprise, a dry look at the end. Three students (Dilnoza, Timur, Lena) get the same look.
Decided by: owner ("change of plans, we'r adding that cat as permanent companion of rb", "Mosh is good", "we can add the cat everywhere"). Why: a comedy duo.
Overrules: the cat as a rare surprise. Rules out: the original OIIA sound ("OFC not!").
Order of the 3D work, owner "good": film gags, first ten stickers, app moments, the rest bit by bit (64 scenes planned).
Status: partial, 2026-12-25. 24 storyboards and master sheets exist; both 3D figures are being built.

### D-169 2026-12-25 Gags and ending of the film
Decision: gags of Rais play in the film (map briefs/promo-gags-map.md); the last scene is the secret dance of Rais and Mosh in step, both caught, tea and a paw.
Decided by: owner ("let's actually those gags in the video why the fuck not", "+++", "yes").
Overrules: the plain tea ending. Status: not started, needs both 3D figures.

### D-170 2026-12-25 Animated Telegram stickers and gags in the Mini App
Decision: a sticker pack everybody can use; Rais sends some himself in private chats and groups; the same gags inside the Mini App where they fit.
Decided by: owner ("YES ANIMATED TG Stickers THAT HE CAN BE SENDING HIMSELF", "both ofc", "and inside tg app too where applicable").
Status: first plan briefs/rais-stickers.md; rarity (one a day per chat, silent, never at serious moments) is a proposal nobody objected to; /grill-plan and design OK before building.

### D-171 2026-12-25 No usage stop at 85 percent
Decision: the stop at 85 percent of the week's usage was for one night. Decided by: owner ("it was for the overnight, now it's ok, cancel that rule"). Status: in force.
- 25 Dec evening: owner on Mosh stage 1: "yes, but eyes got messed up, facial expression is diff, not enough ear hair, it's not as cute as the astra's". Sent to a600b1bcd4ecb3658 (face first, up to four rounds, movements after). Do not show Mosh again before the face matches at an enlarged side-by-side look.
- 2026-12-25, owner on film 10: no sound disturbs him, "but I'd add more sound effects, perhaps more fitting sound effects"; and "we have missed a point where you can just chat w him about anything you want" (new scene `talk` before the tea, briefs/promo-round11.md).
- 2026-12-25: master sheets v2 of Dilnoza, Timur and Lena arrived from the owner's ChatGPT chat (promo/face/team-zip, 7 pictures); being built in 3D (briefs/team-3d-1.md). The owner tops up ElevenLabs ("will do in a sec").
- 2026-12-25, owner on the 3D Rais stage 3: beard needs the sweep from the top to the left and must be fluffy, not rectangular; hands and arms too long; hair too far back; moustache ends too curly; "thinking" great but far too fast (about 7.5 s now). briefs/rais-3d-4b.md. Pace holds for all gags.
- 2026-12-25, owner on the sounds of film 11: "the sound effects are really good", but the gear-like clicking (file hands.mp3) is "too much", makes no sense in the room; paper ripping only where paper is. Room now has door, curtain, cloth and air sounds. Rule: every sound comes from the thing that is seen.
- 2026-12-25, owner on film 11b: second sound still like ripping paper, "the rest is good"; and "he's this old man. I think we need to change it to something more funny ... a funny old man". Done: old-man noises (hehe, oop, hup, huff, ahem) in the opening. Open: whether the hook line itself changes; proposal "Who let this old man in?".
- 2026-12-25, owner: the throat clearing in the opening stays ("that's fine"); the other noises were not audible, remade with an old man's voice.
- 2026-12-25, owner on Mosh stage 2: better, but eyes (lids missing) are the worst part; stripes, outer ear, tufts, thicker whiskers, mouth with depth, chin, head separated from body (briefs/mosh-3d-3b.md).
- 2026-12-25, owner: no voices of Rais in the film except clearing his throat in the opening. Rules out giggle, oop, hoppa, sigh, hm, ahh.
- 2026-12-25, owner on the 3D Rais stage 4: "good ... the rest is perfect, it's really great"; beard too separated, must be seamless; inner ends of the brows a bit higher, more chilled, happier, friendlier. Rejected line "Who let this old man in?" (too long); shorter ideas offered, "Who invited him?" recommended, open.
- 2026-12-25, owner: the opening question is "Who's that?" ("Who's that is good"). Overrules "Who is this old man?" (film text only). briefs/promo-round12.md.

## Ready to copy, continued (numbers after D-171)

### D-172 2026-12-25 Film, new scene "Or just talk to him."
Decision: before the tea a scene shows that people can chat with Rais about anything ("Football?", "Exams?", "Plov?", "About anything.", his "Tea?").
Decided by: owner ("we have missed a point where you can just chat w him about anything you want"). Status: done in film 11, 2026-12-25, flat figure until the 3D one replaces it.

### D-173 2026-12-25 Film, the opening asks "Who's that?"
Decided by: owner ("Who's that is good"). Overrules: "Who is this old man?" as film text. Rejected: "Who let this old man in?" (too long). Status: superseded by D-178.

### D-174 2026-12-25 Film sounds
Decision: more sounds, each from the thing that is seen; no gear-like clicking, paper sounds only for paper; Rais has no voice except clearing his throat in the opening; the stare behind the curtain has its own sound. Made with ElevenLabs, credit topped up by the owner.
Decided by: owner ("remove all of his voices except for clearing his throat"). Rules out: giggle, oop, hoppa, sigh, hm. Status: done in film 12; sounds for gags, Mosh and the team not started.

### D-175 2026-12-25 Look of the 3D Rais
Decision: Astra's drawing is the measure. Nose as in the drawing; beard with a sweep from the nose to the lower left, fluffy, in one seamless piece; hands and arms short; hair forward; one open hook at each moustache end; inner ends of the brows a bit higher, chilled and friendly. "thinking" about 8 s instead of 5, the same pace for all gags.
Decided by: owner ("the rest is perfect, I think it's really great"). Status: superseded by D-179 for beard and brows.

### D-176 2026-12-25 Look of the 3D Mosh
Decision: as cute as the drawing; real eyelids first, then stripes, outer ears, tufts, thicker whiskers, mouth with depth, chin, head separated from the body.
Decided by: owner ("the eyes is the worst part"). Status: partial, continued in D-180.

### D-177 2026-12-25 Dilnoza, Timur and Lena, look version 2
Decision: the drawings directed by the owner in ChatGPT (promo/face/team-zip) are the measure for the 3D figures. Status: partial, Dilnoza nearly, Lena and Timur being built.
- 2026-12-25, owner: opening line is "Umm... who is that?" (his words "Umm.. who is that?"). Supersedes "Who's that?" of D-173. briefs/promo-round13.md.
- 2026-12-25, owner: words on the beard after he is at the camera make no sense. New order: empty room with "Umm... who is that?", then he rises in front of the words, clears his throat, camera goes into his glasses.
- 2026-12-25, owner on Mosh stage 3: rest almost the same; eyes must be wide slanted almonds with real lids, nose a real nose with nostrils (briefs/mosh-3d-4.md).
- 2026-12-25, owner on the film 13 opening (question in the empty room): "Yeah, that's fine". Status: done.
- 2026-12-25, owner on Mosh stage 3: head too fat, must be widest at the middle as drawn; mouth line and shadow too strong, muzzle stays white (briefs/mosh-3d-4.md).
- 2026-12-25, owner on 3D Rais stage 5: "almost perfect"; a little separation of the beard back, all edges of beard and moustache completely round (briefs/rais-3d-6.md).
- 2026-12-25, owner on the 3D animation: beard must not jiggle ("beards do not really jiggle that way"); one piece with the head, small slow lag, no bounce, for all gags (briefs/rais-3d-6.md).
- 2026-12-25, owner on the gag "done" (stamp): "speed is good, funny yes", rest good; arm must not cut through the beard, stamp and boot not through the paper (rais-3d-6.md). Movement and timing approved.
- 2026-12-25, owner on 3D Rais: moustache as smooth as the beard "yes, last thing"; all beard edges as round as in the drawing. With that the look is closed.
- 2026-12-25, owner on the gag "idle" (the lean): "yup! good!", joke and speed approved; only the calmer beard and clipping still change.
- 2026-12-25, owner on 3D Lena (stage 4 picture): face shape degraded in side view, pencil sticks out weirdly (briefs/team-3d-5.md).
- 2026-12-25, owner on 3D Mosh stage 5: "almost perfect", rest good; head a bit too squeezed/oval, fur not furry enough (briefs/mosh-3d-6.md). Asked for a CAD-like geometry view, drawing beside 3D model.
- 2026-12-25, owner on 3D Mosh: face near the eyes bland, no markings; pale spot below the eyes must go; face too wide (briefs/mosh-3d-6.md).
- 2026-12-25, owner on 3D Mosh: legs more definition, body wider, white belly (briefs/mosh-3d-6.md).
- 2026-12-25, owner on 3D Mosh: stripes not well defined enough (briefs/mosh-3d-6.md).
- 2026-12-25, owner on 3D Lena: eyes, nose, mouth shifted towards the centre; positions measured in all views (briefs/team-3d-5.md).
- 2026-12-25, owner on the geometry view: drawing, drawing as vectors in the middle, 3D model below; no overlay.
- 2026-12-25, owner on 3D Rais stage 6: almost perfect; beard lobes must overlap like waves without gaps, eye shape a tad different; then the look is closed (briefs/rais-3d-7.md).


## Ready to copy, continued (loose dated lines above from 2026-12-25 evening are merged here)

### D-178 2026-12-25 Film opening, question in the empty room
Decision: the room is empty, "Umm..." then "who is that?" stands over it, he rises in front of the words as the answer, comes to the camera, clears his throat, the camera goes into his glasses. No words on his beard.
Decided by: owner ("we're literally showing the text on his beard after he's right up the camera ... I don't think this makes sense"; result "Yeah, that's fine"). Overrules: D-173. Status: done in film 13, 2026-12-25.

### D-179 2026-12-25 3D Rais, final points of the look and the gags
Decision: beard of round lobes that lie upon each other like waves, no gaps, all edges round as drawn; moustache as smooth as the beard; brows higher inside; eyes as drawn; the beard does not jiggle ("it's beard, beards do not really jiggle that way"); no arm through the beard, nothing through the paper. Gags "idle" (the lean) and "done" (the stamp): joke and speed approved.
Decided by: owner ("almost perfect ... fix that and we'r good"). Rules out: bouncing beard, one flat mass, dark folds, woolly hair. Status: look done, see D-185; renders of "done" and "thinking" open.

### D-180 2026-12-25 3D Mosh, points against the drawing
Decision: slanted almond eyes with lids, real nose, white muzzle with thin lines (built); rounder, less oval head; markings round the eyes, no pale patch; well defined stripes; white belly; wider body; legs with definition; furrier fur (open).
Decided by: owner ("cat is almost perfect ... the rest is good"). Status: partial, continued in D-186.

### D-181 2026-12-25 3D Lena and team
Decision: face outline as drawn, eyes, nose and mouth in the drawn place, pencil close behind the ear; same measure for Dilnoza and Timur.
Decided by: owner. Status: Lena done (D-183), Dilnoza done (D-185), Timur approved 26 Dec, frozen (promo/face/team-timur-approved).

### D-182 2026-12-25 Geometry view of a figure
Decision: drawing, drawing as vectors, 3D model, one below the other; no overlay.
Decided by: owner ("3d model on the drawing isnt needed"). Status: done for Mosh, promo/face/mosh-3d-geometry.html; small flaw at the paws.
- 2026-12-25, owner on Mosh stage 7: "the stripes are perfect"; the fur is too sharp, must be plush and soft (briefs/mosh-3d-8.md). On 3D Rais: nose colour must equal the drawing, "otherwise it is good".
- Owner on Lena: jeans from behind look like chaps over a dark hip piece; one plain pair wanted (team-3d-6.md).
- 2026-12-25 late, owner on 3D Rais: "beard is perfect"; add soft diagonal shadow lines along the seams up to the nose; back hair regressed, restore as drawn; then "we are golden" (briefs/rais-3d-8.md).
- Owner on Lena: pencil tucked behind the ear, lower end never on the face (team-3d-6.md).
- Owner on Lena: front centre of the jeans and the hands are wrong, as drawn (team-3d-6.md).

### D-183 2026-12-25 3D Lena approved
Decision: the look of 3D Lena as in promo/face/team-6-lena.png is approved and closed (one-piece jeans, relaxed hands, fine knit, pencil tucked behind the ear). Decided by: owner ("lena is approved"). Closes the Lena part of D-181. Rules out: further changes to face, hair shape or proportions. Status: look done; faces, poses and small clean-ups open (team-3d-7.md). Same method for Dilnoza and Timur.

### D-184 2026-12-25 3D Rais look approved except the beard lines
Decision: the look of 3D Rais as in promo/face/3d-stage8-compare.png is closed, back hair included; only the shadow lines between the beard lobes are to equal the drawing exactly. Decided by: owner ("could we have these exact lines plz? the rest is PERFECT"). Follows D-179. Rules out: further changes to eyes, nose, brows, moustache, beard shape or hair. Status: lines done, superseded by D-185.
- 2026-12-25 late, owner on Mosh faces: open eyes look rectangular; smooth oval as drawn, pupil centred, soft highlights (mosh-3d-9.md, first point).
- 2026-12-25 late, owner on 3D Mosh: facial fur and stripes look wrong, part above the nose discoloured; body stripes stay as approved. Face colour to be taken from the drawing itself (mosh-3d-9.md).
- 2026-12-25 late, owner on Mosh forehead: hair looks gelled; matte plush short hair with lift (mosh-3d-9.md).

### D-185 2026-12-25 3D Rais and Dilnoza approved
Decision: the look of 3D Rais is done, beard lines included (promo/face/3d-stage9-compare.png, 3d-rais-approved/build_stage9.py, model_stage9.blend). 3D Dilnoza approved as in promo/face/team-9-dilnoza.png (scripts in team-dilnoza-9). Decided by: owner ("Dilnoza looks good. RaisBobo is actually done now. Really good"). Closes D-179 and D-184 for the look, the Dilnoza part of D-181. Rules out: further changes to their looks. Status: looks done; gag renders, Dilnoza's faces and poses open.
- Same message on Mosh: stripes and complexity of the face are right now, but yellow spots and the fur look like a sickness (state stage 9).
- 2026-12-26, owner on 3D Mosh: head still a bit too wide; take the head outline row by row from the drawing (mosh-3d-11.md, first point).

### D-186 2026-12-26 3D Mosh, state of the owner's remarks (merges the loose lines of 25 Dec evening)
Decision: body, leg and tail stripes are perfect and closed; the face pattern (forehead M, cheek lines, pale patch above the nose) is right as in stage 9; open eyes are smooth ovals as drawn; the coat is plush and soft, neither sharp nor gelled nor mangy; no yellow, pink or green; the head outline is taken row by row from the drawing. No movement is rendered before the owner has seen the face.
Decided by: owner ("the stripes are perfect", "why can't we just map it width by width?", "as if it had a sickness, what the hell is that yellow"). Overrules: tuning the head by feel, colour fitting from the drawing. Continues D-180. Status: done; look approved by the owner 26 Dec after stage 14 (promo/face/mosh-approved), frozen.

### D-187 2026-12-26 What the storyboards become
Decision: the best storyboards are picked and become animated stickers; the same gags are used in the app, and Rais sends a sticker himself when it fits the moment. When exactly he does so is open. A game with the figures stays a maybe for later.
Decided by: owner ("we can just pick the best ones ... make animated stickers out of them + use them within the app so that rais sends when it applies idk we'll find out smth and maybe as I said we'll create a game"). Rules out: building all 68 boards. Extends the sticker and app decision of 25 Dec ("both ofc", in the app "where applicable"). Status: not started; after the film; /grill-plan and the owner's design OK before anything is live. Register: stickers bf58b5fa, game 5b69d1d3 (Tamagotchi).

### D-188 2026-12-26 Game direction, Mosh the team cat as a calm idle game
Decision: of three ideas (catch game, team cat, do not wake Mosh) the owner picked Mosh, the team cat, one cat shared by a team, in the manner of cute idle games with cooking cats.
Decided by: owner ("WAIT, yes. Remember cute aesthetic games like cats cooking chilling idle games?"). Keeps: light companion, no guilt mechanics (25 Dec), so the proposed "offended when nobody visits" is dropped. Decided 26 Dec: the place is a choyxona on the yellow, Mosh cooks Uzbek dishes, Rais is the tasting guest ("yes", "yeaah, aesthetics, chill idle game"); teams share it and add to it, UzSU UK and Germany are both in it together ("yup yup, uzsu uk + germany together we can include them smh"), how is open. The catch game is liked too ("also a great idea tho!"). One house with a UK side, a Germany side and Global as a third group ("add global too, I'll be global player at the very least"), one shared weekly plov; the catch game sits inside it as an optional mini game, Lena throws the bazaar shopping ("also good"). Proposed, not decided: Global keeps the middle (samovar, big table), nothing waits for Global; no points for finished tasks; no payments. Rules out: copying characters or art of existing games. Status: idea only, after film and stickers, /grill-plan and design OK first. Register: 4047fa02, 5b69d1d3.
- 2026-12-26, owner on the game (D-188): first step is one still picture of the choyxona (UK side left, Germany side right, Global and Rais at the big table in the middle, Mosh at the kazan, sleeping place on the warm bread, warm light on the yellow), made with the finished 3D figures, before any build. "good, save that for later". Order: film, stickers, then the choyxona.

### D-189 2026-12-26 No film version with flat figures
Decision: the film is finished only in 3D (Rais, Mosh, team). No in-between version with the flat drawings, no deadline.
Decided by: owner ("the flat version of the film, we don't need it. Just continue working on 3D. If it takes longer, it takes longer then"). Overrules: "let's try to finish the video by morning" (same night) and the plan of a mixed film 14. Status: in progress; all five figures approved; hello and task shown (owner on speed: "Ok for now"); parcels, opening, meeting staged; full renders with the final Mosh running; found in work; ending, reminder, typing and small shots, sound and music not started.
- 2026-12-26, for the choyxona game (D-188), link from the owner: https://x.com/cryptowluha/status/2136446577828856049 (eight prompt pages by a third party, "based on Anthropic's tips", not by Anthropic). Worth using, in own words: 1. a rough playable version with grey boxes first, start to end; 2. the still picture of the room as the reference, game and picture compared side by side; 3. screenshots, repair the worst thing, look again, rebuild a part when small fixes fail; 4. the builder plays it through before the owner does; 5. a fresh, picky reviewer who did not build it. Points 3 and 5 also for Mosh and Timur now.

- 26 Dec 2026, owner: Mosh "almost perfect", four last points: sad ears must be part of the head and the backs of the ears the head's colour, whiskers thicker and clearly separate, lighter lids when the eyes are shut, white hairs beside the forehead stripes; "the rest is good enough ... we don't have to change anything there". Status: done (mosh-3d-14.md), approved; film scenes with Mosh are being rendered again.

- 26 Dec 2026, owner: "Yes, Timur is also approved." Look frozen (promo/face/team-timur-approved/). With Rais, Lena and Dilnoza the whole team is approved; only Mosh's four last points are open. Status: done.

- 26 Dec 2026, owner on the speed of the film scenes "hello" and "task": "Ok for now". Status: timing stays, both rendered again only with the final Mosh.

- 26 Dec 2026, owner on Mosh with the four points (and the forehead hairs made softer): "Yep, we're good. Good job. This is great ... we're done." Mosh is approved, look frozen after the softer hairs. All five figures are approved. Status: done; film scenes are rendered again with him.

### D-190 2026-12-26 Clearer names for the two German Linear workspaces
Decision: the workspace DE_IT is called DE_EXEC_IT, DE_OPS is called DE_OPS_INFOCOM, everywhere Rais names them. UK_EXEC and UK_OPS stay. In the task list of the app "Germany IT" reads "Germany Exec & IT".
How: only what people and the model read and write changes, at the one place where tool answers leave and tool inputs arrive, and on the cards. Server keys, config/departments.json and stored ids keep the former label. Ruled out: renaming the stored ids with a migration, because buttons of reminders already sent, open cards and a rollback would have broken (review of 26 Dec).
Decided by: owner ("doesnt make much sense. DE_IT should be DE_EXEC_IT DE_OPS => DE_OPS_INFOCOM"). Why: the workspace also holds the Superheroes, so "IT" misleads. Status: in this PR.

### D-191 2026-12-26 A group that gets a new Telegram id is not left
Decision: before Rais leaves an unknown supergroup he compares it with where Telegram says the registered basic groups went. A moved group is kept and the owner is told, whichever message arrives first. When Telegram gives no clear answer he neither answers nor leaves and asks again at the next message.
Why: the group "Strategy & Development" moved on 26 Dec; the news of being in the new chat came first and Rais left it in the same second. Status: in this PR.

- 26 Dec 2026, owner on Mosh's light forehead hairs: "a bit too much, meaning too many hairs, we need to make it less". Four single fine hairs a side instead of twelve. Status: done, scenes render with it.
- 26 Dec 2026, owner on the four separate invite cards in Telegram for one request ("why am I receiving 4 confirm cards again in tg?"). Overrules for one person in several workspaces the rule of D-087 that every invite keeps its own press: one card names all workspaces. Status: not started, next PR.
- 26 Dec 2026, owner on the empty preview of the bot profile (up to 12 videos and screenshots): "would be nice to do that". Status: not started; content is shown to him before the upload.
- 26 Dec 2026, owner on the four hairs a side: "good but need to make them a bit thicker now". Number, place and colour stay, half as thick again. Status: done, picture sent 26 Dec 12:15, scenes render with it.

### D-192 2026-12-26 Rais removes, suspends and reactivates people in Linear
Decision: Rais may remove a person from a team, suspend an account and reactivate it, always on a card of its own in a private chat. Global (the owner) for everybody, the top leadership of UK and Germany for all departments of its country, execs only within their own teams. One card holds one person and all named workspaces, invites included.
Decided by: owner ("yup we need that, doing it myself sucks ass"; "UK top leadership => all deps within UK, execs => within their teams; same for uk; global (me) => everyone"; the second "uk" read as Germany).
Derived, told to the owner: an exec suspends only when all teams of the person in the workspace are the exec's own; nobody acts on a person of the same or a higher rank except the owner. Ruled out: changing admin roles; only the eight named leaders for everything (the first proposal).
Overrules: a press for every invite (D-087) for one person in several workspaces. Status: built, 2026-12-27, limited to the own country by D-201 and detailed by D-205; live since 27 Dec; suspending and reactivating were tried on a real test account on 28 Dec, in Linear itself.

### D-193 2026-12-26 Astra builds the remaining 3D film scenes
Decision: Astra (Codex) builds the remaining 3D scenes of the film on the owner's two Codex accounts, first "Rais listens" as the test, then reminder, typing, the small shots and, if those are good, the ending. Claude writes the briefs and checks each scene against the storyboard. Approved figures stay locked.
Decided by: owner ("let's use those limits where it takes most, astra 6.3 is also real good in 3d we can use it in exceptional cases like this"). Why: building scenes uses most of the Claude limit.
Overrules, for exceptional cases like this only: 3D designed by Opus only (global D-191) and Codex as reviewer only (global D-160). Falls back to Opus if the test scene is not good enough. Extended the same day: "use astra as you see fit, offload the 3d work to him since he's also real good at it, we need to distribute the usage between accounts", so all 3D work goes to Astra first, spread over both accounts. Status: both accounts signed in, "listen" in work since 12:36.
- 26 Dec 2026, owner: storyboards stop at 44 of 68 ("I'm stopping here"). Status: closed, the 44 are the stock for film, app and stickers.

- 26 Dec 2026, owner idea: "allow petting Mosh", then "I approve it". Status: approved, not started; part of the team cat (D-188), /grill-plan and design first.
- 26 Dec 2026, owner on the sleeping clip (Mosh before the final face): "his eyes are a bit blurry, need to be clear". Status: in work, compared with the final Mosh.

- 26 Dec 2026, owner: "Accept" for the idea of an exec, Rais sends a request to chosen people and collects the replies into one list. Order: after the Linear people build (D-192) and the routines. Status: not started, /grill-plan first.

- 26 Dec 2026, owner on the 3D opening: "yup but why is he angry?" The opening stays; his look must be curious and dry, never cross (brows no longer turned inwards). Status: in work, opening.py dry(), old version work/opening_angry.py.

- 26 Dec 2026, owner on the feedback he gets: "understanding your feedback better matters a lot", then "say short in general, without dates". Ideas are rated on a fixed scale (I love it, I like it, it could work, I'd leave it) with main reason and biggest doubt; answers are short, without dates. Status: in force, kept in the memory files.
- 26 Dec 2026, owner on the loaf picture: "no get me what we have". No new picture is drawn for it. Status: done.

- 26 Dec 2026, owner: the friendly face of Rais "is good!" (all scenes). On parcels: "hands are clipping through the head textures", "Mosh paws arent on the actual box". Status: in work with Astra; every later scene is checked for arms in heads and paws or hands in the air.

- 26 Dec 2026, owner on the sleeping Mosh: "His leg is clipping through his chin ... realistically his tail should be around the body while his body is fully on the ground." Status: in work with Astra; opening, meeting and paper tower use the same pose and follow.

- 26 Dec 2026, owner on the final Mosh in the clip: "his ears have definitely become worse. His fur is gone ... This is a clear degradation of his body ... I think the head shape is better". Overrules the approval of the look for fur and ears; head shape, eyes, colours and markings stay. Rules out: sending any film scene with the smooth coat. Status: in work with Astra.

- 26 Dec 2026, owner on the side view of Mosh: "We have a blob there, a molten blob. The legs are not well defined ... his belly is kind of a blob together with his legs too." Overrules the approval of the body shape for legs and belly; the outline follows the drawing. Status: in work with Astra.

- 26 Dec 2026, owner on hello (Dilnoza and the bubble): the face of the cat after the catch and the place of its paw are "really bad" and do not change over the last pictures. New end: paw on the bubble, mouth closed, looks change, alive to the last picture. Status: brief film-3d-15-astra.md, runs after stage 14.

- 26 Dec 2026, owner on the parcels scene: the arms and paws are to be fixed "too" in the other videos; every scene is checked for arms in heads and hair, and for hands or paws that float. Status: parcels draft good (enlarged pictures), task, meeting and hello in work.
- State of #191 (DE_EXEC_IT, DE_OPS_INFOCOM, moved group kept): done, live since 26 Dec, checked in the running build; not tried in a chat.

### D-194 2026-12-26 New Linear tasks come complete
Decision: Rais proposes a priority and labels for every new task by himself and shows them with the column on the card; people adjust there. A new task goes to the to-do column and not to the backlog, unless the team really uses its backlog: at least 10 open tasks in it and at least half of the open tasks of the team, read live. On 26 Dec that is UK IT and the German IT team. The person's word always wins. Labels that say how things stand (Blocked, Approval needed, Flag) are set only when a person says so.
Decided by: owner ("Let him propose priority, labels etc by default bcs he's adding them without it unless we say so and we will adjust if needed"; "we dont use backlog we use TODO col by default (unless the backlog is actually used)"). Why: tasks were created bare and in the backlog, which the boards do not show.
Overrules: priority and labels only on request. Status: in this PR.

### D-195 2026-12-26 Only his name under a message means that message
Decision: when somebody replies to a message with nothing but the mention of Rais, he works on that message. The own message counts as the request itself. Words of somebody else stay quoted data: he answers a question, opens a card for a task or asks one short question, and pings nobody.
Decided by: owner (reported as a bug with a picture). Why: the request stood right above and Rais answered that he heard only his name. Status: in this PR.

### D-196 2026-12-26 Eight changes to the app from the owner's own use
Decision: no popup after a confirmed developer card; pasting works; a voice message can go out with pictures; sent pictures open; copy, emoji and reply stand under every message, his and Rais's, not only after a tap; the tap animation of own messages goes; more than three developer cards a day; a copy button on text made for copying.
Decided by: owner (list pasted on 26 Dec). Why: found while using the app. Overrules: the actions of older answers and own messages only on tap or hover (round 4 of the chat design), the limit of three idea cards a day for leadership.
Answers of the owner the same evening: he uses Android; pasting pictures fails, text works; pictures need to open only while the chat is open; the row under messages is grey icons without a box, "just like ChatGPT"; "Remove the limit completely for developer cards" (rejected: 20 a day for leadership). The microphone stays open between recordings on Android only, because Telegram for Android asks at every recording; let go when the app is hidden or after 10 minutes. Ruled out for now: keeping pictures on the server (no space). Status: in this PR.

- 26 Dec 2026, owner on shared tasks with sub-tasks (his idea through Rais): "you could proceed". Order: after the Linear people build (D-192). Status: not started, /grill-plan first.

- 26 Dec 2026, owner on the 3D work: "after they have hit their limits again continue yourself but stop at 99% if the limit is hit". When both Astra accounts are at their limit again, Claude (Opus) goes on with Mosh and the scenes on the main account and stops at 99 percent of the Claude limit. Overrules for the 3D work: no Claude agents before the reset on Sun 27 Dec 15:00. Status: in force.

### D-197 2026-12-26 Tasks can be changed in the app, with a menu on right click
Decision: a task in My tasks gets quick actions on right click (long press on a phone): status, priority, assignee, deadline, labels, title, plus asking Rais, copying the link and opening Linear. Everybody changes only their own tasks. Giving a task away can be undone for a minute.
Decided by: owner (the menu and the changes); rights, undo and the line in Linear follow from the walk through (briefs/task-actions.md). Why: "add all basic missing functionalities like labels changing, assignee changing, deadline changing, priority changing etc". Extends D-155.
Added by the owner the same evening: "also deleting tasks too", "and whatever's missing that should be logically there": deleting (for the eight leaders of D-135, with a question and Undo), canceling, editing title and text, a new task from the page.
Rules out for now: several tasks at once, other people's tasks, moving to another team.
Status: drawing approved by the owner the same evening ("yup!") with five changes: Delete in red, main buttons in the app's blue, a way back to the menu on the phone, a grey mark for urgent and high tasks in the list, the box of names as tall as its names. Changing, giving away, canceling, editing and making tasks are done, live since 2026-12-27 with #195. Deleting is done with the change that carries D-201: one question that names the task and says how many sub-tasks go too, at most 10 a day, a line in Linear before it, Undo for a minute that leaves in the trash what was there before.
Addition 2026-12-27, owner: every task in My tasks shows three small grey dots at the right, the first card too, that open the same menu; with a mouse they show on hover only; no hint text. Why: nothing on a phone showed that a task can be edited. The window with the options stays one window that glides from entry to entry, since the exchange looked "weird, stumbling and abrupt/glitching". Status: built, live with the PR that carries this line.

### D-198 2026-12-26 A reply to a waiting card corrects that card
Decision: a reply to the person's own waiting card takes that card away when the new card is that card corrected, and a single asterisk at the start or end of a message counts as a correction. A request of its own leaves both cards. The model that writes the new card states which of the two it is, in a field that counts in such a reply only, and the code guards it: the person's own card, still waiting, the same kind of action, no fewer actions unless the words take one out. Without that word only a certain correction takes the old card away. In doubt both stay.
Decided by: owner (reported as a bug, UZSP-127 and UZSP-128 out of one request). Why: "bug, old card worked after sending the corrected one". Overrules: D-103 where a plain reply went by its words alone. Rejected: word lists for replies, since two rounds of them still read ordinary sentences wrong both ways.
Status: done, live since 2026-12-27 with #194.

### D-199 2026-12-27 A link to a task or a page opens in the app or in the browser
Decision: in the app, a link in an answer or in its sources to one of the person's own tasks or to a Notion page they may read opens a small window with its name and two buttons side by side, "Open in Rais" and "Open in browser". What the app cannot show this person goes to the browser at once, and nobody is told why. A task key in an answer is a link where the list under the answer holds its address.
Decided by: owner. Why: "separating them would be a pain in the ass", one way for tasks and pages. Drawing approved the same day ("good"). Extends D-155.
How: one read action, `link_target`, by the rules that already open a task and a page, with no new right. It has 2.5 seconds, then the browser opens, and nothing opens when the person went elsewhere meanwhile.
Rules out for now: links inside a task's text, a Notion page and an answer page; other people's tasks.
Status: done, live since 2026-12-27 with #197.
Addition 2026-12-27, owner ("sounds good"): the same two ways stand as buttons under Rais's answers in Telegram, in groups and in the private chat, since a tap on a link in a Telegram message cannot be asked about. One task or page: both buttons side by side. Several: a row each, the name opens the app and "Browser" stands beside it, three rows at most, tasks first; more than three tasks get no rows. Everybody in a group sees the same buttons, so the app tells a person who may not see the task or page so and offers the browser. Not under routines, reminders, cards and recaps. Status: built, live with the PR that carries this line.

### D-200 2026-12-27 Rais removes and changes text on a Notion page
Decision: an exec can have Rais remove lines from a Notion page or change words in one. A card shows the page and the complete lines, for a change the line before and after, and nothing happens before the press. Only blocks of text, never a whole page, a database, a table or a synced block; a line with blocks below it stays.
Decided by: owner ("add this asap"), after Rais had added a test line and could not take it away again. Overrules: Notion writes that only add. Why it is safe enough: what is removed goes to Notion's trash and page history, never further.
How: the line is looked up on the page as it is now, not in the index, and has to be clear which one is meant: of equal lines the heading above decides, and in one place the last is taken. Every line is read alone once more right before the write, and a page that changed meanwhile is left as it is. Addresses are masked on the card, and a change that a mask would hide is not proposed.
Status: done with this change.

### D-201 2026-12-27 Everybody acts in the workspaces of the own country
Decision: except for the owner of the register, a leader deletes tasks, and leaders and executives invite, remove, suspend and reactivate people, only in the Linear workspaces of their own country. The owner acts everywhere.
Decided by: owner ("make sure that each one of them can only, edit and delete and add their own branches workspace in the first place").
Overrules: D-192 where any executive invites to any team. Open, asked: whether creating and editing tasks is limited in the same way; until then it stays as it is.
Answered by D-225: boards and tasks follow the Linear teams of the person. This entry still holds for deleting and for inviting and removing people.
Status: done, live since 27 Dec.

### D-202 2026-12-27 InfoCom tasks of the UK Executive Circle have their own topic
Decision: tasks of the UK creative lead, who is no executive and the only InfoCom member in the UK for now, show in the InfoCom topic of the UK Executive Circle. There is no UK executive for InfoCom and for Finance and Cooperation at the moment, both are being looked for.
Decided by: owner. Status: done on 2026-12-27 in `config/departments.json` on the server.

### D-203 2026-12-27 Reminders on a task and questions through Rais
Decision: two separate features. A) Anybody allowed can have Rais remind the assignee of a task, at most once a day per task. B) Somebody sends concrete questions to concrete people through Rais, who collects the answers in one list and shows who still owes one; people can also be picked in a list with several choices. Work that is a task belongs on a task.
Who may ask whom: downwards and on the same level only. Leadership asks leadership and executives, executives ask executives and officers, officers ask officers, nobody asks upwards. Assumed and told to the owner: reminders follow the same ranks, a pending question is mentioned at most once a day.
Decided by: owner ("good"; "sounds good, make sure to allow opening up a multi selector for ppl if needed").
Status: B built with D-208, 2026-12-28; A not started.

### D-204 2026-12-27 Arms and legs in the film work like real ones
Decision: the limbs of people, Rais and Mosh keep their length, bend as joints do, and the body follows a reach. A check runs over every scene, and no full render is made before it passes by eye. Mosh gets a new body of one skin.
Decided by: owner ("real problems w how limbs should work in cats and humans when they are in awkward positions"); the new body of Mosh: "This is really great", with forearms and the tail in the high kick to change.
Overrules: arms that stretch to their target. Status: in work.

### D-205 2026-12-27 How Rais proves who somebody is before their Linear access changes
Decision: a low rank is proven only by people.json or by a register entry with the very address of the account that somebody other than the asker wrote; without a proof only the owner acts on that person. The country of an exec comes from the own register entry alone, never from Structure roles, which follow a name the exec can change, and only the owner changes the country of one's own entry. An exec cannot add an own account to a team; the leaders of the country can. Canceling an open invite is for the owner and the leaders of the country. A typed message in the app without file or quote counts as the asker's own words, as in Telegram. A card names the person as Linear does and shows the name of the register beside it when that differs. An address whose writer is not known, as after a rollback, proves nothing until it is written again.
Decided by: the orchestrator, after two security reviews that each found a way around the rules of D-192.
Status: built, 2026-12-27. Status of the decision: active.

### D-206 2026-12-28 Ideas, faults and reports to the developer go one way
Decision: whatever somebody wants the developer to know goes through the one card that ideas use. Its kind (idea, fault, report) is stored and stands first in the message to the owner. Rais never says that the developer cannot be reached, and somebody whose Linear account is not connected is offered a report. An officer who asks for something in Linear outside the own teams hears that it cannot be seen with their access, the same whether it exists or not.
Decided by: owner ("ideas and maybe reports, bugs, we could just put them in one place", after Rais refused to pass on a summary and sent it in the same answer). The wording for officers is the orchestrator's.
Limits: the message to the owner still goes out once a day; the person sees the text on the card before it is sent, a quoted message included.
Status: built, 2026-12-28. Status of the decision: active.

### D-207 2026-12-28 One task for several people
Decision: a task for several people is a main task that nobody has, with a part per person below it, in one workspace. One card makes it, one post in the group names everybody and is edited as parts are done, and one reminder post a day replaces it. A press acts on the own part only. The main task closes with the last part and whoever asked gets one line. Title, date and labels changed on the main task reach the parts that still had the old value. Deleting takes the parts along and names their people; Undo brings all back. On screen there are two words only, "Task" and "Question".
Decided by: owner, from the drawing ("Ok."); the words after "Wait, shared tasks, asks, linear tasks. Getting confused".
Rulings of the orchestrator: a main task has no assignee and only whoever asked opens it, to read; an open part that nobody has keeps it open; with the label leadership on the task or on a part it goes to the leadership group of the country or to no group; a message is sent at most once, so one cut off between claim and sending is not repeated; first names on a task are visible to everybody who has a part of it.
Rules out: the names "Errands", "Asks" and "shared task"; one ping per finished part.
Status: built, 2026-12-28. Status of the decision: active.

### D-208 2026-12-28 Questions through Rais can carry files
Decision: extends D-203 B. A question can be sent with files, as drawn; it is told apart from a task by its word, its sign and its page.
Decided by: owner ("it's not really allowing to send us files", then "that's good. I like it").
Rulings of the orchestrator: officers ask officers of an own country only; at most 10 people and 5 files a question; 3 questions a day for officers, 10 for execs and leaders; 10 open ones per person. An answer is read by the asker and its writer alone, by nobody else, the owner of Rais included. A question ends with the last answer, by the asker or after 14 days, and is kept for 180 days. Files stay with Telegram: the server keeps an id, a name, a kind and a size. A pending question is mentioned at most once a day, under an answer the person asked for anyway. What Rais makes of other people's answers is never posted to a group. Somebody not reached can still be sent a question that closed with its last answer, for 14 days from its making, which opens it again.
Limits: The one-time address of a file works for whoever holds it, once and within 60 seconds, by design. The asker's own file on the message that asks reaches the model like any file sent to Rais. Pressing Send in Telegram after a change in the app sends the changed card. A file not sent when the process stops stays on the question's page. A send with an uncertain outcome counts as not reached. Copies in the private chats stay after a withdrawal. A later answer that draws on the conversation without replying to an answer bound to its asker carries no binding, and "Post to chat" on it is the asker's own press on a text they see, like copying it.
Rules out: anonymous answers, answers in groups, choices to tap (a poll does that), reminders sent on their own.
Status: built, 2026-12-28. Status of the decision: active.

### D-209 2026-12-28 Positions are confirmed in Rais, and leaving ends access
Decision: a new person names country, team and position in the form. Whoever is above confirms, from a notice that links the Telegram account; the owner confirms everywhere. A claimed position gives nothing until then. When somebody leaves, the position, Rais's features and the Linear accounts of the country end. A page shows the whole structure with a way to write to each person.
Decided by: owner ("I can't be backfilling all the data all the time myself"), after a new executive filled in the form and Rais did not connect the Linear account.
Added by the owner on 2026-12-28 on the drawings:
- The page is open to everybody with a confirmed position.
- The notice has Adjust: whoever confirms corrects team and position, then confirms.
- A drawn map of each branch and of all of UzSU stands beside the list.
- A person's page shows team, country, since when and Message, and nothing more.
- A person may have a picture, an uploaded photo or one of a set of avatars; without one the initials stay. A photo is made small (512 px square, WebP) in the page before it is sent, its place data and other hidden data are gone, and the server takes only a real picture. The same people see it as the page, never by a public address. The person changes or removes it at any time, it is gone at once when the position ends, and the owner and those who confirm can remove a picture that does not belong there. The pictures are kept in the database of Rais (about 40 KB each), which for this one use overrules that Rais keeps no pictures.
Who decides, ruled by the owner on 2026-12-28. It replaces the rule of stage 1 that only the owner decides about Global places:
- Strictly from top to bottom. Nobody decides about themselves, the own rank or above.
- An executive decides below their own rank in the own team of the own country. The leadership of a branch decides everything below in that branch.
- A Global executive decides below in the own Global team only, never in a branch. The Global chairperson decides everything below in Global and everything in every branch, its leadership included. The owner stays above all.
- A claim goes to the nearest first: the executives of the team, the leadership of the branch, the Global chairperson, the owner. The next ones hear of it only where nobody before them can decide or be reached. The owner hears of a claim to be an executive of a branch together with its leadership.
Rights as built in stage 1:
- The database holds who has which position; `access.json`, `people.json` and `departments.json` stay as the first filling and the fallback. Today's people keep the rights they have. A claim gives nothing.
- An ended position wins over the files, except for the owner.
- A right from a claimed position, Linear of that country included, counts only while its holder is in an exec group of that country. In the exec chats of a country, a claim there counts through the exec group of that country alone.
- When a position ends, the Structure page, the country in the register, summaries, Notion pages and Linear stop naming the person in that country, even while they hold a position elsewhere, and a new position there gives only what it says: a member or officer position brings back no executive right.
- An ended position takes nothing beyond its own country, so a Global role of the files falls only with a Global position of its own team, and what the exec list alone gives falls only when no leading place of the files is left, a Global role counted.
- While the table cannot be read, whoever would have other rights than in the last state read has no executive or officer right and is invited or changed in Linear by nobody but the owner, until a read works; the owner keeps every right.
- After a change whose end is unknown, the people it touched have no more than the smaller of the states before and after it until a read works, the owner excepted.
- Whoever's rights are uncertain keeps what the members group alone gives, since that never came from a position.
- A position that ends while an action is already past its last check counts from the next check, exactly as leaving a Telegram group does today.
- A start without the table fails.
Ruled for the link to Linear:
- A link that would give a person a register entry with a Structure role in another country is refused as held.
- The same refusal holds when a Structure role matches that entry by its name alone.
- Rais's own Linear account is linked to nobody, and its address is answered as held.
- A Telegram id attached to an entry by a username alone gives no Linear rights.
Ruled for the claim and its notice:
- The teams are the five of today.
- An executive cannot move a claim to another team; the leadership and the owner can.
- Whoever can confirm is reminded after two days and the owner is told after seven. A claim never expires.
- A person may make three claims in seven days. After "Not right" the same place cannot be claimed again for seven days.
Ruled on the second review, 2026-12-28: an action already past its last check when a position ends (an invite, a Notion page, a task deletion, a question) is accepted to finish, and an uncertain person keeps plain member access from the members group.
Status: built 2026-12-28, released 2026-12-28 with #206 and #207: the positions and the rights from them, the form, the notice with Confirm, Adjust and Not right, and the page. Ending access when somebody leaves is built with D-221. Status of the decision: active.

### D-210 2026-12-28 Pace in the film and in the stickers
Decision: movement of Mosh is slowed by about half in every scene, with steps, weight and rests, and touches what it is said to touch. Detail and a calm speed count before the message. For the scene with the parcels two moving versions are compared.
Decided by: owner ("too fast even for a cat", "He's literally floating through space", "do not rush and speed up the things").
Status: in work. Status of the decision: active.

### D-211 2026-12-28 A People page with a list and a map
Decision: the Mini App has one page of the whole structure, as a list and as a drawn map of each branch and of all of UzSU, with a way to write to each person on Telegram. A person's page shows team, country, since when and Message, and nothing more. On the computer's map the pictures and names of a team stand on one line.
Decided by: owner, from the drawings ("overall, yes"; "the map looks good to me ... a bit boring, but it does the job"; "that's good enough ... Don't need anything else"; "The members aren't aligned here properly.").
Overrules: the centred heads of the third drawing, on the computer. The layout on the phone stays.
Rules out: further details on a person's page.
Status: built, 2026-12-28, released 2026-12-28 (#206). Status of the decision: active.

### D-212 2026-12-28 Pictures and avatars on the People page
Decision: a person uploads an own photo or chooses an avatar. The avatars are painted pictures of Uzbek things and renders of the cat Mosh in several poses; dogs and cats are to be added. The rules of photos (size, hidden data, who sees them, removal) stand in D-209.
Decided by: owner ("I like the drawings", with several different pictures of Mosh, a better tea bowl and teapot and more avatars; on the 26 drawn ones "really good"; then "definitely taking astra" for the painted set, and Mosh stays the 3D renders, "great because we're using the 3D object").
Overrules: Rais keeps no pictures, for these small pictures only; and the drawn set of 26 vector avatars.
Rules out: generated images of Mosh.
Status: built, 2026-12-28, released 2026-12-28 (#206). 38 painted pictures, with dogs and cats, and 8 of Mosh are in the app. Status of the decision: active.

### D-213 2026-12-28 Invites by a link that carries the position
Decision: whoever stands above a place makes a link with a first name and that place, on the People page or by asking Rais in words. The person who opens it gives the rest in the form and holds the position without a further confirmation when the place is unchanged.
Decided by: owner ("This works top to bottom in a strict way"; "Build the invite", on the drawing).
- Strictly from top to bottom, by the same rule as confirming (D-209): an executive the own team, the leadership of a branch everything below in the branch, a Global executive the own Global team, the Global chairperson anybody.
- A link works once, ends after seven days and can be withdrawn; at most 20 are open per person. It carries a random code only, stored as a hash.
- "Share link" on an open invite makes a new link and ends the old one.
- Each invite has one link at a time into the group of the team, for one person and one day; once the last is over, a new one can be made within the seven days after the joining. "Not them" revokes every such link of that person into that group, whichever invite it was made for, takes back the form the joining wrote, so that the right account can use the address, and puts back the form the person had before, if any. It names the group to remove the person from if they are in it. Rais removes nobody from a group.
- "Not them" on the notice stays for as long as the position stands, seven days at most. The notice names the group to add the person to where Rais may not invite.
In the chat: Rais answers who holds which position and what is vacant, in the private chat and the app only, with what the People page shows and the asker's own open invites. An invite, a new link and a withdrawal each wait on a card, on the person's own words alone. The link is in the button of that card and nowhere else. No tool confirms, adjusts or ends a position.
Ruled for the sheet in the app: with more than one team to choose from, Team starts empty, so that nobody is invited into the first team by mistake.
Overrules: only the owner decides about Global places (stage 1 of D-209), for confirming too.
Rules out for now: many invites at once, Telegram groups made by Rais, a QR code for members.
Status: built, 2026-12-28, released 2026-12-28 (#206). Status of the decision: active.

### D-214 2026-12-28 A failed load shows one reload button
Decision: where something could not be loaded, a round button with the reload icon stands in place of the words "Try again", the same everywhere in the app; the words stay as its name for screen readers.
Decided by: owner, on a picture of the old button ("reload icon btn is enough").
Status: built, 2026-12-28, released 2026-12-28 (#206). Status of the decision: active.

### D-215 2026-12-29 Asking somebody about a task
Decision: "Remind Malika about OPS-12 tomorrow at ten" and Remind on the page of a task send the assignee one private line from Rais with the task. Builds D-203 A.
Decided by: owner (reminders on tasks approved with D-203); the numbers below are rulings.
- One asked reminder a day per task and person, at most five asked ones a day per receiver; the daily reminders do not count. A waiting one changes nothing about the daily run; one already sent that day takes the task out of the daily private message, never out of the group post, and ends a due snooze. Never to somebody above the asker, at most 60 days ahead. A pause of the receiver holds.
- Sent from 8 to 21 of the receiver's time. One due at the very end goes until 21:10, else at 8 the next morning, and the card says when.
- A waiting one can be taken back; the receiver is then never written to.
Status: released 2026-12-29 (#208). Status of the decision: active.

### D-216 2026-12-29 Deleting tasks by writing to Rais
Decision: whoever may delete a task in the app (D-197) can also ask Rais for it in the own private chat. Extends D-197.
- One card names the task, its sub-tasks and whose parts go; the press checks the right and the number of sub-tasks again.
- Undo stands on the card for a minute; one that brought back only a part says so and can be pressed again. A restart ends it; Linear keeps deleted tasks for 30 days.
- Nobody else gets a card: the answer is one fixed line.
Status: released 2026-12-29 (#208). Status of the decision: active.

### D-217 2026-12-29 Teams come from confirmed positions
Decision: tasks, reminders and status posts find a person's team and place by their confirmed position. `config/departments.json` keeps the groups, boards and topics, and its member lists stay as the fallback.
Decided by: owner ("I can't be backfilling all the data all the time myself.").
- The lists win over positions read in from the files; only a claim somebody confirmed, or a position somebody above ended, moves a person. So nobody moves at the start.
- A place shows and never gives a right. A Global position puts nobody into a branch.
Overrules: the member lists as the source for people with a confirmed position.
Status: released 2026-12-29 (#208). Status of the decision: active.

### D-218 2026-12-29 Rais sends his stickers himself
Decision: Rais sends one of his own stickers, silently and after the words, at fixed moments: the last open task of the week, the third task of a day, the first greeting of a newly confirmed person.
Decided by: owner (best animations become animated stickers; Rais sends them); moments and limits are rulings.
- At most one a day per chat and per person, never for an overdue task, never in an answer. Finishing on a card or in the app sends none.
- Each person switches them off in Settings or by telling Rais, who reads and sets the asker's own switch only.
- Without `config/stickers.json` nothing is sent and nothing is offered. The pack is published after the owner has seen it.
Status: released 2026-12-29 (#208), off until the pack exists. Status of the decision: active.

### D-219 2026-12-29 Reading first, then a card
Decision: once tasks, projects or mail that others wrote were read for an answer, asking for a status and forgetting a message wait on a card, and a routine is not stopped in that turn.
Reason: words of others could otherwise start something nobody asked for.
Status: released 2026-12-29 (#208). Status of the decision: active.

### D-220 2026-12-29 "Confirmed" is news, not a standing card
Decision: a position somebody confirmed is shown to its holder in one opening of the app, at most for a day. One read in from the files shows no card.
Reason: reported by the owner as a bug ("why is this leadership confirmed stuck there?"); the rule itself is a ruling.
Overrules: the card for a whole day of D-209.
Status: released 2026-12-29 (#207). Status of the decision: active.

### D-221 2026-12-29 Somebody leaves UzSU
Decision: when somebody leaves, Rais and the Linear accounts of the country end with one press. Builds the leaving of D-209.
Decided by: owner on 2026-12-28 (leaving ends Linear and Rais; the drawing accepted, "overall, yes"). The points below are rulings of the orchestrator.
- Who may: somebody above the person, by the rule of D-209. Nobody removes themselves or the owner; the last leadership of a branch is removed by the owner alone.
- What ends, in this order: the positions at the press, then open claims and invites, open questions (the other side is told once), reminders and routines, the picture and the Linear account of the country.
- With a place elsewhere only the positions, claims, invites and Linear account of this country end, and the card names the branch.
- "Rais access" is not listed under Ends, since the groups may keep it; the line By hand says so.
- There is nothing to tick for what is done by hand.
- The card stays in the app for a day after the press. It can be taken back for 24 hours.
- Asked reminders to and from the person end and do not come back.
- Open tasks stay with the person until somebody hands them over, with the rights of an ordinary change.
- An open Linear invite of the person is cancelled with the leaving by the rights of D-205, stays on the card under By hand for whoever may not cancel it, and is not renewed by taking back.
- A Linear account that Rais may or may not have suspended himself is not reactivated by him when a leaving is taken back; the card then says By hand.
- The question after somebody left a group (`ASK_LEFT`) is built and stays off until leaving was tried on the test account.
Status: released 2026-12-30 with #209; the question to people who left stays off until it was tried on the test account. Status of the decision: active.

### D-222 2026-12-30 Petting Mosh
Decision: Mosh the cat sleeps above the words of an own task list with no open task and can be stroked. A list that holds only finished tasks shows him and "No open tasks" above the group Done. Nothing is counted, nobody is told, and there is no text, sound or vibration.
Decided by: owner on 2026-12-26 ("allow petting Mosh", "I approve it"). The place is chosen by the orchestrator.
- Only on the own My tasks page with no open task, with no search or filter set. He never stands beside open tasks, in the menu or in the chat.
- No counts, streaks or guilt (D-188).
- A page with tasks loads nothing of him. A page on which the pictures do not load looks as it did before.
- Changed by the owner on 2026-12-30 ("We need to change petting him to click and play animation. Each click otherwise stops it."): one press plays the whole petting, a press while he is awake sends him back to sleep. Stroking with a finger is gone. His pictures are packed for screens with three dots a point ("kinda low res").
Status: released 2026-12-30 with #212, changed with the next release. Status of the decision: active.

### D-223 2026-12-30 Sticker packs of Rais and Mosh
Decision: the stickers of Rais and those of Mosh are two packs. A new sticker is shown to the owner before it is added. Every sticker has 30 pictures a second, the most Telegram takes.
Decided by: owner on 2026-12-30 ("ok I like the stickerpack", "Own Mosh pack", "the animations are really low fps, we need fps threshold to be defined there").
- `scripts/sticker-pack.ts` refuses a sticker with fewer pictures a second.
- Rais sends only from his own pack, by the rules in SPEC "Stickers".
Status: both packs are public; the three stickers of Mosh were replaced on 2026-12-30 by ones with 30 pictures a second and a repaired chin. Status of the decision: active.

### D-224 2026-12-30 Voice messages can be read by TinyASR on our own server

Decision: `SPEECH_ENGINE=tinyasr` reads voice and video messages with TinyASR (Apache-2.0, pinned commit, WebAssembly in a child process) in Uzbek, Russian, German and English, the language found by `tinylid`. The default stays `elevenlabs`, the way back. The PyPI package `tinyasr` is not used (unknown publisher, GPL).
A recording in none of the four languages, or one TinyASR fails on, goes once to ElevenLabs when its key is set, so that no language is lost by the switch.
Why: a recording in the four languages then leaves our server for nobody and costs nothing.
Overrules: D-022 where the engine is set to `tinyasr`.
Status: built; switched on by the server's `.env`.

### D-225 2026-12-30 Boards and tasks follow the Linear teams
Decision: everybody sees and changes only the boards and tasks of the Linear teams they are a member of, as far as their rank allows. Executives, leadership and global roles are no exception. Only the owner of the register sees every team.
Decided by: owner on 2026-12-30 ("you see your own teams dashboard", "Global ppl yes the same rule"). The points below are rulings of the orchestrator.
- An own task stays with its person whatever its team. Only the owner gives one outside the person's teams to somebody else.
- Without a linked Linear account no team is open. A membership that cannot be read refuses.
- Cards about a person speak of the reader's teams alone and say so. The owner is told the number of tasks left after a departure or a hand-over.
- An address in the people register that nobody but the person wrote stands for no Linear account until leadership writes it again.
- What a person was already answered stays in their own history.
- Leaders still add people, themselves too, to teams of their country (D-205; confirmed by the owner on 2026-12-31).
Overrules: executives read and change every team. Settles the open question of D-201.
Status: built, goes live with the next release. Status of the decision: active.

### D-226 2026-12-31 TinyASR reads voice messages up to two minutes, ElevenLabs the rest
Decision: the server is switched to `SPEECH_ENGINE=tinyasr` once this change is live. Recordings over two minutes go straight to ElevenLabs, like other languages and recordings TinyASR fails on. A spoken turn tells the model that names can be misspelled: one clear match is used and named, otherwise he asks who is meant. Names inside a reminder or a text, and new people, stay as heard.
Decided by: owner on 2026-12-31 ("Yeah, sounds good to me. We can use that."), after his own recordings were read on the server. The two-minute limit is a ruling of the orchestrator.
Why: 120 seconds of speech took 38 seconds on the server and 300 seconds ran into the 60-second limit. Mixed Uzbek, Russian and English was read well; one name of four was wrong.
Overrules: nothing; completes D-224.
Status: built; the switch follows the release.

### D-227 2026-12-31 A board for each Linear team
Decision: the app has a page per Linear team, opened from the title of My tasks, with a team selector, a board and a list, by status or by person. Whoever is in the Linear team sees its whole board, in the app and in the chat, and may assign, move and change its tasks, with Undo. There is no limit per day on changes; the 20 a day for officers in the chat falls. Guards per minute stay.
Look: on the phone one column at a time with the strip of columns below; cards name the person first, then a bold title and coloured labels; a task opens as a drawer, from below on the phone and over the board on the desktop, where it takes no room from it. The desktop has a menu on right click, a look at a task while Space is held, and keys. A task nobody has says "Assign" and opens the list of people, the reader first.
Decided by: owner on 2026-12-31 ("full team views like in Linear", "available to all team members", "no such limits plz", "I like A", "Card 2", "bottom up drawer", "drawer as overlay", "instead of TAKE use ASsign", "Yep to both" on the third drawing).
Rulings of the orchestrator: deleting keeps its rule; Done shows two weeks; one read of a team serves everybody for 30 seconds; status rounds stay with officers and executives, because they write to other people; the page neither makes a task in Triage nor moves one there.
Overrules: in D-225, how far a rank reaches on a board; the daily limit of officers.
Rules out: the whole board in one scroll on the phone, a task beside the board, "Take".
Status: released 2027-01-01 with #222. Status of the decision: active.

### D-228 2027-01-01 Mosh's eight profile pictures are drawn anew
Decision: `face-mosh-1` to `face-mosh-8` show the Mosh of the petting pictures, with his narrower head, fur and round paws. The poses and grounds stay, and so do the keys, so whoever picked one keeps it. The other 38 pictures stay as they are. The bot's own picture on Telegram is Rais alone on yellow.
Decided by: owner on 2027-01-01 ("Yes avatars are great", "Rais alone on yellow is good").
Rulings of the orchestrator: no white shows at the edge of his eyes in any direction of his look.
Overrules: the pictures of Mosh before.
Rules out: Rais and Mosh cheek to cheek as the bot's picture.
Status: released 2027-01-01 with #223. Status of the decision: superseded for the painted animals, which are drawn anew in the look of Mosh; active for the rest.

### D-229 2027-01-01 My profile at the bottom of the menu
Decision: the menu lists People, My tasks, Notion pages and Questions, then the chats. The person's own picture and name stand at the bottom left and open My profile, with the picture and its camera button on top and the former Settings below. The main chat and the headers show Rais as on Telegram.
Decided by: owner on 2027-01-01 ("It should be in my profile", "Telegram style of opening my profile on the left bottom tab", "Looks good to me").
Overrules: D-149 in the name Settings and the order of the page; People under Settings; the own picture changed on the People page alone.
Status: built, goes live with the next release. My profile gets larger tiles after it. Status of the decision: active.

### D-230 2027-01-01 My details opens inside the app
Decision: My details slides over the page it was opened from and goes back to it. The app is not loaded anew on the way in or out, and what was written in the chat stays. `/app/details` stays as an address of its own for links.
Decided by: owner on 2027-01-01 (report of a flicker and a full reload when the page is opened).
Status: built, goes live with the next release. Status of the decision: active.

### D-231 2027-01-01 People as tiles, with the roles of the Structure pages
Decision: the People page opens with Global, Germany and UK as tiles. A country shows the leadership as a department of its own, first, then a tile per team; each opens a page with a band and, drawn as a hierarchy, the executive, the Head of Office under them, then the officers and the regional coordinators by region (option 2 of the page drawings). Team, title and region come from the stored rows of the Structure pages in Notion. Each team has an object (clipboard, megaphone, coins, laptop, compass) that leads its tile, over faces without names, and stands in the band of its page; the leadership has a faint ship's wheel (drawing 1B; tiles as option 2 of the focus drawings). An empty place is a question mark in its circle, and a team's tile prints no "Vacant" (owner, 2027-01-01, "use (?) bubble profile img"). People named there without an account on Rais are listed by name and role. `list_positions` answers the same in the chat.
Decided by: owner on 2027-01-01 ("people are not really assigned to their roles properly", "we could put it as the leadership ... department", option 1 of the numbered drawings).
Rulings of the orchestrator: the rows are for display only, no right is read from them and no match by name is stored. Without a tie in the register a person and a row are the same only where each fits nobody else in that country. Nothing but name and role leaves the server for somebody without a position. A position in a team no row names stays beside the rows.
Overrules: D-211 for the map with lines, zoom and the List/Map switch; the own country opened first.
Rules out: the drawing with large portraits in rows.
Status: built, goes live with the next release. Status of the decision: active.

### D-232 2027-01-01 My profile as tiles and My details with a card
Decision: My profile shows its places as tiles of different sizes (drawing Mosaic), and the tile of the reminders shows the next one still to come. My details has a card of the person that follows what is typed and chosen. Country and team are chosen on tiles, each with the emblem of its branch or the object of its team.
Decided by: owner on 2027-01-01.
Status: built, goes live with the next release. Status of the decision: active.

### D-233 2027-01-01 His face at the top of the chat
Decision: the chat's header shows Rais large in the middle without a name title. He folds to the size of an avatar while one reads or types and grows while he works, with a picture with the glass while a tool runs (drawing Big head, folds). The chat itself shows no face.
Decided by: owner on 2027-01-01 ("the dynamic Rais img on top mid is good", "the one in the chat itself isnt necessary at all", "use Big head, folds, remove name title").
Overrules: D-229 in the picture of the main chat's header, and the bob and halo while he works.
Rules out: a face in the messages (drawing Steps down to answer).
Status: built, goes live with the next release. The two pictures are short loops of the modelled figure, with a still each for reduced motion. Status of the decision: active.

### D-234 2027-01-01 A reaction on the corner of its bubble
Decision: a reaction in the web chat stands as a circle on the upper corner of its bubble, top left on the person's own message and top right on an answer, with the emoji alone and no count.
Decided by: owner on 2027-01-01 ("new trend, let's put emojis on top left and rights"), with a drawing.
Overrules: D-058 and D-061 in the place of the chip under the bubble, which is gone. The rest of both stands.
Status: built, goes live with the next release. Status of the decision: active.

### D-235 2027-01-01 What lives where in the app
Decision: the side menu keeps its four entries, and the own row reads "My profile". The plus holds Photo, Camera and File, then Person or page, Task and Reminder. My profile has the tiles My details, Routines, Reminders, Memory and Skills and the rows Stickers from Rais, Feedback and What's new. Feedback is one page with "Give feedback" above the person's own cases. The Skills page takes over What Rais can do, the Routines page the morning brief.
Decided by: owner on 2027-01-01 ("places-all.png approved").
Rulings of the orchestrator: no right widens; Task follows the rule of the button on My tasks. Old in-app addresses and the typed commands, with their old words, still work.
Overrules: D-229 in the rows of My profile.
Rules out: a Help row; anything shown for the later Events.
Status: built, goes live with the next release. Status of the decision: active.

### D-236 2027-01-01 The places of the app as big tiles
Decision: the side menu shows People, My tasks, Notion pages and Questions as large tiles in deep colours, each with its painted object in a pointed arch, with a number on My tasks and Questions only. My tasks is grouped by when a task is due, with the most urgent one on a tile. What's new is a front page and a timeline that wears the picture and colour of the place each note is about. Questions, Notion pages, Skills and Feedback carry a head of the same kind. These colours and objects are the default for the app's design.
Decided by: owner on 2027-01-01 ("I like deep & rich. I'd say make it default for RB app icons now and overall design.").
Rulings of the orchestrator: departments, countries and My profile carry the same colours and arch; the landmarks of the countries stay. No right changes; a number that is not known shows nothing.
Overrules: the flat look of the menu rows (D-235 keeps their order and what lives where) and the grouping of My tasks by status.
Rules out: two tiles side by side in the menu; covers in What's new.
Status: built, goes live with the next release. Status of the decision: active.

### D-237 2027-01-02 A map of a country beside the tiles
Decision: a country on People can be shown as a map: UzSU Global on top, the leadership under it, the departments under that, joined by lines in their colours. A department opens in place into the people of its page, one at a time on the phone and several on a computer, where the departments stand in one row. The tiles stay; a sign in the head switches between the two and the choice is remembered. The gate and Big Ben only stand before the title.
Decided by: owner on 2027-01-01 ("I'd still add a map/graph version too, upgraded if possible"; "let the hierarchy lines for 4 departments go straight into leadership => leadership into UzSU Global"; computer version 2, one row, chosen).
Rulings of the orchestrator: same answer, same access and same rows as the tiles and department pages, no new right or field. Leadership is light sand with dark words, as on the tiles. No map of all three countries on the UzSU page: none is drawn or approved.
Overrules: D-231 in that a map stands beside the tiles again. D-211's map with grey circles, zoom and plus and minus buttons stays gone.
Rules out: large portraits in rows.
Status: built, goes live with the next release. Status of the decision: active.

### D-238 2027-01-02 Pictures of the app are modelled in 3D
Decision: a picture generated or painted for the app is a reference. It is approved first, then modelled as a real 3D object, matt and without smear, and only the modelled one goes live. The seventeen pictures of places, teams and My profile are made this way. The globe, the Brandenburg Gate and Big Ben stay as they are. The animals people can choose as their picture follow later.
Decided by: owner on 2027-01-01 ("the generated icons are a good reference") and 2027-01-02 ("Yes. Looks good, worth it. I'd redo the animals too").
Overrules: the painted pictures of D-236.
Rules out: a generated picture as the final one.
Status: built for the seventeen and live. Superseded by D-243 for the landmarks and the animals; otherwise active.

### D-239 2027-01-02 People: small faces, rows and one way to fill a place
Decision: every tile of a country or a department shows its faces in one small size with the number of everybody else. The leadership is a list of rows. A free place, and somebody who is not on Rais yet, is a dashed circle, with a small plus that invites for whoever may invite there. A role under its department's heading leaves the department's name out, a part that says a post is vacant is not shown, and the map shows a role's first part. Global has nothing above its leadership. Tiles and map change places with a movement, and a department on the map opens by transform, opacity and clip-path alone.
Decided by: owner on 2027-01-02, in remarks on the live version ("Vacant + invite needs to be redone, in a simplistic way"; "I don't like how leadership row looks").
Overrules: D-237 in that UzSU Global stood above Global's own leadership.
Rules out: faces of different sizes on a tile, a button with words beside a free place, and a frame of the movement that lays the page out again.
Status: built, goes live with the next release. Status of the decision: active.

### D-240 2027-01-02 Three dots on every task, a list that stays, and presses that answer
Decision: every task shows its three dots, for a finger too. Opening, using and closing a task's menu leave the list where it is. Everything pressable answers under the finger, and what opens a menu by holding shrinks until the menu comes. Where there is nothing to count, My profile invites ("Set one up", "Add one", "Tell Rais something") in place of 0 or None.
Decided by: owner on 2027-01-02 ("We agreed to use three dot btn icons why is it gone again"; "Maybe we could use inviting lang like: add one?").
Overrules: the dots for a mouse and a keyboard only, which came with the new look. The addition of 2026-12-27 to D-197 stands again.
Rules out: a list that scrolls by itself when a menu opens.
Status: built, goes live with the next release. Status of the decision: active.

### D-241 2027-01-02 A floating top of the chat and one timing for drawers
Decision: the menu and the new chat are round buttons on a ground of their own, Rais stands between them with his name on a pill, and messages fade out behind them. Drawers and pages come in 300 ms once they are drawn and leave in 240 ms, setting out slowly; both are set once for the scripts and once for the styles, and nowhere else. A status reads the same on every page, and "Clear" shows only while a filter is set.
Decided by: owner on 2027-01-02 ("Need to make hamburger menu more visible"; "I want chatgpt dot like top bar sticky view"; "My tasks filter hiding animation laggy").
Rules out: a surface with a leaving time of its own.
Status: built, goes live with the next release. Status of the decision: active.

### D-242 2027-01-02 Links lead into Rais first
Decision: under a message about one task, in a group and in private, "Open in Rais App" stands above "Open in Linear" and opens that task. A link to a task or a Notion page on an answer page opens it in the app, and Back leads to the same place in the answer while nothing else was done first.
Decided by: owner on 2027-01-02 ("Open rais => Open in Rais App. Also put it above linear"; "Links here lead to linear instead of rais app"; "yes" to the button in private reminders as drawn).
Overrules: the label and order of D-119, and D-199 in that links on an answer page stayed as they were.
Status: built, goes live with the next release. Status of the decision: active.

### D-243 2027-01-02 The landmarks are modelled too, the animals stay as they are
Decision: the globe, the Brandenburg Gate and Big Ben are modelled 3D objects like the other pictures of the app, with a small pin on Uzbekistan on the globe. The animals people choose as their picture keep the generated pictures.
Decided by: owner on 2027-01-02 ("we need to get rid of all older deep&rich ai slop icons even for landmarks"; the three pictures approved; "Animals, keep the generated ones").
Overrules: D-238 in that the landmarks are modelled too and the animals keep the generated pictures.
Rules out: 3D versions of the animals.
Status: built, goes live with the next release. Status of the decision: active.

### D-244 2027-01-02 A time and check marks on the person's own messages
Decision: every message of the person in the app's chat ends in its time and a mark, as in Telegram. One check says the server has it, two say Rais is at it or has answered. A message on its way has the time alone, one that was not sent has neither, and two checks never go back to one. The time is written as 14:24 in every language, in the day lines of the chat too.
Decided by: owner on 2027-01-02 ("Add check/double check icons for msgs that were seen in RB chat", "Sent/read etc meaning", and with a picture of a Telegram message "add a time so that it looks just like on tg").
Rules out: a time or a mark on the messages of Rais, and a mark that needs anything new from the server.
Status: built, goes live with the next release. Status of the decision: active.
