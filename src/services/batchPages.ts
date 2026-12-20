import { z } from 'zod';
import { GrammyError, InlineKeyboard, type Api } from 'grammy';
import { berlinDate, type Clock } from '../clock';
import { CANCEL_BUTTON, DO_IT_BUTTON, toast, updateIssuesStatus } from '../copy';
import { editHtmlMessage, sendHtmlPart } from '../format/deliver';
import { htmlToPlain } from '../format/html';
import { filterLinks, filterPlainLinks, type LinkPolicy } from '../format/links';
import { logError, type Logger } from '../logger';
import type { ChatMemory } from '../memory/chatMemory';
import type { PendingAction, Store } from '../store/types';
import { TELEGRAM_MAX_TEXT, visibleLength } from '../text';
import { MAX_MEMBER_BATCH_CARD_STEPS } from '../tools/definitions';
import { batchUnconfirmedLines } from './updateIssues';
import {
  parsePayload,
  cardPlain,
  cardResultLinks,
  cardResultText,
  cardText,
  type ActionPayload,
  type BatchPayload,
  type CardNote,
  type CardState,
  type CreatedIssue,
  type IssuesItemResult,
} from '../tools/actions';

/** Room a card keeps below Telegram's limit for the status line, links and result lines it gets once pressed. */
export const CARD_MARGIN = 300;

/** A day in no year the card could be posted in, so a page is measured with the longest due-date label a step can get. */
const WIDEST_DAY = '0000-01-01';

/** One page of a linear_batch card: the steps from `from` up to `to`, page `index` (counted from 0) of `pages`. */
export interface BatchPage {
  index: number;
  pages: number;
  from: number;
  to: number;
}

/** The page `index` of a card of `stepCount` steps whose pages start at the step numbers `starts`; the index is clamped to the pages there are. */
export function batchPageAt(stepCount: number, starts: readonly number[], index: number): BatchPage {
  const at = Math.min(Math.max(index, 0), starts.length - 1);
  return { index: at, pages: starts.length, from: starts[at] ?? 0, to: starts[at + 1] ?? stepCount };
}

/**
 * The step numbers each page of a linear_batch card starts at: every page
 * takes as many whole steps as `fits` accepts for the range `from` up to
 * `to`, and a step never splits. Null when a single step does not fit a page.
 */
export function batchPageStarts(stepCount: number, fits: (from: number, to: number) => boolean): number[] | null {
  const starts: number[] = [];
  let from = 0;
  while (from < stepCount) {
    let to = from + 1;
    if (!fits(from, to)) return null;
    while (to < stepCount && fits(from, to + 1)) to += 1;
    starts.push(from);
    from = to;
  }
  return starts;
}

/** What a resolved multi-page linear_batch card keeps for its page buttons: each page as the chat shows it, and the Open buttons of its steps. */
export const batchResultSchema = z.object({
  kind: z.literal('batch_result'),
  pages: z
    .array(z.object({ html: z.string(), plain: z.string(), links: z.array(z.object({ label: z.string(), url: z.string() })) }))
    .min(2),
  /** How many steps the card had; a row written before this was kept has none, and stays pageable by anyone who could press it. */
  steps: z.number().int().positive().optional(),
});

export type BatchResult = z.infer<typeof batchResultSchema>;

/** The kept pages of a resolved linear_batch card, or null when a row holds anything else. */
export function parseBatchResult(value: unknown): BatchResult | null {
  const result = batchResultSchema.safeParse(value);
  return result.success ? result.data : null;
}

/** The rendered pages of a finished card, and whether the row stores them for its page buttons. */
export interface ShownResult {
  result: BatchResult;
  kept: boolean;
}

/** The button data of Do it and Cancel: the card's id. */
export function callbackData(choice: 'do' | 'dm' | 'no', id: string): string {
  return `act:${choice}:${id}`;
}

/** The data of a page button: the page to show, counted from 1. */
export function pageCallbackData(id: string, page: number): string {
  return `act:pg:${id}:${page}`;
}

