import type { Api } from 'grammy';
import { HTML_OPTIONS } from '../text';

export { HTML_OPTIONS };

type SendExtra = NonNullable<Parameters<Api['sendMessage']>[2]>;
type EditExtra = NonNullable<Parameters<Api['editMessageText']>[3]>;

/** Sends HTML text. The caller escapes every user value first. Notifications stay normal. */
export function sendHtml(api: Api, chatId: number, text: string, extra: SendExtra = {}) {
  return api.sendMessage(chatId, text, { ...extra, ...HTML_OPTIONS });
}

/** Edits a message to HTML text. */
export function editHtml(api: Api, chatId: number, messageId: number, text: string, extra: EditExtra = {}) {
  return api.editMessageText(chatId, messageId, text, { ...extra, ...HTML_OPTIONS });
}
