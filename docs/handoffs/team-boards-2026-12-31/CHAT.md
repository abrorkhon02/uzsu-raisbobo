# Stage CHAT, branch `boards-chat`

Rais in chat can do for a member of a team what the board page can do, with the same rights and the same checks.

1. A person of the member tier with a linked Linear account and at least one team gets the Linear tools of `OFFICER_LINEAR_TOOLS` for their own teams, by the same path as an officer (`officerLinear` in `src/tools/runner.ts`, `OfficerScopes`). Without a linked account or without a team the tools are not offered and the request stays as it is today. The rounds and tools a member may use in one answer (`MAX_MEMBER_TOOL_ROUNDS`, `MAX_MEMBER_TOOLS_PER_ROUND`) rise for these people to what an officer has; the money pool of members stays.
2. Whether somebody is offered the tools is decided without a Linear request where it can be (the register's link, the cached teams). A failed read offers nothing and widens nothing.
3. The daily limit of 20 changes falls everywhere: `OFFICER_DAILY_CHANGES`, `officerChangesToday`, `OFFICER_DAILY_LIMIT`, their use in `src/tools/runner.ts`, `src/services/linearWrites.ts`, `src/model/prompt.ts`, `src/model/guide.ts`, tests and `docs/SPEC.md`. Remove what only served it. A change still posts a card and happens on the press of the person who asked, checked again on the press.
4. The prompt and the guide tell a member with teams what an officer is told about Linear, in as few words as today, and what is cached stays cached.
5. In a group nothing gets wider: what a group may be shown is decided by `audienceScope` as today.
6. Deleting tasks, inviting, removing people, `ask_people` and the other officer tools stay with those who have them today.

Tests in `tests/bot/officerLinear.test.ts` or beside it: a member with a team lists its tasks and moves a colleague's task by a card; a member without a link is offered no Linear tool; another team's task is not found, by reference either; membership that ended before the press refuses; the 21st change of a day goes through; in a group the audience rule holds.
Estimate in the last message what a member's question about the board costs beside today's answer (input tokens of the added tools, cached and not).
Owned: `src/tools/`, `src/model/`, `src/services/linearWrites.ts`, `src/linear/officerScope.ts`, `src/assistant.ts`, `src/app.ts`, `src/access*` as far as needed, their tests, the parts of `docs/SPEC.md` on tools and limits. Not `src/web/`, not `src/linear/http.ts`, not `site/`.
Done means the gates are green and the branch is pushed.
