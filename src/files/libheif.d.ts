// The part of libheif-js used here: the C functions of libheif, called with addresses in the memory of the module. Its
// own types name neither the functions as they are called here nor the way to hand in the compiled module.
declare module 'libheif-js/libheif-wasm/libheif.js' {
  export interface Memory {
    readonly buffer: ArrayBuffer;
    grow(pages: number): number;
  }

  export interface Libheif {
    _malloc(size: number): number;
    _heif_context_alloc(): number;
    _heif_context_get_security_limits(context: number): number;
    _heif_context_read_from_memory_without_copy(error: number, context: number, bytes: number, size: number, options: number): void;
    _heif_context_get_primary_image_handle(error: number, context: number, handle: number): void;
    _heif_image_handle_get_ispe_width(handle: number): number;
    _heif_image_handle_get_ispe_height(handle: number): number;
    _heif_decoding_options_alloc(): number;
    _heif_decode_image(error: number, handle: number, image: number, colorspace: number, chroma: number, options: number): void;
    _heif_image_handle_get_item_id(handle: number): number;
    /** Writes the ids of at most `count` properties that turn, mirror or crop an item; without an address, answers how many there are. */
    _heif_item_get_transformation_properties(context: number, item: number, ids: number, count: number): number;
    /** 0 for vertical, 1 for horizontal, -1 for another kind of property. */
    _heif_item_get_property_transform_mirror(context: number, item: number, property: number): number;
    /** Degrees, -1 for another kind of property. */
    _heif_item_get_property_transform_rotation_ccw(context: number, item: number, property: number): number;
    /** Fills in `heif_image_tiling` at an address; with `turned`, as it is after the turns the file asks for. */
    _heif_image_handle_get_image_tiling(error: number, handle: number, turned: number, tiling: number): void;
    _heif_image_handle_decode_image_tile(error: number, handle: number, image: number, colorspace: number, chroma: number, options: number, column: number, row: number): void;
    _heif_image_release(image: number): void;
    _heif_image_get_width(image: number, channel: number): number;
    _heif_image_get_height(image: number, channel: number): number;
    _heif_image_get_bits_per_pixel_range(image: number, channel: number): number;
    _heif_image_get_plane_readonly2(image: number, channel: number, stride: number): number;
  }

  /** Runs at once: the module is ready when this returns, because `instantiateWasm` gives its exports back. */
  export default function libheif(options: { instantiateWasm(imports: object, done: (instance: { exports: object }) => void): object; print(): void; printErr(): void }): Libheif;
}

/** The part of the global used here: the types of Node.js leave it to the browser library. */
declare namespace WebAssembly {
  class Module {
    constructor(bytes: Uint8Array);
  }
  class Instance {
    constructor(module: Module, imports: object);
    readonly exports: Record<string, unknown>;
  }
  class Memory {
    readonly buffer: ArrayBuffer;
    grow(pages: number): number;
  }
}
