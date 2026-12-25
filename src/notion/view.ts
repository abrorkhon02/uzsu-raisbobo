import { redactAddresses } from '../format/cardAddresses';
import type { Clock } from '../clock';
import { logError, type Logger } from '../logger';
import { registeredCountry } from '../register/country';
import type { AnswerRank, KnowledgeWorkspace, Store } from '../store/types';
import { truncate } from '../text';
import { blocksToText } from './blocks';
import { shapeBlocks, type Block, type Resolve } from './shape';
import type { KnowledgeSource } from './sync';
import { NotionError, type NotionBlockNode, type NotionTreeNode } from './types';

// The Notion pages as the app shows them: what a branch holds, who may read what of it, and one page. Read live from
// Notion and kept in memory only.

const FRESH_MS = 10 * 60 * 1000;
/** A page read at least this long after its edit time stays good for a day while that edit time is unchanged. */
const SETTLED_MS = 2 * 60 * 1000;
/** How long a kept tree or page is served when Notion does not answer. */
const KEPT_MS = 24 * 60 * 60 * 1000;
/** After a failed read Notion is left alone this long, so a broken one does not hold its queue. */
const RETRY_MS = 30 * 1000;
const BLOCKS_MAX = 600;
const LINE_MAX = 120;
const FOUND_MAX = 20;
const WORDS_A_MINUTE = 200;

const BRANCHES: readonly KnowledgeWorkspace[] = ['DE', 'UK'];
const BRANCH_NAMES: Readonly<Record<KnowledgeWorkspace, string>> = { DE: 'Germany', UK: 'UK' };

export interface Card {
  id: string;
  title: string;
  icon: string | null;
  draft?: true;
  line: string;
  edited: string;
  /** It holds others: `pages_group` opens it. */
  group?: true;
}

interface Group {
  id: string;
  title: string;
  icon: string | null;
  draft?: true;
  count: number;
  kind: 'pages' | 'rows';
}

interface ShownBranch {
  key: KnowledgeWorkspace;
  name: string;
  stale?: true;
  /** Nothing of this branch can be shown now, though another one can. */
  down?: true;
  home: Card | null;
  groups: Group[];
  pages: Card[];
}

interface Prop {
  name: string;
  type: string;
  text: string;
  url?: string;
}

interface ShownPage {
  id: string;
  title: string;
  icon: string | null;
  draft?: true;
  url: string;
  edited: string;
  minutes: number;
  back: { id: string; title: string } | null;
  next: { id: string; title: string; icon: string | null } | null;
  props: Prop[];
  blocks: Block[];
  cut?: true;
}

/** Who asks: the rank they hold now. */
export interface PageReader {
  userId: number;
  rank: AnswerRank;
}

type Down = { state: 'down' };
/** Answers alike for a page of another branch, one kept for others, an unknown and a removed one. */
export type Closed = 'closed';

const DRAFT_MARK = /\s*\[(?:pending|draft, not confirmed)\]/gi;

/** A title without the marks people write on what is not final. */
function nameOf({ title }: Pick<NotionTreeNode, 'title'>): { title: string; draft?: true } {
  const clean = title.replace(DRAFT_MARK, '');
  return { title: clean.replace(/\s+/g, ' ').trim(), ...(clean === title ? {} : { draft: true as const }) };
}

/** The databases that say who holds which account. They and everything below them open for the exec rank only. */
const isExecDatabase = (node: NotionTreeNode): boolean => node.kind === 'database' && nameOf(node).title.toLowerCase() === 'access register';

/**
 * Whether only execs may read this one. So is what cannot be placed: below a database that was not listed, or with a
 * parent Notion does not tell, it may belong to an exec one.
 */
function isExecOnly(node: NotionTreeNode, nodes: ReadonlyMap<string, NotionTreeNode>): boolean {
  const passed = new Set<string>();
  for (let at = node; !passed.has(at.id); ) {
    if (isExecDatabase(at)) return true;
    passed.add(at.id);
    const { parent } = at;
    if (parent.type === 'workspace') return false;
    if (parent.type === 'unknown') return true;
    const above = nodes.get(parent.id);
    if (above === undefined) return parent.type === 'database';
    at = above;
  }
  return true;
}

