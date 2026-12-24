// The sheet of a skill: a name and what Rais should do, for a new one or one the person has. It comes from the bottom
// on a phone and stands in the middle of a wide window. What was typed and not saved stays for the visit, in memory only.

import { icon, keepsVertical } from './common.js?v=98a0073fd3a5';
import { CALM_MS, wayOut } from './motion.js?v=22ceab49f190';
import { sheetPull } from './sheet.js?v=f55b9ff539bd';
import { micLine, openRecording, voiceRefusalLine, voiceType } from './voice.js?v=c93610c956bb';

const NAME_MAX = 24;
/** What the sentence of a skill holds at most, in characters. */
export const TEXT_MAX = 1000;
const OUT_MS = 210;
const SVG_NS = 'http://www.w3.org/2000/svg';
const FAILED = 'That did not work. Try again.';
const FULL = '20 skills is the limit';
const TAKEN = 'Taken';

function make(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

/** An icon of the page's sprite. */
function glyph(name, size) {
  const tree = icon(name, size);
  const svg = document.createElementNS(SVG_NS, 'svg');
  for (const [attr, value] of Object.entries(tree.attrs)) svg.setAttribute(attr, value);
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

export const cut = (value, most) => [...value].slice(0, most).join('');
/** A name as the server keeps it: lower case, and what it cannot hold, a space among it, is nothing. */
const clean = (value) => cut(value.toLowerCase().replace(/[^\p{L}\p{M}\p{N}_-]/gu, ''), NAME_MAX);
const stateOf = ({ status, body }) => (status === 200 ? body?.state : null);

/**
 * `calls` saves, deletes and hears; `changed()` runs when the sheet opens or closes; `saved(name)` after a save, with
 * the name only for a new skill, which then stands in the field; `focus()` gives the focus back to the composer.
 */
export function skillSheet({ root, calls, say, toast, webApp, reduced, newId, changed, saved, focus }) {
  let view = null;
  /** The words of a new skill that was closed unsaved. */
  let kept = null;
  let serial = 0;

  const tell = (words) => {
    view.line.textContent = words;
    if (words !== '') say(words);
  };

  const mark = (taken) => {
    view.box.classList.toggle('err', taken);
    view.taken.hidden = !taken;
    view.name.setAttribute('aria-invalid', String(taken));
    if (taken) view.name.setAttribute('aria-describedby', view.taken.id);
    else view.name.removeAttribute('aria-describedby');
  };

  const check = () => {
    const { save, name, text, taken, busy, mic } = view;
    save.disabled = busy || !taken.hidden || mic !== 'idle' || clean(name.value) === '' || text.value.trim() === '';
  };

  const tidy = () => {
    const { name } = view;
    const next = clean(name.value);
    if (next === name.value) return;
    const caret = clean(name.value.slice(0, name.selectionStart ?? name.value.length)).length;
    name.value = next;
    name.setSelectionRange?.(caret, caret);
  };

  const paintMic = () => {
    const { micButton, mic } = view;
    if (micButton === null) return;
    micButton.textContent = '';
    micButton.append(mic === 'recording' ? make('i', { class: 'sk-stop', 'aria-hidden': 'true' }) : mic === 'hearing' ? make('span', { class: 'spin', 'aria-hidden': 'true' }) : glyph('mic', 22));
    micButton.setAttribute('aria-label', mic === 'recording' ? 'Stop recording' : 'Record voice message');
    micButton.disabled = mic === 'opening' || mic === 'hearing';
    micButton.classList.toggle('rec', mic === 'recording');
  };

  const setMic = (mic) => {
    view.mic = mic;
    paintMic();
    check();
  };

  /** Turns the recording into words behind what stands in the field. */
  const hear = async () => {
    const mine = view;
    const recording = mine.recording;
    if (recording === null) return;
    mine.recording = null;
    setMic('hearing');
    const made = await recording.finish();
    const heard = await calls.voice(made.blob, newId(), made.type);
    if (view !== mine) return;
    setMic('idle');
    if (stateOf(heard) !== 'heard' || typeof heard.body.transcript !== 'string') return tell(voiceRefusalLine(heard.body?.reason));
    const before = mine.text.value.trimEnd();
    mine.text.value = cut([before, heard.body.transcript.trim()].filter((part) => part !== '').join(' '), TEXT_MAX);
    check();
  };

  const record = async (type) => {
    const mine = view;
    if (mine.mic === 'recording') return hear();
    if (mine.mic !== 'idle') return;
    tell('');
    setMic('opening');
    let recording;
    try {
      recording = await openRecording(type, {
        onTick: () => {},
        // The longest recording, or a page put away, stops it without a tap.
        onStop: () => {
          if (view === mine && mine.recording !== null) void hear();
        },
      });
    } catch (error) {
      if (view !== mine) return;
      setMic('idle');
      tell(micLine(error?.name));
      return;
    }
    if (view !== mine) return recording.cancel();
    mine.recording = recording;
    setMic('recording');
    if (recording.stopped()) void hear();
  };

  /** `exit` is how a sheet that was pulled leaves; a saved or deleted skill keeps no words. */
  const shut = ({ exit, keep = true, back = true } = {}) => {
    const mine = view;
    if (mine === null) return;
    view = null;
    if (keep && mine.id === undefined) {
      const words = { name: mine.name.value, text: mine.text.value };
      kept = words.name === '' && words.text === '' ? null : words;
    }
    const recording = mine.recording;
    mine.recording = null;
    recording?.cancel();
    mine.grip.drop();
    mine.unwatch();
    keepsVertical(webApp, false, 'skill');
    const way = exit ?? wayOut(0, 0, OUT_MS);
    const ms = reduced() ? CALM_MS : way.duration;
    // It leaves from where it stands: under a finger, or halfway in.
    for (const node of [mine.sheet, mine.scrim]) {
      const { transform, opacity } = globalThis.getComputedStyle?.(node) ?? {};
      if (transform !== undefined) node.style.setProperty?.('--sheet-from', transform);
      if (opacity !== undefined) node.style.setProperty?.('--scrim-from', opacity);
      node.style.setProperty?.('--sheet-ms', `${Math.round(ms)}ms`);
      node.style.setProperty?.('--sheet-ease', way.easing);
      node.style.transform = node.style.opacity = '';
      node.classList.remove('entering');
      node.classList.add('leaving');
    }
    mine.layer.inert = true;
    window.setTimeout(() => mine.layer.remove(), ms);
    // What the page held behind the sheet is free before the focus goes back into it.
    changed();
    if (back) focus();
  };

  const keepSkill = async () => {
    const mine = view;
    tidy();
    check();
    if (mine.save.disabled) return;
    const name = clean(mine.name.value);
    mine.busy = true;
    mine.save.setAttribute('aria-busy', 'true');
    tell('');
    check();
    const words = { name, text: mine.text.value.trim() };
    let state = stateOf(await calls.skillSave({ id: mine.id, ...words }));
    // Deleted elsewhere in the meantime: the words on the sheet are saved as a new skill.
    if (state === 'gone') state = stateOf(await calls.skillSave(words));
    if (view !== mine) {
      if (state === 'ok') {
        if (mine.id === undefined) kept = null;
        saved(null);
      }
      return;
    }
    mine.busy = false;
    mine.save.removeAttribute('aria-busy');
    check();
    if (state === 'ok') {
      if (mine.id === undefined) kept = null;
      shut({ keep: false });
      saved(mine.id === undefined ? name : null);
      return;
    }
    if (state === 'taken') {
      mark(true);
      check();
      mine.name.focus({ preventScroll: true });
      say(TAKEN);
      return;
    }
    tell(state === 'full' ? FULL : FAILED);
  };

  /** A deleted skill is offered back as it was, with the times it ran at. */
  const offerBack = (skill, words) => {
    const offer = {
      words,
      stays: true,
      undo: async () => {
        const state = stateOf(await calls.skillSave(skill));
        if (state !== 'ok') return offerBack(skill, state === 'full' ? FULL : FAILED);
        saved(null);
        say('Restored');
      },
      closed: () => {},
    };
    toast.offer(offer, false);
  };

  const remove = async () => {
    const mine = view;
    if (mine.busy) return;
    mine.busy = true;
    mine.trash.disabled = true;
    tell('');
    check();
    const answer = await calls.skillDelete(mine.id);
    const state = stateOf(answer);
    // "gone": deleted elsewhere already, which is what was asked for.
    if (state === 'ok' || state === 'gone') {
      if (view === mine) shut({ keep: false });
      saved(null);
      offerBack({ ...mine.skill, schedule: answer.body.schedule ?? undefined }, `/${mine.skill.name} deleted`);
      return;
    }
    if (view !== mine) return;
    mine.busy = false;
    mine.trash.disabled = false;
    check();
    tell(FAILED);
  };

  /** Stands above the keyboard where it lies over the page and does not make it smaller. */
  const watchKeyboard = (layer) => {
    const port = globalThis.visualViewport;
    if (port === undefined || port === null) return () => {};
    const fit = () => layer.style.setProperty?.('--kb', `${Math.max(0, Math.round(globalThis.innerHeight - port.height - port.offsetTop))}px`);
    for (const type of ['resize', 'scroll']) port.addEventListener(type, fit);
    fit();
    return () => {
      for (const type of ['resize', 'scroll']) port.removeEventListener?.(type, fit);
    };
  };

  return {
    isOpen: () => view !== null,
    close: () => shut(),
    /** The controls in order, for the page to hold Tab inside; null while the sheet is closed. */
    stops: () => (view === null ? null : [...view.sheet.querySelectorAll('button, input, textarea')].filter((node) => !node.disabled)),
    /** A seed with an id edits that skill; without one its name and words fill a new one. */
    open(seed = {}) {
      if (view !== null) return;
      const { id } = seed;
      const fresh = id === undefined;
      const words = fresh ? { name: seed.name ?? kept?.name ?? '', text: seed.text ?? kept?.text ?? '' } : seed;
      const at = `sk${(serial += 1)}`;
      const type = voiceType();
      const title = fresh ? 'New skill' : 'Edit skill';

      const name = make('input', { id: `${at}-name`, maxlength: String(NAME_MAX), autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'next' });
      name.value = clean(words.name);
      const taken = make('span', { class: 'sk-taken', id: `${at}-taken` }, TAKEN);
      taken.hidden = true;
      const box = make('div', { class: 'sk-box sk-name' }, make('span', { class: 'sk-slash', 'aria-hidden': 'true' }, '/'), name, taken);
      const text = make('textarea', { id: `${at}-text`, rows: '3', maxlength: String(TEXT_MAX) });
      text.value = words.text;
      const micButton = type === null ? null : make('button', { type: 'button', class: 'sk-mic' });
      const line = make('p', { class: 'sk-line' });
      const trash = fresh ? null : make('button', { type: 'button', class: 'sk-trash', 'aria-label': `Delete /${seed.name}` }, glyph('trash', 20));
      const save = make('button', { type: 'submit', class: 'sk-save' }, 'Save');
      const form = make(
        'form',
        { class: 'sk-form', novalidate: '' },
        make(
          'div',
          { class: 'sk-body' },
          make('label', { class: 'sk-lab', for: `${at}-name` }, 'Name'),
          box,
          make('label', { class: 'sk-lab', for: `${at}-text` }, 'What should Rais do?'),
          make('div', { class: 'sk-box sk-what' }, text, ...(micButton === null ? [] : [micButton])),
          line,
        ),
        make('div', { class: 'sk-bar' }, ...(trash === null ? [] : [trash]), save),
      );
      const close = make('button', { type: 'button', class: 'sh-x', 'aria-label': 'Close' }, glyph('close', 18));
      const sheet = make(
        'div',
        { class: 'sheet skill entering', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
        make('span', { class: 'grab', 'aria-hidden': 'true' }),
        make('header', { class: 'sh-h' }, make('div', { class: 'sh-tt' }, make('h2', {}, title)), close),
        form,
      );
      const scrim = make('div', { class: 'scrim entering' });
      const layer = make('div', { class: 'sk-layer' }, scrim, sheet);

      view = { id, skill: fresh ? null : { name: seed.name, text: seed.text }, layer, sheet, scrim, name, box, taken, text, micButton, line, trash, save, busy: false, mic: 'idle', recording: null };
      paintMic();
      check();

      // The page's own handlers hear nothing of the sheet: they would close what stands beneath it.
      layer.addEventListener('pointerdown', (event) => event.stopPropagation());
      layer.addEventListener('click', (event) => {
        event.stopPropagation();
        if (view?.layer !== layer) return;
        if (event.target === scrim) return shut();
        const pressed = event.target.closest('button');
        if (pressed === close) shut();
        else if (pressed === trash && trash !== null) void remove();
        else if (pressed === micButton && micButton !== null) void record(type);
      });
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (view?.layer === layer) void keepSkill();
      });
      const typed = (event) => {
        if (view?.layer !== layer) return;
        if (event.target === name) {
          // A keyboard that is still composing a word keeps its own letters.
          if (event.isComposing !== true) tidy();
          mark(false);
        }
        tell('');
        check();
      };
      form.addEventListener('input', typed);
      form.addEventListener('compositionend', typed);

      root.append(layer);
      const unwatch = watchKeyboard(layer);
      view.unwatch = unwatch;
      view.grip = sheetPull({
        root: layer,
        head: '.sh-h, .grab',
        open: () => (view?.layer === layer ? { sheet, scrim } : null),
        reduced,
        taken: () => sheet.classList.remove('entering'),
        close: (exit) => shut({ exit }),
      });
      keepsVertical(webApp, true, 'skill');
      changed();
      const first = fresh ? name : text;
      first.focus({ preventScroll: true });
      first.setSelectionRange?.(first.value.length, first.value.length);
    },
  };
}
