import { fork, spawn, type ChildProcess } from 'node:child_process';
import { constants, setPriority } from 'node:os';
import { join } from 'node:path';
import type { Logger } from '../logger';
import { MAX_VOICE_SECONDS, SttOtherLanguage, SttOverloaded, SttStopped, SttTooLong, SttUnavailable, type Audio, type Transcriber, type Transcript } from '../model/transcribe';
import { SAMPLE_RATE, type Reading } from './engine';
import { faststart } from './faststart';
import { speechFilesReady } from './files';

/** What the parent sends the child, and what comes back. */
export interface ChildRequest {
  id: number;
  pcm: Float32Array;
}
export type ChildAnswer = { id: number } & (Reading | { failed: true; wrongFiles?: true });

/** How long the work on one recording may take, decoding and recognition together; the processes are killed after it. */
const WORK_MS = 60_000;
/** After this long without a recording the child ends and gives its memory back. */
const IDLE_MS = 5 * 60 * 1000;
/** Recordings that may wait behind the one being read; one more is refused. */
export const MAX_WAITING = 4;
/** One second over the longest voice message, so a longer recording still shows as too long. */
const MAX_DECODED_SECONDS = MAX_VOICE_SECONDS + 1;

export interface TinyAsrOptions {
  /** The folder of the pinned engine and model files. */
  dir: string;
  logger: Logger;
  /** Longest recording the decoded sound may have, in seconds: a longer one throws `SttTooLong` without asking the child. */
  maxSeconds?: number;
  /** Tests give their own child, decoder, ffmpeg, files check and times. */
  child?: string;
  ffmpeg?: string;
  decode?: (bytes: Uint8Array, signal: AbortSignal) => Promise<Float32Array>;
  ready?: () => boolean;
  workMs?: number;
  idleMs?: number;
}

export type TinyAsr = Transcriber & {
  /** Ends the child and ffmpeg and reads nothing more; for the bot's shutdown. */
  stop: () => void;
};

/** What the child and ffmpeg are started with: what they need to run, never the bot's settings or keys. */
function bareEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(['PATH', 'LD_LIBRARY_PATH', 'LANG', 'LC_ALL'].flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]])));
}

/** Decodes any recording to 16 kHz mono samples through pipes; no file is written. */
function decode(bytes: Uint8Array, ffmpeg: string, signal: AbortSignal): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    const args = ['-v', 'error', '-nostdin', '-threads', '1', '-protocol_whitelist', 'pipe', '-i', 'pipe:0', '-vn', '-sn', '-dn', '-t', String(MAX_DECODED_SECONDS), '-f', 'f32le', '-ac', '1', '-ar', String(SAMPLE_RATE), 'pipe:1'];
    // Prepared before ffmpeg starts, so that a failure here leaves no process behind.
    const input = faststart(bytes);
    const run = spawn(ffmpeg, args, { stdio: ['pipe', 'pipe', 'ignore'], env: bareEnv(), signal, killSignal: 'SIGKILL' });
    const out: Buffer[] = [];
    run.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    // ffmpeg may stop reading before the end (the length limit): the broken pipe says nothing.
    run.stdin.on('error', () => undefined);
    run.on('error', (error: NodeJS.ErrnoException) => reject(error.code === 'ENOENT' ? new SttUnavailable('ffmpeg is not installed') : new Error('ffmpeg did not finish')));
    run.on('close', (code) => {
      if (code !== 0) return reject(new Error('ffmpeg could not read the recording'));
      const all = Buffer.concat(out);
      resolve(new Float32Array(all.buffer.slice(all.byteOffset, all.byteOffset + (all.byteLength - (all.byteLength % 4)))));
    });
    run.stdin.end(input);
  });
}

/**
 * Speech to text by TinyASR on this server: one recording at a time, up to `MAX_WAITING` behind it, each with 60 s for
 * the work. The child starts with the first recording and ends when idle, when a recording runs over its time and when
 * it fails. Costs nothing. Throws `SttUnavailable` when the engine cannot run (files or ffmpeg missing, a crash),
 * `SttOverloaded` when the queue is full or the time is up, `SttStopped` when the engine was stopped meanwhile,
 * `SttOtherLanguage` for a recording it does not read and `SttTooLong` for one whose decoded sound is over `maxSeconds`.
 */
