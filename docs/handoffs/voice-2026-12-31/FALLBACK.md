Grill: not needed, fix round

# Voice, second step: other languages keep working

Work on branch `voice-tinyasr` (pull request 217, stays a draft). `BUILD.md` beside this file holds the first step; its bounds hold here too.

## Why

Voice messages in Arabic and other languages are heard today. TinyASR reads Uzbek, Russian, German and English only, and the language check is limited to these four, so with `SPEECH_ENGINE=tinyasr` an Arabic message would come out as nonsense in one of them. Nobody may lose a language by the switch.

## Points

1. The language check looks at all languages it knows before it is limited to the four. When the likeliest language of the whole list is none of the four, and the four together stay under a share you measure (start with half), the engine reads nothing and answers with "another language". Close relatives of the four that are easily taken for one another (for example Kazakh or Kyrgyz for Uzbek, Ukrainian for Russian) need numbers: a wrong hand-over only costs a little, a wrong reading gives nonsense. Say in the pull request which rule came out and why.
2. Such a recording goes once to ElevenLabs when its key is set, with everything that holds there today: the daily limits, the reservation in the asker's budget before the call, booking after it, keyterms, the refusals. Nothing is reserved or booked for a recording TinyASR reads. One recording is never booked twice and counts once in the daily limits.
3. Without a key, with the budget spent, or when ElevenLabs refuses the key or its credits: an honest line that this language cannot be heard just now, and that typing works. It is not the line for "voice is not available", and it raises the operator's alert only when the key or the credits are the cause.
4. TinyASR failing (files missing, crash, time limit, queue full) also goes to ElevenLabs once when the key is set, by the same path. The operator still gets the one alert of the day.
5. The child process and ffmpeg start with an environment of their own that holds only what they need (`PATH` and the like), never the bot's settings and keys. Test: the child sees none of them.
6. The log line `voice_read` says which engine read it and, for a hand-over, why. No text.
7. SPEC, README, DEPLOY and the privacy page say the same as the code: which recordings stay on our server and which go to ElevenLabs.

## Measure

`scripts/speech-bench.ts` over 20 FLEURS test samples each of Arabic, Turkish, Kazakh, Kyrgyz, Tajik, Ukrainian, French and Spanish, and again the four: how many are handed over, how many of the four are handed over by mistake (must be 0 or explained). Table in the pull request. No recording is committed.

## Bounds

Commit identity `Asiimov <70336619+abrorkhon02@users.noreply.github.com>`. No tool attribution in commits, pull request or comments, no footer, no em dashes, no personal data, invented people in tests. No merge, deploy, server access, repository settings or phone notifications. No sub-agents. Few tests, extend the existing ones; every new test is seen failing once without its rule; literal expectations, no fixed waits.

## Done means

All points hold; `npm run typecheck`, `npm run lint`, `node site/stamp.mjs --check`, `npm test` and `npm run test:db` pass, known failures named with their cause; the branch is pushed and the text of the pull request updated (what changed, the table, checks, what is not verified). Stop then, or when point 1 cannot be done with the engine's interface, and say why.
