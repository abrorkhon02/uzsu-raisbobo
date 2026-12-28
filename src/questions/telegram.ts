import { createHash } from 'node:crypto';
import { InputFile, type Api } from 'grammy';
import type { Message } from 'grammy/types';
import { logError, type Logger } from '../logger';
import { sendFailure } from '../reminders/privateSend';
import type { QuestionFile, TurnQuestionFile } from './types';

// What a question needs of Telegram before anything is stored, for the card tool and for the app alike.

/**
 * An uploaded file, sent silently to the sender's own private chat with Rais so that Telegram holds it; null when
 * Telegram refuses it. No byte of it is kept.
 */
export async function sendToOwnChat(
  api: Pick<Api, 'sendDocument'>,
  logger: Logger,
  userId: number,
  { name, kind, size, bytes }: Extract<TurnQuestionFile, { bytes: Uint8Array }>,
  caption: string,
): Promise<QuestionFile | null> {
  try {
    const sent: Message = await api.sendDocument(userId, new InputFile(bytes, name), { caption, disable_notification: true, disable_content_type_detection: true });
    // Telegram keeps some kinds as a sticker or an animation whatever they were sent as.
    const fileId = sent.document?.file_id ?? sent.animation?.file_id ?? sent.sticker?.file_id;
    return fileId === undefined ? null : { fileId, name, kind, size };
  } catch (error) {
    logError(logger, error, 'question_upload_failed');
    return null;
  }
}

/** Whether Rais can write to the person in private: a sign of typing is refused like a message, and leaves none. */
export async function reachable(api: Pick<Api, 'sendChatAction'>, userId: number): Promise<boolean> {
  try {
    await api.sendChatAction(userId, 'typing');
    return true;
  } catch (error) {
    // Anything but a refusal of this chat says nothing about the person: the send itself will tell.
    return sendFailure(error) !== 'unreachable';
  }
}

/** The name a page knows a stored file by; the id Telegram keeps it under never leaves the server. */
export const fileKey = (fileId: string): string => createHash('sha256').update(fileId).digest('base64url').slice(0, 22);
