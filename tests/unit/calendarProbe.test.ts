import { describe, expect, it } from 'vitest';
import { encryptForUser } from '../../src/calendar/crypto';
import { GoogleClient } from '../../src/calendar/google';
import { probeExitCode, runProbe } from '../../src/calendar/probe';
import { createLogger } from '../../src/logger';
import { MemoryStore } from '../helpers/memoryStore';
import { ACCOUNT_EMAIL, ADMIN_ID, FakeGoogle, testSettings } from '../helpers/fakeGoogle';

const NOW = new Date('2026-12-18T12:00:00.000Z');

async function setup() {
  const settings = testSettings();
  const store = new MemoryStore();
  const google = new FakeGoogle();
  await store.saveCalendarAccount({
    telegramUserId: ADMIN_ID,
    googleEmail: ACCOUNT_EMAIL,
    refreshTokenEnc: encryptForUser(settings.key, ADMIN_ID, 'refresh-live'),
    scopes: 'x',
    connectedAt: NOW,
    updatedAt: NOW,
  });
  const client = new GoogleClient({ client: settings.client, fetch: google.fetch, store, key: settings.key, accountEmail: settings.accountEmail, clock: () => NOW, logger: createLogger('silent') });
  const lines: string[] = [];
  const sleeps: number[] = [];
  const run = () =>
    runProbe({
      google: client,
      out: (line) => lines.push(line),
      now: () => NOW,
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
      requestId: () => 'request-1',
    });
  return { google, store, lines, sleeps, run };
}

/** The meeting code, the email and the tokens must never reach the output. */
function expectQuiet(lines: string[]): void {
  const text = lines.join('\n');
  expect(text).not.toMatch(/abc-defg-hij|abc123|studentsunion|refresh-live|access-|Bearer|meet\.google|https?:/);
}

