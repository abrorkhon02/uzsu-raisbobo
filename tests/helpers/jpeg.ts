// Reads a baseline JPEG with its colours in full size, for the tests that look at a converted photo. It shares nothing
// with the encoder under test: the tables are taken from the file.

export interface DecodedJpeg {
  width: number;
  height: number;
  /** The second byte of every marker before the picture data, in order. */
  markers: string[];
  /** Red, green and blue at a place. */
  at(x: number, y: number): [number, number, number];
}

interface Component {
  id: number;
  steps: number[];
  dc: Map<number, number>;
  ac: Map<number, number>;
  mean: number;
  plane: Float64Array;
}

const zigzag = (() => {
  const places = Array.from({ length: 64 }, (_, at) => ({ x: at % 8, y: Math.floor(at / 8), at }));
  const alongDiagonal = ({ x, y }: { x: number; y: number }): number => ((x + y) % 2 === 0 ? x : y);
  return places.sort((a, b) => a.x + a.y - (b.x + b.y) || alongDiagonal(a) - alongDiagonal(b)).map(({ at }) => at);
})();

const cosine = Array.from({ length: 8 }, (_, place) =>
  Array.from({ length: 8 }, (_unused, frequency) => (frequency === 0 ? Math.SQRT1_2 : 1) * 0.5 * Math.cos(((2 * place + 1) * frequency * Math.PI) / 16)),
);

export function decodeJpeg(bytes: Uint8Array): DecodedJpeg {
  const file = Buffer.from(bytes);
  if (file.readUInt16BE(0) !== 0xffd8 || file.readUInt16BE(file.length - 2) !== 0xffd9) throw new Error('no JPEG');
  const steps = new Map<number, number[]>();
  const tables = new Map<number, Map<number, number>>();
  const components: Component[] = [];
  const markers: string[] = [];
  let [width, height, at] = [0, 0, 2];
  for (;;) {
    const marker = file[at + 1]!;
    const body = file.subarray(at + 4, at + 2 + file.readUInt16BE(at + 2));
    markers.push(marker.toString(16));
    at += 4 + body.length;
    if (marker === 0xdb) {
      for (let from = 0; from < body.length; from += 65) steps.set(body[from]!, [...body.subarray(from + 1, from + 65)]);
    } else if (marker === 0xc0) {
      [height, width] = [body.readUInt16BE(1), body.readUInt16BE(3)];
      for (let from = 6; from < body.length; from += 3) {
        if (body[from + 1] !== 0x11) throw new Error('colours are not in full size');
        const plane = new Float64Array(Math.ceil(width / 8) * Math.ceil(height / 8) * 64);
        components.push({ id: body[from]!, steps: steps.get(body[from + 2]!)!, dc: new Map(), ac: new Map(), mean: 0, plane });
      }
    } else if (marker === 0xc4) {
      for (let from = 0; from < body.length; ) {
        // A code is kept with a one in front of it, so that codes of different lengths differ.
        const table = new Map<number, number>();
        let [code, symbol] = [0, from + 17];
        for (let length = 1; length <= 16; length += 1, code <<= 1) {
          for (let left = body[from + length]!; left > 0; left -= 1, code += 1, symbol += 1) table.set((1 << length) | code, body[symbol]!);
        }
        tables.set(body[from]!, table);
        from = symbol;
      }
    } else if (marker === 0xda) {
      components.forEach((component, index) => {
        const chosen = body[2 + index * 2]!;
        component.dc = tables.get(chosen >> 4)!;
        component.ac = tables.get(0x10 | (chosen & 15))!;
      });
      break;
    }
  }

  let [held, left] = [0, 0];
  const bit = (): number => {
    if (left === 0) {
      held = file[at]!;
      at += held === 0xff ? 2 : 1;
      left = 8;
    }
    left -= 1;
    return (held >> left) & 1;
  };
  const symbol = (table: Map<number, number>): number => {
    let code = 1;
    for (let length = 1; length <= 16; length += 1) {
      code = (code << 1) | bit();
      const found = table.get(code);
      if (found !== undefined) return found;
    }
    throw new Error('no such code');
  };
  const value = (size: number): number => {
    let read = 0;
    for (let count = 0; count < size; count += 1) read = (read << 1) | bit();
    return size > 0 && read < 1 << (size - 1) ? read - (1 << size) + 1 : read;
  };

  const stride = Math.ceil(width / 8) * 8;
  for (let top = 0; top < height; top += 8) {
    for (let start = 0; start < width; start += 8) {
      for (const component of components) {
        component.mean += value(symbol(component.dc));
        const block = new Float64Array(64);
        block[0] = component.mean * component.steps[0]!;
        for (let index = 1; index < 64; index += 1) {
          const next = symbol(component.ac);
          if (next === 0) break;
          index += next >> 4;
          block[zigzag[index]!] = value(next & 15) * component.steps[index]!;
        }
        const lines = new Float64Array(64);
        for (let v = 0; v < 8; v += 1) for (let x = 0; x < 8; x += 1) for (let u = 0; u < 8; u += 1) lines[v * 8 + x]! += block[v * 8 + u]! * cosine[x]![u]!;
        for (let y = 0; y < 8; y += 1) {
          for (let x = 0; x < 8; x += 1) {
            let sum = 128;
            for (let v = 0; v < 8; v += 1) sum += lines[v * 8 + x]! * cosine[y]![v]!;
            component.plane[(top + y) * stride + start + x] = sum;
          }
        }
      }
    }
  }
  return {
    width,
    height,
    markers,
    at: (x, y) => {
      const [luma, blue, red] = components.map(({ plane }) => plane[y * stride + x]!) as [number, number, number];
      const rgb = [luma + 1.402 * (red - 128), luma - 0.344136 * (blue - 128) - 0.714136 * (red - 128), luma + 1.772 * (blue - 128)];
      return rgb.map((each) => Math.min(255, Math.max(0, Math.round(each)))) as [number, number, number];
    },
  };
}
