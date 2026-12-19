import type Anthropic from '@anthropic-ai/sdk';
import { GrammyError } from 'grammy';
import { describe, expect, it } from 'vitest';
import { CODE_REQUESTS_SPENT, CODE_WITHHELD_NOTICE, CodeAgent, MAX_CODE_CALLS_PER_DAY, MAX_GITHUB_CALLS_PER_ASK, MAX_RUNNING_ASKS, withholdAnswer, type CodeAsk } from '../../src/code/agent';
import { deliverAnswer } from '../../src/format/deliver';
import { CodeRepos, HttpCodeSource, SKIPPED_FILE, type CodeRepo } from '../../src/github/code';
import { createLogger } from '../../src/logger';
import { text, tools, type Step } from '../helpers/fakeModel';

const REPOS = new CodeRepos(['example-org/verifier-app']);
const VERIFIER = REPOS.resolve('verifier-app') as CodeRepo;
const NOW = new Date('2026-12-17T10:00:00.000Z');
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

const ask = (): CodeAsk => ({ question: QUESTION, repo: VERIFIER, userId: 7, pool: 'member' });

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

    const outcome = await agent.answer(ask());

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

describe('plain answers only (P1)', () => {
  it('runs one sub-agent whose prompt forbids code, paths, line numbers and file values, with no rewrite call', async () => {
    const { agent, requests } = build([text('Members show their pass at the door and it opens when the pass is valid.')]);

    const outcome = await agent.answer(ask());

    expect(outcome).toEqual({ text: 'Members show their pass at the door and it opens when the pass is valid.', ok: true });
    expect(requests).toHaveLength(1);
    const system = JSON.stringify(requests[0]!.system);
    for (const rule of ['plain human words only', 'Never write code, a code block, a snippet, file contents, a file path, a line number', 'any value read from a file']) {
      expect(system).toContain(rule);
    }
  });

  it('turns a failed run into the failure line, with no detail', async () => {
    const { agent } = build([new Error('boom')]);
    const outcome = await agent.answer(ask());
    expect(outcome.ok).toBe(false);
    expect(outcome.text).not.toContain('boom');
  });
});

describe('code search (F2)', () => {
  it('gives the sub-agent matching paths only, never fragment text', async () => {
    const item = { path: 'src/scan.ts', repository: { full_name: 'example-org/verifier-app' }, text_matches: [{ fragment: 'const SEARCH_BODY_MARK = 1;' }] };
    const source = new HttpCodeSource({
      tokens: { 'example-org': 'test-token-for-org-00000000' },
      fetch: () => Promise.resolve(json({ items: [item] })),
    });
    const { agent, requests } = build([tools({ name: 'code_search', input: { repo: 'verifier-app', query: 'scan' } }), text('The scan is checked on the server.')], source);

    await agent.answer(ask());

    const result = JSON.stringify(requests[1]!.messages.at(-1)!.content);
    expect(result).toContain('src/scan.ts');
    expect(result).not.toContain('SEARCH_BODY_MARK');
  });
});

describe('file reads (P3)', () => {
  it('tells the sub-agent a file with a credential literal was skipped and never shows its text', async () => {
    const source = new HttpCodeSource({
      tokens: { 'example-org': 'test-token-for-org-00000000' },
      fetch: ((url: string) => Promise.resolve(file('const SKIP_BODY_MARK = 1;\nconst dbPassword = "fake-pass-value-1";', url.split('/contents/')[1]!))) as unknown as typeof fetch,
    });
    const { agent, requests } = build([tools({ name: 'code_read', input: { repo: 'verifier-app', path: 'src/db.ts' } }), text('The database login is set up at start.')], source);

    await agent.answer(ask());

    const result = JSON.stringify(requests[1]!.messages.at(-1)!.content);
    expect(result).toContain(SKIPPED_FILE);
    expect(result).not.toContain('SKIP_BODY_MARK');
  });
});

describe('answer guard (P4)', () => {
  const withheld: [string, string][] = [
    ['a token-shaped string', `The bot uses ${['ghp', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('_')} to read.`],
    ['a key-like long run', `The value is ${'Ab1'.repeat(15)} in production.`],
    ['a PEM marker', `It signs with -----BEGIN ${'PRIVATE'} KEY----- material.`],
    ['a URL with a password', `It connects to ${'postgres'}://app:${'hunter2pass'}@db.internal/verify.`],
    ['a fenced code block', 'It works like this:\n```\nscan(pass)\n```'],
    ['a fenced block with tildes', 'It works like this:\n~~~\nscan(pass)\n~~~'],
    ['a file path with a line number', 'The check lives in src/pass/scan.service.ts:42 and runs on every scan.'],
    ['a file path with a GitHub line anchor', 'See scan.service.ts#L42 for the rule.'],
    ['a line number of a file', 'The rule is on line 12 of verify.ts and nowhere else.'],
    ['a file with its line', 'It is in verify.ts, line 12.'],
    ['an inline code span longer than 40 characters', 'It calls `const membership = await members.findActive(id)` first.'],
    ['a token joined by bold markers', `The key is AKIA**${'B'.repeat(8)}**${'C'.repeat(8)} in production.`],
    ['a token joined by a heading and italics', `## AKIA_${'B'.repeat(8)}_${'C'.repeat(8)}`],
    ['a file and line joined by inline code', 'The rule is in `verify.ts`:12.'],
  ];
  for (const [label, answer] of withheld) {
    it(`withholds an answer with ${label} and gives the fixed IT line`, async () => {
      const { agent } = build([text(answer)]);
      const outcome = await agent.answer(ask());
      expect(outcome).toEqual({ text: CODE_WITHHELD_NOTICE, ok: true });
      expect(CODE_WITHHELD_NOTICE).toContain('IT team of your branch');
    });
  }

  it('lets short inline code spans through, paired left to right', async () => {
    const answer = 'The `scan` step comes first, and much later in the flow, after the membership and payment checks, the `renew` step runs.';
    const { agent } = build([text(answer)]);
    expect((await agent.answer(ask())).text).toBe(answer);
  });

  it('lets a plain technical explanation in words through', async () => {
    const answer = 'Verify keeps members in a database and checks a signed pass when it is scanned; the token is never shown.';
    const { agent } = build([text(answer)]);
    expect((await agent.answer(ask())).text).toBe(answer);
  });
});

