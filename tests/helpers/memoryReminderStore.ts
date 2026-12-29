import { randomUUID } from 'node:crypto';
import { berlinDate } from '../../src/clock';
import type { ReminderStore } from '../../src/reminders/storeTypes';
import type {
  BoardRecord,
  HonkRecord,
  IssueSnapshot,
  MuteReason,
  MuteRecord,
  NewReminder,
  NewSharedTask,
  PersonRecord,
  ReminderRecord,
  SharedReminderPost,
  SharedTaskRecord,
  SharedValues,
  SnoozeRecord,
} from '../../src/reminders/types';

/** In-memory ReminderStore with the same rules as the database; MemoryStore extends it. */
export class MemoryReminderStore implements ReminderStore {
  readonly reminderPeople: PersonRecord[] = [];
  readonly reminders: ReminderRecord[] = [];
  readonly mutes = new Map<string, { reason: MuteReason; dueDate: string | null }>();
  /** Seen issues by person id, then issue id; a null snapshot means recorded silently. */
  readonly seen = new Map<string, Map<string, IssueSnapshot | null>>();
  readonly boards = new Map<string, BoardRecord>();
  /** Person id of each announcement, by "chat:message". */
  readonly announced = new Map<string, string>();
  /** Honks by "chat:message". */
  readonly honks = new Map<string, HonkRecord>();
  /** Snoozes by "person:issue". */
  readonly snoozes = new Map<string, SnoozeRecord>();

  ensurePerson(email: string): Promise<PersonRecord> {
    const lower = email.toLowerCase();
    let person = this.reminderPeople.find((p) => p.email === lower);
    if (!person) {
      person = { id: randomUUID(), email: lower, seededAt: null, pausedUntil: null };
      this.reminderPeople.push(person);
    }
    return Promise.resolve(person);
  }

  findPersonByEmail(email: string): Promise<PersonRecord | null> {
    return Promise.resolve(this.reminderPeople.find((p) => p.email === email.toLowerCase()) ?? null);
  }

  listPeople(): Promise<PersonRecord[]> {
    return Promise.resolve([...this.reminderPeople]);
  }

  setPause(personId: string, until: Date): Promise<void> {
    const person = this.reminderPeople.find((p) => p.id === personId);
    if (person) person.pausedUntil = until;
    return Promise.resolve();
  }

  clearPause(personId: string, expected?: Date): Promise<boolean> {
    const person = this.reminderPeople.find((p) => p.id === personId);
    if (!person?.pausedUntil) return Promise.resolve(false);
    if (expected && person.pausedUntil.getTime() !== expected.getTime()) return Promise.resolve(false);
    person.pausedUntil = null;
    return Promise.resolve(true);
  }

  /** What PrismaReminderStore.moveReminderState does: a rename, or a join into the row the new e-mail already has. */
  protected moveReminderState(fromEmail: string, toEmail: string): void {
    const from = this.reminderPeople.find((p) => p.email === fromEmail);
    if (!from) return;
    const to = this.reminderPeople.find((p) => p.email === toEmail);
    if (!to) {
      from.email = toEmail;
      return;
    }
    const prefix = `${from.id}:`;
    for (const [key, mute] of [...this.mutes]) {
      if (!key.startsWith(prefix)) continue;
      const target = `${to.id}:${key.slice(prefix.length)}`;
      if (!this.mutes.has(target)) this.mutes.set(target, mute);
      this.mutes.delete(key);
    }
    for (const [key, snooze] of [...this.snoozes]) {
      if (snooze.personId !== from.id) continue;
      const target = `${to.id}:${snooze.issueId}`;
      if (!this.snoozes.has(target)) this.snoozes.set(target, { ...snooze, personId: to.id });
      this.snoozes.delete(key);
    }
    const seen = this.seenOf(to.id);
    for (const [issueId, snapshot] of this.seenOf(from.id)) if (!seen.has(issueId)) seen.set(issueId, snapshot);
    this.seen.delete(from.id);
    for (const [message, personId] of this.announced) if (personId === from.id) this.announced.set(message, to.id);
    for (const reminder of this.reminders.filter((r) => r.personId === from.id)) {
      const taken = this.reminders.some(
        (r) => r.personId === to.id && r.issueId === reminder.issueId && r.kind === reminder.kind && r.dueDate === reminder.dueDate,
      );
      if (taken) this.reminders.splice(this.reminders.indexOf(reminder), 1);
      else reminder.personId = to.id;
    }
    for (const honk of this.honks.values()) if (honk.personId === from.id) honk.personId = to.id;
    if (from.pausedUntil !== null && (to.pausedUntil === null || from.pausedUntil > to.pausedUntil)) to.pausedUntil = from.pausedUntil;
    to.seededAt ??= from.seededAt;
    this.reminderPeople.splice(this.reminderPeople.indexOf(from), 1);
  }

