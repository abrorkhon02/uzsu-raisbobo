import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { CODE_REQUESTS_SPENT, CodeAgent, MAX_CODE_CALLS_PER_DAY, MAX_GITHUB_CALLS_PER_ASK, MAX_PLAIN_CHARS, MAX_RUNNING_ASKS, type CodeAsk } from '../../src/code/agent';
import { PLAIN_FALLBACK } from '../../src/code/mode';
import { CodeRepos, HttpCodeSource, type CodeRepo } from '../../src/github/code';
import { createLogger } from '../../src/logger';
import { message, text, tools, type Step } from '../helpers/fakeModel';

const REPOS = new CodeRepos(['example-org/verifier-app']);
const VERIFIER = REPOS.resolve('verifier-app') as CodeRepo;
const NOW = new Date('2026-12-17T10:00:00.000Z');
const DRAFT_MARK = 'DRAFT_BODY_MARKER_5512';
const QUESTION = 'How does the door check work?';

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const file = (body: string, path: string): Response => json({ type: 'file', path, encoding: 'base64', content: Buffer.from(body).toString('base64') });

/** An agent whose model is a list of steps; every request is kept. */
function build(steps: Step[], source?: HttpCodeSource): { agent: CodeAgent; requests: Anthropic.MessageCreateParamsNonStreaming[] } {
  const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const queue = [...steps];
  const agent = new CodeAgent({
    repos: REPOS,
    source: source ?? ({} as never),
    call: (request) => {
      requests.push(structuredClone(request));
      const step = queue.shift();
      if (step === undefined) return Promise.reject(new Error('no step left'));
      if (step instanceof Error) return Promise.reject(step);
      return Promise.resolve(typeof step === 'function' ? step(request) : step);
    },
    model: 'test-model',
    clock: () => NOW,
    logger: createLogger('silent'),
  });
  return { agent, requests };
}

const ask = (mode: CodeAsk['mode']): CodeAsk => ({ question: QUESTION, repo: VERIFIER, mode, userId: 7, pool: 'member' });

describe('request caps (I8)', () => {
  it('makes at most 24 GitHub calls in one ask and gives the rest the limit result', async () => {
    let fetches = 0;
    const source = new HttpCodeSource({
      tokens: { 'example-org': 'test-token-for-org-00000000' },
      fetch: ((url: string) => {
        fetches += 1;
        return Promise.resolve(file('export const a = 1;', url.split('/contents/')[1]!));
      }) as unknown as typeof fetch,
    });
    const reads = Array.from({ length: 30 }, (_, index) => ({ name: 'code_read', input: { repo: 'verifier-app', path: `src/file${index}.ts` } }));
    const { agent, requests } = build([tools(...reads), text('Draft answer.')], source);

    const outcome = await agent.answer(ask('technical'));

    expect(outcome).toEqual({ text: 'Draft answer.', ok: true });
    expect(MAX_GITHUB_CALLS_PER_ASK).toBe(24);
    expect(fetches).toBe(24);
    const results = (requests[1]!.messages.at(-1)!.content as Anthropic.ToolResultBlockParam[]).map((block) => block.content);
    expect(results).toHaveLength(30);
    expect(results.slice(0, 24).every((content) => content !== CODE_REQUESTS_SPENT)).toBe(true);
    expect(results.slice(24)).toEqual(Array(6).fill(CODE_REQUESTS_SPENT));
  });

  it('allows one running ask per person and two in all, and frees a slot once', () => {
    const { agent } = build([]);
    const first = agent.begin(1);
    expect(first).not.toBeNull();
    expect(agent.begin(1)).toBeNull();
    const second = agent.begin(2);
    expect(second).not.toBeNull();
    expect(MAX_RUNNING_ASKS).toBe(2);
    expect(agent.begin(3)).toBeNull();
    first!();
    first!();
    expect(agent.begin(1)).not.toBeNull();
    expect(agent.begin(3)).toBeNull();
    second!();
    expect(agent.begin(3)).not.toBeNull();
  });

  it('does not use the daily quota when a slot is refused', () => {
    const { agent } = build([]);
    const release = agent.begin(1)!;
    for (let attempt = 0; attempt < 50; attempt += 1) expect(agent.begin(1)).toBeNull();
    release();
    for (let index = 0; index < MAX_CODE_CALLS_PER_DAY; index += 1) expect(agent.take(1)).toBe(true);
    expect(agent.take(1)).toBe(false);
  });
});

