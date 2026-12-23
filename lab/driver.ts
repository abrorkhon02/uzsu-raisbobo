import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { LabCost } from './page';
import type { LabMessage } from './telegram';

// What a tester's Playwright script uses. The lab runs in a process of its own, behind its network guard; this file
// talks to it over its pages. Playwright is not a dependency of the repository: the script brings its own browser, and
// the types below name only what the driver calls on it.

export interface DriverLocator {
  click(): Promise<void>;
  fill(value: string): Promise<void>;
  innerText(): Promise<string>;
  count(): Promise<number>;
  last(): DriverLocator;
  setInputFiles(files: { name: string; mimeType: string; buffer: Buffer }): Promise<void>;
}
export interface DriverPage {
  goto(url: string): Promise<unknown>;
  url(): string;
  locator(selector: string): DriverLocator;
  evaluate(expression: string): Promise<unknown>;
  waitForURL(url: RegExp): Promise<void>;
  screenshot(options: { path: string; fullPage?: boolean }): Promise<unknown>;
}
interface DriverRoute {
  abort(): Promise<void>;
}
export interface DriverContext<Page extends DriverPage> {
  newPage(): Promise<Page>;
  route(match: (url: URL) => boolean, handler: (route: DriverRoute) => Promise<void>): Promise<unknown>;
  setOffline(offline: boolean): Promise<void>;
  close(): Promise<void>;
}
export interface DriverBrowser<Page extends DriverPage> {
  newContext(options: { viewport: { width: number; height: number }; colorScheme: 'light' | 'dark' }): Promise<DriverContext<Page>>;
}

export interface OpenOptions {
  width?: number;
  height?: number;
  theme?: 'light' | 'dark';
}
export interface LabAnswer {
  /** The words of the newest answer; empty when the question was not sent. */
  text: string;
  /** False when the app shows the question as not sent. */
  sent: boolean;
  /** The answer shows its first part, with a button that continues it in a thread. */
  hasFullAnswer: boolean;
}
export interface UploadFile {
  name: string;
  type: string;
  bytes: Uint8Array;
}
export interface LabChat {
  chatId: number;
  title: string;
  topics: { id: number; name: string }[];
}

const ANSWER_MS = 120_000;
const START_MS = 90_000;
const PAGE_MS = 30_000;
const CARD_MS = 5_000;