const isStart = (title: string): boolean => title.toLowerCase() === 'start here';
const byTitle = (a: string, b: string): number => Number(isStart(b)) - Number(isStart(a)) || a.localeCompare(b, 'en', { numeric: true });
const dayOf = ({ values }: NotionTreeNode): string => (values.find(({ start, name }) => start !== undefined && /^(date|when)\b/i.test(name)) ?? values.find(({ start }) => start !== undefined))?.start ?? '';
const time = (iso: string): number => Date.parse(iso) || 0;

/** The text of a page without the lines that only name its sub pages. */
const ownLines = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.replace(/^\[[ x]\] /, '').trim())
    .filter((line) => line !== '' && !line.startsWith('Page: '));

const shortLine = (text: string): string => truncate(redactAddresses(text).replaceAll('[email]', '').replace(/\s+/g, ' ').trim(), LINE_MAX);

/** What one kind of reader sees of a branch. Everything a call answers comes from here, so what is closed to them is in no list, count, search or link. */
class BranchView {
  private readonly open: ReadonlyMap<string, NotionTreeNode>;
  private readonly below = new Map<string, NotionTreeNode[]>();
  private readonly shown = new Set<string>();
  /** The one page that holds the others. */
  private readonly topId: string | undefined;

  constructor(
    private readonly nodes: ReadonlyMap<string, NotionTreeNode>,
    private readonly texts: ReadonlyMap<string, string>,
    exec: boolean,
  ) {
    this.open = new Map([...nodes].filter(([, node]) => exec || !isExecOnly(node, nodes)));
    const children = new Map<string, NotionTreeNode[]>();
    for (const node of this.open.values()) if ('id' in node.parent) children.set(node.parent.id, [...(children.get(node.parent.id) ?? []), node]);
    const judged = new Set<string>();
    const judge = (node: NotionTreeNode): boolean => {
      if (judged.has(node.id)) return this.shown.has(node.id);
      judged.add(node.id);
      const held = (children.get(node.id) ?? []).filter(judge);
      if (held.length > 0) this.below.set(node.id, held.sort((a, b) => this.inOrder(node, a, b)));
      if (held.length > 0 || (node.kind === 'page' && this.saysSomething(node))) this.shown.add(node.id);
      return this.shown.has(node.id);
    };
    for (const node of this.open.values()) judge(node);
    this.topId = this.findTop();
  }

  private inOrder(holder: NotionTreeNode, a: NotionTreeNode, b: NotionTreeNode): number {
    return (holder.kind === 'database' ? time(dayOf(b)) - time(dayOf(a)) : 0) || byTitle(nameOf(a).title, nameOf(b).title);
  }

  /** A page the sync has not read yet counts as one with a text. */
  private saysSomething(node: NotionTreeNode): boolean {
    const text = this.texts.get(node.id);
    return text === undefined || text.trim() !== '' || this.props(node).some(({ type, text: said }) => type !== 'checkbox' || said === 'Yes');
  }

  private get list(): NotionTreeNode[] {
    return [...this.shown].map((id) => this.open.get(id)!);
  }

  private holderOf({ parent }: NotionTreeNode): NotionTreeNode | undefined {
    return 'id' in parent && this.shown.has(parent.id) ? this.open.get(parent.id) : undefined;
  }

  private get roots(): NotionTreeNode[] {
    return this.list.filter((node) => this.holderOf(node) === undefined);
  }

  private findTop(): string | undefined {
    const size = (node: NotionTreeNode): number => this.items(node.id).reduce((sum, item) => sum + 1 + size(item), 0);
    return this.roots.find((node) => node.kind === 'page' && this.isGroup(node) && size(node) * 2 >= this.shown.size - 1)?.id;
  }

  private isGroup(node: NotionTreeNode): boolean {
    return this.below.has(node.id);
  }

  private items(id: string): NotionTreeNode[] {
    return this.below.get(id) ?? [];
  }

  /** What stands right below the top page. */
  private get first(): NotionTreeNode[] {
    return [...(this.topId === undefined ? [] : this.items(this.topId)), ...this.roots.filter(({ id }) => id !== this.topId)].sort((a, b) => byTitle(nameOf(a).title, nameOf(b).title));
  }

