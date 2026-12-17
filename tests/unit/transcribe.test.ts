import { describe, expect, it, vi } from 'vitest';
import { elevenLabsTranscriber, sttCostMicroUsd, STT_MODEL, type HttpFetch } from '../../src/model/transcribe';

const audio = { bytes: new Uint8Array([1, 2, 3]), filename: 'voice.ogg', mimeType: 'audio/ogg' };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('elevenLabsTranscriber', () => {
  it('posts the recording as multipart with the key header, the model and no language, and returns the trimmed text', async () => {
    const http = vi.fn<HttpFetch>(() => Promise.resolve(json({ text: ' salom dunyo ', language_code: 'uzb' })));
    const text = await elevenLabsTranscriber('sk_test_key_value_000000', http)(audio);
    expect(text).toBe('salom dunyo');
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

  it('tries once more after a server error and then gives up', async () => {
    const http = vi.fn<HttpFetch>().mockResolvedValueOnce(json({}, 503)).mockResolvedValueOnce(json({ text: 'ok' }));
    expect(await elevenLabsTranscriber('k'.repeat(20), http)(audio)).toBe('ok');
    expect(http).toHaveBeenCalledTimes(2);

    const down = vi.fn<HttpFetch>(() => Promise.resolve(json({}, 500)));
    await expect(elevenLabsTranscriber('k'.repeat(20), down)(audio)).rejects.toThrow('status 500');
    expect(down).toHaveBeenCalledTimes(2);
  });

  it('does not retry a client error, and the error carries the status only', async () => {
    const http = vi.fn<HttpFetch>(() => Promise.resolve(json({ detail: 'secret detail' }, 401)));
    const error = (await elevenLabsTranscriber('k'.repeat(20), http)(audio).catch((e: unknown) => e)) as Error;
    expect(http).toHaveBeenCalledTimes(1);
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
});
