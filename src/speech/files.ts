import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import manifest from './files.json';

/** The pinned engine and model files of TinyASR; `scripts/fetch-speech.ts` downloads and checks them. */
export const SPEECH_FILES: readonly { name: string; bytes: number }[] = manifest.files;

/** Where the files are: `SPEECH_DIR`, else a folder of the home directory, outside every release. */
export function speechDir(env: Record<string, string | undefined>): string {
  const set = env.SPEECH_DIR?.trim();
  return set !== undefined && set !== '' ? set : join(homedir(), '.raisbobo', 'speech');
}

/** Whether every file is there with its pinned size. The checksums are checked by the download, which puts a file in place only when it matches. */
export function speechFilesReady(dir: string): boolean {
  return SPEECH_FILES.every(({ name, bytes }) => {
    try {
      return statSync(join(dir, name)).size === bytes;
    } catch {
      return false;
    }
  });
}
