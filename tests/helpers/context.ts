import type Anthropic from '@anthropic-ai/sdk';
import { BRIEF_BLOCK, RECALL_BLOCK, RECENT_BLOCK, ROSTER_BLOCK, STATES_BLOCK, SUMMARY_BLOCK } from '../../src/model/prompt';

// What the answering model was given as chat context: the labelled text blocks
// of the final user message of one request, and the earlier messages before it.

export interface ContextView {
  /** The lines of the history, or of the recent-messages block of a group turn, oldest first. */
  recent: string[];
  /** The text of the brief block, or null when absent. */
  brief: string | null;
  /** The lines of the recalled-messages block; empty when absent. */
  recalled: string[];
}

type Block = Anthropic.ContentBlockParam;
interface Placed {
  role: 'user' | 'assistant';
  block: Block;
}

/** The history of a private conversation, without its summary and its opening line, and the blocks of the turn itself, which start at the preamble. */
function parts(request: Anthropic.MessageCreateParamsNonStreaming): { history: Placed[]; turn: Block[] } {
  const all: Placed[] = [];
  for (const { role, content } of request.messages) {
    if (role === 'system') continue;
    for (const block of typeof content === 'string' ? [{ type: 'text' as const, text: content }] : content) all.push({ role, block });
  }
  const at = all.findIndex(({ role, block }) => role === 'user' && block.type === 'text' && block.text.startsWith('Today is '));
  const first = request.messages.find(({ role, content }) => role === 'user' && typeof content !== 'string' && content.some((block) => block === all[at]?.block));
  const content = first === undefined || typeof first.content === 'string' ? [] : first.content;
  const opening = all[0]?.block.type === 'text' && all[0].block.text.startsWith(SUMMARY_BLOCK) ? 2 : 1;
  return { history: all.slice(opening, Math.max(opening, at)), turn: at === -1 ? [] : content.slice(content.indexOf(all[at]!.block)) };
}

/** The content blocks a turn adds after the history: the preamble, the context blocks, the files and the question. */
export const turnContent = (request: Anthropic.MessageCreateParamsNonStreaming): Block[] => parts(request).turn;

function blocks(request: Anthropic.MessageCreateParamsNonStreaming): string[] {
  return turnContent(request).flatMap((part) => (part.type === 'text' ? [part.text] : []));
}

/** The history as one line a row, in the form of the recent-messages block, each card told beside the question with its text and state from there, any other as its stub. */
function historyLines(request: Anthropic.MessageCreateParamsNonStreaming, states: string[]): string[] {
  const cards = states.join('\n').split(/\n(?=\[)/).filter((line) => /^\[[^\]]*\] \[card, /.test(line));
  return parts(request).history.flatMap(({ role, block }) => {
    if (block.type !== 'text') return [];
    if (role === 'user') return block.text.replace(/\n$/, '').split('\n');
    const time = block.text.slice(0, block.text.indexOf(']'));
    if (block.text.endsWith('] [card]') && cards[0]?.startsWith(time) === true) return cards.shift()!.split('\n');
    return block.text.replace(/^\[([^\]]*)\]/, '[$1 RaisBobo (bot)]').replaceAll('\n', '\n  ').split('\n');
  });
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
    recent: [...historyLines(request, lines(pick(STATES_BLOCK))), ...lines(pick(RECENT_BLOCK))],
    brief: pick(BRIEF_BLOCK),
    recalled: lines(pick(RECALL_BLOCK)),
  };
}

/** The member lists of the groups the message names, one per line; empty when the block is absent. */
export function rostersOf(request: Anthropic.MessageCreateParamsNonStreaming): string[] {
  const block = blocks(request).find((text) => text.startsWith(`${ROSTER_BLOCK}\n`));
  return body(block, ROSTER_BLOCK)?.split('\n') ?? [];
}

/** Whether a request is the answering call of a turn (not a brief or chat-history call). */
export function isAnswering(request: Anthropic.MessageCreateParamsNonStreaming): boolean {
  const system = typeof request.system === 'string' ? request.system : '';
  return !system.startsWith('You write a context brief') && !system.startsWith('You answer one question about a Telegram chat') && !system.startsWith('You keep the running summary');
}

/** The Berlin time of the harness clock at its start (2026-11-08 12:00 UTC). */
export const START_BERLIN = '2026-11-08 13:00';

/** One context line as the models read it. */
export const chatLine = (sender: string, text: string, when: string = START_BERLIN): string => `[${when} ${sender}] ${text}`;
