// The home page of rais.studentsunion.uz, built in memory from the design source in site/.
// The page is built once, cached, and its CSP hashes come from the template's own inline scripts.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { escapeText as esc } from '../format/html';
import { formatNoteDate, PATCH_NOTES, type PatchNote } from '../patchNotes';

export interface HomePage {
  html: string;
  csp: string;
}

const TEMPLATE_FILE = 'index.src.html';
const FONT_DISPLAY_FILE = 'fonts/big-shoulders-display-800-latin.woff2';
const FONT_SANS_FILE = 'fonts/instrument-sans-400-latin.woff2';

/** The repository's site/ directory, two levels above src/web or dist/web. */
const DEFAULT_SITE_DIR = path.resolve(__dirname, '../../site');

const ROLES = [
  { name: 'Leadership', who: 'Executives' },
  { name: 'Officers', who: 'Members of exec groups, linked to Linear' },
  { name: 'Members', who: 'Anyone in a UzSU chat' },
] as const;

/** One row per ability: its label and, per role, the note of what the role gets or null when it gets nothing. */
const ROWS: ReadonlyArray<readonly [string, readonly [string | null, string | null, string | null]]> = [
  ['Answers from UzSU, the web and chat memory', ['', '', '200 questions a day']],
  ['Voice, photos, PDFs and documents', ['', '', '10 voice messages a day']],
  ['Private reminders', ['', '', '']],
  ['Linear tasks and changes', ['Own teams, on a card', 'Own teams, on a card', 'Own teams, if linked']],
  ['Linear people, projects and views', ['Own teams, invites on a card', 'Own teams, read only', null]],
  ['Status rounds', ['Own teams', 'Own teams', null]],
  ['Polls, pins, chat reminders', ['On a card', null, null]],
  ['Notion pages, people register', ['On a card', null, null]],
];

const WAVE_HEIGHTS = [30, 52, 38, 70, 46, 84, 58, 36, 66, 92, 50, 40, 74, 60, 34, 80, 48, 62, 88, 42, 56, 72, 38, 64, 44, 78, 52, 36, 60, 46];

function icon(id: string): string {
  return `<span class="ic"><svg class="i" aria-hidden="true"><use href="#${id}"/></svg></span>`;
}

/** The patch log timeline, newest first, the newest open. */
function patchLog(notes: readonly PatchNote[]): string {
  let previousDate = '';
  return [...notes]
    .reverse()
    .map((note, index) => {
      const items = note.items.map((text) => `<li>${esc(text)}</li>`).join('');
      const date = esc(formatNoteDate(note.date));
      const repeated = date === previousDate;
      previousDate = date;
      const dateHtml = repeated ? `<span class="d vh">${date}</span>` : `<span class="d">${date}</span>`;
      const latest = index === 0 ? '<span class="latest">Latest</span>' : '';
      return `      <li><span class="node" aria-hidden="true"></span><details${index === 0 ? ' open' : ''}><summary><span class="v">${esc(note.version)}</span><span class="t">${esc(note.title)}${latest}</span>${dateHtml}<svg class="i chev" aria-hidden="true"><use href="#i-chev"/></svg></summary><ul class="items">${items}</ul></details></li>`;
    })
    .join('\n');
}

function rolesMatrix(): string {
  const switcher = ROLES.map((role, i) => `<button type="button" aria-pressed="${i === 0}">${esc(role.name)}</button>`).join('');
  const columns = ROLES.map(
    (role, i) =>
      `<span class="mcol" role="columnheader" data-c="${i}"><h3 class="card-h rname">${esc(role.name)}</h3><span class="who">${esc(role.who)}</span></span>`,
  ).join('\n        ');
  const rows = ROWS.map(([label, cells]) => {
    const html = cells
      .map((cell, i) =>
        cell === null
          ? `<span class="mcell no" role="cell" data-c="${i}">${icon('i-dash')}<span class="note"><span class="vh">Not available</span></span></span>`
          : `<span class="mcell yes" role="cell" data-c="${i}">${icon('i-check')}<span class="note">${esc(cell)}</span></span>`,
      )
      .join('');
    return `      <div class="mrow" role="row"><span class="mlbl" role="rowheader">${esc(label)}</span>${html}</div>`;
  }).join('\n');
  return `    <div class="matrix rv" data-sel="0" role="table" aria-label="Who can do what">
      <div class="mswitch" role="group" aria-label="Role">${switcher}</div>
      <div class="mhead" role="row">
        <span class="vh" role="columnheader">Ability</span>
        ${columns}
      </div>
${rows}
    </div>`;
}

