import { readFileSync } from 'node:fs';
import libheif, { type Libheif } from 'libheif-js/libheif-wasm/libheif.js';
import { encodeJpeg, type Pixels } from './jpeg';
import { Refusal } from './types';

// Turns the main picture of a HEIC file into a JPEG. Runs in the worker only. The file is decoded by libheif, compiled to
// WebAssembly: a flaw in it can reach the memory of the module and nothing else.

/** Most pixels a picture may have, by its header: a photo of 48 megapixels is 8064 x 6048. */
const MAX_PIXELS = 50_000_000;
/** Most memory the module may take. The heap limits of the worker do not cover it. */
const MAX_MODULE_BYTES = 400 * 1024 * 1024;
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
  /** Whether the module asked for more memory than it may have. */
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
        return grow(pages);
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

/** The main picture, decoded and turned as the file says. */
function decode(decoder: Decoder, bytes: Uint8Array): { plane: Uint8Array; stride: number; width: number; height: number; pixels: number } {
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
  heif._heif_decode_image(answer, handle, result, RGB_COLORSPACE, INTERLEAVED_RGB, options);
  check();
  const image = view().getUint32(result, true);
  const width = heif._heif_image_get_width(image, INTERLEAVED_CHANNEL);
  const height = heif._heif_image_get_height(image, INTERLEAVED_CHANNEL);
  const start = heif._heif_image_get_plane_readonly2(image, INTERLEAVED_CHANNEL, result);
  const stride = view().getUint32(result, true);
  if (start === 0 || width < 1 || height < 1 || stride < width * 3 || heif._heif_image_get_bits_per_pixel_range(image, INTERLEAVED_CHANNEL) !== 8) throw new Refusal('broken');
  return { plane: new Uint8Array(memory.buffer, start, stride * (height - 1) + width * 3), stride, width, height, pixels };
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
function scaledDown({ plane, stride, width, height }: ReturnType<typeof decode>): Pixels {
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
  for (let y = 0; y < height; y += 1) {
    line.fill(0);
    for (let x = 0; x < width; x += 1) {
      const from = y * stride + x * 3;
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
    if (y + 1 < height && down.place[y + 1] === row) continue;
    for (let at = 0; at < size.width * 3; at += 1) rgb[row * size.width * 3 + at] = Math.min(255, Math.round(current[at]! / area));
    [current, next] = [next, current];
    next.fill(0);
  }
  return { ...size, rgb };
}

/** The main picture of a HEIC file as a JPEG without any of its metadata, and the pixels it had. */
export function heicToJpeg(bytes: Uint8Array): { jpeg: Uint8Array; pixels: number } {
  const decoder = startDecoder();
  let picture: ReturnType<typeof decode>;
  try {
    picture = decode(decoder, bytes);
  } catch (error) {
    throw decoder.isStarved() ? new Refusal('too_big') : error;
  }
  const scaled = scaledDown(picture);
  for (const quality of QUALITIES) {
    const jpeg = encodeJpeg(scaled, quality);
    if (jpeg.length <= MAX_JPEG_BYTES) return { jpeg, pixels: picture.pixels };
  }
  throw new Refusal('too_big', picture.pixels);
}