describe('calendar probe', () => {
  it('creates an attendee-free event, sets the call to OPEN, reads it back and deletes the event', async () => {
    const { google, lines, run } = await setup();
    const result = await run();
    expect(result).toEqual({ open: true, cleaned: true });
    expect(probeExitCode(result)).toBe(0);

    const create = google.calls.find((call) => call.method === 'POST' && call.url.includes('/calendars/primary/events'))!;
    expect(create.url).toBe('https://www.googleapis.com/calendar/v3/calendars/primary/events?conferenceDataVersion=1');
    expect(google.deletedEvents).toEqual(['event1']);
    const patch = google.calls.find((call) => call.method === 'PATCH')!;
    expect(patch.url).toBe('https://meet.googleapis.com/v2/spaces/abc123?updateMask=config.accessType');
    expect(google.spaces.get('spaces/abc123')).toBe('OPEN');
    expect(lines).toEqual([
      'step=create_event status=200',
      'step=meeting_code ok',
      'step=get_space status=200',
      'step=set_open status=200',
      'step=read_space status=200',
      'step=read_space accessType=OPEN',
      'step=delete_event status=204',
      'step=delete_event ok',
    ]);
    expectQuiet(lines);
  });

  it('sends the event body: +2h, 30 minutes, the title, no attendees, a hangoutsMeet request', async () => {
    const { google, run } = await setup();
    await run();
    const create = google.calls.find((call) => call.method === 'POST' && call.url.includes('/calendars/primary/events'))!;
    expect(JSON.parse(create.rawBody!)).toEqual({
      summary: 'Rais open access probe',
      start: { dateTime: '2026-12-18T14:00:00.000Z' },
      end: { dateTime: '2026-12-18T14:30:00.000Z' },
      conferenceData: { createRequest: { requestId: 'request-1', conferenceSolutionKey: { type: 'hangoutsMeet' } } },
    });
    const patch = google.calls.find((call) => call.method === 'PATCH')!;
    expect(JSON.parse(patch.rawBody!)).toEqual({ config: { accessType: 'OPEN' } });
  });

  it('exits non-zero when Google does not report OPEN, and still deletes the event', async () => {
    const { google, lines, run } = await setup();
    google.forceAccessType = 'TRUSTED';
    const result = await run();
    expect(result).toEqual({ open: false, cleaned: true });
    expect(probeExitCode(result)).toBe(1);
    expect(lines).toContain('step=read_space accessType=TRUSTED');
    expect(google.deletedEvents).toEqual(['event1']);
    expectQuiet(lines);
  });

  it('deletes the event when a step fails and prints only Google status and error status', async () => {
    const { google, lines, run } = await setup();
    google.failMeetPatchWith = 403;
    const result = await run();
    expect(probeExitCode(result)).toBe(1);
    expect(lines).toContain('step=set_open status=403 google_status=PERMISSION_DENIED');
    expect(lines).not.toContain('step=read_space accessType=OPEN');
    expect(google.deletedEvents).toEqual(['event1']);
    expect(lines.at(-1)).toBe('step=delete_event ok');
    expectQuiet(lines);
  });

  it('prints no Google error text, not even a meeting code inside it', async () => {
    const { google, lines, run } = await setup();
    google.failMeetPatchWith = 403;
    google.meetErrorMessage = 'No access to meeting abc-defg-hij for someone@example.org';
    await run();
    expect(lines.join('\n')).not.toMatch(/abc-defg-hij|someone|message=/);
    expect(lines).toContain('step=set_open status=403 google_status=PERMISSION_DENIED');
  });

  it('prints no Google status outside the canonical names', async () => {
    const { google, lines, run } = await setup();
    google.failMeetPatchWith = 403;
    google.meetErrorStatus = 'ABC_DEFG_HIJ';
    await run();
    expect(lines.join('\n')).not.toContain('ABC_DEFG_HIJ');
    expect(lines).toContain('step=set_open status=403');
  });

  it('exits 1 when the call is OPEN but the throwaway event could not be deleted', async () => {
    const { google, lines, run } = await setup();
    google.failDeleteWith = 500;
    const result = await run();
    expect(result).toEqual({ open: true, cleaned: false });
    expect(probeExitCode(result)).toBe(1);
    expect(lines).toContain('step=delete_event status=500 google_status=INTERNAL');
    expect(lines).not.toContain('step=delete_event ok');
  });

  it('prints only the error class when the delete step throws', async () => {
    const { google, lines, run } = await setup();
    google.failDeleteWith = 'throw';
    const result = await run();
    expect(result).toEqual({ open: true, cleaned: false });
    expect(lines.at(-1)).toBe('step=delete_event error=TypeError');
    expectQuiet(lines);
  });

  it('prints an access type outside OPEN, TRUSTED and RESTRICTED as unknown', async () => {
    const { google, lines, run } = await setup();
    google.forceAccessType = 'ACCESS_TYPE_abc-defg-hij';
    const result = await run();
    expect(result.open).toBe(false);
    expect(lines).toContain('step=read_space accessType=unknown');
    expectQuiet(lines);
  });

  it('waits one second between reads while the conference is pending', async () => {
    const { google, lines, sleeps, run } = await setup();
    google.pendingReads = 3;
    expect((await run()).open).toBe(true);
    // Ready on the third read.
    expect(sleeps).toEqual([1000, 1000, 1000]);
    expect(lines.filter((line) => line.startsWith('step=read_event'))).toHaveLength(3);
  });

  it('gives up after five reads of a conference that never becomes ready and deletes the event', async () => {
    const { google, lines, sleeps, run } = await setup();
    google.pendingReads = 100;
    const result = await run();
    expect(result.open).toBe(false);
    expect(sleeps).toHaveLength(5);
    expect(lines).toContain('step=meeting_code invalid');
    expect(google.deletedEvents).toEqual(['event1']);
  });

  it('stops without a connected account', async () => {
    const { store, google, lines, run } = await setup();
    await store.deleteCalendarAccount();
    const result = await run();
    expect(result.open).toBe(false);
    expect(lines).toEqual(['step=create_event not_connected']);
    expect(google.deletedEvents).toEqual([]);
  });
});
