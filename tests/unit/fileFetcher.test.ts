import { afterEach, describe, expect, it, vi } from 'vitest';
import { DownloadTooLarge, telegramFetcher } from '../../src/bot/attachments';

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(response: Response) {
  const stub = vi.fn(() => Promise.resolve(response));
  vi.stubGlobal('fetch', stub);
  return stub;
}

describe('telegramFetcher', () => {
  it('requests the Telegram file server with redirects refused and returns the bytes', async () => {
    const stub = stubFetch(new Response(new Uint8Array([1, 2, 3])));
    const bytes = await telegramFetcher('TOKEN')('photos/a.jpg', 100);
    expect([...bytes]).toEqual([1, 2, 3]);
    expect(stub).toHaveBeenCalledWith('https://api.telegram.org/file/botTOKEN/photos/a.jpg', expect.objectContaining({ redirect: 'error' }));
  });

  it('aborts a stream once the bytes pass the limit, without reading the rest', async () => {
    let pulled = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(1000));
      },
      cancel() {
        cancelled = true;
      },
    });
    stubFetch(new Response(body));
    await expect(telegramFetcher('T')('x', 3500)).rejects.toBeInstanceOf(DownloadTooLarge);
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(10);
  });

  it('refuses a declared length over the limit before reading the body', async () => {
    stubFetch(new Response(new Uint8Array(10), { headers: { 'content-length': '5000' } }));
    await expect(telegramFetcher('T')('x', 100)).rejects.toBeInstanceOf(DownloadTooLarge);
  });

  it('fails on a non-ok status', async () => {
    stubFetch(new Response('gone', { status: 404 }));
    await expect(telegramFetcher('T')('x', 100)).rejects.toThrow('status 404');
  });
});
