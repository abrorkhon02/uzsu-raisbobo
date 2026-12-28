import type { Api } from 'grammy';
import type { Store } from '../store/types';
import { MAX_OPEN_PER_PERSON, mayAsk, type QuestionRole } from './rules';
import { reachable } from './telegram';
import type { LeftOut } from './types';

// Whether a person can be asked now, for the card tool and for the app alike.

/** A person who cannot be asked, and why. */
export type AskRefusal = Exclude<LeftOut, { why: 'file_too_big' | 'file_refused' }>;

export interface AskCheckDeps {
  store: Pick<Store, 'questions'>;
  api: Pick<Api, 'sendChatAction'>;
  /** Who somebody is for a question, asked now; null when it could not be asked. */
  role: (userId: number) => Promise<QuestionRole | null>;
}

/**
 * Each of these in their order, asked or refused: themselves, a rank the asker may not ask, too many open questions
 * waiting, or no private chat with Rais, which somebody without a Telegram id has none of either. Null when somebody's
 * rank could not be asked.
 */
export async function checkAsked(
  { store, api, role }: AskCheckDeps,
  asker: QuestionRole,
  wanted: readonly { userId: number | null; name: string }[],
): Promise<{ asked: { userId: number; name: string }[]; refused: AskRefusal[] } | null> {
  const open = await store.questions.countOpen(wanted.flatMap(({ userId }) => userId ?? []));
  const asked: { userId: number; name: string }[] = [];
  const refused: AskRefusal[] = [];
  for (const { userId, name } of wanted) {
    if (userId === asker.userId) {
      refused.push({ why: 'self' });
      continue;
    }
    if (userId === null) {
      refused.push({ why: 'unreachable', userId, name });
      continue;
    }
    const theirs = await role(userId);
    if (theirs === null) return null;
    const waiting = open.get(userId) ?? 0;
    if (!mayAsk(asker, theirs)) refused.push({ why: 'not_allowed', userId, name });
    else if (waiting >= MAX_OPEN_PER_PERSON) refused.push({ why: 'full', userId, name, open: waiting });
    else if (!(await reachable(api, userId))) refused.push({ why: 'unreachable', userId, name });
    else asked.push({ userId, name });
  }
  return { asked, refused };
}
