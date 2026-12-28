import type { Access, DecisionLookups, LookupLog } from '../access';
import { logError, type Logger } from '../logger';
import type { Store } from '../store/types';
import { groupSummaryDecision, summaryRoles } from './chatSummaries';

/** What the evidence of a summary's scope is read from. */
export interface SummaryAccessDeps {
  access: Access;
  store: Pick<Store, 'findRegisterPersonByContact' | 'listStructureRoles'>;
  logger: Logger;
}

/**
 * Whether one person may summarise every one of these chats right now: the one answer for a summary being delivered and
 * for a page made from it being opened later. Reads the person's roles and, for each chat only their membership could
 * grant, a fresh membership probe; the returned decision reads the register's exclusions and group configuration and
 * the positions when it is taken. No chats, a failed lookup or a chat no longer registered is a no; `log` hears of a failed one.
 */
export async function summaryEvidence(deps: SummaryAccessDeps, personId: number, chatIds: readonly number[], lookups: DecisionLookups, log?: LookupLog): Promise<() => boolean> {
  const { access, store, logger } = deps;
  const failed = (): false => {
    if (log !== undefined) log.failed = true;
    return false;
  };
  if (chatIds.length === 0) return () => false;
  let roles: Awaited<ReturnType<typeof summaryRoles>>;
  try {
    roles = await summaryRoles(store, access.register, personId, { lookups, ...(log === undefined ? {} : { log }) });
  } catch (error) {
    logError(logger, error, 'summary_scope_failed');
    failed();
    return () => false;
  }
  const excluded = (chatId: number): boolean => (access.register.memory?.exclude ?? []).includes(chatId);
  const members = new Map<number, boolean>();
  await Promise.all(
    chatIds.map(async (chatId) => {
      const group = access.group(chatId);
      if (group === undefined || excluded(chatId)) return;
      if (groupSummaryDecision(roles(), group, undefined) === 'probe') members.set(chatId, await access.inGroup(personId, chatId, { fresh: true, lookups, ...(log === undefined ? {} : { log }) }).catch(failed));
    }),
  );
  return () =>
    chatIds.every((chatId) => {
      const group = access.group(chatId);
      return group !== undefined && !excluded(chatId) && groupSummaryDecision(roles(), group, members.get(chatId)) === 'allowed';
    });
}
