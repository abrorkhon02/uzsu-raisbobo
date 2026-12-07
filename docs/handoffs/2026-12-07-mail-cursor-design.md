# Mail watch: body read and cursor rule (closes K2)

Worktree: `/Users/asiimov/develop/_worktrees/raisbobo-linear-workspaces` at `3de73bc`. Baseline: the three mail unit test files pass (29 tests). Nothing was edited.

## Design in one paragraph

One failed read costs one message, not the run. `fetchTexts` reads chunks of 20, each read on its own connection. A chunk that fails is re-read message by message, and a message whose own read fails twice becomes `'failed'`. One pure function, `decideMailRun`, decides the cursor. It passes a `'failed'` message only on evidence: either a later message was read in the same run (witness), or the two previous runs stalled at this position (a persisted counter, `stalledRuns`). The first rule passes an ordinary poison message in the same run. The second gives an unconditional bound of three attempts.

## 1. Invariants

- **I1 Single decider.** Every `MailCursor` write stores `decideMailRun(...).next` unchanged. No other code computes a cursor.
- **I2 Classified only.** The cursor passes a listed message only when its body outcome is a text, `'unreadable'`, or a `'failed'` passed under I3, or when no destination was eligible. A uid with no outcome is never passed. Covered messages are a uid-ordered prefix of the listing.
- **I3 Evidence for passing a failed read.** `'failed'` means the chunk read and both of the message's own reads failed on an opened mailbox. It is passed only when (a) a later listed message has a text in the same run, or (b) `stalledRuns >= 2` at the same UIDVALIDITY.
- **I4 Bounded progress (K2).** A run that lists at least one message and gets an outcome for the first one either advances or increments `stalledRuns`. `stalledRuns` is 0, 1 or 2; at 2 the run advances. A message stays at the front for at most three such runs.
- **I5 Mailbox failure is neutral.** A list failure, an unknown reader lookup, or a first message with no outcome writes nothing. The attempt fails and the claim rules retry it.
- **I6 A stall is not a move.** A stall write keeps the position and only increments the counter. Every advance writes `stalledRuns: 0`. `lastUid` never decreases within one UIDVALIDITY.
- **I7 UIDVALIDITY change.** The stored `lastUid` and `stalledRuns` are ignored; the next state is built from the listing only.
- **I8 Body read contract.** `fetchTexts` never throws. Outcomes exist for a prefix of the request order only. A mailbox that cannot be opened gives no outcome for the uid in hand and ends the read.
- **I9 Isolation.** Each read is one connection, one FETCH, one deadline. The connection of a failed read is closed without LOGOUT and never reused.
- **I10 Bounds.** No read starts after 6 failed reads or after 120 s.
- **I11 Deleted between list and fetch.** The uid is `'unreadable'`, not a failed read; it is counted and passed.
- **I12 Write order and crash.** Stall: write, then throw. Advance: deliver, write, finish the claim. A crash before the write repeats the run from the old cursor (the summary may repeat once; mail is never skipped). A `running` claim is released at startup, as today.
- **I13 No content.** `MailCursor` holds the label, two numbers and a counter. Summary head and logs carry counts only.

Coverage of the six cases:

| Case | Behaviour | Invariants |
|---|---|---|
| Transient whole-mailbox failure | Nothing written, attempt fails, same hour retries | I5 |
| Stalled chunk | Its 20 messages are read one by one; all read, full advance | I8, I9 |
| Single poison message | Passed in the same run when later mail reads; otherwise on the third attempt | I3, I4 |
| Deleted between list and fetch | `'unreadable'`, counted, passed | I11 |
| UIDVALIDITY change | Counter and old uid dropped | I7 |
| Crash mid-run | Repeat, never skip | I12 |

## 2. Owner of the cursor rule

New file `src/mail/cursor.ts`. Pure: no I/O, no clock.

```ts
export const MAIL_STALL_LIMIT = 2;

export type MailRunPlan =
  | { outcome: 'advance'; next: MailWatchState; covered: MailEnvelope[]; texts: MailText[];
      unreadable: number; skipped: number; deferred: number }
  | { outcome: 'stall'; next: MailWatchState }
  | { outcome: 'unread' };

export function decideMailRun(
  stored: MailWatchState | null,
  listing: MailListResult,
  bodies: ReadonlyMap<number, MailBody> | null, // null: no body was wanted (no eligible destination)
): MailRunPlan;
```

Algorithm, exact:

```
ordered = listing.messages sorted by uid ascending
same    = stored !== null && stored.uidValidity === listing.uidValidity
stalls  = same ? stored.stalledRuns : 0
end     = { uidValidity: listing.uidValidity, lastUid: listing.lastUid, stalledRuns: 0 }

if bodies === null: advance, covered = ordered, texts = [], counts 0, next = end

force    = stalls >= MAIL_STALL_LIMIT
lastText = index in ordered of the last message whose body is a MailText (-1 if none)
covered = []
for i, envelope of ordered:
  body = bodies.get(envelope.uid)
  if body === undefined: break
  if body === 'failed' && !force && i > lastText: break
  covered.push(envelope)   // text -> texts; 'unreadable' -> unreadable += 1; 'failed' -> skipped += 1

if covered.length === ordered.length: advance, next = end, deferred = 0      // includes an empty listing
if covered.length > 0: advance, deferred = ordered.length - covered.length,
     next = { uidValidity: listing.uidValidity, lastUid: BigInt(last covered uid), stalledRuns: 0 }
if bodies.get(ordered[0].uid) === 'failed':
     base = same ? { uidValidity: stored.uidValidity, lastUid: stored.lastUid }
                 : { uidValidity: listing.uidValidity, lastUid: BigInt(ordered[0].uid - 1) }
     stall, next = { ...base, stalledRuns: stalls + 1 }
otherwise: unread
```

Only a text is a witness; `'unreadable'` is not.

`watchMailbox` after the listing (replaces current lines 128 to 185):

```ts
const wanted = destinations.readers.length > 0 || destinations.topic;
const uids = listing.messages.map((m) => m.uid).sort((a, b) => a - b);
const bodies = !wanted ? null : uids.length === 0 ? new Map<number, MailBody>() : await client.fetchTexts(uids);
const plan = decideMailRun(stored, listing, bodies);
if (plan.outcome === 'unread') throw new Error('mail_body_read_failed');
if (plan.outcome === 'stall') {
  await options.store.setMailCursor(mailbox.label, plan.next);
  options.logger.warn({ event: 'mail_watch_stalled', label: mailbox.label, listed: uids.length,
    stalledRuns: plan.next.stalledRuns }, 'mail watch stalled');
  throw new Error('mail_body_read_stalled');
}
let delivery: Delivery | null = null;
if (plan.covered.length > 0 && bodies !== null) {
  const summary = plan.texts.length === 0 ? null : await summaryFor(options, now, plan.covered.length, plan.texts);
  delivery = await deliver(options, mailbox,
    summaryMessage(mailbox.label, plan.covered.length, plan.unreadable + plan.skipped, summary));
}
await options.store.setMailCursor(mailbox.label, plan.next);
// then one log line, see section 5
```

`since` is built from `stored.uidValidity` and `stored.lastUid` only, never a spread of `stored`. The tick, the claim state machine, `deliver` and `eligibleDestinations` are unchanged.

## 3. Schema and store

One column. The counter must survive restarts and slots, so memory and the per-slot `JobRun` key do not fit.

```prisma
model MailCursor {
  label       String @id @db.VarChar(20)
  uidValidity BigInt @map("uid_validity")
  lastUid     BigInt @map("last_uid")
  stalledRuns Int    @default(0) @map("stalled_runs")

  @@map("mail_cursors")
}
```

Edit `prisma/migrations/20261206140000_mail/migration.sql` in place: add `"stalled_runs" INTEGER NOT NULL DEFAULT 0,` after `"last_uid"`. Then run `npx prisma generate`. Any local or test database that already applied this migration needs a reset.

`src/mail/types.ts`:

```ts
/** What one body read ended with. A uid absent from the result was not reached. */
export type MailBody = MailText | 'unreadable' | 'failed';
/** The stored read position of a mailbox and how many runs in a row stalled at it. */
export interface MailWatchState extends MailCursor { stalledRuns: number }
// MailClient:
fetchTexts(uids: readonly number[]): Promise<Map<number, MailBody>>;
```

Store (`src/store/types.ts`, `prismaStore.ts`, `tests/helpers/memoryStore.ts`): same method names, new type.

```ts
getMailCursor(label: string): Promise<MailWatchState | null>;
setMailCursor(label: string, state: MailWatchState): Promise<void>; // upsert writes all three fields
```

## 4. `fetchTexts`