describe('plain rewrite (I4)', () => {
  const investigation = (): Step[] => [text(`${DRAFT_MARK} The door check reads src/pass/scan.ts and compares the member list.`)];

  it('sends the rewrite call no tools and only the question and the draft, and uses its output', async () => {
    const { agent, requests } = build([...investigation(), text('Members show their pass at the door and it opens when the pass is valid.')]);

    const outcome = await agent.answer(ask('plain'));

    expect(outcome).toEqual({ text: 'Members show their pass at the door and it opens when the pass is valid.', ok: true });
    expect(requests).toHaveLength(2);
    const rewrite = requests[1]!;
    expect(rewrite.tools).toBeUndefined();
    expect(JSON.stringify(rewrite.system)).toContain('NEEDS_IT');
    const user = JSON.stringify(rewrite.messages);
    expect(rewrite.messages).toHaveLength(1);
    expect(user).toContain(QUESTION);
    expect(user).toContain(DRAFT_MARK);
  });

  it('never returns the investigation draft', async () => {
    const { agent } = build([...investigation(), text('Members show their pass at the door and it opens when the pass is valid.')]);
    const outcome = await agent.answer(ask('plain'));
    expect(outcome.text).not.toContain(DRAFT_MARK);
    expect(outcome.text).not.toContain('scan.ts');
  });

  const fallbacks: [string, Step][] = [
    ['a failed rewrite call', new Error('boom')],
    ['a rewrite cut off at the token limit', message([{ type: 'text', text: 'Members show their pass at the door and', citations: null }], 'max_tokens')],
    ['NEEDS_IT', text('NEEDS_IT')],
    ['an empty rewrite', text('   ')],
    ['a rewrite over 500 characters', text(`${'Members get a pass at the door. '.repeat(20)}`)],
  ];
  for (const [label, step] of fallbacks) {
    it(`gives the fixed plain line for ${label}`, async () => {
      const { agent } = build([...investigation(), step]);
      const outcome = await agent.answer(ask('plain'));
      expect(outcome).toEqual({ text: PLAIN_FALLBACK, ok: true });
    });
  }

  it('accepts a rewrite of exactly 500 characters', async () => {
    const exact = `${'Members get a pass. '.repeat(30)}`.slice(0, MAX_PLAIN_CHARS).trimEnd();
    const { agent } = build([...investigation(), text(exact)]);
    const outcome = await agent.answer(ask('plain'));
    expect(outcome.text).toBe(exact);
  });

  it('masks and sanitizes the rewrite output', async () => {
    const leaked = 'Members get a pass at the door and it is checked in src/pass/scan.ts every time a member shows it.';
    const { agent } = build([...investigation(), text(leaked)]);
    const outcome = await agent.answer(ask('plain'));
    expect(outcome.text).not.toContain('src/pass');
    expect(outcome.text).toContain('Members get a pass at the door');
  });

  it('gives the fixed plain line when the investigation has no text, without a rewrite call', async () => {
    const { agent, requests } = build([text('')]);
    const outcome = await agent.answer(ask('plain'));
    expect(outcome.text).toBe(PLAIN_FALLBACK);
    expect(requests).toHaveLength(1);
  });

  it('keeps the technical answer as the investigation text, with no rewrite call', async () => {
    const { agent, requests } = build([text('The check is in src/pass/scan.ts.')]);
    const outcome = await agent.answer(ask('technical'));
    expect(outcome.text).toBe('The check is in src/pass/scan.ts.');
    expect(requests).toHaveLength(1);
  });

  it('turns a failed investigation into the failure line', async () => {
    const { agent } = build([new Error('boom')]);
    const outcome = await agent.answer(ask('plain'));
    expect(outcome.ok).toBe(false);
    expect(outcome.text).not.toContain('boom');
  });
});