/** The Previous and Next buttons of the page shown, as one row that ends before the buttons `more` says follow; nothing when the card has one page. */
function pageRow(keyboard: InlineKeyboard, id: string, index: number, pages: number, more: boolean): InlineKeyboard {
  if (pages < 2) return keyboard;
  if (index > 0) keyboard.text(updateIssuesStatus.previous, pageCallbackData(id, index));
  if (index < pages - 1) keyboard.text(updateIssuesStatus.next, pageCallbackData(id, index + 2));
  return more ? keyboard.row() : keyboard;
}

/** The buttons of a card that waits: its page buttons when it has several pages (`pages`), Do it and Cancel. */
export function pendingKeyboard(id: string, index: number, pages: number): InlineKeyboard {
  return pageRow(new InlineKeyboard(), id, index, pages, true).text(DO_IT_BUTTON, callbackData('do', id)).text(CANCEL_BUTTON, callbackData('no', id));
}

/** Telegram's refusal of an edit that would leave the message as it already is. */
export function notModified(error: unknown): boolean {
  return error instanceof GrammyError && error.error_code === 400 && /message is not modified/i.test(error.description);
}

/** What one person's tier lets them see and run of a card: only an exec's card may hold more steps than a member's. */
export function withinTier(payload: ActionPayload, exec: boolean): boolean {
  return exec || payload.kind !== 'linear_batch' || payload.steps.length <= MAX_MEMBER_BATCH_CARD_STEPS;
}

/** Whether someone of this tier may page the kept results: only an exec pages those of a card above a member's step limit; a row that does not hold its step count stays pageable. */
function keptWithinTier(kept: BatchResult | null, exec: boolean): boolean {
  return exec || kept === null || kept.steps === undefined || kept.steps <= MAX_MEMBER_BATCH_CARD_STEPS;
}

/** What the paging of a card needs from the action service. */
export interface BatchPagesDeps {
  store: Store;
  api: Api;
  logger: Logger;
  clock: Clock;
  memory: ChatMemory | undefined;
  /** The link rule a posted card is shown with. */
  linkPolicy: () => LinkPolicy;
  /** A card that waits as Telegram shows it, the page given. */
  shownCard: (payload: ActionPayload, today: string, page: BatchPage | undefined) => { html: string; plain: string };
  /** A resolved card as Telegram shows it, the page given. */
  shownResult: (
    payload: ActionPayload,
    state: CardState,
    today: string,
    created: CreatedIssue | undefined,
    note: CardNote | undefined,
    results: readonly IssuesItemResult[] | undefined,
    page: BatchPage | undefined,
  ) => { html: string; plain: string };
}

/**
 * The pages of a linear_batch card: where each one starts, the card as it waits
 * (one page at a time), and the finished pages a resolved card keeps in its row
 * so its page buttons work after the run.
 */
export class BatchPages {
  constructor(private readonly deps: BatchPagesDeps) {}

  /**
   * The step numbers each page of a linear_batch card starts at. A page takes
   * as many whole steps as stay inside the Telegram limit (less CARD_MARGIN) as
   * the card is posted, as its result is shown once pressed, and in the plain
   * fallback, each measured raw and after the link rule. Dates are measured
   * with the longest label and results with the longest issue key, so the same
   * pages come out whenever they are asked for. Null when a single step does
   * not fit a page.
   */
  startsOf(payload: BatchPayload): number[] | null {
    const links = this.deps.linkPolicy();
    const limit = TELEGRAM_MAX_TEXT - CARD_MARGIN;
    const widest: IssuesItemResult[] = payload.steps.map((step) => (step.action === 'create' ? { state: 'done', identifier: `${'W'.repeat(10)}-99999` } : { state: 'done' }));
    return batchPageStarts(payload.steps.length, (from, to) => {
      const page: BatchPage = { index: 0, pages: 2, from, to };
      const pending = cardText(payload, 'pending', undefined, WIDEST_DAY, undefined, page);
      const plain = cardPlain(payload, 'pending', undefined, WIDEST_DAY, undefined, page);
      const done = cardResultText(payload, 'done', undefined, WIDEST_DAY, undefined, widest, undefined, page);
      return (
        Math.max(visibleLength(pending), visibleLength(filterLinks(pending, links))) <= limit &&
        Math.max(plain.length, filterPlainLinks(plain, links).length) <= limit &&
        Math.max(visibleLength(done), visibleLength(filterLinks(done, links))) <= limit
      );
    });
  }

