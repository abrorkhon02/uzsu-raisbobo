# Stage: harden Linear writes

Grill: not needed, bug fix
Work branch: `fix/linear-write-hardening`

Findings from an outside review of #93 and #95, already live. Verify each in the source first. A finding that does not hold is reported with the reason and not "fixed".

1. An officer's scope is checked when the button is pressed, and may change before the write. The check directly before every mutation has to be fresh, in single and batch cards.
2. An HTTP retry repeats a mutation without asking for permission again. A retry of a mutation needs the same fresh check, or is not made.
3. A write whose outcome is unknown (network error, timeout after sending) is recorded as failed, does not count toward the officer's daily limit, and proposing it again can create a duplicate. Wanted: a third state, "unconfirmed", in the audit record and in the card's text; it counts toward the limit; where Linear lets the client choose the id of a new issue or comment, use one made before the first attempt so a repeat cannot duplicate it. Check that in the installed SDK or its schema; otherwise say so.
4. Audit rows written by crash recovery lack the card or step id.
5. Notes of a batch card can be cut by the 1200-character limit, so a person sees a failed step nowhere. Failed and unconfirmed steps come first and are never cut away silently.
6. Team and project grants after #93: the fresh executive check has to reach them as it reaches the others.
7. Adding a person to a project writes the whole member list from an older read, so it can undo a removal made meanwhile. Read directly before the write and change only this person, or use an additive mutation when Linear has one.
8. Reads of a shared view in a group may show the names of views that are not shared with that group's rank.

Rules that never change: no path grants Linear scope from a username alone; invites and grants stay with executives and higher, in a private chat, with a fresh check at the press and before every mutation; every check fails closed; logs carry no emails.

Start with the invariants in the pull request's Decisions section, then one owner of the rule "may this write happen now" for single, batch and retry, instead of a patch per path. A database migration is allowed only when additive and readable by the previous build. Update docs/SPEC.md where behaviour changes.

Done means every finding is fixed with a test and its fail proof, or refuted with file and line; all gates exit 0; the draft pull request is open.
