import type { Access, LookupLog } from '../access';
import type { GroupCountry } from '../accessRegister';
import type { QuestionRole } from './rules';

/**
 * Who somebody is for a question, asked of Telegram now by the rules of access itself; null when it could not be asked.
 * Somebody who is neither an exec nor an officer is a member, who neither asks nor is asked. Who may ask whom is
 * `rules.ts` alone. Without `fresh`, the minute's remembered answer serves: for a list of names to choose from, never
 * for a check before something is sent or shown.
 */
export async function questionRole(access: Access, userId: number, { fresh = true }: { fresh?: boolean } = {}): Promise<QuestionRole | null> {
  if (access.register.positions?.suspended(userId) === true) return null;
  const decision = access.forDecision();
  const tier = await decision.provenTier(userId, { fresh });
  if (tier === null) return null;
  if (tier.kind === 'exec') {
    const leads = decision.leadsIn(userId, 'DE') || decision.leadsIn(userId, 'UK');
    return { userId, rank: leads ? 'leadership' : 'exec', countries: [] };
  }
  if (tier.kind !== 'officer') return { userId, rank: 'member', countries: [] };
  const log: LookupLog = { failed: false };
  const countries = new Set<GroupCountry>();
  for (const group of decision.register.groups) {
    if (group.kind === 'exec' && (await decision.inGroup(userId, group.chatId, { fresh, log }))) countries.add(group.country);
  }
  // A group that could not be asked might have held the country they share.
  return log.failed ? null : { userId, rank: 'officer', countries: [...countries] };
}