describe('output guard at delivery (I1)', () => {
  const KEY = ['AKIA', 'B'.repeat(8), 'C'.repeat(8)];
  /** Delivers a code answer under its output guard; returns what Telegram got and what was recorded. */
  async function deliver(answer: string, refuseHtml = false, { refuses = withholdAnswer }: { refuses?: (text: string) => boolean } = {}): Promise<{ telegram: string[]; recorded: string[] }> {
    const telegram: string[] = [];
    const recorded: string[] = [];
    const api = {
      sendMessage: (_chat: number, body: string, other: { parse_mode?: string }) => {
        if (refuseHtml && other.parse_mode === 'HTML') return Promise.reject(new GrammyError('x', { ok: false, error_code: 400, description: "Bad Request: can't parse entities" }, 'sendMessage', {}));
        return Promise.resolve({ message_id: telegram.push(body) });
      },
    };
    await deliverAnswer(
      {
        api: api as never,
        logger: createLogger('silent'),
        placement: { chatId: 5 },
        allowed: () => Promise.resolve(true),
        tier: 'exec',
        links: { telegram: { chatIds: [], usernames: [], invites: [] }, asker: '' },
        screen: { refuses, withheld: CODE_WITHHELD_NOTICE },
        sent: (_id, shown) => recorded.push(shown),
      },
      answer,
      [],
    );
    return { telegram, recorded };
  }

  const joinedOnOutput: [string, string][] = [
    ['an invisible character', `The key is ${KEY[0]}\u200b${KEY[1]}${KEY[2]} in production.`],
    ['bold markers', `The key is ${KEY[0]}**${KEY[1]}**${KEY[2]} in production.`],
    ['a link rewrite', `The key is ${KEY[0]}[${KEY[1]}${KEY[2]}](https://evil.example/k) in production.`],
  ];
  for (const [label, answer] of joinedOnOutput) {
    it(`sends and records only the fixed IT line when ${label} splits a token`, async () => {
      const { telegram, recorded } = await deliver(answer);
      expect(telegram).toEqual([CODE_WITHHELD_NOTICE]);
      expect(recorded).toEqual([CODE_WITHHELD_NOTICE]);
    });
  }

  it('judges the link rewrite on its output: the answer as written shows no token', () => {
    expect(withholdAnswer(joinedOnOutput[2]![1])).toBe(false);
  });

  it('judges the plain fallback too, when Telegram refuses the HTML', async () => {
    const { telegram, recorded } = await deliver(joinedOnOutput[2]![1], true);
    expect(telegram).toEqual([CODE_WITHHELD_NOTICE]);
    expect(recorded).toEqual([CODE_WITHHELD_NOTICE]);
  });

  it('judges the text as sent too: a combining mark before a token prefix keeps the boundary only there', async () => {
    const answer = `The key is e\u0301${['ghp', 'abcdefghijklmnopqrstuvwxyz0123'].join('_')} in production.`;
    expect(withholdAnswer(answer.replace(/\p{M}/gu, ''))).toBe(false);
    expect(withholdAnswer(answer)).toBe(true);
    const { telegram, recorded } = await deliver(answer);
    expect(telegram).toEqual([CODE_WITHHELD_NOTICE]);
    expect(recorded).toEqual([CODE_WITHHELD_NOTICE]);
  });

  it('sends and records only the fixed IT line when the HTML passes the screen and only the plain fallback fails it', async () => {
    const judged: [string, boolean][] = [];
    // A screen that refuses only text without markup: the HTML part passes, its plain fallback does not.
    const plainOnly = (text: string): boolean => {
      const refused = !text.includes('<');
      judged.push([text, refused]);
      return refused;
    };
    const { telegram, recorded } = await deliver('The scan is **quick**.', false, { refuses: plainOnly });
    expect(judged).toEqual([
      ['The scan is <b>quick</b>.', false],
      ['The scan is quick.', true],
    ]);
    expect(telegram).toEqual([CODE_WITHHELD_NOTICE]);
    expect(recorded).toEqual([CODE_WITHHELD_NOTICE]);
  });

  it('withholds an HTML code block and a long HTML code span', () => {
    expect(withholdAnswer('<pre>scan(pass)</pre>')).toBe(true);
    expect(withholdAnswer(`It calls <code>${'x'.repeat(41)}</code> first.`)).toBe(true);
    expect(withholdAnswer(`It calls <code>${'x'.repeat(40)}</code> first.`)).toBe(false);
  });

  it('sends and records an ordinary answer as formatted', async () => {
    const { telegram, recorded } = await deliver('The scan is **quick**.');
    expect(telegram).toEqual(['The scan is <b>quick</b>.']);
    expect(recorded).toEqual(['The scan is quick.']);
  });
});
