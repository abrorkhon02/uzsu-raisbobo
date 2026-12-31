import type { Logger } from '../logger';

/** The speech-to-text model of ElevenLabs Scribe. Keyterm prompting needs v2 or v3; v1 ignores it. */
export const STT_MODEL = 'scribe_v3';

const STT_URL = 'https://api.elevenlabs.io/v1/speech-to-text';

/** Scribe v3's price: USD 0.20 per hour of audio, in micro-USD. */
const STT_MICRO_USD_PER_HOUR = 200_000;

/** The surcharge for keyterm prompting: USD 0.05 per hour of audio, in micro-USD, on top of the base price. */
const STT_KEYTERM_MICRO_USD_PER_HOUR = 50_000;

/** Most keyterms sent per request; above 100 the API bills a 20 s minimum per request. */
export const MAX_KEYTERMS = 100;
/** Longest keyterm the API accepts, in characters. */
const MAX_KEYTERM_CHARS = 50;
/** Most words in one keyterm the API accepts. */
const MAX_KEYTERM_WORDS = 5;
/** Characters the API rejects in a keyterm. */
const FORBIDDEN_KEYTERM_CHARS = /[<>{}[\]\\"]/u;

/** Product names and terms Scribe should spell right, ahead of the people's names. */
export const PRODUCT_KEYTERMS: readonly string[] = ['Rais', 'RaisBobo', 'UzSU', 'ORZU', 'Verify', 'Linear', 'Notion', 'Telegram', 'Superheroes', 'Staging', 'Hetzner'];

/**
 * Cleans a keyterm list for the API: runs of control characters become a
 * space and invisible format characters are removed, whitespace is trimmed and collapsed, terms the API rejects
 * (forbidden characters, no letter or digit, over 50 characters, over 5
 * words) are dropped, duplicates are dropped case-insensitively keeping the
 * first spelling, and the list is cut at `MAX_KEYTERMS`.
 */
export function sanitizeKeyterms(raw: readonly string[]): string[] {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const item of raw) {
    const term = item.replace(/\p{Cc}+/gu, ' ').replace(/\p{Cf}+/gu, '').trim().replace(/\s+/gu, ' ');
    if (term === '' || term.length > MAX_KEYTERM_CHARS || term.split(' ').length > MAX_KEYTERM_WORDS) continue;
    if (FORBIDDEN_KEYTERM_CHARS.test(term) || !/[\p{L}\p{N}]/u.test(term)) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(term);
    if (kept.length === MAX_KEYTERMS) break;
  }
  return kept;
}

/**
 * The keyterm list for a request: the product terms, then each full name, then
 * each distinctive word (3 letters or more) of a multi-word name, all passed
 * through `sanitizeKeyterms`.
 */
export function buildKeyterms(names: readonly string[], product: readonly string[] = PRODUCT_KEYTERMS): string[] {
  const words = names.flatMap((name) => {
    const parts = name.trim().split(/\s+/u);
    return parts.length > 1 ? parts.filter((part) => (part.match(/\p{L}/gu) ?? []).length >= 3) : [];
  });
  return sanitizeKeyterms([...product, ...names, ...words]);
}

/** How long one request to the API may take. */
const STT_TIMEOUT_MS = 60_000;

/** Longest voice message handled, in seconds, as Telegram declares it. */
export const MAX_VOICE_SECONDS = 300;

/**
 * The length to reserve for a recording, in whole seconds: Telegram's declared
 * duration, or the longest accepted length when it declares none. The caller
 * refuses a declared duration over `MAX_VOICE_SECONDS` first.
 */
export function voiceReservationSeconds(duration: number | undefined): number {
  const declared = duration !== undefined && Number.isFinite(duration) ? Math.ceil(duration) : 0;
  return declared > 0 ? declared : MAX_VOICE_SECONDS;
}

/** Largest voice file handled, in bytes; a 5-minute voice note is about 1.2 MB. */
export const MAX_VOICE_BYTES = 10 * 1024 * 1024;

/** Largest video file handled, in bytes: the Bot API download limit. */
export const MAX_VIDEO_BYTES = 20 * 1024 * 1024;

/** Voice messages one member may send a day. */
export const MEMBER_VOICE_PER_DAY = 10;

