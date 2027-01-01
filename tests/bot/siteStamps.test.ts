import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// The version stamps of the Mini App files, checked on a copy of site/.

let copy: string | undefined;
afterEach(() => {
  if (copy !== undefined) rmSync(copy, { recursive: true, force: true });
});

/** A copy of site/ with its stamps written. */
function site(): string {
  copy = mkdtempSync(path.join(tmpdir(), 'site-stamps-'));
  cpSync(path.resolve(__dirname, '../../site'), copy, { recursive: true });
  expect(stamp().status).toBe(0);
  return copy;
}

const stamp = (...args: string[]): { status: number | null; stderr: string } => spawnSync(process.execPath, [path.join(copy!, 'stamp.mjs'), ...args], { encoding: 'utf8' });

const hashOf = (dir: string, name: string): string => createHash('sha256').update(readFileSync(path.join(dir, name))).digest('hex').slice(0, 12);

describe('node site/stamp.mjs', () => {
  it('gives every import of conversations.js the hash of that file, so it loads once', () => {
    const dir = site();
    const versions = ['chat.js', 'menu.js', 'thread.js'].map((name) => /conversations\.js\?v=([0-9a-f]{12})/.exec(readFileSync(path.join(dir, 'chat/assets', name), 'utf8'))?.[1]);
    const real = hashOf(dir, 'chat/assets/conversations.js');
    expect(versions).toEqual([real, real, real]);
  });

  it.each([
    ['--check', ['--check']],
    ['a writing run', []],
  ])('fails in %s on a stamp it does not write itself that is not the hash of its file', (_name, args) => {
    const dir = site();
    appendFileSync(path.join(dir, 'chat/assets/sync.js'), "// import './fold.js?v=000000000000';\n// import './motion.js?v=0';\n");
    const run = stamp(...args);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('chat/assets/sync.js -> fold.js, chat/assets/sync.js -> motion.js');
  });
});
