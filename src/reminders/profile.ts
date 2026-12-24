import type { Api } from 'grammy';
import { groupCommands } from './copy';

export type Menu = readonly { command: string; description: string }[];

export async function syncMenu(
  api: Pick<Api, 'getMyCommands' | 'setMyCommands'>,
  scope: { type: 'all_private_chats' } | { type: 'all_group_chats' } | { type: 'chat'; chat_id: number },
  wanted: Menu,
): Promise<boolean> {
  const current = await api.getMyCommands({ scope });
  const same =
    current.length === wanted.length &&
    current.every((c, i) => c.command === wanted[i]!.command && c.description === wanted[i]!.description);
  if (same) return false;
  await api.setMyCommands(wanted, { scope });
  return true;
}

/**
 * Sets the command menu of each group that shows tasks where it differs from
 * copy.ts. The private menus belong to commandMenu.ts. Returns true when one
 * was written. A group that refuses does not keep the others from theirs; its
 * error is thrown at the end.
 */
export async function syncCommands(api: Pick<Api, 'getMyCommands' | 'setMyCommands'>, chatIds: readonly number[]): Promise<boolean> {
  const results = await Promise.allSettled(chatIds.map((chatId) => syncMenu(api, { type: 'chat', chat_id: chatId }, groupCommands)));
  const refused = results.find((result) => result.status === 'rejected');
  if (refused) throw refused.reason;
  return results.some((result) => result.status === 'fulfilled' && result.value);
}
