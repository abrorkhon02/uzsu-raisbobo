// A small stand-in for the browser DOM, enough to boot a real Mini App module from its shell and drive it.

type Listener = (event: FakeEvent) => void;

export interface FakeEvent {
  type: string;
  target: unknown;
  key?: string;
  deltaY?: number;
  shiftKey?: boolean;
  isComposing?: boolean;
  detail?: number;
  relatedTarget?: unknown;
  pointerType?: string;
  isPrimary?: boolean;
  clientX?: number;
  clientY?: number;
  timeStamp?: number;
  preventDefault(): void;
  stopPropagation(): void;
  stopImmediatePropagation(): void;
}

class Style {
  private props = new Map<string, string>();
  height = '';
  marginTop = '';
  marginBottom = '';
  opacity = '';
  animation = '';
  animationDelay = '';
  top = '';
  bottom = '';
  left = '';
  right = '';
  display = '';
  transform = '';
  copy(): Style {
    return Object.assign(new Style(), this, { props: new Map(this.props) });
  }
  setProperty(name: string, value: string): void {
    this.props.set(name, value);
  }
  removeProperty(name: string): string {
    const old = this.props.get(name) ?? '';
    this.props.delete(name);
    return old;
  }
  getPropertyValue(name: string): string {
    return this.props.get(name) ?? '';
  }
}

export class FakeNode {
  readonly nodeType: number;
  parentNode: FakeElement | null = null;
  childNodes: FakeNode[] = [];
  constructor(nodeType: number) {
    this.nodeType = nodeType;
  }
  get parentElement(): FakeElement | null {
    return this.parentNode;
  }
  get previousElementSibling(): FakeElement | null {
    const parent = this.parentNode;
    if (parent === null) return null;
    const at = parent.childNodes.indexOf(this);
    for (let k = at - 1; k >= 0; k -= 1) {
      const node = parent.childNodes[k];
      if (node !== undefined && node.nodeType === 1) return node as FakeElement;
    }
    return null;
  }

  get nextElementSibling(): FakeElement | null {
    const siblings = this.parentNode?.childNodes ?? [];
    const after = siblings.slice(siblings.indexOf(this) + 1);
    return (after.find((node) => node.nodeType === 1) as FakeElement | undefined) ?? null;
  }

  get firstElementChild(): FakeElement | null {
    return this.children[0] ?? null;
  }

  get lastElementChild(): FakeElement | null {
    return this.children.at(-1) ?? null;
  }

  get lastChild(): FakeNode | null {
    return this.childNodes.at(-1) ?? null;
  }

  /** As in a browser: a string becomes a text. */
  append(...nodes: (FakeNode | string)[]): void {
    for (const node of nodes) this.appendChild(typeof node === 'string' ? new FakeText(node) : node);
  }
  prepend(...nodes: (FakeNode | string)[]): void {
    const first = this.childNodes[0] ?? null;
    for (const node of nodes) this.insertBefore(typeof node === 'string' ? new FakeText(node) : node, first);
  }
  get children(): FakeElement[] {
    return this.childNodes.filter((node): node is FakeElement => node.nodeType === 1);
  }
  appendChild<T extends FakeNode>(child: T): T {
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this as unknown as FakeElement;
    this.childNodes.push(child);
    return child;
  }
  insertBefore<T extends FakeNode>(child: T, ref: FakeNode | null): T {
    if (ref === null) return this.appendChild(child);
    if (!this.childNodes.includes(ref)) return this.appendChild(child);
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this as unknown as FakeElement;
    // Read once the child is out: one that stood before `ref` has moved it up by one.
    this.childNodes.splice(this.childNodes.indexOf(ref), 0, child);
    return child;
  }
  removeChild<T extends FakeNode>(child: T): T {
    const at = this.childNodes.indexOf(child);
    if (at >= 0) {
      // As in a browser, one that is taken out loses the focus, also when it is put back at once.
      if (child.nodeType === 1) {
        const element = child as unknown as FakeElement;
        if (element.contains(element.ownerDocument.activeElement)) element.ownerDocument.activeElement = element.ownerDocument.body;
      }
      this.childNodes.splice(at, 1);
      child.parentNode = null;
    }
    return child;
  }
  cloneNode(deep = false): FakeNode {
    const copy = Object.assign(Object.create(Object.getPrototypeOf(this) as object) as FakeNode, this, { parentNode: null, childNodes: [] });
    if (deep) for (const child of this.childNodes) copy.appendChild(child.cloneNode(true));
    return copy;
  }
  replaceChildren(...nodes: (FakeNode | string)[]): void {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    this.append(...nodes);
  }
}

