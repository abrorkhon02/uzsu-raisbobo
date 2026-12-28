import type { Api } from 'grammy';
import type { AccessGroup, AccessRegister } from '../accessRegister';
import type { Clock } from '../clock';
import { logError, type Logger } from '../logger';
import { teamWords } from './words';
import type { Place } from './types';

const LINK_FOR_MS = 24 * 60 * 60 * 1000;

export interface TeamGroupsDeps {
  api: Pick<Api, 'getChatMember' | 'createChatInviteLink'>;
  register: Pick<AccessRegister, 'groups'>;
  /** Rais's own account. */
  selfId: () => number;
  clock: Clock;
  logger: Logger;
}

export interface GroupButton {
  text: string;
  url: string;
}

/** The Telegram group of a team in a country, and whether Rais may let somebody into it at this moment. */
export class TeamGroups {
  constructor(private readonly deps: TeamGroupsDeps) {}

  /** `in`: they are there already. `open`: Rais may invite there. `closed`: somebody else has to add them. */
  async standing(place: Place, userId: number): Promise<'in' | 'open' | 'closed'> {
    const group = this.groupOf(place);
    if (group === null) return 'closed';
    if (await this.isIn(group.chatId, userId)) return 'in';
    return (await this.mayInvite(group.chatId)) ? 'open' : 'closed';
  }

  /** A link into the group for one person and one day, made now; null where Rais may not make one or they are there already. */
  async button(place: Place, userId: number): Promise<GroupButton | null> {
    const group = this.groupOf(place);
    if (group === null || (await this.standing(place, userId)) !== 'open') return null;
    try {
      const { invite_link: url } = await this.deps.api.createChatInviteLink(group.chatId, { member_limit: 1, expire_date: Math.floor((this.deps.clock().getTime() + LINK_FOR_MS) / 1000) });
      return { text: `Join the ${teamWords(place)} group`, url };
    } catch (error) {
      logError(this.deps.logger, error, 'group_link_failed');
      return null;
    }
  }

  /** The one group of exactly this team and country. An exec group is offered with no place below an executive one. */
  private groupOf({ country, team, rank }: Place): AccessGroup | null {
    const leading = rank === 'leadership' || rank === 'executive';
    const groups = this.deps.register.groups.filter((group) => group.branch === country && group.team === (team ?? 'leadership') && (leading || group.kind === 'members'));
    return groups.length === 1 ? groups[0]! : null;
  }

  private async isIn(chatId: number, userId: number): Promise<boolean> {
    const member = await this.ask(chatId, userId);
    return member !== null && (member.status === 'restricted' ? member.is_member : member.status !== 'left' && member.status !== 'kicked');
  }

  private async mayInvite(chatId: number): Promise<boolean> {
    const self = await this.ask(chatId, this.deps.selfId());
    return self?.status === 'administrator' && self.can_invite_users;
  }

  private ask(chatId: number, userId: number) {
    return this.deps.api.getChatMember(chatId, userId).catch(() => null);
  }
}
