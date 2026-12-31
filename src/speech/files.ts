import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import manifest from './files.json';

/** The pinned engine and model files of TinyASR; `scripts/fetch-speech.ts` downloads and checks them. */
export const SPEECH_FILES: readonly { name: string; bytes: number; sha256: string }[] = manifest.files;

/** Where the files are: `SPEECH_DIR`, else a folder of the home directory, outside every release. */
export function speechDir(env: Record<string, string | undefined>): string {
  const set = env.SPEECH_DIR?.trim();
  return set !== undefined && set !== '' ? set : join(homedir(), '.raisbobo', 'speech');
}

/** A file that is there but is not the pinned one. It counts as missing. */
export class SpeechFilesWrong extends Error {}

/** A file as the engine loads it: nothing of it is used unless its SHA-256 is the pinned one. */
export function readSpeechFile(dir: string, name: string): Buffer {
  const bytes = readFileSync(join(dir, name));
  if (createHash('sha256').update(bytes).digest('hex') !== SPEECH_FILES.find((file) => file.name === name)?.sha256) throw new SpeechFilesWrong(`${name} is not the pinned file`);
  return bytes;
}

/** Whether every file is there with its pinned size. The checksums are checked when a file is loaded (`readSpeechFile`). */
export function speechFilesReady(dir: string): boolean {
  return SPEECH_FILES.every(({ name, bytes }) => {
    try {
      return statSync(join(dir, name)).size === bytes;
    } catch {
      return false;
    }
  });
}
