// The sheet of a skill: a name and what Rais should do, for a new one or one the person has. It comes from the bottom
// on a phone and stands in the middle of a wide window. What was typed and not saved stays for the visit, in memory only.

import { cut, dictation, glyph, make, sheetFrame, stateOf, TEXT_MAX } from './formSheet.js?v=a1629da0e810';

const NAME_MAX = 24;
const FAILED = 'That did not work. Try again.';
const FULL = '20 skills is the limit';
const TAKEN = 'Taken';

/** A name as the server keeps it: lower case, and what it cannot hold, a space among it, is nothing. */
const clean = (value) => cut(value.toLowerCase().replace(/[^\p{L}\p{M}\p{N}_-]/gu, ''), NAME_MAX);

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
    save.disabled = busy || !taken.hidden || !(mic?.idle() ?? true) || clean(name.value) === '' || text.value.trim() === '';
  };

  const tidy = () => {
    const { name } = view;
    const next = clean(name.value);
    if (next === name.value) return;
    const caret = clean(name.value.slice(0, name.selectionStart ?? name.value.length)).length;
    name.value = next;
    name.setSelectionRange?.(caret, caret);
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
    mine.mic.drop();
    mine.frame.leave(exit);
    // What the page held behind the sheet is free before the focus goes back into it.
    changed();
    if (back) (mine.back ?? focus)();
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

  return {
    isOpen: () => view !== null,
    close: () => shut(),
    /** The controls in order, for the page to hold Tab inside; null while the sheet is closed. */
    stops: () => view?.frame.stops() ?? null,
    /** A seed with an id edits that skill; without one its name and words fill a new one. `back()` runs where the focus returns. */
    open(seed = {}, { back } = {}) {
      if (view !== null) return;
      const { id } = seed;
      const fresh = id === undefined;
      const words = fresh ? { name: seed.name ?? kept?.name ?? '', text: seed.text ?? kept?.text ?? '' } : seed;
      const at = `sk${(serial += 1)}`;
      const title = fresh ? 'New skill' : 'Edit skill';

      const name = make('input', { id: `${at}-name`, maxlength: String(NAME_MAX), autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'next' });
      name.value = clean(words.name);
      const taken = make('span', { class: 'sk-taken', id: `${at}-taken` }, TAKEN);
      taken.hidden = true;
      const box = make('div', { class: 'sk-box sk-name' }, make('span', { class: 'sk-slash', 'aria-hidden': 'true' }, '/'), name, taken);
      const text = make('textarea', { id: `${at}-text`, rows: '3', maxlength: String(TEXT_MAX) });
      text.value = words.text;
      const mic = dictation({
        calls,
        newId,
        field: text,
        tell: (said) => view?.text === text && tell(said),
        changed: () => view?.text === text && check(),
      });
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
          make('div', { class: 'sk-box sk-what' }, text, ...(mic.button === null ? [] : [mic.button])),
          line,
        ),
        make('div', { class: 'sk-bar' }, ...(trash === null ? [] : [trash]), save),
      );
      const frame = sheetFrame({ root, title, content: form, reduced, webApp, close: (exit) => shut({ exit }) });
      const { layer } = frame;

      view = { id, skill: fresh ? null : { name: seed.name, text: seed.text }, frame, name, box, taken, text, mic, line, trash, save, busy: false, back };
      check();

      layer.addEventListener('click', (event) => {
        if (view?.frame !== frame) return;
        const pressed = event.target.closest('button');
        if (pressed === trash && trash !== null) void remove();
        else if (pressed === mic.button && mic.button !== null) mic.press();
      });
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (view?.frame === frame) void keepSkill();
      });
      const typed = (event) => {
        if (view?.frame !== frame) return;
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

      changed();
      const first = fresh ? name : text;
      first.focus({ preventScroll: true });
      first.setSelectionRange?.(first.value.length, first.value.length);
    },
  };
}
