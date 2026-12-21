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
export function parse(markdown: string): PageNode[];

/** The tree of the answer screen: the title, the date, the cards and the footer saying how long the answer is kept. */
export function answerTree(
  answer: { question: string; createdAt: string; removeAt: string; markdown: string },
  locale: string | undefined,
  timeZone?: string,
): PageNode[];

/** Whether a referrer is the /app chat of this origin, the entry a back tap should return to through history. */
export function cameFromChat(referrer: string, origin: string): boolean;

/** Goes back to the chat: history when the previous entry is this origin's /app, otherwise replaces with /app and the launch hash. */
export function backToChat(input: { referrer: string; origin: string; hash: string; back: () => void; replace: (url: string) => void }): void;

/** Where the follow-up composer leaves the question for the chat, in sessionStorage only. */
export const FOLLOWUP_KEY: string;

/** The trimmed follow-up entry for one page, or null when the field is empty, over the limit or the page id is malformed. */
export function followUpEntry(pageId: string, value: string): { pageId: string; text: string } | null;

/** Stores the follow-up in sessionStorage for the chat, never in a URL; false when there is nothing to store or storage refuses. */
export function storeFollowUp(storage: { setItem(key: string, value: string): void }, pageId: string, value: string): boolean;

/** Builds the DOM for a tree; a tag or attribute outside the allowlist throws. */
export function mount(doc: MountDocument, node: PageNode): MountNode;

/** A date in the reader's locale and time zone; the time of day only when asked for. Empty for an invalid date. */
export function formatDate(iso: string, locale: string | undefined, timeZone: string | undefined, withTime: boolean): string;