  remindedOn(personId: string, issueId: string, day: string): Promise<boolean> {
    return Promise.resolve(
      this.reminders.some(
        (r) =>
          r.personId === personId &&
          r.issueId === issueId &&
          (r.sentAt !== null ? berlinDate(r.sentAt) === day : r.dueDate === day && ['DUE', 'OVERDUE', 'SNOOZE'].includes(r.kind)),
      ),
    );
  }

  recordHonk(honk: Omit<HonkRecord, 'state' | 'removeAfter'>): Promise<void> {
    this.honks.set(`${honk.chatId}:${honk.messageId}`, { ...honk, state: 'live', removeAfter: null });
    return Promise.resolve();
  }

  listLiveHonks(personId: string, issueId: string): Promise<HonkRecord[]> {
    return Promise.resolve(
      [...this.honks.values()]
        .filter((h) => h.personId === personId && h.issueId === issueId && h.state === 'live')
        .sort((a, b) => a.postedAt.getTime() - b.postedAt.getTime()),
    );
  }

  listAllLiveHonks(): Promise<HonkRecord[]> {
    return Promise.resolve([...this.honks.values()].filter((h) => h.state === 'live'));
  }

  listHandledHonksDue(now: Date): Promise<HonkRecord[]> {
    return Promise.resolve(
      [...this.honks.values()].filter((h) => h.state === 'handled' && h.removeAfter !== null && h.removeAfter <= now),
    );
  }

  markHonkHandled(chatId: number, messageId: number, removeAfter: Date): Promise<boolean> {
    const honk = this.honks.get(`${chatId}:${messageId}`);
    if (!honk || honk.state !== 'live') return Promise.resolve(false);
    honk.state = 'handled';
    honk.removeAfter = removeAfter;
    return Promise.resolve(true);
  }

  markHonkGone(chatId: number, messageId: number): Promise<boolean> {
    const honk = this.honks.get(`${chatId}:${messageId}`);
    if (!honk || honk.state === 'gone') return Promise.resolve(false);
    honk.state = 'gone';
    return Promise.resolve(true);
  }

  purgeGoneHonks(before: Date): Promise<void> {
    for (const [key, honk] of this.honks) if (honk.state === 'gone' && honk.postedAt < before) this.honks.delete(key);
    return Promise.resolve();
  }

  /** Tasks for several people, by main issue id. */
  readonly sharedTasks = new Map<string, SharedTaskRecord>();

  setSharedPassed(issueId: string, passed: SharedValues): Promise<void> {
    const row = this.sharedTasks.get(issueId);
    if (row) row.passed = structuredClone(passed);
    return Promise.resolve();
  }

  addSharedTask(task: NewSharedTask): Promise<void> {
    if (!this.sharedTasks.has(task.issueId)) this.sharedTasks.set(task.issueId, { ...structuredClone(task), chatId: null, messageId: null, postKind: null, postDay: null, postDue: null, oldChatId: null, oldMessageId: null, closedAt: null, askerToldAt: null });
    return Promise.resolve();
  }

  getSharedTask(issueId: string): Promise<SharedTaskRecord | null> {
    const row = this.sharedTasks.get(issueId);
    return Promise.resolve(row ? { ...row } : null);
  }

  findSharedTasks(issueIds: readonly string[]): Promise<SharedTaskRecord[]> {
    return Promise.resolve([...this.sharedTasks.values()].filter((row) => issueIds.includes(row.issueId)).map((row) => ({ ...row })));
  }

  setSharedReminder(issueId: string, post: SharedReminderPost, replaced: { chatId: number; messageId: number } | null): Promise<void> {
    const row = this.sharedTasks.get(issueId);
    if (row) Object.assign(row, { chatId: post.chatId, messageId: post.messageId, postKind: post.kind, postDay: post.day, postDue: post.dueDate, oldChatId: replaced?.chatId ?? null, oldMessageId: replaced?.messageId ?? null });
    return Promise.resolve();
  }

