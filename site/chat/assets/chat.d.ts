import type { Pick as NamedPick } from './mention';

/** A node of a rendered tree: text, or an element with attributes and children. */
export type ViewNode = string | { tag: string; attrs?: Record<string, string>; children?: ViewNode[] };

/** What a question replies to; without a message its quote is of the answer the thread follows. */
export interface ChatReplyRef {
  messageId?: number;
  /** The Notion page the quoted words were selected on; such a reply names no message. */
  page?: string;
  quote?: string;
}

export interface ChatRow {
  id: number | string;
  role: 'user' | 'rais';
  at: string;
  markdown: string;
  pageId?: string;
  sources?: Array<{ url: string; title: string; ours?: true }>;
  /** Where the numbers of the sources stand in `markdown`, each counted from 1. */
  marks?: Array<{ at: number; n: number }>;
  reply?: ChatReplyRef;
  /** The reader's reaction on a Rais row, Rais's on a question of the reader. */
  reaction?: string;
  /** A confirmation card: no reaction is offered on it. */
  card?: boolean;
  unsaved?: boolean;
  /** Text of a chat summary: it is never offered to Post to chat, nor kept in the browser's storage. */
  summary?: boolean;
  /** The page of this summary does not open for the reader: `markdown` says so in place of its text. */
  closed?: boolean;
  /** The server could not tell just now whether the page of the row opens. */
  unproven?: boolean;
  local?: boolean;
  /** The id a question of this visit had on the page before the server gave it its own. */
  localId?: string;
  /** The id of the stored row of a question still under way. */
  storedId?: number;
  /** Noted on a question that was read, where the page could no longer tell. */
  read?: boolean;
  /** The files of a question; a stored one has their names only. */
  files?: ChatFile[];
  /** A voice message; its words are the row's `markdown`. */
  voice?: ChatVoice;
  /** What a question names with "@". */
  mentions?: NamedPick[];
  /** How many of those Rais left out. */
  dropped?: number;
}

/** A voice message's bubble: a recording of this visit holds its audio, a stored one its caption only. */
export interface ChatVoice {
  caption?: string;
  key?: string;
  /** The object URL of the recording, while the chat holds it. */
  url?: string;
  blob?: Blob;
  type?: string;
  seconds?: number;
  /** The waveform of the recording, one step from 1 to 6 per bar. */
  bars?: number[];
  /** What Rais heard, once he has. */
  words?: string;
}

/** A finished recording, ready to be sent. */
export interface ChatRecording {
  blob: Blob;
  type: string;
  seconds: number;
  bars: number[];
}

/** A chosen file, or the name a stored question kept of one. */
export interface ChatFile {
  kind: 'image' | 'pdf' | 'other';
  name: string;
  format: string;
  status: 'up' | 'ready' | 'error' | 'gone' | 'stored';
  key?: string;
  size?: number;
  pages?: number;
  progress?: number;
  /** A line about the microphone or a recording, shown in the tray. */
  voice?: true;
  /** The id the page gave a chosen file, under which it goes up. */
  fileId?: string;
  /** The bubble of the question not sent that this file of the tray belongs to: it goes with the retry of that one alone. */
  waitsFor?: string;
  /** The object URL of a chosen picture, while the chat holds it. */
  url?: string;
  error?: string;
}

export interface ChatSheet {
  answerId: number;
  subtitle: string;
  stage: 'loading' | 'ready' | 'empty' | 'failed';
  targets: Array<{ chatId: number; title: string }>;
  chosen: number | null;
  busy: boolean;
  error: boolean | 'limit' | 'refused';
}

/** The reply bar's draft: the message replied to, the quoted text and its label. */
export interface ChatReplyDraft {
  messageId?: number | string;
  quote: string;
  /** Where a quote of the answer a thread follows stands in its plain text: all that storage keeps of it. */
  at?: { start: number; end: number };
  label: string;
  icon: 'reply' | 'quote';
  /** The quote is text of a chat summary. */
  summary?: true;
  /** The quote is words of this Notion page, which the question names with its picks. */
  page?: string;
}

export interface ChatStep {
  id: string;
  text: string;
  state: 'waiting' | 'running' | 'done' | 'failed' | 'you';
  note?: string;
}

