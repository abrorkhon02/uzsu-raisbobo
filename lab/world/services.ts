import { CodeBudgetSpent, type CodeRepo, type CodeSource } from '../../src/github/code';
import type { GitHubClient } from '../../src/github/types';
import type { MailText } from '../../src/mail/types';
import type { NotionBlockInput, NotionBlockNode, NotionPageProperty } from '../../src/notion/types';
import type { KnowledgeWorkspace } from '../../src/store/types';
import { FakeMailClient } from '../../tests/helpers/fakeMail';
import { FakeNotion, notionPage } from '../../tests/helpers/fakeNotion';
import { ago, dated } from './dates';
import { LAB_PAGES } from './pages';

// Notion

function words(value: unknown): string {
  if (!Array.isArray(value)) return '';
  return (value as { plain_text?: string; text?: { content?: string } }[]).map((part) => part.plain_text ?? part.text?.content ?? '').join('');
}

function linesOf(blocks: readonly NotionBlockInput[]): string {
  return blocks.map((block) => words((block[block.type] as { rich_text?: unknown } | undefined)?.rich_text)).join('\n');
}

/** One Notion workspace of the lab: a written page or paragraph is there at the next read. */
export class LabNotion extends FakeNotion {
  private created = 0;

  constructor(private readonly key: KnowledgeWorkspace, now: Date) {
    super();
    this.workspace = `Lab ${key}`;
    for (const page of LAB_PAGES.filter((each) => each.workspace === key)) {
      this.pages.push(notionPage(page.id, ago(now, page.editedDaysAgo).toISOString(), page.title, page.published));
      this.texts.set(page.id, dated(page.text, now));
      this.properties.set(page.id, [{ name: 'Name', type: 'title', current: page.title, options: [] }]);
    }
  }

  override async createPage(parentId: string, title: string, blocks: readonly NotionBlockInput[]): Promise<{ id: string; url: string }> {
    this.created += 1;
    const id = `1ab0000${this.key === 'DE' ? '1' : '2'}-0000-4000-8000-${String(this.created).padStart(12, '0')}`;
    this.createdPage = { id, url: `https://www.notion.so/${id}` };
    const result = await super.createPage(parentId, title, blocks);
    this.pages.push(notionPage(id, new Date().toISOString(), title));
    this.texts.set(id, linesOf(blocks));
    this.properties.set(id, [{ name: 'Name', type: 'title', current: title, options: [] }]);
    return result;
  }

  override async appendBlocks(pageId: string, blocks: readonly NotionBlockInput[]): Promise<void> {
    await super.appendBlocks(pageId, blocks);
    this.texts.set(pageId, `${this.texts.get(pageId) ?? ''}\n${linesOf(blocks)}`);
    this.blocks.delete(pageId);
    this.touched(pageId);
  }

  /** The blocks of a page stay as first read, so that a block keeps its id when a line before it goes. */
  protected override nodesOf(pageId: string): NotionBlockNode[] {
    const nodes = super.nodesOf(pageId);
    this.blocks.set(pageId, nodes);
    return nodes;
  }

  override async deleteBlock(blockId: string): Promise<void> {
    await super.deleteBlock(blockId);
    this.rewrite(blockId, () => []);
  }

  override async updateBlockText(blockId: string, type: string, richText: readonly Record<string, unknown>[]): Promise<void> {
    await super.updateBlockText(blockId, type, richText);
    const rich_text = richText.map((item) => ({ ...item, plain_text: words([item]) }));
    this.rewrite(blockId, ({ block, children }) => [{ block: { ...block, [type]: { rich_text } }, children }]);
  }

  private rewrite(blockId: string, change: (node: NotionBlockNode) => NotionBlockNode[]): void {
    for (const [pageId, nodes] of this.blocks) {
      if (!nodes.some((node) => node.block.id === blockId)) continue;
      const next = nodes.flatMap((node) => (node.block.id === blockId ? change(node) : [node]));
      this.blocks.set(pageId, next);
      this.texts.set(pageId, linesOf(next.map((node) => node.block as unknown as NotionBlockInput)));
      this.touched(pageId);
    }
  }

