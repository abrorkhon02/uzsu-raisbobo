Grill: not needed, fix round

# Voice, fix round after the outside review

Work on `voice-tinyasr` (pull request 217, stays a draft). Bounds and finish as in `FALLBACK.md` beside this file. Each fault first shown by a failing assertion in an existing test.

1. `src/speech/faststart.ts`, `tinyasr.ts`: an mp4 with very many nested boxes must not overflow the stack: a small limit of depth, beyond it the file is taken as unreadable. The bytes are prepared before ffmpeg starts, and whatever goes wrong afterwards, ffmpeg is ended: no process stays behind after a failure, a time-out or `stop()`.
2. `src/speech/engine.ts`: every file is checked against the SHA-256 of `files.json` when it is loaded, before anything of it runs; a wrong one counts as missing files. Say in the pull request how long loading takes before and after.
3. `src/speech/tinyasr.ts`, `crashed()`: the broken child is dropped at once, so the next recording starts a new one.
4. Privacy page and README: a recording also goes to ElevenLabs when our server is too busy to read it.
The shape of the fallback stays as it is.

Update the text of the pull request, no footer and no tool names. Done means the points hold, all gates pass (known failures named with their cause) and the branch is pushed. Stop then.
