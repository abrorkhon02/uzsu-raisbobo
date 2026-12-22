import type { Pixels } from './jpeg';

// Scales a decoded picture down and turns it, on nothing but its pixels.

/** Longest side of the JPEG: the model takes no more, a longer one is scaled down before it is seen. */
const MAX_SIDE = 2576;

/** Some lines of a picture, three bytes a pixel, each line `stride` bytes after the one before. */
export interface Lines {
  plane: Uint8Array;
  stride: number;
  count: number;
}

/** A turn or a mirroring a file asks for. */
export type Turn = { ccw: number } | { mirror: 'vertical' | 'horizontal' };

/** A decoded picture. Its lines come from the top in parts, each valid until the next is asked for. */
export interface Picture {
  width: number;
  height: number;
  /** What is still to be done to it, in this order. */
  turns: readonly Turn[];
  /** What the file said before any cropping. */
  pixels: number;
  parts: Iterable<Lines>;
}

/** The picture after one turn. */
export function turned({ width, height, rgb }: Pixels, turn: Turn): Pixels {
  if ('ccw' in turn && turn.ccw === 0) return { width, height, rgb };
  const isSideways = 'ccw' in turn && turn.ccw !== 180;
  const size = isSideways ? { width: height, height: width } : { width, height };
  // Where the first pixel comes from, and how far apart the sources of two neighbours in a line and in a column are.
  const last = width * height - 1;
  let [first, across, down]: [number, number, number] = [last, -1, -width];
  if ('mirror' in turn) [first, across, down] = turn.mirror === 'vertical' ? [last - width + 1, 1, -width] : [width - 1, -1, width];
  else if (turn.ccw === 90) [first, across, down] = [width - 1, width, -1];
  else if (turn.ccw === 270) [first, across, down] = [last - width + 1, -width, 1];
  const out = new Uint8Array(rgb.length);
  let to = 0;
  for (let y = 0; y < size.height; y += 1) {
    let from = (first + y * down) * 3;
    for (let x = 0; x < size.width; x += 1) {
      out[to] = rgb[from]!;
      out[to + 1] = rgb[from + 1]!;
      out[to + 2] = rgb[from + 2]!;
      to += 3;
      from += across * 3;
    }
  }
  return { ...size, rgb: out };
}

/** For each of `from` places in a line, the first of the `to` places it falls on and how much of it falls there; the rest falls on the next. */
function spread(from: number, to: number): { place: Uint32Array; share: Float32Array } {
  const place = new Uint32Array(from);
  const share = new Float32Array(from);
  for (let at = 0; at < from; at += 1) {
    const start = (at * to) / from;
    place[at] = Math.floor(start);
    share[at] = Math.min(1, ((place[at]! + 1 - start) * from) / to);
  }
  return { place, share };
}

/** The picture with its longest side at most MAX_SIDE; every pixel is the mean of the area it covers. */
export function scaledDown({ width, height, parts }: Picture): Pixels {
  const factor = Math.min(1, MAX_SIDE / Math.max(width, height));
  const size = { width: Math.max(1, Math.round(width * factor)), height: Math.max(1, Math.round(height * factor)) };
  const across = spread(width, size.width);
  const down = spread(height, size.height);
  const rgb = new Uint8Array(size.width * size.height * 3);
  const area = (width / size.width) * (height / size.height);
  // One place more than the picture has: the last pixel may leave a rounding error there.
  const lineLength = (size.width + 1) * 3;
  let current = new Float32Array(lineLength);
  let next = new Float32Array(lineLength);
  const line = new Float32Array(lineLength);
  let y = 0;
  const add = (plane: Uint8Array, start: number): void => {
    line.fill(0);
    for (let x = 0; x < width; x += 1) {
      const from = start + x * 3;
      const to = across.place[x]! * 3;
      const share = across.share[x]!;
      for (let channel = 0; channel < 3; channel += 1) {
        const value = plane[from + channel]!;
        line[to + channel]! += value * share;
        line[to + 3 + channel]! += value * (1 - share);
      }
    }
    const share = down.share[y]!;
    for (let at = 0; at < lineLength; at += 1) {
      current[at]! += line[at]! * share;
      next[at]! += line[at]! * (1 - share);
    }
    const row = down.place[y]!;
    y += 1;
    if (y < height && down.place[y] === row) return;
    for (let at = 0; at < size.width * 3; at += 1) rgb[row * size.width * 3 + at] = Math.min(255, Math.round(current[at]! / area));
    [current, next] = [next, current];
    next.fill(0);
  };
  for (const { plane, stride, count } of parts) for (let at = 0; at < count; at += 1) add(plane, at * stride);
  return { ...size, rgb };
}
