import { readFileSync } from 'node:fs';
import libheif, { type Libheif } from 'libheif-js/libheif-wasm/libheif.js';
import { encodeJpeg, type Pixels } from './jpeg';
import { Refusal } from './types';

// Turns the main picture of a HEIC file into a JPEG. Runs in the worker only. The file is decoded by libheif, compiled to
// WebAssembly: a flaw in it can reach the memory of the module and nothing else.

/** Most pixels a picture may have, by its header: a photo of 48 megapixels is 8064 x 6048. */
const MAX_PIXELS = 50_000_000;
/** Most memory the module may take: a photo of 48 megapixels in tiles needs a third of it. The heap limits of the worker do not cover it. */
const MAX_MODULE_BYTES = 256 * 1024 * 1024;
/** Most bytes of one row of tiles, which is held outside the module; a row of a 48 megapixel photo of an iPhone has 12 MB. */
const MAX_ROW_BYTES = 32 * 1024 * 1024;
/** Longest side of the JPEG: the model takes no more, a longer one is scaled down before it is seen. */
const MAX_SIDE = 2576;
/** Most bytes of the JPEG, so that the photos of one question still fit a request; the first quality that keeps to it is taken. */
const MAX_JPEG_BYTES = 2 * 1024 * 1024;
const QUALITIES = [85, 70, 50, 30];

// Numbers of the C interface of libheif (heif_error.h, heif_image.h).
const OK = 0;
const MEMORY_ERROR = 6;
const RGB_COLORSPACE = 1;
const INTERLEAVED_RGB = 10;
const INTERLEAVED_CHANNEL = 10;

/** The module with its memory, which is replaced each time it grows, so it is looked up on every use. */
interface Decoder {
  heif: Libheif;
  memory: WebAssembly.Memory;
  /** Whether the module was last refused the memory it asked for. */
  isStarved: () => boolean;
}

function startDecoder(): Decoder {
  let memory: WebAssembly.Memory | undefined;
  let starved = false;
  const heif = libheif({
    instantiateWasm: (imports, done) => {
      const module = new WebAssembly.Module(readFileSync(require.resolve('libheif-js/libheif-wasm/libheif.wasm')));
      const instance = new WebAssembly.Instance(module, imports);
      const own = Object.values(instance.exports).find((each): each is WebAssembly.Memory => each instanceof WebAssembly.Memory);
      if (own === undefined) throw new Error('the module exports no memory');
      const grow = own.grow.bind(own);
      own.grow = (pages) => {
        if (own.buffer.byteLength + pages * 65_536 > MAX_MODULE_BYTES) {
          starved = true;
          // Taken by the module as an allocation that failed.
          throw new RangeError('over the memory limit');
        }
        const before = grow(pages);
        // The module asks for less after a refusal, so only the last answer counts.
        starved = false;
        return before;
      };
      memory = own;
      done(instance);
      return instance.exports;
    },
    print: () => undefined,
    printErr: () => undefined,
  });
  if (memory === undefined) throw new Error('the module did not start');
  return { heif, memory, isStarved: () => starved };
}

/** Some lines of a picture, three bytes a pixel, each line `stride` bytes after the one before. */
interface Lines {
  plane: Uint8Array;
  stride: number;
  count: number;
}

/** A turn or a mirroring a file asks for. */
type Turn = { ccw: number } | { mirror: 'vertical' | 'horizontal' };

/** A decoded picture. Its lines come from the top in parts, each valid until the next is asked for. */
interface Picture {
  width: number;
  height: number;
  /** What is still to be done to it, in this order. */
  turns: readonly Turn[];
  /** What the file said before any cropping. */
  pixels: number;
  parts: Iterable<Lines>;
}

