import { beforeEach, describe, expect, it } from 'vitest';
import type { NewQuestion, QuestionFile, QuestionStore } from '../../src/questions/types';

const T0 = new Date('2026-12-28T10:00:00.000Z');
const DAY_START = new Date('2026-12-27T23:00:00.000Z');
const DAY = { since: DAY_START, limit: 10 };
const ASKER = 5_123_456_789;
const MALIKA = 6_000_000_001;
const RUSTAM = 6_000_000_002;
const TIMUR = 6_000_000_003;
const PLAN: QuestionFile = { fileId: 'file-plan', name: 'Hall plan.pdf', kind: 'pdf', size: 400_000 };
const PHOTO: QuestionFile = { fileId: 'file-stage', name: 'Stage.jpg', kind: 'image', size: 20 * 1024 * 1024 };

const later = (ms: number): Date => new Date(T0.getTime() + ms);
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const question = (n: number, over: Partial<NewQuestion> = {}): NewQuestion => ({ id: id(n), askerId: ASKER, text: 'Does this hall plan work?', files: [], createdAt: later(n), ...over });
const nobodyYet = { answer: null, answerFiles: [], answeredAt: null };
const waiting = (userId: number) => ({ userId, state: 'waiting', messageId: null, ...nobodyYet });
const open = { closedAt: null, closedWhy: null };

