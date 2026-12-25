// The form of a routine, new or one the person has, and the sheet of a reminder. Words typed for a new routine and not
// saved stay for the visit, in memory only. All days and times are Berlin's.

import { cut, dictation, glyph, make, sheetFrame, stateOf, TEXT_MAX } from './formSheet.js?v=708d9439d35c';

export const FULL = 'Five routines can run at once';
export const GONE = 'Already deleted';
export const CHANGED = 'Changed in the meantime';
const KEPT = '20 routines is the limit';
const FAILED = 'That did not work. Try again.';
const NOT_SAVED = 'Couldn’t save. Try again.';

const DAYS = [['Mo', 'Monday'], ['Tu', 'Tuesday'], ['We', 'Wednesday'], ['Th', 'Thursday'], ['Fr', 'Friday'], ['Sa', 'Saturday'], ['Su', 'Sunday']];
const IDEAS = [['sun', 'Brief me on my tasks for the day'], ['chat', 'Sum up a chat from the day before'], ['warn', 'List what is late in my team']];

/** What a new routine starts from: every day at nine. */
export const NEW_ROUTINE = { id: null, kind: 'own', title: null, text: '', skill: null, days: [1, 2, 3, 4, 5, 6, 7], time: '09:00', quiet: false };

const headingOf = ({ id, kind, title }) => {
  if (kind === 'brief') return 'Morning brief';
  if (id === null) return 'New routine';
  return kind === 'own' && typeof title === 'string' && title !== '' ? title : 'Edit routine';
};

/**
 * `calls.routine(action, body)` saves and deletes, `calls.voice` hears; `newId()` names a recording and `uuid()` a new
 * routine; `changed()` runs when a sheet opens or closes, `saved()` after the routines changed.
 */
