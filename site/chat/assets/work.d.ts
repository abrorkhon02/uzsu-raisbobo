import type { ChatPlan, ChatRow, ChatRun, ChatState, ChatStep } from './chat.js';

export const QUIET_MS: number;
/** `told` is what a check or a read brought, undefined for a change of the page. */
export function nextRun(run: ChatRun | null, state: ChatState, told: object | undefined, now: number): ChatRun | null;
export function markOf(row: ChatRow, next: ChatRow | undefined, run: ChatRun | null): '' | 'sent' | 'read';
export function keepRead(rows: ChatRow[], shown: ChatRow[], before: ChatRun | null, run: ChatRun | null): ChatRow[];
export function showsRun(run: ChatRun | null, now: number): boolean;
export function planOf(run: ChatRun, state: ChatState, finals: unknown): ChatPlan | null;
export function summaryOf(steps: ChatStep[]): { worst: 'done' | 'failed' | 'you'; note: string };
export function positionOf(steps: ChatStep[]): number;
/** The document and the list are the page's own nodes; no DOM types are known where this file is checked. */
export function workView(options: { doc: unknown; reduced(): boolean; say(text: string): void; grown(): void; toggled(): void }): {
  paint(msgs: unknown, state: { run: ChatRun | null; plans: ChatPlan[] }, now: number, focused?: unknown): void;
};
