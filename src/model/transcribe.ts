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
const FORBIDDEN_KEYTERM_CHARS = /[<>{}[\]\\]/u;

/** Product names and terms Scribe should spell right, ahead of the people's names. */
export const PRODUCT_KEYTERMS: readonly string[] = ['Rais', 'RaisBobo', 'UzSU', 'ORZU', 'Verify', 'Linear', 'Notion', 'Telegram', 'Superheroes', 'Staging', 'Hetzner'];

/**
 * The keyterm list for a request: the product terms, then each full name, then
 * each distinctive word (3 letters or more) of a multi-word name. Whitespace
 * is collapsed; terms the API rejects (over 50 characters, over 5 words,
 * forbidden characters) are dropped; duplicates are dropped case-insensitively;
 * the list is cut at `MAX_KEYTERMS`.
 */
export function buildKeyterms(names: readonly string[], product: readonly string[] = PRODUCT_KEYTERMS): string[] {
  const words = names.flatMap((name) => {
    const parts = name.trim().split(/\s+/u);
    return parts.length > 1 ? parts.filter((part) => part.length >= 3) : [];
  });
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const raw of [...product, ...names, ...words]) {
    const term = raw.trim().replace(/\s+/gu, ' ');
    if (term === '' || term.length > MAX_KEYTERM_CHARS || term.split(' ').length > MAX_KEYTERM_WORDS || FORBIDDEN_KEYTERM_CHARS.test(term)) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(term);
    if (kept.length === MAX_KEYTERMS) break;
  }
  return kept;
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
export const MAX_VOICE_BYTES = 5 * 1024 * 1024;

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

/** What the API returned for a recording. `seconds` is the audio length it reports, when it reports one. */
export interface Transcript {
  text: string;
  seconds?: number;
}

/**
 * Turns audio into its transcript. Throws when the transcription failed; an
 * `SttIndeterminate` error means the audio may have been read and billed
 * anyway. Never logs the audio or the text.
 */
export type Transcriber = ((audio: Audio) => Promise<Transcript>) & {
  /** How many keyterms every request carries; they raise the price, so the cost accounting reads it. */
  readonly keytermCount?: number;
};

/** The `fetch` the transcriber calls; tests inject a fake so none reaches the network. */
export type HttpFetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * The call may have been billed though it gave no usable result: once the
 * upload started, any failure that is not a definite 4xx rejection (a timeout,
 * a connection failure, a 5xx, a 2xx answer that could not be read).
 */
export class SttIndeterminate extends Error {}

/** A definite 4xx rejection by the speech-to-text API: nothing was billed. */
export class SttError extends Error {
  constructor(readonly status: number) {
    super(`speech-to-text failed with status ${status}`);
  }
}

/**
 * The transcription of a recording by ElevenLabs Scribe. The language is
 * detected by the API. One attempt only, so one reservation never pays for two
 * calls. `keyterms` are sent as given (use `buildKeyterms`), fixed for the
 * transcriber's life. Errors name the status only, never a body. A 4xx is a `SttError`;
 * every other failure after the request started is `SttIndeterminate`.
 */
export function elevenLabsTranscriber(
  apiKey: string,
  http: HttpFetch = (url, init) => fetch(url, init),
  timeoutMs: number = STT_TIMEOUT_MS,
  keyterms: readonly string[] = [],
): Transcriber {
  const transcribe = async (audio: Audio): Promise<Transcript> => {
    const form = new FormData();
    form.append('model_id', STT_MODEL);
    for (const term of keyterms) form.append('keyterms', term);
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
      if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) throw new SttIndeterminate('speech-to-text timed out');
      throw new SttIndeterminate('speech-to-text request failed after the upload started');
    }
    if (!response.ok) {
      if (response.status >= 400 && response.status < 500) throw new SttError(response.status);
      throw new SttIndeterminate(`speech-to-text failed with status ${response.status}`);
    }
    let body: { text?: unknown; audio_duration_secs?: unknown };
    try {
      body = (await response.json()) as typeof body;
    } catch {
      throw new SttIndeterminate('speech-to-text answer was not readable');
    }
    if (typeof body?.text !== 'string') throw new SttIndeterminate('speech-to-text returned no text');
    const seconds = typeof body.audio_duration_secs === 'number' && Number.isFinite(body.audio_duration_secs) && body.audio_duration_secs > 0 ? body.audio_duration_secs : undefined;
    return { text: body.text.trim(), ...(seconds === undefined ? {} : { seconds }) };
  };
  return Object.assign(transcribe, { keytermCount: keyterms.length });
}
