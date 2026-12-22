import { Writable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { cursorApplies } from '../../src/mail/client';
import type { MailBody, MailClient, MailEnvelope, MailText } from '../../src/mail/types';
import { MailAccess } from '../../src/mail/access';
import { runMailWatchTick, type MailWatchOptions } from '../../src/mail/watch';
import { createLogger } from '../../src/logger';
import { SpendLedger } from '../../src/model/spend';
import { MemoryStore } from '../helpers/memoryStore';
import { ScriptedModel, text } from '../helpers/fakeModel';
import { aMailbox, FakeMailClient } from '../helpers/fakeMail';

/** 07:10 and 18:10 in Berlin (CET, UTC+1). */
const MORNING = new Date('2026-11-08T06:10:00.000Z');
const EVENING = new Date('2026-11-08T17:10:00.000Z');
const GROUP = -1001000000777;

const IT = aMailbox({ label: 'IT', readers: [7001], groupTopicId: 12 });
const HR = aMailbox({ label: 'HR', readers: [7002], confidential: true });

const ENVELOPE: MailEnvelope = {
  uid: 10,
  fromName: 'Amina',
  fromAddress: 'amina@example.org',
  subject: 'Hall booking',
  date: new Date('2026-11-08T08:00:00.000Z'),
  arrivedAt: new Date('2026-11-08T08:00:00.000Z'),
  seen: false,
  messageId: '<one@example.org>',
};

const MAIL: MailText = {
  from: 'Amina <amina@example.org>',
  to: 'it@studentsunion.uz',
  subject: 'Hall booking',
  date: ENVELOPE.date,
  text: 'The hall is booked for Friday. Please confirm.',
  attachments: [],
};

interface Sent {
  chatId: number;
  threadId?: number;
  text: string;
}

/** The log records of one event, parsed. */
function logged(logs: readonly string[], event: string): { level: number; [key: string]: unknown }[] {
  return logs
    .join('')
    .split('\n')
    .filter((entry) => entry.length > 0)
    .map((entry) => JSON.parse(entry) as { level: number; event?: unknown })
    .filter((entry) => entry.event === event);
}

/** pino's numeric level of info. */
const INFO = 30;

function setup(options: {
  now: Date;
  clients: Map<string, MailClient>;
  mailboxes?: typeof IT[];
  monthlyBudgetUsd?: number;
  /** Telegram ids the live access check refuses (left Superheroes). */
  refused?: number[];
  /** Telegram ids whose membership lookup fails (Superheroes unreachable). */
  unknown?: number[];
}) {
  const store = new MemoryStore();
  const model = new ScriptedModel();
  const sent: Sent[] = [];
  const logs: string[] = [];
  const logger = createLogger(
    'trace',
    new Writable({
      write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
        logs.push(chunk.toString());
        callback();
      },
    }),
  );
  const now = { value: options.now };
  const mailboxes = options.mailboxes ?? [IT, HR];
  const refused = new Set(options.refused ?? []);
  const unknown = new Set(options.unknown ?? []);
  const access = new MailAccess({
    mailboxes,
    access: {
      allowedPerson: (id: number) =>
        Promise.resolve(refused.has(id) ? null : { name: `Person ${id}`, telegramId: id, linearEmail: `p${id}@example.org` }),
      status: (id: number) =>
        Promise.resolve(refused.has(id) ? 'denied' : unknown.has(id) ? 'unknown' : 'allowed'),
    },
  });
  const spend = new SpendLedger({
    store,
    clock: () => now.value,
    logger,
    budgetsUsd: { exec: options.monthlyBudgetUsd ?? 70, member: 50 },
  });
  const watch: MailWatchOptions = {
    mailboxes,
    access,
    store,
    model,
    defaultModel: 'claude-haiku-5-5',
    spend,
    clock: () => now.value,
    logger,
    groupChatId: GROUP,
    linkTargets: { chatIds: [], usernames: [], invites: [] },
    clientFor: (mailbox) => options.clients.get(mailbox.label)!,
    send: (chatId, threadId, value) => {
      sent.push({ chatId, ...(threadId === undefined ? {} : { threadId }), text: value });
      return Promise.resolve();
    },
  };
  return { watch, store, model, sent, logs, now, spend };
}

function itClient(overrides: ConstructorParameters<typeof FakeMailClient>[0] = {}): FakeMailClient {
  return new FakeMailClient({
    listSince: () => Promise.resolve({ uidValidity: 5n, lastUid: 10n, messages: [ENVELOPE] }),
    fetchText: (uid) => Promise.resolve(uid === 10 ? MAIL : null),
    ...overrides,
  });
}

function hrClient(overrides: ConstructorParameters<typeof FakeMailClient>[0] = {}): FakeMailClient {
  return new FakeMailClient({
    listSince: () => Promise.resolve({ uidValidity: 3n, lastUid: 4n, messages: [{ ...ENVELOPE, uid: 4 }] }),
    fetchText: () => Promise.resolve(MAIL),
    ...overrides,
  });
}

