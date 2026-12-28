import { GrammyError, type Api } from 'grammy';
import type { ChatMember } from 'grammy/types';
import type { AccessGroup, AccessRegister } from '../accessRegister';
import type { Clock } from '../clock';
import { logError, type Logger } from '../logger';
import type { GroupLink } from './invites';
import type { Place } from './types';
import { teamWords } from './words';

const LINK_FOR_MS = 24 * 60 * 60 * 1000;

export interface TeamGroupsDeps {
  api: Pick<Api, 'getChatMember' | 'createChatInviteLink' | 'revokeChatInviteLink'>;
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

  /** `in`: they are there already. `open`: Rais may invite there. `closed`: somebody else has to add them. `unknown`: Telegram did not answer. */
  async standing(place: Place, userId: number): Promise<'in' | 'open' | 'closed' | 'unknown'> {
    const group = this.groupOf(place);
    if (group === null) return 'closed';
    const inside = await this.isIn(group.chatId, userId);
    if (inside !== false) return inside === null ? 'unknown' : 'in';
    const self = await this.ask(group.chatId, this.deps.selfId());
    if (self === 'unknown') return 'unknown';
    return self?.status === 'administrator' && self.can_invite_users ? 'open' : 'closed';
  }

  /** A link into the group for one person and one day, made now; null where Rais may not make one or they are there already. */
  async link(place: Place, userId: number): Promise<GroupLink | null> {
    const group = this.groupOf(place);
    if (group === null || (await this.standing(place, userId)) !== 'open') return null;
    try {
      const ends = Math.floor((this.deps.clock().getTime() + LINK_FOR_MS) / 1000);
      const { invite_link: url } = await this.deps.api.createChatInviteLink(group.chatId, { member_limit: 1, expire_date: ends });
      return { chatId: group.chatId, url, until: new Date(ends * 1000) };
    } catch (error) {
      logError(this.deps.logger, error, 'group_link_failed');
      return null;
    }
  }

  button(place: Place, { url }: GroupLink): GroupButton {
    return { text: `Join the ${teamWords(place)} group`, url };
  }

  /** Ends a link at Telegram; false when that did not come off. */
  async revoke({ chatId, url }: GroupLink): Promise<boolean> {
    try {
      await this.deps.api.revokeChatInviteLink(chatId, url);
      return true;
    } catch (error) {
      logError(this.deps.logger, error, 'group_link_revoke_failed');
      return false;
    }
  }

  /** The one group of exactly this team and country. An exec group is offered with no place below an executive one. */
  private groupOf({ country, team, rank }: Place): AccessGroup | null {
    const leading = rank === 'leadership' || rank === 'executive';
    const groups = this.deps.register.groups.filter((group) => group.branch === country && group.team === (team ?? 'leadership') && (leading || group.kind === 'members'));
    return groups.length === 1 ? groups[0]! : null;
  }

  /** Null while Telegram does not answer. */
  async isIn(chatId: number, userId: number): Promise<boolean | null> {
    const member = await this.ask(chatId, userId);
    if (member === 'unknown') return null;
    return member !== null && (member.status === 'restricted' ? member.is_member : member.status !== 'left' && member.status !== 'kicked');
  }

  /** Null where Telegram refuses: it knows no such member, or Rais is not in the group. Every other failure is no answer. */
  private async ask(chatId: number, userId: number): Promise<ChatMember | 'unknown' | null> {
    try {
      return await this.deps.api.getChatMember(chatId, userId);
    } catch (error) {
      return error instanceof GrammyError && (error.error_code === 400 || error.error_code === 403) ? null : 'unknown';
    }
  }
}
