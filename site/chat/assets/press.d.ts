export const PRESS_MS: number;
export const LIFT_MS: number;
export function watchPresses(doc: { addEventListener(type: string, listener: (event: Record<string, unknown>) => void, options?: unknown): void }): void;