export class FakeText extends FakeNode {
  data: string;
  constructor(data: string) {
    super(3);
    this.data = data;
  }
  get textContent(): string {
    return this.data;
  }
  set textContent(value: string) {
    this.data = value;
  }
}

class TokenList {
  constructor(private readonly el: FakeElement) {}
  private tokens(): string[] {
    return (this.el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
  }
  private write(tokens: string[]): void {
    this.el.setAttribute('class', tokens.join(' '));
  }
  contains(token: string): boolean {
    return this.tokens().includes(token);
  }
  add(...tokens: string[]): void {
    const list = this.tokens();
    for (const token of tokens) {
      for (const piece of token.split(/\s+/).filter(Boolean)) if (!list.includes(piece)) list.push(piece);
    }
    this.write(list);
  }
  remove(...tokens: string[]): void {
    const drop = new Set(tokens.flatMap((token) => token.split(/\s+/).filter(Boolean)));
    this.write(this.tokens().filter((token) => !drop.has(token)));
  }
  toggle(token: string, force?: boolean): boolean {
    const has = this.contains(token);
    const on = force === undefined ? !has : force;
    if (on !== has) {
      if (on) this.add(token);
      else this.remove(token);
    }
    return on;
  }
}

/** A selector of compounds, each inside the one before it, as `.field input`. */
function matchesPath(el: FakeElement, sel: string): boolean {
  const parts = sel.split(/\s+(?![^[]*\])/);
  if (!matchesCompound(el, parts.pop() ?? '')) return false;
  let up = el.parentElement;
  for (const part of parts.reverse()) {
    while (up !== null && !matchesCompound(up, part)) up = up.parentElement;
    if (up === null) return false;
    up = up.parentElement;
  }
  return true;
}

function matchesCompound(el: FakeElement, sel: string): boolean {
  if (sel === '') return false;
  let rest = sel;
  const tag = /^[a-zA-Z][\w-]*/.exec(rest)?.[0];
  if (tag !== undefined) {
    if (el.tagName.toUpperCase() !== tag.toUpperCase()) return false;
    rest = rest.slice(tag.length);
  }
  while (rest.length > 0) {
    if (rest.startsWith(':not(:disabled)')) {
      if (el.disabled) return false;
      rest = rest.slice(':not(:disabled)'.length);
    } else if (rest.startsWith(':focus-visible')) {
      // The ring of the keyboard: here every focus shows it.
      if (el.ownerDocument.activeElement !== el) return false;
      rest = rest.slice(':focus-visible'.length);
    } else if (rest.startsWith('.')) {
      const match = /^\.([\w-]+)/.exec(rest);
      if (match === null || !el.classList.contains(match[1] ?? '')) return false;
      rest = rest.slice(match[0].length);
    } else if (rest.startsWith('#')) {
      const match = /^#([\w-]+)/.exec(rest);
      if (match === null || el.id !== match[1]) return false;
      rest = rest.slice(match[0].length);
    } else if (rest.startsWith('[')) {
      const match = /^\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/.exec(rest);
      if (match === null) return false;
      const name = match[1] ?? '';
      const expected = match[2] ?? match[3] ?? match[4];
      if (!el.hasAttribute(name)) return false;
      if (expected !== undefined && el.getAttribute(name) !== expected) return false;
      rest = rest.slice(match[0].length);
    } else return false;
  }
  return true;
}

export class FakeElement extends FakeNode {
  tagName: string;
  readonly ownerDocument: FakeDocument;
  readonly attrs = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly style = new Style();
  /** Whether it stands in the page, under its body. */
  get isConnected(): boolean {
    return this.ownerDocument.body.contains(this);
  }
  classList: TokenList;
  readonly listeners = new Map<string, Listener[]>();
  /** Those that hear an event on its way down, before the element it is meant for. */
  readonly capturing = new Map<string, Listener[]>();
  /** The list's content height follows what is mounted, when a test says how. */
  measure: (() => number) | null = null;
  private height = 0;
  private position = 0;
  get scrollHeight(): number {
    return this.measure !== null ? this.measure() : (this.ownerDocument.layout?.(this) ?? this.height);
  }
  set scrollHeight(value: number) {
    this.height = value;
  }
  /** Clamped to the scrollable range, as a browser does. */
  get scrollTop(): number {
    return Math.min(this.position, Math.max(0, this.scrollHeight - this.clientHeight));
  }
  set scrollTop(value: number) {
    this.position = Math.max(0, Math.min(value, Math.max(0, this.scrollHeight - this.clientHeight)));
  }
  clientHeight = 0;
  scrollWidth = 0;
  offsetWidth = 0;
  private drawn = 0;
  get offsetHeight(): number {
    return this.ownerDocument.layout?.(this) ?? this.drawn;
  }
  set offsetHeight(value: number) {
    this.drawn = value;
  }
  private typed = '';
  selectionStart = 0;
  selectionEnd = 0;
  /** As in a browser: a new value leaves the caret at its end. */
  get value(): string {
    return this.typed;
  }
  set value(value: string) {
    this.typed = value;
    this.selectionStart = value.length;
    this.selectionEnd = value.length;
  }
  setSelectionRange(start: number, end: number): void {
    this.selectionStart = start;
    this.selectionEnd = end;
  }
  /** As in a browser: the property and the attribute are one, and a control that is disabled loses the focus. */
  get disabled(): boolean {
    return this.hasAttribute('disabled');
  }
  set disabled(value: boolean) {
    if (value) this.setAttribute('disabled', '');
    else this.removeAttribute('disabled');
  }
  /** As in a browser: the attribute when it is there, else 0 for a control and -1 for anything else. */
  get tabIndex(): number {
    const value = this.attrs.get('tabindex');
    if (value !== undefined) return Number(value);
    return ['BUTTON', 'TEXTAREA', 'A'].includes(this.tagName) ? 0 : -1;
  }
  remove(): void {
    this.parentNode?.removeChild(this);
  }
  /** As in a browser: the property and the attribute are one. */
  get inert(): boolean {
    return this.hasAttribute('inert');
  }
  set inert(value: boolean) {
    if (value) this.setAttribute('inert', '');
    else this.removeAttribute('inert');
  }
  /** What a canvas draws into, when a test says so. */
  getContext(_kind: string): unknown {
    return this.ownerDocument.canvas;
  }
  constructor(doc: FakeDocument, tagName: string) {
    super(1);
    this.ownerDocument = doc;
    this.tagName = tagName;
    this.classList = new TokenList(this);
  }
  /** As in a browser: the copy has its own attributes, data, style and classes, and no listeners. */
  override cloneNode(deep = false): FakeNode {
    const copy = super.cloneNode(deep) as FakeElement;
    return Object.assign(copy, { attrs: new Map(this.attrs), dataset: { ...this.dataset }, style: this.style.copy(), classList: new TokenList(copy), listeners: new Map(), capturing: new Map() });
  }
  get id(): string {
    return this.attrs.get('id') ?? '';
  }
  /** As in a browser: the attribute, which a copy keeps. */
  get placeholder(): string {
    return this.attrs.get('placeholder') ?? '';
  }
  set placeholder(value: string) {
    this.setAttribute('placeholder', value);
  }
  get className(): string {
    return this.attrs.get('class') ?? '';
  }
  set className(value: string) {
    this.setAttribute('class', value);
  }
  get hidden(): boolean {
    return this.hasAttribute('hidden');
  }
  set hidden(value: boolean) {
    if (value) this.setAttribute('hidden', '');
    else this.removeAttribute('hidden');
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
    if (name === 'disabled' && this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body;
    if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_all, letter: string) => letter.toUpperCase());
      this.dataset[key] = String(value);
    }
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_all, letter: string) => letter.toUpperCase());
      delete this.dataset[key];
    }
  }
  get textContent(): string {
    return this.childNodes.map((node) => (node.nodeType === 3 ? (node as FakeText).data : (node as FakeElement).textContent)).join('');
  }
  set textContent(value: string) {
    this.replaceChildren(new FakeText(value));
  }
  contains(node: FakeNode | null): boolean {
    let cur: FakeNode | null = node;
    while (cur !== null) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  addEventListener(type: string, listener: Listener, options?: unknown): void {
    const heard = options === true ? this.capturing : this.listeners;
    heard.set(type, [...(heard.get(type) ?? []), listener]);
  }
  removeEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      list.filter((item) => item !== listener),
    );
  }
  focus(_options?: unknown): void {
    if (this.disabled) return;
    this.ownerDocument.activeElement = this;
  }
  blur(): void {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body;
  }
  click(): void {
    fire(this, 'click');
  }
  scrollTo(options: { top?: number } | number, y?: number): void {
    this.scrollTop = typeof options === 'number' ? (y ?? 0) : (options.top ?? this.scrollTop);
  }
  getBoundingClientRect(): { top: number; left: number; right: number; bottom: number; width: number; height: number } {
    return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
  matches(selector: string): boolean {
    return selector.split(',').some((part) => matchesPath(this, part.trim()));
  }
  closest(selector: string): FakeElement | null {
    if (this.matches(selector)) return this;
    let parent = this.parentElement;
    while (parent !== null) {
      if (parent.matches(selector)) return parent;
      parent = parent.parentElement;
    }
    return null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

/** A range from a place in one text to a place in a later one of `root`. */
export class FakeRange {
  constructor(
    private readonly root: FakeElement,
    readonly startContainer: FakeText,
    readonly startOffset: number,
    readonly endContainer: FakeText,
    readonly endOffset: number,
  ) {}
  private texts(): FakeText[] {
    const walk = (node: FakeNode): FakeText[] => (node.nodeType === 3 ? [node as FakeText] : node.childNodes.flatMap(walk));
    return walk(this.root);
  }
  intersectsNode(node: FakeNode): boolean {
    const all = this.texts();
    const at = all.indexOf(node as FakeText);
    return at >= all.indexOf(this.startContainer) && at <= all.indexOf(this.endContainer);
  }
  toString(): string {
    return this.texts()
      .filter((node) => this.intersectsNode(node))
      .map((node) => node.data.slice(node === this.startContainer ? this.startOffset : 0, node === this.endContainer ? this.endOffset : node.data.length))
      .join('');
  }
  cloneRange(): FakeRange {
    return new FakeRange(this.root, this.startContainer, this.startOffset, this.endContainer, this.endOffset);
  }
  getBoundingClientRect(): { top: number; left: number; right: number; bottom: number; width: number; height: number } {
    return this.root.getBoundingClientRect();
  }
}

export class FakeSelection {
  constructor(
    private readonly doc: FakeDocument,
    private range: FakeRange | null,
  ) {}
  get rangeCount(): number {
    return this.range === null ? 0 : 1;
  }
  get isCollapsed(): boolean {
    return this.range === null;
  }
  get anchorNode(): FakeText | null {
    return this.range?.startContainer ?? null;
  }
  getRangeAt(): FakeRange {
    return this.range!;
  }
  toString(): string {
    return this.range?.toString() ?? '';
  }
  /** As in a browser: the change is told after the press that made it. */
  removeAllRanges(): void {
    if (this.range === null) return;
    this.range = null;
    queueMicrotask(() => fire(this.doc.body, 'selectionchange'));
  }
}

export class FakeDocument {
  readonly documentElement = new FakeElement(this, 'HTML');
  readonly body = new FakeElement(this, 'BODY');
  private focused: FakeElement = this.body;
  /** A focused element that leaves the page hands focus back to the body. */
  get activeElement(): FakeElement {
    return this.body.contains(this.focused) ? this.focused : this.body;
  }
  set activeElement(element: FakeElement) {
    this.focused = element;
  }
  readonly listeners = new Map<string, Listener[]>();
  readonly byId = new Map<string, FakeElement>();
  /** How high an element's content is, when a test says how; undefined leaves the element's own value. */
  layout: ((element: FakeElement) => number | undefined) | null = null;
  /** The drawing context of every canvas, when a test listens to what is drawn. */
  canvas: unknown = null;
  make(tag: string, attrs: Record<string, string> = {}): FakeElement {
    const element = new FakeElement(this, tag.toUpperCase());
    for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value);
    if (attrs.id !== undefined) this.byId.set(attrs.id, element);
    return element;
  }
  /** One from the shell, else one a script has put in the page. */
  getElementById(id: string): FakeElement | null {
    return this.byId.get(id) ?? this.body.querySelector(`#${id}`);
  }
  createElement(tag: string): FakeElement {
    return new FakeElement(this, tag.toUpperCase());
  }
  createElementNS(_ns: string, tag: string): FakeElement {
    return new FakeElement(this, tag);
  }
  createTextNode(text: string): FakeText {
    return new FakeText(text);
  }
  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      list.filter((item) => item !== listener),
    );
  }
  /** The selected words, when a test selects some. */
  selection: FakeSelection | null = null;
  getSelection(): FakeSelection | null {
    return this.selection;
  }
}

export function fire(target: FakeElement, type: string, extra: Partial<FakeEvent> = {}): void {
  let stopped = false;
  let held = false;
  const event: FakeEvent = {
    type,
    target,
    preventDefault() {},
    stopPropagation() {
      held = true;
    },
    stopImmediatePropagation() {
      stopped = true;
    },
    ...extra,
  };
  const run = (listeners: Listener[]): void => {
    for (const listener of listeners) if (!stopped) listener(event);
  };
  const path: FakeElement[] = [];
  for (let cur: FakeNode | null = target; cur !== null; cur = cur.parentNode) if (cur.nodeType === 1) path.push(cur as FakeElement);
  for (const element of [...path].reverse()) if (!held) run(element.capturing.get(type) ?? []);
  for (const element of path) if (!held) run(element.listeners.get(type) ?? []);
  if (!held) run(target.ownerDocument.listeners.get(type) ?? []);
}

/** What the browser does on a press before the click: the control takes the focus, unless the page holds that back. */
export function pressDown(target: FakeElement): void {
  let held = false;
  fire(target, 'mousedown', { preventDefault: () => (held = true) });
  if (!held) target.focus();
}
