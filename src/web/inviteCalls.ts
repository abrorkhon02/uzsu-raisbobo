import type { AnswerTurnDeps } from '../bot/answerTurn';
import type { InviteSeen, InviteWish } from '../positions/inviteDesk';
import { joinText } from '../positions/words';
import type { ChatOutcome } from './chat';
import { accepted, chosenPlace } from './details';
import { isId } from './noteCalls';
import { mayReadPeople, shownInvite } from './peopleCalls';

export const INVITE_ACTIONS = ['invite_make', 'invite_share', 'invite_withdraw'] as const;
export type InviteAction = (typeof INVITE_ACTIONS)[number];
export const isInviteAction = (action: string): action is InviteAction => (INVITE_ACTIONS as readonly string[]).includes(action);

export interface InviteCallDeps {
  answer: Pick<AnswerTurnDeps, 'access' | 'structure' | 'logger' | 'inviteDesk' | 'invites'>;
  /** Counts one call by this person; false over the limit. */
  mayCall: (action: InviteAction, userId: number) => boolean;
}

/** What the inviter typed, read as the details form reads it; the address may be left out. */
function readWish(body: Record<string, unknown>): { wish: InviteWish } | { fields: string[] } {
  const firstName = accepted('name', body.firstName);
  const none = body.email === undefined || body.email === null || (typeof body.email === 'string' && body.email.trim() === '');
  const email = none ? null : accepted('email', body.email);
  const place = chosenPlace(body);
  const wrong = 'fields' in place ? place.fields : place.wish === null ? ['team'] : [];
  const unread = !none && email === null;
  if (firstName === null || unread || 'fields' in place || place.wish === null) {
    return { fields: [...(firstName === null ? ['firstName'] : []), ...(unread ? ['email'] : []), ...wrong] };
  }
  return { wish: { firstName, place: place.wish, email } };
}

/** What the desk refuses of the words themselves, as the field of the page it is about. */
const UNFIT_FIELD = { name: 'firstName', email: 'email', place: 'team', title: 'title' } as const;

/**
 * The calls that make, share and withdraw invites by link. Whoever may read the People page may call them, and the desk
 * decides what they may do. The code is in the answer to the one who made it and nowhere else.
 */
export function inviteCalls({ answer, mayCall }: InviteCallDeps): Record<InviteAction, (userId: number, body: Record<string, unknown>) => Promise<ChatOutcome>> {
  const { inviteDesk, invites } = answer;
  const counted = (action: InviteAction, userId: number, work: () => Promise<ChatOutcome>): Promise<ChatOutcome> =>
    mayReadPeople(answer, userId, async () => (mayCall(action, userId) ? work() : { kind: 'limited' }));
  const state = (word: string): ChatOutcome => ({ kind: 'ok', body: { state: word } });
  /** The link and what goes with it into Telegram's own share sheet: nothing about the person. */
  const made = (invite: InviteSeen, code: string): ChatOutcome => {
    const link = invites.linkTo(code);
    const text = joinText(invite.place);
    const share = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`;
    return { kind: 'ok', body: { state: 'made', invite: shownInvite(invite), link, text, share } };
  };

  return {
    invite_make: (userId, body) =>
      counted('invite_make', userId, async () => {
        const read = readWish(body);
        if ('fields' in read) return { kind: 'invalid', fields: read.fields };
        const result = await inviteDesk.make(userId, read.wish);
        if (result.outcome === 'made') return made(result.invite, result.code);
        if (result.outcome === 'refused' || result.outcome === 'full') return state(result.outcome);
        return { kind: 'invalid', fields: [UNFIT_FIELD[result.outcome]] };
      }),

    invite_share: (userId, { id }) =>
      counted('invite_share', userId, async () => {
        if (!isId(id)) return { kind: 'bad_request' };
        const result = await inviteDesk.share(userId, id);
        return result.outcome === 'made' ? made(result.invite, result.code) : state(result.outcome);
      }),

    invite_withdraw: (userId, { id }) =>
      counted('invite_withdraw', userId, async () => (isId(id) ? state((await inviteDesk.withdraw(userId, id)).outcome) : { kind: 'bad_request' })),
  };
}
