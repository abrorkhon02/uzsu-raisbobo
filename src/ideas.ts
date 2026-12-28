import { InlineKeyboard, type Api } from 'grammy';
import type { MiddlewareFn } from 'grammy';
import { berlinDate, berlinHour, type Clock } from './clock';
import type { BotContext } from './bot/context';
import { logError, type Logger } from './logger';
import { IDEA_NAMES } from './copy';
import { notModified } from './services/batchPages';
import type { Idea, IdeaKind, Store } from './store/types';
import { escapeHtml, truncate, visibleLength } from './text';
import { joinedNames } from './tools/assignee';

/** How often the digest job checks whether it is due. */
export const IDEAS_DIGEST_INTERVAL_MS = 5 * 60 * 1000;
/** The Berlin hour the digest goes out at or after. */
export const IDEAS_DIGEST_HOUR = 9;
/** Decided ideas /ideas lists after the new ones. */
export const DECIDED_IDEAS_SHOWN = 10;

const MAX_MESSAGE_CHARS = 3800;
const MAX_SUMMARY_SHOWN = 220;
const MAX_NEW_SHOWN = 20;
const UNKNOWN_ASKER = 'a member';

/** The claim key of one Berlin day's digest. */
export function ideasDigestKey(date: string): string {
  return `ideas_digest:${date}`;
}

export const ideaCopy = {
  /** What the message holds, first word first: "Fault", "Reports (2)", "Faults and ideas (3)". */
  digestHeader: (ideas: readonly Pick<Idea, 'kind'>[]): string => {
    const kinds = sortsOf(ideas);
    const one = ideas.length === 1;
    const words = kinds.map((kind, at) => `${at === 0 ? IDEA_NAMES[kind] : IDEA_NAMES[kind].toLowerCase()}${one ? '' : 's'}`);
    return one ? words[0]! : `${joinedNames(words, 'and')} (${ideas.length})`;
  },
  ideasHeader: (ideas: readonly Pick<Idea, 'kind'>[]): string => {
    const kinds = sortsOf(ideas);
    return kinds.every((kind) => kind === 'idea') ? 'New ideas' : `New ${joinedNames(kinds.map((kind) => `${IDEA_NAMES[kind].toLowerCase()}s`), 'and')}`;
  },
  decidedHeader: 'Decided',
  none: 'No ideas yet.',
  take: (n: number): string => `Take ${n}`,
  skip: (n: number): string => `Skip ${n}`,
  toastTaken: 'Taken',
  toastSkipped: 'Skipped',
  toastGone: 'Already decided',
  toastNotOwner: 'Not for you',
  failed: 'Ideas could not be read just now. Try again later.',
} as const;

const CALLBACK = /^idea:(take|skip):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** The kinds among `ideas`, in the order they first come. */
const sortsOf = (ideas: readonly Pick<Idea, 'kind'>[]): IdeaKind[] => [...new Set(ideas.map((idea) => idea.kind))];

/** The callback data of a Take or Skip button. */
export function ideaCallbackData(action: 'take' | 'skip', id: string): string {
  return `idea:${action}:${id}`;
}

type IdeaStore = Pick<Store, 'listIdeas' | 'markIdeasNotified' | 'decideIdea' | 'findRegisterPersonByContact'>;

/** The asker's register name; a failed lookup is logged and shows the generic name. */
async function askerName(store: Pick<Store, 'findRegisterPersonByContact'>, logger: Logger, askerId: number): Promise<string> {
  try {
    const person = await store.findRegisterPersonByContact({ telegramId: askerId });
    return person === null || person.name.trim() === '' ? UNKNOWN_ASKER : person.name;
  } catch (error) {
    logError(logger, error, 'idea_asker_lookup_failed');
    return UNKNOWN_ASKER;
  }
}

/** `named` puts the kind before the title, for a message that holds more than one kind. */
async function newBlock(store: IdeaStore, logger: Logger, idea: Idea, n: number, named: boolean): Promise<string> {
  const who = await askerName(store, logger, idea.askerId);
  return [
    `<b>${n}. ${named ? `${IDEA_NAMES[idea.kind]}: ` : ''}${escapeHtml(idea.title)}</b>`,
    escapeHtml(truncate(idea.summary, MAX_SUMMARY_SHOWN)),
    `${escapeHtml(who)}, ${berlinDate(idea.createdAt)}`,
  ].join('\n');
}

interface Rendered {
  text: string;
  keyboard: InlineKeyboard;
  /** The ideas that got a block, in order. */
  shown: Idea[];
}

/**
 * The message of `ideas` with a Take and a Skip button each, then the `decided` lines, as many whole rows as fit one
 * Telegram message by their visible length. Nothing is cut inside a row. The header is given the ideas
 * shown; its length for every idea offered is what the rows are measured against.
 */