/**
 * Cost of `seconds` of audio in micro-USD, rounded up to the next whole
 * micro-USD: USD 0.20 an hour, USD 0.25 when keyterms are sent with it.
 */
export function sttCostMicroUsd(seconds: number, withKeyterms = false): number {
  const perHour = STT_MICRO_USD_PER_HOUR + (withKeyterms ? STT_KEYTERM_MICRO_USD_PER_HOUR : 0);
  return Math.ceil((Math.max(0, seconds) * perHour) / 3600);
}

/** The audio of a voice message and what the API needs to know of it. */
export interface Audio {
  bytes: Uint8Array;
  /** File name sent with the upload; the extension tells the API the container. */
  filename: string;
  mimeType: string;
}

/**
 * What the API returned for a recording. `seconds` is the audio length it reports, when it reports one.
 * `withKeyterms` and `keytermCount` describe the request that was read, so the price follows the call itself; a transcriber that sends no keyterms may omit them.
 */
export interface Transcript {
  text: string;
  seconds?: number;
  withKeyterms?: boolean;
  keytermCount?: number;
  /** For the log: who read it, in which language and how long the work took. */
  engine?: string;
  language?: string;
  workMs?: number;
}

/**
 * Turns audio into its transcript. Throws when the transcription failed; an
 * `SttIndeterminate` error means the audio may have been read and billed
 * anyway. Never logs the audio or the text.
 */
export type Transcriber = ((audio: Audio) => Promise<Transcript>) & {
  /** The number of keyterms the next request carries; used for the reservation before a call only, never for booking after it. */
  readonly keytermCount?: number;
  /** Costs nothing: no reservation is taken, nothing is booked and a spent budget does not stop it. */
  readonly free?: true;
  /** True when it is known before a call that nothing can be heard. */
  readonly down?: () => boolean;
  /** Who reads a recording this one cannot: another language, or a failure of this one. */
  readonly fallback?: Transcriber;
};

/** `primary`, with `fallback` (when there is one) for what it cannot read. */
export function withFallback(primary: Transcriber, fallback: Transcriber | undefined): Transcriber {
  return fallback === undefined ? primary : Object.defineProperty(primary, 'fallback', { value: fallback });
}

/** The `fetch` the transcriber calls; tests inject a fake so none reaches the network. */
export type HttpFetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * The call may have been billed though it gave no usable result: once the
 * upload started, any failure that is not a definite 4xx rejection (a timeout,
 * a connection failure, a 5xx, a 2xx answer that could not be read).
 */
export class SttIndeterminate extends Error {
  /** Whether the request that failed carried keyterms. */
  constructor(message: string, readonly keytermsSent = false) {
    super(message);
  }
}

/** The engine cannot hear at all just now: sending the recording again would not help. */
export class SttUnavailable extends Error {}

/** The engine read nothing because the recording is in none of its languages. */
export class SttOtherLanguage extends Error {
  constructor() {
    super('the recording is in another language');
  }
}

/** The engine did not read the recording because it is longer than the `maxSeconds` it is given. */
export class SttTooLong extends Error {
  constructor() {
    super('the recording is too long');
  }
}

/** The engine did not get to the recording in time: its queue is full or the work ran over its limit. */
export class SttOverloaded extends Error {}

/** The engine was stopped while the recording was waiting or being read: it was not tried, not failed. */
export class SttStopped extends Error {}

/** Whether a failure means voice is not available: the engine is gone, or the API refuses the key or its credits. */
export function isSttOutage(error: unknown): boolean {
  return error instanceof SttUnavailable || (error instanceof SttError && (error.status === 401 || error.status === 402 || error.status === 429));
}

/**
 * Calls `tell` at every failure that means voice is not available or the engine could not keep up. The one who is told
 * keeps count of how often to say so.
 */
export function reportingOutages(inner: Transcriber, tell: () => void): Transcriber {
  const transcribe = async (audio: Audio): Promise<Transcript> => {
    try {
      return await inner(audio);
    } catch (error) {
      if (isSttOutage(error) || error instanceof SttOverloaded) tell();
      throw error;
    }
  };
  return Object.defineProperties(transcribe, {
    keytermCount: { get: () => inner.keytermCount },
    free: { get: () => inner.free },
    down: {
      get: () => () => {
        const down = inner.down?.() === true;
        if (down) tell();
        return down;
      },
    },
  });
}

