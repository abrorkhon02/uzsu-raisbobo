/**
 * An MP4 whose index (`moov`) stands behind its data cannot be read through a pipe. This moves the index to the front
 * in memory and shifts the offsets it holds, so ffmpeg needs no file. Anything else, and anything malformed, is
 * returned as it is.
 */
export function faststart(input: Uint8Array): Uint8Array {
  const source = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (source.length < 8 || source.toString('latin1', 4, 8) !== 'ftyp') return input;
  const boxes: { type: string; start: number; end: number }[] = [];
  for (let at = 0; at + 8 <= source.length; ) {
    let size = source.readUInt32BE(at);
    if (size === 1 && at + 16 <= source.length) size = Number(source.readBigUInt64BE(at + 8));
    else if (size === 0) size = source.length - at;
    if (size < 8 || at + size > source.length) return input;
    boxes.push({ type: source.toString('latin1', at + 4, at + 8), start: at, end: at + size });
    at += size;
  }
  const moov = boxes.find((box) => box.type === 'moov');
  const mdat = boxes.find((box) => box.type === 'mdat');
  if (moov === undefined || mdat === undefined || moov.start < mdat.start) return input;
  const index = Buffer.from(source.subarray(moov.start, moov.end));
  if (!shiftOffsets(index, 8, index.length, index.length, moov.start)) return input;
  return Buffer.concat([source.subarray(0, mdat.start), index, source.subarray(mdat.start, moov.start), source.subarray(moov.end)]);
}

/** The sample tables stand four boxes deep in the index; an index nested deeper than this is taken as unreadable. */
const MAX_DEPTH = 8;

/** Adds `by` to every chunk offset below `below` in the sample tables; false when a table does not fit or overflows. */
function shiftOffsets(index: Buffer, from: number, to: number, by: number, below: number, depth = 1): boolean {
  if (depth > MAX_DEPTH) return false;
  for (let at = from; at + 8 <= to; ) {
    const size = index.readUInt32BE(at);
    if (size < 8 || at + size > to) return false;
    const type = index.toString('latin1', at + 4, at + 8);
    if (type === 'trak' || type === 'mdia' || type === 'minf' || type === 'stbl') {
      if (!shiftOffsets(index, at + 8, at + size, by, below, depth + 1)) return false;
    } else if (type === 'stco' || type === 'co64') {
      const width = type === 'stco' ? 4 : 8;
      if (size < 16) return false;
      const count = index.readUInt32BE(at + 12);
      if (16 + count * width > size) return false;
      for (let entry = at + 16; entry < at + 16 + count * width; entry += width) {
        if (width === 4) {
          const offset = index.readUInt32BE(entry);
          if (offset < below) {
            if (offset + by > 0xffffffff) return false;
            index.writeUInt32BE(offset + by, entry);
          }
        } else {
          const offset = index.readBigUInt64BE(entry);
          if (offset < BigInt(below)) index.writeBigUInt64BE(offset + BigInt(by), entry);
        }
      }
    }
    at += size;
  }
  return true;
}
