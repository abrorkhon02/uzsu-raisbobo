import Anthropic from '@anthropic-ai/sdk';
import type { Access } from './access';
import type { MemberLimits } from './accessRegister';
import { berlinDate, berlinMonthStart, type Clock } from './clock';
import { line } from './copy';
import { KeyedLock } from './keyedLock';
import { logError, type Logger } from './logger';
import type { MailAccess } from './mail/access';
import type { ModelClient } from './model/client';
import { costMicroUsd, tokenCounts } from './model/cost';
import { memberPreamble, preamble } from './model/prompt';
import type { MemberRequestOutcome, SpendPool, Store, UsageEntry } from './store/types';
import type { Pick } from './text';
import { isToolName, mailTools, TOOLS } from './tools/definitions';
import type { ExecToolContext, MemberToolContext, ToolContext, ToolRunner } from './tools/runner';

export const MAX_TOOL_ROUNDS = 6;
/** Tool rounds of one member answer: at most three model calls per counted request. */
export const MAX_MEMBER_TOOL_ROUNDS = 2;
export const RATE_LIMIT_PER_HOUR = 30;
export const MAX_MESSAGE_CHARS = 4000;
/** A message longer than this goes to the strong model. */
export const ESCALATION_CHARS = 800;
/** Messages kept per conversation, user and assistant together. */
export const HISTORY_TURNS = 12;
export const HISTORY_IDLE_MS = 30 * 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;
const MAX_TOKENS = { default: 4096, strong: 8192 } as const;

export interface ModelChoice {
  model: string;
  effort: 'low' | 'medium';
  maxTokens: number;
}

interface Conversation {
  turns: Anthropic.MessageParam[];
  lastAt: number;
}

/**
 * Recent turns per (chat, topic, user), in memory only. A conversation
 * silent for 30 minutes is dropped; a restart forgets everything. Only the
 * text of each question and final answer is kept.
 */
export class Conversations {
  private readonly byKey = new Map<string, Conversation>();

  history(key: string, now: number): Anthropic.MessageParam[] {
    const conversation = this.byKey.get(key);
    if (!conversation) return [];
    if (now - conversation.lastAt > HISTORY_IDLE_MS) {
      this.byKey.delete(key);
      return [];
    }
    return [...conversation.turns];
  }

  remember(key: string, question: string, answer: string, now: number): void {
    const turns = [...this.history(key, now), { role: 'user', content: question }, { role: 'assistant', content: answer }] as Anthropic.MessageParam[];
    while (turns.length > HISTORY_TURNS || (turns.length > 0 && turns[0]!.role !== 'user')) turns.shift();
    this.byKey.set(key, { turns, lastAt: now });
  }

  /** Drops every conversation silent for longer than the idle limit. Run by the minute sweep. */
  evictIdle(now: number): number {
    let evicted = 0;
    for (const [key, conversation] of this.byKey) {
      if (now - conversation.lastAt > HISTORY_IDLE_MS) {
        this.byKey.delete(key);
        evicted += 1;
      }
    }
    return evicted;
  }

  get size(): number {
    return this.byKey.size;
  }
}

/** Model calls per user over a rolling hour, in memory. Each call of a tool loop counts. */
export class RateLimiter {
  private readonly byUser = new Map<number, number[]>();

  constructor(private readonly limit = RATE_LIMIT_PER_HOUR) {}

  /** Counts one request and returns true, or returns false when the user is at the limit. */
  take(userId: number, now: number): boolean {
    const recent = (this.byUser.get(userId) ?? []).filter((at) => now - at < HOUR_MS);
    if (recent.length >= this.limit) {
      this.byUser.set(userId, recent);
      return false;
    }
    recent.push(now);
    this.byUser.set(userId, recent);
    return true;
  }
}

export interface AssistantOptions {
  access: Access;
  model: ModelClient;
  tools: ToolRunner;
  store: Store;
  clock: Clock;
  logger: Logger;
  pick: Pick;
  system: Anthropic.TextBlockParam[];
  /** The base tools offered in this configuration; defaults to TOOLS. */
  toolDefinitions?: Anthropic.Tool[];
  /** Present when mail is configured: adds the mail tools for the labels allowed in this chat. */
  mail?: MailAccess;
  defaultModel: string;
  strongModel: string;
  /** The exec pool in USD a month: exec answers, the brief, mail summaries and every other model call. */
  monthlyBudgetUsd: number;
  /** The member pool in USD a month: member answers only. */
  memberMonthlyBudgetUsd: number;
  /** The limits of the member tier from the register; null or absent means the tier is off. */
  members?: MemberLimits | null;
  /** The system blocks of the member tier; required for the tier to answer. */
  memberSystem?: Anthropic.TextBlockParam[];
  /** The tools offered to a member: the knowledge tools, or none. */
  memberTools?: Anthropic.Tool[];
}

