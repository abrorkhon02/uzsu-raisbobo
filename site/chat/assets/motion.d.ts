export const CURVE: string;
export const CALM_MS: number;
export const FLICK_PX_PER_MS: number;
export const SWIPE_SLOP_PX: number;
export function farewell(node: unknown, how: { reduced: () => boolean; host?: unknown; to?: string; foot?: boolean; ms?: number }): () => void;
export function takeOff(node: unknown): void;
export function appear(nodes: unknown[], ms?: number): void;
export function rowSlot(page: { slot: unknown; reduced: () => boolean }): {
  put(next: unknown, how?: { still?: boolean; ms?: number }): void;
  give(px: number): void;
};
export function wayOut(distance: number, speed?: number, ms?: number): { duration: number; easing: string };
export function fingerSpeed(trail: { pos: number; at: number }[], pos: number, now: number): number;
export function pillMotion(page: { rec: unknown; wave: unknown; send: unknown; reduced: () => boolean }): {
  grow(): void;
  leave(how: { shrink: boolean }): void;
};
export function listMotion(page: { msgs: unknown; stage: unknown; field: unknown; reduced: () => boolean; shown?: () => void }): {
  begin(): void;
  end(change?: { moves?: boolean; sent?: boolean; from?: number; rise?: number }): void;
  height(): number;
  coming(): boolean;
  shift(node: unknown): number;
};
