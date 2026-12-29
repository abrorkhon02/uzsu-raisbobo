import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { ConfigError, describeIssues } from '../config';

// config/stickers.json: the sticker pack of the bot and which of its file ids stands for which moment. Optional, as is
// every moment in it: what is not named is never sent.

export const STICKERS_PATH = 'config/stickers.json';

/** The moments a sticker may belong to. `reminder`, `sleeping`, `thinking` and `no_connection` are reserved: nothing sends them. */
export const STICKER_MOMENTS = ['done', 'tea', 'reminder', 'sleeping', 'thinking', 'no_connection', 'peek'] as const;
export type StickerMoment = (typeof STICKER_MOMENTS)[number];

export interface StickerConfig {
  /** The short name of the pack, as in t.me/addstickers/<name>. */
  pack?: string;
  stickers: Partial<Record<StickerMoment, string>>;
}

const fileId = z.string().regex(/^[A-Za-z0-9_-]*$/, 'must be a Telegram file id').max(256);
const schema = z.strictObject({
  pack: z.string().regex(/^([A-Za-z]\w{0,63})?$/, 'must be the short name of a sticker pack').optional(),
  stickers: z.strictObject(Object.fromEntries(STICKER_MOMENTS.map((moment) => [moment, fileId.optional()])) as Record<StickerMoment, z.ZodOptional<typeof fileId>>).optional(),
});

/** An empty string names nothing, like a moment left out. */
export function parseStickers(raw: unknown): StickerConfig {
  const result = schema.safeParse(raw);
  if (!result.success) throw new ConfigError(`${STICKERS_PATH}: ${describeIssues(result.error)}`);
  const { pack, stickers = {} } = result.data;
  return { ...(pack ? { pack } : {}), stickers: Object.fromEntries(Object.entries(stickers).filter(([, id]) => id)) };
}

/** The file's contents, or null when it does not exist or is empty. A file that is present but invalid stops the start. */
export function loadStickers(path = STICKERS_PATH): StickerConfig | null {
  if (!existsSync(path)) return null;
  const text = readFileSync(path, 'utf8');
  if (text.trim() === '') return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ConfigError(`${STICKERS_PATH}: is not valid JSON`);
  }
  return parseStickers(raw);
}

export const stickerPackLink = (config: StickerConfig | null): string | undefined => (config?.pack === undefined ? undefined : `https://t.me/addstickers/${config.pack}`);
