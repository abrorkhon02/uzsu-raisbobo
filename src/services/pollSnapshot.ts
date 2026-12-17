import type { Poll as TelegramPoll } from '@grammyjs/types';
import type { PollTotals } from '../store/types';

/** The counts, voters and current option list of a Telegram poll, as one snapshot. */
export function pollTotalsOf(poll: Pick<TelegramPoll, 'options' | 'total_voter_count'>): PollTotals {
  return {
    counts: poll.options.map((option) => option.voter_count),
    voters: poll.total_voter_count,
    options: poll.options.map((option) => ({ persistentId: option.persistent_id, text: option.text, addedBy: option.added_by_user?.first_name?.trim() || null })),
  };
}
