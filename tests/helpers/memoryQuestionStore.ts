import type { IsoDate } from '../../src/clock';
import { complete, MAX_ANSWER_CHARS, MAX_OPEN_PER_PERSON, MAX_QUESTION_CHARS, MAX_QUESTION_FILE_BYTES, MAX_QUESTION_FILES, MAX_QUESTION_PEOPLE, takesAnother } from '../../src/questions/rules';
import type {
  NewAnswer,
  NewQuestion,
  Question,
  QuestionAnswerSaved,
  QuestionCloser,
  QuestionCreated,
  QuestionFile,
  QuestionMessages,
  QuestionOfMessage,
  QuestionPerson,
  QuestionStore,
  QuestionView,
} from '../../src/questions/types';

type PersonRow = QuestionPerson & { mentionedOn: IsoDate | null; fileMessageIds: number[]; answerMessageId: number | null };

interface Row {
  question: Question;
  people: Map<number, PersonRow>;
  endClaimedAt: Date | null;
  endSentAt: Date | null;
  withdrawnAt: Date | null;
}

function check(ok: boolean, what: string): void {
  if (!ok) throw new Error(`question check failed: ${what}`);
}

const filesFit = (files: readonly QuestionFile[]): boolean => files.length <= MAX_QUESTION_FILES && files.every((file) => file.size <= MAX_QUESTION_FILE_BYTES);

function personOf({ mentionedOn, fileMessageIds, answerMessageId, ...person }: PersonRow): QuestionPerson {
  void mentionedOn;
  void fileMessageIds;
  void answerMessageId;
  return structuredClone(person);
}

function view(row: Row, only?: number): QuestionView {
  const people = [...row.people.values()].filter((person) => only === undefined || person.userId === only);
  return { ...structuredClone(row.question), people: people.sort((a, b) => a.userId - b.userId).map(personOf) };
}

const oldestFirst = (a: Row, b: Row): number => a.question.createdAt.getTime() - b.question.createdAt.getTime() || a.question.id.localeCompare(b.question.id);
const newestFirst = (a: Row, b: Row): number => b.question.createdAt.getTime() - a.question.createdAt.getTime() || a.question.id.localeCompare(b.question.id);

/** The questions in memory, with the same rules as the database. */
export class MemoryQuestionStore implements QuestionStore {
  private readonly rows = new Map<string, Row>();

  create(question: NewQuestion, userIds: readonly number[], day: { since: Date; limit: number }): Promise<QuestionCreated> {
    if (userIds.length === 0 || userIds.length > MAX_QUESTION_PEOPLE || new Set(userIds).size !== userIds.length || userIds.includes(question.askerId)) {
      return Promise.resolve({ outcome: 'people' });
    }
    if (this.asked(question.askerId, day.since) >= day.limit) return Promise.resolve({ outcome: 'daily' });
    const full = userIds.filter((id) => this.owed(id) >= MAX_OPEN_PER_PERSON);
    if (full.length > 0) return Promise.resolve({ outcome: 'full', userIds: full });
    const length = [...question.text].length;
    if (length === 0 || length > MAX_QUESTION_CHARS || !filesFit(question.files) || this.rows.has(question.id)) {
      return Promise.reject(new Error('question check failed: question'));
    }
    const people = new Map(userIds.map((userId) => [userId, { userId, state: 'waiting' as const, messageId: null, answer: null, answerFiles: [], answeredAt: null, mentionedOn: null, fileMessageIds: [], answerMessageId: null }]));
    this.rows.set(question.id, { question: { ...structuredClone(question), closedAt: null, closedWhy: null }, people, endClaimedAt: null, endSentAt: null, withdrawnAt: null });
    return Promise.resolve({ outcome: 'created' });
  }

  countAsked(askerId: number, since: Date): Promise<number> {
    return Promise.resolve(this.asked(askerId, since));
  }

  countOpen(userIds: readonly number[]): Promise<Map<number, number>> {
    return Promise.resolve(new Map(userIds.map((id) => [id, this.owed(id)])));
  }

  listWaiting(): Promise<{ questionId: string; askerId: number; userId: number }[]> {
    return Promise.resolve(
      this.standing(oldestFirst)
        .filter((row) => row.question.closedAt === null)
        .flatMap((row) => view(row).people.filter((person) => person.state === 'waiting').map((person) => ({ questionId: row.question.id, askerId: row.question.askerId, userId: person.userId }))),
    );
  }

  claimSend(questionId: string, userId: number): Promise<Question | null> {
    const row = this.row(questionId);
    const person = row?.people.get(userId);
    if (!row || row.question.closedAt !== null || person?.state !== 'waiting') return Promise.resolve(null);
    person.state = 'claimed';
    return Promise.resolve(structuredClone(row.question));
  }

