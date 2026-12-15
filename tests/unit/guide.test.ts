import { describe, expect, it } from 'vitest';
import { GUIDE_LINES, guideLines, guideText, offeredToolNames } from '../../src/model/guide';
import { MEMBER_PROMPT, MODEL_JOKES, SYSTEM_PROMPT, memberPreamble, memberSystemBlocks, modelJoke, preamble, systemBlocks } from '../../src/model/prompt';
import { TOOLS, KNOWLEDGE_TOOLS, mailTools } from '../../src/tools/definitions';

const FULL = { notion: true, mail: ['IT'] };

describe('the RaisBobo guide', () => {
  it('has a line for every tool registered for the exec tier', () => {
    const registered = [...TOOLS, ...KNOWLEDGE_TOOLS, ...mailTools(['IT'])].map((tool) => tool.name);
    expect(offeredToolNames('exec', FULL)).toEqual(registered);
    for (const name of registered) expect(GUIDE_LINES, `no guide line for ${name}`).toHaveProperty(name);
    const text = guideText('exec', FULL);
    for (const line of guideLines('exec', FULL)) {
      expect(text).toContain(line.ability);
      expect(text).toContain(line.example);
    }
  });

  it('has a line for every tool registered for the member tier, and none for the exec-only tools', () => {
    const names = offeredToolNames('member', FULL);
    expect(names).toEqual(['search_knowledge', 'get_knowledge_page']);
    const text = guideText('member', FULL);
    for (const line of guideLines('member', FULL)) expect(text).toContain(line.example);
    for (const name of Object.keys(GUIDE_LINES)) {
      if (!names.includes(name)) expect(text).not.toContain(GUIDE_LINES[name as keyof typeof GUIDE_LINES].example);
    }
    expect(text).toMatch(/no access to Linear, mail/);
  });

  it('lists only the tools offered in the configuration', () => {
    expect(guideText('exec', { notion: false, mail: [] })).not.toContain(GUIDE_LINES.search_knowledge.example);
    expect(guideText('exec', { notion: true, mail: [] })).not.toContain(GUIDE_LINES.search_mail.example);
    expect(guideText('exec', FULL)).toContain(GUIDE_LINES.search_mail.example);
  });

  it('explains cards, sources and limits for execs', () => {
    const text = guideText('exec', FULL);
    expect(text).toContain('Do it');
    expect(text).toContain('sources');
    expect(text).toContain('Limits');
  });

  it('is part of the system prompts of both tiers', () => {
    expect(systemBlocks(null, true, true).map((block) => block.text).join('\n')).toContain(guideText('exec', FULL));
    expect(memberSystemBlocks(null, true).map((block) => block.text).join('\n')).toContain(guideText('member', FULL));
    expect(memberSystemBlocks(null, true).map((block) => block.text).join('\n')).not.toContain('Do it');
  });
});

describe('prompt rules: date and model joke', () => {
  it('tells both prompts to say today and never the date', () => {
    for (const prompt of [SYSTEM_PROMPT, MEMBER_PROMPT]) {
      expect(prompt).toContain('say "today", never today\'s date, unless the person asks for a date or a deadline needs one');
      expect(prompt).toContain('never name the real one: build a cryptic joke on the named model');
      expect(prompt).toContain('haha, jk... (am I?)');
    }
  });

  it('picks the joke name from the list with an injected random source', () => {
    expect(MODEL_JOKES).toEqual(['GPT 6.3 Astra', 'GPT 6.2 Sol', 'Claude Fable 5.2', 'Claude Opus 5.5', 'Gemini 4 Carbon', 'Gemini 4 Neon']);
    MODEL_JOKES.forEach((name, index) => {
      expect(modelJoke(() => index / MODEL_JOKES.length)).toBe(`Model joke for this turn: ${name}.`);
    });
    expect(modelJoke(() => 0.999999)).toBe('Model joke for this turn: Gemini 4 Neon.');
    expect(MODEL_JOKES).toContain(/Model joke for this turn: (.*)\./.exec(modelJoke())![1]);
  });

  it('puts the joke line in both preambles', () => {
    expect(preamble('2026-12-15', 'Amina', () => 0.5)).toBe('Today is 2026-12-15 (Europe/Berlin). The person asking is Amina. Model joke for this turn: Claude Opus 5.5.');
    expect(memberPreamble('2026-12-15', () => 0)).toBe('Today is 2026-12-15 (Europe/Berlin). The person asking is a member of UzSU. Model joke for this turn: GPT 6.3 Astra.');
  });
});
