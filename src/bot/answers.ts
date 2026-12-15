/** How many group answers are remembered; older ones are forgotten first. */
export const GROUP_ANSWER_LIMIT = 2000;

/**
 * The message ids of RaisBobo's own answers in group chats, so a reply to
 * an answer can be told apart from a reply to another of its messages (a
 * door welcome or reminder). Held in memory only: after a restart, a reply
 * to an answer sent before it is not taken as a question, and a mention
 * still is.
 */
export class GroupAnswers {
  private readonly ids = new Set<string>();

  constructor(private readonly limit = GROUP_ANSWER_LIMIT) {}

  add(chatId: number, messageId: number): void {
    const key = `${chatId}:${messageId}`;
    this.ids.delete(key);
    this.ids.add(key);
    while (this.ids.size > this.limit) {
      const oldest = this.ids.values().next().value;
      if (oldest === undefined) break;
      this.ids.delete(oldest);
    }
  }

  has(chatId: number, messageId: number): boolean {
    return this.ids.has(`${chatId}:${messageId}`);
  }
}