Constants in `src/mail/client.ts`: `MAIL_BODY_CHUNK_SIZE = 20` (kept), `MAIL_BODY_SINGLE_ATTEMPTS = 2`, `MAIL_BODY_MAX_FAILED_READS = 6`, `MAIL_BODY_BUDGET_MS = 120_000`.

New private read, built on the existing `read()`:

```ts
private async readBodies(uids: readonly number[]):
  Promise<Map<number, MailText | 'unreadable'> | 'failed' | 'unopened'>
```

- It calls `this.read(...)` and sets a local `opened = true` as the first statement of the callback, which runs only after connect and EXAMINE succeeded.
- The FETCH loop is the current one, inside one `within(...)`. The result has exactly the requested uids: a text, or `'unreadable'` when the parse threw, the source was missing, or the server returned nothing for the uid.
- Any rejection returns `opened ? 'failed' : 'unopened'`.

`fetchTexts`:

```
wanted = [...new Set(uids)]; bodies = new Map; startedAt = Date.now(); failures = 0
exhausted = () => failures >= MAIL_BODY_MAX_FAILED_READS || Date.now() - startedAt >= MAIL_BODY_BUDGET_MS
for each chunk of 20 in order:
  if exhausted(): return bodies
  whole = await readBodies(chunk)
  if whole === 'unopened': return bodies
  if whole is a Map: copy every uid of the chunk into bodies; continue
  failures += 1
  for uid of chunk:
    body = 'failed'
    for attempt in 0 ..< MAIL_BODY_SINGLE_ATTEMPTS:
      if exhausted(): return bodies            // this uid stays absent
      one = await readBodies([uid])
      if one === 'unopened': return bodies     // this uid stays absent
      if one is a Map: body = one.get(uid); break
      failures += 1
    bodies.set(uid, body)
return bodies
```

No special case for a chunk of one uid.

