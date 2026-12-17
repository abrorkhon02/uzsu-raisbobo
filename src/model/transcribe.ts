/** The speech-to-text model of ElevenLabs Scribe. */
export const STT_MODEL = 'scribe_v1';

const STT_URL = 'https://api.elevenlabs.io/v1/speech-to-text';

/** Scribe's price: USD 0.20 per hour of audio, in micro-USD. */
const STT_MICRO_USD_PER_HOUR = 200_000;

/** How long one request to the API may take. */
const STT_TIMEOUT_MS = 60_000;

/** Longest voice message handled, in seconds (Telegram's own `duration`). */
export const MAX_VOICE_SECONDS = 300;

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

/** Turns audio into its transcript; throws when the transcription failed. Never logs the audio or the text. */
export type Transcriber = (audio: Audio) => Promise<string>;

/** The `fetch` the transcriber calls; tests inject a fake so none reaches the network. */
export type HttpFetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * The transcription of a recording by ElevenLabs Scribe. The language is
 * detected by the API. A server error (5xx) is tried once more; anything else
 * fails at once. Errors name the status only, never a body.
 */
export function elevenLabsTranscriber(apiKey: string, http: HttpFetch = (url, init) => fetch(url, init)): Transcriber {
  const once = async (audio: Audio): Promise<string> => {
    const form = new FormData();
    form.append('model_id', STT_MODEL);
    form.append('file', new Blob([new Uint8Array(audio.bytes)], { type: audio.mimeType }), audio.filename);
    const response = await http(STT_URL, {
      method: 'POST',
      headers: { 'xi-api-key': apiKey },
      body: form,
      signal: AbortSignal.timeout(STT_TIMEOUT_MS),
      redirect: 'error',
    });
    if (!response.ok) throw new SttError(response.status);
    const body = (await response.json()) as { text?: unknown };
    if (typeof body.text !== 'string') throw new Error('speech-to-text returned no text');
    return body.text.trim();
  };
  return async (audio) => {
    try {
      return await once(audio);
    } catch (error) {
      if (error instanceof SttError && error.status >= 500) return once(audio);
      throw error;
    }
  };
}

/** A non-ok answer of the speech-to-text API. */
class SttError extends Error {
  constructor(readonly status: number) {
    super(`speech-to-text failed with status ${status}`);
  }
}
