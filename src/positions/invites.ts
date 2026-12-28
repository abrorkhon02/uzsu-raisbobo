import type { Claimant, PositionLink } from './requests';
import type { TitledPlace } from './types';

/** An invite whose time is over stays `open`; `replaced` by a new link for the same person. */
export type InviteState = 'open' | 'taken' | 'withdrawn' | 'replaced';

/** A position offered by link. */
export interface PositionInvite extends TitledPlace {
  id: string;
  /** The hash of the code. The code itself is stored nowhere. */
  codeHash: string;
  inviter: number;
  /** Null once the invite ended without being taken, and seven days after the taking. */
  firstName: string | null;
  /** The address the inviter typed, null without one and once the invite is taken or over. Never logged. */
  email: string | null;
  createdAt: Date;
  endsAt: Date;
  state: InviteState;
  takenBy: number | null;
  takenAt: Date | null;
  /** The claim it became. */
  claimId: string | null;
  /** When the inviter said "Not them". */
  disownedAt: Date | null;
  /** Whether a link to Linear made through this invite is still to be taken back, or could be. */
  linkMade: boolean;
}

/** The form of whoever takes an invite, stored with the taking. */
export interface InviteForm extends Claimant {
  fullName: string;
  /** The position in words, for the people search. */
  position: string;
}

/** Where the link of a taken invite starts. */
export interface InviteLink {
  link: Extract<PositionLink, 'waiting'> | null;
  next: Date | null;
  until: Date | null;
}

export interface InviteReads {
  find(id: string): Promise<PositionInvite | null>;
  byCode(codeHash: string): Promise<PositionInvite | null>;
  /** The invites somebody could take at this time, of everybody, the oldest first. */
  open(now: Date): Promise<PositionInvite[]>;
}

/** The writes inside the transaction of the positions, which holds the inviter. */
export interface InviteWrites extends InviteReads {
  add(invite: PositionInvite): Promise<void>;
  /** Ends an open invite and empties name and address; false when it was not open. */
  end(id: string, state: Extract<InviteState, 'withdrawn' | 'replaced'>): Promise<boolean>;
  /** Gives an open invite to its one taker and empties the address; false when it was not open at that time. */
  take(id: string, taken: { takenBy: number; takenAt: Date; claimId: string }): Promise<boolean>;
  /** Stores the form of the taker and what the claim needs beside its position. */
  form(userId: number, claimId: string, form: InviteForm, link: InviteLink, now: Date): Promise<void>;
  /** Lets a link that waited for the inviter start now; false when none waits any more. */
  startLink(claimId: string, now: Date): Promise<boolean>;
  /** "Not them", once. */
  disown(id: string, now: Date): Promise<boolean>;
}

export interface PositionInviteStore extends InviteReads {
  /** The invite this claim came from; null for every other claim. */
  byClaim(claimId: string): Promise<PositionInvite | null>;
  /** The invites taken up to this time that `tidy` has not emptied yet. */
  settling(takenBefore: Date): Promise<PositionInvite[]>;
  /** Empties the names and addresses nobody needs any more: of invites that are over, and `takenBefore` this time. */
  tidy(now: Date, takenBefore: Date): Promise<void>;
  /** The invites after "Not them" whose link to Linear is still there. */
  owing(): Promise<PositionInvite[]>;
  /** The owner knows of a link that stays, so nothing is owed any more. */
  settled(id: string): Promise<void>;
}
