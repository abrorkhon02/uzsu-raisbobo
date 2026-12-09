import type { Api } from 'grammy';

/** Options of every door message and edit: HTML parse mode, link previews off. */
export const HTML_OPTIONS = { parse_mode: 'HTML', link_preview_options: { is_disabled: true } } as const;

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
