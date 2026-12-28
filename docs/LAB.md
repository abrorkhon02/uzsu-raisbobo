# Test lab

The lab is the real app with invented people, chats, tasks and pages, for testers. It cannot write to a real person or service, and every start begins with an empty database. A database that holds anything and was not set up by the lab is refused, not emptied.

## Start

Needs Node 22 (22.13 or later) and PostgreSQL with `initdb` and `pg_ctl` on the `PATH` (on Debian and Ubuntu they are in `/usr/lib/postgresql/<version>/bin`). The steps are the same on a Mac and on Linux. In a checkout without `.env`:

```sh
npm ci
export LC_ALL=C
mkdir -p ~/rais-lab
initdb -D ~/rais-lab/pg -U postgres -A trust
pg_ctl -D ~/rais-lab/pg -l ~/rais-lab/pg.log -o "-p 55477 -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" start
cat > ~/rais-lab/settings.json <<'JSON'
{ "databaseUrl": "postgresql://postgres@127.0.0.1:55477/rais_lab", "labPort": 4310, "appPort": 4311, "telegramPort": 4312, "limitUsd": 3 }
JSON
npm run lab -- --scripted --settings ~/rais-lab/settings.json
```

The lab is up when it prints `lab ready: http://127.0.0.1:4310`. Ctrl+C ends it; `pg_ctl -D ~/rais-lab/pg stop` ends the database. `-A trust` lets every account of the machine into this database, so it holds nothing but the lab.

`--scripted` answers with fixed texts, without a key and without cost. A question with the word "long" gets a long answer, shown in part with "Continue in a thread", "task" a card, "ask" a question card (it takes the files of the message along), "fail" an error, everything else one short text. Without `--scripted` the real model answers; its key comes from `ANTHROPIC_API_KEY` in the environment, and `ELEVENLABS_API_KEY` is optional for voice.

On another machine, start it there and forward both ports with the same numbers, because links carry them:

```sh
ssh -N -L 4310:127.0.0.1:4310 -L 4311:127.0.0.1:4311 <host>
```

## Pages

| Address | What it is |
| --- | --- |
| `http://127.0.0.1:4310/` | Everybody, each with a link that opens the app as them |
| `http://127.0.0.1:4310/telegram` | The Telegram side: private chat and groups of a person, with files, voice, forwards and buttons |
| `http://127.0.0.1:4310/cost` | The cost of the day so far, as JSON |

In a group Rais answers when `@rais_lab_bot` is mentioned.

| Role | People |
| --- | --- |
| Exec | `anora` (chairperson), `jahon` (IT), `malika` (UK) |
| Officer | `bahrom`, `sardor` (Germany), `kamola` (UK) |
| Member | `nilufar`, `otabek`, `madina` (Germany), `sevara`, `daler` (UK) |
| Other | `umida` (details missing), `rustam` (a stranger, in no group) |

## Questions

The lab starts with invented questions. `jahon` has one to answer, one answered and still open, and asked three: two of three people answered (with a picture and a PDF), one person not reached, one closed. `bahrom` has answered one, `malika` has one with a long text and a long file name waiting, and `sardorn` has none, which shows the empty list. A card: write `anora` or `jahon` a message with the word "ask".

## What is fake

Telegram, Linear, Notion, GitHub, mail and Google Calendar are stand-ins inside the lab. The app, its database code and its pages are the real ones. The app's pages get a stand-in for Telegram's script, and a link that leaves the lab shows its address instead of opening. Not shown: Telegram's own header and Back button, its native dialogs and how a phone's keyboard behaves.

## What the copy does not run

The scheduled brief, mail watch and alerts, application alerts, ideas digest, memory purge, roster sync, patch notes, page purge and the door.

## Limits

- The lab refuses to start when the environment, `.env` or `prisma/.env` holds a setting of the real bot, or when the database is on another machine or has no word "lab" in its name.
- It connects to its own ports only, and to the model and speech services only when their keys are given. Its servers listen on 127.0.0.1.
- Execs are answered by the strong model and everybody else by the cheap one, as on the real bot.
- `limitUsd` ends model calls before the spend can pass it, 20 at most. It counts per UTC day and settings file: the day's spend is kept next to that file (`<name>.spend.json`), a restart goes on counting, and `--fresh-budget` starts the day anew.
- Speech is not counted in dollars; it is capped at 20 recordings per UTC day and settings file, those of scripted runs included. The count is kept in the same file as the spend, so a restart goes on counting, and `--fresh-budget` starts it anew.
- One lab at a time runs on a database: a second start on it is refused. A start that is refused (another lab, a spend file that cannot be read, a taken port) leaves the data as it was.
- The database is emptied at a start only when it was empty at the first one or carries the mark the lab wrote then (a comment on the database).

## Comparing two versions

The 41 questions of `lab/compare/questions.ts` are asked in the lab of this checkout and of another one, and the two runs are set side by side: the tool called, model calls, group loads, tokens sent, dollars and seconds. One lab runs at a time. An older checkout needs nothing of `lab/compare`.

```sh
git worktree add --detach /tmp/rais-before <commit> && ln -s "$PWD/node_modules" /tmp/rais-before/node_modules
node lab/compare/lab.cjs --calls /tmp/before.calls --checkout /tmp/rais-before --scripted --settings ~/rais-lab/settings.json
# in a second terminal, then Ctrl+C in the first
node lab/compare/ask.cjs --calls /tmp/before.calls --out /tmp/before.json --label before
node lab/compare/lab.cjs --calls /tmp/after.calls --scripted --settings ~/rais-lab/settings.json
node lab/compare/ask.cjs --calls /tmp/after.calls --out /tmp/after.json --label after
node lab/compare/table.cjs /tmp/before.json /tmp/after.json
git worktree remove --force /tmp/rais-before
```

`--lab <address>` names a lab that is not on port 4310. A scripted run only shows that the pipeline works: its model ignores the question apart from a few words, so the tool column says nothing. Without `--scripted` on the lab the real model answers and is paid for: a run stops before it passes `--limit` (3 USD by default and at most), and the lab's own `limitUsd` also applies.

## Driver

`lab/driver.cjs` is for Playwright scripts. Playwright is not a dependency of this repository; the script brings its own.

```js
const { chromium } = require('playwright');
const { attachLab, startLab, fileFrom } = require('<repo>/lab/driver.cjs');

(async () => {
  const lab = await attachLab(); // or startLab({ settings: '<file>', scripted: true })
  const browser = await chromium.launch();
  const app = await lab.open(browser, 'anora', { width: 390, theme: 'dark' });
  await app.attach(fileFrom('offer.pdf', 'application/pdf'));
  const answer = await app.ask('Make a task from this'); // { text, sent, hasFullAnswer }
  await app.picture('task.png');
  await lab.telegram.press('anora', 'Do it');
  await app.cutConnection();
  await app.ask('Are you there?'); // sent: false
  await app.restoreConnection();
  console.log(answer.text, await lab.cost());
  await browser.close();
  await lab.stop(); // ends only a lab that startLab started
})();
```

`app.openFullAnswer()` opens the page of a long answer, `app.back()` presses Telegram's Back button, and `app.page` is the Playwright page. `lab.telegram` has `chats`, `messages`, `say` (with `chat`, `file`, `replyTo`), `reply` and `press`. `lab.open` blocks every request that would leave this machine.
