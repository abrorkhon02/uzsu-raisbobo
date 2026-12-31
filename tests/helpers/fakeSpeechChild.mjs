// The speech engine's child process with a fake engine. The first sample of a recording says what it does; the folder
// given as its argument takes a log of what happened.
import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
const note = (line) => appendFileSync(join(dir, 'log'), `${line}\n`);
note(`pid ${process.pid}`);

process.on('message', ({ id, pcm }) => {
  const what = pcm[0];
  note(`got ${what}`);
  const answer = () => {
    note(`answered ${what}`);
    process.send({ id, text: `heard ${what}`, language: 'uz' });
  };
  if (what === 2) return; // never answers
  if (what === 3) process.exit(1);
  if (what === 5) return void process.send({ id, text: '', other: true });
  if (what === 6) return void process.send({ id, text: Object.keys(process.env).sort().join(' ') });
  if (what === 7) return void process.send({ id, failed: true, wrongFiles: true });
  if (what === 8) {
    // Answers, then breaks: the channel is gone and the process stays.
    setInterval(() => undefined, 1000);
    process.removeAllListeners('disconnect');
    return void process.send({ id, text: `heard ${what}` }, () => process.disconnect());
  }
  if (what === 4) {
    // Held until the test lets it go.
    const waiting = setInterval(() => {
      if (!existsSync(join(dir, 'go'))) return;
      clearInterval(waiting);
      answer();
    }, 5);
    return;
  }
  answer();
});
process.on('disconnect', () => process.exit(0));
