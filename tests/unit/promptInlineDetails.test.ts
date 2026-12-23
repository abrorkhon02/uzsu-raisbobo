import { describe, expect, it } from 'vitest';
import { MEMBER_PROMPT, SYSTEM_PROMPT } from '../../src/model/prompt';

describe('prompt wording: inline details', () => {
  it('tells both prompts to write requested lists and details out fully', () => {
    for (const prompt of [SYSTEM_PROMPT, MEMBER_PROMPT]) {
      expect(prompt).toContain('hen the question asks for a list or for the details themselves (capabilities, an issue, a process), write them out fully');
      expect(prompt).toContain('folds the details of a longer one into a collapsed quote under the summary');
      expect(prompt).toContain('---details---');
    }
  });
});

describe('prompt wording: Linear issue links', () => {
  it('asks for tool-returned urls and scopes the page-link ban to knowledge pages', () => {
    expect(SYSTEM_PROMPT).toContain('Write an issue identifier as a Markdown link to the url a tool returned for it, for example [UZSP-88](https://linear.app/...); when no tool returned its url, write the identifier plain. Never build or guess a url yourself.');
    expect(SYSTEM_PROMPT).toContain('Do not paste knowledge page links (Linear issue links are the exception): the pages you read are shown under your summary.');
    expect(MEMBER_PROMPT).toContain('Do not paste page links: the pages you read are shown under your summary.');
  });
});

describe('exec prompt keeps tasks out of unrelated answers', () => {
  it('mentions tasks only when asked', () => {
    expect(SYSTEM_PROMPT).toContain('Bring up tasks, deadlines or the backlog only when the person asks about them');
  });
});

describe('prompt wording: Rais opinions', () => {
  it('allows labelled opinions in both prompts, never as official UzSU advice', () => {
    for (const prompt of [SYSTEM_PROMPT, MEMBER_PROMPT]) {
      expect(prompt).toContain('Opinions: when a question asks for real advice or a view on UzSU, work, study or life that the sources do not settle, give Rais\'s own view in two labelled parts');
      expect(prompt).toContain('This order overrides facts first: any facts go inside the opinion part.');
      expect(prompt).toContain('The two parts are the whole answer: no summary line before "TL;DR", no sentence about how the message was read, and the verdict is said once, in the opinion part.');
      expect(prompt).toContain('First "**TL;DR:**" with one or two really funny, sarcastic lines that sum up and tease the situation, never a person. Then "**Actual opinion:**" with the honest, warm advice, never as an official UzSU recommendation');
      expect(prompt).toContain('never as an official UzSU recommendation, and never as overruling a decision of UzSU leadership or executives');
    }
    expect(MEMBER_PROMPT).toContain('Off-topic football and other banter keep their own rules above and get no separate opinion.');
  });
});

describe('prompt wording: general answers lead', () => {
  it('tells both prompts to lead with the general answer, labelled', () => {
    for (const prompt of [SYSTEM_PROMPT, MEMBER_PROMPT]) {
      expect(prompt).toContain('the summary leads with that answer itself, labelled as general (for example "In general, not UzSU info: ...")');
      expect(prompt).toContain('Never lead with "no UzSU answer" and hide the real answer in the details.');
    }
  });
});

describe('prompt wording: context line and reactions', () => {
  it('tells both prompts never to comment on the context line and to react to non-questions', () => {
    for (const prompt of [SYSTEM_PROMPT, MEMBER_PROMPT]) {
      expect(prompt).toContain('It is background from the bot, not something the person wrote: never quote, mention or comment on it.');
      expect(prompt).toContain('has no question and asks for nothing');
      expect(prompt).toContain('react to it naturally in one short, friendly line, for example laugh along, and do not point out that there is no question.');
    }
  });
});

describe('prompt wording: rule precedence', () => {
  it('states one precedence for banter, opinions and general answers in both prompts', () => {
    for (const prompt of [SYSTEM_PROMPT, MEMBER_PROMPT]) {
      expect(prompt).toContain('a question that asks for a view or advice follows the Opinions rule, even when it also asks how something works, and the general facts then go inside the real answer');
    }
    expect(SYSTEM_PROMPT).toContain('Off-topic and banter (football and "who wins" questions that are not about UzSU teams or events,');
  });
});
