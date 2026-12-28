/**
 * Where the link of a confirmed position to Linear stands. `pending`: a try that could not be finished. `none`: no account
 * has the address. `two`: more than one could be meant. `held`: it belongs to somebody else. `country`: the account is in
 * another country's workspace. `failed`: given up. `skipped`: the claim ended without anything to link. `waiting`: the
 * position was given by an invite with another address than the inviter knew, and only their word starts the link.
 */
export type PositionLink = 'linked' | 'none' | 'two' | 'held' | 'country' | 'pending' | 'failed' | 'skipped' | 'waiting';

/** What a claim needs beside its position, kept under the claim's id. */
export interface PositionRequest {
  claimId: string;
  /** Rises when name or address change while the claim is open. */
  version: number;
  /** Null once the link is settled. Never logged. */
  email: string | null;
  /** The Telegram username of the claimant, null without one. */
  username: string | null;
  deciderUsername: string | null;
  remindedAt: Date | null;
  ownerToldAt: Date | null;
  /** Null while nothing was tried. */
  link: PositionLink | null;
  linkNext: Date | null;
  /** Of a position given by an invite: when its link is given up and the address emptied. Null for every other claim. */
  linkUntil: Date | null;
}

/** The one message to a person about a claim. A send that stays `sending` is one whose end is unknown. */
export interface PositionNotice {
  claimId: string;
  recipient: number;
  messageId: number | null;
  state: 'sending' | 'sent' | 'failed';
  /** The version of the open claim the message shows, 0 for the closed card, null when it has to be drawn. */
  drawn: number | null;
}

/** Who claims, as the card shows it. */
export interface Claimant {
  email: string;
  username: string | null;
}

export interface PositionRequestStore {
  find(claimId: string): Promise<PositionRequest | null>;
  /** Writes the request of a claim; false when it has one already, which stays as it is. */
  add(claimId: string, claimant: Claimant): Promise<boolean>;
  /** New name or address of an open claim: takes them and raises the version, which is returned. Null when the claim is decided. */
  revise(claimId: string, claimant: Claimant): Promise<number | null>;
  noteDecider(claimId: string, username: string | null): Promise<void>;
  /**
   * Where the link of a decided claim stands. Without `next` it is settled: the address is emptied and nothing changes it
   * again. False when nothing was written, for an open claim or a settled one.
   */
  setLink(claimId: string, link: PositionLink, next: Date | null): Promise<boolean>;
  /** True once: the one reminder about this claim is the caller's to send. */
  claimReminder(claimId: string, now: Date): Promise<boolean>;
  /** True once: telling the owner that nobody answers is the caller's. */
  claimOwnerTold(claimId: string, now: Date): Promise<boolean>;
  /** The requests that still hold an address: open claims, and links not settled. */
  unsettled(): Promise<PositionRequest[]>;
  /** True once: the one send to this person about this claim is the caller's. */
  claimNotice(claimId: string, recipient: number): Promise<boolean>;
  /** `version` is what the message shows, null for one that is written again. */
  noticeSent(claimId: string, recipient: number, messageId: number, version: number | null): Promise<void>;
  noticeFailed(claimId: string, recipient: number): Promise<void>;
  /** What a sent message shows now. */
  drew(claimId: string, recipient: number, drawn: number | null): Promise<void>;
  notices(claimId: string): Promise<PositionNotice[]>;
  /** The sent messages that do not show their claim as it stands. */
  staleNotices(): Promise<PositionNotice[]>;
  /** True once, for a person with a stored form and no position of any kind. */
  claimPositionAsk(telegramId: number, now: Date): Promise<boolean>;
}
