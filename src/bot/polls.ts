import { Composer } from 'grammy';
import type { Clock } from '../clock';
import { pollTotalsOf } from '../services/pollSnapshot';
import { logError, type Logger } from '../logger';
import type { Store } from '../store/types';
import type { BotContext } from './context';

export interface PollComposerOptions {
  store: Store;
  logger: Logger;
  clock: Clock;
}

const MAX_VOTER_NAME_CHARS = 256;

/** The Telegram first and last name, or null when the account has neither. */
function displayName(user: { first_name?: string; last_name?: string }): string | null {
  const name = [user.first_name, user.last_name].filter((part) => part !== undefined && part !== '').join(' ').trim();
  return name === '' ? null : name.slice(0, MAX_VOTER_NAME_CHARS);
}

/**
 * Votes and counts of the polls Rais created. A poll or vote for any other poll is ignored: the bot stores
 * nothing about polls it did not create. A vote replaces the person's earlier one and an empty vote (a
 * retraction) removes it. Telegram's latest per-option counts and the closed state are kept on the poll. The
 * handlers never fail the update loop; a store error is logged without the voter or the poll text.
 */
export function pollComposer(options: PollComposerOptions): Composer<BotContext> {
  const composer = new Composer<BotContext>();

  composer.on('poll_answer', async (ctx) => {
    const answer = ctx.pollAnswer;
    // A vote cast as an anonymous chat has no person to record.
    if (!answer.user) return;
    try {
      const poll = await options.store.findPollByTelegramId(answer.poll_id);
      // Telegram sends no answer of an anonymous poll; one that arrives anyway is not stored.
      if (!poll || poll.anonymous) return;
      await options.store.recordPollAnswer({
        pollId: poll.id,
        telegramUserId: answer.user.id,
        optionIds: [...answer.option_ids],
        optionPersistentIds: [...(answer.option_persistent_ids ?? [])],
        voterName: displayName(answer.user),
        answeredAt: options.clock(),
      });
    } catch (error) {
      logError(options.logger, error, 'poll_answer_failed');
    }
  });

  composer.on('poll', async (ctx) => {
    const update = ctx.poll;
    try {
      const poll = await options.store.findPollByTelegramId(update.id);
      // An update sent before the poll closed can arrive after it: a closed poll keeps its final counts.
      if (!poll || (poll.closedAt !== null && !update.is_closed)) return;
      await options.store.updatePollTotals(
        poll.id,
        pollTotalsOf(update),
        update.is_closed ? options.clock() : null,
      );
    } catch (error) {
      logError(options.logger, error, 'poll_update_failed');
    }
  });

  return composer;
}
