import { describe, expect, it } from 'vitest';
import { MEMBER_PROMPT, SYSTEM_PROMPT } from '../../src/model/prompt';

describe('inline details in the prompts', () => {
  it('tells both prompts to write requested lists and details out fully', () => {
    for (const prompt of [SYSTEM_PROMPT, MEMBER_PROMPT]) {
      expect(prompt).toContain('When the question asks for a list or for the details themselves (capabilities, an issue, a process), write them out fully');
      expect(prompt).toContain('puts only long details behind a button');
      expect(prompt).toContain('---details---');
    }
  });
});

describe('Linear issue links in the exec prompt', () => {
  it('asks for tool-returned urls and scopes the page-link ban to knowledge pages', () => {
    expect(SYSTEM_PROMPT).toContain('Write every issue identifier as a Markdown link to the url the tool returned for it, for example [UZSP-88](https://linear.app/...), and never build or guess a url yourself.');
    expect(SYSTEM_PROMPT).toContain('Do not paste knowledge page links (Linear issue links are the exception): the pages you read are shown under your summary.');
    expect(MEMBER_PROMPT).toContain('Do not paste page links: the pages you read are shown under your summary.');
  });
});

describe('exec prompt keeps tasks out of unrelated answers', () => {
  it('mentions tasks only when asked', () => {
    expect(SYSTEM_PROMPT).toContain('Bring up tasks, deadlines or the backlog only when the person asks about them');
  });
});
