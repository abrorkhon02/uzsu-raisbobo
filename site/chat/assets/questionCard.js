// What a waiting question card can still be changed in, above its buttons: whom it asks and the files it takes along.
// The names open the list of people the asker may ask (taskSurface.js), a cross takes a file off and the plus puts one
// on. Each change goes to the server, which checks everything again and rewrites the card; until the check brings that
// card, Send waits. A name is somebody's writing and reaches the page as text only.

import { glyph, make } from './formSheet.js?v=c06c213cca98';
import { paintProgress } from './files.js?v=cfae48d0ae43';
import { mount } from './markdown.js?v=2406815bce6b';
import { cardFileTree, chosenFiles } from './questionFiles.js?v=c6e79381918e';
import { taskSurface } from './taskSurface.js?v=c13e4b167faf';

const MOST_FILES = 5;
/** A card that is not drawn anew this long after its change was taken can be pressed again. */
const BACK_MS = 8000;
const LINES = {
  failed: 'Couldn’t change it. Try again',
  limited: 'Too many for now. Try later',
  gone: 'This card has changed meanwhile',
  upload: (name, why) => `${name}. ${why}`,
};

const sameIds = (one, two) => one.length === two.length && one.every((id) => two.includes(id));

/**
 * `api.routine` posts the calls and `upload` sends one file, `changed()` reads the cards anew. `node(card, off, typing)`
 * is the part of the card, the same one at every drawing; `typing(id, on)` holds the card's Send while a change is on its
 * way.
 */
