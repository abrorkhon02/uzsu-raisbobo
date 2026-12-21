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

/** Builds the DOM for a tree; a tag or attribute outside the allowlist throws. */
export function mount(doc: MountDocument, node: PageNode): MountNode;

/** A date in the reader's locale and time zone; the time of day only when asked for. Empty for an invalid date. */
export function formatDate(iso: string, locale: string | undefined, timeZone: string | undefined, withTime: boolean): string;
