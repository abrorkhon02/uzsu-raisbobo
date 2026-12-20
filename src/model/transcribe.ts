/** The speech-to-text model of ElevenLabs Scribe. */
export const STT_MODEL = 'scribe_v1';

const STT_URL = 'https://api.elevenlabs.io/v1/speech-to-text';

/** Scribe's price: USD 0.20 per hour of audio, in micro-USD. */
const STT_MICRO_USD_PER_HOUR = 200_000;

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

/** Cost of `seconds` of audio in micro-USD, rounded up to the next whole micro-USD. */
export function sttCostMicroUsd(seconds: number): number {
  return Math.ceil((Math.max(0, seconds) * STT_MICRO_USD_PER_HOUR) / 3600);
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
export type Transcriber = (audio: Audio) => Promise<Transcript>;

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
 * calls. Errors name the status only, never a body. A 4xx is a `SttError`;
 * every other failure after the request started is `SttIndeterminate`.
 */
export function elevenLabsTranscriber(apiKey: string, http: HttpFetch = (url, init) => fetch(url, init), timeoutMs: number = STT_TIMEOUT_MS): Transcriber {
  return async (audio) => {
    const form = new FormData();
    form.append('model_id', STT_MODEL);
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
}