export interface Question {
  /** Conversation key: chat, topic and user. */
  key: string;
  text: string;
  /** The message started with /deep. */
  deep: boolean;
  context: ExecToolContext;
  /** Shows the typing indicator; failures are ignored by the caller. */
  typing: () => Promise<void>;
}

/** A question of the member tier: no /deep, no person, its own history. */
export interface MemberQuestion {
  /** Conversation key: chat, topic and user. The member history keeps it under the prefix `member:`. */
  key: string;
  text: string;
  context: MemberToolContext;
  /** Shows the typing indicator; failures are ignored by the caller. */
  typing: () => Promise<void>;
}

/** One run of the model loop, as answer() and answerMember() set it up. */
interface Turn {
  /** History key, already prefixed for the member tier. */
  key: string;
  text: string;
  /** The user-side preamble sent before the question. */
  preamble: string;
  userId: number;
  /** The spend pool this turn draws from and is recorded against. */
  pool: SpendPool;
  choice: ModelChoice;
  system: Anthropic.TextBlockParam[];
  /** Offered tools; an empty list sends none. */
  tools: Anthropic.Tool[];
  maxRounds: number;
  context: ToolContext;
  /** The access rule of this tier, checked again before every model call and every tool dispatch. */
  stillServed: () => Promise<boolean>;
  typing: () => Promise<void>;
}

/**
 * One question in, one answer out: budget and rate checks, model choice,
 * and the manual tool loop with at most six tool rounds (two for a member).
 */
export class Assistant {
  private readonly conversations = new Conversations();
  private readonly limiter = new RateLimiter();
  private readonly budgetMicroUsd: Record<SpendPool, number>;
  /** Usage the store did not take yet; no model call is made until it is written. */
  private readonly unrecorded: UsageEntry[] = [];
  /** Answers run concurrently; one flush at a time keeps every entry written exactly once. */
  private readonly flushLock = new KeyedLock();

  constructor(private readonly options: AssistantOptions) {
    this.budgetMicroUsd = {
      exec: Math.round(options.monthlyBudgetUsd * 1_000_000),
      member: Math.round(options.memberMonthlyBudgetUsd * 1_000_000),
    };
  }

  /** Drops idle conversations; returns how many. */
  evictIdle(): number {
    return this.conversations.evictIdle(this.options.clock().getTime());
  }

  /** Conversations held in memory. */
  get conversationCount(): number {
    return this.conversations.size;
  }

  chooseModel(text: string, deep: boolean): ModelChoice {
    return deep || text.length > ESCALATION_CHARS
      ? { model: this.options.strongModel, effort: 'medium', maxTokens: MAX_TOKENS.strong }
      : { model: this.options.defaultModel, effort: 'low', maxTokens: MAX_TOKENS.default };
  }

  /**
   * The text to send back to an exec: the model's answer or one fixed line.
   * Null when the asker lost access while the answer was being made: nothing
   * is sent then.
   */
  async answer(question: Question): Promise<string | null> {
    if (question.text.length > MAX_MESSAGE_CHARS) return this.fixed('tooLong');
    const asker = question.context.asker;
    const userId = asker.telegramId;
    // The tool list is chosen per asker and chat: the mail tools exist only
    // when the access rule returns a mailbox here, which is never a group.
    const mailboxes = this.options.mail ? await this.options.mail.mailboxesFor(userId, question.context.chat) : [];
    const base = this.options.toolDefinitions ?? TOOLS;
    const tools = mailboxes.length === 0 ? base : [...base, ...mailTools(mailboxes.map((mailbox) => mailbox.label))];
    return this.converse({
      key: question.key,
      text: question.text,
      preamble: preamble(berlinDate(this.options.clock()), asker.name),
      userId,
      pool: 'exec',
      choice: this.chooseModel(question.text, question.deep),
      system: this.options.system,
      tools,
      maxRounds: MAX_TOOL_ROUNDS,
      context: question.context,
      stillServed: async () => (await this.options.access.allowedPerson(userId)) !== null,
      typing: question.typing,
    });
  }