  markSent(questionId: string, userId: number, messageId: number): Promise<boolean> {
    const person = this.row(questionId)?.people.get(userId);
    if (person?.state !== 'claimed') return Promise.resolve(false);
    check(![...this.rows.values()].some((row) => row.people.get(userId)?.messageId === messageId), 'one question per message');
    Object.assign(person, { state: 'sent', messageId });
    return Promise.resolve(true);
  }

  markNotReached(questionId: string, userId: number): Promise<void> {
    const person = this.rows.get(questionId)?.people.get(userId);
    if (person?.state === 'claimed') person.state = 'not_reached';
    return Promise.resolve();
  }

  retrySend(questionId: string, askerId: number, userId: number, at: Date): Promise<boolean> {
    const row = this.row(questionId);
    const person = row?.people.get(userId);
    if (!row || row.question.askerId !== askerId || !takesAnother(row.question, at) || person?.state !== 'not_reached') return Promise.resolve(false);
    person.state = 'waiting';
    if (row.question.closedAt !== null) {
      Object.assign(row.question, { closedAt: null, closedWhy: null });
      Object.assign(row, { endClaimedAt: null, endSentAt: null });
    }
    return Promise.resolve(true);
  }

  releaseInterruptedSends(): Promise<number> {
    const claimed = [...this.rows.values()].flatMap((row) => [...row.people.values()]).filter((person) => person.state === 'claimed');
    for (const person of claimed) person.state = 'not_reached';
    for (const row of this.rows.values()) if (row.endSentAt === null) row.endClaimedAt = null;
    return Promise.resolve(claimed.length);
  }

  addFileMessage(questionId: string, userId: number, messageId: number): Promise<boolean> {
    const person = this.row(questionId)?.people.get(userId);
    if (person?.state !== 'sent') return Promise.resolve(false);
    person.fileMessageIds.push(messageId);
    return Promise.resolve(true);
  }

  findByMessage(userId: number, messageId: number): Promise<QuestionOfMessage | null> {
    const found = this.findOwn(userId, (person) => person.messageId === messageId || person.fileMessageIds.includes(messageId));
    return Promise.resolve(found === null ? null : { questionId: found.questionId, askerId: found.askerId, state: found.state });
  }

  findByAnswer(userId: number, messageId: number): Promise<(QuestionOfMessage & { answer: string; files: QuestionFile[] }) | null> {
    return Promise.resolve(this.findOwn(userId, (person) => person.answerMessageId === messageId));
  }

  private findOwn(userId: number, matches: (person: PersonRow) => boolean): (QuestionOfMessage & { answer: string; files: QuestionFile[] }) | null {
    const row = this.sorted(oldestFirst).find((found) => {
      const person = found.people.get(userId);
      return person !== undefined && matches(person);
    });
    if (!row) return null;
    const person = row.people.get(userId)!;
    const state = row.withdrawnAt !== null ? 'withdrawn' : row.question.closedAt !== null ? 'closed' : 'open';
    return { questionId: row.question.id, askerId: row.question.askerId, state, answer: person.answer ?? '', files: structuredClone(person.answerFiles) };
  }

  saveAnswer(questionId: string, userId: number, answer: NewAnswer, at: Date): Promise<QuestionAnswerSaved> {
    const row = this.row(questionId);
    const person = row?.people.get(userId);
    if (!row || person?.state !== 'sent' || (answer.replaces !== undefined && person.answerMessageId !== answer.replaces)) return Promise.resolve({ outcome: 'not_asked' });
    if (row.question.closedAt !== null) return Promise.resolve({ outcome: 'closed' });
    if (answer.messageId !== undefined && (person.answerMessageId ?? 0) > answer.messageId) return Promise.resolve({ outcome: 'older' });
    const given = answer.givenAt ?? at;
    if (person.answeredAt !== null && person.answeredAt > given) {
      person.answerMessageId = answer.messageId ?? person.answerMessageId;
      return Promise.resolve({ outcome: 'older' });
    }
    if ([...answer.text].length > MAX_ANSWER_CHARS || !filesFit(answer.files) || (answer.text === '' && answer.files.length === 0)) {
      return Promise.reject(new Error('question check failed: answer'));
    }
    const again = person.answeredAt !== null;
    Object.assign(person, { answer: answer.text, answerFiles: structuredClone(answer.files), answeredAt: given, answerMessageId: answer.messageId ?? person.answerMessageId });
    return Promise.resolve({ outcome: 'saved', complete: complete([...row.people.values()]), again });
  }

  close(questionId: string, by: QuestionCloser, at: Date): Promise<boolean> {
    const row = this.row(questionId);
    if (!row || row.question.closedAt !== null || (by.why === 'asker' && row.question.askerId !== by.askerId)) return Promise.resolve(false);
    if (by.why === 'answered' && !complete([...row.people.values()])) return Promise.resolve(false);
    Object.assign(row.question, { closedAt: at, closedWhy: by.why });
    for (const person of row.people.values()) if (person.state === 'waiting') person.state = 'not_reached';
    return Promise.resolve(true);
  }

