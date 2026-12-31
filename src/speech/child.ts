/**
 * The child process of the speech engine: WebAssembly runs here, so that a recording being read never blocks the bot and
 * its memory goes back to the server when the process ends. It reads one recording at a time, as the parent sends them.
 */
import { loadEngine } from './engine';
import { SpeechFilesWrong } from './files';
import type { ChildAnswer, ChildRequest } from './tinyasr';

const dir = process.argv[2]!;
let read: ReturnType<typeof loadEngine> | undefined;

process.on('message', ({ id, pcm }: ChildRequest) => {
  let answer: ChildAnswer;
  try {
    read ??= loadEngine(dir);
    answer = { id, ...read(pcm) };
  } catch (error) {
    // Nothing of the recording or its text may reach a log: the parent learns only that it failed, and whether a file is wrong.
    answer = { id, failed: true, ...(error instanceof SpeechFilesWrong ? { wrongFiles: true } : {}) };
  }
  process.send!(answer);
});
process.on('disconnect', () => process.exit(0));
