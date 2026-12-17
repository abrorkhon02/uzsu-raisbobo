/** The speech-to-text model of ElevenLabs Scribe. */
export const STT_MODEL = 'scribe_v1';

const STT_URL = 'https://api.elevenlabs.io/v1/speech-to-text';

/** Scribe's price: USD 0.20 per hour of audio, in micro-USD. */
const STT_MICRO_USD_PER_HOUR = 200_000;

/** How long one request to the API may take. */
const STT_TIMEOUT_MS = 60_000;

/** Longest voice message handled, in seconds; judged by `voiceSecondsBound`, not by Telegram's `duration` alone. */
export const MAX_VOICE_SECONDS = 300;

/**
 * Fewest bytes a second of any accepted recording takes (Opus voice runs far
 * above it). A file's size over this rate bounds its length even when the
 * sender-reported duration is short, zero or missing.
 */
export const MIN_VOICE_BYTES_PER_SECOND = 2000;

/**
 * The length of a recording to reserve and admit on, in whole seconds: the
 * larger of the sender-reported duration and what the file's size allows at
 * `MIN_VOICE_BYTES_PER_SECOND`. A missing or zero duration leaves the size bound.
 */
export function voiceSecondsBound(duration: number | undefined, bytes: number | undefined): number {
  const reported = duration !== undefined && Number.isFinite(duration) ? Math.max(0, Math.ceil(duration)) : 0;
  const sized = bytes === undefined ? 0 : Math.max(0, Math.ceil(bytes / MIN_VOICE_BYTES_PER_SECOND));
  return Math.max(reported, sized);
}

/** Largest voice file handled, in bytes. */
export const MAX_VOICE_BYTES = 10 * 1024 * 1024;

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
 * The call may have been billed though it gave no usable result: the request
 * timed out after the upload, or a 2xx answer could not be read.
 */
export class SttIndeterminate extends Error {}

/** A non-ok answer of the speech-to-text API. */
export class SttError extends Error {
  constructor(readonly status: number) {
    super(`speech-to-text failed with status ${status}`);
  }
}

/**
 * The transcription of a recording by ElevenLabs Scribe. The language is
 * detected by the API. One attempt only, so one reservation never pays for two
 * calls. Errors name the status only, never a body.
 */
export function elevenLabsTranscriber(apiKey: string, http: HttpFetch = (url, init) => fetch(url, init)): Transcriber {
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
        signal: AbortSignal.timeout(STT_TIMEOUT_MS),
        redirect: 'error',
      });
    } catch (error) {
      if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) throw new SttIndeterminate('speech-to-text timed out');
      throw error;
    }
    if (!response.ok) throw new SttError(response.status);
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
