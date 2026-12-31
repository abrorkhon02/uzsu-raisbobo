import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { betterReading, isOtherLanguage, languagesToRead, type Spoken } from './language';
import { uzbekLetters } from './text';

/** The model file of each language and the code asked of it. */
const MODELS: Readonly<Record<Spoken, { file: string; code: string }>> = {
  uz: { file: 'uz.tzf.gz', code: 'uz-Latin-Russian' },
  ru: { file: 'en-ru-uk.tzf.gz', code: 'ru' },
  en: { file: 'en-ru-uk.tzf.gz', code: 'en' },
  de: { file: 'fr-de.tzf.gz', code: 'de' },
};

/** The sample rate the engine hears. */
export const SAMPLE_RATE = 16_000;
/** Audio handed to the recognizer at a time: 5 s. */
const PUSH_SAMPLES = 5 * SAMPLE_RATE;

/** Over this length a recording is read with a beam of 1: a quarter faster, about 1 point more word errors, so that it still ends in time. */
const GREEDY_OVER_SAMPLES = 120 * SAMPLE_RATE;

/** The C API of tinyasr and tinylid in WebAssembly, as far as it is used (include/tinyasr.h, include/tinylid.h). */
type Fn = (...args: number[]) => number;
type Exports = { memory: WebAssembly.Memory } & Record<
  | 'tinyasr_alloc' | 'tinyasr_dealloc' | 'tinyasr_load' | 'tinyasr_file_new' | 'tinyasr_file_push' | 'tinyasr_file_next' | 'tinyasr_file_finish' | 'tinyasr_file_free'
  | 'tinylid_load' | 'tinylid_set_vad' | 'tinylid_speech' | 'tinylid_predict' | 'tinylid_num_languages' | 'tinylid_language',
  Fn
>;

export interface Reading {
  text: string;
  /** Absent when the recording holds no speech. */
  language?: Spoken;
  /** The recording is in none of the languages read here: nothing was read. */
  other?: true;
}

/** The recognizer and the language ID in one WebAssembly instance; models are loaded when first needed and kept. */
export function loadEngine(dir: string, codes: Partial<Record<Spoken, string>> = {}): (pcm: Float32Array) => Reading {
  const read = (name: string): Buffer => (name.endsWith('.gz') ? gunzipSync(readFileSync(join(dir, name))) : readFileSync(join(dir, name)));
  const module = new WebAssembly.Module(new Uint8Array(read('tinyasr-relaxed.wasm')));
  // `lib.es` carries no WebAssembly types for the exports; the shape is the C API's.
  const x = new WebAssembly.Instance(module, { env: { now: () => performance.now() / 1000 } }).exports as unknown as Exports;
  // The memory's buffer is replaced when it grows: never held across a call.
  const bytes = (): Uint8Array => new Uint8Array(x.memory.buffer);
  const text = (pointer: number): string => {
    const all = bytes();
    let end = pointer;
    while (all[end]) end += 1;
    return new TextDecoder().decode(all.subarray(pointer, end));
  };
  const borrow = <T>(size: number, use: (pointer: number) => T): T => {
    const pointer = x.tinyasr_alloc(size);
    try {
      bytes().fill(0, pointer, pointer + size);
      return use(pointer);
    } finally {
      x.tinyasr_dealloc(pointer, size);
    }
  };
  const give = <T>(data: Uint8Array, use: (pointer: number, length: number) => T): T =>
    borrow(data.length, (pointer) => {
      bytes().set(data, pointer);
      return use(pointer, data.length);
    });
  const samples = <T>(pcm: Float32Array, use: (pointer: number, length: number) => T): T =>
    give(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), (pointer) => use(pointer, pcm.length));
  const cString = <T>(value: string, use: (pointer: number) => T): T => give(new TextEncoder().encode(`${value}\0`), use);

  const vad = read('silero_vad.onnx.gz');
  const lid = give(read('tinylid.bin.gz'), (p, n) => x.tinylid_load(p, n));
  if (lid === 0 || give(vad, (p, n) => x.tinylid_set_vad(lid, p, n)) !== 0) throw new Error('tinylid did not load');
  const known = Array.from({ length: x.tinylid_num_languages(lid) }, (_, i) => text(x.tinylid_language(lid, i)));

  const loaded = new Map<string, number>();
  const model = (file: string): number => {
    let handle = loaded.get(file);
    if (handle !== undefined) return handle;
    handle = give(read(file), (asr, asrLength) => give(vad, (v, vadLength) => borrow(256, (error) => x.tinyasr_load(asr, asrLength, v, vadLength, error, 256))));
    if (handle === 0) throw new Error(`the model ${file} did not load`);
    loaded.set(file, handle);
    return handle;
  };

  /** The speech of the recording alone, or null when there is none. */
  const speechOf = (pcm: Float32Array): Float32Array | null =>
    samples(pcm, (audio, length) =>
      borrow(length * 4, (out) => {
        const kept = Number((x.tinylid_speech as unknown as (...args: number[]) => bigint)(lid, audio, length, out));
        return kept > 0 ? new Float32Array(x.memory.buffer, out, kept).slice() : null;
      }),
    );

  /** The probability of every language tinylid knows. */
  const probabilities = (speech: Float32Array): Record<string, number> =>
    samples(speech, (audio, length) =>
      borrow(known.length * 4, (out) => {
        if (x.tinylid_predict(lid, audio, length, SAMPLE_RATE, 0, out) !== 0) throw new Error('tinylid failed');
        const all = new Float32Array(x.memory.buffer, out, known.length);
        return Object.fromEntries(known.map((language, i) => [language, all[i] ?? 0]));
      }),
    );

  const recognize = (pcm: Float32Array, language: Spoken): string => {
    const { file, code } = MODELS[language];
    const models = model(file);
    const handle = cString(codes[language] ?? code, (lang) => borrow(512, (error) => x.tinyasr_file_new(models, lang, pcm.length > GREEDY_OVER_SAMPLES ? 1 : 0, error, 512)));
    if (handle === 0) throw new Error(`the model ${file} does not read ${codes[language] ?? code}`);
    let out = '';
    const drain = (): void => {
      for (let pointer = x.tinyasr_file_next(handle); pointer !== 0; pointer = x.tinyasr_file_next(handle)) {
        for (const word of JSON.parse(text(pointer)) as { text: string; join?: boolean }[]) out += out === '' || word.join === true ? word.text : ` ${word.text}`;
      }
    };
    try {
      for (let at = 0; at < pcm.length; at += PUSH_SAMPLES) {
        samples(pcm.subarray(at, at + PUSH_SAMPLES), (audio, length) => x.tinyasr_file_push(handle, audio, length));
        drain();
      }
      x.tinyasr_file_finish(handle);
      drain();
    } finally {
      x.tinyasr_file_free(handle);
    }
    return (language === 'uz' ? uzbekLetters(out) : out).trim();
  };

  return (pcm) => {
    const speech = speechOf(pcm);
    if (speech === null) return { text: '' };
    const all = probabilities(speech);
    if (isOtherLanguage(all)) return { text: '', other: true };
    const [first, second] = languagesToRead(all as Record<Spoken, number>);
    const one = { language: first!.language, text: recognize(pcm, first!.language) };
    return second === undefined ? one : betterReading(one, { language: second.language, text: recognize(pcm, second.language) });
  };
}
