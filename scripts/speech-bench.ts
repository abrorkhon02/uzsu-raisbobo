/**
 * Reads recordings with TinyASR as the bot does and prints one JSON line per file: the language found, the text, the
 * seconds of audio, the seconds of work and the child process's memory in MB (now and at its peak). Needs the files of
 * scripts/fetch-speech.ts and a build. A file in none of the four languages, which the bot would hand to ElevenLabs,
 * gets `handover` in place of a text.
 *
 *   npm run build && node --experimental-strip-types scripts/speech-bench.ts <files...>
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import type { Logger } from '../src/logger';
import type * as Transcribe from '../src/model/transcribe';
import type * as Files from '../src/speech/files';
import type * as TinyAsr from '../src/speech/tinyasr';

async function main(files: string[]): Promise<void> {
  const root = resolve(dirname(process.argv[1]!), '..');
  const load = createRequire(join(root, 'package.json'));
  const { tinyAsrTranscriber } = load('./dist/speech/tinyasr.js') as typeof TinyAsr;
  const { SttOtherLanguage } = load('./dist/model/transcribe.js') as typeof Transcribe;
  const { speechDir } = load('./dist/speech/files.js') as typeof Files;
  const logger = (load('pino') as (options: { level: string }) => Logger)({ level: 'error' });
  const transcribe = tinyAsrTranscriber({ dir: speechDir(process.env), logger });
  /** VmRSS and VmHWM of the one child, in MB (Linux). */
  const memory = (): { rssMb: number; peakMb: number } | null => {
    try {
      const children = readFileSync(`/proc/${process.pid}/task/${process.pid}/children`, 'utf8').trim().split(' ');
      for (const pid of children) {
        if (!readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('child.js')) continue;
        const status = readFileSync(`/proc/${pid}/status`, 'utf8');
        const mb = (name: string): number => Math.round(Number(new RegExp(`${name}:\\s+(\\d+)`).exec(status)?.[1]) / 1024);
        return { rssMb: mb('VmRSS'), peakMb: mb('VmHWM') };
      }
    } catch {
      return null;
    }
    return null;
  };
  for (const file of files) {
    const began = performance.now();
    try {
      const heard = await transcribe({ bytes: readFileSync(file), filename: file, mimeType: 'application/octet-stream' });
      console.log(JSON.stringify({ file, language: heard.language, seconds: heard.seconds, work: Math.round(performance.now() - began) / 1000, ...memory(), text: heard.text }));
    } catch (error) {
      if (error instanceof SttOtherLanguage) console.log(JSON.stringify({ file, handover: 'language', work: Math.round(performance.now() - began) / 1000, ...memory() }));
      else console.log(JSON.stringify({ file, error: error instanceof Error ? error.message : String(error) }));
    }
  }
  transcribe.stop();
}

void main(process.argv.slice(2));
