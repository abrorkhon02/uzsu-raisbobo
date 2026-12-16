import type Anthropic from '@anthropic-ai/sdk';
import { BRIEF_BLOCK, OLDER_BLOCK, RECALL_BLOCK, RECENT_BLOCK } from '../../src/model/prompt';

// What the answering model was given as chat context: the labelled text blocks
// of the final user message of one request.

export interface ContextView {
  /** The text lines of the recent-messages block, oldest first; empty when the block is absent. */
  recent: string[];
  /** The text lines of the older-messages block (older part word for word); empty when absent. */
  older: string[];
  /** The text of the brief block, or null when absent. */
  brief: string | null;
  /** The lines of the recalled-messages block; empty when absent. */
  recalled: string[];
}

function blocks(request: Anthropic.MessageCreateParamsNonStreaming): string[] {
  const first = request.messages[0];
  if (!first || typeof first.content === 'string') return [];
  return first.content.flatMap((part) => (part.type === 'text' ? [part.text] : []));
}

function body(block: string | undefined, label: string): string | null {
  if (block === undefined) return null;
  return block.slice(label.length + 1);
}

/** The context blocks of an answering request (not of a brief or history call). */
export function contextOf(request: Anthropic.MessageCreateParamsNonStreaming): ContextView {
  const all = blocks(request);
  const pick = (label: string): string | null => body(all.find((block) => block.startsWith(`${label}\n`)), label);
  const lines = (text: string | null): string[] => (text === null || text === '' ? [] : text.split('\n'));
  return {
    recent: lines(pick(RECENT_BLOCK)),
    older: lines(pick(OLDER_BLOCK)),
    brief: pick(BRIEF_BLOCK),
    recalled: lines(pick(RECALL_BLOCK)),
  };
}

/** Every context line the model saw, recent and older, as one list. */
export function seen(request: Anthropic.MessageCreateParamsNonStreaming): string[] {
  const view = contextOf(request);
  return [...view.older, ...view.recent];
}

/** Whether a request is the answering call of a turn (not a brief or chat-history call). */
export function isAnswering(request: Anthropic.MessageCreateParamsNonStreaming): boolean {
  const system = typeof request.system === 'string' ? request.system : '';
  return !system.startsWith('You write a context brief') && !system.startsWith('You answer one question about a Telegram chat');
}

/** The Berlin time of the harness clock at its start (2026-11-08 12:00 UTC). */
export const START_BERLIN = '2026-11-08 13:00';

/** One context line as the models read it. */
export const chatLine = (sender: string, text: string, when: string = START_BERLIN): string => `[${when} ${sender}] ${text}`;