/** A definite 4xx rejection by the speech-to-text API: nothing was billed. */
export class SttError extends Error {
  constructor(readonly status: number, readonly keytermsSent = false) {
    super(`speech-to-text failed with status ${status}`);
  }
}

/** Options of `elevenLabsTranscriber`. */
export interface TranscriberOptions {
  http?: HttpFetch;
  timeoutMs?: number;
  /** Sanitized once at construction; sent as given otherwise, fixed unless the API rejects them. */
  keyterms?: readonly string[];
  /** Receives the `stt_keyterms_rejected` warning. */
  logger?: Logger;
}

/**
 * The transcription of a recording by ElevenLabs Scribe. The language is
 * detected by the API. A request is never retried, so one reservation never
 * pays for two calls, with one exception: when a request carrying keyterms is
 * rejected with a 400 or 422 (never billed), it is repeated once without them,
 * and when that succeeds no later request sends any (when it fails too, the
 * keyterms stay). Each result and each error says whether the request it
 * describes carried keyterms. `keytermCount` reports what the next request carries.
 * Errors name the status only, never a body. A 4xx is a `SttError`; every
 * other failure after the request started is `SttIndeterminate`.
 */
export function elevenLabsTranscriber(apiKey: string, options: TranscriberOptions = {}): Transcriber {
  const http = options.http ?? ((url, init) => fetch(url, init));
  const timeoutMs = options.timeoutMs ?? STT_TIMEOUT_MS;
  let keyterms = sanitizeKeyterms(options.keyterms ?? []);
  const send = async (audio: Audio, terms: readonly string[]): Promise<Transcript> => {
    const sent = terms.length > 0;
    const form = new FormData();
    form.append('model_id', STT_MODEL);
    for (const term of terms) form.append('keyterms', term);
    form.append('file', new Blob([new Uint8Array(audio.bytes)], { type: audio.mimeType }), audio.filename);
    let response: Response;
    try {
      response = await http(STT_URL, {
        method: 'POST',
        headers: { 'xi-api-key': apiKey },
        body: form,
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
    } catch (error) {
      if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) throw new SttIndeterminate('speech-to-text timed out', sent);
      throw new SttIndeterminate('speech-to-text request failed after the upload started', sent);
    }
    if (!response.ok) {
      if (response.status >= 400 && response.status < 500) throw new SttError(response.status, sent);
      throw new SttIndeterminate(`speech-to-text failed with status ${response.status}`, sent);
    }
    let body: { text?: unknown; audio_duration_secs?: unknown };
    try {
      body = (await response.json()) as typeof body;
    } catch {
      throw new SttIndeterminate('speech-to-text answer was not readable', sent);
    }
    if (typeof body?.text !== 'string') throw new SttIndeterminate('speech-to-text returned no text', sent);
    const seconds = typeof body.audio_duration_secs === 'number' && Number.isFinite(body.audio_duration_secs) && body.audio_duration_secs > 0 ? body.audio_duration_secs : undefined;
    return { text: body.text.trim(), withKeyterms: sent, keytermCount: terms.length, ...(seconds === undefined ? {} : { seconds }) };
  };
  const transcribe = async (audio: Audio): Promise<Transcript> => {
    if (keyterms.length === 0) return send(audio, []);
    try {
      return await send(audio, keyterms);
    } catch (error) {
      if (!(error instanceof SttError) || (error.status !== 400 && error.status !== 422)) throw error;
      // The 400 may come from the audio itself: the keyterms are dropped only once the request without them succeeds.
      const heard = await send(audio, []);
      // A concurrent call may have cleared the list already: only the call that clears a non-empty list logs.
      if (keyterms.length > 0) {
        options.logger?.warn({ event: 'stt_keyterms_rejected', status: error.status, keyterms: keyterms.length }, 'speech-to-text rejected the keyterms, sending none from now on');
        keyterms = [];
      }
      return heard;
    }
  };
  return Object.defineProperty(transcribe, 'keytermCount', { get: () => keyterms.length, enumerable: true });
}
