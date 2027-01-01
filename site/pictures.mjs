// Makes the painted pictures of the Mini App from a folder of PNG files with a clear ground, 1024 x 1024.
//
//   node site/pictures.mjs <folder>
//
// Only the names of the table below are read, and only those that stand in the folder are made anew. Each picture is cut
// to its paint and saved in the sizes its places need; the shapes of the place pictures are written into chat.css, and
// the version stamps are set. Needs `cwebp` (brew install webp).

import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync, inflateSync } from 'node:zlib';

const root = path.dirname(fileURLToPath(import.meta.url));
const assets = path.join(root, 'chat/assets');
const CSS = path.join(assets, 'chat.css');

/** The most a picture of a tile, a team or a profile object may weigh; an emblem, which is larger, may weigh more. */
const LIMIT = 25_000;

/** Per name of a source: the files made of it. `square` centres the paint on a square, for the places that expect one. */
const team = (file) => [{ file: `team-${file}.webp`, side: 300, square: true, limit: LIMIT }];
const emblem = (name) => [{ file: `emblem-${name}.webp`, side: 576, square: true, limit: 45_000 }];
const place = (name) => [
  { file: `tile-${name}.webp`, side: 300, limit: LIMIT, shape: name },
  { file: `tile-${name}-s.webp`, side: 156, limit: LIMIT },
];
const profile = (name) => [{ file: `tile-${name}.webp`, side: 240, limit: LIMIT }];
const PICTURES = {
  leadership: team('leadership'),
  operations: team('operations'),
  infocom: team('infocom'),
  finance: team('finance-coop'),
  it: team('it'),
  strategy: team('strategy'),
  global: emblem('global'),
  germany: emblem('germany'),
  uk: emblem('uk'),
  ...Object.fromEntries(['people', 'tasks', 'pages', 'questions', 'skills', 'feedback', 'news'].map((name) => [name, place(name)])),
  ...Object.fromEntries(['details', 'routines', 'reminders', 'memory'].map((name) => [name, profile(name)])),
};

/** The pixels of an 8-bit RGBA PNG without interlacing. */
function decode(file) {
  const data = readFileSync(file);
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  if (data[24] !== 8 || data[25] !== 6 || data[28] !== 0) throw new Error(`${file}: needs an 8-bit RGBA PNG without interlacing`);
  const parts = [];
  for (let at = 8; at < data.length; at += 12 + data.readUInt32BE(at)) {
    if (data.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(data.subarray(at + 8, at + 8 + data.readUInt32BE(at)));
  }
  const raw = inflateSync(Buffer.concat(parts));
  const line = width * 4;
  const pixels = Buffer.alloc(line * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (line + 1)];
    for (let x = 0; x < line; x++) {
      const left = x >= 4 ? pixels[y * line + x - 4] : 0;
      const up = y > 0 ? pixels[(y - 1) * line + x] : 0;
      const corner = x >= 4 && y > 0 ? pixels[(y - 1) * line + x - 4] : 0;
      const guess = left + up - corner;
      const [a, b, c] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - corner)];
      const paeth = a <= b && a <= c ? left : b <= c ? up : corner;
      const added = [0, left, up, (left + up) >> 1, paeth][filter];
      pixels[y * line + x] = (raw[y * (line + 1) + 1 + x] + added) & 0xff;
    }
  }
  return { width, height, pixels };
}

/** The box the paint fills. */
function paintBox({ width, height, pixels }, file) {
  let [left, top, right, bottom] = [width, height, 0, 0];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (pixels[(y * width + x) * 4 + 3] <= 40) continue;
      [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x + 1), Math.max(bottom, y + 1)];
    }
  }
  if (right === 0) throw new Error(`${file}: nothing is painted`);
  return { left, top, width: right - left, height: bottom - top };
}

const chunk = (type, body) => {
  const typed = Buffer.concat([Buffer.from(type, 'latin1'), body]);
  const out = Buffer.alloc(typed.length + 8);
  out.writeUInt32BE(body.length, 0);
  typed.copy(out, 4);
  out.writeUInt32BE(crc32(typed), typed.length + 4);
  return out;
};

/** A PNG of the box, in the middle of a clear canvas of the given size. */
function cut(image, box, width, height) {
  const line = width * 4 + 1;
  const raw = Buffer.alloc(line * height);
  const [dx, dy] = [(width - box.width) >> 1, (height - box.height) >> 1];
  for (let y = 0; y < box.height; y++) {
    const from = ((box.top + y) * image.width + box.left) * 4;
    image.pixels.copy(raw, (dy + y) * line + 1 + dx * 4, from, from + box.width * 4);
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const folder = process.argv[2];
if (folder === undefined) throw new Error('usage: node site/pictures.mjs <folder of 1024 px PNG files>');
const found = Object.keys(PICTURES).filter((name) => existsSync(path.join(folder, `${name}.png`)));
if (found.length === 0) throw new Error(`${folder}: none of ${Object.keys(PICTURES).join(', ')} as .png`);

const work = mkdtempSync(path.join(tmpdir(), 'pictures-'));
let css = readFileSync(CSS, 'utf8');
try {
  for (const name of found) {
    const source = path.join(folder, `${name}.png`);
    const image = decode(source);
    const box = paintBox(image, source);
    const long = Math.max(box.width, box.height);
    for (const { file, side, square, limit, shape } of PICTURES[name]) {
      const prepared = path.join(work, `${name}.png`);
      writeFileSync(prepared, square ? cut(image, box, long, long) : cut(image, box, box.width, box.height));
      const size = square || box.width >= box.height ? [side, 0] : [0, side];
      const target = path.join(assets, file);
      let quality = 86;
      do {
        execFileSync('cwebp', ['-quiet', '-q', String(quality), '-alpha_q', '90', '-m', '6', '-resize', ...size.map(String), prepared, '-o', target]);
        quality -= 8;
      } while (limit !== undefined && statSync(target).size > limit && quality > 30);
      process.stdout.write(`${file.padEnd(26)} ${String(statSync(target).size).padStart(6)} bytes\n`);
      if (shape === undefined) continue;
      // The stylesheet names the shorter side as a part of the longer one.
      const ratio = (part) => String(Math.round((part / long) * 1000) / 1000).replace(/^0/, '');
      const sides = box.width < box.height ? `--aw:${ratio(box.width)};` : box.width > box.height ? `--ah:${ratio(box.height)};` : '';
      css = css.replace(new RegExp(`(\\.art-${shape}\\{)(?:--a[wh]:[\\d.]+;)*(?=background-image)`), `$1${sides}`);
    }
  }
  writeFileSync(CSS, css);
} finally {
  rmSync(work, { recursive: true, force: true });
}
execFileSync(process.execPath, [path.join(root, 'stamp.mjs')], { stdio: 'inherit' });
execFileSync(process.execPath, [path.join(root, 'stamp.mjs'), '--check'], { stdio: 'inherit' });
