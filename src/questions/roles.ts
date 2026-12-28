import type { Access, LookupLog } from '../access';
import type { AccessGroup } from '../accessRegister';
import type { QuestionRole } from './rules';

/**
 * Who somebody is for a question, asked of Telegram now by the rules of access itself; null when it could not be asked.
 * Somebody who is neither an exec nor an officer is a member, who neither asks nor is asked. Who may ask whom is
 * `rules.ts` alone. Without `fresh`, the minute's remembered answer serves: for a list of names to choose from, never
 * for a check before something is sent or shown.
 */
export async function questionRole(access: Access, userId: number, { fresh = true }: { fresh?: boolean } = {}): Promise<QuestionRole | null> {
  const decision = access.forDecision();
  const log: LookupLog = { failed: false };
  const leadsIn = await decision.leadership(userId, { fresh, log });
  const tier = await decision.provenTier(userId, { fresh });
  const isUnknown = (): boolean => log.failed || access.register.positions?.suspended(userId) === true;
  if (tier === null || isUnknown()) return null;
  if (tier.kind === 'exec') {
    const leads = leadsIn('DE') || leadsIn('UK');
    return { userId, rank: leads ? 'leadership' : 'exec', countries: [] };
  }
  if (tier.kind !== 'officer') return { userId, rank: 'member', countries: [] };
  const groups: AccessGroup[] = [];
  for (const group of decision.register.groups) {
    if (group.kind === 'exec' && (await decision.inGroup(userId, group.chatId, { fresh, log }))) groups.push(group);
  }
  // A group that could not be asked might have held the country they share.
  if (isUnknown()) return null;
  const countries = [...new Set(groups.filter((group) => access.countsIn(userId, group)).map(({ country }) => country))];
  return { userId, rank: countries.length === 0 ? 'member' : 'officer', countries };
}
