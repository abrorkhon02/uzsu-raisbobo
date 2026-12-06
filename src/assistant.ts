import Anthropic from '@anthropic-ai/sdk';
import type { Access } from './access';
import { berlinDate, berlinMonthStart, type Clock } from './clock';
import { line } from './copy';
import { KeyedLock } from './keyedLock';
import { logError, type Logger } from './logger';
import type { MailAccess } from './mail/access';
import type { ModelClient } from './model/client';
import { costMicroUsd, tokenCounts } from './model/cost';
import { preamble } from './model/prompt';
import type { Store, UsageEntry } from './store/types';
import type { Pick } from './text';
import { isToolName, mailTools, TOOLS } from './tools/definitions';
import type { ToolContext, ToolRunner } from './tools/runner';

export const MAX_TOOL_ROUNDS = 6;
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
  monthlyBudgetUsd: number;
}

export interface Question {
  /** Conversation key: chat, topic and user. */
  key: string;
  text: string;
  /** The message started with /deep. */
  deep: boolean;
  context: ToolContext;
  /** Shows the typing indicator; failures are ignored by the caller. */
  typing: () => Promise<void>;
}

/**
 * One question in, one answer out: budget and rate checks, model choice,
 * and the manual tool loop with at most six tool rounds.
 */
export class Assistant {
  private readonly conversations = new Conversations();
  private readonly limiter = new RateLimiter();
  private readonly budgetMicroUsd: number;
  /** Usage the store did not take yet; no model call is made until it is written. */
  private readonly unrecorded: UsageEntry[] = [];
  /** Answers run concurrently; one flush at a time keeps every entry written exactly once. */
  private readonly flushLock = new KeyedLock();

  constructor(private readonly options: AssistantOptions) {
    this.budgetMicroUsd = Math.round(options.monthlyBudgetUsd * 1_000_000);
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
   * The text to send back: the model's answer or one fixed line. Null when
   * the asker lost access while the answer was being made: nothing is sent then.
   */
  async answer(question: Question): Promise<string | null> {
    const { clock, pick, logger } = this.options;
    const fixed = (name: Parameters<typeof line>[0]): string => line(name, pick);
    if (question.text.length > MAX_MESSAGE_CHARS) return fixed('tooLong');
    const userId = question.context.asker.telegramId;

    const choice = this.chooseModel(question.text, question.deep);
    // The tool list is chosen per asker and chat: the mail tools exist only
    // when the access rule returns a mailbox here, which is never a group.
    const mailboxes = this.options.mail ? await this.options.mail.mailboxesFor(userId, question.context.chat) : [];
    const tools =
      mailboxes.length === 0
        ? (this.options.toolDefinitions ?? TOOLS)
        : [...(this.options.toolDefinitions ?? TOOLS), ...mailTools(mailboxes.map((mailbox) => mailbox.label))];
    const history = this.conversations.history(question.key, clock().getTime());
    const messages: Anthropic.MessageParam[] = [
      ...history,
      {
        role: 'user',
        content: [
          { type: 'text', text: preamble(berlinDate(clock()), question.context.asker.name) },
          { type: 'text', text: question.text },
        ],
      },
    ];

    // Cards posted while answering are noted in the stored answer, so a
    // later "yes" in text is not taken as a request for a second card.
    const proposals: string[] = [];
    const finish = (reply: string, fromModel: boolean): string => {
      if (fromModel || proposals.length > 0) {
        const notes = proposals.map((p) => `[card proposed: ${p}]`);
        this.conversations.remember(question.key, question.text, [reply, ...notes].join('\n'), clock().getTime());
      }
      return reply;
    };

    let rounds = 0;
    for (;;) {
      if (!(await this.options.access.allowedPerson(userId))) {
        logger.info({ event: 'access_lost' }, 'access lost while answering');
        return null;
      }
      // Usage that could not be stored blocks further calls until it is written.
      if (!(await this.flushUnrecorded())) return finish(fixed('failed'), false);
      if (await this.overBudget()) return finish(fixed('budgetReached'), false);
      // Every model call counts against the hourly limit, tool rounds included.
      if (!this.limiter.take(userId, clock().getTime())) {
        logger.info({ event: 'rate_limited' }, 'rate limited');
        return finish(fixed('rateLimited'), false);
      }
      await question.typing();
      let response: Anthropic.Message;
      try {
        response = await this.options.model.createMessage({
          model: choice.model,
          max_tokens: choice.maxTokens,
          system: this.options.system,
          tools,
          messages,
          output_config: { effort: choice.effort },
        });
      } catch (error) {
        logError(logger, error, 'model_call_failed');
        return finish(fixed(isBusyError(error) ? 'busy' : 'failed'), false);
      }
      if (!(await this.recordUsage(userId, choice.model, response.usage))) return finish(fixed('failed'), false);

      switch (response.stop_reason) {
        case 'refusal':
          logger.info({ event: 'model_refused' }, 'model refused');
          return finish(fixed('refusal'), false);
        case 'max_tokens':
        case 'model_context_window_exceeded':
          logger.info({ event: 'model_cut_off', reason: response.stop_reason }, 'model cut off');
          return finish(fixed('cutOff'), false);
        case 'pause_turn':
          if (rounds >= MAX_TOOL_ROUNDS) return finish(this.tooManySteps(fixed), false);
          rounds += 1;
          messages.push({ role: 'assistant', content: response.content });
          continue;
        case 'tool_use': {
          const calls = response.content.filter((block): block is Anthropic.ToolUseBlock => block.type === 'tool_use');
          if (calls.length > 0) {
            if (rounds >= MAX_TOOL_ROUNDS) return finish(this.tooManySteps(fixed), false);
            rounds += 1;
            messages.push({ role: 'assistant', content: response.content });
            messages.push({ role: 'user', content: await this.runTools(calls, question.context, proposals) });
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
      if (text.length === 0) return finish(fixed('noAnswer'), false);
      logger.info({ event: 'answered', model: choice.model, rounds }, 'answered');
      return finish(text, true);
    }
  }

  private tooManySteps(fixed: (name: 'tooManySteps') => string): string {
    this.options.logger.info({ event: 'tool_rounds_capped', rounds: MAX_TOOL_ROUNDS }, 'tool rounds capped');
    return fixed('tooManySteps');
  }

  private async runTools(
    calls: Anthropic.ToolUseBlock[],
    context: ToolContext,
    proposals: string[],
  ): Promise<Anthropic.ToolResultBlockParam[]> {
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const call of calls) {
      const outcome = await this.options.tools.run(call.name, call.input, context);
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

  private async overBudget(): Promise<boolean> {
    const stored = await this.options.store.costSince(berlinMonthStart(this.options.clock()));
    const spent = stored + this.unrecorded.reduce((sum, entry) => sum + entry.costMicroUsd, 0);
    if (spent < this.budgetMicroUsd) return false;
    this.options.logger.warn({ event: 'budget_reached' }, 'monthly budget reached');
    return true;
  }

  /** Stores the usage of one response; false when the store refused it (it is kept in memory then). */
  private async recordUsage(telegramUserId: number, model: string, usage: Anthropic.Usage): Promise<boolean> {
    const counts = tokenCounts(usage);
    this.unrecorded.push({ at: this.options.clock(), telegramUserId, model, ...counts, costMicroUsd: costMicroUsd(model, counts) });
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