  private line(node: NotionTreeNode): string {
    if (node.parent.type === 'database') {
      const { values } = node;
      const day = dayOf(node);
      const said = [
        values.find(({ start }) => day !== '' && start === day),
        values.find(({ name, type }) => /\b(city|location|place)\b/i.test(name) && type !== 'relation'),
        values.find(({ type }) => type === 'status') ?? values.find(({ name, type }) => type === 'select' && /\bstatus\b/i.test(name)),
      ].flatMap((value) => shortLine(value?.text ?? '') || []);
      if (said.length > 0) return truncate(said.join(' · '), LINE_MAX);
    }
    const line = ownLines(this.texts.get(node.id) ?? '').find((each) => each !== node.title) ?? '';
    return shortLine(/^.*?[.!?](?=\s|$)/.exec(redactAddresses(line))?.[0] ?? line);
  }

  private card(node: NotionTreeNode): Card {
    return { id: node.id, ...nameOf(node), icon: node.icon, line: this.line(node), edited: node.lastEditedTime.toISOString(), ...(this.isGroup(node) ? { group: true as const } : {}) };
  }

  private props({ values }: NotionTreeNode): Prop[] {
    return values.flatMap(({ name, type, text, url, pages }) => {
      const said = pages === undefined ? text : pages.flatMap((id) => (this.open.has(id) ? nameOf(this.open.get(id)!).title : '') || []).join(', ');
      return said === '' ? [] : [{ name, type, text: said, ...(url === undefined ? {} : { url }) }];
    });
  }

  overview(): Pick<ShownBranch, 'home' | 'groups' | 'pages'> {
    const { first } = this;
    const home = [...first, ...this.list].find((node) => node.kind === 'page' && isStart(nameOf(node).title));
    return {
      home: home === undefined ? null : this.card(home),
      groups: first
        .filter((node) => this.isGroup(node))
        .map((node) => ({ id: node.id, ...nameOf(node), icon: node.icon, count: this.items(node.id).length, kind: node.kind === 'database' ? ('rows' as const) : ('pages' as const) }))
        .sort((a, b) => b.count - a.count),
      pages: first.filter((node) => !this.isGroup(node)).map((node) => this.card(node)),
    };
  }

  group(id: string): { title: string; icon: string | null; draft?: true; page?: string; items: Card[] } | null {
    const node = this.open.get(id);
    if (node === undefined || !this.isGroup(node)) return null;
    const text = this.texts.get(id);
    const hasText = node.kind === 'page' && (text === undefined || ownLines(text).length > 0);
    return { ...nameOf(node), icon: node.icon, ...(hasText ? { page: id } : {}), items: this.items(id).map((item) => this.card(item)) };
  }

  /** The cards that hold every one of these words: in the title, and only in the text. */
  search(words: readonly string[]): { titles: Card[]; texts: Card[] } {
    const holds = (text: string): boolean => {
      const read = plain(text);
      return words.every((word) => read.includes(word));
    };
    const found = this.list.filter(({ id }) => id !== this.topId).sort((a, b) => byTitle(nameOf(a).title, nameOf(b).title));
    const titles = found.filter((node) => holds(nameOf(node).title));
    const texts = found.filter((node) => !titles.includes(node) && holds(`${nameOf(node).title}\n${this.texts.get(node.id) ?? ''}`));
    return { titles: titles.map((node) => this.card(node)), texts: texts.map((node) => this.card(node)) };
  }

  page(id: string): NotionTreeNode | null {
    const node = this.open.get(id);
    return node?.kind === 'page' ? node : null;
  }

  /** What the sync stored of a page, or its properties when that is empty; null for a page it has not read yet. */
  storedWords(node: NotionTreeNode): string | null {
    const text = this.texts.get(node.id);
    return text === undefined ? null : this.wordsOf(node, text);
  }

  wordsOf(node: NotionTreeNode, text: string): string {
    return text.trim() === '' ? this.props(node).map(({ name, text: said }) => `${name}: ${said}`).join('\n') : text;
  }

  private readonly resolve: Resolve = (id) => {
    const node = this.open.get(id);
    if (node === undefined) return this.nodes.has(id) ? 'closed' : null;
    if (node.kind === 'database' && !this.shown.has(id)) return null;
    return { title: nameOf(node).title, icon: node.icon, group: node.kind === 'database' };
  };

