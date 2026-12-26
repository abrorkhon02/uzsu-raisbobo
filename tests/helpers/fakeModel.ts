import type Anthropic from '@anthropic-ai/sdk';
import type { ModelClient } from '../../src/model/client';

// Scripted stand-in for the Messages API. Each step answers one call, in
// order; a step may be a function of the request. Every request is kept,
// copied, so tests can read what the bot sent.

export type Step =
  | Anthropic.Message
  | Error
  | ((params: Anthropic.MessageCreateParamsNonStreaming) => Anthropic.Message | Promise<Anthropic.Message>);

export const USAGE: Anthropic.Usage = {
  input_tokens: 1000,
  output_tokens: 100,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation: null,
  inference_geo: null,
  output_tokens_details: null,
  server_tool_use: null,
  service_tier: 'standard',
  speed: null,
};

let counter = 0;

export function message(
  content: Anthropic.ContentBlock[],
  stopReason: Anthropic.StopReason,
  usage: Partial<Anthropic.Usage> = {},
): Anthropic.Message {
  counter += 1;
  return {
    id: `msg_${counter}`,
    type: 'message',
    role: 'assistant',
    model: 'claude-test',
    container: null,
    diagnostics: null,
    stop_details: null,
    stop_reason: stopReason,
    stop_sequence: null,
    content,
    usage: { ...USAGE, ...usage },
  };
}

export function text(value: string, usage?: Partial<Anthropic.Usage>): Anthropic.Message {
  return message([{ type: 'text', text: value, citations: null }], 'end_turn', usage);
}

export interface Call {
  name: string;
  input: unknown;
}

/** A new task as a model that follows the tool descriptions writes it: a priority and labels are always chosen, here none. */
function complete(task: object): object {
  return { ...('priority' in task ? {} : { priority: 'none' }), ...('labels' in task ? {} : { no_labels: true }), ...task };
}

function completed({ name, input }: Call): unknown {
  if (typeof input !== 'object' || input === null) return input;
  if (name === 'create_issue') return complete(input);
  const { steps } = input as { steps?: unknown };
  if (name !== 'linear_batch' || !Array.isArray(steps)) return input;
  return { ...input, steps: steps.map((step: { action?: string }) => (step.action === 'create' ? complete(step) : step)) };
}

/** A response asking for one or several tool calls; a new task in them gets a priority and labels unless it names its own. */
export function tools(...calls: Call[]): Anthropic.Message {
  return bareTools(...calls.map((call) => ({ name: call.name, input: completed(call) })));
}

/** The same with every input exactly as written. */
export function bareTools(...calls: Call[]): Anthropic.Message {
  const blocks = calls.map((call): Anthropic.ToolUseBlock => {
    counter += 1;
    return { type: 'tool_use', id: `toolu_${counter}`, name: call.name, input: call.input, caller: { type: 'direct' } };
  });
  return message(blocks, 'tool_use');
}

export const tool = (name: string, input: unknown = {}): Anthropic.Message => tools({ name, input });

export class ScriptedModel implements ModelClient {
  readonly requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
  private readonly steps: Step[] = [];
  private forever: Step | null = null;

  /** Adds answers for the next calls, in order. */
  script(...steps: Step[]): this {
    this.steps.push(...steps);
    return this;
  }

  /** Answers every call with the same step from now on. */
  repeat(step: Step): this {
    this.forever = step;
    return this;
  }

  createMessage(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> {
    this.requests.push(structuredClone(params));
    const step = this.steps.shift() ?? this.forever;
    if (!step) return Promise.reject(new Error('the scripted model has no answer left'));
    if (step instanceof Error) return Promise.reject(step);
    return Promise.resolve(typeof step === 'function' ? step(params) : step);
  }

  /** The tool results the bot sent in a request, by tool_use id order. */
  toolResults(requestIndex: number): Anthropic.ToolResultBlockParam[] {
    const request = this.requests[requestIndex];
    // The rules of a loaded group follow the results in a system message.
    const last = request?.messages.findLast((message) => message.role !== 'system');
    if (!last || typeof last.content === 'string') return [];
    return last.content.flatMap((b) => (b.type === 'tool_result' ? [b] : []));
  }
}
