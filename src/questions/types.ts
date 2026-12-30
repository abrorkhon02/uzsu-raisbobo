import type { IsoDate } from '../clock';

/** A file of a question or an answer: where Telegram keeps it, and what is shown of it. */
export interface QuestionFile {
  fileId: string;
  name: string;
  kind: 'image' | 'pdf' | 'text';
  size: number;
}

/** A file the message of a turn carries, which a question may take along: held by Telegram, or uploaded and still to be sent there. */
export type TurnQuestionFile = QuestionFile | (Omit<QuestionFile, 'fileId'> & { bytes: Uint8Array });

/** `left`: its asker, or the last one who could have answered, left UzSU. */
export type QuestionCloseReason = 'answered' | 'asker' | 'time' | 'left';

export type QuestionSendState = 'waiting' | 'claimed' | 'sent' | 'not_reached';

export interface QuestionPerson {
  userId: number;
  state: QuestionSendState;
  messageId: number | null;
  answer: string | null;
  answerFiles: QuestionFile[];
  answeredAt: Date | null;
}

export interface NewQuestion {
  id: string;
  askerId: number;
  text: string;
  files: QuestionFile[];
  createdAt: Date;
}

export interface Question extends NewQuestion {
  closedAt: Date | null;
  closedWhy: QuestionCloseReason | null;
}

/** A question with the rows its reader may see: every person for the asker, the own row alone for somebody asked. */
export interface QuestionView extends Question {
  people: QuestionPerson[];
}

/** A person or a file a question card leaves out, and why; worded where it is shown. A person is told apart by `userId`, null without a Telegram account. */
export type LeftOut =
  | { why: 'self' }
  | { why: 'file_too_big' | 'file_refused'; name: string }
  | { why: 'not_allowed' | 'unreachable'; userId: number | null; name: string }
  | { why: 'full'; userId: number; name: string; open: number };

export type QuestionCreated =
  | { outcome: 'created' }
  /** Nobody, too many, somebody twice or the asker among them. */
  | { outcome: 'people' }
  | { outcome: 'daily' }
  /** These have as many open questions waiting as one person may. */
  | { outcome: 'full'; userIds: number[] };

export type QuestionAnswerSaved =
  /** `complete`: everybody who was sent it has answered and nobody is still waiting to be sent. `again`: an earlier answer was replaced. */
  | { outcome: 'saved'; complete: boolean; again: boolean }
  | { outcome: 'closed' }
  /** The person was not sent this question, or it is gone. */
  | { outcome: 'not_asked' }
  /** The person gave a later answer, by a newer message or in the app, and it stays. */
  | { outcome: 'older' };

/**
 * An answer as it is saved. `messageId`: the person's own message that holds it, none for one given in the app, which
 * keeps the newest message known. `replaces`: only while that message is still the newest. `givenAt`: when the person sent
 * it, where that is before the save, as for an album that was still gathering; an answer given after that stays.
 */
export interface NewAnswer {
  text: string;
  files: QuestionFile[];
  messageId?: number;
  replaces?: number;
  givenAt?: Date;
}

/** The question a private message of somebody asked belongs to. */
export interface QuestionOfMessage {
  questionId: string;
  askerId: number;
  state: 'open' | 'closed' | 'withdrawn';
}

/** The messages in one person's private chat that show a question. */
export interface QuestionMessages {
  userId: number;
  messageId: number;
  fileMessageIds: number[];
}

export type QuestionCloser = { why: 'answered' } | { why: 'time' } | { why: 'asker'; askerId: number };

/**
 * The persistence of questions, part of the bot's Store. Each method is atomic. Who may ask whom is not judged here
 * (`rules.ts`), and neither is whether a reader still has access.
 */
export interface QuestionStore {
  /** Stores the question with its people, all waiting, unless the day or one of the people is full. `day.since` is the start of the Berlin day. */
  create(question: NewQuestion, userIds: readonly number[], day: { since: Date; limit: number }): Promise<QuestionCreated>;
  /** The questions of the asker still stored that were made at or after `since`, withdrawn ones included. */
  countAsked(askerId: number, since: Date): Promise<number>;
  /** For each of these people, the open questions still waiting for their answer. */
  countOpen(userIds: readonly number[]): Promise<Map<number, number>>;