async function renderNew(store: IdeaStore, logger: Logger, header: (ideas: readonly Idea[]) => string, ideas: readonly Idea[], decided: readonly string[]): Promise<Rendered> {
  const keyboard = new InlineKeyboard();
  const shown: Idea[] = [];
  const blocks: string[] = [];
  const offered = ideas.slice(0, MAX_NEW_SHOWN);
  let size = visibleLength(header(offered));
  const named = sortsOf(offered).length > 1;
  for (const idea of offered) {
    const block = await newBlock(store, logger, idea, shown.length + 1, named);
    const blockSize = visibleLength(block) + 2;
    if (shown.length > 0 && size + blockSize > MAX_MESSAGE_CHARS) break;
    blocks.push(block);
    shown.push(idea);
    size += blockSize;
    const n = shown.length;
    if (n > 1) keyboard.row();
    keyboard.text(ideaCopy.take(n), ideaCallbackData('take', idea.id)).text(ideaCopy.skip(n), ideaCallbackData('skip', idea.id));
  }
  if (shown.length === 0) size = 0;
  const parts = blocks.length > 0 ? [`<b>${escapeHtml(header(shown))}</b>`, ...blocks] : [];
  const rows: string[] = [];
  let restSize = visibleLength(ideaCopy.decidedHeader) + 2;
  for (const line of decided) {
    if (size + restSize + visibleLength(line) + 1 > MAX_MESSAGE_CHARS) break;
    rows.push(line);
    restSize += visibleLength(line) + 1;
  }
  if (rows.length > 0) parts.push(`<b>${ideaCopy.decidedHeader}</b>\n${rows.join('\n')}`);
  return { text: parts.join('\n\n'), keyboard, shown };
}

export interface IdeasDigestOptions {
  store: IdeaStore & Pick<Store, 'claimJobRun' | 'retryJobRun' | 'finishJobRun' | 'failJobRun'>;
  api: Pick<Api, 'sendMessage'>;
  logger: Logger;
  clock: Clock;
  /** The owner's private chat. */
  ownerId: number;
  /** Berlin hour at or after which the digest is due; default 9. */
  hour?: number;
}

/**
 * One tick of the daily digest: at or after 09:00 Berlin the day's job row is claimed once, and the owner gets one
 * message of the new ideas no digest included yet, each with Take and Skip. Nothing is sent without such ideas.
 * Returns true when a message went out. A failure moves the claim to `failed`, which the next tick retries.
 */
export async function runIdeasDigestTick(options: IdeasDigestOptions): Promise<boolean> {
  const { store, api, logger, clock, ownerId } = options;
  const now = clock();
  if (berlinHour(now) < (options.hour ?? IDEAS_DIGEST_HOUR)) return false;
  const key = ideasDigestKey(berlinDate(now));
  try {
    if (!(await store.claimJobRun(key, now)) && !(await store.retryJobRun(key, now))) return false;
  } catch (error) {
    logError(logger, error, 'ideas_digest_failed');
    return false;
  }
  let sent = false;
  try {
    // Oldest first, selected before the limit: a backlog is worked off in the order it came in.
    const fresh = await store.listIdeas({ status: 'new', notified: false, limit: MAX_NEW_SHOWN, order: 'oldest' });
    const rendered = await renderNew(store, logger, ideaCopy.digestHeader, fresh, []);
    if (rendered.shown.length > 0) {
      await api.sendMessage(ownerId, rendered.text, { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: rendered.keyboard });
      sent = true;
      await store.markIdeasNotified(
        rendered.shown.map((idea) => idea.id),
        now,
      );
      logger.info({ event: 'ideas_digest_sent', count: rendered.shown.length, ids: rendered.shown.map((idea) => idea.id) }, 'ideas digest sent');
    }
    await store.finishJobRun(key, now);
    return sent;
  } catch (error) {
    if (sent) {
      logError(logger, error, 'ideas_digest_finish_failed');
      return true;
    }
    await store.failJobRun(key).catch((failError: unknown) => logError(logger, failError, 'ideas_digest_failed'));
    logError(logger, error, 'ideas_digest_failed');
    return false;
  }
}

export interface IdeasComposerOptions {
  store: IdeaStore;
  logger: Logger;
  clock: Clock;
  /** The owner's Telegram user id; the only one who may use /ideas and the Take and Skip buttons. */
  ownerId: number;
}

const IDEAS_COMMAND = /^\/ideas(?:@(\w+))?(?=\s|$)/i;

/**
 * `/ideas` in the owner's private chat, and the Take and Skip buttons of the digest and of `/ideas`. A command from
 * anyone else, or in a group, passes on as if it did not exist; a button pressed by anyone else changes nothing.
 */
