export const PRESS_MS: number;
export const LIFT_MS: number;
export const LIST_WAIT_MS: number;
export function pressTaken(tap?: boolean): void;
export function watchPresses(doc: { addEventListener(type: string, listener: (event: Record<string, unknown>) => void, options?: unknown): void }): void;
