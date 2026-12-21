import type { ChatReply } from './chat';

export type DetailsField = 'name' | 'email' | 'position';
export type DetailsValues = Record<DetailsField, string>;

export interface DetailsState {
  phase: 'loading' | 'form' | 'answering' | 'in' | 'blocked' | 'failed';
  /** The person saved the form before: the button says Save and a save ends in a toast. */
  edit: boolean;
  values: DetailsValues | null;
  errors: Partial<DetailsValues>;
  saving: boolean;
  failed: boolean;
  refused: number;
  saves: number;
}

export interface DetailsApi {
  get(): Promise<ChatReply>;
  save(values: DetailsValues): Promise<ChatReply>;
}

export interface DetailsController {
  readonly state: DetailsState;
  subscribe(listener: (state: DetailsState) => void): () => void;
  load(): Promise<void>;
  check(key: DetailsField, value: string): string;
  typed(key: DetailsField, value: string): void;
  save(values: DetailsValues): Promise<void>;
}

/** How long "answering" stays before the Mini App closes back to the chat. */
export const RETURN_MS: number;
/** Why a typed value does not pass, or '' when it does. */
export function problemOf(key: DetailsField, raw: string): string;
export function createDetails(deps: { api: DetailsApi; draftWaiting?: () => boolean }): DetailsController;
