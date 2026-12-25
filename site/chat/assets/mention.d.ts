import type { ViewNode } from './chat';

export type PickKind = 'person' | 'page' | 'runbook' | 'team' | 'group' | 'task';

export interface Pick {
  kind?: PickKind;
  id?: string;
  search?: string;
  name?: string;
  second?: string;
  role?: string;
  team?: string;
  country?: string;
  /** The words a question quotes from this page, as the history tells them. */
  quote?: string;
  url?: string;
  gone?: boolean;
  namesake?: boolean;
  unchecked?: boolean;
}

export interface PickItem {
  type: 'kind' | 'thing' | 'search' | 'skill';
  name: string;
  icon: string;
  meta?: string;
  group?: string;
  kind?: PickKind;
  pick?: Pick;
  say?: string;
  skill?: Skill;
}

export type Skill = { id: string; title: string; line: string } & ({ run: string } | { start: string; hint?: string; pick?: PickKind });

export const MAX_PICKS: number;
export const MARK: string;
export function tagText(kind: PickKind): string;
export function pickBody(picks: Pick[] | undefined): Pick[] | undefined;
export function joinPicks(...lists: (Pick[] | undefined)[]): Pick[];
export function readPicks(value: unknown): Pick[];
export function answeredPicks<Row extends object>(row: Row, mine: Pick[] | undefined, told: unknown, dropped: unknown): Row & { mentions?: Pick[]; dropped?: number };
export function chipView(pick: Pick, others?: (string | undefined)[]): { icon: string; name: string; short: string; scope: string };
export function pickRow(row: { id: number | string; mentions?: Pick[] }): ViewNode[];
export function droppedLine(row: { dropped?: number }): ViewNode[];
export function askOf(
  value: string,
  caret: number,
  tag?: PickKind | null,
): { type: 'slash' | 'at' | 'in'; at: number; q: string; kind?: PickKind } | null;
export function wordsOf(value: string): string;
export function searchRow(words: string, kind: PickKind | null): PickItem;
export function mentionItems(body: unknown, asked: { q: string; kind: PickKind | null }, picks?: Pick[]): PickItem[];
export function skillItems(skills: Skill[], q: string): PickItem[];
export const PAGE_COMMANDS: readonly { name: string; also?: readonly string[]; line: string }[];
export function pageItems(open: string[], q: string): PickItem[];
export function pageCommand(open: string[], value: string): string | null;

export function mentionBox(options: Record<string, unknown>): {
  isOpen(): boolean;
  close(): void;
  sync(): void;
  hide(): void;
  menuOpens(): void;
  stand(name: string): void;
  skillsChanged(): void;
  picks(): Pick[];
  bare(): boolean;
  lacksHeight(): number;
  give(picks: Pick[] | undefined): void;
  stem(): Skill | null;
  set(picks: Pick[], start?: Skill | null): void;
  clear(): void;
  settle(): void;
};
