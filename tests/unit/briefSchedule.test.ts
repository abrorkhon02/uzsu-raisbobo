import { Writable } from 'node:stream';
import type { Api } from 'grammy';
import { describe, expect, it } from 'vitest';
import { Access, type AccessStatus } from '../../src/access';
import { fallbackRegister } from '../../src/accessRegister';
import { createBriefTick, runBriefTick } from '../../src/brief/schedule';
import type { BriefResult } from '../../src/brief/types';
import { createLogger } from '../../src/logger';
import { parsePeople } from '../../src/people';
import { MemoryStore } from '../helpers/memoryStore';

const logger = createLogger('silent');

const RESULT: BriefResult = {
  message: { summary: 'brief', details: [], linearUrl: null },
  card: { markdown: 'brief' },
  counts: { overdue: 0, dueToday: 0, dueSoon: 0, stuck: 0, pulls: 0, failingCi: 0, healthDown: 0 },
  tasksRead: true,
};

function setup(start: Date) {
  const store = new MemoryStore();
  const state = { now: start, failNextSend: false, builds: 0 };
  const sent: string[] = [];
  const tick = (): Promise<boolean> =>
    runBriefTick({
      store,
      clock: () => state.now,
      logger,
      hour: 8,
      recipients: [7001],
      build: () => {
        state.builds += 1;
        return Promise.resolve(RESULT);
      },
      send: (_recipientId, message) => {
        if (state.failNextSend) {
          state.failNextSend = false;
          return Promise.reject(new Error('send failed'));
        }
        sent.push(message.summary);
        return Promise.resolve();
      },
    });
  return { store, state, sent, tick };
}