export function questionCards({ root, api, upload, reduced, webApp, say, changed, moved }) {
  const records = new Map();
  /** Everybody the person may ask, once read. */
  let known = null;
  let most = 10;

  const surface = taskSurface({ root, reduced, webApp, moved: () => moved() });

  /** With `again` the failed read stands until the answer. */
  const load = async (again = false) => {
    if (known?.people !== undefined) return;
    if (!again) known = {};
    const reply = await api.routine('question_people', {});
    known = reply.status === 200 && Array.isArray(reply.body?.people) ? { people: reply.body.people } : { failed: true, limited: reply.status === 429, line: 'Couldn’t load the people' };
    if (reply.status === 200) most = reply.body.most ?? most;
    surface.redraw();
  };

  const tell = (record, words) => {
    record.line.textContent = words;
    record.line.hidden = words === '';
    if (words !== '') say(words);
  };

  /** Lets the card be pressed again, and drops what was chosen for it. */
  const rest = (record) => {
    window.clearTimeout(record.timer);
    if (!record.busy) return;
    record.busy = false;
    record.files.clear();
    record.typing(record.id, false);
    paint(record);
    // Back to the control that had the focus, unless the person has moved on.
    const { held } = record;
    record.held = null;
    if (held !== null && document.activeElement === cardOf(record) && record.node.contains(held)) held.focus({ preventScroll: true });
  };

  const cardOf = (record) => record.node.closest('.kard');

  const hold = (record) => {
    if (record.busy) return;
    record.busy = true;
    // Its buttons are switched off now, which would drop the focus to the page: the card keeps it meanwhile.
    const at = document.activeElement;
    record.held = record.node.contains(at) ? at : null;
    tell(record, '');
    record.typing(record.id, true);
    paint(record);
    if (record.held !== null) cardOf(record)?.focus({ preventScroll: true });
  };

  /** `people` and the kept file keys as they should stand, `uploads` the new files' ids. */
  const send = async (record, { people, files, uploads = [] }) => {
    hold(record);
    const reply = await api.routine('question_card', { card: record.id, people, files, uploads });
    const state = reply.status === 200 ? reply.body?.state : null;
    if (state === 'changed') {
      // The new card arrives with the next check and ends the wait.
      record.timer = window.setTimeout(() => rest(record), BACK_MS);
      say('Question changed');
      changed();
      return;
    }
    rest(record);
    tell(record, state === 'line' ? reply.body.line : state === 'gone' ? LINES.gone : reply.status === 429 ? LINES.limited : LINES.failed);
    if (state === 'gone') changed();
  };

  const current = (record) => ({ people: record.data.people.map((person) => person.id), files: record.data.files.map((file) => file.key) });

  const add = async (record, list) => {
    hold(record);
    record.files.add(list);
    await record.files.arrived();
    const refused = record.files.list().find((file) => file.status === 'error');
    const uploads = record.files.ids();
    if (uploads.length === 0) {
      rest(record);
      if (refused !== undefined) tell(record, LINES.upload(refused.name, refused.error));
      return;
    }
    record.busy = false;
    await send(record, { ...current(record), uploads });
    if (refused !== undefined && record.line.hidden) tell(record, LINES.upload(refused.name, refused.error));
  };

  const choose = (record, anchor) => {
    if (record.busy) return;
    let chosen = record.data.people.map((person) => person.id);
    const before = chosen;
    if (known?.failed === true) known = null;
    void load();
    const subject = {
      title: () => 'To',
      label: () => 'People',
      value: () => chosen,
      // Who is on the card can always be taken off, also when the list does not name them.
      choices: () => (known?.people === undefined ? (known ?? {}) : { people: [...record.data.people.filter((person) => !known.people.some((other) => other.id === person.id)), ...known.people] }),
      load: ({ again = false } = {}) => {
        if (!again) known = null;
        return load(again);
      },
      pick: (_kind, value) => {
        const id = Number(value);
        if (!chosen.includes(id)) chosen = chosen.length < most ? [...chosen, id] : chosen;
        else if (chosen.length > 1) chosen = chosen.filter((one) => one !== id);
      },
      readOnly: () => false,
      extras: () => [],
    };
    surface.open({
      subject,
      kind: 'people',
      anchor,
      under: record.node,
      back: () => {
        record.to.focus({ preventScroll: true });
        if (!sameIds(chosen, before)) void send(record, { ...current(record), people: chosen });
      },
    });
  };

  const paint = (record) => {
    const { data, files } = record;
    record.names.replaceChildren(...data.people.flatMap((person, at) => [...(at === 0 ? [] : [' ']), make('span', {}, `${person.name}${at < data.people.length - 1 ? ',' : ''}`)]));
    record.to.setAttribute('aria-label', `To ${data.people.map((person) => person.name).join(', ')}. Change`);
    record.left.replaceChildren(...(data.leftOut ?? []).map((line) => make('p', { class: 'notin' }, line)));
    const drawn = [...data.files.map(cardFileTree), ...files.trees()];
    record.tray.replaceChildren(...drawn.map((tree) => mount(document, tree, files.list().flatMap((file) => (file.url === undefined ? [] : [file.url])))));
    for (const button of [record.to, record.plus, ...record.tray.querySelectorAll('button')]) button.disabled = record.busy || record.off;
    record.plus.hidden = data.files.length + files.list().length >= MOST_FILES;
    record.node.setAttribute('aria-busy', String(record.busy));
  };

  const build = (card) => {
    const names = make('span', { class: 'qnames' });
    const to = make('button', { type: 'button', class: 'qto', 'aria-haspopup': 'menu' }, names);
    const left = make('div', { class: 'qleft' });
    const tray = make('div', { class: 'qcardfiles', role: 'list', 'aria-label': 'Files' });
    const plus = make('button', { type: 'button', class: 'pb qplus', 'aria-label': 'Add files' }, glyph('plus', 24));
    const input = make('input', { type: 'file', multiple: '', accept: document.getElementById('pick-file')?.getAttribute('accept') ?? '' });
    input.hidden = true;
    const line = make('p', { class: 'qline' });
    line.hidden = true;
    const node = make('div', { class: 'qedit' }, make('dl', { class: 'facts to' }, make('dt', {}, 'To'), make('dd', {}, to)), left, make('div', { class: 'cardfiles' }, tray, plus, input), line);
    const record = { id: card.id, node, names, to, left, tray, plus, line, data: card.question, sig: '', busy: false, off: false, held: null, timer: 0, typing: () => {} };
    record.files = chosenFiles({
      upload: (blob, fileId, name, progress) =>
        upload(blob, fileId, name, (part) => {
          progress(part);
          const file = record.files.list().find((one) => one.fileId === fileId);
          if (file !== undefined) paintProgress(tray, file);
        }),
      api,
      changed: () => record.sig !== '' && paint(record),
      held: () => record.data.files.map(() => ({ size: 0 })),
    });

    // The card's own handlers would take a press or an arrow here for one on the card.
    node.addEventListener('click', (event) => {
      event.stopPropagation();
      const target = event.target.closest('button');
      if (target === null || target.disabled) return;
      if (target === to) choose(record, to);
      else if (target === plus) input.click();
      else if (target.dataset.action === 'q-card-remove') {
        const now = current(record);
        void send(record, { ...now, files: now.files.filter((key) => key !== target.dataset.id) });
      } else if (target.dataset.action === 'file-cancel' || target.dataset.action === 'file-remove') record.files.remove(target.dataset.id);
    });
    for (const type of ['pointerdown', 'input']) node.addEventListener(type, (event) => event.stopPropagation());
    node.addEventListener('keydown', (event) => {
      if (event.key.startsWith('Arrow')) event.stopPropagation();
    });
    input.addEventListener('change', (event) => {
      event.stopPropagation();
      const chosen = [...input.files];
      input.value = '';
      if (chosen.length > 0) void add(record, chosen);
    });
    return record;
  };

  return {
    /** The line over the question's words. */
    kind: () => make('p', { class: 'qkind' }, glyph('chat', 16), make('b', {}, 'Question'), make('span', {}, ' from you')),
    /** The part of `card` that can be changed; `off` while the card is being sent or skipped. */
    node(card, off, typing) {
      let record = records.get(card.id);
      if (record === undefined) {
        record = build(card);
        records.set(card.id, record);
      }
      if (typing !== undefined) record.typing = typing;
      const sig = JSON.stringify(card.question);
      const changedSince = record.sig !== '' && record.sig !== sig;
      if (record.sig !== sig || record.off !== off) {
        record.data = card.question;
        record.sig = sig;
        record.off = off;
        paint(record);
      }
      // The changed card is here. After this drawing, as letting it be pressed again draws the cards anew.
      if (changedSince) globalThis.queueMicrotask(() => rest(record));
      return record.node;
    },
    isOpen: surface.isOpen,
    close: (options) => surface.close(options),
    back: () => surface.back(),
    stops: () => surface.stops(),
  };
}