  /** The people of open questions nothing has been sent to yet. */
  listWaiting(): Promise<{ questionId: string; askerId: number; userId: number }[]>;
  /** waiting -> claimed, before the message goes out; the question when this call won, so it is sent at most once. */
  claimSend(questionId: string, userId: number): Promise<Question | null>;
  /** claimed -> sent. False when the question was withdrawn meanwhile: the message has to be taken back. */
  markSent(questionId: string, userId: number, messageId: number): Promise<boolean>;
  /** claimed -> not reached. */
  markNotReached(questionId: string, userId: number): Promise<void>;
  /**
   * not reached -> waiting, by the asker, while `rules.ts` lets the question take another (`takesAnother`). One that had
   * closed with its last answer is open again, and its end is told anew.
   */
  retrySend(questionId: string, askerId: number, userId: number, at: Date): Promise<boolean>;
  /**
   * For the start of the process, when no send runs: every claimed person becomes not reached, and an end claimed and
   * not settled is free to be told. Returns how many people.
   */
  releaseInterruptedSends(): Promise<number>;

  /** Keeps the message one of the files went in, below a sent question. False when the question was withdrawn meanwhile: the message has to be taken back. */
  addFileMessage(questionId: string, userId: number, messageId: number): Promise<boolean>;
  /** The question the person was sent as this message of their private chat, or as a file below it: open, closed or withdrawn. */
  findByMessage(userId: number, messageId: number): Promise<QuestionOfMessage | null>;
  /** The question whose answer this message of the person holds, with that answer. */
  findByAnswer(userId: number, messageId: number): Promise<(QuestionOfMessage & { answer: string; files: QuestionFile[] }) | null>;
  /** Saves the answer, or replaces the earlier one, while the question is open. */
  saveAnswer(questionId: string, userId: number, answer: NewAnswer, at: Date): Promise<QuestionAnswerSaved>;

  /**
   * Open -> closed, once; with `asker`, only by that asker, and with `answered` only while the question is complete
   * (`rules.ts`). Whoever was still waiting to be sent it is not reached. True when this call closed it.
   */
  close(questionId: string, by: QuestionCloser, at: Date): Promise<boolean>;
  /** The open questions that are due to end: complete (`rules.ts`), or made at or before `madeBy`. */
  listDue(madeBy: Date): Promise<{ questionId: string; why: 'answered' | 'time' }[]>;
  /** The closed questions whose end message nobody has claimed yet. */
  listUntold(): Promise<string[]>;
  /** Takes the one end message before it is sent; the question with everybody when this call won. */
  claimEnd(questionId: string, at: Date): Promise<QuestionView | null>;
  /** Settles the end: it was sent, or is never to be. */
  markEndSent(questionId: string, at: Date): Promise<void>;
  /** Gives the end message back after it was certainly not delivered. */
  releaseEnd(questionId: string): Promise<void>;

  /** The asker's questions, newest first. */
  listAsked(askerId: number): Promise<QuestionView[]>;
  /** The open questions the person was sent, newest first, each with the own row alone. */
  listOpenFor(userId: number): Promise<QuestionView[]>;
  /** The question as this reader may see it, or null for everybody who neither asked it nor was sent it. */
  read(questionId: string, readerId: number): Promise<QuestionView | null>;

  /**
   * Takes the day's one mention of the person: the open questions sent to them and not answered, oldest first. Empty
   * when there is none, or the person had a mention on this day already.
   */
  claimMention(userId: number, day: IsoDate): Promise<string[]>;
  /**
   * Empties the question and its answers for its asker and marks it withdrawn: it still counts for the day, and is in
   * no list, read or count of open ones; a reply to a message of it learns only that. The private messages that show it,
   * or null when there is none.
   */
  withdraw(questionId: string, askerId: number, at: Date): Promise<QuestionMessages[] | null>;
  /** Deletes the questions made before this, answers and file ids with them; returns how many. */
  purge(madeBefore: Date): Promise<number>;
}
