// What the sheets with a form share, those of a skill and of a routine: the frame that comes from the bottom on a phone
// and stands in the middle of a wide window, the way it leaves, and the microphone that writes into a field.

import { icon, keepsVertical } from './common.js?v=7b3fe16f990a';
import { CALM_MS, enterSheet, spendTap, wayOut } from './motion.js?v=3b9f05f6c709';
import { sheetPull } from './sheet.js?v=35121cd8a32a';
import { micLine, openRecording, voiceRefusalLine, voiceType } from './voice.js?v=4a66dd4788a6';

/** What a sentence of a skill or a routine holds at most, in characters. */
export const TEXT_MAX = 1000;
/** A tap on the dimmed page this soon after the sheet opened is the second half of a double tap on what opened it. */
const DOUBLE_TAP_MS = 400;
const SVG_NS = 'http://www.w3.org/2000/svg';

export function make(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

/** An icon of the page's sprite. */
export function glyph(name, size) {
  const tree = icon(name, size);
  const svg = document.createElementNS(SVG_NS, 'svg');
  for (const [attr, value] of Object.entries(tree.attrs)) svg.setAttribute(attr, value);
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

export const cut = (value, most) => [...value].slice(0, most).join('');
export const stateOf = ({ status, body }) => (status === 200 ? body?.state : null);

/**
 * The microphone of `field`: `button` is null where the browser cannot record, `idle()` whether nothing is under way.
 * `calls.voice` turns a recording into words, which go behind what stands in the field. `tell(words)` says what went
 * wrong, `changed()` runs when the state or the field changes, and `drop()` ends it with its sheet.
 */
export function dictation({ calls, newId, field, tell, changed }) {
  const type = voiceType();
  const button = type === null ? null : make('button', { type: 'button', class: 'sk-mic' });
  let state = 'idle';
  let recording = null;
  let dropped = false;

  const paint = () => {
    if (button === null) return;
    button.textContent = '';
    button.append(state === 'recording' ? make('i', { class: 'sk-stop', 'aria-hidden': 'true' }) : state === 'hearing' ? make('span', { class: 'spin', 'aria-hidden': 'true' }) : glyph('mic', 22));
    button.setAttribute('aria-label', state === 'recording' ? 'Stop recording' : 'Record voice message');
    button.disabled = state === 'opening' || state === 'hearing';
    button.classList.toggle('rec', state === 'recording');
  };

  const set = (next) => {
    state = next;
    paint();
    changed();
  };

  const hear = async () => {
    const mine = recording;
    if (mine === null) return;
    recording = null;
    set('hearing');
    const made = await mine.finish();
    const heard = await calls.voice(made.blob, newId(), made.type);
    if (dropped) return;
    set('idle');
    if (stateOf(heard) !== 'heard' || typeof heard.body.transcript !== 'string') return tell(voiceRefusalLine(heard.body?.reason));
    const before = field.value.trimEnd();
    field.value = cut([before, heard.body.transcript.trim()].filter((part) => part !== '').join(' '), TEXT_MAX);
    changed();
  };

  const record = async () => {
    if (state === 'recording') return hear();
    if (state !== 'idle') return;
    tell('');
    set('opening');
    let opened;
    try {
      opened = await openRecording(type, {
        onTick: () => {},
        // The longest recording, or a page put away, stops it without a tap.
        onStop: () => {
          if (!dropped && recording !== null) void hear();
        },
      });
    } catch (error) {
      if (dropped) return;
      set('idle');
      tell(micLine(error?.name));
      return;
    }
    if (dropped) return opened.cancel();
    recording = opened;
    set('recording');
    if (opened.stopped()) void hear();
  };

  paint();
  return {
    button,
    idle: () => state === 'idle',
    press: () => void record(),
    drop: () => {
      dropped = true;
      recording?.cancel();
      recording = null;
    },
  };
}

/**
 * The frame of a sheet named `title` around `content`. `close()` asks to leave, by its x, the dimmed page or a pull, with
 * how a pulled one goes; `leave(exit)` then takes it off. It stands above the keyboard where that lies over the page.
 * A `corner` stands where the x would, and does what its maker says.
 */
export function sheetFrame({ root, title, content, reduced, webApp, close, cls = '', corner = null }) {
  const x = corner ?? make('button', { type: 'button', class: 'sh-x', 'aria-label': 'Close' }, glyph('close', 18));
  const sheet = make(
    'div',
    { class: `sheet skill entering${cls === '' ? '' : ` ${cls}`}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1' },
    make('span', { class: 'grab', 'aria-hidden': 'true' }),
    make('header', { class: 'sh-h' }, make('div', { class: 'sh-tt' }, make('h2', {}, title)), x),
    content,
  );
  const scrim = make('div', { class: 'scrim entering' });
  const layer = make('div', { class: 'sk-layer' }, scrim, sheet);
  let gone = false;
  const openedAt = Date.now();

  // The page's own handlers hear nothing of the sheet: they would close what stands beneath it.
  layer.addEventListener('pointerdown', (event) => event.stopPropagation());
  layer.addEventListener('click', (event) => {
    event.stopPropagation();
    // The keyboard's clicks have no count.
    if (event.detail > 0 && event.target === scrim && Date.now() - openedAt < DOUBLE_TAP_MS) return;
    if (!gone && (event.target === scrim || (corner === null && event.target.closest('button') === x))) close();
  });
  root.append(layer);
  enterSheet(scrim, sheet);

  const port = globalThis.visualViewport;
  const fit = () => layer.style.setProperty?.('--kb', `${Math.max(0, Math.round(globalThis.innerHeight - port.height - port.offsetTop))}px`);
  if (port !== undefined && port !== null) {
    for (const type of ['resize', 'scroll']) port.addEventListener(type, fit);
    fit();
  }
  const grip = sheetPull({
    root: layer,
    head: '.sh-h, .grab',
    open: () => (gone ? null : { sheet, scrim }),
    reduced,
    taken: () => sheet.classList.remove('entering', 'held'),
    close: (exit) => close(exit),
  });
  keepsVertical(webApp, true, 'skill');

  const leave = (exit) => {
    gone = true;
    spendTap(root);
    grip.drop();
    for (const type of ['resize', 'scroll']) port?.removeEventListener?.(type, fit);
    keepsVertical(webApp, false, 'skill');
    const way = exit ?? wayOut();
    const ms = reduced() ? CALM_MS : way.duration;
    // It leaves from where it stands: under a finger, or halfway in.
    for (const node of [sheet, scrim]) {
      const { transform, opacity } = globalThis.getComputedStyle?.(node) ?? {};
      if (transform !== undefined) node.style.setProperty?.('--sheet-from', transform);
      if (opacity !== undefined) node.style.setProperty?.('--scrim-from', opacity);
      node.style.setProperty?.('--sheet-ms', `${Math.round(ms)}ms`);
      node.style.setProperty?.('--sheet-ease', way.easing);
      node.style.transform = node.style.opacity = '';
      node.classList.remove('entering', 'held');
      node.classList.add('leaving');
    }
    layer.inert = true;
    window.setTimeout(() => layer.remove(), ms);
  };

  return {
    layer,
    sheet,
    leave,
    /** The controls in order, for the page to hold Tab inside. */
    stops: () => [...sheet.querySelectorAll('button, input, textarea')].filter((node) => !node.disabled && !node.hidden),
  };
}