  /**
   * The text to send back to a member, or null for nothing at all. The daily
   * cap is taken before any model call: within it the member gets one short
   * answer from the default model with the knowledge tools only; the first
   * request over it gets one fixed line, every later one that day silence. A
   * store failure also means silence, so an outage never opens the cap.
   */
  async answerMember(question: MemberQuestion): Promise<string | null> {
    const { members, memberSystem, logger } = this.options;
    if (!members || !memberSystem) return null;
    if (question.text.length > MAX_MESSAGE_CHARS) return this.fixed('tooLong');
    const userId = question.context.askerId;
    const today = berlinDate(this.options.clock());
    let outcome: MemberRequestOutcome;
    try {
      outcome = await this.options.store.takeMemberRequest(userId, today, members.dailyRequests);
    } catch (error) {
      logError(logger, error, 'member_cap_failed');
      return null;
    }
    if (outcome === 'silent') return null;
    if (outcome === 'capped') {
      logger.info({ event: 'member_capped' }, 'member daily cap reached');
      return this.fixed('memberCapped');
    }
    return this.converse({
      key: `member:${question.key}`,
      text: question.text,
      preamble: memberPreamble(today),
      userId,
      pool: 'member',
      choice: { model: this.options.defaultModel, effort: 'low', maxTokens: members.maxAnswerTokens },
      system: memberSystem,
      tools: this.options.memberTools ?? [],
      maxRounds: MAX_MEMBER_TOOL_ROUNDS,
      context: question.context,
      stillServed: async () => (await this.options.access.tier(userId)).kind !== 'none',
      typing: question.typing,
    });
  }

  private fixed(name: Parameters<typeof line>[0]): string {
    return line(name, this.options.pick);
  }

  /** The model loop shared by both tiers; the turn sets the limits, the prompt, the tools and the access rule. */
  private async converse(turn: Turn): Promise<string | null> {
    const { clock, logger } = this.options;
    const history = this.conversations.history(turn.key, clock().getTime());
    const messages: Anthropic.MessageParam[] = [
      ...history,
      {
        role: 'user',
        content: [
          { type: 'text', text: turn.preamble },
          { type: 'text', text: turn.text },
        ],
      },
    ];

    // Cards posted while answering are noted in the stored answer, so a
    // later "yes" in text is not taken as a request for a second card.
    const proposals: string[] = [];
    const finish = (reply: string, fromModel: boolean): string => {
      if (fromModel || proposals.length > 0) {
        const notes = proposals.map((p) => `[card proposed: ${p}]`);
        this.conversations.remember(turn.key, turn.text, [reply, ...notes].join('\n'), clock().getTime());
      }
      return reply;
    };

    let rounds = 0;
    for (;;) {
      if (!(await turn.stillServed())) {
        logger.info({ event: 'access_lost' }, 'access lost while answering');
        return null;
      }
      // Usage that could not be stored blocks further calls until it is written.
      if (!(await this.flushUnrecorded())) return finish(this.fixed('failed'), false);
      if (await this.overBudget(turn.pool)) return finish(this.fixed(turn.pool === 'member' ? 'memberBudgetReached' : 'budgetReached'), false);
      // Every model call counts against the hourly limit, tool rounds included.
      if (!this.limiter.take(turn.userId, clock().getTime())) {
        logger.info({ event: 'rate_limited' }, 'rate limited');
        return finish(this.fixed('rateLimited'), false);
      }
      await turn.typing();
      let response: Anthropic.Message;
      try {
        response = await this.options.model.createMessage({
          model: turn.choice.model,
          max_tokens: turn.choice.maxTokens,
          system: turn.system,
          ...(turn.tools.length > 0 ? { tools: turn.tools } : {}),
          messages,
          output_config: { effort: turn.choice.effort },
        });
      } catch (error) {
        logError(logger, error, 'model_call_failed');
        return finish(this.fixed(isBusyError(error) ? 'busy' : 'failed'), false);
      }
      if (!(await this.recordUsage(turn.pool, turn.userId, turn.choice.model, response.usage))) return finish(this.fixed('failed'), false);

      switch (response.stop_reason) {
        case 'refusal':
          logger.info({ event: 'model_refused' }, 'model refused');
          return finish(this.fixed('refusal'), false);
        case 'max_tokens':
        case 'model_context_window_exceeded':
          logger.info({ event: 'model_cut_off', reason: response.stop_reason }, 'model cut off');
          return finish(this.fixed('cutOff'), false);
        case 'pause_turn':
          if (rounds >= turn.maxRounds) return finish(this.tooManySteps(turn.maxRounds), false);
          rounds += 1;
          messages.push({ role: 'assistant', content: response.content });
          continue;
        case 'tool_use': {
          const calls = response.content.filter((block): block is Anthropic.ToolUseBlock => block.type === 'tool_use');
          if (calls.length > 0) {
            if (rounds >= turn.maxRounds) return finish(this.tooManySteps(turn.maxRounds), false);
            rounds += 1;
            const results = await this.runTools(calls, turn, proposals);
            if (results === null) {
              logger.info({ event: 'access_lost' }, 'access lost while answering');
              return null;
            }
            messages.push({ role: 'assistant', content: response.content });
            messages.push({ role: 'user', content: results });
            continue;
          }
          break;
        }
        default:
          break;
      }

      const text = response.content
        .filter((block): block is Anthropic.TextBlock => block.type === 'text')
        .map((block) => block.text)
        .join('\n')
        .trim();
      if (text.length === 0) return finish(this.fixed('noAnswer'), false);
      logger.info({ event: 'answered', tier: turn.context.tier, model: turn.choice.model, rounds }, 'answered');
      return finish(text, true);
    }
  }

