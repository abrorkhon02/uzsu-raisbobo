import { z } from 'zod';
import { POSITION_COUNTRIES, POSITION_RANKS, POSITION_TEAMS } from '../positions/types';

// The cards of invites by link. Neither holds a code: a code is made at the press and stands in the button alone.

const place = {
  country: z.enum(POSITION_COUNTRIES),
  team: z.enum(POSITION_TEAMS).nullable(),
  rank: z.enum(POSITION_RANKS),
  title: z.string().nullable(),
};

export const inviteCardSchemas = [
  z.object({
    kind: z.literal('invite_person'),
    askerName: z.string(),
    firstName: z.string().min(1),
    ...place,
    email: z.string().min(3).nullable(),
    /** Set once the link is made: the day it stops working. */
    endsAt: z.string().optional(),
  }),
  z.object({
    kind: z.literal('change_invite'),
    askerName: z.string(),
    action: z.enum(['share', 'withdraw']),
    inviteId: z.uuid(),
    firstName: z.string(),
    ...place,
    /** When the invite was sent. */
    sentAt: z.string(),
    endsAt: z.string().optional(),
  }),
] as const;

export type InvitePersonPayload = z.infer<(typeof inviteCardSchemas)[0]>;
export type ChangeInvitePayload = z.infer<(typeof inviteCardSchemas)[1]>;
export type InviteCardPayload = InvitePersonPayload | ChangeInvitePayload;

export const isInviteCard = (payload: { kind: string }): payload is InviteCardPayload => payload.kind === 'invite_person' || payload.kind === 'change_invite';