  /** The page to go on to: the first one below this one, else the one after it in its list. */
  private after(node: NotionTreeNode): NotionTreeNode | undefined {
    const holder = this.holderOf(node);
    const pagesOf = (nodes: readonly NotionTreeNode[]): NotionTreeNode[] => nodes.filter(({ kind }) => kind === 'page');
    if (this.isGroup(node)) return pagesOf(this.items(node.id))[0];
    const beside = holder === undefined || holder.id === this.topId ? this.first.filter((each) => !this.isGroup(each)) : pagesOf(this.items(holder.id));
    const at = beside.indexOf(node);
    return at === -1 ? undefined : beside[at + 1];
  }

  shownPage(node: NotionTreeNode, { nodes, cut }: PageContent): ShownPage {
    const holder = this.holderOf(node);
    const next = this.after(node);
    return {
      id: node.id,
      ...nameOf(node),
      icon: node.icon,
      url: node.url,
      edited: node.lastEditedTime.toISOString(),
      minutes: Math.max(1, Math.ceil(blocksToText(nodes).split(/\s+/).length / WORDS_A_MINUTE)),
      back: holder === undefined || holder.id === this.topId ? null : { id: holder.id, title: nameOf(holder).title },
      next: next === undefined ? null : { id: next.id, title: nameOf(next).title, icon: next.icon },
      props: this.props(node),
      blocks: shapeBlocks(nodes, this.resolve),
      ...(cut ? { cut: true as const } : {}),
    };
  }
}

/** A text for comparing: small letters without accents. */
const plain = (text: string): string => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

type Read<T> = { state: 'ok'; value: T; stale: boolean } | { state: 'gone' } | { state: 'down' };

/** Live reads kept in memory: one at a time per key however many ask, and the last one served while Notion does not answer. */
class KeptReads<T> {
  private readonly kept = new Map<string, { value: T; at: number; version: string }>();
  private readonly running = new Map<string, Promise<Read<T>>>();
  private readonly failed = new Map<string, number>();

  constructor(
    private readonly now: () => number,
    private readonly onError: (error: unknown) => void,
    /** How long a kept value of a version stays fresh, ten minutes by default. */
    private readonly freshFor: (version: string, at: number) => number = () => FRESH_MS,
  ) {}

  /** Whether this key holds a fresh value of this version. */
  covers(key: string, version: string): boolean {
    const kept = this.kept.get(key);
    return kept !== undefined && kept.version === version && this.now() - kept.at < this.freshFor(version, kept.at);
  }

  /** What `load` gives for this key; a kept value of another `version` is not fresh. */
  async read(key: string, version: string, load: () => Promise<T>): Promise<Read<T>> {
    if (this.covers(key, version)) return { state: 'ok', value: this.kept.get(key)!.value, stale: false };
    if (this.now() - (this.failed.get(key) ?? -Infinity) < RETRY_MS) return this.last(key);
    const asked = this.running.get(key);
    if (asked !== undefined) return asked;
    const running = this.load(key, version, load);
    this.running.set(key, running);
    void running.finally(() => this.running.delete(key));
    return running;
  }

  private last(key: string): Read<T> {
    const kept = this.kept.get(key);
    return kept !== undefined && this.now() - kept.at <= KEPT_MS ? { state: 'ok', value: kept.value, stale: true } : { state: 'down' };
  }

  private async load(key: string, version: string, load: () => Promise<T>): Promise<Read<T>> {
    try {
      const value = await load();
      for (const [other, { at }] of this.kept) if (this.now() - at > KEPT_MS) this.kept.delete(other);
      this.kept.set(key, { value, at: this.now(), version });
      this.failed.delete(key);
      return { state: 'ok', value, stale: false };
    } catch (error) {
      this.onError(error);
      // A refusal is an answer: what was kept may no longer be shown.
      if (error instanceof NotionError && (error.status === 401 || error.status === 403 || error.status === 404)) {
        this.kept.delete(key);
        return { state: 'gone' };
      }
      this.failed.set(key, this.now());
      return this.last(key);
    }
  }
}

interface PageContent {
  nodes: NotionBlockNode[];
  cut: boolean;
}

/** A branch as execs see it and as everybody else does. */
type Tree = Record<'exec' | 'others', BranchView>;

