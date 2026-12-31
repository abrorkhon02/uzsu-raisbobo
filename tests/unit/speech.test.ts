import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SttOtherLanguage, SttOverloaded, SttStopped, SttTooLong, SttUnavailable, type Audio } from '../../src/model/transcribe';
import { loadEngine, SAMPLE_RATE } from '../../src/speech/engine';
import { faststart } from '../../src/speech/faststart';
import { SpeechFilesWrong, speechFilesReady } from '../../src/speech/files';
import { betterReading, isOtherLanguage, languagesToRead } from '../../src/speech/language';
import { uzbekLetters } from '../../src/speech/text';
import { MAX_WAITING, tinyAsrTranscriber, type TinyAsr, type TinyAsrOptions } from '../../src/speech/tinyasr';

const CHILD = join(__dirname, '../helpers/fakeSpeechChild.mjs');
const made: { dir: string; engine: TinyAsr }[] = [];
afterEach(() => {
  for (const { dir, engine } of made.splice(0)) {
    engine.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A real child process with a fake engine; the "recording" is one sample that says what the child does with it. */
function start(options: Partial<TinyAsrOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'speech-'));
  const lines: string[] = [];
  const logger = pino({ level: 'info' }, { write: (line: string) => void lines.push(line) });
  const engine = tinyAsrTranscriber({ dir, logger, child: CHILD, ready: () => true, decode: (bytes) => Promise.resolve(Float32Array.of(bytes[0]!)), ...options });
  made.push({ dir, engine });
  const log = (): string[] => {
    try {
      return readFileSync(join(dir, 'log'), 'utf8').trim().split('\n');
    } catch {
      return [];
    }
  };
  const pid = (): number => Number(log().filter((line) => line.startsWith('pid ')).at(-1)!.slice(4));
  return { dir, engine, lines, log, pid };
}
const recording = (what: number): Audio => ({ bytes: Uint8Array.of(what), filename: 'voice.ogg', mimeType: 'audio/ogg' });
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('the speech engine in its child process', () => {
  it('reads one recording at a time and refuses one more than the queue holds', async () => {
    const { dir, engine, log } = start();
    const first = engine(recording(4));
    const second = engine(recording(1));
    const rest = Array.from({ length: MAX_WAITING - 1 }, () => engine(recording(1)));
    const over = engine(recording(1));
    await expect(over).rejects.toThrow('waiting');
    await expect(over).rejects.toBeInstanceOf(SttOverloaded);
    await vi.waitFor(() => expect(log()).toContain('got 4'));
    writeFileSync(join(dir, 'go'), '');
    expect((await first).text).toBe('heard 4');
    expect((await second).text).toBe('heard 1');
    await Promise.all(rest);
    expect(log().slice(1, 5)).toEqual(['got 4', 'answered 4', 'got 1', 'answered 1']);
  });

  it('kills the child of a recording over its time, and reads the next in a new one', async () => {
    const { engine, pid } = start({ workMs: 2000 });
    const slow = engine(recording(2));
    await expect(slow).rejects.toThrow('timed out');
    await expect(slow).rejects.toBeInstanceOf(SttOverloaded);
    const killed = pid();
    await vi.waitFor(() => expect(alive(killed)).toBe(false));
    expect((await engine(recording(1))).text).toBe('heard 1');
    expect(pid()).not.toBe(killed);
  });

  it('leaves no ffmpeg behind when the engine is stopped, and stops each recording as stopped', async () => {
    const timers = vi.spyOn(globalThis, 'setTimeout');
    try {
      const tools = mkdtempSync(join(tmpdir(), 'speech-stop-'));
      const ffmpeg = join(tools, 'ffmpeg');
      writeFileSync(ffmpeg, `#!/bin/sh\necho $$ > '${join(tools, 'pid')}'\nexec sleep 30\n`, { mode: 0o755 });
      const { engine } = start({ decode: undefined, ffmpeg, idleMs: 987654 });
      const running = engine(recording(1)).catch((error: unknown) => error);
      const waiting = engine(recording(1)).catch((error: unknown) => error);
      const pid = await vi.waitFor(() => {
        const written = Number(readFileSync(join(tools, 'pid'), 'utf8'));
        expect(written).toBeGreaterThan(0);
        return written;
      });
      rmSync(join(tools, 'pid'));
      engine.stop();
      await vi.waitFor(() => expect(alive(pid)).toBe(false));
      const runningError = await running;
      expect(runningError).toBeInstanceOf(SttStopped);
      expect((runningError as Error).message).toBe('the speech engine was stopped');
      const waitingError = await waiting;
      expect(waitingError).toBeInstanceOf(SttStopped);
      expect((waitingError as Error).message).toBe('the speech engine was stopped');
      expect(existsSync(join(tools, 'pid'))).toBe(false);
      rmSync(tools, { recursive: true });

      // Stopped while the child reads a recording, with one waiting behind it: both are stopped, not timed out or crashed.
      const hearing = start({ idleMs: 987654 });
      const reading = hearing.engine(recording(2)).catch((error: unknown) => error);
      const behind = hearing.engine(recording(1)).catch((error: unknown) => error);
      await vi.waitFor(() => expect(hearing.log()).toContain('got 2'));
      hearing.engine.stop();
      const readingError = await reading;
      expect(readingError).toBeInstanceOf(SttStopped);
      expect((readingError as Error).message).toBe('the speech engine was stopped');
      const behindError = await behind;
      expect(behindError).toBeInstanceOf(SttStopped);
      expect((behindError as Error).message).toBe('the speech engine was stopped');
      expect(timers.mock.calls.map((call) => call[1])).not.toContain(987654);
    } finally {
      timers.mockRestore();
    }
  });

  it('says that voice is not available when the child crashes, and starts a new one for the next', async () => {
    const { engine } = start();
    await expect(engine(recording(3))).rejects.toBeInstanceOf(SttUnavailable);
    expect((await engine(recording(1))).text).toBe('heard 1');
    // Broken without ending: that is a crash too, not a wait for the time limit.
    await expect(engine(recording(8))).rejects.toBeInstanceOf(SttUnavailable);
    expect((await engine(recording(1))).text).toBe('heard 1');
  });

  it('hands on a recording the child takes for another language', async () => {
    const { engine } = start();
    await expect(engine(recording(5))).rejects.toBeInstanceOf(SttOtherLanguage);
  });

  it('hands over a decoded recording longer than maxSeconds without asking the child', async () => {
    const over = new Float32Array(SAMPLE_RATE * 120 + 1);
    over[0] = 1;
    const { engine, log } = start({ maxSeconds: 120, decode: () => Promise.resolve(over) });
    await expect(engine(recording(1))).rejects.toBeInstanceOf(SttTooLong);
    expect(log()).toEqual([]);
  });

  it('reads a decoded recording of exactly maxSeconds', async () => {
    const at = new Float32Array(SAMPLE_RATE * 120);
    at[0] = 1;
    const { engine } = start({ maxSeconds: 120, decode: () => Promise.resolve(at) });
    expect((await engine(recording(1))).text).toBe('heard 1');
  });

  it('reads a long decoded recording when maxSeconds is not set', async () => {
    const long = new Float32Array(SAMPLE_RATE * 301);
    long[0] = 1;
    const { engine } = start({ decode: () => Promise.resolve(long) });
    expect((await engine(recording(1))).text).toBe('heard 1');
  });

  it('gives the child and ffmpeg none of the settings and keys of the bot', async () => {
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'not-a-real-token');
    vi.stubEnv('ELEVENLABS_API_KEY', 'not-a-real-key');
    try {
      const { engine } = start();
      // Node adds its own two names for the channel to the parent, macOS one for text.
      expect((await engine(recording(6))).text.split(' ').filter((name) => !['LANG', 'LC_ALL', 'LD_LIBRARY_PATH', 'NODE_CHANNEL_FD', 'NODE_CHANNEL_SERIALIZATION_MODE', '__CF_USER_TEXT_ENCODING'].includes(name))).toEqual(['PATH']);
      const dir = mkdtempSync(join(tmpdir(), 'speech-env-'));
      const ffmpeg = join(dir, 'ffmpeg');
      writeFileSync(ffmpeg, `#!/bin/sh\nenv > '${join(dir, 'env')}'\nexit 1\n`, { mode: 0o755 });
      await expect(start({ decode: undefined, ffmpeg }).engine(recording(1))).rejects.toThrow('could not read');
      const seen = readFileSync(join(dir, 'env'), 'utf8');
      expect(seen).toContain('PATH=');
      expect(seen).not.toContain('not-a-real');
      rmSync(dir, { recursive: true });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('ends the child after its idle time', async () => {
    const { engine, pid } = start({ idleMs: 20 });
    await engine(recording(1));
    await vi.waitFor(() => expect(alive(pid())).toBe(false));
  });

  it('starts without the files, logs it once, and says that voice is not available', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'speech-none-'));
    expect(speechFilesReady(empty)).toBe(false);
    const { engine, lines, log } = start({ ready: () => speechFilesReady(empty) });
    expect(engine.down!()).toBe(true);
    await expect(engine(recording(1))).rejects.toBeInstanceOf(SttUnavailable);
    await expect(engine(recording(1))).rejects.toBeInstanceOf(SttUnavailable);
    expect(lines.filter((line) => line.includes('speech_files_missing'))).toHaveLength(1);
    expect(log()).toEqual([]);
    // A file that is there but is not the pinned one counts as missing, and none of it runs.
    writeFileSync(join(empty, 'tinyasr-relaxed.wasm'), 'not the pinned file');
    expect(() => loadEngine(empty)).toThrow(SpeechFilesWrong);
    const wrong = start();
    await expect(wrong.engine(recording(7))).rejects.toThrow('missing');
    await expect(wrong.engine(recording(7))).rejects.toBeInstanceOf(SttUnavailable);
    expect(wrong.lines.filter((line) => line.includes('speech_files_missing'))).toHaveLength(1);
    rmSync(empty, { recursive: true });
  });

  it('says that voice is not available without ffmpeg', async () => {
    const { engine } = start({ decode: undefined, ffmpeg: '/nonexistent/ffmpeg' });
    await expect(engine(recording(1))).rejects.toBeInstanceOf(SttUnavailable);
    // An mp4 whose index holds boxes in boxes without end is taken as unreadable.
    const box = (type: string, body: Buffer): Buffer => {
      const head = Buffer.alloc(8);
      head.writeUInt32BE(8 + body.length);
      head.write(type, 4, 'latin1');
      return Buffer.concat([head, body]);
    };
    const depth = 100_000;
    const nest = Buffer.alloc(depth * 8);
    for (let level = 0; level < depth; level += 1) {
      nest.writeUInt32BE((depth - level) * 8, level * 8);
      nest.write('trak', level * 8 + 4, 'latin1');
    }
    const deep = Buffer.concat([box('ftyp', Buffer.alloc(4)), box('mdat', Buffer.alloc(4)), box('moov', nest)]);
    expect(faststart(deep)).toBe(deep);
  });
});

