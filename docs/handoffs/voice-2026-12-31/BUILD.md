Grill: done, section "One real use" below.

# Voice messages are read by TinyASR on our own server

Work branch `voice-tinyasr` from `origin/main`; end in a draft PR. Commit identity `Asiimov <70336619+abrorkhon02@users.noreply.github.com>`. No tool attribution anywhere, no em dashes, objective voice. Read `AGENTS.md` or `CLAUDE.md`, `docs/SPEC.md` (search "A voice message"), `src/model/transcribe.ts`, `src/bot/voice.ts`, `src/main.ts` line 167, `lab/lab.ts`. No sub-agents, no merge, no deploy, no server access, no phone notifications. The repository is public: no names, ids or recordings of real people.

## One real use
Somebody walks to the train and says 20 seconds in Uzbek with Russian and English words into Telegram. Rais answers what was asked, as today. Nobody chooses a language. The recording leaves our server for nobody. If the engine is down, Rais says so plainly instead of asking to send it again.

## Decided
- Engine: https://github.com/dkaraush/tinyasr (Apache-2.0, models and `tinylid` included), pinned to one commit. Use its WebAssembly build (`web/`) in Node, in a child process of its own. The package `tinyasr` on PyPI is not used (unknown publisher, GPL).
- Sound is turned into 16 kHz mono by the `ffmpeg` program of the server (will be installed there), fed through pipes, never through a file.
- Languages: Uzbek (Latin), Russian, German, English. Recognised from the speech itself by `tinylid`, limited to these four; then the model of that language. When it is not sure between two, read with both and keep the better one; describe the rule used.
- ElevenLabs stays in the code as a way back: `SPEECH_ENGINE=tinyasr|elevenlabs`, default `elevenlabs` when unset, so that merging alone changes nothing.

## Musts
1. The server has 2 cores and 1.4 GB of free memory: one recording at a time, others wait in a short queue; the child process ends after some idle minutes; at most about 400 MB; it cannot block the bot. 60 seconds limit as today, killed after it.
2. Voice, audio, round video, video file, in private chat, groups and the app: whatever is accepted today is accepted then (webm and mp4 from the app included).
3. Model files are not committed. `scripts/fetch-speech.ts` downloads the pinned files into a folder outside the release (`SPEECH_DIR`), checks SHA-256 against a list in the repository, and does nothing when they are there. Without them Rais starts normally, voice is answered with the honest line, one error is logged.
4. Cost is 0 in the pools and no budget reservation blocks it; the daily limits for members stay.
5. Text: the letters come out as people write them, the Uzbek model writes the new alphabet, `ö ğ ş ç`, which becomes `oʻ gʻ sh ch` in the form used elsewhere in the repository (capitals too, only in Uzbek text, never in German); numbers and punctuation stay.
6. Honest refusal: when the engine or its credits are gone (ElevenLabs 401, 402, 429; missing models; crash) the line says that voice is not available right now and to type it, in every language the copy has. "Send it again" stays only where that can help. The owner gets one message a day at most about it, through the way other operating alerts go.
7. Nothing of a recording or its text is stored or logged; same log events as today plus engine, language and duration of the work.
8. The private data text, `docs/SPEC.md`, `docs/DEPLOY.md`, `.env.example` name the new way.

## Seen in a first trial (9 short recordings, one speaker, native build)
Each recording was read almost word for word by the model of its own language. The models of the other languages mostly gave an empty text, which helps the choice, but not always: the Uzbek model wrote German speech down as English nonsense and Russian speech correctly in Latin letters, and read English correctly. So the choice of language decides the quality. The Uzbek model knows `en`, `uz-Latn`, `uz-Latin-Russian`, `uz-Cyrl`; for Uzbek with Russian words compare `uz-Latn` with `uz-Latin-Russian`. The answer must not switch to Cyrillic for Uzbek speech.

## Measure before wiring
Put a small bench `scripts/speech-bench.ts <files...>` beside it: per file language found, text, seconds, memory. Try it on free speech samples of the four languages (FLEURS test split, CC BY 4.0, not committed), 20 per language: word errors, share of right language, time and memory with 2 threads or fewer. Numbers go into the PR text as a table. If the WebAssembly build cannot run in Node or Uzbek is worse than 20 percent word errors, stop and report instead of building around it.

## Tests
Extend the existing voice tests; new ones only for a rule nothing covers. Real child process with a fake engine for: limit of one at a time, kill after the time limit, crash, missing models. Each shown failing once. No fixed waits.

Done means: bench table in the PR, Musts 1 to 8 each named with its test or measurement, `npm run typecheck`, `npm run lint`, both test suites green (Postgres locally with locale en_US.UTF-8), draft PR open. Stop when that holds.