/** Asks until the answer is a yes. The app's policy refuses Playwright's own waitForFunction with an expression. */
async function until(what: string, holds: () => Promise<boolean>, timeout: number): Promise<void> {
  const end = Date.now() + timeout;
  while (!(await holds())) {
    if (Date.now() > end) throw new Error(`waited ${timeout} ms for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** The question is out and Rais is done with it: an answer or reaction stands below it with its words all shown, or it failed. */
const SETTLED = `(before) => {
  const all = (selector) => [...document.querySelectorAll('#msgs ' + selector)];
  const mine = all('.me');
  if (mine.length <= before || all('.ai.think').length > 0) return false;
  if (mine.at(-1).closest('.fl') !== null) return true;
  const below = all('.ai, .rxs').filter((each) => mine.at(-1).compareDocumentPosition(each) & Node.DOCUMENT_POSITION_FOLLOWING);
  return below.length > 0 && below.every((each) => each.getAnimations({ subtree: true }).every((run) => run.playState !== 'running'));
}`;

/** The app, open as one person. */
export class LabApp<Page extends DriverPage> {
  constructor(
    readonly page: Page,
    private readonly context: DriverContext<Page>,
  ) {}

  /** Attaches a file to the message being written. */
  async attach({ name, type, bytes }: UploadFile): Promise<void> {
    const tiles = `document.querySelector('#tray').childElementCount`;
    const before = Number(await this.page.evaluate(tiles));
    await this.page.locator('#pick-file').setInputFiles({ name, mimeType: type, buffer: Buffer.from(bytes) });
    await until('the file', async () => Number(await this.page.evaluate(tiles)) > before, PAGE_MS);
  }

  /** Sends a question with what is attached and waits until the answer is complete. */
  async ask(question: string, timeout = ANSWER_MS): Promise<LabAnswer> {
    const { page } = this;
    const before = await page.locator('#msgs .me').count();
    await page.locator('#text').fill(question);
    await page.locator('#go').click();
    await until('the answer', async () => (await page.evaluate(`(${SETTLED})(${before})`)) === true, timeout);
    if ((await page.locator('#msgs .fl .me').count()) > 0) return { text: '', sent: false, hasFullAnswer: false };
    const answers = page.locator('#msgs .ai:not(.think)');
    if ((await answers.count()) === 0) return { text: '', sent: true, hasFullAnswer: false };
    return {
      text: (await answers.last().innerText()).trim(),
      sent: true,
      hasFullAnswer: (await page.evaluate(`[...document.querySelectorAll('#msgs .ai:not(.think)')].at(-1).querySelector('button.open:not(.quiet)') !== null`)) === true,
    };
  }

  /** Continues the newest long answer in a thread; resolves with the words of the whole answer on top of it. */
  async openFullAnswer(): Promise<string> {
    await this.page.locator('#msgs .ai>button.open:not(.quiet)').last().click();
    await until('the thread', async () => (await this.page.evaluate(`document.querySelector('#msgs .ans') !== null`)) === true, PAGE_MS);
    return this.page.locator('#msgs .ans').innerText();
  }

  /** Presses the Back button Telegram draws above the page. */
  async back(): Promise<void> {
    await this.page.evaluate('Telegram.WebApp.labBack()');
  }

  async cutConnection(): Promise<void> {
    await this.context.setOffline(true);
  }

  async restoreConnection(): Promise<void> {
    await this.context.setOffline(false);
  }

  async picture(file: string, fullPage = false): Promise<void> {
    await this.page.screenshot({ path: file, fullPage });
  }

  async close(): Promise<void> {
    await this.context.close();
  }
}

/** The Telegram side: what a person sees in their chats and does there. */
export class LabTelegramSide {
  constructor(private readonly address: string) {}

  private async call<T>(route: string, body?: unknown): Promise<T> {
    const response = await fetch(`${this.address}${route}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const answer = (await response.json()) as T & { error?: string };
    if (!response.ok) throw new Error(answer.error ?? `the lab answered ${response.status}`);
    return answer;
  }

  chats(person: string): Promise<LabChat[]> {
    return this.call(`/api/chats?as=${encodeURIComponent(person)}`);
  }

  /** The chat with this title, or the private chat with Rais without one. */
  private async chatId(person: string, title?: string): Promise<number> {
    const chats = await this.chats(person);
    const found = title === undefined ? chats[0] : chats.find((chat) => chat.title === title);
    if (found === undefined) throw new Error(`${person} is in no chat called ${title}`);
    return found.chatId;
  }

  async messages(person: string, chat?: string): Promise<LabMessage[]> {
    return this.call(`/api/messages?${new URLSearchParams({ as: person, chat: String(await this.chatId(person, chat)) }).toString()}`);
  }

  async say(person: string, text: string, options: { chat?: string; thread?: number; replyTo?: number; file?: UploadFile & { kind: 'photo' | 'document' | 'voice' } } = {}): Promise<LabMessage> {
    const { chat, file, ...rest } = options;
    const sent = file === undefined ? {} : { file: { kind: file.kind, name: file.name, type: file.type, base64: Buffer.from(file.bytes).toString('base64') } };
    return this.call('/api/say', { as: person, chat: await this.chatId(person, chat), text, ...rest, ...sent });
  }

  /** The bot's first message after `after` in the chat. */
  async reply(person: string, after: LabMessage, chat?: string, timeout = ANSWER_MS): Promise<LabMessage> {
    let found: LabMessage | undefined;
    await until('a message of Rais', async () => (found = (await this.messages(person, chat)).find((message) => message.from.bot && message.id > after.id)) !== undefined, timeout);
    return found!;
  }

  /** Presses the newest button with this label and gives the card time to change; resolves with the notice Telegram would show, or null. */
  async press(person: string, label: string, chat?: string): Promise<string | null> {
    const message = (await this.messages(person, chat)).findLast((each) => each.buttons.flat().some((button) => button.text.includes(label)));
    const button = message?.buttons.flat().find((each) => each.text.includes(label));
    if (message === undefined || button?.data === undefined) throw new Error(`there is no button called ${label}`);
    const { notice } = await this.call<{ notice: { text: string } | null }>('/api/press', { as: person, chat: message.chatId, id: message.id, data: button.data });
    const now = async (): Promise<string> => JSON.stringify((await this.messages(person, chat)).find((each) => each.id === message.id));
    // Some buttons change nothing in the chat, so a card that stays as it was is not an error.
    await until('the card', async () => (await now()) !== JSON.stringify(message), CARD_MS).catch(() => undefined);
    return notice?.text ?? null;
  }
}

export interface LabDriver {
  address: string;
  telegram: LabTelegramSide;
  /** Opens the app as a person by key, such as "anora"; nothing the page loads leaves this machine. */
  open<Page extends DriverPage>(browser: DriverBrowser<Page>, person: string, options?: OpenOptions): Promise<LabApp<Page>>;
  cost(): Promise<LabCost>;
  /** Ends a lab this driver started; one it attached to keeps running. */
  stop(): Promise<void>;
}

/** Connects to a lab that is already running. */
export async function attachLab(address = 'http://127.0.0.1:4310'): Promise<LabDriver> {
  const cost = async (): Promise<LabCost> => (await (await fetch(`${address}/cost`)).json()) as LabCost;
  await cost();
  return {
    address,
    telegram: new LabTelegramSide(address),
    cost,
    async open(browser, person, { width = 390, height = 844, theme = 'light' } = {}) {
      const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme });
      await context.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort());
      const page = await context.newPage();
      await page.goto(`${address}/as/${person}`);
      // The chat, or the page that tells this person why there is none.
      const ready = `document.querySelector('#text:enabled') !== null || document.querySelector('#msgs h2') !== null`;
      await until('the app', async () => (await page.evaluate(ready)) === true, PAGE_MS);
      return new LabApp(page, context);
    },
    stop: () => Promise.resolve(),
  };
}