  /** The page of a card's steps that shows at index `index`; undefined for any other kind of card and for a card of one page. */
  pageAt(payload: ActionPayload, index: number): BatchPage | undefined {
    if (payload.kind !== 'linear_batch') return undefined;
    const starts = this.startsOf(payload);
    return starts === null || starts.length < 2 ? undefined : batchPageAt(payload.steps.length, starts, index);
  }

  /**
   * The pages of a finished linear_batch card, each as the chat shows it with
   * the Open buttons of its steps. Null for a card of one page, a card without
   * results and a card that was never posted, which are edited as usual.
   */
  resultPages(
    row: PendingAction,
    payload: ActionPayload,
    state: CardState,
    results: readonly IssuesItemResult[] | undefined,
  ): BatchResult | null {
    if (payload.kind !== 'linear_batch' || results === undefined || row.cardMessageId === null) return null;
    const starts = this.startsOf(payload);
    if (starts === null || starts.length < 2) return null;
    const today = berlinDate(this.deps.clock());
    const pages = starts.map((_, index) => {
      const page = batchPageAt(payload.steps.length, starts, index);
      return { ...this.deps.shownResult(payload, state, today, undefined, undefined, results, page), links: cardResultLinks(payload, state, undefined, results, page) };
    });
    return { kind: 'batch_result', pages, steps: payload.steps.length };
  }

  /**
   * Shows the first page of a finished long card. When the pages could not be
   * kept (`kept` false) there are no page buttons, so every step from the second
   * page on that did not succeed is listed under the page, the not-confirmed ones
   * first, as many as stay inside Telegram's limit and a count for the rest.
   */
  async showFinished(row: PendingAction, payload: BatchPayload, results: readonly IssuesItemResult[], shown: ShownResult): Promise<void> {
    const first = shown.result.pages[0];
    const starts = this.startsOf(payload);
    if (shown.kept || first === undefined || starts === null || starts.length < 2) {
      await this.showResultPage(row, shown.result.pages, 0, shown.kept);
      return;
    }
    const lines = batchUnconfirmedLines(payload, results, starts[1] ?? payload.steps.length);
    const wanted = [...lines.unknown, ...lines.failed];
    const links = this.deps.linkPolicy();
    const withLines = (count: number): { html: string; plain: string } => {
      const listed = wanted.slice(0, count);
      if (count < wanted.length) listed.push(updateIssuesStatus.moreNotDone(wanted.length - count));
      if (listed.length === 0) return first;
      const extra = listed.join('\n');
      return { html: `${first.html}\n\n${filterLinks(extra, links)}`, plain: `${first.plain}\n\n${filterPlainLinks(htmlToPlain(extra), links)}` };
    };
    const fits = (card: { html: string; plain: string }): boolean => visibleLength(card.html) <= TELEGRAM_MAX_TEXT && card.plain.length <= TELEGRAM_MAX_TEXT;
    let count = wanted.length;
    while (count > 0 && !fits(withLines(count))) count -= 1;
    // Even the count line alone may not fit next to a full first page: the page is then shown as it is.
    const card = fits(withLines(count)) ? withLines(count) : first;
    await this.showResultPage(row, [{ ...card, links: first.links }, ...shown.result.pages.slice(1)], 0, false);
  }

