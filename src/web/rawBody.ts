import type { Readable } from 'node:stream';

/** Bytes enough to recognise an image or a recording. */
export const HEAD_BYTES = 12;

/**
 * Reads exactly `length` bytes into one buffer, so no second copy is made. Null when the body breaks off or the signal
 * aborts; what `refuse` says, unless null, as soon as the first HEAD_BYTES are there (a shorter body is never judged).
 * Node's HTTP parser never hands over more than the declared length. The stream itself is left open: destroying it
 * would close the connection before the answer. Every listener goes at the end, since each keeps the buffer in memory
 * while the rest of a refused body is still arriving.
 */
export function readBody<R>(body: Readable, length: number, refuse: (head: Buffer) => R | null, signal?: AbortSignal): Promise<Buffer | R | null> {
  return new Promise((resolve) => {
    if (body.destroyed) return resolve(null);
    const bytes = Buffer.allocUnsafeSlow(length);
    let size = 0;
    const settle = (result: Buffer | R | null): void => {
      body.off('data', take);
      body.off('end', ended);
      body.off('error', broken);
      body.off('close', broken);
      signal?.removeEventListener('abort', broken);
      resolve(result);
    };
    const ended = (): void => settle(size === length ? bytes : null);
    const broken = (): void => settle(null);
    const take = (chunk: Buffer): void => {
      const before = size;
      size += chunk.length;
      chunk.copy(bytes, before);
      if (before >= HEAD_BYTES || size < HEAD_BYTES) return;
      const refusal = refuse(bytes.subarray(0, HEAD_BYTES));
      if (refusal !== null) settle(refusal);
    };
    body.on('data', take);
    body.on('end', ended);
    body.on('error', broken);
    body.on('close', broken);
    signal?.addEventListener('abort', broken);
  });
}
