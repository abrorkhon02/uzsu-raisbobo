import { randomUUID } from 'node:crypto';
import type { GoogleApi, GoogleClient } from './google';

// A live check of the one thing the Google docs do not settle: whether Rais,
// as the connected account, can open the Meet call of an event it created.
// It creates a throwaway event, switches the call to OPEN access and deletes
// the event again. It prints the step, the HTTP status, the access type and
// Google's error status, never a token, a meeting link, a code or
// an email.

export const PROBE_TITLE = 'Rais open access probe';
const MEETING_CODE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/;
/** The Meet access types the probe prints; anything else prints as `unknown`. */
const ACCESS_TYPES = new Set(['OPEN', 'TRUSTED', 'RESTRICTED']);
const PENDING_READS = 5;
const PENDING_WAIT_MS = 1000;
const START_OFFSET_MS = 2 * 60 * 60 * 1000;
const LENGTH_MS = 30 * 60 * 1000;

export interface ProbeOptions {
  google: Pick<GoogleClient, 'accountFetch'>;
  /** One output line, no newline. */
  out: (line: string) => void;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  requestId?: () => string;
}

/** The process exit code of a probe: 0 only when the call is OPEN and the throwaway event is deleted. */
export function probeExitCode(result: ProbeResult): 0 | 1 {
  return result.open && result.cleaned ? 0 : 1;
}

export interface ProbeResult {
  /** True only when Google reports the call as OPEN after the change. */
  open: boolean;
  /** True when the throwaway event is deleted (or none was created). */
  cleaned: boolean;
}

/** A step that ended the probe; it was already printed. */
class StepFailed extends Error {}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export async function runProbe(options: ProbeOptions): Promise<ProbeResult> {
  const { google, out } = options;
  const now = options.now ?? ((): Date => new Date());
  const sleep = options.sleep ?? ((ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)));
  const requestId = options.requestId ?? randomUUID;

  /** One Google call: prints the step and status, and the error status when Google refused. */
  const call = async (step: string, api: GoogleApi, path: string, init: RequestInit = {}): Promise<{ status: number; body: Record<string, unknown> | null }> => {
    const result = await google.accountFetch(api, path, init);
    if (result.kind === 'not_connected') {
      out(`step=${step} not_connected`);
      throw new StepFailed();
    }
    const { response } = result;
    let body: Record<string, unknown> | null = null;
    try {
      body = record(await response.json());
    } catch {
      body = null;
    }
    const detail = response.ok ? '' : errorDetail(body);
    out(`step=${step} status=${response.status}${detail}`);
    if (!response.ok) throw new StepFailed();
    return { status: response.status, body };
  };

  let eventId: string | null = null;
  let open = false;
  let cleaned = true;
  try {
    const start = new Date(now().getTime() + START_OFFSET_MS);
    const created = await call('create_event', 'calendar', '/calendars/primary/events?conferenceDataVersion=1', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        summary: PROBE_TITLE,
        start: { dateTime: start.toISOString() },
        end: { dateTime: new Date(start.getTime() + LENGTH_MS).toISOString() },
        conferenceData: { createRequest: { requestId: requestId(), conferenceSolutionKey: { type: 'hangoutsMeet' } } },
      }),
    });
    const id = created.body?.id;
    if (typeof id !== 'string' || id === '') {
      out('step=create_event no_event_id');
      throw new StepFailed();
    }
    eventId = id;
    const eventPath = `/calendars/primary/events/${encodeURIComponent(id)}`;
    let event = created.body;
    for (let read = 0; read < PENDING_READS && conferenceStatus(event) === 'pending'; read += 1) {
      await sleep(PENDING_WAIT_MS);
      event = (await call('read_event', 'calendar', `${eventPath}?conferenceDataVersion=1`)).body;
    }
    const code = record(event?.conferenceData)?.conferenceId;
    if (typeof code !== 'string' || !MEETING_CODE.test(code)) {
      out('step=meeting_code invalid');
      throw new StepFailed();
    }
    out('step=meeting_code ok');
    const space = await call('get_space', 'meet', `/spaces/${code}`);
    const name = space.body?.name;
    if (typeof name !== 'string' || !/^spaces\/[\w-]+$/.test(name)) {
      out('step=get_space no_space_name');
      throw new StepFailed();
    }
    await call('set_open', 'meet', `/${name}?updateMask=config.accessType`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: { accessType: 'OPEN' } }),
    });
    const after = await call('read_space', 'meet', `/${name}`);
    const accessType = record(after.body?.config)?.accessType;
    out(`step=read_space accessType=${typeof accessType === 'string' && ACCESS_TYPES.has(accessType) ? accessType : 'unknown'}`);
    open = accessType === 'OPEN';
  } catch (error) {
    if (!(error instanceof StepFailed)) {
      out(`step=probe error=${error instanceof Error ? error.name : typeof error}`);
    }
  } finally {
    if (eventId !== null) {
      cleaned = false;
      try {
        await call('delete_event', 'calendar', `/calendars/primary/events/${encodeURIComponent(eventId)}`, { method: 'DELETE' });
        cleaned = true;
        out('step=delete_event ok');
      } catch (error) {
        // A refused step was printed by the step; anything else is printed by class only. The probe then exits 1.
        if (!(error instanceof StepFailed)) out(`step=delete_event error=${error instanceof Error ? error.name : typeof error}`);
      }
    }
  }
  return { open, cleaned };
}

function conferenceStatus(event: Record<string, unknown> | null): string | null {
  const status = record(record(record(event?.conferenceData)?.createRequest)?.status)?.statusCode;
  return typeof status === 'string' ? status : null;
}

/** Google's canonical error status names; anything else is not printed. */
const GOOGLE_STATUSES = new Set([
  'CANCELLED', 'UNKNOWN', 'INVALID_ARGUMENT', 'DEADLINE_EXCEEDED', 'NOT_FOUND', 'ALREADY_EXISTS', 'PERMISSION_DENIED',
  'UNAUTHENTICATED', 'RESOURCE_EXHAUSTED', 'FAILED_PRECONDITION', 'ABORTED', 'OUT_OF_RANGE', 'UNIMPLEMENTED',
  'INTERNAL', 'UNAVAILABLE', 'DATA_LOSS',
]);

/** Google's error status as ` google_status=X`; empty when the body has none. Never the message: it may carry a meeting code. */
function errorDetail(body: Record<string, unknown> | null): string {
  const error = record(body?.error);
  return typeof error?.status === 'string' && GOOGLE_STATUSES.has(error.status) ? ` google_status=${error.status}` : '';
}
