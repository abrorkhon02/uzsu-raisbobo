import Anthropic from '@anthropic-ai/sdk';
import type { Access } from './access';
import type { MemberLimits } from './accessRegister';
import { berlinDate, type Clock } from './clock';
import { DEFAULT_MODEL } from './config';
import { line, memberCappedLine } from './copy';
import { logError, type Logger } from './logger';
import type { MailAccess } from './mail/access';
import type { ModelClient } from './model/client';
import { costMicroUsd, tokenCounts } from './model/cost';
import { SourceCollector, type AnswerSource } from './format/answer';
import { memberPreamble, preamble } from './model/prompt';
import { maxRequestCostMicroUsd, type SpendLedger } from './model/spend';
import type { MemberRequestOutcome, SpendPool, Store } from './store/types';
import type { Pick } from './text';
import { isToolName, mailTools, TOOLS } from './tools/definitions';
import type { ExecToolContext, MemberToolContext, ToolContext, ToolRunner } from './tools/runner';

export const MAX_TOOL_ROUNDS = 6;
/** Tool rounds of one member answer: at most three model calls per counted request. */
export const MAX_MEMBER_TOOL_ROUNDS = 2;
/** Tool calls dispatched per round of a member answer; further calls of the same response get a limit notice. */
export const MAX_MEMBER_TOOLS_PER_ROUND = 3;
export const TOOL_LIMIT_NOTICE = 'Tool limit reached for this round; the call was not run.';
export const RATE_LIMIT_PER_HOUR = 30;
export const MAX_MESSAGE_CHARS = 4000;
/** A message longer than this goes to the strong model. */
export const ESCALATION_CHARS = 800;
/** Messages kept per conversation, user and assistant together. */
export const HISTORY_TURNS = 12;
export const HISTORY_IDLE_MS = 30 * 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;
const MAX_TOKENS = { default: 4096, strong: 8192 } as const;

/** What goes back to the asker: a fixed line (plain text) or the model's answer with the pages it drew on. */
export type Reply = { kind: 'fixed'; text: string } | { kind: 'model'; text: string; sources: AnswerSource[] };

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

  /**
   * Appends a line to the most recent stored answer of a live conversation.
   * Nothing happens when the key has no history or it has gone idle.
   */
  note(key: string, line: string, now: number): void {
    const conversation = this.byKey.get(key);
    if (!conversation) return;
    if (now - conversation.lastAt > HISTORY_IDLE_MS) {
      this.byKey.delete(key);
      return;
    }
    const last = conversation.turns.at(-1);
    if (!last || last.role !== 'assistant' || typeof last.content !== 'string') return;
    conversation.turns[conversation.turns.length - 1] = { role: 'assistant', content: `${last.content}\n${line}` };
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
  /** Random source for the model joke of the preamble; Math.random when absent. */
  random?: () => number;
  logger: Logger;
  pick: Pick;
  system: Anthropic.TextBlockParam[];
  /** The base tools offered in this configuration; defaults to TOOLS. */
  toolDefinitions?: Anthropic.Tool[];
  /** Present when mail is configured: adds the mail tools for the labels allowed in this chat. */
  mail?: MailAccess;
  defaultModel: string;
  strongModel: string;
  /** The spend guard shared with every other model caller of the process; it holds both monthly pools. */
  spend: SpendLedger;
  /** The limits of the member tier from the register; null or absent means the tier is off. */
  members?: MemberLimits | null;
  /** The system blocks of the member tier; required for the tier to answer. */
  memberSystem?: Anthropic.TextBlockParam[];
  /** The tools offered to a member: the knowledge tools, or none. */
  memberTools?: Anthropic.Tool[];
  /** True when more than one Notion workspace is configured: sources then name their country. */
  labelSources?: boolean;
}

export interface Question {
  /** Conversation key: chat, topic and user. */
  key: string;
  text: string;
  /** The message started with /deep. */
  deep: boolean;
  /** The labelled text of the message this one replies to or quotes. */
  replyContext?: string;
  context: ExecToolContext;
  /** Shows the typing indicator; failures are ignored by the caller. */
  typing: () => Promise<void>;
}

