import { describe, expect, it, vi } from 'vitest';
import { buildKeyterms, elevenLabsTranscriber, sttCostMicroUsd, STT_MODEL, SttError, SttIndeterminate, voiceReservationSeconds, type HttpFetch } from '../../src/model/transcribe';

const audio = { bytes: new Uint8Array([1, 2, 3]), filename: 'voice.ogg', mimeType: 'audio/ogg' };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('elevenLabsTranscriber', () => {
  it('posts the recording as multipart with the key header, the model and no language, and returns the trimmed text', async () => {
    const http = vi.fn<HttpFetch>(() => Promise.resolve(json({ text: ' salom dunyo ', language_code: 'uzb' })));
    const heard = await elevenLabsTranscriber('sk_test_key_value_000000', http)(audio);
    expect(heard).toEqual({ text: 'salom dunyo' });
    const [url, init] = http.mock.calls[0]!;
    expect(url).toBe('https://api.elevenlabs.io/v1/speech-to-text');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'xi-api-key': 'sk_test_key_value_000000' });
    expect(init.redirect).toBe('error');
    const form = init.body as FormData;
    expect(form.get('model_id')).toBe(STT_MODEL);
    expect(form.has('language_code')).toBe(false);
    const file = form.get('file') as File;
    expect(file.name).toBe('voice.ogg');
    expect(file.type).toBe('audio/ogg');
    expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([1, 2, 3]);
  });

  it('sends model scribe_v3 and one keyterms field per term, in order', async () => {
    const http = vi.fn<HttpFetch>(() => Promise.resolve(json({ text: 'x' })));
    await elevenLabsTranscriber('k'.repeat(20), http, undefined, ['RaisBobo', 'UzSU', 'ORZU', 'Oyatullo'])(audio);
    const form = http.mock.calls[0]![1].body as FormData;
    expect(form.get('model_id')).toBe('scribe_v3');
    expect(form.getAll('keyterms')).toEqual(['RaisBobo', 'UzSU', 'ORZU', 'Oyatullo']);
  });

  it('sends no keyterms field when the list is empty', async () => {
    const http = vi.fn<HttpFetch>(() => Promise.resolve(json({ text: 'x' })));
    await elevenLabsTranscriber('k'.repeat(20), http)(audio);
    expect((http.mock.calls[0]![1].body as FormData).has('keyterms')).toBe(false);
  });

  it('makes one attempt only: a server error is indeterminate and is not retried', async () => {
    const down = vi.fn<HttpFetch>(() => Promise.resolve(json({}, 503)));
    const error = (await elevenLabsTranscriber('k'.repeat(20), down)(audio).catch((e: unknown) => e)) as Error;
    expect(error).toBeInstanceOf(SttIndeterminate);
    expect(error.message).toBe('speech-to-text failed with status 503');
    expect(down).toHaveBeenCalledTimes(1);
  });

  it('reports the audio length when the API gives one', async () => {
    const http = vi.fn<HttpFetch>(() => Promise.resolve(json({ text: 'hi', audio_duration_secs: 12.5 })));
    expect(await elevenLabsTranscriber('k'.repeat(20), http)(audio)).toEqual({ text: 'hi', seconds: 12.5 });
  });

  it('calls a real signal timeout indeterminate: the request is aborted by its signal and made once', async () => {
    let signal: AbortSignal | undefined;
    const http = vi.fn<HttpFetch>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          signal = init.signal as AbortSignal;
          signal.addEventListener('abort', () => reject(signal!.reason as Error));
        }),
    );
    const error = await elevenLabsTranscriber('k'.repeat(20), http, 20)(audio).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SttIndeterminate);
    expect(signal?.aborted).toBe(true);
    expect((signal?.reason as Error).name).toBe('TimeoutError');
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('calls a 2xx answer that cannot be read indeterminate', async () => {
    const http = vi.fn<HttpFetch>(() => Promise.resolve(new Response('<html>', { status: 200 })));
    const error = await elevenLabsTranscriber('k'.repeat(20), http)(audio).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SttIndeterminate);
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('calls a connection failure after the upload started indeterminate', async () => {
    const http = vi.fn<HttpFetch>(() => Promise.reject(new TypeError('fetch failed')));
    const error = await elevenLabsTranscriber('k'.repeat(20), http)(audio).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SttIndeterminate);
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('does not retry a client error, and the error carries the status only', async () => {
    const http = vi.fn<HttpFetch>(() => Promise.resolve(json({ detail: 'secret detail' }, 401)));
    const error = (await elevenLabsTranscriber('k'.repeat(20), http)(audio).catch((e: unknown) => e)) as Error;
    expect(http).toHaveBeenCalledTimes(1);
    expect(error).toBeInstanceOf(SttError);
    expect(error).not.toBeInstanceOf(SttIndeterminate);
    expect(error.message).toBe('speech-to-text failed with status 401');
  });

  it('fails on an answer without text', async () => {
    const http = vi.fn<HttpFetch>(() => Promise.resolve(json({ words: [] })));
    await expect(elevenLabsTranscriber('k'.repeat(20), http)(audio)).rejects.toThrow('no text');
  });
});

describe('sttCostMicroUsd', () => {
  it('prices an hour at USD 0.20 and rounds up to a whole micro-USD', () => {
    expect(sttCostMicroUsd(3600)).toBe(200_000);
    expect(sttCostMicroUsd(1)).toBe(56);
    expect(sttCostMicroUsd(0)).toBe(0);
  });

  it('prices an hour at USD 0.25 when keyterms are sent', () => {
    expect(sttCostMicroUsd(3600, true)).toBe(250_000);
    expect(sttCostMicroUsd(3600, false)).toBe(200_000);
  });
});

describe('buildKeyterms', () => {
  it('lists the product terms first, then full names, then each word of a multi-word name', () => {
    const terms = buildKeyterms(['Oyatullo Karimov', 'Amina'], ['UzSU', 'ORZU']);
    expect(terms).toEqual(['UzSU', 'ORZU', 'Oyatullo Karimov', 'Amina', 'Oyatullo', 'Karimov']);
  });

  it('drops terms over 50 characters, over 5 words and with forbidden characters', () => {
    const names = ['A'.repeat(51), 'one two three four five six', 'one two three four five', 'Bad<Name', 'Br{ace', 'Sq[uare', 'Back\\slash', 'Fine Name'];
    expect(buildKeyterms(names, [])).toEqual(['one two three four five', 'Fine Name', 'one', 'two', 'three', 'four', 'five', 'six', 'Fine', 'Name']);
  });

  it('dedupes case-insensitively and keeps the first spelling', () => {
    expect(buildKeyterms(['uzsu', 'Ali Karim', 'ali karim'], ['UzSU'])).toEqual(['UzSU', 'Ali Karim', 'Ali', 'Karim']);
  });

  it('caps the list at 100 terms, product terms first', () => {
    const names = Array.from({ length: 150 }, (_, index) => `Name${index}`);
    const terms = buildKeyterms(names, ['UzSU']);
    expect(terms).toHaveLength(100);
    expect(terms[0]).toBe('UzSU');
    expect(terms[99]).toBe('Name98');
  });
});

describe('voiceReservationSeconds', () => {
  it('reserves the declared duration, and the longest length when none is declared', () => {
    expect(voiceReservationSeconds(10)).toBe(10);
    expect(voiceReservationSeconds(9.2)).toBe(10);
    expect(voiceReservationSeconds(0)).toBe(300);
    expect(voiceReservationSeconds(undefined)).toBe(300);
    expect(voiceReservationSeconds(Number.NaN)).toBe(300);
  });
});