export interface ChatRun {
  /** The client id of this page's send, else the question asked elsewhere. */
  key: string;
  question: number | string;
  own: boolean;
  /** When the server last told of the work. */
  news: number;
  worked: boolean;
  /** Work was told of while the server held the question, so that it is the work on this one. */
  seen: boolean;
  /** Checks with no work after one that had some. */
  blank: number;
  verb: string;
  steps: ChatStep[];
}

export interface ChatPlan {
  key: string;
  /** The answer the folded steps stand above. */
  before: number | string;
  steps: ChatStep[];
}

export interface ChatCardPart {
  /** Its place on the card, from 1: the number the server knows it by. */
  step: number;
  what: string;
  title: string;
  act?: string;
  text?: string;
  facts: { label: string; value: string; before?: string }[];
  leftOut?: true;
}

export interface ChatCard {
  id: string;
  /** The id of the card's message as a row of the history. */
  messageId: number;
  kind: string;
  title: string;
  lines: string[];
  /** The actions of the card, one per step. */
  parts: ChatCardPart[];
  state: 'waiting' | 'running';
  doAll: boolean;
  /** On a routine card: what the form of the app opens filled with. `id` null is a new one. */
  routine?: { id: string | null; kind: 'brief' | 'own' | 'skill'; title: string | null; text: string | null; skill: { id: string; name: string } | null; days: number[]; time: string; quiet: boolean };
}

/** An open card told without its words: it changes the state of a card the page holds and is never shown by itself. */
export interface ChatBareCard extends Pick<ChatCard, 'id' | 'messageId' | 'state'> {
  bare: true;
}

/** A card that ended a short time ago, as the page reads it. */
export interface ChatEndedCard extends Pick<ChatCard, 'id' | 'messageId'> {
  state: 'done' | 'skipped' | 'changed' | 'failed' | 'partly' | 'unconfirmed' | 'refused' | 'expired';
  ended: true;
  /** A corrected card took its place; `replacedBy` is its id where the server still knows it. */
  replaced: boolean;
  replacedBy?: string;
}

/** A card as the page keeps it for the visit, with what became of it. */
export interface ChatCardItem extends Omit<ChatCard, 'state'> {
  state: 'waiting' | 'running' | 'left' | 'done' | 'skipped' | 'changed' | 'failed' | 'partly' | 'unconfirmed' | 'refused' | 'expired' | 'ended';
  /** On a failed card that was never started: it can be pressed again. */
  again?: true;
  /** A press of this page is under way. */
  pending?: 'do' | 'own' | 'skip';
  /** Another press was at work: the next check asks again. */
  ask?: 'do' | 'own' | 'skip';
  /** On an unconfirmed card: the answer to its press did not arrive, and the next check settles it. */
  lost?: true;
  /** Words for a change stand in a field of the card, or were sent and no read of the cards came after their answer. */
  changing?: 'typed' | 'sent';
  /** The steps of a list card, by number, that are left out or skipped, and those marked to go. */
  out?: number[];
  go?: number[];
  seen?: true;
  asked?: true;
  /** On a card that deleted tasks: Undo is offered, or its answer is awaited; then that they are back, or could not be. */
  undo?: true;
  undoing?: true;
  undone?: true;
  undoFailed?: true;
  /** Undo brought back only a part. */
  restored?: 'part';
}

/** The cards of one turn. */
export interface ChatDeck {
  key: string;
  turn: number | string | null;
  /** The answer a deck of an unheld turn stands under. */
  under?: number | string;
  items: ChatCardItem[];
}

