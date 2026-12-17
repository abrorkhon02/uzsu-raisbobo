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
 * Sets the command menu of the Superheroes group where it differs from
 * copy.ts. The private menus belong to commandMenu.ts. Returns true when one
 * was written.
 */
export async function syncCommands(api: Pick<Api, 'getMyCommands' | 'setMyCommands'>, groupChatId?: number): Promise<boolean> {
  return groupChatId === undefined ? false : syncMenu(api, { type: 'chat', chat_id: groupChatId }, groupCommands);
}
