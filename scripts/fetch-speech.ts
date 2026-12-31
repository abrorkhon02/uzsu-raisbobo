/**
 * Downloads the pinned engine and model files of TinyASR (about 106 MB) into SPEECH_DIR, default ~/.raisbobo/speech,
 * outside the release. Each file is put in place only when its SHA-256 matches src/speech/files.json; a file that is
 * there and matches is left alone.
 *
 *   node --experimental-strip-types --env-file=.env scripts/fetch-speech.ts
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const manifest = JSON.parse(readFileSync(join(dirname(process.argv[1]!), '../src/speech/files.json'), 'utf8')) as { commit: string; files: { name: string; path: string; sha256: string }[] };
const dir = process.env.SPEECH_DIR?.trim() || join(homedir(), '.raisbobo', 'speech');
const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const there = (path: string): Buffer | null => {
  try {
    return readFileSync(path);
  } catch {
    return null;
  }
};

async function main(): Promise<void> {
  mkdirSync(dir, { recursive: true });
  for (const file of manifest.files) {
    const target = join(dir, file.name);
    const held = there(target);
    if (held !== null && sha256(held) === file.sha256) continue;
    const response = await fetch(`https://raw.githubusercontent.com/dkaraush/tinyasr/${manifest.commit}/${file.path}`);
    if (!response.ok) throw new Error(`${file.name}: status ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (sha256(bytes) !== file.sha256) throw new Error(`${file.name}: the checksum does not match`);
    writeFileSync(`${target}.part`, bytes);
    renameSync(`${target}.part`, target);
    console.log(`fetched ${file.name}`);
  }
  console.log(`speech files are in ${dir}`);
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