describe('the mail watch', () => {
  it('runs each of the two slots once a day', async () => {
    const clients = new Map<string, MailClient>([['IT', itClient()], ['HR', hrClient()]]);
    const { watch, store, model, sent, now } = setup({ now: MORNING, clients });
    model.script(
      text('Amina booked the hall (needs a reply)'),
      text('Amina booked the hall (needs a reply)'),
      text('Amina booked the hall (needs a reply)'),
      text('Amina booked the hall (needs a reply)'),
    );

    expect(await runMailWatchTick(watch)).toBe(true);
    expect(await runMailWatchTick(watch)).toBe(false);
    expect(sent).toHaveLength(3); // two readers, plus IT's topic
    expect(model.requests).toHaveLength(2);
    now.value = EVENING;
    expect(await runMailWatchTick(watch)).toBe(true);
    expect(await runMailWatchTick(watch)).toBe(false);
    expect(sent).toHaveLength(6);
    expect(model.requests).toHaveLength(4);
    expect([...store.jobRuns.keys()].sort()).toEqual([
      'mail:2026-11-08@07:HR',
      'mail:2026-11-08@07:IT',
      'mail:2026-11-08@18:HR',
      'mail:2026-11-08@18:IT',
    ]);
  });

  it('prunes its slot rows older than 30 days and keeps recent and other job rows', async () => {
    const { watch, store } = setup({ now: MORNING, clients: new Map([['IT', itClient()]]), mailboxes: [IT] });
    const daysAgo = (days: number, ms = 0): Date => new Date(MORNING.getTime() - days * 24 * 60 * 60 * 1000 - ms);
    await store.claimJobRun('mail:2026-10-09@07:IT', daysAgo(30, 1));
    await store.claimJobRun('mail:2026-10-09@07:HR', daysAgo(30));
    await store.claimJobRun('mail-alerts:IT:1000', daysAgo(40));
    await store.claimJobRun('brief:2026-10-01:7001', daysAgo(40));

    await runMailWatchTick({ ...watch, mailboxes: [] });

    expect([...store.jobRuns.keys()].sort()).toEqual(['brief:2026-10-01:7001', 'mail-alerts:IT:1000', 'mail:2026-10-09@07:HR']);
  });

  it('advances the cursor after a successful run and reads from it next time', async () => {
    const client = itClient();
    const { watch, store, model } = setup({ now: MORNING, clients: new Map([['IT', client]]) });
    watch.mailboxes = [IT];
    model.script(text('Amina booked the hall.'), text('Amina booked the hall again.'));

    await runMailWatchTick(watch);
    expect(await store.getMailCursor('IT')).toEqual({ uidValidity: 5n, lastUid: 10n, failedUids: {}, owedAfter: 0n });

    await runMailWatchTick(watch);
    expect(client.listSinceCalls).toHaveLength(1);
    watch.clock = () => new Date('2026-11-09T06:10:00.000Z');
    await runMailWatchTick(watch);
    expect(client.listSinceCalls[1]).toEqual({ kind: 'cursor', uidValidity: 5n, lastUid: 10n });
  });

  it('drops an old uid position when UIDVALIDITY changed', async () => {
    const client = itClient({ listSince: () => Promise.resolve({ uidValidity: 9n, lastUid: 2n, messages: [] }) });
    const { watch, store } = setup({ now: MORNING, clients: new Map([['IT', client]]) });
    watch.mailboxes = [IT];
    await store.setMailCursor('IT', { uidValidity: 5n, lastUid: 40n, failedUids: {}, owedAfter: 0n });

    await runMailWatchTick(watch);

    expect(cursorApplies({ kind: 'cursor', uidValidity: 5n, lastUid: 40n }, 9n)).toBe(false);
    expect(await store.getMailCursor('IT')).toEqual({ uidValidity: 9n, lastUid: 2n, failedUids: {}, owedAfter: 0n });
  });

  it('posts a non-confidential summary to the readers and to its topic, and a confidential one only to its readers', async () => {
    const clients = new Map<string, MailClient>([['IT', itClient()], ['HR', hrClient()]]);
    const { watch, model, sent } = setup({ now: MORNING, clients });
    model.script(text('Amina booked the hall.'), text('A contract needs a signature.'));

    await runMailWatchTick(watch);

    const it = sent.filter((entry) => entry.text.startsWith('<b>IT inbox</b>'));
    const hr = sent.filter((entry) => entry.text.startsWith('<b>HR inbox</b>'));
    expect(it.map((entry) => [entry.chatId, entry.threadId])).toEqual([
      [7001, undefined],
      [GROUP, 12],
    ]);
    expect(hr.map((entry) => [entry.chatId, entry.threadId])).toEqual([[7002, undefined]]);
    expect(sent.filter((entry) => entry.chatId === GROUP).map((entry) => entry.text)).toEqual([
      '<b>IT inbox</b> · 1 new\n\nAmina booked the hall.',
    ]);
  });

  it('replaces the summary with the fixed line when the month budget is spent', async () => {
    const { watch, model, sent, store } = setup({ now: MORNING, clients: new Map([['IT', itClient()]]), monthlyBudgetUsd: 0 });
    watch.mailboxes = [IT];

    await runMailWatchTick(watch);

    expect(model.requests).toEqual([]);
    expect(store.usage).toEqual([]);
    expect(sent.map((entry) => entry.text)).toEqual([
      '<b>IT inbox</b> · 1 new\n\nSummary skipped, the budget is spent.',
      '<b>IT inbox</b> · 1 new\n\nSummary skipped, the budget is spent.',
    ]);
  });

  it('skips summaries on the exec pool only: a spent member pool does not stop them', async () => {
    const { watch, model, sent, store } = setup({ now: MORNING, clients: new Map([['IT', itClient()]]), mailboxes: [IT] });
    await store.recordUsage({ at: MORNING, pool: 'member', telegramUserId: 1, model: 'claude-haiku-5-5', inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, costMicroUsd: 999_000_000 });
    model.script(text('Amina booked the hall.'));

    await runMailWatchTick(watch);

    expect(model.requests).toHaveLength(1);
    expect(sent.some((entry) => entry.text.includes('Amina booked the hall.'))).toBe(true);
  });

  it('skips summaries once the exec pool is spent', async () => {
    const { watch, model, sent, store } = setup({ now: MORNING, clients: new Map([['IT', itClient()]]), mailboxes: [IT], monthlyBudgetUsd: 1 });
    await store.recordUsage({ at: MORNING, pool: 'exec', telegramUserId: 1, model: 'claude-haiku-5-5', inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, costMicroUsd: 1_000_000 });

    await runMailWatchTick(watch);

    expect(model.requests).toEqual([]);
    expect(sent.some((entry) => entry.text.includes('Summary skipped, the budget is spent.'))).toBe(true);
  });

  it('leaves the batch for a later run, unsent and with the cursor in place, while calls in flight hold the rest of the exec pool', async () => {
    const { watch, model, sent, spend, store, logs } = setup({ now: MORNING, clients: new Map([['IT', itClient()]]), mailboxes: [IT], monthlyBudgetUsd: 1 });
    const hold = await spend.reserve('exec', 1_000_000);
    if (typeof hold === 'string') throw new Error(`the hold was refused: ${hold}`);
    model.script(text('Amina booked the hall.'));

    await runMailWatchTick(watch);

    expect(model.requests).toEqual([]);
    expect(sent).toEqual([]);
    expect(await store.getMailCursor('IT')).toBeNull();
    expect(store.jobRuns.get('mail:2026-11-08@07:IT')?.status).toBe('failed');
    expect(logs.join('')).not.toContain('budget_reached');
    expect(logged(logs, 'mail_watch_deferred').map(({ level, label, reason, covered }) => ({ level, label, reason, covered }))).toEqual([
      { level: INFO, label: 'IT', reason: 'budget_held', covered: 1 },
    ]);
    expect(logged(logs, 'mail_watch_mailbox_failed')).toEqual([]);

    hold.release();
    await runMailWatchTick(watch);

    expect(model.requests).toHaveLength(1);
    expect(sent.map((entry) => entry.text)).toEqual(['<b>IT inbox</b> · 1 new\n\nAmina booked the hall.', '<b>IT inbox</b> · 1 new\n\nAmina booked the hall.']);
    expect(await store.getMailCursor('IT')).toEqual({ uidValidity: 5n, lastUid: 10n, failedUids: {}, owedAfter: 0n });
  });

  it('defers the batch without a model call while exec usage cannot be stored: no notice, cursor unmoved, retried in the same hour', async () => {
    const clients = new Map<string, MailClient>([['IT', itClient()], ['HR', hrClient()]]);
    const { watch, model, sent, store, logs, now } = setup({ now: MORNING, clients });
    const recordUsage = store.recordUsage.bind(store);
    store.recordUsage = () => Promise.reject(new Error('db down'));
    model.script(text('Amina booked the hall.'), text('A contract needs a signature.'));

    await runMailWatchTick(watch);

    // IT's call was made before the store refused its usage; HR's call waits.
    expect(model.requests).toHaveLength(1);
    expect(sent.filter((entry) => entry.chatId === 7002)).toEqual([]);
    expect(await store.getMailCursor('HR')).toBeNull();
    expect(store.jobRuns.get('mail:2026-11-08@07:HR')?.status).toBe('failed');
    expect(logged(logs, 'mail_watch_deferred').map(({ level, label, reason }) => ({ level, label, reason }))).toEqual([
      { level: INFO, label: 'HR', reason: 'usage_unrecorded' },
    ]);
    expect(logged(logs, 'mail_watch_mailbox_failed')).toEqual([]);

    store.recordUsage = recordUsage;
    now.value = new Date(MORNING.getTime() + 5 * 60 * 1000);
    await runMailWatchTick(watch);

    expect(model.requests).toHaveLength(2);
    expect(sent.filter((entry) => entry.chatId === 7002).map((entry) => entry.text)).toEqual(['<b>HR inbox</b> · 1 new\n\nA contract needs a signature.']);
    expect(await store.getMailCursor('HR')).toEqual({ uidValidity: 3n, lastUid: 4n, failedUids: {}, owedAfter: 0n });
    expect(store.jobRuns.get('mail:2026-11-08@07:HR')?.status).toBe('finished');
  });

  it('books the summary in the month of the call, not of the tick that started the run', async () => {
    // 07:10 Berlin on the last day of November; the body read ends in December.
    const tickAt = new Date('2026-11-30T06:10:00.000Z');
    const callAt = new Date('2026-12-01T06:10:00.000Z');
    const holder: { now?: { value: Date } } = {};
    const client = itClient({
      fetchText: (uid) => {
        if (holder.now) holder.now.value = callAt;
        return Promise.resolve(uid === 10 ? MAIL : null);
      },
    });
    const { watch, model, store, now } = setup({ now: tickAt, clients: new Map([['IT', client]]), mailboxes: [IT], monthlyBudgetUsd: 1 });
    holder.now = now;
    await store.recordUsage({ at: tickAt, pool: 'exec', telegramUserId: 1, model: 'claude-haiku-5-5', inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, costMicroUsd: 1_000_000 });
    model.script(text('Amina booked the hall.'));

    await runMailWatchTick(watch);

    expect(model.requests).toHaveLength(1);
    expect(store.usage.map((entry) => entry.at)).toEqual([tickAt, callAt]);
  });

  it('books the summary at the instant its reservation was admitted, even when the call ends in the next month', async () => {
    // Admitted at 07:10 Berlin on the last day of November; the model answers in December.
    const admittedAt = new Date('2026-11-30T06:10:00.000Z');
    const answeredAt = new Date('2026-12-01T06:10:00.000Z');
    const { watch, model, store, now } = setup({ now: admittedAt, clients: new Map([['IT', itClient()]]), mailboxes: [IT] });
    model.script(() => {
      now.value = answeredAt;
      return text('Amina booked the hall.');
    });

    await runMailWatchTick(watch);

    expect(model.requests).toHaveLength(1);
    expect(store.usage.map((entry) => entry.at)).toEqual([admittedAt]);
  });

  it('sends no summary to a reader the live access check refuses, and still posts to the topic', async () => {
    const clients = new Map<string, MailClient>([['IT', itClient()]]);
    const { watch, model, sent } = setup({ now: MORNING, clients, mailboxes: [IT], refused: [7001] });
    model.script(text('Amina booked the hall.'));

    await runMailWatchTick(watch);

    expect(sent.map((entry) => [entry.chatId, entry.threadId])).toEqual([[GROUP, 12]]);
  });

  it('records the summary call as a system call and logs counts and the label only', async () => {
    const { watch, model, store, logs } = setup({ now: MORNING, clients: new Map([['IT', itClient()]]) });
    watch.mailboxes = [IT];
    model.script(text('Amina booked the hall.'));

    await runMailWatchTick(watch);

    expect(store.usage).toHaveLength(1);
    expect(store.usage[0]).toMatchObject({ telegramUserId: 0, model: 'claude-haiku-5-5' });
    const joined = logs.join('');
    expect(joined).toContain('"event":"mail_watch"');
    expect(joined).toContain('"label":"IT"');
    expect(joined).not.toContain('Hall booking');
    expect(joined).not.toContain('The hall is booked');
  });

  it('keeps a reader who never started the bot out of the count without stopping the others', async () => {
    const clients = new Map<string, MailClient>([['IT', itClient()]]);
    const { watch, model, sent } = setup({ now: MORNING, clients });
    watch.mailboxes = [{ ...IT, readers: [7001, 7002] }];
    watch.send = (chatId, threadId, value) => {
      if (chatId === 7002) return Promise.reject(Object.assign(new Error('forbidden'), { error_code: 403 }));
      sent.push({ chatId, ...(threadId === undefined ? {} : { threadId }), text: value });
      return Promise.resolve();
    };
    model.script(text('Amina booked the hall.'));

    await runMailWatchTick(watch);

    expect(sent.map((entry) => entry.chatId)).toEqual([7001, GROUP]);
  });

  it('never resends a delivered summary when recording the finished run fails', async () => {
    const clients = new Map<string, MailClient>([['IT', itClient()]]);
    const { watch, store, model, sent, now } = setup({ now: MORNING, clients, mailboxes: [IT] });
    model.repeat(text('Amina booked the hall.'));
    const finish = store.finishJobRun.bind(store);
    let failFinish = true;
    store.finishJobRun = (key: string, at: Date) => {
      if (failFinish) {
        failFinish = false;
        return Promise.reject(new Error('db down'));
      }
      return finish(key, at);
    };

    await runMailWatchTick(watch);
    expect(sent).toHaveLength(2); // the reader and IT's topic
    now.value = new Date(MORNING.getTime() + 5 * 60 * 1000);
    await runMailWatchTick(watch);
    expect(sent).toHaveLength(2);
    expect(model.requests).toHaveLength(1);
  });

  it('marks a failed slot claimed as failed, so a later tick in the same hour retries it', async () => {
    let calls = 0;
    const client = itClient({
      listSince: () => {
        calls += 1;
        if (calls === 1) return Promise.reject(new Error('mailbox down'));
        return Promise.resolve({ uidValidity: 5n, lastUid: 10n, messages: [] });
      },
    });
    const { watch, store } = setup({ now: MORNING, clients: new Map([['IT', client]]) });
    watch.mailboxes = [IT];

    await runMailWatchTick(watch);
    expect(store.jobRuns.get('mail:2026-11-08@07:IT')?.status).toBe('failed');
    expect(await store.getMailCursor('IT')).toBeNull();

    await runMailWatchTick(watch);
    expect(store.jobRuns.get('mail:2026-11-08@07:IT')?.status).toBe('finished');
    expect(calls).toBe(2);
  });

  it('never skips a reader whose membership lookup failed: the mailbox fails and retries, no fetch and no cursor move', async () => {
    const client = itClient();
    let lookups = 0;
    const { watch, store, sent, model } = setup({ now: MORNING, clients: new Map([['IT', client]]) });
    watch.mailboxes = [IT];
    model.script(text('Amina booked the hall.'));
    const realReaderStatus = watch.access.readerStatus.bind(watch.access);
    watch.access = {
      mailboxesFor: watch.access.mailboxesFor.bind(watch.access),
      readerStatus: async (id: number) => {
        lookups += 1;
        // The first lookup fails, the retry in the same hour succeeds.
        return lookups === 1 ? 'unknown' : realReaderStatus(id);
      },
    };

    await runMailWatchTick(watch);

    expect(client.listSinceCalls).toEqual([]);
    expect(client.fetchTextsCalls).toEqual([]);
    expect(await store.getMailCursor('IT')).toBeNull();
    expect(sent).toEqual([]);
    expect(store.jobRuns.get('mail:2026-11-08@07:IT')?.status).toBe('failed');

    await runMailWatchTick(watch);

    expect(client.listSinceCalls).toHaveLength(1);
    expect(await store.getMailCursor('IT')).toEqual({ uidValidity: 5n, lastUid: 10n, failedUids: {}, owedAfter: 0n });
    expect(store.jobRuns.get('mail:2026-11-08@07:IT')?.status).toBe('finished');
  });

  it('sends nothing when a reader lookup fails at delivery, and the same hour retries with the cursor unmoved', async () => {
    const client = itClient();
    let lookups = 0;
    const { watch, store, sent, model } = setup({ now: MORNING, clients: new Map([['IT', client]]) });
    watch.mailboxes = [IT];
    model.repeat(text('Amina booked the hall.'));
    const readers = IT.readers.length;
    const realReaderStatus = watch.access.readerStatus.bind(watch.access);
    watch.access = {
      mailboxesFor: watch.access.mailboxesFor.bind(watch.access),
      readerStatus: async (id: number) => {
        lookups += 1;
        // The check before the fetch passes; the first check at delivery fails.
        return lookups > readers && lookups <= 2 * readers ? 'unknown' : realReaderStatus(id);
      },
    };

    await runMailWatchTick(watch);

    expect(client.fetchTextsCalls).toHaveLength(1);
    expect(sent).toEqual([]);
    expect(await store.getMailCursor('IT')).toBeNull();
    expect(store.jobRuns.get('mail:2026-11-08@07:IT')?.status).toBe('failed');

    await runMailWatchTick(watch);

    expect(sent.length).toBeGreaterThan(0);
    expect(await store.getMailCursor('IT')).toEqual({ uidValidity: 5n, lastUid: 10n, failedUids: {}, owedAfter: 0n });
    expect(store.jobRuns.get('mail:2026-11-08@07:IT')?.status).toBe('finished');
  });

  it('summarises only the messages read before a body read broke off, and leaves the rest for the next slot', async () => {
    const envelopes = [10, 11, 12].map((uid) => ({ ...ENVELOPE, uid }));
    const client = itClient({
      listSince: (since) =>
        Promise.resolve(
          since.kind === 'cursor'
            ? { uidValidity: 5n, lastUid: 12n, messages: envelopes.filter((envelope) => BigInt(envelope.uid) > since.lastUid) }
            : { uidValidity: 5n, lastUid: 12n, messages: envelopes },
        ),
      // The read breaks off after uid 10: 11 and 12 were never reached.
      fetchTexts: (plan) => {
        const uids = [...plan.owed, ...plan.fresh];
        return Promise.resolve(new Map(uids[0] === 10 ? [[10, MAIL]] : uids.map((uid) => [uid, MAIL])));
      },
    });
    const { watch, store, sent, model, now } = setup({ now: MORNING, clients: new Map([['IT', client]]) });
    watch.mailboxes = [IT];
    model.repeat(text('Amina booked the hall.'));

    await runMailWatchTick(watch);

    expect(await store.getMailCursor('IT')).toEqual({ uidValidity: 5n, lastUid: 10n, failedUids: {}, owedAfter: 0n });
    expect(sent.length).toBeGreaterThan(0);
    expect(store.jobRuns.get('mail:2026-11-08@07:IT')?.status).toBe('finished');

    now.value = new Date('2026-11-08T17:00:00Z');
    await runMailWatchTick(watch);

    expect(client.fetchTextsCalls.at(-1)).toEqual([11, 12]);
    expect(await store.getMailCursor('IT')).toEqual({ uidValidity: 5n, lastUid: 12n, failedUids: {}, owedAfter: 0n });
  });

  it('an empty body result fails the attempt and keeps the stored state', async () => {
    const client = itClient({ fetchTexts: () => Promise.resolve(new Map()) });
    const { watch, store, sent, model } = setup({ now: MORNING, clients: new Map([['IT', client]]) });
    watch.mailboxes = [IT];
    model.repeat(text('Amina booked the hall.'));
    await store.setMailCursor('IT', { uidValidity: 5n, lastUid: 9n, failedUids: {}, owedAfter: 0n });

    await runMailWatchTick(watch);

    expect(sent).toEqual([]);
    expect(await store.getMailCursor('IT')).toEqual({ uidValidity: 5n, lastUid: 9n, failedUids: {}, owedAfter: 0n });
    expect(store.jobRuns.get('mail:2026-11-08@07:IT')?.status).toBe('failed');
  });

  it('checks each reader again right before their own send and skips one who left meanwhile', async () => {
    const pair = aMailbox({ label: 'IT', readers: [7001, 7003], confidential: true });
    const client = itClient();
    const { watch, sent, model } = setup({ now: MORNING, clients: new Map([['IT', client]]), mailboxes: [pair] });
    model.repeat(text('Amina booked the hall.'));
    let left = false;
    const realReaderStatus = watch.access.readerStatus.bind(watch.access);
    watch.access = {
      mailboxesFor: watch.access.mailboxesFor.bind(watch.access),
      readerStatus: async (id: number) => (left && id === 7003 ? 'denied' : realReaderStatus(id)),
    };
    const realSend = watch.send;
    watch.send = async (chatId, threadId, value) => {
      await realSend(chatId, threadId, value);
      // Reader 7003 leaves Superheroes while the first summary goes out.
      if (chatId === 7001) left = true;
    };

    await runMailWatchTick(watch);

    expect(sent.map((entry) => entry.chatId)).toEqual([7001]);
  });

  it('retries a failed mailbox only inside its slot hour, through a restart, and reads both mailboxes again in the evening', async () => {
    let itCalls = 0;
    const it = itClient({
      listSince: () => {
        itCalls += 1;
        // The 07:00 run fails, the 07:05 run succeeds.
        if (itCalls === 1) return Promise.reject(new Error('mailbox down'));
        return Promise.resolve({ uidValidity: 5n, lastUid: 10n, messages: itCalls === 2 ? [ENVELOPE] : [] });
      },
    });
    const hr = hrClient();
    const clients = new Map<string, MailClient>([['IT', it], ['HR', hr]]);
    const { watch, store, model, now } = setup({ now: MORNING, clients });
    model.repeat(text('Amina booked the hall.'));

    // 07:00: the IT claim becomes failed for a retry, the HR claim is finished.
    now.value = new Date('2026-11-08T06:00:00.000Z');
    expect(await runMailWatchTick(watch)).toBe(true);
    expect(store.jobRuns.get('mail:2026-11-08@07:IT')?.status).toBe('failed');
    expect(store.jobRuns.get('mail:2026-11-08@07:HR')?.status).toBe('finished');
    now.value = new Date('2026-11-08T06:05:00.000Z');
    expect(await runMailWatchTick(watch)).toBe(true);
    expect(itCalls).toBe(2);
    expect(store.jobRuns.get('mail:2026-11-08@07:IT')?.status).toBe('finished');

    // The healthy mailbox read once in the morning; an 08:00 tick retries nothing.
    expect(hr.listSinceCalls).toHaveLength(1);
    now.value = new Date('2026-11-08T07:00:00.000Z');
    expect(await runMailWatchTick(watch)).toBe(false);
    expect(itCalls).toBe(2);
    expect(hr.listSinceCalls).toHaveLength(1);

    // A restart at 08:10 deletes only interrupted running rows, so the 07
    // slot still does not rerun.
    await store.releaseInterruptedJobRuns();
    now.value = new Date('2026-11-08T07:10:00.000Z');
    expect(await runMailWatchTick(watch)).toBe(false);
    expect(itCalls).toBe(2);
    expect(hr.listSinceCalls).toHaveLength(1);

    // 18:00 reads both mailboxes again.
    now.value = EVENING;
    expect(await runMailWatchTick(watch)).toBe(true);
    expect(itCalls).toBe(3);
    expect(hr.listSinceCalls).toHaveLength(2);
  });

  it('does not rerun a failed slot after its hour, even after a restart', async () => {
    let itCalls = 0;
    const it = itClient({
      listSince: () => {
        itCalls += 1;
        return Promise.reject(new Error('mailbox down'));
      },
    });
    const { watch, store, now } = setup({ now: MORNING, clients: new Map([['IT', it]]) });
    watch.mailboxes = [IT];

    now.value = new Date('2026-11-08T06:00:00.000Z');
    await runMailWatchTick(watch);
    expect(store.jobRuns.get('mail:2026-11-08@07:IT')?.status).toBe('failed');

    now.value = new Date('2026-11-08T07:10:00.000Z');
    await store.releaseInterruptedJobRuns();
    expect(await runMailWatchTick(watch)).toBe(false);
    expect(itCalls).toBe(1);
    expect(store.jobRuns.get('mail:2026-11-08@07:IT')?.status).toBe('failed');
  });

  it('skips a mailbox whose only reader left Superheroes: no body, no model, cursor moves', async () => {
    const client = itClient();
    const privateBox = aMailbox({ label: 'IT', readers: [7001], confidential: true });
    const { watch, store, model, logs } = setup({
      now: MORNING,
      clients: new Map([['IT', client]]),
      mailboxes: [privateBox],
      refused: [7001],
    });
    watch.mailboxes = [privateBox];

    expect(await runMailWatchTick(watch)).toBe(true);

    expect(client.fetchTextsCalls).toEqual([]);
    expect(model.requests).toEqual([]);
    expect(await store.getMailCursor('IT')).toEqual({ uidValidity: 5n, lastUid: 10n, failedUids: {}, owedAfter: 0n });
    expect(logs.join('')).toContain('"event":"mail_watch_skipped"');
    expect(logs.join('')).toContain('"label":"IT"');
  });
  describe('a message whose body read fails', () => {
    const LATER = [10, 11, 12].map((uid) => ({ ...ENVELOPE, uid }));
    const RETRY = ['06:15', '06:20'].map((time) => new Date(`2026-11-08T${time}:00.000Z`));

    const SLOT_TIMES = [MORNING, new Date('2026-11-08T17:10:00.000Z'), new Date('2026-11-09T06:10:00.000Z')];

    it('summarises the mail behind a failing message in the same run and reports it after three counted runs (K2)', async () => {
      const bodies = [
        new Map<number, MailBody>([[10, 'failed'], [11, MAIL], [12, MAIL]]),
        new Map<number, MailBody>([[10, 'failed'], [13, MAIL]]),
        new Map<number, MailBody>([[10, 'failed'], [14, MAIL]]),
      ];
      const lists = [LATER, [13], [14]].map((uids) =>
        uids.map((uid) => (typeof uid === 'number' ? { ...ENVELOPE, uid } : uid)),
      );
      let slot = 0;
      const client = itClient({
        listSince: () =>
          Promise.resolve({ uidValidity: 5n, lastUid: BigInt(Math.max(...lists[slot]!.map((e) => e.uid))), messages: lists[slot]! }),
        fetchTexts: () => Promise.resolve(bodies[slot]!),
      });
      const { watch, store, model, sent, logs, now } = setup({ now: MORNING, clients: new Map([['IT', client]]) });
      watch.mailboxes = [IT];
      model.repeat(text('Bookings.'));

      await runMailWatchTick(watch);
      expect(sent.map((entry) => entry.text)).toEqual([
        '<b>IT inbox</b> · 2 new\n\nBookings.',
        '<b>IT inbox</b> · 2 new\n\nBookings.',
      ]);
      expect(await store.getMailCursor('IT')).toEqual({ uidValidity: 5n, lastUid: 12n, failedUids: { '10': 1 }, owedAfter: 0n });
      expect(store.jobRuns.get('mail:2026-11-08@07:IT')?.status).toBe('finished');
      now.value = new Date('2026-11-08T06:20:00.000Z');
      expect(await runMailWatchTick(watch)).toBe(false);
      expect(client.fetchTextsCalls).toHaveLength(1);

      slot = 1;
      now.value = SLOT_TIMES[1]!;
      await runMailWatchTick(watch);
      expect(await store.getMailCursor('IT')).toEqual({ uidValidity: 5n, lastUid: 13n, failedUids: { '10': 2 }, owedAfter: 10n });

      slot = 2;
      now.value = SLOT_TIMES[2]!;
      await runMailWatchTick(watch);
      expect(sent.at(-1)!.text).toBe('<b>IT inbox</b> · 2 new · 1 could not be read\n\nBookings.');
      expect(await store.getMailCursor('IT')).toEqual({ uidValidity: 5n, lastUid: 14n, failedUids: {}, owedAfter: 10n });
      expect(logs.join('')).toContain('"skipped":1');
      expect(logs.join('')).not.toContain('Hall booking');
    });

    it('a body outage sends nothing, then one summary of every message (Sol 7d04836)', async () => {
      let outage = true;
      const client = itClient({
        listSince: (since) =>
          Promise.resolve({
            uidValidity: 5n,
            lastUid: 12n,
            messages: LATER.filter((envelope) => since.kind !== 'cursor' || BigInt(envelope.uid) > since.lastUid),
          }),
        fetchTexts: (plan) =>
          Promise.resolve(
            new Map<number, MailBody>([...plan.owed, ...plan.fresh].map((uid) => [uid, outage ? 'failed' : MAIL])),
          ),
      });
      const { watch, store, model, sent, now, logs } = setup({ now: MORNING, clients: new Map([['IT', client]]) });
      watch.mailboxes = [IT];
      model.script(text('Three bookings.'));
      await store.setMailCursor('IT', { uidValidity: 5n, lastUid: 9n, failedUids: {}, owedAfter: 0n });

      await runMailWatchTick(watch);
      expect(sent).toEqual([]);
      expect(await store.getMailCursor('IT')).toEqual({
        uidValidity: 5n,
        lastUid: 12n,
        failedUids: { '10': 0, '11': 0, '12': 0 },
        owedAfter: 0n,
      });
      expect(store.jobRuns.get('mail:2026-11-08@07:IT')?.status).toBe('failed');
      expect(logs.join('').match(/"event":"mail_watch_stalled"/g)).toHaveLength(1);

      outage = false;
      now.value = RETRY[0]!;
      await runMailWatchTick(watch);

      expect(client.fetchTextsCalls.at(-1)).toEqual([10, 11, 12]);
      expect(sent.map((entry) => entry.text)).toEqual([
        '<b>IT inbox</b> · 3 new\n\nThree bookings.',
        '<b>IT inbox</b> · 3 new\n\nThree bookings.',
      ]);
      expect(model.requests).toHaveLength(1);
      expect(await store.getMailCursor('IT')).toEqual({ uidValidity: 5n, lastUid: 12n, failedUids: {}, owedAfter: 12n });
    });

    it('an outage run never gives up a uid with a count of 2', async () => {
      const client = itClient({
        listSince: () => Promise.resolve({ uidValidity: 5n, lastUid: 10n, messages: [ENVELOPE] }),
        fetchTexts: () => Promise.resolve(new Map<number, MailBody>([[8, 'failed'], [10, 'failed']])),
      });
      const { watch, store, sent } = setup({ now: MORNING, clients: new Map([['IT', client]]) });
      watch.mailboxes = [IT];
      await store.setMailCursor('IT', { uidValidity: 5n, lastUid: 9n, failedUids: { '8': 2 }, owedAfter: 0n });

      await runMailWatchTick(watch);

      expect(sent).toEqual([]);
      expect(await store.getMailCursor('IT')).toEqual({
        uidValidity: 5n,
        lastUid: 10n,
        failedUids: { '8': 2, '10': 0 },
        owedAfter: 8n,
      });
    });

    it('discards the batch when the mailbox was renumbered between the listing and a body read', async () => {
      const client = itClient({ fetchTexts: () => Promise.resolve('reset') });
      const { watch, store, model, sent, logs } = setup({ now: MORNING, clients: new Map([['IT', client]]) });
      watch.mailboxes = [IT];
      await store.setMailCursor('IT', { uidValidity: 5n, lastUid: 9n, failedUids: { '10': 1 }, owedAfter: 0n });
      const writes = vi.spyOn(store, 'setMailCursor');

      await runMailWatchTick(watch);

      expect(client.fetchTextsValidities).toEqual([5n]);
      expect(sent).toHaveLength(0);
      expect(writes).toHaveBeenCalledTimes(0);
      expect(model.requests).toEqual([]);
      expect(await store.getMailCursor('IT')).toEqual({ uidValidity: 5n, lastUid: 9n, failedUids: { '10': 1 }, owedAfter: 0n });
      expect(store.jobRuns.get('mail:2026-11-08@07:IT')?.status).toBe('failed');
      expect(logs.join('')).toContain('"event":"mail_watch_uidvalidity_reset"');
      expect(logs.join('')).toContain('"listed":1');
    });

    it('counts a message deleted between list and fetch', async () => {
      const client = itClient({
        listSince: () => Promise.resolve({ uidValidity: 5n, lastUid: 11n, messages: [10, 11].map((uid) => ({ ...ENVELOPE, uid })) }),
        fetchTexts: () => Promise.resolve(new Map<number, MailBody>([[10, 'unreadable'], [11, MAIL]])),
      });
      const { watch, store, model, sent, logs } = setup({ now: MORNING, clients: new Map([['IT', client]]) });
      watch.mailboxes = [IT];
      model.script(text('One booking.'));

      await runMailWatchTick(watch);

      expect(sent[0]!.text).toBe('<b>IT inbox</b> · 2 new · 1 could not be read\n\nOne booking.');
      expect(await store.getMailCursor('IT')).toEqual({ uidValidity: 5n, lastUid: 11n, failedUids: {}, owedAfter: 0n });
      expect(logs.join('')).toContain('"unreadable":1');
    });

    it('a failed cursor write after delivery repeats the summary and skips nothing', async () => {
      const client = itClient();
      const { watch, store, model, sent, now } = setup({ now: MORNING, clients: new Map([['IT', client]]) });
      watch.mailboxes = [IT];
      model.repeat(text('Amina booked the hall.'));
      const write = store.setMailCursor.bind(store);
      let failWrite = true;
      store.setMailCursor = (label, state) => {
        if (failWrite) {
          failWrite = false;
          return Promise.reject(new Error('db down'));
        }
        return write(label, state);
      };

      await runMailWatchTick(watch);
      expect(sent).toHaveLength(2);
      expect(await store.getMailCursor('IT')).toBeNull();
      expect(store.jobRuns.get('mail:2026-11-08@07:IT')?.status).toBe('failed');

      now.value = new Date('2026-11-08T06:15:00.000Z');
      await runMailWatchTick(watch);
      expect(sent).toHaveLength(4);
      expect(await store.getMailCursor('IT')).toEqual({ uidValidity: 5n, lastUid: 10n, failedUids: {}, owedAfter: 0n });
      expect(store.jobRuns.get('mail:2026-11-08@07:IT')?.status).toBe('finished');
    });

    it('a run cut off by a restart runs again from the stored cursor', async () => {
      const client = itClient();
      const { watch, store, model, sent } = setup({ now: MORNING, clients: new Map([['IT', client]]) });
      watch.mailboxes = [IT];
      model.repeat(text('Amina booked the hall.'));
      await store.claimJobRun('mail:2026-11-08@07:IT', MORNING);

      expect(await runMailWatchTick(watch)).toBe(false);
      await store.releaseInterruptedJobRuns();
      expect(await runMailWatchTick(watch)).toBe(true);

      expect(await store.getMailCursor('IT')).toEqual({ uidValidity: 5n, lastUid: 10n, failedUids: {}, owedAfter: 0n });
      expect(sent).toHaveLength(2);
    });
  });
});