export interface ChatState {
  phase: 'loading' | 'ready' | 'blocked' | 'removed' | 'failed';
  /** A failed read that the server was too busy for. */
  busy?: boolean;
  /** Set by `refuse`: true when the answer a thread follows is no longer open to the reader, false when it is gone. */
  access?: boolean;
  rows: ChatRow[];
  hasMore: boolean;
  olderBusy: boolean;
  olderFailed: boolean;
  /** The send under way; `localId` names its bubble, which holds its files, and `uploading` while the question waits for them. */
  pending: { clientId: string; text: string; pageId?: string; reply?: ChatReplyRef; localId: string; uploading?: boolean; voice?: ChatVoice; mentions?: NamedPick[] } | null;
  /** The files of the composer: going up, waiting for their question, or refused. */
  tray: ChatFile[];
  /**
   * The questions that were not sent; the rows give their order. A `lost` one may be stored all the same; while it is
   * `seeking`, the conversation it may have started is looked for and no other question goes out. `broke`: the server
   * failed while answering.
   */
  failed: { clientId: string; text: string; localId: string; pageId?: string; reply?: ChatReplyRef; change?: string; mentions?: NamedPick[]; lost?: true; seeking?: true; crowded?: true; broke?: true }[];
  limit: boolean;
  draft: { text: string; mentions?: NamedPick[] } | null;
  /** The answer page the composer's kept follow-up belongs to. */
  draftPage: string | null;
  copied: number | string | null;
  posted: Record<string, string>;
  sheet: ChatSheet | null;
  /** A note with `passing` leaves by itself also while the chat is locked at the limit. */
  note: { kind: 'ok' | 'info'; text: string; passing?: true } | null;
  anchor: 'end' | 'top' | 'keep';
  /** How many sends of the reader have so far added a Rais row. */
  answered: number;
  reply: ChatReplyDraft | null;
  menu: number | string | null;
  highlight: number | string | null;
  /** What of that message is marked: the number of a card, words the page marks itself, or null for all of it. */
  highlightPart: number | 'words' | null;
  /** The details form is asked for and has not opened yet; words a send gave back are in `draft`. */
  formAsked: boolean;
  /** The message that waits above the field. */
  waiting?: { clientId: string; text: string; bar: ChatReplyDraft | null; stage: 'waiting' | 'due' | 'held' } | null;
  /** Words still held may hold an access key, so none of them is stored. */
  unstored?: boolean;
  /** The reactions set since the rows were read, by message id; null for one taken off. */
  reactions: Record<string, string | null>;
  /** The answer whose reaction picker is open, and whether its further rows show. */
  picker: { id: number; more: boolean } | null;
  /** The reader still owes the details form, which then comes before a recording. */
  details: boolean;
  /** A recording is being finished: no other question may start before it is sent. */
  sealing: boolean;
  /** Rais is answering the last question, which was asked elsewhere. */
  answering: boolean;
  /** The answer under way as far as the page knows it, null when there is none. */
  run: ChatRun | null;
  /** The steps of the answers this visit saw arrive, each shown folded above its answer. */
  plans: ChatPlan[];
  /** The requests that wait for the reader's yes, and those answered during this visit. */
  decks: ChatDeck[];
  /** Messages taken off the page whose delete can still be undone. */
  hidden: number[];
}

export interface ChatReply {
  status: number;
  body: unknown;
}

/** What `askFrom` asks about. */
export interface ChatAsk {
  mentions: NamedPick[];
  /** Null or left out for a question about the whole page. */
  quoted?: ChatReplyDraft | null;
  clientId?: string;
}

export interface ChatApi {
  history(before?: { at: string; id: number | string }): Promise<ChatReply>;
  /** Every row from the given place on; counts as failed once it takes too long. */
  news(from: { at: string; id: number | string }): Promise<ChatReply>;
  /**
   * The mark of the chat's newest state, whether Rais is answering, and the work of that answer. `clientId` names the
   * send that starts a chat still without an id. `seeking` says that it is still open whether a lost first send started
   * this conversation.
   */
  changes(clientId?: string): Promise<ChatReply & { seeking?: boolean }>;
  /** Whether the server is not known to hold this conversation yet. */
  unborn?(): boolean;
  send(text: string, clientId: string, pageId?: string, reply?: ChatReplyRef, fileIds?: string[], change?: string, mentions?: NamedPick[]): Promise<ChatReply>;
  voice(blob: Blob, clientId: string, type: string): Promise<ChatReply>;
  sendVoice(clientId: string, pageId?: string, reply?: ChatReplyRef, files?: string[]): Promise<ChatReply>;
  unload(fileId?: string): Promise<ChatReply>;
  upload(blob: Blob, fileId: string, name: string, onProgress: (part: number) => void): { done: Promise<ChatReply>; abort(): void };
  targets(): Promise<ChatReply>;
  post(answerId: number | string, targetChatId: number): Promise<ChatReply>;
  react(messageId: number, emoji: string | null): Promise<ChatReply>;
}