/** A page this person may open, as a question names it. */
export interface NamedPage {
  id: string;
  title: string;
  url: string;
  workspace: KnowledgeWorkspace;
  /** Its text, for the model; read from Notion only when the sync has not stored it yet. */
  words: () => Promise<{ state: 'ok'; text: string } | Down | Closed>;
}

interface OpenBranch {
  key: KnowledgeWorkspace;
  view: BranchView;
  stale: boolean;
}

export interface NotionViewOptions {
  sources: readonly KnowledgeSource[];
  store: Pick<Store, 'findRegisterPersonByContact' | 'listStructureRoles' | 'listKnowledgePages'>;
  /** The Telegram ids that hold a global role in the access register. */
  globalIds: readonly number[];
  clock: Clock;
  logger: Logger;
}

export class NotionView {
  private readonly trees: KeptReads<Tree>;
  private readonly contents: KeptReads<PageContent>;

  constructor(private readonly options: NotionViewOptions) {
    const { clock, logger } = options;
    const now = (): number => clock().getTime();
    this.trees = new KeptReads(now, (error) => logError(logger, error, 'notion_tree_failed'));
    this.contents = new KeptReads(now, (error) => logError(logger, error, 'notion_page_failed'), (version, at) =>
      at - Date.parse(version) >= SETTLED_MS ? KEPT_MS : FRESH_MS,
    );
  }

  /** The branches this person reads, their own first. The register entry must be proven by its Telegram id: one attached by username says nothing here. */
  private async branchesOf(userId: number): Promise<KnowledgeWorkspace[]> {
    const { store, sources, globalIds } = this.options;
    const found = await store.findRegisterPersonByContact({ telegramId: userId });
    const entry = found?.telegramId === userId && !found.telegramIdByUsername ? found : null;
    const own = await registeredCountry(entry, store);
    const all = entry?.country === 'Global' || globalIds.includes(userId);
    const branches = all ? [...BRANCHES].sort((a, b) => Number(b === own) - Number(a === own)) : own === null ? [] : [own];
    return branches.filter((branch) => sources.some(({ workspace }) => workspace === branch));
  }

  /** Whether this person has a branch to read, so that the app offers its pages. */
  async reads(userId: number): Promise<boolean> {
    return (await this.branchesOf(userId)).length > 0;
  }

  private async readTree(branch: KnowledgeWorkspace): Promise<Tree> {
    const { sources, store } = this.options;
    const listed = await sources.find(({ workspace }) => workspace === branch)!.notion.listTree();
    // The sync reads an empty listing the same way: a broken answer, never an empty workspace.
    if (listed.length === 0) throw new NotionError('Notion listed nothing');
    const nodes = new Map(listed.map((node) => [node.id, node]));
    const texts = new Map((await store.listKnowledgePages()).filter(({ workspace }) => workspace === branch).map(({ id, text }) => [id, text]));
    return { exec: new BranchView(nodes, texts, true), others: new BranchView(nodes, texts, false) };
  }

  /** The person's branches, each as they may see it or `down`; null for somebody without one. */
  private async branches({ userId, rank }: PageReader): Promise<{ open: OpenBranch[]; down: KnowledgeWorkspace[]; keys: KnowledgeWorkspace[] } | null> {
    const keys = await this.branchesOf(userId);
    if (keys.length === 0) return null;
    const reads = await Promise.all(keys.map(async (key) => ({ key, read: await this.trees.read(key, '', () => this.readTree(key)) })));
    return {
      keys,
      open: reads.flatMap(({ key, read }) => (read.state === 'ok' ? [{ key, view: read.value[rank === 'exec' ? 'exec' : 'others'], stale: read.stale }] : [])),
      down: reads.flatMap(({ key, read }) => (read.state === 'ok' ? [] : [key])),
    };
  }

  async pages(reader: PageReader): Promise<{ state: 'ok'; branches: ShownBranch[] } | { state: 'none' } | Down> {
    const found = await this.branches(reader);
    if (found === null) return { state: 'none' };
    if (found.open.length === 0) return { state: 'down' };
    return {
      state: 'ok',
      branches: found.keys.map((key) => {
        const branch = found.open.find((each) => each.key === key);
        const named = { key, name: BRANCH_NAMES[key] };
        if (branch === undefined) return { ...named, down: true, home: null, groups: [], pages: [] };
        const overview = branch.view.overview();
        this.warmHome(key, branch.view, overview.home);
        return { ...named, ...(branch.stale ? { stale: true as const } : {}), ...overview };
      }),
    };
  }

