import type { ChatReply } from './chat';

export type DetailsField = 'name' | 'email' | 'country' | 'team' | 'position' | 'title';
export type DetailsPick = 'country' | 'team' | 'position';
export type DetailsPicks = Record<DetailsPick, string>;
export type DetailsTexts = Record<'name' | 'email' | 'title', string>;

/** What the claim of a saved form came to: `text` is the server's own line, `by` who confirms. */
export interface DetailsClaim {
  state: 'waiting' | 'held' | 'often' | 'declined';
  text: string;
  by: { name: string; role: string | null }[];
}

export interface DetailsState {
  phase: 'loading' | 'form' | 'answering' | 'sent' | 'in' | 'blocked' | 'failed';
  /** The person saved the form before: the button says Save and a save that claims nothing ends in a toast. */
  edit: boolean;
  values: DetailsTexts | null;
  picks: DetailsPicks;
  errors: Partial<Record<DetailsField, string>>;
  saving: boolean;
  failed: boolean;
  claim: DetailsClaim | null;
  refused: number;
  saves: number;
}

export interface DetailsApi {
  get(): Promise<ChatReply>;
  save(values: Partial<Record<DetailsField, string>>): Promise<ChatReply>;
}

export interface DetailsController {
  readonly state: DetailsState;
  subscribe(listener: (state: DetailsState) => void): () => void;
  load(): Promise<void>;
  check(key: DetailsField, value: string): string;
  typed(key: DetailsField, value: string): void;
  choose(key: DetailsPick, value: string): void;
  save(texts: DetailsTexts): Promise<void>;
}

/** How long "answering" stays before the Mini App closes back to the chat. */
export const RETURN_MS: number;
/** Why a typed value does not pass, or '' when it does; a choice is only missing or made. */
export function problemOf(key: DetailsField, raw: string): string;
export function createDetails(deps: { api: DetailsApi; draftWaiting?: () => boolean }): DetailsController;

export interface DetailsHost {
  api: DetailsApi;
  /** The page's header, which shows Rais thinking while an answer is on its way. */
  head: unknown;
  say(line: string): void;
  openChat(): void;
  closeApp(): void;
  webApp?: unknown;
  invited?: boolean;
  /** The host's header names the page, so the form brings no heading. */
  titled?: boolean;
  /** False while the host's page still slides in: it takes no press then. */
  there?: () => boolean;
  draftWaiting?: () => boolean;
  picture?: DetailsPicture | null;
}
/** The person's own picture, where the host has a sheet to change it. */
export interface DetailsPicture {
  may(): boolean;
  src(): string | null;
  open(): void;
}
export interface DetailsForm {
  /** Draws the card anew, for a picture that arrived. */
  repaint(): void;
  stop(): void;
}
export function detailsForm(page: unknown, host: DetailsHost): DetailsForm;