function waveform(): string {
  return WAVE_HEIGHTS.map((h, i) => `<i style="--h:${h};--i:${i}"></i>`).join('');
}

const SCRIPT_OPEN = /<script\b([^>]*)>/gi;
const SCRIPT_CLOSE = /<\/script\s*>/i;
const SCRIPT_OPENING = /<script\b/gi;

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/**
 * The bodies of the document's inline scripts, newline-normalized. Script
 * matching is case-insensitive and accepts `</script >`; the opening tag must
 * be lowercase `<script>` with no attributes, and the number of `<script`
 * openings must equal the number of scripts parsed so no opening can skip the
 * hash list.
 */
function inlineScripts(html: string): string[] {
  const text = normalizeNewlines(html);
  const openings = (text.match(SCRIPT_OPENING) ?? []).length;
  const bodies: string[] = [];
  const open = new RegExp(SCRIPT_OPEN.source, 'gi');
  let match: RegExpExecArray | null;
  while ((match = open.exec(text)) !== null) {
    const tag = match[0];
    if (!tag.startsWith('<script')) throw new Error(`site: a script tag must be lowercase: ${tag}`);
    const attrs = match[1] ?? '';
    if (attrs.trim() !== '') throw new Error(`site: a <script> with attributes cannot be covered by a hash: ${tag}`);
    const from = open.lastIndex;
    const close = SCRIPT_CLOSE.exec(text.slice(from));
    if (close === null) throw new Error('site: unterminated <script> tag');
    bodies.push(text.slice(from, from + close.index));
    open.lastIndex = from + close.index + close[0].length;
  }
  if (openings !== bodies.length) throw new Error(`site: found ${openings} <script openings but hashed ${bodies.length}`);
  return bodies;
}

/** The SHA-256 CSP source of every inline script, in document order. */
function inlineScriptHashes(html: string): string[] {
  return inlineScripts(html).map((body) => `'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`);
}

/**
 * The CSP of the home page: its own inline scripts by hash and nothing else,
 * fonts and the favicon from data: URIs, no network, no framing.
 */
function homeCsp(scriptHashes: readonly string[]): string {
  return [
    "default-src 'none'",
    `script-src ${scriptHashes.join(' ')}`,
    "style-src 'unsafe-inline'",
    'font-src data:',
    'img-src data:',
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

function buildPage(siteDir: string, notes: readonly PatchNote[]): HomePage {
  const read = (file: string): Buffer => readFileSync(path.join(siteDir, file));
  const template = normalizeNewlines(read(TEMPLATE_FILE).toString('utf8'));
  const templateHashes = inlineScriptHashes(template);
  if (templateHashes.length === 0) throw new Error('site: the page has no inline script');

  const values: Record<string, string> = {
    FONT_DISPLAY: read(FONT_DISPLAY_FILE).toString('base64'),
    FONT_SANS: read(FONT_SANS_FILE).toString('base64'),
    PATCH_LOG: patchLog(notes),
    ROLES: rolesMatrix(),
    WAVE: waveform(),
  };

  // One pass over the template only: patch note text is inserted after it, so a
  // note that happens to contain `{{KEY}}` stays literal.
  const seen = new Set<string>();
  const html = template.replace(/\{\{([^{}]*)\}\}/g, (_whole, key: string) => {
    if (!Object.prototype.hasOwnProperty.call(values, key)) throw new Error(`site: unknown placeholder {{${key}}}`);
    seen.add(key);
    return values[key]!;
  });
  for (const key of Object.keys(values)) {
    if (!seen.has(key)) throw new Error(`site: placeholder {{${key}}} is missing from the template`);
  }

  const htmlHashes = inlineScriptHashes(html);
  if (htmlHashes.length !== templateHashes.length || htmlHashes.some((hash, i) => hash !== templateHashes[i])) {
    throw new Error('site: substitution changed the inline scripts');
  }
  return { html, csp: homeCsp(templateHashes) };
}

let cached: HomePage | null = null;

/**
 * The built home page, cached. `siteDir` and `notes` are parameters so tests can
 * pass a temp or missing directory and their own patch notes.
 */
export function homePage(siteDir?: string, notes?: readonly PatchNote[]): HomePage {
  const useCache = siteDir === undefined && notes === undefined;
  if (useCache && cached !== null) return cached;
  const page = buildPage(siteDir ?? DEFAULT_SITE_DIR, notes ?? PATCH_NOTES);
  if (useCache) cached = page;
  return page;
}