/** A question of the member tier: no /deep, no person, its own history. */
export interface MemberQuestion {
  /** Conversation key: chat, topic and user. The member history keeps it under the prefix `member:`. */
  key: string;
  text: string;
  /** The labelled text of the message this one replies to or quotes. */
  replyContext?: string;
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
  /** What the question replies to, sent between the preamble and the question. */
  replyContext?: string;
  userId: number;
  /** The spend pool this turn draws from and is recorded against. */
  pool: SpendPool;
  choice: ModelChoice;
  system: Anthropic.TextBlockParam[];
  /** Offered tools; an empty list sends none. */
  tools: Anthropic.Tool[];
  maxRounds: number;
  /** Tool calls run per round; the rest of a response's calls are answered without dispatch. */
  maxCallsPerRound?: number;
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
  private readonly spend: SpendLedger;

  constructor(private readonly options: AssistantOptions) {
    this.spend = options.spend;
  }

  /** Drops idle conversations; returns how many. */
  evictIdle(): number {
    return this.conversations.evictIdle(this.options.clock().getTime());
  }

  /** Records how a confirmation card ended in the history of the person who asked. */
  noteCard(key: string, line: string): void {
    this.conversations.note(key, line, this.options.clock().getTime());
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
  async answer(question: Question): Promise<Reply | null> {
    if (question.text.length > MAX_MESSAGE_CHARS) return { kind: 'fixed', text: this.fixed('tooLong') };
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
      ...(question.replyContext === undefined ? {} : { replyContext: question.replyContext }),
      preamble: preamble(berlinDate(this.options.clock()), asker.name, this.options.random),
      userId,
      pool: 'exec',
      choice: this.chooseModel(question.text, question.deep),
      system: this.options.system,
      tools,
      maxRounds: MAX_TOOL_ROUNDS,
      context: question.context,
      stillServed: async () => (await this.options.access.execIn(userId, question.context.chat.id)) !== null,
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
  async answerMember(question: MemberQuestion): Promise<Reply | null> {
    const { members, memberSystem, logger } = this.options;
    if (!members || !memberSystem) return null;
    if (question.text.length > MAX_MESSAGE_CHARS) return { kind: 'fixed', text: this.fixed('tooLong') };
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
      return { kind: 'fixed', text: memberCappedLine(members.dailyRequests, this.options.pick) };
    }
    return this.converse({
      key: `member:${question.key}`,
      text: question.text,
      ...(question.replyContext === undefined ? {} : { replyContext: question.replyContext }),
      preamble: memberPreamble(today, this.options.random),
      userId,
      pool: 'member',
      // Members always get the cheap model, whatever MODEL_DEFAULT says.
      choice: { model: DEFAULT_MODEL, effort: 'low', maxTokens: members.maxAnswerTokens },
      system: memberSystem,
      tools: this.options.memberTools ?? [],
      maxRounds: MAX_MEMBER_TOOL_ROUNDS,
      maxCallsPerRound: MAX_MEMBER_TOOLS_PER_ROUND,
      context: question.context,
      stillServed: async () => (await this.options.access.tier(userId)).kind !== 'none',
      typing: question.typing,
    });
  }

  private fixed(name: Parameters<typeof line>[0]): string {
    return line(name, this.options.pick);
  }

  /** The model loop shared by both tiers; the turn sets the limits, the prompt, the tools and the access rule. */
  private async converse(turn: Turn): Promise<Reply | null> {
    const { clock, logger } = this.options;
    const history = this.conversations.history(turn.key, clock().getTime());
    const messages: Anthropic.MessageParam[] = [
      ...history,
      {
        role: 'user',
        content: [
          { type: 'text', text: turn.preamble },
          ...(turn.replyContext === undefined ? [] : [{ type: 'text' as const, text: turn.replyContext }]),
          { type: 'text', text: turn.text },
        ],
      },
    ];

    // Cards posted while answering are noted in the stored answer, so a
    // later "yes" in text is not taken as a request for a second card.
    const proposals: string[] = [];
    const sources = new SourceCollector(this.options.labelSources === true);
    const finish = (reply: string, fromModel: boolean): Reply => {
      if (fromModel || proposals.length > 0) {
        const notes = proposals.map((p) => `[card proposed: ${p}]`);
        this.conversations.remember(turn.key, turn.text, [reply, ...notes].join('\n'), clock().getTime());
      }
      return fromModel ? { kind: 'model', text: reply, sources: sources.sources() } : { kind: 'fixed', text: reply };
    };

    let rounds = 0;
    for (;;) {
      if (!(await turn.stillServed())) {
        logger.info({ event: 'access_lost' }, 'access lost while answering');
        return null;
      }
      // Usage of this pool that could not be stored blocks further calls until it is written.
      if (!(await this.spend.flush(turn.pool))) return finish(this.fixed('failed'), false);
      const request: Anthropic.MessageCreateParamsNonStreaming = {
        model: turn.choice.model,
        max_tokens: turn.choice.maxTokens,
        system: turn.system,
        ...(turn.tools.length > 0 ? { tools: turn.tools } : {}),
        messages,
        output_config: { effort: turn.choice.effort },
      };
      const reservation = await this.spend.reserve(turn.pool, maxRequestCostMicroUsd(request));
      // A pool held only by other calls in flight may fit again in a moment;
      // only a spent pool gets the month's budget line.
      if (reservation === 'held') return finish(this.fixed('budgetHeld'), false);
      if (reservation === 'spent') return finish(this.fixed(turn.pool === 'member' ? 'memberBudgetReached' : 'budgetReached'), false);
      let response: Anthropic.Message;
      try {
        // Every model call counts against the hourly limit, tool rounds included.
        if (!this.limiter.take(turn.userId, clock().getTime())) {
          logger.info({ event: 'rate_limited' }, 'rate limited');
          return finish(this.fixed('rateLimited'), false);
        }
        await turn.typing();
        try {
          response = await this.options.model.createMessage(request);
        } catch (error) {
          logError(logger, error, 'model_call_failed');
          return finish(this.fixed(isBusyError(error) ? 'busy' : 'failed'), false);
        }
        if (!(await this.recordUsage(reservation.at, turn.pool, turn.userId, turn.choice.model, response.usage))) return finish(this.fixed('failed'), false);
      } finally {
        // The usage, once recorded, is counted as unrecorded or stored spend, so the hold can go.
        reservation.release();
      }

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
            const results = await this.runTools(calls, turn, proposals, sources);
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
    sources: SourceCollector,
  ): Promise<Anthropic.ToolResultBlockParam[] | null> {
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const [index, call] of calls.entries()) {
      if (turn.maxCallsPerRound !== undefined && index >= turn.maxCallsPerRound) {
        results.push({ type: 'tool_result', tool_use_id: call.id, content: TOOL_LIMIT_NOTICE, is_error: true });
        continue;
      }
      if (!(await turn.stillServed())) return null;
      const outcome = await this.options.tools.run(call.name, call.input, turn.context);
      if (outcome.proposed) proposals.push(outcome.proposed);
      if (!outcome.isError) sources.note(call.name, outcome.content, call.input);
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

  /**
   * Stores the usage of one response at `at`, the instant its reservation
   * was admitted; false when the store refused it (it is kept in memory then).
   */
  private recordUsage(at: Date, pool: SpendPool, telegramUserId: number, model: string, usage: Anthropic.Usage): Promise<boolean> {
    const counts = tokenCounts(usage);
    return this.spend.record({ at, pool, telegramUserId, model, ...counts, costMicroUsd: costMicroUsd(model, counts) });
  }
}

/** 429, 5xx and connection failures: worth trying again in a minute. */
export function isBusyError(error: unknown): boolean {
  if (error instanceof Anthropic.RateLimitError) return true;
  if (error instanceof Anthropic.InternalServerError) return true;
  if (error instanceof Anthropic.APIConnectionError) return true;
  return error instanceof Anthropic.APIError && typeof error.status === 'number' && error.status >= 500;
}