export function ideasComposer(options: IdeasComposerOptions): MiddlewareFn<BotContext> {
  const { store, logger, ownerId } = options;
  return async (ctx, next) => {
    const data = ctx.callbackQuery?.data;
    if (data !== undefined && data.startsWith('idea:')) {
      await press(ctx, data, options);
      return;
    }
    const message = ctx.message;
    const text = message?.text;
    if (message === undefined || text === undefined || !IDEAS_COMMAND.test(text)) return next();
    const handle = text.match(IDEAS_COMMAND)?.[1];
    if (handle !== undefined && handle.toLowerCase() !== ctx.me.username.toLowerCase()) return next();
    const from = message.from;
    if (from === undefined || from.is_bot || from.id !== ownerId || message.chat.type !== 'private') return next();
    try {
      // Oldest first, as in the digest: with a backlog the oldest ideas stay reachable.
      const fresh = await store.listIdeas({ status: 'new', limit: MAX_NEW_SHOWN, order: 'oldest' });
      const taken = await store.listIdeas({ status: 'taken', limit: DECIDED_IDEAS_SHOWN });
      const skipped = await store.listIdeas({ status: 'skipped', limit: DECIDED_IDEAS_SHOWN });
      const decided = [...taken, ...skipped]
        .sort((a, b) => (b.decidedAt?.getTime() ?? 0) - (a.decidedAt?.getTime() ?? 0))
        .slice(0, DECIDED_IDEAS_SHOWN);
      const lines = decided.map((idea) => `${idea.status === 'taken' ? 'Taken' : 'Skipped'}: ${escapeHtml(idea.title)}`);
      const rendered = await renderNew(store, logger, ideaCopy.ideasHeader, fresh, lines);
      if (rendered.text === '') {
        await ctx.reply(ideaCopy.none);
        return;
      }
      await ctx.reply(rendered.text, {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        ...(rendered.shown.length > 0 ? { reply_markup: rendered.keyboard } : {}),
      });
      logger.info({ event: 'ideas_listed', new: rendered.shown.length, decided: decided.length }, 'ideas listed');
    } catch (error) {
      logError(logger, error, 'ideas_command_failed');
      await ctx.reply(ideaCopy.failed).catch(() => undefined);
    }
  };
}

async function press(ctx: BotContext, data: string, options: IdeasComposerOptions): Promise<void> {
  const { store, logger, clock, ownerId } = options;
  const answer = (text?: string): Promise<unknown> =>
    ctx.answerCallbackQuery(text === undefined ? {} : { text }).catch((error: unknown) => logError(logger, error, 'press_answer_failed'));
  if (ctx.from?.id !== ownerId) {
    logger.warn({ event: 'idea_press_refused' }, 'idea press refused');
    await answer(ideaCopy.toastNotOwner);
    return;
  }
  const message = ctx.callbackQuery?.message;
  const businessConnection = message !== undefined && 'business_connection_id' in message && message.business_connection_id !== undefined;
  if (message === undefined || message.date === 0 || message.chat.type !== 'private' || message.chat.id !== ownerId || businessConnection) {
    logger.warn({ event: 'idea_press_refused', reason: 'chat' }, 'idea press refused');
    await answer(ideaCopy.toastNotOwner);
    return;
  }
  const match = CALLBACK.exec(data);
  if (match === null) {
    await answer(ideaCopy.toastGone);
    return;
  }
  const action = match[1] as 'take' | 'skip';
  const id = match[2]!;
  let changed: boolean;
  try {
    changed = await store.decideIdea(id, action === 'take' ? 'taken' : 'skipped', clock());
    logger.info({ event: 'idea_decided', id, status: action === 'take' ? 'taken' : 'skipped', changed }, 'idea decided');
  } catch (error) {
    logError(logger, error, 'idea_decide_failed');
    await answer(ideaCopy.failed);
    return;
  }
  await answer(!changed ? ideaCopy.toastGone : action === 'take' ? ideaCopy.toastTaken : ideaCopy.toastSkipped);
  try {
    await dropRow(ctx, store, logger);
  } catch (error) {
    logError(logger, error, 'idea_edit_failed');
  }
}

/** Rebuilds the keyboard of the message from the ideas on it that are still `new`, so a stale press cannot bring a decided row back. */
async function dropRow(ctx: BotContext, store: IdeaStore, logger: Logger): Promise<void> {
  const message = ctx.callbackQuery?.message;
  const rows = message !== undefined && 'reply_markup' in message ? message.reply_markup?.inline_keyboard : undefined;
  if (rows === undefined) return;
  const listed = rows.map((row) => {
    const data = row.find((button) => 'callback_data' in button)?.callback_data;
    return { row, id: data === undefined ? null : CALLBACK.exec(data)?.[2] ?? null };
  });
  const ids = listed.flatMap((entry) => (entry.id === null ? [] : [entry.id]));
  const open = new Set((await store.listIdeas({ status: 'new', ids, limit: Math.max(ids.length, 1) })).map((idea) => idea.id));
  const kept = listed.filter((entry) => entry.id === null || open.has(entry.id)).map((entry) => entry.row);
  await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: kept } }).catch((error: unknown) => {
    if (!notModified(error)) logError(logger, error, 'idea_edit_failed');
  });
}