export interface ChatController {
  readonly state: ChatState;
  subscribe(listener: (state: ChatState) => void): () => void;
  load(): Promise<void>;
  /** Merges in what changed elsewhere; false when the check failed. */
  sync(): Promise<boolean>;
  /** A line above the composer that passes by itself. */
  notify(text: string): void;
  /** The answer this thread follows is gone (410) or, with 403, no longer open to the reader. */
  refuse(status: number): void;
  /** The reader opened the chat or came back to it: the next `sync` reads the history, also with an unchanged mark. */
  reread(): void;
  loadOlder(): Promise<void>;
  send(text: string, pageId?: string | null, quoted?: ChatReplyDraft, mentions?: NamedPick[]): Promise<void>;
  /** A question about words of a page, which leaves the composer as it is. A second call with one `clientId` sends nothing more. */
  askFrom(text: string, how: ChatAsk): { clientId: string; refused?: undefined } | { refused: 'unready' | 'limit' | 'details' | 'waiting' | 'picks'; clientId?: undefined };
  outcomeOf(clientId: string): 'sent' | 'unsent' | 'unanswered' | 'answered' | null;
  holdSend(): void;
  keepTyped(text: string): void;
  editWaiting(): void;
  detailsFirst(): boolean;
  /** The details were saved: a message that waited for them goes back to the composer. */
  detailsSaved(from?: { untaken?: boolean }): void;
  /** The details form opened: it is asked for no longer. */
  formOpened(): void;
  sendVoice(recording: ChatRecording): Promise<void>;
  voiceNote(line: string): void;
  clearVoiceNote(): void;
  retry(localId: string): Promise<void>;
  /** Removes a question that was not sent; `undo` brings it back, `commit` gives up its files. Null when there is none. */
  removeUnsent(localId: string): { undo(): void; commit(): void } | null;
  /** Adds a question that was not sent, for words that come back to the chat and have no room in its field. */
  addUnsent(message: { text: string; pageId?: string | null; reply?: ChatReplyDraft | null; mentions?: NamedPick[] }): void;
  /** Puts the questions an earlier visit could not send back as not sent. */
  restoreUnsent(items: ReadonlyArray<{ clientId?: string; text: string; bar?: unknown; pageId?: string | null; mentions?: NamedPick[] }>): void;
  /** The questions not sent for want of a connection, as they are kept for after the app has closed. */
  unsentWords(): Array<{ clientId?: string; text: string; bar: unknown; pageId: string | null; mentions?: NamedPick[] }>;
  /** Empties a chat that is gone of all it did not send and returns the words. */
  takeUnsent(): string[];
  /** The place a quote stands for while its words are not known. */
  placeOf(reply: ChatReplyRef | undefined): { start: number; end: number } | undefined;
  press(ids: string[], how: 'own' | 'cards' | 'skip'): Promise<void>;
  undoCard(id: string): Promise<void>;
  leaveCard(id: string, step?: number): void;
  savedCard(id: string): void;
  chooseStep(id: string, step: number, choice: 'go' | 'out' | 'back'): void;
  seeCard(id: string): void;
  changeRequest(id: string, text: string, step?: number): boolean;
  askAboutCard(id: string): void;
  askAnswerAgain(answerId: number | string): Promise<void>;
  freeRoom(): void;
  addFiles(chosen: Blob[], options?: { pasted?: boolean }): void;
  removeFile(key: string): void;
  cancelFile(key: string): void;
  unsent(): { text: string; mentions?: NamedPick[]; reply: ChatReplyDraft | null; pageId: null } | null;
  onUpload(listener: (type: 'start' | 'progress' | 'done', value?: unknown) => void): () => void;
  startReply(id: number | string, text?: string): void;
  startQuote(id: number | string, text: string): void;
  /** Quotes the answer a thread follows; `bar.at` is where the words stand in it. */
  quoteAnswer(bar: ChatReplyDraft & { at: { start: number; end: number } }): void;
  cancelReply(): void;
  keep(draft: { reply: ChatReplyDraft | null; pageId: string | null }): void;
  dropPage(): void;
  toggleMenu(id: number | string): void;
  closeMenu(): void;
  togglePicker(id: number | string): void;
  toggleMoreReactions(): void;
  closePicker(): void;
  react(id: number | string, emoji: string): Promise<void>;
  jumpTo(id: number | string, part?: number | 'words' | null): void;
  clearHighlight(): void;
  openSheet(id: number | string): Promise<void>;
  retryTargets(): Promise<void>;
  pick(chatId: number | string): void;
  post(): Promise<void>;
  closeSheet(): void;
  clearNote(): void;
  markCopied(id: number | string): void;
  clearCopied(): void;
  /** Takes a message off the page; `commit` asks the server to delete it and resolves to false when it refused. */
  takeOut(id: number | string): { ids: number[]; pages: string[]; undo(): void; commit(keepalive?: boolean): Promise<boolean> } | null;
}