  private tooManySteps(rounds: number): string {
    this.options.logger.info({ event: 'tool_rounds_capped', rounds }, 'tool rounds capped');
    return this.fixed('tooManySteps');
  }

  /**
   * Runs one round of tool calls. The turn's access rule is checked again
   * right before each dispatch, so access lost during a model call or an
   * earlier tool never reaches Linear, mail or the knowledge base; null then,
   * and nothing more runs.
   */
  private async runTools(
    calls: Anthropic.ToolUseBlock[],
    turn: Turn,
    proposals: string[],
  ): Promise<Anthropic.ToolResultBlockParam[] | null> {
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const call of calls) {
      if (!(await turn.stillServed())) return null;
      const outcome = await this.options.tools.run(call.name, call.input, turn.context);
      if (outcome.proposed) proposals.push(outcome.proposed);
      // A tool name is model output; only names of real tools reach the log.
      const tool = isToolName(call.name) ? call.name : 'unknown_tool';
      this.options.logger.debug({ event: 'tool_call', tool, isError: outcome.isError }, 'tool call');
      results.push({
        type: 'tool_result',
        tool_use_id: call.id,
        content: outcome.content,
        ...(outcome.isError ? { is_error: true } : {}),
      });
    }
    return results;
  }

  private async overBudget(pool: SpendPool): Promise<boolean> {
    const stored = await this.options.store.costSince(berlinMonthStart(this.options.clock()), pool);
    const pending = this.unrecorded.filter((entry) => entry.pool === pool);
    const spent = stored + pending.reduce((sum, entry) => sum + entry.costMicroUsd, 0);
    if (spent < this.budgetMicroUsd[pool]) return false;
    const event = pool === 'member' ? 'member_budget_reached' : 'budget_reached';
    this.options.logger.warn({ event }, `monthly ${pool} budget reached`);
    return true;
  }

  /** Stores the usage of one response; false when the store refused it (it is kept in memory then). */
  private async recordUsage(pool: SpendPool, telegramUserId: number, model: string, usage: Anthropic.Usage): Promise<boolean> {
    const counts = tokenCounts(usage);
    this.unrecorded.push({ at: this.options.clock(), pool, telegramUserId, model, ...counts, costMicroUsd: costMicroUsd(model, counts) });
    return this.flushUnrecorded();
  }

  /**
   * Writes the usage kept in memory, oldest first; true when nothing is left
   * unwritten. An entry leaves memory only after its own insert succeeded.
   */
  private flushUnrecorded(): Promise<boolean> {
    return this.flushLock.run('usage', async () => {
      for (let entry = this.unrecorded[0]; entry; entry = this.unrecorded[0]) {
        try {
          await this.options.store.recordUsage(entry);
        } catch (error) {
          logError(this.options.logger, error, 'usage_record_failed');
          return false;
        }
        this.unrecorded.splice(this.unrecorded.indexOf(entry), 1);
      }
      return true;
    });
  }
}

/** 429, 5xx and connection failures: worth trying again in a minute. */
export function isBusyError(error: unknown): boolean {
  if (error instanceof Anthropic.RateLimitError) return true;
  if (error instanceof Anthropic.InternalServerError) return true;
  if (error instanceof Anthropic.APIConnectionError) return true;
  return error instanceof Anthropic.APIError && typeof error.status === 'number' && error.status >= 500;
}
