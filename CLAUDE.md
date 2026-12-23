# Repository notes

## Attribution

No tool attribution in commits, PR titles or bodies, issues or comments: no `Co-Authored-By: Claude` trailer and no "Generated with/by Claude Code" footer. `.claude/settings.json` turns both off.

## Tests

A fix extends the test that covers its rule; a new test only when none exists. Keep tests for access, private words, limits, money, nothing running twice and data that must survive. Looks and timings: one test per kind of surface. Never one test per review finding (D-105).