Connections: no reuse. Each read is connect, EXAMINE, one FETCH, close. Change `read()`: when the work failed, call a new private `drop(client)` (`try { client.close() } catch {}`, imapflow's immediate close) instead of awaiting LOGOUT, which would wait behind the abandoned FETCH. On success it logs out as today. This applies to every operation.

Worst case for 100 messages, per mailbox:

| Situation | Reads | Time in `fetchTexts` |
|---|---|---|
| Healthy | 5 | seconds |
| One message that always times out | 5 chunks, 19 singles, 3 failed | 60 s of deadlines plus normal reads |
| Every body read stalls | 6 failed, then stop | about 126 s (6 x 20 s plus opens) |
| Hard ceiling | no read starts after 120 s; the read in flight has four 20 s steps | 200 s |

`listSince` is unchanged (ceiling 80 s). A slot runs the mailboxes one after another under the existing in-flight guard.

## 5. Summary and logs

`src/mail/summarise.ts`:

```ts
export function summaryMessage(label: string, count: number, unread: number, summary: string | null): string
```

- `('IT', 2, 0, 'One line.')` returns `'Mail IT: 2 new\nOne line.'` (unchanged).
- `('IT', 3, 1, 'Two bookings.')` returns `'Mail IT: 3 new, 1 could not be read\nTwo bookings.'`
- `('IT', 1, 1, null)` returns `'Mail IT: 1 new, 1 could not be read'`

With no text at all there is no model call and no second line. Delete the `texts.length === 0` early return in `summaryFor`; keep the empty-model-output line.

Logs:

- `mail_watch` (info): `label, covered, summarised, unreadable, skipped, deferred, delivered, undelivered, failed`.
- `mail_watch_skipped` (info, no eligible destination): `label, covered`.
- `mail_watch_stalled` (warn): `label, listed, stalledRuns`.

The count field is renamed from `messages` because `messages` is in `REDACT_PATHS` in `src/logger.ts`: today the count is logged as `[redacted]`.

## 6. Tests

Fixtures: `E(uid) = { ...ENVELOPE, uid }`, `T = MAIL`, `S(lastUid, n) = { uidValidity: 5n, lastUid, stalledRuns: n }`, `L(lastUid, uids) = { uidValidity: 5n, lastUid, messages: uids.map(E) }`.

### New `tests/unit/mailCursor.test.ts` (`decideMailRun`)

| # | Name | stored | listing | bodies | Expected | Inv. |
|---|---|---|---|---|---|---|
| P1 | advances to the listing cursor when every body was read | S(9n,0) | L(12n,[10,11,12]) | 10:T, 11:T, 12:T | advance; covered 10,11,12; texts 3; next S(12n,0) | I1, I2 |
| P2 | advances over an empty listing and clears the count | S(10n,2) | L(10n,[]) | empty | advance; covered none; next S(10n,0) | I6 |
| P3 | passes everything when no body was wanted | S(9n,0) | L(12n,[10,11,12]) | null | advance; covered 10,11,12; texts 0; next S(12n,0) | I2 |
| P4 | stops before the first unreached uid | S(9n,0) | L(12n,[10,11,12]) | 10:T | advance; covered 10; deferred 2; next S(10n,0) | I2 |
| P5 | passes a failed read when a later message was read | S(9n,0) | L(12n,[10,11,12]) | 10:failed, 11:T, 12:T | advance; covered 10,11,12; texts 2; skipped 1; next S(12n,0) | I3a, K2 |
| P6 | does not pass a failed read with nothing read after it | S(9n,0) | L(12n,[10,11,12]) | 10:T, 11:failed | advance; covered 10; skipped 0; deferred 2; next S(10n,0) | I3 |
| P7 | counts a stall when the first message failed | S(9n,0) | L(11n,[10,11]) | 10:failed, 11:failed | stall; next S(9n,1) | I4, I6 |
| P8 | counts the second stall | S(9n,1) | L(11n,[10,11]) | 10:failed, 11:failed | stall; next S(9n,2) | I4 |
| P9 | passes failed reads on the third run | S(9n,2) | L(11n,[10,11]) | 10:failed, 11:failed | advance; covered 10,11; texts 0; skipped 2; next S(11n,0) | I3b, I4, K2 |
| P10 | passes only what was reached on the third run | S(9n,2) | L(11n,[10,11]) | 10:failed | advance; covered 10; skipped 1; deferred 1; next S(10n,0) | I2, I4 |
| P11 | changes nothing when the first message was not reached | S(9n,1), S(9n,2), null | L(10n,[10]) | empty | `{ outcome: 'unread' }` for all three | I5 |
| P12 | pins the position on a first-run stall | null | `{7n, 30n, [21,22]}` | 21:failed | stall; next `{7n, 20n, 1}` | I4, I6 |
| P13 | starts over on a changed UIDVALIDITY | `{5n, 40n, 2}` | `{9n, 3n, [2,3]}` | 2:failed | stall; next `{9n, 1n, 1}` | I7 |
| P14 | takes the new mailbox's cursor on a changed UIDVALIDITY | `{5n, 40n, 2}` | `{9n, 3n, [2,3]}` | 2:T, 3:T | advance; next `{9n, 3n, 0}` | I7 |
| P15 | counts an unreadable message and passes it | S(9n,0) | L(11n,[10,11]) | 10:unreadable, 11:T | advance; covered 10,11; texts 1; unreadable 1; next S(11n,0) | I11 |
| P16 | an unreadable message is no witness | S(9n,0) | L(11n,[10,11]) | 10:failed, 11:unreadable | stall; next S(9n,1) | I3 |
| P17 | orders by uid | S(9n,0) | lastUid 12n, messages 12,10,11 | 10:T, 11:T | advance; covered 10,11; deferred 1; next S(11n,0) | I2 |
| P18 | uses the listing cursor, not the last uid, when all is covered | S(9n,0) | L(15n,[10]) | 10:T | advance; next S(15n,0) | I1 |
| P19 | passes a failed read only up to the last text | S(9n,0) | L(14n,[10..14]) | 10:T, 11:failed, 12:T, 13:failed | advance; covered 10,11,12; texts 2; skipped 1; deferred 2; next S(12n,0) | I3 |

### `tests/unit/imapClient.test.ts`

Mock additions:

- `closeCalls` and a `close()` method on the mock class.
- `connectError(call) => Error | null`, rejecting `connect()`.
- `fetchError(range) => Error | null`, thrown by the generator after the call is recorded.
- `delay(range) => ms`, awaited with `setTimeout` before yielding.

Timed tests use fake timers and this helper instead of `runAllTimersAsync`:

```ts
async function settle<T>(pending: Promise<T>): Promise<T> {
  let done = false;
  const tracked = pending.finally(() => { done = true; });
  while (!done) await vi.advanceTimersByTimeAsync(1_000);
  return tracked;
}
```

Delete "stops at the first chunk that times out...". Keep the others. Add to "turns an error event during a read into the wrapped mailbox error": `closeCalls` 1, `logoutCalls` 0. `u = [1..45]`.

| # | Name | Script | Expected | Inv. |
|---|---|---|---|---|
| C1 | reads 45 uids as three chunks, one connection each | all succeed | fetch ranges `[1..20],[21..40],[41..45]`; connect 3; logout 3; close 0; 45 texts | I9 |
| C2 | isolates one message whose read always hangs and reads all the others (K2) | hang when the range includes 25 | fetch ranges `[1..20],[21..40],[21],[22],[23],[24],[25],[25],[26],...,[40],[41..45]` (24 calls); connect 24; close 3; logout 21; map size 45; `get(25) === 'failed'`; texts 24, 26 and 45 are `'Message 24'`, `'Message 26'`, `'Message 45'` | I8, I9, K2 |
| C3 | reads a stalled chunk message by message | uids 1..20; hang only for the 20-uid range | 21 fetch calls: `[1..20],[1],...,[20]`; 20 texts; no `'failed'` | I8, I9 |
| C4 | stops after six failed reads | hang always | fetch ranges `[1..20],[1],[1],[2],[2],[3]`; map equals `{1:'failed', 2:'failed'}`; `has(3)` false; close 6; logout 0 | I10 |
| C5 | starts no read after the time budget | hang for `[1..20]`; single reads succeed after 15 000 ms | 8 fetch calls; keys `[1..7]`, all texts; `has(8)` false | I10 |
| C6 | returns what it has when the mailbox cannot be opened again | `connectError` on call 2 | resolves; keys `[1..20]`; 1 fetch call | I5, I8 |
| C7 | returns an empty map when the first connection fails | `connectError` on call 1 | resolves; size 0 | I5, I8 |
| C8 | maps a uid the server no longer returns to unreadable | uids 1,2,3; server returns 1 and 3 | `get(2) === 'unreadable'`; 1 fetch call; close 0 | I11 |
| C9 | isolates a FETCH the server refuses | uids 1,2,3; `fetchError` when the range includes 2 | fetch ranges `[1,2,3],[1],[2],[2],[3]`; `get(2) === 'failed'`; texts 1 and 3; close 3; logout 2 | I8, I9 |

### `tests/unit/mailWatch.test.ts`

Every existing `getMailCursor` expectation gains `stalledRuns: 0`; the seeded cursor in the UIDVALIDITY test gains `stalledRuns: 0`. "fails the attempt ... breaks off at the first chunk" stays as is (empty map, cursor null, status failed). New tests use mailbox IT (reader 7001, topic 12), ticks at 06:10Z, 06:15Z and 06:20Z:

| # | Name | Fakes | Expected | Inv. |
|---|---|---|---|---|
| W1 | passes a message whose body read always fails and summarises the mail behind it in the same run (K2) | list `{5n, 12n, [10,11,12]}`; bodies 10:failed, 11:T, 12:T; model `'Two bookings.'` | both sends equal `'Mail IT: 3 new, 1 could not be read\nTwo bookings.'`; cursor `{5n,12n,0}`; claim finished; 1 model request; log has `"skipped":1` and `"covered":3` | I3a, I13 |
| W2 | a message that blocks the front fails two attempts and is passed on the third (K2) | list `{5n, 10n, [10]}`; bodies 10:failed | tick 1: no send, cursor `{5n,9n,1}`, claim failed, log has `"event":"mail_watch_stalled"` and `"stalledRuns":1`, no `'Hall booking'`. Tick 2: cursor `{5n,9n,2}`, `listSinceCalls[1]` equals `{kind:'cursor', uidValidity:5n, lastUid:9n}`. Tick 3: sends to `[7001, undefined]` and `[GROUP, 12]`, each `'Mail IT: 1 new, 1 could not be read'`; cursor `{5n,10n,0}`; claim finished; `model.requests` equals `[]` | I3b, I4, I13 |
| W3 | the stall count survives the slot | as W2; ticks at 06:10Z, 17:10Z, 17:15Z | cursors `{5n,9n,1}`, `{5n,9n,2}`, `{5n,10n,0}`; `@07:IT` failed, `@18:IT` finished; 2 sends | I4 |
| W4 | a read that never reached the first message is not a stall | bodies: empty map twice, then 10:failed | ticks 1 and 2: cursor null, claim failed; tick 3: cursor `{5n,9n,1}`; no send | I5 |
| W5 | an advance clears the stall count | seed `{5n,9n,2}`; default fake; model `'Amina booked the hall.'` | cursor `{5n,10n,0}`; text `'Mail IT: 1 new\nAmina booked the hall.'` | I6 |
| W6 | counts a message deleted between list and fetch | list `{5n, 11n, [10,11]}`; bodies 10:unreadable, 11:T; model `'One booking.'` | `'Mail IT: 2 new, 1 could not be read\nOne booking.'`; cursor `{5n,11n,0}`; log has `"unreadable":1` | I11 |
| W7 | a failed cursor write after delivery repeats the summary and skips nothing | `setMailCursor` rejects once | tick 1: 2 sends, cursor null, claim failed; tick 2: 4 sends, cursor `{5n,10n,0}`, claim finished | I12 |
| W8 | a run cut off by a restart runs again from the stored cursor | `claimJobRun('mail:2026-11-08@07:IT')` first | tick returns false; after `releaseInterruptedJobRuns()` tick returns true; cursor `{5n,10n,0}`; 2 sends | I12 |

### Others

- `tests/unit/mailSummary.test.ts`: the three literal strings of section 5.
- `tests/db/store.test.ts`: round-trip `{ uidValidity: 9_007_199_254_740_993n, lastUid: 12_345n, stalledRuns: 2 }`, then overwrite with `stalledRuns: 0` and read it back.
- `tests/unit/mailReadOnly.test.ts`: add `src/mail/cursor.ts` to the file list.
- `tests/helpers/fakeMail.ts`: the fallback maps `(await this.fetchText(uid)) ?? 'unreadable'`; types become `Map<number, MailBody>`.

Gates: `npx prisma generate`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run test:db`.

## 7. Files

| File | Change |
|---|---|
| `prisma/schema.prisma`, `prisma/migrations/20261206140000_mail/migration.sql` | `stalledRuns` / `stalled_runs` |
| `src/mail/types.ts` | `MailBody`, `MailWatchState`, `fetchTexts` signature and doc |
| `src/mail/cursor.ts` (new) | `MAIL_STALL_LIMIT`, `MailRunPlan`, `decideMailRun` |
| `src/mail/client.ts` | three constants, `readBodies`, new `fetchTexts`, `drop()`, hard close in `read()` on failure |
| `src/mail/watch.ts` | section 2 flow, log fields |
| `src/mail/summarise.ts` | `summaryMessage` signature |
| `src/store/types.ts`, `src/store/prismaStore.ts`, `tests/helpers/memoryStore.ts`, `tests/helpers/fakeMail.ts` | new types |
| `docs/SPEC.md` | `MailCursor` line gains the stall counter; replace the passage from "Bodies are read on one connection" through "the same hour retries." with the rules of sections 1, 4 and 5 |
| Tests | section 6 |

Delete:

- `watch.ts`: the `attempted` / `readTo` / `unreadable` block, the two early `setMailCursor(cursor)` branches, and the `texts.length === 0` return in `summaryFor`.
- `client.ts`: the shared-connection chunk loop with `break`.
- `imapClient.test.ts`: the "stops at the first chunk that times out" test.

## Rejected

- **Witness rule alone, no schema:** a poison message with no readable mail after it fails every slot forever, and a run of poison longer than the caps blocks permanently.
- **Stall counter alone:** every poison message delays the mail behind it by a slot and two failed attempts.
- **Skip on the first isolated failure:** a short stall becomes skipped mail; it trades K2 for loss.
- **Per-uid strike table or a set of pending uids:** a second cursor concept; the prefix plus one counter already bounds progress.
- **One shared connection with reconnect after a failure:** it needs "is this connection clean" state, the source of the round-three rule.
- **Bisecting a failed chunk:** fewer reads, more logic; 20 single reads are bounded by the caps.
- **Failing the claim after a partial advance so the hour continues:** it changes the reviewed claim state machine. "The rest waits for the next slot" stays.

## Known limits

- **Sustained stall:** if every body read stalls across three consecutive attempts, the third passes at most 2 messages unread, shown as "2 could not be read". This is the price of the unconditional bound; `MAIL_STALL_LIMIT` is the dial.
- **Login burst:** a failing chunk opens up to about 22 connections in a row. If the host throttles logins, the read ends early and keeps its progress (I8).
- **Duplicate summary:** delivery and the cursor write are not atomic, so a crash between them repeats one summary (existing behaviour, W7).
- **Parser hang:** a parse that blocks the event loop is not bounded by any deadline; out of scope.
- **No parse-failure test:** the unparseable branch is unchanged and stays untested, since mailparser accepts arbitrary bytes.