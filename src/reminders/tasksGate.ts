import type { DetailsRequest, DetailsService } from '../details/service';
import type { ExecGate } from './members';

/**
 * Runs /tasks once the details form no longer comes first. A held /tasks may run hours later, so the asker is admitted
 * again as for a new message in that chat, or nothing is posted.
 */
export async function tasksAfterDetails(
  { details, execGate }: { details: Pick<DetailsService, 'admit'>; execGate?: ExecGate | undefined },
  { audience, placement }: Pick<DetailsRequest, 'audience' | 'placement'>,
  run: () => Promise<void>,
): Promise<void> {
  const [userId, chatId] = audience.kind === 'private' ? [audience.userId, audience.userId] : [audience.askerId, audience.chatId];
  const answer = async (): Promise<void> => {
    const resume = async (): Promise<void> => {
      if (execGate && (await execGate(userId, chatId, { replay: true })) !== 'allowed') return;
      await answer();
    };
    if (await details.admit({ audience, placement, conversation: `tasks:${chatId}:${placement.threadId ?? 0}`, resume })) await run();
  };
  await answer();
}
