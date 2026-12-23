import type { ChatRow } from './chat.js';

/** `origin` has the client id of the send each row of the read came from, where the server knows it. */
export function mergeRows(
  rows: ChatRow[],
  read: { fresh: ChatRow[]; origin: Map<ChatRow['id'], string | undefined> },
  context: { readAs: Map<ChatRow['id'], string>; own: { bubble: ChatRow; clientId: string; running: boolean; settled: boolean }[] },
): ChatRow[];
export function placeUnsent(placed: ChatRow[], rows: ChatRow[], unsent: { localId: string }[]): ChatRow[];
export function byAge(one: ChatRow, two: ChatRow): number;
export function printed(rows: ChatRow[], reactionOf: (row: ChatRow) => string | null | undefined): string;
export function asksElsewhere(rows: ChatRow[], pending: unknown): boolean;
export function watchChanges(
  sync: () => Promise<boolean>,
  asleep: () => boolean,
  quick?: () => boolean,
): { start(): void; check(): void; hurry(): void; touch(): void };
