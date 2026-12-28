import type { Api } from 'grammy';
import { chatNotFound, userNotInChat } from './access';

/** What an account shows of itself at this moment. */
export interface TelegramUser {
  name: string | null;
  username: string | null;
}

/**
 * Asks Telegram for an account, in these groups first and then by itself; null when Telegram knows it in none. It fails
 * when Telegram could not be asked, so that nobody takes that for an account without a username.
 */
export async function telegramUser(api: Pick<Api, 'getChatMember' | 'getChat'>, chatIds: readonly number[], userId: number): Promise<TelegramUser | null> {
  const shown = ({ first_name, last_name, username }: { first_name?: string; last_name?: string; username?: string }): TelegramUser => ({
    name: [first_name, last_name].filter(Boolean).join(' ') || null,
    username: username ?? null,
  });
  for (const chatId of chatIds) {
    const member = await api.getChatMember(chatId, userId).catch(() => null);
    if (member !== null) return shown(member.user);
  }
  try {
    return shown(await api.getChat(userId));
  } catch (error) {
    if (chatNotFound(error) || userNotInChat(error)) return null;
    throw error;
  }
}
