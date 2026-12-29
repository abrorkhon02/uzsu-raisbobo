/** What the database holds of stickers: the switch, the one sticker a day and the tasks finished on a day. No words. */
export interface StickerStore {
  /** Whether the person switched stickers off; on until then. */
  isOff(userId: number): Promise<boolean>;
  setOff(userId: number, off: boolean): Promise<void>;
  /** Notes a task finished on a Berlin day and says how many different ones the person has finished that day. */
  finished(userId: number, day: string, issueId: string): Promise<number>;
  /** Takes the one sticker of a day for this chat and this person; false when either had it already. */
  claim(day: string, chatId: number, userId: number): Promise<boolean>;
  /** Forgets the days before this one. */
  prune(beforeDay: string): Promise<void>;
}
