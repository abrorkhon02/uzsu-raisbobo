import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GrammyError } from 'grammy';
import { afterEach, describe, expect, it } from 'vitest';
import { stickerPack, type StickerApi } from '../../scripts/sticker-pack';
import { loadStickers } from '../../src/stickers/config';

const made: string[] = [];
const folder = (files: Record<string, string | Buffer>): string => {
  const dir = mkdtempSync(join(tmpdir(), 'stickers-'));
  made.push(dir);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
};
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const load = (content: string) => loadStickers(join(folder({ 'stickers.json': content }), 'stickers.json'));

describe('config/stickers.json', () => {
  it('names nothing when it is absent or empty, and leaves out a moment with an empty id', () => {
    expect([loadStickers(join(folder({}), 'stickers.json')), load(' \n'), load('{}'), load('{"pack":"","stickers":{"done":"","tea":"F-tea"}}')]).toEqual([null, null, { stickers: {} }, { stickers: { tea: 'F-tea' } }]);
  });

  it.each([
    ['is not JSON', '{', 'is not valid JSON'],
    ['names a moment that does not exist', '{"stickers":{"lunch":"F"}}', 'lunch'],
    ['gives a file id with a space', '{"stickers":{"done":"a b"}}', 'stickers.done'],
  ])('stops the start when it %s', (_, content, said) => {
    expect(() => load(content)).toThrow(said);
  });
});

describe('the script of the sticker pack', () => {
  const LIST = JSON.stringify([
    { name: 'done', emoji: '🎉', moment: 'done' },
    { name: 'cat', emoji: '🐈' },
  ]);
  /** The part of a WebM that tells how long one picture stands, in nanoseconds. */
  const webm = (hex: string) => Buffer.from(`1a45dfa323e38384${hex}`, 'hex');
  const SMOOTH = webm('01fca055');
  const files = (): string => folder({ 'stickers.json': LIST, 'done.webm': SMOOTH, 'cat.webm': SMOOTH });

  /** A Bot API that keeps one set in memory. */
  function fakeApi(existing: string[] | null) {
    let set = existing;
    const calls: unknown[][] = [];
    const api = {
      getMe: () => Promise.resolve({ username: 'test_bot' }),
      getStickerSet: () =>
        set === null
          ? Promise.reject(new GrammyError('x', { ok: false, error_code: 400, description: 'Bad Request: STICKERSET_INVALID' }, 'getStickerSet', {}))
          : Promise.resolve({ stickers: set.map((file_id) => ({ file_id })) }),
      createNewStickerSet: (owner: number, name: string, title: string, stickers: { format: string; emoji_list: string[] }[]) => {
        calls.push(['create', owner, name, title, stickers.map((each) => `${each.format} ${each.emoji_list.join('')}`)]);
        set = stickers.map((_, at) => `new-${at}`);
        return Promise.resolve(true);
      },
      addStickerToSet: () => {
        calls.push(['add']);
        set!.push(`added-${set!.length}`);
        return Promise.resolve(true);
      },
      replaceStickerInSet: (_owner: number, _name: string, old: string) => {
        calls.push(['replace', old]);
        set![set!.indexOf(old)] = `replaced-${old}`;
        return Promise.resolve(true);
      },
    } as unknown as StickerApi;
    return { api, calls };
  }

  async function run(args: string[], existing: string[] | null = null) {
    const fake = fakeApi(existing);
    const lines: string[] = [];
    const tokens: string[] = [];
    await stickerPack([files(), '--pack', 'rais', ...args], { BOT_TOKEN: '123:SECRET' }, (line) => lines.push(line), (token) => (tokens.push(token), fake.api));
    return { lines, calls: fake.calls, tokens };
  }

  it('only lists what it would send without --apply, and makes no client', async () => {
    const { lines, calls, tokens } = await run([]);

    expect([lines, calls, tokens]).toEqual([['Dry run: nothing is sent. Pack rais_by_<bot>, title "Rais".', '1. done.webm 🎉 done', '2. cat.webm 🐈 (no moment)'], [], []]);
  });

  it.each([
    ['20 pictures a second', webm('02faf080')],
    ['no word on its speed', Buffer.from('a')],
  ])('refuses a sticker with %s', async (_, cat) => {
    const dir = folder({ 'stickers.json': LIST, 'done.webm': SMOOTH, 'cat.webm': cat });

    await expect(stickerPack([dir, '--pack', 'rais'], {}, () => {})).rejects.toThrow('stickers.json, sticker 2: cat.webm has fewer than 30 pictures a second');
  });

  it('creates the pack with video stickers and prints the config, without the token', async () => {
    const { lines, calls } = await run(['--owner', '42', '--title', 'Rais Bobo', '--apply']);

    expect(calls).toEqual([['create', 42, 'rais_by_test_bot', 'Rais Bobo', ['video 🎉', 'video 🐈']]]);
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([{ pack: 'rais_by_test_bot', stickers: { done: 'new-0' } }]);
    expect(lines.join('')).not.toContain('SECRET');
  });

  it('updates a pack that exists, place by place, and adds the rest', async () => {
    const { lines, calls } = await run(['--owner', '42', '--apply'], ['old-0']);

    expect(calls).toEqual([['replace', 'old-0'], ['add']]);
    expect(JSON.parse(lines[0]!)).toEqual({ pack: 'rais_by_test_bot', stickers: { done: 'replaced-old-0' } });
  });
});