export function routineSheet({ root, calls, say, toast, webApp, reduced, newId, uuid, changed, saved }) {
  let view = null;
  /** The words of a new routine that was closed unsaved, and the id it has: a save whose answer was lost may have made it. */
  let kept = { text: '', id: null };
  let serial = 0;

  /** `exit` is how a sheet that was pulled leaves. */
  const shut = ({ exit, keep = true } = {}) => {
    const mine = view;
    if (mine === null) return;
    view = null;
    if (keep && mine.fresh) kept = { text: mine.text.value, id: mine.id };
    mine.mic?.drop();
    mine.frame.leave(exit);
    // What the page held behind the sheet is free before the focus goes back into it.
    changed();
    mine.back?.();
  };

  const tell = (words) => {
    view.line.textContent = words;
    if (words !== '') say(words);
  };

  const check = () => {
    const { save, text, days, time, busy, mic, ideas } = view;
    if (ideas !== null) {
      ideas.classList.toggle('gone', text.value !== '');
      if (text.value === '') ideas.classList.remove('closed');
      for (const idea of ideas.children) idea.disabled = text.value !== '';
    }
    save.disabled = busy || !(mic?.idle() ?? true) || (text !== null && text.value.trim() === '') || days.size === 0 || time.value === '';
  };

  const busy = (on) => {
    view.busy = on;
    if (on) view.save.setAttribute('aria-busy', 'true');
    else view.save.removeAttribute('aria-busy');
    if (view.trash !== null) view.trash.disabled = on;
    check();
  };

  /** The form of a card names it, so that the same call ends it as saved, and switches the routine on as its Save does. */
  const bodyOf = ({ seed, id, card, text, days, time, quiet }) => {
    const times = { days: [...days].sort((a, b) => a - b), time: time.value };
    const from = card === undefined ? {} : { card };
    const change = card === undefined ? {} : { card, on: true };
    if (seed.kind === 'brief') return ['routine_change', { id: 'brief', ...times, ...change }];
    const plan = { ...times, quiet: quiet.getAttribute('aria-checked') === 'true' };
    const words = text === null ? {} : { text: text.value.trim() };
    if (seed.id !== null) return ['routine_change', { id: seed.id, ...plan, ...words, ...change }];
    return ['routine_create', { id, ...plan, ...from, ...(seed.kind === 'skill' ? { skill: seed.skill.id } : words) }];
  };

  const keepRoutine = async () => {
    const mine = view;
    check();
    if (mine.save.disabled) return;
    tell('');
    busy(true);
    const state = stateOf(await calls.routine(...bodyOf(mine)));
    // A sheet closed in the meantime takes nothing back: what was saved is saved.
    if (state === 'ok') {
      if (kept.id === mine.id) kept = { text: '', id: null };
      if (view === mine) shut({ keep: false });
      saved();
      mine.done?.();
      return;
    }
    const why = { full: FULL, kept_full: KEPT, gone: GONE, changed: CHANGED }[state];
    const over = state === 'gone' || state === 'changed';
    if (over) saved();
    if (view === mine) {
      busy(false);
      if (!over) return tell(why ?? FAILED);
      shut({ keep: false });
    }
    // The sheet is closed, now or before the answer came, and can no longer say it.
    toast.tell(why ?? NOT_SAVED);
  };

  /** A deleted routine is offered back as it was. Asked by key, the focus goes to Undo, as what it stood on is gone. */
  const offerBack = (routine, words, byKey) => {
    const offer = {
      words,
      stays: true,
      undo: async (again) => {
        const reply = await calls.routine('routine_restore', { routine });
        const state = stateOf(reply);
        if (state === 'gone') return toast.tell(GONE);
        if (state !== 'ok') return offerBack(routine, state === 'kept_full' ? KEPT : FAILED, again);
        saved(again ? (reply.body.routine?.id ?? routine.id) : undefined);
        say('Restored');
      },
      closed: () => {},
    };
    toast.offer(offer, byKey);
  };

  const remove = async (byKey) => {
    const mine = view;
    if (mine.busy) return;
    tell('');
    busy(true);
    const answer = await calls.routine('routine_delete', { id: mine.seed.id });
    const state = stateOf(answer);
    // "gone": deleted elsewhere already, which is what was asked for.
    if (state === 'ok' || state === 'gone') {
      if (view === mine) shut({ keep: false });
      saved();
      if (state === 'ok') offerBack(answer.body.routine, 'Routine deleted', byKey);
      return;
    }
    if (view !== mine) return;
    busy(false);
    tell(FAILED);
  };

  const frameOf = (title, content) => sheetFrame({ root, title, content, reduced, webApp, cls: 'routine', close: (exit) => shut({ exit }) });

  return {
    isOpen: () => view !== null,
    close: () => shut(),
    stops: () => view?.frame.stops() ?? null,

    /**
     * `seed` is a routine as the app calls tell it; `bin` offers to delete it. `card` is the id of the chat's card the
     * form was opened from. `done()` runs after it was saved and `back()` once the sheet has closed.
     */
    open(seed, { bin = false, card, done, back } = {}) {
      if (view !== null) return;
      const at = `rs${(serial += 1)}`;
      const fresh = seed.id === null && seed.kind === 'own' && seed.text === '';
      const owns = seed.kind === 'own';
      const text = owns ? make('textarea', { id: `${at}-text`, rows: '3', maxlength: String(TEXT_MAX) }) : null;
      if (text !== null) text.value = fresh ? kept.text : cut(seed.text ?? '', TEXT_MAX);
      const mic = text === null ? null : dictation({
        calls,
        newId,
        field: text,
        tell: (words) => view?.text === text && tell(words),
        changed: () => view?.text === text && check(),
      });
      // The ideas keep their place while words stand in the field, so that nothing beneath them moves.
      const ideas = fresh && text.value === ''
        ? make('div', { class: 'rs-ideas' }, ...IDEAS.map(([name, words]) => make('button', { type: 'button', class: 'rs-idea' }, glyph(name, 18), make('span', {}, words))))
        : null;

      const days = new Set(seed.days);
      const dayButtons = DAYS.map(([short, name], index) => make('button', { type: 'button', class: 'rs-day', 'data-day': String(index + 1), 'aria-label': name, 'aria-pressed': String(days.has(index + 1)) }, short));
      const time = make('input', { type: 'time', required: '' });
      time.value = seed.time;
      const quiet = seed.kind === 'brief'
        ? null
        : make('button', { type: 'button', class: 'rs-row rs-quiet', role: 'switch', 'aria-checked': String(seed.quiet === true) }, make('span', {}, 'Only when it matters'), make('span', { class: 'sw', 'aria-hidden': 'true' }));

      const box = text === null ? null : make('div', { class: 'sk-box sk-what' }, text, ...(mic.button === null ? [] : [mic.button]));
      const what = () => {
        if (seed.kind === 'brief') return [];
        if (seed.kind === 'skill') return [make('p', { class: 'sk-lab' }, 'What should Rais do?'), make('p', { class: 'rs-row rs-skill' }, `/${seed.skill.name}`)];
        return [
          make('label', { class: 'sk-lab', for: `${at}-text` }, 'What should Rais do?'),
          box,
          ...(ideas === null ? [] : [ideas]),
        ];
      };
      const line = make('p', { class: 'sk-line' });
      const title = headingOf(seed);
      const trash = bin ? make('button', { type: 'button', class: 'sk-trash', 'aria-label': `Delete ${seed.kind === 'skill' ? `the routine of /${seed.skill.name}` : title}` }, glyph('trash', 20)) : null;
      const save = make('button', { type: 'submit', class: 'sk-save' }, 'Save');
      const form = make(
        'form',
        { class: 'sk-form', novalidate: '' },
        make(
          'div',
          { class: 'sk-body' },
          ...what(),
          make('p', { class: 'sk-lab rs-when', id: `${at}-when` }, 'When'),
          make('div', { class: 'rs-days', role: 'group', 'aria-labelledby': `${at}-when` }, ...dayButtons),
          make('label', { class: 'rs-row rs-time' }, make('span', {}, 'Time'), time),
          ...(quiet === null ? [] : [quiet]),
          line,
        ),
        make('div', { class: 'sk-bar' }, ...(trash === null ? [] : [trash]), save),
      );
      const frame = frameOf(title, form);
      const { layer, sheet } = frame;
      // One id as long as the words stand: a save whose answer was lost and is sent again makes no second routine, nor does the card.
      view = { seed, id: card ?? (fresh && kept.text.trim() !== '' ? kept.id : uuid()), card, fresh, frame, text, mic, ideas, days, time, quiet, line, trash, save, busy: false, done, back };
      check();

      layer.addEventListener('click', (event) => {
        if (view?.frame !== frame) return;
        const pressed = event.target.closest('button');
        if (pressed === null) return;
        if (pressed === trash) void remove(event.detail === 0);
        else if (pressed === mic?.button) mic.press();
        else if (pressed === quiet) quiet.setAttribute('aria-checked', String(quiet.getAttribute('aria-checked') !== 'true'));
        else if (dayButtons.includes(pressed)) {
          const day = Number(pressed.getAttribute('data-day'));
          if (!days.delete(day)) days.add(day);
          pressed.setAttribute('aria-pressed', String(days.has(day)));
          tell('');
          check();
        } else if (pressed.classList.contains('rs-idea')) {
          text.value = IDEAS[[...ideas.children].indexOf(pressed)][1];
          text.focus({ preventScroll: true });
          check();
        }
      });
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (view?.frame === frame) void keepRoutine();
      });
      form.addEventListener('input', () => {
        if (view?.frame !== frame) return;
        // Words written after these were emptied are another routine.
        if (fresh && text.value.trim() === '') view.id = uuid();
        tell('');
        check();
      });

      // The space of the ideas closes once the field is left with words in it, and not before the tap that left it has
      // landed: what lies under the finger does not move.
      if (ideas !== null) {
        let down = false;
        let left = false;
        const settle = () => {
          left = false;
          if (view?.frame === frame && text.value !== '') ideas.classList.add('closed');
        };
        layer.addEventListener('pointerdown', () => (down = true));
        for (const type of ['pointerup', 'pointercancel']) {
          layer.addEventListener(type, () => {
            down = false;
            if (left) window.setTimeout(settle, 0);
          });
        }
        box.addEventListener('focusout', (event) => {
          if (box.contains(event.relatedTarget)) return;
          left = true;
          if (!down) window.setTimeout(settle, 0);
        });
      }

      changed();
      // The keyboard comes up only for a routine that has yet to be said.
      (fresh ? text : sheet).focus({ preventScroll: true });
    },

    /** The whole words of a reminder, when it comes, and the way to delete it: `remove(byKey)` does that. */
    openReminder({ text, line }, { remove: drop, back } = {}) {
      if (view !== null) return;
      const button = make('button', { type: 'button', class: 'rs-del' }, glyph('trash', 20), make('span', {}, 'Delete'));
      const content = make(
        'div',
        { class: 'sk-form' },
        make('div', { class: 'sk-body' }, make('p', { class: 'rs-said' }, text), make('p', { class: 'rs-due' }, glyph('clock', 16), make('span', {}, line))),
        make('div', { class: 'sk-bar' }, button),
      );
      const frame = frameOf('Reminder', content);
      view = { fresh: false, frame, back };
      frame.layer.addEventListener('click', (event) => {
        if (view?.frame !== frame || event.target.closest('button') !== button) return;
        shut();
        drop(event.detail === 0);
      });
      changed();
      frame.sheet.focus({ preventScroll: true });
    },
  };
}
