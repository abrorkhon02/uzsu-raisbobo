import { Composer } from 'grammy';
import type { Clock } from '../clock';
import { logError, type Logger } from '../logger';
import type { Store } from '../store/types';
import type { BotContext } from './context';

export interface PollComposerOptions {
  store: Store;
  logger: Logger;
  clock: Clock;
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
      if (!poll) return;
      await options.store.recordPollAnswer({
        pollId: poll.id,
        telegramUserId: answer.user.id,
        optionIds: [...answer.option_ids],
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
      if (!poll) return;
      await options.store.updatePollTotals(
        poll.id,
        { counts: update.options.map((option) => option.voter_count), voters: update.total_voter_count },
        update.is_closed ? options.clock() : null,
      );
    } catch (error) {
      logError(options.logger, error, 'poll_update_failed');
    }
  });

  return composer;
}
