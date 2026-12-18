// Builds the home page of rais.studentsunion.uz from the design source in site/.
// Runs at build time (`npm run build`); the server only reads the result.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { escapeText as esc } from '../format/html';
import { formatNoteDate, PATCH_NOTES, type PatchNote } from '../patchNotes';

export interface HomePage {
  html: string;
  /** CSP source expressions ('sha256-...') of the page's inline scripts, in document order. */
  scriptHashes: string[];
}

const TEMPLATE_FILE = 'index.src.html';
const FONT_DISPLAY_FILE = 'fonts/big-shoulders-display-800-latin.woff2';
const FONT_SANS_FILE = 'fonts/instrument-sans-400-latin.woff2';

const ROLES = [
  { name: 'Leadership', who: 'Executives' },
  { name: 'Officers', who: 'Members of exec groups, linked to Linear' },
  { name: 'Members', who: 'Anyone in a UzSU chat' },
] as const;

/** One row per ability: its label and, per role, the note of what the role gets or null when it gets nothing. */
const ROWS: ReadonlyArray<readonly [string, readonly [string | null, string | null, string | null]]> = [
  ['Answers from UzSU, the web and chat memory', ['', '', '200 questions a day']],
  ['Voice, photos and PDFs', ['', '', '10 voice messages a day']],
  ['Private reminders', ['', '', '']],
  ['Linear tasks and changes', ['All teams, on a card', 'Own teams, 20 changes a day', null]],
  ['Status rounds', ['All teams', 'Own teams', null]],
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
      const date = formatNoteDate(note.date);
      const repeated = date === previousDate;
      previousDate = date;
      const dateHtml = repeated ? `<span class="d vh">${date}</span>` : `<span class="d">${date}</span>`;
      const latest = index === 0 ? '<span class="latest">Latest</span>' : '';
      return `      <li><span class="node" aria-hidden="true"></span><details${index === 0 ? ' open' : ''}><summary><span class="v">${esc(note.version)}</span><span class="t">${esc(note.title)}${latest}</span>${dateHtml}<svg class="i chev" aria-hidden="true"><use href="#i-chev"/></svg></summary><ul class="items">${items}</ul></details></li>`;
    })
    .join('\n');
}

function rolesMatrix(): string {
  const switcher = ROLES.map((role, i) => `<button type="button" aria-pressed="${i === 0}">${role.name}</button>`).join('');
  const columns = ROLES.map(
    (role, i) =>
      `<span class="mcol" role="columnheader" data-c="${i}"><h3 class="card-h rname">${role.name}</h3><span class="who">${role.who}</span></span>`,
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

const INLINE_SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script>/g;

/**
 * The SHA-256 CSP source of every inline script. A script with attributes (an
 * external src, a type) is not covered by a plain hash, so it fails the build.
 */
export function inlineScriptHashes(html: string): string[] {
  const hashes: string[] = [];
  for (const match of html.matchAll(INLINE_SCRIPT)) {
    if ((match[1] ?? '').trim() !== '') throw new Error(`site: a <script> with attributes cannot be covered by a hash: <script${match[1] ?? ''}>`);
    hashes.push(`'sha256-${createHash('sha256').update(match[2] ?? '', 'utf8').digest('base64')}'`);
  }
  return hashes;
}

/** Fills the design source with the fonts, the roles matrix and the patch log, and hashes its inline scripts. */
export function buildHomePage(sourceDir: string, notes: readonly PatchNote[] = PATCH_NOTES): HomePage {
  const read = (file: string): Buffer => readFileSync(path.join(sourceDir, file));
  const template = read(TEMPLATE_FILE).toString('utf8');
  const html = template
    .replace('{{FONT_DISPLAY}}', () => read(FONT_DISPLAY_FILE).toString('base64'))
    .replace('{{FONT_SANS}}', () => read(FONT_SANS_FILE).toString('base64'))
    .replace('{{PATCH_LOG}}', () => patchLog(notes))
    .replace('{{ROLES}}', () => rolesMatrix())
    .replace('{{WAVE}}', () => waveform());
  const left = /\{\{[A-Z_]+\}\}/.exec(html);
  if (left !== null) throw new Error(`site: placeholder ${left[0]} was not filled`);
  const scriptHashes = inlineScriptHashes(html);
  if (scriptHashes.length === 0) throw new Error('site: the page has no inline script');
  return { html, scriptHashes };
}