  /** Shows one page of a resolved long card, with the page buttons when the pages are kept for them. */
  async showResultPage(row: PendingAction, pages: BatchResult['pages'], index: number, buttons: boolean): Promise<void> {
    const { api, logger, memory, store } = this.deps;
    const page = pages[index];
    if (page === undefined || row.cardMessageId === null) return;
    const keyboard = new InlineKeyboard();
    if (buttons) pageRow(keyboard, row.id, index, pages.length, page.links.length > 0);
    for (const [at, link] of page.links.entries()) {
      keyboard.url(link.label, link.url);
      if (at < page.links.length - 1) keyboard.row();
    }
    const replyMarkup = { reply_markup: keyboard };
    try {
      const shown = await editHtmlMessage(api, logger, row.chatId, row.cardMessageId, page.html, page.plain, replyMarkup);
      if (index === 0) await memory?.recordEdit(row.chatId, row.cardMessageId, shown);
    } catch (error) {
      if (notModified(error)) return;
      logError(logger, error, 'card_edit_failed');
      if (index !== 0) return;
      try {
        // The fallback message is a new one: the row follows it, so a press on its buttons still finds the card.
        const sentId = await sendHtmlPart(api, logger, row.chatId, page.html, replyMarkup, page.plain);
        await store.setCardMessage(row.id, sentId);
        await memory?.recordEdit(row.chatId, sentId, page.plain);
      } catch (sendError) {
        logError(logger, sendError, 'card_result_send_failed');
      }
    }
  }

  /**
   * A press on a page button: the same asker rule as Do it, answered at once;
   * the card shows the page once any work on the card has finished. Nothing is
   * written, so an expired, cancelled or running card answers as it does to Do it.
   * A card that waits shows its pages only to someone whose tier may run them.
   */
  press(row: PendingAction, payload: ActionPayload | null, page: number | undefined, exec: boolean): { toast?: string; after?: () => Promise<void> } {
    if (page === undefined) return { toast: toast.stale };
    if (row.state !== 'pending' && row.state !== 'done' && row.state !== 'failed' && row.state !== 'interrupted') {
      return { toast: row.state === 'expired' ? toast.expired : toast.handled };
    }
    if (row.state === 'pending' && row.expiresAt <= this.deps.clock()) return { toast: toast.expired };
    if (row.state === 'pending' && (payload === null || !withinTier(payload, exec))) return { toast: toast.stale };
    if (row.state !== 'pending' && !keptWithinTier(parseBatchResult(row.payload), exec)) return { toast: toast.stale };
    return { after: () => this.show(row.id, page - 1, exec) };
  }

  /** Edits a long card to the page at `index`, from the row as it is now: the card while it waits, its kept result pages once it has run. */
  private async show(id: string, index: number, exec: boolean): Promise<void> {
    const { store, api, logger, clock } = this.deps;
    const row = await store.getPending(id);
    if (row === null || row.cardMessageId === null) return;
    if (row.state === 'pending') {
      if (row.expiresAt <= clock()) return;
      const payload = parsePayload(row.payload);
      const starts = payload?.kind === 'linear_batch' ? this.startsOf(payload) : null;
      if (payload === null || payload.kind !== 'linear_batch' || starts === null || index >= starts.length || !withinTier(payload, exec)) return;
      const card = this.deps.shownCard(payload, berlinDate(clock()), batchPageAt(payload.steps.length, starts, index));
      try {
        await editHtmlMessage(api, logger, row.chatId, row.cardMessageId, card.html, card.plain, { reply_markup: pendingKeyboard(id, index, starts.length) });
      } catch (error) {
        if (!notModified(error)) logError(logger, error, 'card_page_failed');
      }
      return;
    }
    const kept = parseBatchResult(row.payload);
    if (kept === null || index >= kept.pages.length || !keptWithinTier(kept, exec)) return;
    await this.showResultPage(row, kept.pages, index, true);
  }

  /** Shows how many steps of a long card have run. The edit carries no buttons, so none can be pressed while it runs. */
  async showProgress(row: PendingAction, payload: BatchPayload, done: number): Promise<void> {
    if (row.cardMessageId === null) return;
    const html = `${updateIssuesStatus.progressHeader(payload.steps.length)}\n\n${updateIssuesStatus.running(done, payload.steps.length)}`;
    try {
      await editHtmlMessage(this.deps.api, this.deps.logger, row.chatId, row.cardMessageId, html, htmlToPlain(html));
    } catch (error) {
      if (!notModified(error)) logError(this.deps.logger, error, 'card_progress_failed');
    }
  }
}