/** The main picture, checked against the limits; decoded while its lines are read. */
function open(decoder: Decoder, bytes: Uint8Array): Picture {
  const { heif, memory } = decoder;
  const view = (): DataView => new DataView(memory.buffer);
  const allocate = (size: number): number => {
    const at = heif._malloc(size);
    if (at === 0) throw new Refusal('too_big');
    return at;
  };
  /** Room for what a call answers: an error of three words, and one more word. */
  const answer = allocate(16);
  const result = answer + 12;
  const check = (): void => {
    const code = view().getUint32(answer, true);
    if (code !== OK) throw new Refusal(code === MEMORY_ERROR ? 'too_big' : 'broken');
  };

  const context = heif._heif_context_alloc();
  // The second field of the limits: most pixels of any picture in the file, whatever the main one claims.
  view().setBigUint64(heif._heif_context_get_security_limits(context) + 8, BigInt(MAX_PIXELS), true);
  const source = allocate(bytes.length);
  new Uint8Array(memory.buffer).set(bytes, source);
  heif._heif_context_read_from_memory_without_copy(answer, context, source, bytes.length, 0);
  check();
  heif._heif_context_get_primary_image_handle(answer, context, result);
  check();
  const handle = view().getUint32(result, true);
  // The size before any cropping, which is what gets decoded.
  const pixels = heif._heif_image_handle_get_ispe_width(handle) * heif._heif_image_handle_get_ispe_height(handle);
  if (pixels > MAX_PIXELS) throw new Refusal('too_big', pixels);

  const options = heif._heif_decoding_options_alloc();
  // `convert_hdr_to_8bit`, after two bytes and four addresses.
  view().setUint8(options + 20, 1);

  /** The picture whose address the last call answered with. */
  const decoded = (): Lines & { image: number; width: number } => {
    check();
    const image = view().getUint32(result, true);
    const width = heif._heif_image_get_width(image, INTERLEAVED_CHANNEL);
    const count = heif._heif_image_get_height(image, INTERLEAVED_CHANNEL);
    const start = heif._heif_image_get_plane_readonly2(image, INTERLEAVED_CHANNEL, result);
    const stride = view().getUint32(result, true);
    if (start === 0 || width < 1 || count < 1 || stride < width * 3 || heif._heif_image_get_bits_per_pixel_range(image, INTERLEAVED_CHANNEL) !== 8) throw new Refusal('broken');
    return { image, plane: new Uint8Array(memory.buffer, start, stride * (count - 1) + width * 3), stride, width, count };
  };

  const turns = turnsOf(decoder, context, heif._heif_image_handle_get_item_id(handle), allocate(MAX_TURNS * 4));
  // `ignore_transformations`: a small picture is turned at the end, where it takes less memory than in the module.
  if (turns !== null) view().setUint8(options + 1, 1);

  const tiling = tilingOf(decoder, handle, allocate(TILING_BYTES), answer);
  check();
  const { columns, rows, width, height } = tiling;
  if (turns === null || columns * rows === 1 || width * Math.min(tiling.tileHeight, height) * 3 > MAX_ROW_BYTES) {
    heif._heif_decode_image(answer, handle, result, RGB_COLORSPACE, INTERLEAVED_RGB, options);
    const whole = decoded();
    return { width: whole.width, height: whole.count, turns: turns ?? [], pixels, parts: [whole] };
  }
  if (width < 1 || height < 1 || width * height > MAX_PIXELS) throw new Refusal('broken');

  /** The rows of tiles one after another, so that the module holds one tile at a time and never the whole picture. */
  function* tileRows(): Generator<Lines> {
    const stride = width * 3;
    const plane = new Uint8Array(stride * Math.min(tiling.tileHeight, height));
    for (let row = 0; row < rows; row += 1) {
      const count = Math.min(tiling.tileHeight, height - row * tiling.tileHeight);
      for (let column = 0; column < columns; column += 1) {
        const left = column * tiling.tileWidth;
        const used = Math.min(tiling.tileWidth, width - left);
        if (count < 1 || used < 1) throw new Refusal('broken');
        heif._heif_image_handle_decode_image_tile(answer, handle, result, RGB_COLORSPACE, INTERLEAVED_RGB, options, column, row);
        const tile = decoded();
        if (tile.width < used || tile.count < count) throw new Refusal('broken');
        for (let y = 0; y < count; y += 1) plane.set(tile.plane.subarray(y * tile.stride, y * tile.stride + used * 3), y * stride + left * 3);
        heif._heif_image_release(tile.image);
      }
      yield { plane, stride, count };
    }
  }
  return { width, height, turns, pixels, parts: tileRows() };
}

/** Most turns that are done here; a photo has one. */
const MAX_TURNS = 2;
const MIRRORS = ['vertical', 'horizontal'] as const;

/** The turns of an item in their order; null when there are more than two or it is cropped as well, which is left to the module. */
function turnsOf({ heif, memory }: Decoder, context: number, item: number, at: number): Turn[] | null {
  const count = heif._heif_item_get_transformation_properties(context, item, 0, 0);
  if (count > MAX_TURNS) return null;
  heif._heif_item_get_transformation_properties(context, item, at, count);
  const turns = [...new Uint32Array(memory.buffer, at, count)].map((property): Turn | null => {
    const mirror = MIRRORS[heif._heif_item_get_property_transform_mirror(context, item, property)];
    if (mirror !== undefined) return { mirror };
    const ccw = heif._heif_item_get_property_transform_rotation_ccw(context, item, property);
    return ccw >= 0 ? { ccw } : null;
  });
  return turns.every((turn) => turn !== null) ? turns : null;
}

/** How the picture is cut into tiles before it is turned: one tile when it is not. */
interface Tiling {
  columns: number;
  rows: number;
  tileWidth: number;
  tileHeight: number;
  width: number;
  height: number;
}

/** `heif_image_tiling`: a version, eight numbers, a count and eight more sizes. */
const TILING_BYTES = 72;

function tilingOf({ heif, memory }: Decoder, handle: number, at: number, error: number): Tiling {
  // Not asked for the turned tiling: libheif 1.23.7 gives wrong offsets for it when the last tiles are cut.
  heif._heif_image_handle_get_image_tiling(error, handle, 0, at);
  const view = new DataView(memory.buffer, at, TILING_BYTES);
  const field = (index: number): number => view.getUint32(index * 4, true);
  return { columns: field(1), rows: field(2), tileWidth: field(3), tileHeight: field(4), width: field(5), height: field(6) };
}

/** The picture after one turn. */
function turned({ width, height, rgb }: Pixels, turn: Turn): Pixels {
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
function scaledDown({ width, height, parts }: Picture): Pixels {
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

/** The main picture of a HEIC file as a JPEG without any of its metadata, and the pixels it had. */
export function heicToJpeg(bytes: Uint8Array): { jpeg: Uint8Array; pixels: number } {
  const decoder = startDecoder();
  let scaled: Pixels;
  let pixels: number;
  try {
    const picture = open(decoder, bytes);
    pixels = picture.pixels;
    scaled = picture.turns.reduce(turned, scaledDown(picture));
  } catch (error) {
    throw decoder.isStarved() ? new Refusal('too_big') : error;
  }
  for (const quality of QUALITIES) {
    const jpeg = encodeJpeg(scaled, quality);
    if (jpeg.length <= MAX_JPEG_BYTES) return { jpeg, pixels };
  }
  throw new Refusal('too_big', pixels);
}
