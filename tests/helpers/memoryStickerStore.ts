import type { StickerStore } from '../../src/stickers/types';

/** The stickers' state in memory, for whole turns; the uniqueness under parallel claims is tested in tests/db. */
export class MemoryStickerStore implements StickerStore {
  private readonly off = new Set<number>();
  private readonly finishes = new Set<string>();
  private readonly sends: { day: string; chatId: number; userId: number }[] = [];

  isOff(userId: number): Promise<boolean> {
    return Promise.resolve(this.off.has(userId));
  }

  setOff(userId: number, off: boolean): Promise<void> {
    if (off) this.off.add(userId);
    else this.off.delete(userId);
    return Promise.resolve();
  }

  finished(userId: number, day: string, issueId: string): Promise<number> {
    this.finishes.add(`${userId} ${day} ${issueId}`);
    return Promise.resolve([...this.finishes].filter((row) => row.startsWith(`${userId} ${day} `)).length);
  }

  claim(day: string, chatId: number, userId: number): Promise<boolean> {
    if (this.sends.some((row) => row.day === day && (row.chatId === chatId || row.userId === userId))) return Promise.resolve(false);
    this.sends.push({ day, chatId, userId });
    return Promise.resolve(true);
  }

  prune(beforeDay: string): Promise<void> {
    for (const key of this.finishes) if (key.split(' ')[1]! < beforeDay) this.finishes.delete(key);
    for (let at = this.sends.length - 1; at >= 0; at -= 1) if (this.sends[at]!.day < beforeDay) this.sends.splice(at, 1);
    return Promise.resolve();
  }
}