  /** Reads the home page of a branch ahead while it is not kept; its failure is only logged. */
  private warmHome(key: KnowledgeWorkspace, view: BranchView, home: Card | null): void {
    if (home === null) return;
    const node = view.page(home.id);
    if (node === null || this.contents.covers(`${key}:${home.id}`, node.lastEditedTime.toISOString())) return;
    void this.content(key, node);
  }

  async group(reader: PageReader, id: string): Promise<({ state: 'ok'; stale?: true } & NonNullable<ReturnType<BranchView['group']>>) | Down | Closed> {
    const found = await this.branches(reader);
    for (const { view, stale } of found?.open ?? []) {
      const group = view.group(id);
      if (group !== null) return { state: 'ok', ...(stale ? { stale: true } : {}), ...group };
    }
    return found !== null && found.down.length > 0 ? { state: 'down' } : 'closed';
  }

  async search(reader: PageReader, query: string): Promise<{ state: 'ok'; items: (Card & { branch?: string })[]; down?: KnowledgeWorkspace[] } | { state: 'none' } | Down> {
    const found = await this.branches(reader);
    if (found === null) return { state: 'none' };
    if (found.open.length === 0) return { state: 'down' };
    const words = plain(query).split(/\s+/).filter((word) => word !== '');
    const hits = found.open.map(({ key, view }) => ({ branch: found.keys.length > 1 ? { branch: BRANCH_NAMES[key] } : {}, ...view.search(words) }));
    const items = (['titles', 'texts'] as const).flatMap((where) => hits.flatMap((hit) => hit[where].map((card) => ({ ...card, ...hit.branch }))));
    return { state: 'ok', items: items.slice(0, FOUND_MAX), ...(found.down.length > 0 ? { down: found.down } : {}) };
  }

  /** The page with this id where this person may read it. The one rule for who opens which page. */
  private async find(reader: PageReader, id: string): Promise<(OpenBranch & { state: 'ok'; node: NotionTreeNode }) | Down | Closed> {
    const found = await this.branches(reader);
    for (const branch of found?.open ?? []) {
      const node = branch.view.page(id);
      if (node !== null) return { state: 'ok', ...branch, node };
    }
    return found !== null && found.down.length > 0 ? { state: 'down' } : 'closed';
  }

  private async content(key: KnowledgeWorkspace, { id, lastEditedTime }: NotionTreeNode): Promise<{ state: 'ok'; value: PageContent; stale: boolean } | Down | Closed> {
    const { notion } = this.options.sources.find(({ workspace }) => workspace === key)!;
    const read = await this.contents.read(`${key}:${id}`, lastEditedTime.toISOString(), () => notion.pageBlocks(id, BLOCKS_MAX));
    return read.state === 'gone' ? 'closed' : read;
  }

  async page(reader: PageReader, id: string): Promise<{ state: 'ok'; stale?: true; page: ShownPage } | Down | Closed> {
    const found = await this.find(reader, id);
    if (found === 'closed' || found.state === 'down') return found;
    const read = await this.content(found.key, found.node);
    if (read === 'closed' || read.state === 'down') return read;
    return { state: 'ok', ...(found.stale || read.stale ? { stale: true } : {}), page: found.view.shownPage(found.node, read.value) };
  }

  /** The same page for a question that names it, decided from the kept tree without reading the page. */
  async opens(reader: PageReader, id: string): Promise<{ state: 'ok'; page: NamedPage } | Down | Closed> {
    const found = await this.find(reader, id);
    if (found === 'closed' || found.state === 'down') return found;
    const { key, view, node } = found;
    const words: NamedPage['words'] = async () => {
      const stored = view.storedWords(node);
      if (stored !== null) return { state: 'ok', text: stored };
      const read = await this.content(key, node);
      return read === 'closed' || read.state === 'down' ? read : { state: 'ok', text: view.wordsOf(node, blocksToText(read.value.nodes)) };
    };
    return { state: 'ok', page: { id: node.id, title: nameOf(node).title, url: node.url, workspace: key, words } };
  }
}