  listDue(madeBy: Date): Promise<{ questionId: string; why: 'answered' | 'time' }[]> {
    return Promise.resolve(
      this.standing(oldestFirst)
        .filter((row) => row.question.closedAt === null)
        .flatMap((row): { questionId: string; why: 'answered' | 'time' }[] => {
          if (complete([...row.people.values()])) return [{ questionId: row.question.id, why: 'answered' }];
          return row.question.createdAt <= madeBy ? [{ questionId: row.question.id, why: 'time' }] : [];
        }),
    );
  }

  listUntold(): Promise<string[]> {
    return Promise.resolve(
      this.standing(oldestFirst)
        .filter((row) => row.question.closedAt !== null && row.endClaimedAt === null)
        .sort((a, b) => a.question.closedAt!.getTime() - b.question.closedAt!.getTime() || a.question.id.localeCompare(b.question.id))
        .map((row) => row.question.id),
    );
  }

  claimEnd(questionId: string, at: Date): Promise<QuestionView | null> {
    const row = this.row(questionId);
    if (!row || row.question.closedAt === null || row.endClaimedAt !== null) return Promise.resolve(null);
    row.endClaimedAt = at;
    return Promise.resolve(view(row));
  }

  markEndSent(questionId: string, at: Date): Promise<void> {
    const row = this.rows.get(questionId);
    if (row && row.endClaimedAt !== null) row.endSentAt ??= at;
    return Promise.resolve();
  }

  releaseEnd(questionId: string): Promise<void> {
    const row = this.rows.get(questionId);
    if (row && row.endSentAt === null) row.endClaimedAt = null;
    return Promise.resolve();
  }

  listAsked(askerId: number): Promise<QuestionView[]> {
    return Promise.resolve(this.standing(newestFirst).filter((row) => row.question.askerId === askerId).map((row) => view(row)));
  }

  listOpenFor(userId: number): Promise<QuestionView[]> {
    return Promise.resolve(
      this.standing(newestFirst)
        .filter((row) => row.question.closedAt === null && row.people.get(userId)?.state === 'sent')
        .map((row) => view(row, userId)),
    );
  }

  read(questionId: string, readerId: number): Promise<QuestionView | null> {
    const row = this.row(questionId);
    if (row?.question.askerId === readerId) return Promise.resolve(view(row));
    return Promise.resolve(row?.people.get(readerId)?.state === 'sent' ? view(row, readerId) : null);
  }

  claimMention(userId: number, day: IsoDate): Promise<string[]> {
    const rows = this.standing(oldestFirst);
    if (this.sorted(oldestFirst).some((row) => row.people.get(userId)?.mentionedOn === day)) return Promise.resolve([]);
    const open = rows.filter((row) => {
      const person = row.people.get(userId);
      return row.question.closedAt === null && person?.state === 'sent' && person.answeredAt === null;
    });
    for (const row of open) row.people.get(userId)!.mentionedOn = day;
    return Promise.resolve(open.map((row) => row.question.id));
  }

  withdraw(questionId: string, askerId: number, at: Date): Promise<QuestionMessages[] | null> {
    const row = this.row(questionId);
    if (row?.question.askerId !== askerId) return Promise.resolve(null);
    row.withdrawnAt = at;
    Object.assign(row.question, { text: '', files: [] });
    for (const person of row.people.values()) Object.assign(person, { answer: null, answerFiles: [], answeredAt: null, answerMessageId: null });
    const shown = [...row.people.values()].sort((a, b) => a.userId - b.userId);
    return Promise.resolve(shown.flatMap((person) => (person.messageId === null ? [] : [{ userId: person.userId, messageId: person.messageId, fileMessageIds: [...person.fileMessageIds] }])));
  }

  purge(madeBefore: Date): Promise<number> {
    let purged = 0;
    for (const [id, row] of this.rows) if (row.question.createdAt < madeBefore && this.rows.delete(id)) purged += 1;
    return Promise.resolve(purged);
  }

  private asked(askerId: number, since: Date): number {
    return [...this.rows.values()].filter((row) => row.question.askerId === askerId && row.question.createdAt >= since).length;
  }

  private owed(userId: number): number {
    return this.standing(oldestFirst).filter((row) => row.question.closedAt === null && row.people.get(userId)?.answeredAt === null).length;
  }

  /** The question, unless it is withdrawn. */
  private row(questionId: string): Row | undefined {
    const row = this.rows.get(questionId);
    return row?.withdrawnAt === null ? row : undefined;
  }

  private standing(order: (a: Row, b: Row) => number): Row[] {
    return this.sorted(order).filter((row) => row.withdrawnAt === null);
  }

  private sorted(order: (a: Row, b: Row) => number): Row[] {
    return [...this.rows.values()].sort(order);
  }
}
