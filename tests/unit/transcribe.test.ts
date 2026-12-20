import { describe, expect, it, vi } from 'vitest';
import type { Logger } from '../../src/logger';
import { buildKeyterms, MAX_KEYTERMS, PRODUCT_KEYTERMS, elevenLabsTranscriber, sttCostMicroUsd, STT_MODEL, SttError, SttIndeterminate, voiceReservationSeconds, type HttpFetch } from '../../src/model/transcribe';

const audio = { bytes: new Uint8Array([1, 2, 3]), filename: 'voice.ogg', mimeType: 'audio/ogg' };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('elevenLabsTranscriber', () => {
  it('posts the recording as multipart with the key header, the model and no language, and returns the trimmed text', async () => {
    const http = vi.fn<HttpFetch>(() => Promise.resolve(json({ text: ' salom dunyo ', language_code: 'uzb' })));
    const heard = await elevenLabsTranscriber('sk_test_key_value_000000', { http })(audio);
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
    await elevenLabsTranscriber('k'.repeat(20), { http, keyterms: ['RaisBobo', 'UzSU', 'ORZU', 'Oyatullo'] })(audio);
    const form = http.mock.calls[0]![1].body as FormData;
    expect(form.get('model_id')).toBe('scribe_v3');
    expect(form.getAll('keyterms')).toEqual(['RaisBobo', 'UzSU', 'ORZU', 'Oyatullo']);
  });

  it('sends no keyterms field when the list is empty', async () => {
    const http = vi.fn<HttpFetch>(() => Promise.resolve(json({ text: 'x' })));
    await elevenLabsTranscriber('k'.repeat(20), { http: http })(audio);
    expect((http.mock.calls[0]![1].body as FormData).has('keyterms')).toBe(false);
  });

  it('makes one attempt only: a server error is indeterminate and is not retried', async () => {
    const down = vi.fn<HttpFetch>(() => Promise.resolve(json({}, 503)));
    const error = (await elevenLabsTranscriber('k'.repeat(20), { http: down })(audio).catch((e: unknown) => e)) as Error;
    expect(error).toBeInstanceOf(SttIndeterminate);
    expect(error.message).toBe('speech-to-text failed with status 503');
    expect(down).toHaveBeenCalledTimes(1);
  });

  it('reports the audio length when the API gives one', async () => {
    const http = vi.fn<HttpFetch>(() => Promise.resolve(json({ text: 'hi', audio_duration_secs: 12.5 })));
    expect(await elevenLabsTranscriber('k'.repeat(20), { http: http })(audio)).toEqual({ text: 'hi', seconds: 12.5 });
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
    const error = await elevenLabsTranscriber('k'.repeat(20), { http, timeoutMs: 20 })(audio).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SttIndeterminate);
    expect(signal?.aborted).toBe(true);
    expect((signal?.reason as Error).name).toBe('TimeoutError');
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('calls a 2xx answer that cannot be read indeterminate', async () => {
    const http = vi.fn<HttpFetch>(() => Promise.resolve(new Response('<html>', { status: 200 })));
    const error = await elevenLabsTranscriber('k'.repeat(20), { http: http })(audio).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SttIndeterminate);
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('calls a connection failure after the upload started indeterminate', async () => {
    const http = vi.fn<HttpFetch>(() => Promise.reject(new TypeError('fetch failed')));
    const error = await elevenLabsTranscriber('k'.repeat(20), { http: http })(audio).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SttIndeterminate);
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('does not retry a client error, and the error carries the status only', async () => {
    const http = vi.fn<HttpFetch>(() => Promise.resolve(json({ detail: 'secret detail' }, 401)));
    const error = (await elevenLabsTranscriber('k'.repeat(20), { http: http })(audio).catch((e: unknown) => e)) as Error;
    expect(http).toHaveBeenCalledTimes(1);
    expect(error).toBeInstanceOf(SttError);
    expect(error).not.toBeInstanceOf(SttIndeterminate);
    expect(error.message).toBe('speech-to-text failed with status 401');
  });

  it('fails on an answer without text', async () => {
    const http = vi.fn<HttpFetch>(() => Promise.resolve(json({ words: [] })));
    await expect(elevenLabsTranscriber('k'.repeat(20), { http: http })(audio)).rejects.toThrow('no text');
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

describe('keyterm sanitizing, through buildKeyterms and the transcriber', () => {
  const sent = async (terms: string[]): Promise<string[]> => {
    const http = vi.fn<HttpFetch>(() => Promise.resolve(json({ text: 'x' })));
    const transcribe = elevenLabsTranscriber('k'.repeat(20), { http, keyterms: terms });
    await transcribe(audio);
    expect(transcribe.keytermCount).toBe((http.mock.calls[0]![1].body as FormData).getAll('keyterms').length);
    return (http.mock.calls[0]![1].body as FormData).getAll('keyterms') as string[];
  };

  it('drops control and zero-width characters from a term', async () => {
    expect(await sent(['Ali\u200Bsher', 'Bek\u0007tosh', 'Do\u202Ent'])).toEqual(['Alisher', 'Bektosh', 'Dont']);
  });

  it('drops punctuation-only, whitespace-only and quote-carrying terms', async () => {
    expect(await sent(['?!', '  ', '\u200B', 'say "hi"', "O'Neil"])).toEqual(["O'Neil"]);
  });

  it('drops terms with a closing bracket', async () => {
    expect(await sent(['a]b', 'a>b', 'a}b', 'Good'])).toEqual(['Good']);
  });

  it('keeps a term of exactly 50 characters and drops one of 51', async () => {
    expect(await sent(['B'.repeat(50), 'C'.repeat(51)])).toEqual(['B'.repeat(50)]);
  });

  it('does not split a 2-letter word out of a multi-word name', () => {
    expect(buildKeyterms(['Li Wei Chen'], [])).toEqual(['Li Wei Chen', 'Wei', 'Chen']);
  });

  it('lists the default product terms first', () => {
    expect(buildKeyterms(['Amina'])).toEqual([...PRODUCT_KEYTERMS, 'Amina']);
  });

  it('cuts the list sent at MAX_KEYTERMS', async () => {
    const terms = await sent(Array.from({ length: MAX_KEYTERMS + 20 }, (_, i) => `Term${i}`));
    expect(terms).toHaveLength(MAX_KEYTERMS);
  });
});

describe('keyterms rejected by the API', () => {
  const secretTerm = 'Zxqvwland';

  it('retries once without keyterms after a 422, sends none afterwards and reports a count of 0', async () => {
    const warnings: unknown[] = [];
    const logger = { warn: (o: unknown) => warnings.push(o) } as unknown as Logger;
    const http = vi.fn<HttpFetch>((_url, init) => {
      const form = init.body as FormData;
      return Promise.resolve(form.has('keyterms') ? json({ detail: 'bad' }, 422) : json({ text: 'ok' }));
    });
    const transcribe = elevenLabsTranscriber('k'.repeat(20), { http, keyterms: [secretTerm, 'Other'], logger });
    expect(transcribe.keytermCount).toBe(2);
    expect(await transcribe(audio)).toEqual({ text: 'ok' });
    expect(http).toHaveBeenCalledTimes(2);
    expect((http.mock.calls[0]![1].body as FormData).getAll('keyterms')).toEqual([secretTerm, 'Other']);
    expect((http.mock.calls[1]![1].body as FormData).has('keyterms')).toBe(false);
    expect(transcribe.keytermCount).toBe(0);
    await transcribe(audio);
    expect(http).toHaveBeenCalledTimes(3);
    expect((http.mock.calls[2]![1].body as FormData).has('keyterms')).toBe(false);
    expect(warnings).toEqual([{ event: 'stt_keyterms_rejected', status: 422, keyterms: 2 }]);
    expect(JSON.stringify(warnings)).not.toContain(secretTerm);
  });

  it('keeps the keyterms when the retry without them is rejected too, as for a corrupt file', async () => {
    const warnings: unknown[] = [];
    const logger = { warn: (o: unknown) => warnings.push(o) } as unknown as Logger;
    let broken = true;
    const http = vi.fn<HttpFetch>((_url, init) => {
      const form = init.body as FormData;
      return Promise.resolve(broken || form.has('keyterms') ? json({ detail: 'bad' }, 400) : json({ text: 'ok' }));
    });
    const transcribe = elevenLabsTranscriber('k'.repeat(20), { http, keyterms: ['Amina', 'Other'], logger });
    await expect(transcribe(audio)).rejects.toBeInstanceOf(SttError);
    expect(http).toHaveBeenCalledTimes(2);
    expect(transcribe.keytermCount).toBe(2);
    expect(warnings).toEqual([]);
    broken = false;
    await transcribe(audio).catch(() => undefined);
    expect(http).toHaveBeenCalledTimes(4);
    expect((http.mock.calls[2]![1].body as FormData).getAll('keyterms')).toEqual(['Amina', 'Other']);
  });

  it('does not retry a 401 or a 5xx', async () => {
    for (const status of [401, 503]) {
      const http = vi.fn<HttpFetch>(() => Promise.resolve(json({}, status)));
      await elevenLabsTranscriber('k'.repeat(20), { http, keyterms: ['Amina'] })(audio).catch(() => undefined);
      expect(http).toHaveBeenCalledTimes(1);
    }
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