export function tinyAsrTranscriber(options: TinyAsrOptions): TinyAsr {
  const { dir, logger } = options;
  const childPath = options.child ?? join(__dirname, 'child.js');
  const ready = options.ready ?? (() => speechFilesReady(dir));
  const samplesOf = options.decode ?? ((bytes: Uint8Array, signal: AbortSignal) => decode(bytes, options.ffmpeg ?? 'ffmpeg', signal));
  let child: ChildProcess | undefined;
  let idle: NodeJS.Timeout | undefined;
  let jobs = 0;
  let last: Promise<unknown> = Promise.resolve();
  let id = 0;
  let stopped = false;
  /** The clock of the recording in work: aborting it ends its ffmpeg. */
  let working: AbortController | undefined;
  let toldWrongFiles = false;

  const drop = (): void => {
    child?.kill('SIGKILL');
    child = undefined;
  };

  const stop = (): void => {
    stopped = true;
    clearTimeout(idle);
    working?.abort();
    drop();
  };

  const start = (): ChildProcess => {
    const started = fork(childPath, [dir], { serialization: 'advanced', execArgv: ['--max-old-space-size=128'], stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: bareEnv() });
    // The bot comes first on the two cores.
    if (started.pid !== undefined) {
      try {
        setPriority(started.pid, constants.priority.PRIORITY_BELOW_NORMAL);
      } catch {
        // Not allowed here: it runs at the normal priority.
      }
    }
    const gone = (): void => {
      if (child === started) child = undefined;
    };
    started.on('exit', gone);
    started.on('disconnect', gone);
    started.on('error', gone);
    return started;
  };

  const recognize = (pcm: Float32Array, signal: AbortSignal): Promise<Reading> =>
    new Promise((resolve, reject) => {
      const running = (child ??= start());
      const job = (id += 1);
      const done = (settle: () => void): void => {
        running.off('message', answered);
        running.off('exit', crashed);
        running.off('disconnect', crashed);
        running.off('error', crashed);
        signal.removeEventListener('abort', late);
        settle();
      };
      const answered = (answer: ChildAnswer): void => {
        if (answer.id !== job) return;
        if ('failed' in answer) {
          drop();
          if (answer.wrongFiles === true && !toldWrongFiles) {
            toldWrongFiles = true;
            logger.error({ event: 'speech_files_missing' }, 'a speech file is not the pinned one: run scripts/fetch-speech.ts');
          }
          done(() => reject(new SttUnavailable(answer.wrongFiles === true ? 'the speech files are missing' : 'the speech engine failed')));
        } else if (answer.other === true) done(() => reject(new SttOtherLanguage()));
        else done(() => resolve({ text: answer.text, ...(answer.language === undefined ? {} : { language: answer.language }) }));
      };
      const crashed = (): void => {
        // A child whose channel is broken may still run: ended and forgotten here, so the next recording starts a new one.
        running.kill('SIGKILL');
        if (child === running) child = undefined;
        done(() => reject(new SttUnavailable('the speech engine stopped')));
      };
      const late = (): void => {
        drop();
        done(() => reject(stopped ? new SttStopped('the speech engine was stopped') : new SttOverloaded('speech-to-text timed out')));
      };
      running.on('message', answered);
      running.on('exit', crashed);
      running.on('disconnect', crashed);
      running.on('error', crashed);
      signal.addEventListener('abort', late);
      if (signal.aborted) return late();
      running.send({ id: job, pcm } satisfies ChildRequest, (error) => {
        if (error !== null) crashed();
      });
    });

  const work = async ({ bytes }: Audio): Promise<Transcript> => {
    if (stopped) throw new SttStopped('the speech engine was stopped');
    clearTimeout(idle);
    const began = performance.now();
    const clock = (working = new AbortController());
    const limit = setTimeout(() => clock.abort(), options.workMs ?? WORK_MS);
    try {
      const pcm = await samplesOf(bytes, clock.signal);
      if (options.maxSeconds !== undefined && pcm.length / SAMPLE_RATE > options.maxSeconds) throw new SttTooLong();
      const { text, language } = await recognize(pcm, clock.signal);
      return { text, engine: 'tinyasr', workMs: Math.round(performance.now() - began), ...(language === undefined ? {} : { language }), ...(pcm.length === 0 ? {} : { seconds: pcm.length / SAMPLE_RATE }) };
    } catch (error) {
      if (stopped) throw new SttStopped('the speech engine was stopped');
      // Decoding that the clock cut off fails in ffmpeg's own words.
      throw clock.signal.aborted ? new SttOverloaded('speech-to-text timed out') : error;
    } finally {
      clearTimeout(limit);
      // Ends an ffmpeg that outlived its recording, whatever went wrong.
      clock.abort();
      if (!stopped) {
        idle = setTimeout(drop, options.idleMs ?? IDLE_MS);
        idle.unref();
      }
    }
  };

  const transcribe = async (audio: Audio): Promise<Transcript> => {
    if (!ready()) throw new SttUnavailable('the speech files are missing');
    if (jobs > MAX_WAITING) throw new SttOverloaded('too many recordings are waiting');
    jobs += 1;
    const turn = last.then(() => work(audio));
    last = turn.catch(() => undefined);
    try {
      return await turn;
    } finally {
      jobs -= 1;
    }
  };

  if (!ready()) logger.error({ event: 'speech_files_missing' }, 'the speech files are missing: voice messages are not heard; run scripts/fetch-speech.ts');
  return Object.assign(transcribe, { free: true as const, down: () => !ready(), stop });
}