  clearSharedReplaced(issueId: string): Promise<void> {
    const row = this.sharedTasks.get(issueId);
    if (row) Object.assign(row, { oldChatId: null, oldMessageId: null });
    return Promise.resolve();
  }

  listOpenSharedTasks(): Promise<SharedTaskRecord[]> {
    return Promise.resolve([...this.sharedTasks.values()].filter((row) => row.askerToldAt === null).map((row) => ({ ...row })));
  }

  claimSharedPost(issueId: string, chatId: number): Promise<boolean> {
    const row = this.sharedTasks.get(issueId);
    if (!row || row.chatId !== null) return Promise.resolve(false);
    row.chatId = chatId;
    return Promise.resolve(true);
  }

  releaseSharedPost(issueId: string): Promise<void> {
    const row = this.sharedTasks.get(issueId);
    if (row && row.messageId === null) row.chatId = null;
    return Promise.resolve();
  }

  setSharedPostMessage(issueId: string, messageId: number): Promise<void> {
    const row = this.sharedTasks.get(issueId);
    if (row) row.messageId = messageId;
    return Promise.resolve();
  }

  closeSharedTask(issueId: string, at: Date): Promise<void> {
    const row = this.sharedTasks.get(issueId);
    if (row) row.closedAt ??= at;
    return Promise.resolve();
  }

  claimSharedTold(issueId: string, at: Date): Promise<boolean> {
    const row = this.sharedTasks.get(issueId);
    if (!row || row.askerToldAt !== null) return Promise.resolve(false);
    row.askerToldAt = at;
    return Promise.resolve(true);
  }

  releaseSharedTold(issueId: string): Promise<void> {
    const row = this.sharedTasks.get(issueId);
    if (row) row.askerToldAt = null;
    return Promise.resolve();
  }

  purgeSharedTasks(closedBefore: Date): Promise<number> {
    let count = 0;
    for (const [id, row] of this.sharedTasks) {
      if (row.closedAt !== null && row.closedAt < closedBefore && row.askerToldAt !== null && this.sharedTasks.delete(id)) count += 1;
    }
    return Promise.resolve(count);
  }

  scheduleSnooze(personId: string, issueId: string, sendOn: string): Promise<void> {
    this.snoozes.set(`${personId}:${issueId}`, { personId, issueId, sendOn });
    return Promise.resolve();
  }

  listSnoozes(personId: string, upTo: string): Promise<SnoozeRecord[]> {
    return Promise.resolve(
      [...this.snoozes.values()].filter((s) => s.personId === personId && s.sendOn <= upTo).sort((a, b) => a.sendOn.localeCompare(b.sendOn)),
    );
  }

  deleteSnooze(personId: string, issueId: string): Promise<void> {
    this.snoozes.delete(`${personId}:${issueId}`);
    return Promise.resolve();
  }

  findMessageOwner(chatId: number, messageId: number): Promise<PersonRecord | null> {
    const reminder = this.reminders.find((r) => r.chatId === chatId && r.messageId === messageId);
    const personId = this.honks.get(`${chatId}:${messageId}`)?.personId ?? reminder?.personId ?? this.announced.get(`${chatId}:${messageId}`);
    return Promise.resolve(this.reminderPeople.find((p) => p.id === personId) ?? null);
  }

  claimReminder(data: NewReminder): Promise<ReminderRecord | null> {
    const taken = this.reminders.some(
      (r) => r.personId === data.personId && r.issueId === data.issueId && r.kind === data.kind && r.dueDate === data.dueDate,
    );
    if (taken) return Promise.resolve(null);
    const record: ReminderRecord = { ...data, claimedAt: new Date(), sentAt: null, messageId: null };
    this.reminders.push(record);
    return Promise.resolve(record);
  }

  markReminderSent(id: string, messageId: number, sentAt: Date): Promise<void> {
    const record = this.reminders.find((r) => r.id === id);
    if (record) {
      record.messageId = messageId;
      record.sentAt = sentAt;
    }
    return Promise.resolve();
  }

  releaseReminder(id: string): Promise<void> {
    const index = this.reminders.findIndex((r) => r.id === id && r.sentAt === null);
    if (index >= 0) this.reminders.splice(index, 1);
    return Promise.resolve();
  }

  listMessageReminders(personId: string, chatId: number, messageId: number): Promise<ReminderRecord[]> {
    return Promise.resolve(
      this.reminders
        .filter((r) => r.personId === personId && r.chatId === chatId && r.messageId === messageId)
        .sort((a, b) => (a.id < b.id ? -1 : 1)),
    );
  }

