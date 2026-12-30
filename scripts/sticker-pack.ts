/**
 * Makes or updates the sticker pack of the bot from a folder of video stickers, and prints what belongs in
 * config/stickers.json. A dry run unless --apply is given: then nothing is sent and no token is read.
 *
 *   node --env-file=.env scripts/sticker-pack.ts <folder> --pack <name> --title <title> --owner <telegram user id> [--apply]
 *
 * The folder holds the .webm files (VP9, one side 512 px, 30 pictures a second, at most 3 s and 256 KB, no sound) and stickers.json, a list
 * in the order of the pack: [{ "name": "done", "emoji": "🎉", "moment": "done" }]. `name` is the file without .webm;
 * `moment` may be left out. In a pack that exists, the list replaces the stickers place by place and adds the rest.
 */
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Api, GrammyError, HttpError, InputFile } from 'grammy';
import type { StickerMoment } from '../src/stickers/config';

const MOMENTS: Record<StickerMoment, true> = { done: true, tea: true, reminder: true, sleeping: true, thinking: true, no_connection: true, peek: true };
const MAX_BYTES = 256 * 1024;
/** 30 pictures a second, the most Telegram takes: fewer look jerky. In nanoseconds a picture, with room for rounding. */
const MAX_PICTURE_NS = 33_400_000;
/** What one new set may start with. */
const MAX_STICKERS = 50;

interface Entry {
  name: string;
  emoji: string;
  moment?: StickerMoment;
}

export type StickerApi = Pick<Api, 'getMe' | 'getStickerSet' | 'createNewStickerSet' | 'addStickerToSet' | 'replaceStickerInSet'>;

/** How long the video track of a WebM shows one picture (its DefaultDuration), in nanoseconds; null when it does not say. */
function pictureTime(file: string): number | null {
  const bytes = readFileSync(file);
  const at = bytes.indexOf(Buffer.from([0x23, 0xe3, 0x83]));
  const length = at < 0 ? 0 : (bytes[at + 3] ?? 0) & 0x7f;
  return length < 1 || length > 6 || at + 4 + length > bytes.length ? null : bytes.readUIntBE(at + 4, length);
}

function readList(folder: string): Entry[] {
  const raw: unknown = JSON.parse(readFileSync(join(folder, 'stickers.json'), 'utf8'));
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_STICKERS) throw new Error(`stickers.json: a list of 1 to ${MAX_STICKERS} stickers`);
  const moments = new Set<string>();
  return raw.map((each: unknown, at) => {
    const { name, emoji, moment } = (each ?? {}) as Record<string, unknown>;
    const wrong = (what: string): Error => new Error(`stickers.json, sticker ${at + 1}: ${what}`);
    if (typeof name !== 'string' || !/^[\w-]{1,64}$/.test(name)) throw wrong('a name of letters, digits, - and _');
    if (typeof emoji !== 'string' || emoji.trim() === '') throw wrong('an emoji');
    if (moment !== undefined) {
      if (typeof moment !== 'string' || !Object.hasOwn(MOMENTS, moment)) throw wrong(`a moment of ${Object.keys(MOMENTS).join(', ')}, or none`);
      if (moments.has(moment)) throw wrong(`the moment ${moment} a second time`);
      moments.add(moment);
    }
    if (statSync(join(folder, `${name}.webm`)).size > MAX_BYTES) throw wrong(`${name}.webm is over 256 KB`);
    const time = pictureTime(join(folder, `${name}.webm`));
    if (time === null || time > MAX_PICTURE_NS) throw wrong(`${name}.webm has fewer than 30 pictures a second`);
    return { name, emoji, ...(moment === undefined ? {} : { moment: moment as StickerMoment }) };
  });
}

const input = (folder: string, { name, emoji }: Entry) => ({ sticker: new InputFile(join(folder, `${name}.webm`)), format: 'video' as const, emoji_list: [emoji] });

export async function stickerPack(args: readonly string[], env: Record<string, string | undefined>, print: (line: string) => void, apiFor: (token: string) => StickerApi = (token) => new Api(token)): Promise<void> {
  const { values, positionals } = parseArgs({ args: [...args], allowPositionals: true, options: { pack: { type: 'string' }, title: { type: 'string' }, owner: { type: 'string' }, apply: { type: 'boolean' } } });
  const [folder] = positionals;
  const { pack, title = 'Rais', owner, apply } = values;
  if (folder === undefined || pack === undefined || !/^[A-Za-z](?:_?[A-Za-z0-9])*$/.test(pack)) throw new Error('usage: <folder> --pack <name> [--title <title>] --owner <telegram user id> [--apply]');
  const entries = readList(folder);
  if (apply !== true) {
    print(`Dry run: nothing is sent. Pack ${pack}_by_<bot>, title "${title}".`);
    for (const [at, { name, emoji, moment }] of entries.entries()) print(`${at + 1}. ${name}.webm ${emoji} ${moment ?? '(no moment)'}`);
    return;
  }
  const userId = Number(owner);
  if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error('--owner: the Telegram user id that owns the pack');
  const token = env.BOT_TOKEN;
  if (token === undefined || token === '') throw new Error('BOT_TOKEN is not set');
  const api = apiFor(token);
  const name = `${pack}_by_${(await api.getMe()).username}`;
  const set = async () => api.getStickerSet(name).catch((error: unknown) => {
    if (error instanceof GrammyError && /STICKERSET_INVALID/i.test(error.description)) return null;
    throw error;
  });
  const before = await set();
  if (before === null) await api.createNewStickerSet(userId, name, title, entries.map((entry) => input(folder, entry)));
  else {
    for (const [at, entry] of entries.entries()) {
      const old = before.stickers[at];
      if (old === undefined) await api.addStickerToSet(userId, name, input(folder, entry));
      else await api.replaceStickerInSet(userId, name, old.file_id, input(folder, entry));
    }
    if (before.stickers.length > entries.length) print(`Left in the pack beyond the list: ${before.stickers.length - entries.length}`);
  }
  const made = (await set())?.stickers ?? [];
  const stickers = Object.fromEntries(entries.flatMap(({ moment }, at) => (moment === undefined || made[at] === undefined ? [] : [[moment, made[at].file_id]])));
  print(JSON.stringify({ pack: name, stickers }, null, 2));
}

/* eslint-disable no-console -- a script run by hand prints its result */
if (process.argv[1]?.endsWith('sticker-pack.ts')) {
  stickerPack(process.argv.slice(2), process.env, (line) => console.log(line)).catch((error: unknown) => {
    // Telegram's description only: an error of the connection may quote the address, which holds the token.
    console.error(error instanceof GrammyError ? error.description : error instanceof Error && !(error instanceof HttpError) ? error.message : 'the call to Telegram failed');
    process.exitCode = 1;
  });
}