/** The rules of the question store; the same for both stores. */
export function describeQuestionStore(openStore: () => Promise<QuestionStore>): void {
  describe('questions', () => {
    let store: QuestionStore;
    beforeEach(async () => {
      store = await openStore();
    });

    /** Question `n` made and delivered: each person gets it as message `n * 100 + place`. */
    async function sent(n: number, userIds: number[] = [MALIKA, RUSTAM], over: Partial<NewQuestion> = {}): Promise<string> {
      expect(await store.create(question(n, over), userIds, { since: DAY_START, limit: 100 })).toEqual({ outcome: 'created' });
      for (const [place, userId] of userIds.entries()) {
        await store.claimSend(id(n), userId);
        await store.markSent(id(n), userId, n * 100 + place);
      }
      return id(n);
    }

    it('stores a question with its files and its people, all waiting to be sent', async () => {
      expect(await store.create(question(1, { files: [PLAN] }), [RUSTAM, MALIKA], DAY)).toEqual({ outcome: 'created' });

      expect(await store.read(id(1), ASKER)).toEqual({ ...question(1, { files: [PLAN] }), ...open, people: [waiting(MALIKA), waiting(RUSTAM)] });
      expect(await store.listWaiting()).toEqual([{ questionId: id(1), askerId: ASKER, userId: MALIKA }, { questionId: id(1), askerId: ASKER, userId: RUSTAM }]);
    });

    it('takes one to ten other people, each once', async () => {
      const ten = Array.from({ length: 10 }, (_, place) => 100 + place);

      for (const people of [[], [...ten, 110], [MALIKA, MALIKA], [MALIKA, ASKER]]) {
        expect(await store.create(question(1), people, DAY)).toEqual({ outcome: 'people' });
      }
      expect(await store.listAsked(ASKER)).toEqual([]);
      expect(await store.create(question(1), ten, DAY)).toEqual({ outcome: 'created' });
    });

    it('takes a question of 1000 characters and 5 files of 20 MB, and nothing above', async () => {
      const five = [PHOTO, PHOTO, PHOTO, PHOTO, PHOTO];

      await expect(store.create(question(1, { text: 'a'.repeat(1001) }), [MALIKA], DAY)).rejects.toThrow();
      await expect(store.create(question(1, { files: [...five, PLAN] }), [MALIKA], DAY)).rejects.toThrow();
      await expect(store.create(question(1, { files: [{ ...PHOTO, size: PHOTO.size + 1 }] }), [MALIKA], DAY)).rejects.toThrow();
      expect(await store.listAsked(ASKER)).toEqual([]);
      expect(await store.create(question(1, { text: 'a'.repeat(1000), files: five }), [MALIKA], DAY)).toEqual({ outcome: 'created' });
    });

    it('refuses the question after the last one of the day', async () => {
      await store.create(question(1, { createdAt: new Date(DAY_START.getTime() - 1) }), [MALIKA], DAY);
      await store.create(question(2, { createdAt: DAY_START }), [MALIKA], DAY);

      expect(await store.create(question(3), [MALIKA], { since: DAY_START, limit: 3 })).toEqual({ outcome: 'created' });
      expect(await store.create(question(4), [MALIKA], { since: DAY_START, limit: 3 })).toEqual({ outcome: 'created' });
      expect(await store.create(question(5), [MALIKA], { since: DAY_START, limit: 3 })).toEqual({ outcome: 'daily' });
      expect(await store.countAsked(ASKER, DAY_START)).toBe(3);
      expect(await store.create(question(7, { askerId: TIMUR }), [MALIKA], { since: DAY_START, limit: 3 })).toEqual({ outcome: 'created' });
    });

    it('refuses the eleventh open question waiting for one person', async () => {
      for (let n = 1; n <= 9; n += 1) await sent(n, [MALIKA]);

      expect(await store.create(question(10), [MALIKA, RUSTAM], DAY)).toEqual({ outcome: 'created' });
      expect(await store.create(question(11, { askerId: 11 }), [MALIKA, RUSTAM], DAY)).toEqual({ outcome: 'full', userIds: [MALIKA] });
      expect(await store.countOpen([MALIKA, RUSTAM, TIMUR])).toEqual(new Map([[MALIKA, 10], [RUSTAM, 1], [TIMUR, 0]]));
      await store.saveAnswer(id(1), MALIKA, { text: 'Yes', files: [] }, T0);
      await store.close(id(2), { why: 'time' }, T0);
      expect((await store.countOpen([MALIKA])).get(MALIKA)).toBe(8);
    });

    it('claims a person for sending once, and only while the question is open', async () => {
      await store.create(question(1), [MALIKA, RUSTAM], DAY);

      const claims = await Promise.all(Array.from({ length: 5 }, () => store.claimSend(id(1), MALIKA)));

      expect(claims.filter((claim) => claim !== null)).toEqual([{ ...question(1), ...open }]);
      await store.close(id(1), { why: 'time' }, T0);
      expect(await store.claimSend(id(1), RUSTAM)).toBeNull();
      expect(await store.listWaiting()).toEqual([]);
    });

    it('lets the asker alone send again to somebody who was not reached', async () => {
      await store.create(question(1), [MALIKA], DAY);
      await store.claimSend(id(1), MALIKA);
      await store.markNotReached(id(1), MALIKA);
      expect((await store.read(id(1), ASKER))?.people).toEqual([{ ...waiting(MALIKA), state: 'not_reached' }]);

      expect(await store.retrySend(id(1), RUSTAM, MALIKA, T0)).toBe(false);
      expect(await store.retrySend(id(1), ASKER, MALIKA, T0)).toBe(true);
      expect(await store.claimSend(id(1), MALIKA)).not.toBeNull();
      expect(await store.markSent(id(1), MALIKA, 7)).toBe(true);
      await store.markNotReached(id(1), MALIKA);
      expect(await store.retrySend(id(1), ASKER, MALIKA, T0)).toBe(false);
      expect((await store.read(id(1), ASKER))?.people).toEqual([{ userId: MALIKA, state: 'sent', messageId: 7, ...nobodyYet }]);
    });

    it('opens a question closed by its last answer again for somebody not reached, for 14 days from its making', async () => {
      await sent(1, [MALIKA]);
      await store.create(question(2), [MALIKA, RUSTAM], DAY);
      for (const userId of [MALIKA, RUSTAM]) await store.claimSend(id(2), userId);
      await store.markSent(id(2), MALIKA, 7);
      await store.markNotReached(id(2), RUSTAM);
      await store.saveAnswer(id(2), MALIKA, { text: 'Yes', files: [] }, T0);
      await store.close(id(2), { why: 'answered' }, T0);
      await store.claimEnd(id(2), T0);
      await store.markEndSent(id(2), T0);
      // Question 2 was made at T0 + 2 ms.
      const lastDay = 14 * 24 * 60 * 60 * 1000 + 2;

      expect(await store.retrySend(id(2), ASKER, RUSTAM, later(lastDay))).toBe(false);
      expect(await store.retrySend(id(2), ASKER, MALIKA, later(lastDay - 1))).toBe(false);
      expect((await store.read(id(2), ASKER))?.closedWhy).toBe('answered');
      expect(await store.retrySend(id(2), ASKER, RUSTAM, later(lastDay - 1))).toBe(true);

      expect(await store.read(id(2), ASKER)).toMatchObject({ closedAt: null, closedWhy: null, people: [{ answer: 'Yes' }, { state: 'waiting' }] });
      await store.claimSend(id(2), RUSTAM);
      await store.markNotReached(id(2), RUSTAM);
      await store.close(id(2), { why: 'answered' }, T0);
      expect(await store.listUntold()).toEqual([id(2)]);
    });

    it('does not close as answered a question somebody was queued for again after it was listed as due', async () => {
      await store.create(question(1), [MALIKA, RUSTAM], DAY);
      for (const userId of [MALIKA, RUSTAM]) await store.claimSend(id(1), userId);
      await store.markSent(id(1), MALIKA, 7);
      await store.markNotReached(id(1), RUSTAM);
      await store.saveAnswer(id(1), MALIKA, { text: 'Yes', files: [] }, T0);
      expect(await store.listDue(T0)).toEqual([{ questionId: id(1), why: 'answered' }]);
      expect(await store.retrySend(id(1), ASKER, RUSTAM, T0)).toBe(true);

      expect(await store.close(id(1), { why: 'answered' }, T0)).toBe(false);

      expect(await store.read(id(1), ASKER)).toMatchObject({ closedAt: null, closedWhy: null });
      expect(await store.listWaiting()).toEqual([{ questionId: id(1), askerId: ASKER, userId: RUSTAM }]);
    });

    it.each(['asker', 'time'] as const)('leaves nobody waiting on a question closed by %s', async (why) => {
      await store.create(question(1), [MALIKA, RUSTAM], DAY);
      await store.claimSend(id(1), MALIKA);
      await store.markSent(id(1), MALIKA, 7);

      await store.close(id(1), why === 'asker' ? { why, askerId: ASKER } : { why }, T0);

      expect((await store.read(id(1), ASKER))?.people.map((person) => person.state)).toEqual(['sent', 'not_reached']);
    });

    it.each(['asker', 'time'] as const)('keeps a question closed by %s closed', async (why) => {
      await store.create(question(1), [MALIKA], DAY);
      await store.claimSend(id(1), MALIKA);
      await store.markNotReached(id(1), MALIKA);
      await store.close(id(1), why === 'asker' ? { why, askerId: ASKER } : { why }, T0);

      expect(await store.retrySend(id(1), ASKER, MALIKA, T0)).toBe(false);
      expect((await store.read(id(1), ASKER))?.closedWhy).toBe(why);
    });

    it('counts a send cut off by a stop as not reached, and sends it to nobody a second time', async () => {
      await store.create(question(1), [MALIKA, RUSTAM, TIMUR], DAY);
      await store.claimSend(id(1), MALIKA);
      await store.markSent(id(1), MALIKA, 7);
      await store.claimSend(id(1), RUSTAM);

      expect(await store.releaseInterruptedSends()).toBe(1);

      expect((await store.read(id(1), ASKER))?.people.map((person) => person.state)).toEqual(['sent', 'not_reached', 'waiting']);
      expect(await store.claimSend(id(1), MALIKA)).toBeNull();
      expect(await store.claimSend(id(1), RUSTAM)).toBeNull();
      expect(await store.listWaiting()).toEqual([{ questionId: id(1), askerId: ASKER, userId: TIMUR }]);
    });

    it('finds the question by the private message a reply points to', async () => {
      await sent(1);

      expect(await store.findByMessage(RUSTAM, 101)).toEqual({ questionId: id(1), askerId: ASKER, state: 'open' });
      expect(await store.findByMessage(MALIKA, 101)).toBeNull();
      await store.close(id(1), { why: 'time' }, T0);
      expect(await store.findByMessage(RUSTAM, 101)).toEqual({ questionId: id(1), askerId: ASKER, state: 'closed' });
    });

    it('finds the question by a file sent below it, for that person alone', async () => {
      await sent(1);

      expect(await store.addFileMessage(id(1), RUSTAM, 500)).toBe(true);
      expect(await store.addFileMessage(id(1), RUSTAM, 501)).toBe(true);

      expect(await store.findByMessage(RUSTAM, 501)).toEqual({ questionId: id(1), askerId: ASKER, state: 'open' });
      expect(await store.findByMessage(MALIKA, 501)).toBeNull();
      expect(await store.withdraw(id(1), ASKER, T0)).toEqual([{ userId: MALIKA, messageId: 100, fileMessageIds: [] }, { userId: RUSTAM, messageId: 101, fileMessageIds: [500, 501] }]);
      expect(await store.addFileMessage(id(1), RUSTAM, 502)).toBe(false);
    });

    it('changes an answer by the message that holds it, and not by one a later answer replaced', async () => {
      await sent(1);
      await store.saveAnswer(id(1), MALIKA, { text: 'Friday', files: [PLAN], messageId: 40 }, T0);
      expect(await store.findByAnswer(MALIKA, 40)).toEqual({ questionId: id(1), askerId: ASKER, state: 'open', answer: 'Friday', files: [PLAN] });
      expect(await store.findByAnswer(RUSTAM, 40)).toBeNull();
      expect(await store.saveAnswer(id(1), MALIKA, { text: 'Saturday', files: [], messageId: 40, replaces: 40 }, T0)).toEqual({ outcome: 'saved', complete: false, again: true });

      await store.saveAnswer(id(1), MALIKA, { text: 'Sunday', files: [], messageId: 41 }, T0);

      expect(await store.saveAnswer(id(1), MALIKA, { text: 'Monday', files: [], messageId: 40, replaces: 40 }, T0)).toEqual({ outcome: 'not_asked' });
      expect((await store.read(id(1), MALIKA))?.people[0]?.answer).toBe('Sunday');
    });

    it('keeps the answer of a newer message when one of an older message arrives after it', async () => {
      await sent(1);
      await store.saveAnswer(id(1), MALIKA, { text: 'Saturday', files: [], messageId: 41 }, T0);

      expect(await store.saveAnswer(id(1), MALIKA, { text: 'Friday', files: [PLAN], messageId: 40 }, later(5))).toEqual({ outcome: 'older' });

      expect((await store.read(id(1), MALIKA))?.people[0]).toMatchObject({ answer: 'Saturday', answerFiles: [] });
    });

    it('takes an answer given in the app as newer than the messages before it, and an edit of the newest one after it', async () => {
      await sent(1);
      await store.saveAnswer(id(1), MALIKA, { text: 'Saturday', files: [], messageId: 41 }, T0);
      await store.saveAnswer(id(1), MALIKA, { text: 'Sunday, from the app', files: [] }, later(5));

      expect(await store.saveAnswer(id(1), MALIKA, { text: 'Friday', files: [PLAN], messageId: 40 }, later(10))).toEqual({ outcome: 'older' });
      expect((await store.read(id(1), MALIKA))?.people[0]?.answer).toBe('Sunday, from the app');
      expect(await store.saveAnswer(id(1), MALIKA, { text: 'Monday', files: [], messageId: 41, replaces: 41 }, later(15))).toEqual({ outcome: 'saved', complete: false, again: true });
      expect((await store.read(id(1), MALIKA))?.people[0]?.answer).toBe('Monday');
    });

    it('keeps an answer given in the app after a message that is only saved now, which an edit of that message then replaces', async () => {
      await sent(1);
      await store.saveAnswer(id(1), MALIKA, { text: 'From the app', files: [PHOTO] }, later(5));

      expect(await store.saveAnswer(id(1), MALIKA, { text: 'Friday', files: [PLAN], messageId: 40, givenAt: later(4) }, later(10))).toEqual({ outcome: 'older' });
      expect((await store.read(id(1), MALIKA))?.people[0]).toMatchObject({ answer: 'From the app', answerFiles: [PHOTO], answeredAt: later(5) });

      expect(await store.saveAnswer(id(1), MALIKA, { text: 'Monday', files: [], messageId: 40, replaces: 40, givenAt: later(6) }, later(11))).toEqual({ outcome: 'saved', complete: false, again: true });
      expect((await store.read(id(1), MALIKA))?.people[0]).toMatchObject({ answer: 'Monday', answerFiles: [], answeredAt: later(6) });
    });

    it('saves an answer of somebody who was sent the question, and replaces it with a later one', async () => {
      await sent(1);
      await store.create(question(2), [TIMUR], DAY);
      expect(await store.saveAnswer(id(1), TIMUR, { text: 'Me too', files: [] }, T0)).toEqual({ outcome: 'not_asked' });
      expect(await store.saveAnswer(id(2), TIMUR, { text: 'Unsent', files: [] }, T0)).toEqual({ outcome: 'not_asked' });

      expect(await store.saveAnswer(id(1), MALIKA, { text: 'Wrong file', files: [PLAN] }, T0)).toEqual({ outcome: 'saved', complete: false, again: false });
      expect(await store.saveAnswer(id(1), MALIKA, { text: '', files: [PHOTO] }, later(5))).toEqual({ outcome: 'saved', complete: false, again: true });

      expect((await store.read(id(1), MALIKA))?.people).toEqual([{ userId: MALIKA, state: 'sent', messageId: 100, answer: '', answerFiles: [PHOTO], answeredAt: later(5) }]);
    });

    it('takes no answer once the question is closed, and keeps the earlier one', async () => {
      await sent(1);
      await store.saveAnswer(id(1), MALIKA, { text: 'Yes', files: [] }, T0);
      await store.close(id(1), { why: 'asker', askerId: ASKER }, T0);

      expect(await store.saveAnswer(id(1), MALIKA, { text: 'No', files: [] }, later(5))).toEqual({ outcome: 'closed' });
      expect(await store.saveAnswer(id(1), RUSTAM, { text: 'Late', files: [] }, later(5))).toEqual({ outcome: 'closed' });
      expect((await store.read(id(1), ASKER))?.people.map((person) => person.answer)).toEqual(['Yes', null]);
    });

    it('takes an answer of 4000 characters and 5 files of 20 MB, and nothing above or empty', async () => {
      await sent(1, [MALIKA]);
      const five = [PHOTO, PHOTO, PHOTO, PHOTO, PHOTO];
      const save = (text: string, files: QuestionFile[]) => store.saveAnswer(id(1), MALIKA, { text, files }, T0);

      await expect(save('a'.repeat(4001), [])).rejects.toThrow();
      await expect(save('', [])).rejects.toThrow();
      await expect(save('', [...five, PLAN])).rejects.toThrow();
      await expect(save('', [{ ...PHOTO, size: PHOTO.size + 1 }])).rejects.toThrow();
      expect((await store.read(id(1), ASKER))?.people[0]?.answeredAt).toBeNull();
      expect(await save('a'.repeat(4000), five)).toEqual({ outcome: 'saved', complete: true, again: false });
    });

    it('tells the last answer, and no earlier one, that everybody has answered', async () => {
      await sent(1);

      expect(await store.saveAnswer(id(1), MALIKA, { text: 'Yes', files: [] }, T0)).toEqual({ outcome: 'saved', complete: false, again: false });
      expect(await store.saveAnswer(id(1), RUSTAM, { text: 'Yes', files: [] }, T0)).toEqual({ outcome: 'saved', complete: true, again: false });
    });

    it('closes a question once, and at the asker\'s word only for its asker', async () => {
      await sent(1);
      expect(await store.close(id(1), { why: 'asker', askerId: MALIKA }, T0)).toBe(false);

      const closed = await Promise.all([store.close(id(1), { why: 'asker', askerId: ASKER }, later(5)), store.close(id(1), { why: 'time' }, later(5))]);

      expect(closed.sort()).toEqual([false, true]);
      expect((await store.read(id(1), ASKER))?.closedAt).toEqual(later(5));
    });

    it('lists as due the questions everybody answered and those made 14 days ago', async () => {
      await sent(1, [MALIKA]);
      await sent(2);
      await sent(3);
      await sent(4);
      await store.saveAnswer(id(1), MALIKA, { text: 'Yes', files: [] }, T0);
      await store.saveAnswer(id(2), MALIKA, { text: 'Yes', files: [] }, T0);

      // Question n was made at T0 + n ms.
      expect(await store.listDue(later(3))).toEqual([{ questionId: id(1), why: 'answered' }, { questionId: id(2), why: 'time' }, { questionId: id(3), why: 'time' }]);
      await store.close(id(1), { why: 'answered' }, T0);
      expect(await store.listDue(later(1))).toEqual([]);
    });

    it('gives the end message of a closed question to one caller, until it is given back unsent', async () => {
      await sent(1, [MALIKA]);
      expect(await store.claimEnd(id(1), T0)).toBeNull();
      await store.close(id(1), { why: 'time' }, T0);
      expect(await store.listUntold()).toEqual([id(1)]);

      const claims = await Promise.all([store.claimEnd(id(1), T0), store.claimEnd(id(1), T0)]);

      expect(claims.filter((claim) => claim !== null)).toEqual([
        { ...question(1), closedAt: T0, closedWhy: 'time', people: [{ userId: MALIKA, state: 'sent', messageId: 100, ...nobodyYet }] },
      ]);
      expect(await store.listUntold()).toEqual([]);
      await store.releaseEnd(id(1));
      expect(await store.claimEnd(id(1), T0)).not.toBeNull();
      // A stop before the send was known: the start gives the claim back.
      await store.releaseInterruptedSends();
      expect(await store.claimEnd(id(1), T0)).not.toBeNull();
      await store.markEndSent(id(1), T0);
      await store.releaseEnd(id(1));
      await store.releaseInterruptedSends();
      expect(await store.claimEnd(id(1), T0)).toBeNull();
    });

    it('shows the asker every answer, somebody asked the own one alone, and anybody else nothing', async () => {
      await store.create(question(1, { files: [PLAN] }), [MALIKA, RUSTAM, TIMUR], DAY);
      for (const [userId, messageId] of [[MALIKA, 7], [RUSTAM, 8]] as const) {
        await store.claimSend(id(1), userId);
        await store.markSent(id(1), userId, messageId);
      }
      await store.saveAnswer(id(1), MALIKA, { text: 'Move the stage', files: [PHOTO] }, T0);
      await store.saveAnswer(id(1), RUSTAM, { text: 'Works for me', files: [] }, T0);
      const head = { ...question(1, { files: [PLAN] }), ...open };
      const malika = { userId: MALIKA, state: 'sent', messageId: 7, answer: 'Move the stage', answerFiles: [PHOTO], answeredAt: T0 };
      const rustam = { userId: RUSTAM, state: 'sent', messageId: 8, answer: 'Works for me', answerFiles: [], answeredAt: T0 };
      const all = { ...head, people: [malika, rustam, waiting(TIMUR)] };

      expect(await store.read(id(1), ASKER)).toEqual(all);
      expect(await store.listAsked(ASKER)).toEqual([all]);
      expect(await store.read(id(1), MALIKA)).toEqual({ ...head, people: [malika] });
      expect(await store.listOpenFor(RUSTAM)).toEqual([{ ...head, people: [rustam] }]);
      expect(await store.listAsked(MALIKA)).toEqual([]);
      for (const outsider of [TIMUR, 42]) {
        expect(await store.read(id(1), outsider)).toBeNull();
        expect(await store.listOpenFor(outsider)).toEqual([]);
      }
    });

    it('lists the newest question first, and a closed one no longer as open', async () => {
      await sent(1);
      await sent(2);

      expect((await store.listAsked(ASKER)).map((row) => row.id)).toEqual([id(2), id(1)]);
      expect((await store.listOpenFor(MALIKA)).map((row) => row.id)).toEqual([id(2), id(1)]);
      await store.close(id(2), { why: 'time' }, T0);
      expect((await store.listOpenFor(MALIKA)).map((row) => row.id)).toEqual([id(1)]);
      expect((await store.read(id(2), MALIKA))?.closedWhy).toBe('time');
    });

    it('mentions a person their open questions once a day', async () => {
      await sent(1);
      await sent(2);
      await sent(3);
      await sent(4);
      await store.saveAnswer(id(3), MALIKA, { text: 'Yes', files: [] }, T0);
      await store.close(id(4), { why: 'time' }, T0);

      expect(await store.claimMention(MALIKA, '2026-12-28')).toEqual([id(1), id(2)]);
      expect(await store.claimMention(MALIKA, '2026-12-28')).toEqual([]);
      await sent(5);
      expect(await store.claimMention(MALIKA, '2026-12-28')).toEqual([]);
      expect(await store.claimMention(MALIKA, '2026-12-29')).toEqual([id(1), id(2), id(5)]);
      expect(await store.claimMention(TIMUR, '2026-12-28')).toEqual([]);
    });

    it('withdraws a question with its answers for its asker alone, naming the messages that show it', async () => {
      await store.create(question(1, { files: [PLAN] }), [MALIKA, RUSTAM, TIMUR], DAY);
      await store.claimSend(id(1), RUSTAM);
      await store.markSent(id(1), RUSTAM, 8);
      await store.claimSend(id(1), MALIKA);
      await store.saveAnswer(id(1), RUSTAM, { text: 'Yes', files: [PHOTO] }, T0);

      expect(await store.withdraw(id(1), RUSTAM, T0)).toBeNull();
      expect((await store.read(id(1), ASKER))?.people).toHaveLength(3);
      expect(await store.withdraw(id(1), ASKER, T0)).toEqual([{ userId: RUSTAM, messageId: 8, fileMessageIds: [] }]);

      expect(await store.read(id(1), ASKER)).toBeNull();
      expect(await store.read(id(1), RUSTAM)).toBeNull();
      expect(await store.listAsked(ASKER)).toEqual([]);
      expect(await store.listOpenFor(RUSTAM)).toEqual([]);
      expect(await store.findByMessage(RUSTAM, 8)).toEqual({ questionId: id(1), askerId: ASKER, state: 'withdrawn' });
      expect(await store.saveAnswer(id(1), RUSTAM, { text: 'Again', files: [] }, T0)).toEqual({ outcome: 'not_asked' });
      expect(await store.countOpen([RUSTAM, TIMUR])).toEqual(new Map([[RUSTAM, 0], [TIMUR, 0]]));
      expect(await store.listWaiting()).toEqual([]);
      expect(await store.claimSend(id(1), TIMUR)).toBeNull();
      expect(await store.claimMention(RUSTAM, '2026-12-28')).toEqual([]);
      expect(await store.listDue(later(100))).toEqual([]);
      expect(await store.close(id(1), { why: 'time' }, T0)).toBe(false);
      expect(await store.listUntold()).toEqual([]);
      // The message that was on its way has to be taken back.
      expect(await store.markSent(id(1), MALIKA, 7)).toBe(false);
      expect(await store.withdraw(id(1), ASKER, T0)).toBeNull();
    });

    it('counts a withdrawn question for the day', async () => {
      await sent(1, [MALIKA]);
      await store.withdraw(id(1), ASKER, T0);

      expect(await store.countAsked(ASKER, DAY_START)).toBe(1);
      expect(await store.create(question(2), [MALIKA], { since: DAY_START, limit: 1 })).toEqual({ outcome: 'daily' });
      expect(await store.create(question(2), [MALIKA], { since: DAY_START, limit: 2 })).toEqual({ outcome: 'created' });
    });

    it('is complete without somebody not reached, and not while somebody is still to be sent it', async () => {
      await store.create(question(1), [MALIKA, RUSTAM, TIMUR], DAY);
      for (const userId of [MALIKA, RUSTAM]) await store.claimSend(id(1), userId);
      await store.markSent(id(1), MALIKA, 7);
      await store.markNotReached(id(1), RUSTAM);

      expect(await store.saveAnswer(id(1), MALIKA, { text: 'Yes', files: [] }, T0)).toEqual({ outcome: 'saved', complete: false, again: false });
      expect(await store.listDue(T0)).toEqual([]);
      await store.claimSend(id(1), TIMUR);
      expect(await store.listDue(T0)).toEqual([]);
      await store.markNotReached(id(1), TIMUR);

      expect(await store.listDue(T0)).toEqual([{ questionId: id(1), why: 'answered' }]);
      expect(await store.saveAnswer(id(1), MALIKA, { text: 'Yes, still', files: [] }, T0)).toEqual({ outcome: 'saved', complete: true, again: true });
    });

    it('is not complete when nobody was reached', async () => {
      await store.create(question(1), [MALIKA], DAY);
      await store.claimSend(id(1), MALIKA);
      await store.markNotReached(id(1), MALIKA);

      expect(await store.listDue(T0)).toEqual([]);
    });

    it('purges the questions made before the date, with their answers', async () => {
      await sent(1);
      await sent(2);
      await store.saveAnswer(id(1), MALIKA, { text: 'Yes', files: [PHOTO] }, T0);

      expect(await store.purge(later(2))).toBe(1);

      expect((await store.listAsked(ASKER)).map((row) => row.id)).toEqual([id(2)]);
      expect(await store.findByMessage(MALIKA, 100)).toBeNull();
    });
  });
}
