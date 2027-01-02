/** A node of the parsed answer: text, or an element with attributes and children. */
export type PageNode = string | { tag: string; attrs?: Record<string, string>; children?: PageNode[] };

/** The part of a DOM Document that mount uses, so the tree can be built without a browser. */
export interface MountDocument {
  createElement(tag: string): MountElement;
  createElementNS(namespace: string, tag: string): MountElement;
  createTextNode(text: string): MountNode;
}

export interface MountNode {
  readonly nodeType?: number;
}

export interface MountElement extends MountNode {
  setAttribute(name: string, value: string): void;
  appendChild(child: MountNode): MountNode;
}

/** The Markdown as a tree: a lead section, then one card per h1, h2 or bold-only paragraph. */
export function parse(markdown: string, cited?: { sources?: Array<{ title: string; url: string; ours?: true }>; marks?: Array<{ at: number; n: number }> }): PageNode[];

/** The tree of the answer screen: the title, the date, the cards and the footer saying how long the answer is kept. */
export function answerTree(
  answer: { question: string; createdAt: string; removeAt: string; markdown: string; sources?: Array<{ title: string; url: string; ours?: true }>; marks?: Array<{ at: number; n: number }> },
  locale: string | undefined,
  timeZone?: string,
): PageNode[];

/** Reads and clears the chat's mark on arrival: true when the chat opened this answer page; false when it did not or storage is absent or refuses. */
export function takeFromChat(storage: { getItem(key: string): string | null; removeItem(key: string): void } | undefined, pageId: string): boolean;

/** Goes back to the chat: history when the chat marked that it opened this answer page, otherwise replaces with /app and the launch hash. */
export function backToChat(input: {
  fromChat: boolean;
  hash: string;
  back: () => void;
  replace: (url: string) => void;
}): void;

/** The value that starts the app at a link it may show, as `startValue` of the server makes it; null when it has none. */
export function startOf(address: string): string | null;

/** Stores the follow-up and replaces the location with the chat and the launch hash: 'sent', 'empty' when there is nothing to send, or 'refused' when storage is absent or refuses it. */
export function submitFollowUp(
  storage: { setItem(key: string, value: string): void } | undefined,
  pageId: string,
  value: string,
  hash: string,
  replace?: (url: string) => void,
  quote?: { start: number; end: number },
): 'sent' | 'empty' | 'refused';

/** Where the follow-up composer leaves the question for the chat, in sessionStorage only. */
export const FOLLOWUP_KEY: string;
/** Where the chat marks the answer page it opened, for the Back button. */
export const FROM_CHAT_KEY: string;

/** The trimmed follow-up entry for one page, or null when the field is empty, over the limit or the page id is malformed. */
export function followUpEntry(pageId: string, value: string, quote?: { start: number; end: number }): { pageId: string; text: string; quote?: { start: number; end: number } } | null;

/** Builds the DOM for a tree; a tag or attribute outside the allowlist throws. */
export function mount(doc: MountDocument, node: PageNode): MountNode;

/** A date in the reader's locale and time zone; the time of day only when asked for. Empty for an invalid date. */
export function formatDate(iso: string, locale: string | undefined, timeZone: string | undefined, withTime: boolean): string;
