import type { Api } from 'grammy';
import { GrammyError } from 'grammy';
import type { Store } from './store/types';
import { HTML_OPTIONS } from './text';

/** One message that is posted once, pinned silently and then edited. */
export interface PinnedBoard {
  /** Names its place in the store. */
  key: string;
  chatId: number;
  /** Null in a group without topics. */
  topicId: number | null;
  /** HTML. */
  text: string;
  /** Of what decides whether the message is edited. */
  contentHash: string;
}

export interface PinnedBoardOptions {
  store: Pick<Store, 'getBoard' | 'saveBoard'>;
  api: Pick<Api, 'sendMessage' | 'editMessageText' | 'pinChatMessage'>;
  /** The stored message is gone, so a new one is posted. */
  onGone?: () => void;
  /** Called at every refused try. */
  onPinRefused?: (error: unknown, messageId: number) => void;
}

export type BoardOutcome = { result: 'posted' | 'edited' | 'unchanged'; pinned: boolean };

/** The table holds a number for every topic; Telegram gives none of its own the 0. */
const NO_TOPIC = 0;

const refusedWith = (error: unknown, pattern: RegExp): boolean => error instanceof GrammyError && error.error_code === 400 && pattern.test(error.description);
const isGone = (error: unknown): boolean => refusedWith(error, /message to edit not found|MESSAGE_ID_INVALID|message can't be edited/i);
/** Telegram answers 400 when the message is pinned already; that is the state wanted. */
const isAlreadyPinned = (error: unknown): boolean => refusedWith(error, /already pinned/i);
const isNotModified = (error: unknown): boolean => refusedWith(error, /message is not modified/i);

/**
 * Brings the stored message of a board up to date, or posts it when there is none. `pinned` is true when this call pinned
 * it; a board whose pin was refused is stored unpinned, and the next call tries again. Rejects when Telegram takes
 * neither the edit nor the post.
 */
export async function syncPinnedBoard(options: PinnedBoardOptions, board: PinnedBoard, at: Date): Promise<BoardOutcome> {
  const { store, api, onGone } = options;
  const { key, chatId, text, contentHash } = board;
  const stored = await store.getBoard(key);
  // A board stored for another chat or topic (the config moved) is not the message of this place.
  if (stored === null || stored.chatId !== chatId || stored.topicId !== (board.topicId ?? NO_TOPIC)) return post(options, board, at);
  let result: BoardOutcome['result'] = 'unchanged';
  if (stored.contentHash !== contentHash) {
    try {
      await api.editMessageText(chatId, stored.messageId, text, HTML_OPTIONS);
      result = 'edited';
    } catch (error) {
      if (isGone(error)) {
        onGone?.();
        return post(options, board, at);
      }
      if (!isNotModified(error)) throw error;
    }
  }
  const pinned = stored.pinned || (await pin(options, chatId, stored.messageId));
  if (stored.contentHash !== contentHash || pinned !== stored.pinned) await store.saveBoard({ ...stored, contentHash, pinned }, at);
  return { result, pinned: pinned && !stored.pinned };
}

async function post(options: PinnedBoardOptions, { key, chatId, topicId, text, contentHash }: PinnedBoard, at: Date): Promise<BoardOutcome> {
  const sent = await options.api.sendMessage(chatId, text, { ...HTML_OPTIONS, ...(topicId === null ? {} : { message_thread_id: topicId }), disable_notification: true });
  const pinned = await pin(options, chatId, sent.message_id);
  await options.store.saveBoard({ departmentKey: key, chatId, topicId: topicId ?? NO_TOPIC, messageId: sent.message_id, contentHash, pinned }, at);
  return { result: 'posted', pinned };
}

async function pin({ api, onPinRefused }: PinnedBoardOptions, chatId: number, messageId: number): Promise<boolean> {
  try {
    await api.pinChatMessage(chatId, messageId, { disable_notification: true });
    return true;
  } catch (error) {
    if (isAlreadyPinned(error)) return true;
    onPinRefused?.(error, messageId);
    return false;
  }
}