describe('what the engine hears', () => {
  it('writes the new Uzbek letters as people do', () => {
    expect(uzbekLetters('Öğil şahar, çoy! Şimol ÇOY IŞ, 5 ta.')).toBe('Oʻgʻil shahar, choy! Shimol CHOY ISH, 5 ta.');
  });

  it('reads in the language tinylid is sure of, else in two, and keeps the fuller reading', () => {
    expect(languagesToRead({ uz: 0.9, ru: 0.05, de: 0, en: 0 }).map((g) => g.language)).toEqual(['uz']);
    expect(languagesToRead({ uz: 0.3, ru: 0.5, de: 0, en: 0.1 }).map((g) => g.language)).toEqual(['ru', 'uz']);
    expect(betterReading({ text: '' }, { text: 'salom' }).text).toBe('salom');
    expect(betterReading({ text: 'salom hamma' }, { text: 'salem hammer now' }).text).toBe('salom hamma');
  });

  it('takes a recording for another language only when the likeliest is none of the four and they are under half', () => {
    expect(isOtherLanguage({ uz: 0.1, ru: 0.1, de: 0, en: 0, ar: 0.8 })).toBe(true);
    expect(isOtherLanguage({ uz: 0.3, ru: 0.21, de: 0, en: 0, tt: 0.4 })).toBe(false);
    expect(isOtherLanguage({ uz: 0.3, ru: 0, de: 0, en: 0, tt: 0.2, kk: 0.2 })).toBe(false);
  });

  const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
  it.skipIf(!ffmpeg)('reads an mp4 with its index at the end through a pipe', () => {
    const dir = mkdtempSync(join(tmpdir(), 'speech-mp4-'));
    const file = join(dir, 'tail.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=20', '-c:a', 'aac', file]);
    const read = (bytes: Uint8Array) => spawnSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-f', 's16le', '-ac', '1', '-ar', '16000', 'pipe:1'], { input: bytes, maxBuffer: 1e8 }).stdout.length;
    const bytes = readFileSync(file);
    expect(read(bytes)).toBe(0);
    expect(read(faststart(bytes))).toBeGreaterThan(19 * 32_000);
    expect(faststart(Buffer.from('OggS not an mp4'))).toEqual(Buffer.from('OggS not an mp4'));
    rmSync(dir, { recursive: true });
  });
});