/** Starts a lab with the settings file and ends it with stop(). */
export async function startLab({ settings, scripted = true }: { settings?: string; scripted?: boolean } = {}): Promise<LabDriver> {
  const root = path.resolve(__dirname, '..');
  const command = ['--require', path.join(root, 'lab/preload.cjs'), path.join(root, 'lab/start.cjs'), ...(scripted ? ['--scripted'] : []), ...(settings === undefined ? [] : ['--settings', path.resolve(settings)])];
  const child = spawn(process.execPath, command, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  const ended = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const stop = async (): Promise<void> => {
    child.kill('SIGINT');
    await ended;
  };
  const address = await new Promise<string>((resolve, reject) => {
    let said = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('the lab did not start in time'));
    }, START_MS);
    const read = (chunk: Buffer): void => {
      said = (said + chunk.toString('utf8')).slice(-20_000);
      const ready = /^lab ready: (\S+)$/m.exec(said)?.[1];
      if (ready !== undefined) {
        clearTimeout(timer);
        resolve(ready);
      }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.once('exit', () => {
      clearTimeout(timer);
      reject(new Error(/^lab not started: .*$/m.exec(said)?.[0] ?? 'the lab ended before it was ready'));
    });
  });
  return { ...(await attachLab(address)), stop };
}

/** A file from disk for attach() and telegram.say(). */
export const fileFrom = (file: string, type: string): UploadFile => ({ name: path.basename(file), type, bytes: readFileSync(file) });