  override async updateProperties(pageId: string, properties: Record<string, unknown>): Promise<void> {
    await super.updateProperties(pageId, properties);
    const held = this.properties.get(pageId) ?? [];
    for (const [name, value] of Object.entries(properties)) {
      const property = held.find((each) => each.name === name);
      if (property !== undefined) property.current = propertyText(property, value);
    }
    this.touched(pageId);
  }

  private touched(pageId: string): void {
    const page = this.pages.find((each) => each.id === pageId);
    if (page === undefined) return;
    page.lastEditedTime = new Date();
    page.title = this.properties.get(pageId)?.find((each) => each.type === 'title')?.current ?? page.title;
  }
}

function propertyText(property: NotionPageProperty, value: unknown): string | null {
  const sent = (value as Record<string, unknown>)[property.type];
  if (Array.isArray(sent)) return words(sent);
  if (typeof sent === 'object' && sent !== null) return String((sent as { name?: string; start?: string }).name ?? (sent as { start?: string }).start ?? '');
  return sent === null || sent === undefined ? null : JSON.stringify(sent);
}

// Mail

interface LabMail extends MailText {
  uid: number;
  date: Date;
  seen: boolean;
}

export function labMail(now: Date): FakeMailClient {
  const mail = (uid: number, days: number, from: string, subject: string, text: string, seen = true): LabMail => ({ uid, date: ago(now, days), from, to: 'info@lab.example', subject, text: dated(text, now), attachments: [], seen });
  const box: LabMail[] = [
    mail(1, 12, 'Kulturhaus Musterstadt <hall@lab.example>', 'Contract for hall 2', 'Dear Mr Mashqov,\n\nattached is the contract for {+88}. The second half of 1,300 EUR is due on {+12}. Cleaning is included, the piano costs 80 EUR extra.\n\nKind regards\nKulturhaus Musterstadt'),
    mail(2, 9, 'City office <culture@city.lab.example>', 'Cooperation week: contact person', 'Hello,\n\nwe plan the cooperation week and need a contact person and two possible dates from you by {-2}.\n\nBest regards', false),
    mail(3, 6, 'Nilufar Mashqova <nilufar@lab.example>', 'Website not reachable', 'Hi, the page showed a warning about the certificate at 2:20 in the night. Is this known?'),
    mail(4, 3, 'Druckerei Muster <print@lab.example>', 'Offer for 500 flyers and 60 posters', 'Good morning,\n\n500 flyers A6: 62 EUR. 60 posters A3: 74 EUR. With the member discount of 20 percent: 108.80 EUR in total. The offer is valid until {+20}.', false),
    mail(5, 1, 'Second sponsor <partner@lab.example>', 'Stand at the Spring Festival', 'Dear Anora,\n\nthank you for the call. A stand of 3 by 3 metres is fine. We would pay 1,800 EUR if a talk of ten minutes is possible. You get our final answer by {+7}.', false),
  ];
  const address = (from: string): { fromName: string; fromAddress: string } => {
    const match = /^(.*) <(.*)>$/.exec(from)!;
    return { fromName: match[1]!, fromAddress: match[2]! };
  };
  return new FakeMailClient({
    listSince: (since) => {
      const fresh = box.filter((each) => (since.kind === 'date' ? each.date >= since.date : BigInt(each.uid) > since.lastUid));
      return Promise.resolve({
        uidValidity: 1n,
        lastUid: BigInt(box.at(-1)!.uid),
        messages: fresh.map((each) => ({ uid: each.uid, ...address(each.from), subject: each.subject, date: each.date, arrivedAt: each.date, seen: each.seen, messageId: `<lab-${each.uid}@lab.example>` })),
      });
    },
    search: (query, sinceDays, limit) => {
      const wanted = query.toLowerCase();
      return Promise.resolve(
        box
          .filter((each) => each.date >= ago(now, sinceDays) && `${each.from} ${each.subject} ${each.text}`.toLowerCase().includes(wanted))
          .reverse()
          .slice(0, limit)
          .map((each) => ({ uid: each.uid, ...address(each.from), subject: each.subject, date: each.date, snippet: each.text.slice(0, 300) })),
      );
    },
    fetchText: (uid) => Promise.resolve(box.find((each) => each.uid === uid) ?? null),
    unreadSummary: () => Promise.resolve({ unread: box.filter((each) => !each.seen).length, waiting: 1 }),
  });
}

