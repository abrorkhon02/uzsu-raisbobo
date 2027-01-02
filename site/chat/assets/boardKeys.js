// The keys of the wide board: arrows between cards, Enter to open, Space held or pressed for a look inside, a letter for
// each change of the card under the pointer or in focus, and the list of them behind "?".

import { glyph, make, sheetFrame } from './formSheet.js?v=8c4e6ea50aeb';
import { mount } from './markdown.js?v=3520b6c98633';
import { dueWords, firstName } from './boardData.js?v=eb7f2df42d38';
import { face, free, hidden, label, mark, press } from './boardView.js?v=4d051232834d';
import { linkOf, openLink } from './links.js?v=639101a03f4e';
import { textTrees } from './task.js?v=d5baacc6dd75';
import { PRIORITY_NAMES, today } from './taskParts.js?v=321a80cb7f9b';

/** A space held longer than this looks only while it is held. */
const HELD_MS = 260;
const LOOK_WIDE = 440;

const KEYS = [['Move between tasks', '← ↑ ↓ →'], ['Open', 'Enter'], ['Look, hold or press', 'Space'], ['Assign to me', 'M'], ['Status', 'S'], ['Person', 'A'], ['Priority', 'P'], ['Deadline', 'D'], ['Labels', 'L'], ['Edit title', 'R'], ['New task here', 'C'], ['Select', 'X'], ['Search', '/'], ['Undo', '⌘ Z'], ['Copy link', 'Y'], ['Open in Linear', 'O'], ['Ask Rais', 'I'], ['Delete', '⌫']];
const LETTERS = { m: 'take', s: 'state', a: 'assignee', p: 'priority', d: 'due', l: 'labels', r: 'edit', i: 'chat', y: 'link', o: 'external' };

/** The letter on the key, also where the keyboard is set to Russian. */
export const letterOf = (event) => (/^[a-z]$/i.test(event.key ?? '') ? event.key.toLowerCase() : /^Key[A-Z]$/.test(event.code ?? '') ? event.code.slice(3).toLowerCase() : '');