// Berlin is UTC+1 in November: 08:00 Berlin is 07:00Z.
describe('the daily brief job', () => {
  it('sends nothing before the Berlin hour', async () => {
    const { state, sent, tick } = setup(new Date('2026-11-08T06:59:00.000Z'));

    expect(await tick()).toBe(false);
    expect(sent).toEqual([]);
    expect(state.builds).toBe(0);
  });

  it('sends exactly one message at the hour, and nothing on a later tick that day', async () => {
    const { store, state, sent, tick } = setup(new Date('2026-11-08T07:00:00.000Z'));

    expect(await tick()).toBe(true);
    expect(sent).toEqual(['brief']);
    expect(store.jobRuns.has('brief:2026-11-08:7001')).toBe(true);

    state.now = new Date('2026-11-08T15:00:00.000Z');
    expect(await tick()).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it('marks the claim failed when sending fails, and retries on the next tick', async () => {
    const { store, state, sent, tick } = setup(new Date('2026-11-08T07:00:00.000Z'));

    state.failNextSend = true;
    expect(await tick()).toBe(false);
    expect(sent).toEqual([]);
    expect(store.jobRuns.get('brief:2026-11-08:7001')?.status).toBe('failed');

    expect(await tick()).toBe(true);
    expect(sent).toEqual(['brief']);
    expect(store.jobRuns.get('brief:2026-11-08:7001')?.status).toBe('finished');
  });

  it('never sends twice when the send succeeds and recording it throws', async () => {
    const store = new MemoryStore();
    const sent: string[] = [];
    const finish = store.finishJobRun.bind(store);
    let finishFails = true;
    store.finishJobRun = async (key: string, at: Date): Promise<void> => {
      if (finishFails) throw new Error('database down');
      await finish(key, at);
    };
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
    const tickAt = async (now: Date): Promise<boolean> =>
      runBriefTick({
        store,
        clock: () => now,
        logger,
        hour: 8,
        recipients: [7001],
        build: () => Promise.resolve(RESULT),
        send: (_recipientId, message) => {
          sent.push(message.summary);
          return Promise.resolve();
        },
      });

    expect(await tickAt(new Date('2026-11-08T07:00:00.000Z'))).toBe(true);
    expect(sent).toEqual(['brief']);
    expect(store.jobRuns.get('brief:2026-11-08:7001')?.status).toBe('running');
    expect(logs.join('')).toContain('brief_finish_failed');

    finishFails = false;
    expect(await tickAt(new Date('2026-11-08T07:05:00.000Z'))).toBe(false);
    expect(sent).toEqual(['brief']);
    expect(store.jobRuns.get('brief:2026-11-08:7001')?.status).toBe('running');
  });

  it('sends again on a new Berlin day', async () => {
    const { state, sent, tick } = setup(new Date('2026-11-08T07:00:00.000Z'));

    await tick();
    state.now = new Date('2026-11-09T07:00:01.000Z');
    expect(await tick()).toBe(true);
    expect(sent).toEqual(['brief', 'brief']);
  });
  it('sends only to recipients the exec rule allows, and asks again on the next tick', async () => {
    const store = new MemoryStore();
    const sent: number[] = [];
    const statuses = new Map<number, AccessStatus>([
      [7001, 'allowed'],
      [7002, 'denied'],
      [7003, 'unknown'],
    ]);
    const asked: number[] = [];
    const tick = (): Promise<boolean> =>
      runBriefTick({
        store,
        clock: () => new Date('2026-11-08T07:00:00.000Z'),
        logger,
        hour: 8,
        recipients: [7001, 7002, 7003],
        build: () => Promise.resolve(RESULT),
        send: (recipientId) => {
          sent.push(recipientId);
          return Promise.resolve();
        },
        allowed: (recipientId) => {
          asked.push(recipientId);
          return Promise.resolve(statuses.get(recipientId) ?? 'denied');
        },
      });

    expect(await tick()).toBe(true);
    expect(sent).toEqual([7001]);
    expect(store.jobRuns.get('brief:2026-11-08:7001')?.status).toBe('finished');
    expect(store.jobRuns.get('brief:2026-11-08:7002')?.status).toBe('failed');
    expect(store.jobRuns.get('brief:2026-11-08:7003')?.status).toBe('failed');

    statuses.set(7003, 'allowed');
    asked.length = 0;
    expect(await tick()).toBe(true);
    expect(asked).toEqual([7002, 7003, 7003]);
    expect(sent).toEqual([7001, 7003]);
    expect(store.jobRuns.get('brief:2026-11-08:7002')?.status).toBe('failed');
  });

  it('asks the exec rule again just before the send: a recipient removed during the build gets nothing and the claim fails', async () => {
    const store = new MemoryStore();
    const sent: number[] = [];
    const answers: AccessStatus[] = ['allowed', 'denied'];
    let built = 0;

    const any = await runBriefTick({
      store,
      clock: () => new Date('2026-11-08T07:00:00.000Z'),
      logger,
      hour: 8,
      recipients: [7001],
      build: () => {
        built += 1;
        return Promise.resolve(RESULT);
      },
      send: (recipientId) => {
        sent.push(recipientId);
        return Promise.resolve();
      },
      allowed: () => Promise.resolve(answers.shift() ?? 'denied'),
    });

    expect(any).toBe(false);
    expect(built).toBe(1);
    expect(sent).toEqual([]);
    expect(answers).toEqual([]);
    expect(store.jobRuns.get('brief:2026-11-08:7001')?.status).toBe('failed');
  });

  it('sends nobody a brief on a day whose legacy single-claim brief already finished', async () => {
    const { store, state, sent, tick } = setup(new Date('2026-11-08T07:00:00.000Z'));
    store.jobRuns.set('brief:2026-11-08', { status: 'finished', claimedAt: state.now, finishedAt: state.now });

    expect(await tick()).toBe(false);
    expect(sent).toEqual([]);
    expect(state.builds).toBe(0);
    expect(store.jobRuns.has('brief:2026-11-08:7001')).toBe(false);

    state.now = new Date('2026-11-09T07:00:00.000Z');
    expect(await tick()).toBe(true);
    expect(sent).toEqual(['brief']);
  });

  it('sends normally when the legacy brief of the day did not finish', async () => {
    const { store, state, sent, tick } = setup(new Date('2026-11-08T07:00:00.000Z'));
    store.jobRuns.set('brief:2026-11-08', { status: 'failed', claimedAt: state.now, finishedAt: null });

    expect(await tick()).toBe(true);
    expect(sent).toEqual(['brief']);
  });

  it('sends nothing and claims nothing when the legacy row cannot be read, then retries', async () => {
    const { store, sent, tick } = setup(new Date('2026-11-08T07:00:00.000Z'));
    const read = store.jobRunStatus.bind(store);
    let readFails = true;
    store.jobRunStatus = async (key: string) => {
      if (readFails) throw new Error('database down');
      return read(key);
    };

    expect(await tick()).toBe(false);
    expect(sent).toEqual([]);
    expect(store.jobRuns.size).toBe(0);

    readFails = false;
    expect(await tick()).toBe(true);
    expect(sent).toEqual(['brief']);
  });
});

describe('the brief job as main.ts schedules it', () => {
  function scheduled(on: boolean, status: AccessStatus) {
    const store = new MemoryStore();
    const sent: number[] = [];
    const tick = createBriefTick({
      store,
      clock: () => new Date('2026-11-08T07:00:00.000Z'),
      logger,
      hour: 8,
      recipients: [7001],
      build: () => Promise.resolve(RESULT),
      send: (recipientId) => {
        sent.push(recipientId);
        return Promise.resolve();
      },
      register: { on },
      access: { status: () => Promise.resolve(status) },
    });
    return { store, sent, tick };
  }

  it('with the register, withholds the brief from a recipient the exec rule denies', async () => {
    const { store, sent, tick } = scheduled(true, 'denied');

    expect(await tick()).toBe(false);
    expect(sent).toEqual([]);
    expect(store.jobRuns.get('brief:2026-11-08:7001')?.status).toBe('failed');
  });

  it('with the register, sends to a recipient the exec rule allows', async () => {
    const { sent, tick } = scheduled(true, 'allowed');

    expect(await tick()).toBe(true);
    expect(sent).toEqual([7001]);
  });

  it('with the register, asks Telegram afresh before the send: a recipient who left during the build gets nothing, though the cached answer said member', async () => {
    const people = parsePeople(JSON.stringify([{ name: 'Amina', telegramId: 7001, linearEmail: 'amina@uzsu.example' }]));
    const answers = ['member', 'left'];
    const lookups: number[] = [];
    const api = {
      getChatMember: (_chatId: number, userId: number) => {
        lookups.push(userId);
        return Promise.resolve({ status: answers.shift() ?? 'left' });
      },
    } as unknown as Api;
    const clock = () => new Date('2026-11-08T07:00:00.000Z');
    const access = new Access({ api, people, register: { ...fallbackRegister({ people, groupChatId: -1001234567890 }), on: true }, clock, logger });
    const store = new MemoryStore();
    const sent: number[] = [];
    const tick = createBriefTick({
      store,
      clock,
      logger,
      hour: 8,
      recipients: [7001],
      build: () => Promise.resolve(RESULT),
      send: (recipientId) => {
        sent.push(recipientId);
        return Promise.resolve();
      },
      register: { on: true },
      access,
    });

    expect(await tick()).toBe(false);
    expect(lookups).toEqual([7001, 7001]);
    expect(sent).toEqual([]);
    expect(store.jobRuns.get('brief:2026-11-08:7001')?.status).toBe('failed');
  });

  it('without the register, sends to the brief list without asking the exec rule', async () => {
    const { sent, tick } = scheduled(false, 'denied');

    expect(await tick()).toBe(true);
    expect(sent).toEqual([7001]);
  });
});

describe('the brief switched off by its recipient', () => {
  it('sends that person nothing on the next tick, and the others still get theirs', async () => {
    const store = new MemoryStore();
    const sent: number[] = [];
    await store.routines.setBriefOn(7001, false);

    await runBriefTick({
      store,
      clock: () => new Date('2026-11-08T07:00:00.000Z'),
      logger,
      hour: 8,
      recipients: [7001, 7002],
      build: () => Promise.resolve(RESULT),
      send: (recipientId) => {
        sent.push(recipientId);
        return Promise.resolve();
      },
    });

    expect(sent).toEqual([7002]);
  });
});

describe("the recipient's own days and time", () => {
  /** What each tick at these times sent, for a person who set `plan` at `setAt`. */
  const ticks = async (plan: { days: number[]; minuteOfDay: number }, setAt: string, times: string[]): Promise<boolean[]> => {
    const { store, state, tick } = setup(new Date(setAt));
    await store.routines.setBriefPlan(7001, plan, new Date(setAt));
    const went: boolean[] = [];
    for (const time of times) {
      state.now = new Date(time);
      went.push(await tick());
    }
    return went;
  };
  const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];

  it('bring it on those days from that minute on, and not at BRIEF_HOUR', async () => {
    // Monday 9 and Tuesday 10 November, for Mondays and Wednesdays at 09:30.
    const times = ['2026-11-09T07:00:00.000Z', '2026-11-09T08:29:59.000Z', '2026-11-09T08:30:00.000Z', '2026-11-09T08:35:00.000Z', '2026-11-10T08:30:00.000Z', '2026-11-11T08:30:00.000Z'];
    expect(await ticks({ days: [1, 3], minuteOfDay: 570 }, '2026-11-08T12:00:00.000Z', times)).toEqual([false, false, true, false, false, true]);
  });

  it("changed after today's brief went out, count from the next day", async () => {
    const { store, state, sent, tick } = setup(new Date('2026-11-09T07:00:00.000Z'));
    expect(await tick()).toBe(true);

    await store.routines.setBriefPlan(7001, { days: EVERY_DAY, minuteOfDay: 600 }, new Date('2026-11-09T07:30:00.000Z'));
    const went: boolean[] = [];
    for (const time of ['2026-11-09T09:00:00.000Z', '2026-11-10T07:00:00.000Z', '2026-11-10T09:00:00.000Z']) {
      state.now = new Date(time);
      went.push(await tick());
    }

    expect(went).toEqual([false, false, true]);
    expect(sent).toHaveLength(2);
  });

  it('set to a time already past today, count from the next day', async () => {
    expect(await ticks({ days: EVERY_DAY, minuteOfDay: 420 }, '2026-11-09T06:30:00.000Z', ['2026-11-09T06:35:00.000Z', '2026-11-10T06:00:00.000Z'])).toEqual([false, true]);
  });

  it.each([
    ['goes out exactly six hours after its time', '2026-11-09T13:00:00.000Z', true],
    ['is skipped a second later', '2026-11-09T13:00:01.000Z', false],
  ])('a brief that is late %s', async (_late, at, went) => {
    expect(await ticks({ days: EVERY_DAY, minuteOfDay: 480 }, '2026-11-08T12:00:00.000Z', [at])).toEqual([went]);
  });

  it('a brief of 23:58 goes out by the tick after midnight, as the one of its own day', async () => {
    const { store, state, sent, tick } = setup(new Date('2026-11-09T22:57:00.000Z'));
    await store.routines.setBriefPlan(7001, { days: EVERY_DAY, minuteOfDay: 23 * 60 + 58 }, new Date('2026-11-09T12:00:00.000Z'));
    const went: boolean[] = [];
    for (const time of ['2026-11-09T22:57:00.000Z', '2026-11-09T23:02:00.000Z', '2026-11-09T23:07:00.000Z', '2026-11-10T22:58:00.000Z']) {
      state.now = new Date(time);
      went.push(await tick());
    }

    expect(went).toEqual([false, true, false, true]);
    expect(sent).toHaveLength(2);
    expect([...store.jobRuns.keys()]).toEqual(['brief:2026-11-09:7001', 'brief:2026-11-10:7001']);
  });
});