// GitHub

export const LAB_REPOS = ['lab-example/member-card', 'lab-example/website'] as const;

export const labGitHub = (now: Date): GitHubClient => ({
  pullRequests: (repo) =>
    Promise.resolve(
      repo === LAB_REPOS[0]
        ? [{ number: 12, title: 'Show the last check time without network', draft: false, createdAt: ago(now, 1).toISOString() }]
        : [{ number: 48, title: 'Smaller picture on the start page', draft: true, createdAt: ago(now, 4).toISOString() }],
    ),
  defaultBranch: () => Promise.resolve('main'),
  latestRunConclusion: () => Promise.resolve('success'),
});

const FILES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  [LAB_REPOS[0]]: {
    'README.md': '# Member card\n\nA page that shows a code which changes every minute. A shop scans it and sees yes or no.\n',
    'src/code.ts': "/** How long one code is valid. */\nexport const CODE_SECONDS = 60;\n\nexport function codeWindow(now: Date): number {\n  return Math.floor(now.getTime() / 1000 / CODE_SECONDS);\n}\n",
    'src/check.ts': "import { codeWindow } from './code';\n\n/** The window before the current one is accepted too, for a slow phone. */\nexport function accepts(sent: number, now: Date): boolean {\n  const current = codeWindow(now);\n  return sent === current || sent === current - 1;\n}\n",
  },
  [LAB_REPOS[1]]: {
    'README.md': '# Website\n\nThe public pages in Uzbek, English and German.\n',
    'src/contact.ts': "/** Sends the contact form. A second press while the first is on its way is not stopped yet, see IT-7. */\nexport async function sendForm(fields: FormData): Promise<boolean> {\n  const answer = await fetch('/api/contact', { method: 'POST', body: fields });\n  return answer.ok;\n}\n",
  },
};

export function labCode(now: Date): CodeSource {
  const filesOf = (repo: CodeRepo): Readonly<Record<string, string>> => FILES[repo.full] ?? {};
  const spend = (budget?: { take?: unknown }): void => {
    if (typeof budget?.take === 'function' && (budget.take as () => unknown)() === false) throw new CodeBudgetSpent();
  };
  return {
    tree: (repo, prefix = '', budget) => {
      spend(budget);
      return Promise.resolve({ paths: Object.keys(filesOf(repo)).filter((path) => path.startsWith(prefix)), truncated: false });
    },
    read: (repo, path, fromLine = 1, toLine = 400, budget) => {
      spend(budget);
      const text = filesOf(repo)[path];
      if (text === undefined) return Promise.resolve(null);
      const lines = text.split('\n');
      const last = Math.min(toLine, lines.length);
      return Promise.resolve({ text: lines.slice(fromLine - 1, last).join('\n'), fromLine, toLine: last, totalLines: lines.length, truncated: last < lines.length });
    },
    search: (repo, query, budget) => {
      spend(budget);
      const wanted = query.toLowerCase().split(/\s+/);
      return Promise.resolve({ hits: Object.entries(filesOf(repo)).filter(([path, text]) => wanted.some((word) => `${path} ${text}`.toLowerCase().includes(word))).map(([path]) => ({ path })), fallback: false });
    },
    recent: (_repo, _path, budget) => {
      spend(budget);
      return Promise.resolve([{ sha: 'aaaaaaa1', date: ago(now, 2).toISOString(), message: 'Accept the previous code for slow phones' }]);
    },
  };
}