export interface ViewContext {
  now: string;
  locale: string | undefined;
  timeZone: string | undefined;
}

export interface Screen {
  thinking: boolean;
  gate: boolean;
  msgs: { className: string; nodes: ViewNode[]; busy: boolean };
  note: { kind: 'ok' | 'info'; nodes: ViewNode[] } | null;
  reply: ViewNode | null;
  composer: { locked: boolean; canSend: boolean };
  sheet: ViewNode[] | null;
}

export const AVATAR_SRC: string;
/** The longest quote a reply carries, after trimming. */
export const MAX_QUOTE_CHARS: number;
export function createChat(deps: { api: ChatApi; newId: () => string; now: () => Date; urls?: { createObjectURL(blob: Blob): string; revokeObjectURL(url: string): void }; fits?: (text: string) => boolean; blank?: () => boolean; held?: () => boolean; sending?: () => void; placed?: (at: { start: number; end: number }) => Promise<string | null>; fileKey?: () => number; keyed?: (key: string) => void; arriving?: () => boolean }): ChatController;
export function view(state: ChatState, ctx: ViewContext, options?: { thread?: boolean; started?: (row: { id: unknown; pageId?: string }) => boolean; positions?: { key: string; after: number | null }[] }): Screen;
export function formatStamp(iso: string, ctx: ViewContext): string;
export function titleOf(markdown: string): string;
/** The plain text of an answer, collapsed to single spaces, for the reply bar and quote. */
export function plainTextOf(markdown: string): string;
/** A quote cut to the limit, trimmed at both ends. */
export function quoteOf(text: string): string;
export function startTarget(webApp: { initDataUnsafe?: { start_param?: unknown } } | null, hash: string): string | null;
/** The launch redirect for this Mini App session: the start_param page once, skipped when the same start_param was already started; null when storage is absent or refuses. */
export function launchTarget(
  webApp: { initDataUnsafe?: { start_param?: unknown; auth_date?: unknown } } | null,
  hash: string,
  storage: { getItem(key: string): string | null; setItem(key: string, value: string): void } | undefined,
): string | null;
/** Where a message the chat could not send before the details form waits, in sessionStorage only. */
export const DRAFT_KEY: string;
/** Where an answer page leaves the follow-up for the chat, in sessionStorage only. */
export const FOLLOWUP_KEY: string;
/** Marks that the chat opened an answer page, so the page's Back button returns through history. */
export const FROM_CHAT_KEY: string;
/** Marks which start_param page the launch redirect was taken for in this Mini App session. */
export const STARTED_KEY: string;
/** Marks an answer page opened from the chat; false for any other link, a malformed page id, or when storage is absent or refuses. */
export function markFromChat(storage: { setItem(key: string, value: string): void } | undefined, href: string): boolean;
/** Hides the chat's Back button now and again on every pageshow, including a bfcache restore. */
export function hideBackOnPageshow(
  webApp: { BackButton?: { hide?: () => void } } | null,
  target: { addEventListener?: (type: string, listener: () => void) => void } | null,
): void;
/**
 * Hands a kept follow-up to a loaded chat: sends it with its page, puts its text into the field at today's limit,
 * or returns the entry to keep while the chat is not ready.
 */
export function deliverFollowUp(
  chat: Pick<ChatController, 'state' | 'send'> & Partial<Pick<ChatController, 'keep' | 'addUnsent'>>,
  entry: { pageId: string; text: string; reply?: ChatReplyDraft } | null,
  field: { value: string },
): Promise<{ pageId: string; text: string } | null>;
/**
 * Reads and clears the follow-up an answer page stored before sending the reader to the chat. The entry is removed
 * before it is parsed, so a reload never sends it twice. Null when storage is absent, the entry is missing, malformed
 * or outside the limits.
 */
export function takeFollowUp(storage: { getItem(key: string): string | null; removeItem(key: string): void } | undefined): { pageId: string; text: string; quote?: { start: number; end: number } } | null;
export function initials(title: string): string;
export function submitFrom(chat: Pick<ChatController, 'state' | 'send'>, field: { value: string }, mentions?: NamedPick[]): boolean;
export function icon(name: string, size?: number, width?: string): ViewNode;
export function restoreDraft(field: { value: string }, draft: { text: string } | null): boolean;
export function swapSheet(layer: { querySelector(selector: string): { scrollTop: number } | null; replaceChildren(...nodes: unknown[]): void }, nodes: unknown[]): void;