  findLatestReminder(personId: string, issueId: string): Promise<ReminderRecord | null> {
    const sent = this.reminders
      .filter((r) => r.personId === personId && r.issueId === issueId && r.sentAt !== null)
      .sort((a, b) => b.sentAt!.getTime() - a.sentAt!.getTime());
    return Promise.resolve(sent[0] ?? null);
  }

  mutedIssueIds(personId: string): Promise<Set<string>> {
    const prefix = `${personId}:`;
    return Promise.resolve(
      new Set([...this.mutes.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length))),
    );
  }

  listMutes(personId: string): Promise<MuteRecord[]> {
    const prefix = `${personId}:`;
    return Promise.resolve(
      [...this.mutes.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, mute]) => ({ issueId: key.slice(prefix.length), reason: mute.reason, dueDate: mute.dueDate })),
    );
  }

  muteIssue(personId: string, issueId: string, reason: MuteReason, dueDate: string | null = null): Promise<void> {
    const key = `${personId}:${issueId}`;
    const existing = this.mutes.get(key);
    if (!existing) this.mutes.set(key, { reason, dueDate: reason === 'DONE' ? dueDate : null });
    else if (existing.reason === 'DONE' && reason === 'DONE') existing.dueDate = dueDate;
    return Promise.resolve();
  }

  unmuteIssue(personId: string, issueId: string): Promise<void> {
    this.mutes.delete(`${personId}:${issueId}`);
    return Promise.resolve();
  }

  findSnapshot(personId: string, issueId: string): Promise<IssueSnapshot | null> {
    return this.findLatestReminder(personId, issueId).then((reminder) => {
      if (reminder) {
        const { identifier, title, url, teamName } = reminder;
        return { issueId, identifier, title, url, teamName };
      }
      const seen = this.seen.get(personId)?.get(issueId);
      if (seen) return seen;
      const post = [...this.honks.values()].filter((h) => h.personId === personId && h.issueId === issueId).sort((a, b) => b.postedAt.getTime() - a.postedAt.getTime())[0];
      return post === undefined ? null : { issueId, identifier: post.identifier, title: post.title, url: post.url, teamName: '' };
    });
  }

  private seenOf(personId: string): Map<string, IssueSnapshot | null> {
    let map = this.seen.get(personId);
    if (!map) {
      map = new Map();
      this.seen.set(personId, map);
    }
    return map;
  }

  seedSeen(personId: string, issueIds: readonly string[], at: Date): Promise<void> {
    const map = this.seenOf(personId);
    for (const id of issueIds) if (!map.has(id)) map.set(id, null);
    const person = this.reminderPeople.find((p) => p.id === personId);
    if (person) person.seededAt = at;
    return Promise.resolve();
  }

  seenIssueIds(personId: string): Promise<Set<string>> {
    return Promise.resolve(new Set(this.seenOf(personId).keys()));
  }

  recordAnnouncement(personId: string, issueId: string, chatId: number, messageId: number): Promise<void> {
    if (this.seen.get(personId)?.has(issueId)) this.announced.set(`${chatId}:${messageId}`, personId);
    return Promise.resolve();
  }

  markSeen(personId: string, issueId: string): Promise<void> {
    const map = this.seenOf(personId);
    if (!map.has(issueId)) map.set(issueId, null);
    return Promise.resolve();
  }

  claimSeen(personId: string, snapshot: IssueSnapshot): Promise<boolean> {
    const map = this.seenOf(personId);
    if (map.has(snapshot.issueId)) return Promise.resolve(false);
    map.set(snapshot.issueId, snapshot);
    return Promise.resolve(true);
  }

  releaseSeen(personId: string, issueId: string): Promise<void> {
    this.seenOf(personId).delete(issueId);
    return Promise.resolve();
  }

  pruneSeen(personId: string, keepIssueIds: readonly string[]): Promise<void> {
    const keep = new Set(keepIssueIds);
    const map = this.seenOf(personId);
    for (const id of [...map.keys()]) if (!keep.has(id)) map.delete(id);
    return Promise.resolve();
  }

  getBoard(departmentKey: string): Promise<BoardRecord | null> {
    return Promise.resolve(this.boards.get(departmentKey) ?? null);
  }

  saveBoard(record: BoardRecord): Promise<void> {
    this.boards.set(record.departmentKey, { ...record });
    return Promise.resolve();
  }
}