export function boardKeys({ root, page, reduced, webApp, api, enabled, lanes, cardNode, cardButton, taskOf, me, drawer, selected, reveal, moved, openTask, showTask, select, act, search, undo }) {
  let hover = null;
  /** The pointer was moved or pressed after the keyboard last moved the focus: the card under it is the one meant. */
  let byPointer = false;
  /** The last input was a key, so that a focus that moves now is the keyboard's doing. */
  let keyed = false;
  /** The board gives the focus back to what had it, which moves nothing. */
  let restoring = false;
  let look = null;
  let held = null;
  let sheet = null;
  /** Counts what is pressed, so that a press that waits for an answer knows whether another came after it. */
  let turn = 0;
  const pressed = () => (turn += 1);

  const shut = () => {
    if (look === null) return;
    look.node.remove();
    look = null;
    moved();
  };

  const closeSheet = ({ exit } = {}) => {
    if (sheet === null) return;
    const was = sheet;
    sheet = null;
    page.inert = false;
    was.frame.leave(exit);
    moved();
    was.back?.focus?.({ preventScroll: true });
  };

  const openSheet = () => {
    const back = document.activeElement;
    const list = make('div', { class: 'bd-keys' }, ...KEYS.map(([name, key]) => make('div', {}, make('span', {}, name), make('kbd', {}, key))));
    const frame = sheetFrame({ root, title: 'Keys', content: list, reduced, webApp, cls: 'choice ta-dialog bd-keysheet', close: (exit) => closeSheet({ exit }) });
    sheet = { frame, back };
    page.inert = true;
    moved();
    frame.sheet.focus({ preventScroll: true });
  };

  const focused = () => document.activeElement?.closest?.('[data-card]')?.dataset.card ?? null;
  /** The card a key is for: the one under the pointer, or after the keyboard moved the focus the one that has it. */
  const cursor = () => {
    const id = byPointer ? hover || drawer() : focused() || drawer() || hover;
    // Never one the search or a fold has taken out of sight under a resting pointer; the open task is in its drawer.
    return id && taskOf(id) !== undefined && (id === drawer() || cardNode(id) !== null) ? id : null;
  };
  const targets = () => {
    const at = cursor();
    if (selected.size > 0 && (at === null || selected.has(at) || !byPointer)) return [...selected];
    return at === null ? [] : [at];
  };

  /** Shows the whole task beside its card, without opening it. */
  const show = (id) => {
    shut();
    const task = taskOf(id);
    if (task === undefined) return;
    const x = press('bd-ib', 'unlook', { 'aria-label': 'Close' }, glyph('close', 18));
    const person = make('span', { class: 'p' }, task.assignee === null ? free(28) : face(task.assignee.name, 28, task.mine), firstName(task.assignee, me()));
    const who = make(
      'div',
      { class: 'bd-who' },
      person,
      ...(task.due === null ? [] : [make('span', { class: task.late ? 'bd-fact bd-due late' : 'bd-fact' }, glyph('cal', 16), dueWords(task, today()))]),
      ...(task.priority ? [make('span', { class: 'bd-fact' }, PRIORITY_NAMES[task.priority])] : []),
      ...task.labels.map(label),
    );
    const rest = make('div', { class: 'bd-lookrest' });
    const node = make('section', { class: 'bd-look', role: 'dialog', 'aria-label': task.title }, make('div', { class: 'bd-lt' }, mark(task.mark), make('span', {}, task.column.name), make('span', {}, task.ref), x), make('h2', {}, task.title), who, rest);
    x.addEventListener('click', () => shut());
    node.addEventListener('click', (event) => {
      event.stopPropagation();
      if (event.target.closest('a[href], a[data-url]') === null) return;
      // As in the open task, never in place of the app.
      event.preventDefault();
      void openLink(webApp, linkOf(event));
    });
    root.append(node);
    look = { node, id };
    place(id);
    moved();
    void api.routine('task', { id }).then((reply) => {
      if (look?.node !== node || reply.status !== 200 || reply.body?.state !== 'ok') return;
      const { text, sharedText, comments } = reply.body.task;
      const words = sharedText ?? text ?? '';
      if (words.trim() !== '') rest.append(make('div', { class: 'tdmd' }, ...textTrees(words).map((tree) => mount(document, tree))));
      if (comments.length > 0) {
        rest.append(make('h3', {}, 'Comments', hidden(' '), make('span', {}, String(comments.length))));
        for (const comment of comments.slice(-2)) rest.append(make('div', { class: 'bd-say' }, make('b', {}, comment.name ?? ''), make('p', {}, comment.text)));
      }
      place(id);
    });
  };

  function place(id) {
    if (look === null) return;
    const { node } = look;
    const frame = root.getBoundingClientRect();
    const box = cardNode(id)?.getBoundingClientRect();
    if (box === undefined) return;
    const room = frame.width - (drawer() === null ? 0 : (root.querySelector('.bd-drawer')?.offsetWidth ?? 0));
    const right = box.right - frame.left + 12;
    const left = box.left - frame.left - LOOK_WIDE - 12;
    const fits = right + LOOK_WIDE < room - 8;
    node.style.left = `${fits ? right : left > 8 ? left : Math.max(8, room - LOOK_WIDE - 16)}px`;
    node.style.top = `${Math.max(16, Math.min(box.top - frame.top - 8, frame.height - node.offsetHeight - 16))}px`;
  }

  const goTo = (id) => {
    if (drawer() !== null) showTask(id);
    cardButton(id)?.focus({ preventScroll: true });
    reveal(id);
    if (look !== null) show(id);
  };

  const step = (key) => {
    const all = lanes();
    const now = cursor();
    let x = all.findIndex((lane) => lane.includes(now));
    if (x < 0) {
      const lane = all.find((each) => each.length > 0);
      return lane && goTo(lane[0]);
    }
    let y = all[x].indexOf(now);
    if (key === 'ArrowUp') y -= 1;
    else if (key === 'ArrowDown') y += 1;
    else {
      const by = key === 'ArrowRight' ? 1 : -1;
      const top = cardNode(now).getBoundingClientRect().top;
      do x += by;
      while (all[x] !== undefined && all[x].length === 0);
      if (all[x] === undefined) return undefined;
      // The nearest card at the same height, not the same number.
      const tops = all[x].map((id) => Math.abs(cardNode(id).getBoundingClientRect().top - top));
      y = tops.indexOf(Math.min(...tops));
    }
    return all[x][y] === undefined ? undefined : goTo(all[x][y]);
  };

  for (const type of ['keydown', 'pointerdown']) document.addEventListener(type, pressed, true);
  document.addEventListener('keydown', () => (keyed = true), true);
  document.addEventListener(
    'pointerdown',
    (event) => {
      keyed = false;
      byPointer = true;
      hover = event.target?.closest?.('[data-card]')?.dataset.card ?? null;
    },
    true,
  );
  // By Tab, the arrows or an action of the keyboard that put the focus on a card.
  page.addEventListener('focusin', (event) => {
    if (keyed && !restoring && event.target.closest?.('[data-card]')) byPointer = false;
  });
  /** A focus a click left on another card would show its ring there as a key goes down. */
  const leaveOthers = (at) => {
    if (focused() !== null && focused() !== at) document.activeElement.blur?.();
  };
  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || sheet !== null || !enabled()) return;
    if (event.target?.matches?.('input, textarea, select')) {
      if (event.key === 'ArrowDown' && event.target.getAttribute('type') === 'search' && event.target.closest('.bdpage') !== null) {
        event.preventDefault();
        byPointer = false;
        event.target.blur?.();
        step('ArrowDown');
      }
      return;
    }
    // A button beside the title of a card keeps its own Enter and Space.
    const button = document.activeElement?.closest?.('button');
    if ((event.key === 'Enter' || event.key === ' ') && focused() !== null && button && button.dataset.do !== 'open' && !(byPointer && hover)) return;
    const letter = letterOf(event);
    if ((event.metaKey || event.ctrlKey) && letter === 'z') {
      if (undo()) event.preventDefault();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === '?') {
      event.preventDefault();
      openSheet();
    } else if (event.key === '/' || event.code === 'Slash') {
      event.preventDefault();
      search();
    } else if (/^Arrow/.test(event.key)) {
      if (event.target?.closest?.('.bd-grip, .bd-strip, [role="menu"]')) return;
      event.preventDefault();
      step(event.key);
      byPointer = false;
    } else if (event.key === ' ') {
      const at = cursor();
      // A button in focus keeps its own space, unless the pointer went to a card since.
      const own = document.activeElement?.matches?.('button') && focused() === null && !(byPointer && hover);
      // With the pointer on no card, the card a click left in focus is not pressed either.
      if (byPointer && at === null && focused() !== null) event.preventDefault();
      if (own || (at === null && look === null)) return;
      event.preventDefault();
      if (event.repeat) return;
      leaveOthers(at);
      if (look !== null) {
        shut();
        held = { shut: true };
      } else {
        show(at);
        held = { at: globalThis.performance.now() };
      }
    } else if (event.key === 'Enter') {
      const at = cursor();
      if (byPointer && at === null && focused() !== null) event.preventDefault();
      if (at !== null && (focused() !== null || document.activeElement === document.body)) {
        event.preventDefault();
        leaveOthers(at);
        shut();
        openTask(at);
      }
    } else if (letter === 'c') {
      event.preventDefault();
      act('new', [cursor()]);
    } else {
      const ids = targets();
      if (ids.length === 0 || event.repeat) return;
      const at = cursor();
      if (letter === 'x' && at !== null) {
        event.preventDefault();
        select(at, event.shiftKey);
        return;
      }
      const name = LETTERS[letter] ?? (event.key === 'Backspace' || event.key === 'Delete' ? 'trash' : null);
      if (name === null) return;
      event.preventDefault();
      shut();
      leaveOthers(at);
      act(name, ids);
    }
  });
  document.addEventListener('keyup', (event) => {
    if (event.key !== ' ' || held === null) return;
    event.preventDefault();
    // Held: gone on release. A short press keeps it open.
    if (held.at && globalThis.performance.now() - held.at > HELD_MS) shut();
    held = null;
  });
  globalThis.addEventListener?.('blur', () => {
    if (held?.at) shut();
    held = null;
  });
  page.addEventListener('pointerover', (event) => {
    if (event.pointerType === 'mouse') hover = event.target.closest?.('[data-card]')?.dataset.card ?? null;
  });
  page.addEventListener('pointerleave', () => (hover = null));
  document.addEventListener('pointermove', (event) => {
    if (!event.movementX && !event.movementY) return;
    keyed = false;
    byPointer = true;
  });

  return {
    shut,
    restore: (give) => {
      restoring = true;
      give();
      restoring = false;
    },
    turn: () => turn,
    looking: () => look !== null,
    sheetOpen: () => sheet !== null,
    closeSheet,
    clicked: () => shut(),
    stops: () => sheet?.frame.stops() ?? null,
  };
}
