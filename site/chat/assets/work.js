// Rais at work while an answer runs: what the page keeps of the `work` a check brings and for how long, and the line
// or plan card that shows it, which folds to one line when the answer comes with its steps. The first part is pure;
// `workView` builds and patches the nodes, every word of them set as text.

/** How long a run is shown without news of it from the server. */
export const QUIET_MS = 2 * 60 * 1000;
/** Checks with no work, after one that had some, before the line goes: the answer is often a moment behind. */
const GONE_AFTER = 2;

const STATES = { waiting: 'waiting', running: 'running', done: 'done', failed: 'failed', waiting_for_you: 'you' };
/** A step's state as a screen reader hears it. */
const WORDS = { waiting: 'waiting', running: 'in progress', done: 'done', failed: 'failed', you: 'waiting for you' };

const stepsOf = (value) =>
  (Array.isArray(value) ? value : [])
    .filter((step) => typeof step?.id === 'string' && typeof step.text === 'string')
    .map(({ id, text, state, note }) => ({ id, text, state: STATES[state] ?? 'waiting', ...(state === 'failed' && typeof note === 'string' ? { note } : {}) }));

/** The newest question with no answer under it; a card Rais put up on the way is no answer. */
function openQuestion(rows) {
  const row = rows.findLast((item) => item.card !== true);
  return row?.role === 'user' && row.local !== true ? row : null;
}

/** Which answer is being made: the send of this page, else one the server tells of. */
function runOf(run, state, told) {
  if (state.phase !== 'ready') return null;
  if (state.pending !== null) return state.pending.uploading === true ? null : { key: state.pending.clientId, question: state.pending.localId, own: true };
  // A change of the page alone says nothing about the server: a run known from there stays as it was.
  const running = told === undefined ? run !== null && !run.own : told.answering === true || Boolean(told.work);
  const asked = running ? openQuestion(state.rows) : null;
  return asked === null ? null : { key: `q${asked.id}`, question: asked.id, own: false };
}

/** The run after a change of the chat. `told` is what a check or a read brought, undefined for a change of the page. */
export function nextRun(run, state, told, now) {
  const at = runOf(run, state, told);
  if (at === null) return null;
  const held = run?.key === at.key ? run : { ...at, news: now, worked: false, blank: 0, verb: '', steps: [] };
  if (told === undefined) return held;
  const { work } = told;
  if (!work) return held.worked ? { ...held, blank: held.blank + 1 } : held;
  return { ...held, news: now, worked: true, blank: 0, verb: typeof work.verb === 'string' ? work.verb : '', steps: stepsOf(work.steps) };
}

/** Whether there is a run to show: an end the server has told of, or two minutes without news, takes its line away. */
export const showsRun = (run, now) => run !== null && run.blank < GONE_AFTER && now - run.news < QUIET_MS;

/**
 * What stays of a run that ended with an answer: the final steps the send brought, above that answer. A step the turn
 * ended without finishing did not run, which the server tells as failed. Without final steps nothing stays.
 */
export function planOf(run, state, finals) {
  const steps = stepsOf(finals).map((step) => (step.state === 'waiting' || step.state === 'running' ? { ...step, state: 'failed' } : step));
  if (steps.length === 0 || state.phase !== 'ready' || (state.failed ?? []).some((item) => item.localId === run.question)) return null;
  const at = state.rows.findIndex((row) => row.id === run.question || row.localId === run.question);
  const answer = at < 0 ? undefined : state.rows.slice(at + 1).find((row) => row.role === 'rais');
  return answer === undefined ? null : { key: run.key, before: answer.id, steps };
}

/** The mark a folded plan carries and the words for it: the worst that happened to a step. */
export function summaryOf(steps) {
  const count = (state) => steps.filter((step) => step.state === state).length;
  for (const [state, words] of [['failed', 'failed'], ['you', 'waiting for you']]) {
    if (count(state) > 0) return { worst: state, note: `${count(state)} ${words}` };
  }
  return { worst: 'done', note: 'all done' };
}

/** The number of the step Rais is at: the first one not finished. */
export function positionOf(steps) {
  const at = steps.findIndex((step) => step.state === 'waiting' || step.state === 'running');
  return at < 0 ? steps.length : at + 1;
}

const SVG = 'http://www.w3.org/2000/svg';
const EASE = 'cubic-bezier(.2,.8,.2,1)';
const LENS = 'M16.25 9A4.5 4.5 0 1 1 25.25 9A4.5 4.5 0 1 1 16.25 9Q14 6.2 11.75 9A4.5 4.5 0 1 0 2.75 9A4.5 4.5 0 1 0 11.75 9Q14 6.2 16.25 9';
const TEMPLES = 'M2.9 7.8L1 5.2M25.1 7.8L27 5.2';
const ICONS = {
  waiting: [['circle', { cx: '12', cy: '12', r: '7' }]],
  done: [['path', { d: 'M5 12.5l4.5 4.5L19 7.5' }]],
  failed: [['path', { d: 'M7 7l10 10M17 7L7 17' }]],
  you: [['circle', { cx: '12', cy: '12', r: '9' }], ['path', { d: 'M10 9v6M14 9v6' }]],
  chev: [['path', { d: 'M9 6l6 6-6 6' }]],
  back: [['path', { d: 'M15 6l-6 6 6 6' }]],
  x: [['path', { d: 'M6 6l12 12M18 6L6 18' }]],
  up: [['path', { d: 'M12 19V5M6 11l6-6 6 6' }]],
  undo: [['path', { d: 'M9 14L4 9l5-5' }], ['path', { d: 'M4 9h10a6 6 0 0 1 0 12h-3' }]],
  alert: [['circle', { cx: '12', cy: '12', r: '9' }], ['path', { d: 'M12 8v5M12 16.5h.01' }]],
  dropped: [['path', { d: 'M7 12h10' }]],
  changed: [['path', { d: 'M19.5 9A8 8 0 0 0 5 8' }], ['path', { d: 'M5 4v4h4' }], ['path', { d: 'M4.5 15A8 8 0 0 0 19 16' }], ['path', { d: 'M19 20v-4h-4' }]],
  create: [['rect', { x: '4', y: '4', width: '16', height: '16', rx: '4' }], ['path', { d: 'M12 8.5v7M8.5 12h7' }]],
  date: [['rect', { x: '4', y: '5', width: '16', height: '15', rx: '3' }], ['path', { d: 'M4 10h16M9 3v4M15 3v4' }]],
  note: [['path', { d: 'M7 3h7l4 4v14H7z' }], ['path', { d: 'M14 3v4h4M10 12h5M10 16h5' }]],
};

/** Moves what `record` shows into `row`, the node the list keeps for it. A row that holds it already is not touched. */
export function rehome(record, row, observer) {
  if (record.node === row) return;
  observer?.unobserve(record.node);
  row.replaceChildren(...record.node.childNodes);
  record.node.remove();
  record.node = row;
  observer?.observe(row);
}

/** The nodes and movements that the run's card and the action cards share. */
export function kit(doc, reduced) {
  const make = (tag, attrs, ...children) => {
    const node = doc.createElement(tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    for (const child of children) node.appendChild(child);
    return node;
  };
  const words = (tag, attrs, value) => {
    const node = make(tag, attrs);
    node.textContent = value;
    return node;
  };
  const shape = (tag, attrs, ...children) => {
    const node = doc.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    for (const child of children) node.appendChild(child);
    return node;
  };
  const icon = (name, cls, size, width) =>
    shape('svg', { class: cls, width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, ...ICONS[name].map(([tag, attrs]) => shape(tag, attrs)));
  const chev = () => icon('chev', 'chev', '14', '2.5');
  /** Six rays in two interleaved halves, for the step under way. */
  const star = () => {
    const at = (degrees, radius) => [10 + radius * Math.sin((degrees * Math.PI) / 180), 10 - radius * Math.cos((degrees * Math.PI) / 180)].map((value) => value.toFixed(2));
    const half = (list) =>
      shape('g', {}, ...list.map((degrees) => {
        const [[x1, y1], [x2, y2]] = [at(degrees, 2.6), at(degrees, 8)];
        return shape('line', { x1, y1, x2, y2 });
      }));
    return shape('svg', { class: 'star', width: '18', height: '18', viewBox: '0 0 20 20', 'aria-hidden': 'true' }, half([0, 120, 240]), half([60, 180, 300]));
  };
  const fade = (node, ms = 200, delay = 0, y = 0) =>
    node?.animate?.(reduced() ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: `translateY(${y}px)` }, { opacity: 1, transform: 'translateY(0)' }], { duration: reduced() ? 120 : ms, delay: reduced() ? 0 : delay, easing: EASE, fill: 'backwards' });
  /** The height moves, so what follows grows or shrinks with it instead of jumping. */
  const grow = (node, from, to, ms) => {
    if (reduced() || Math.abs(from - to) < 1) return;
    node.animate?.([{ height: `${from}px`, overflow: 'hidden' }, { height: `${to}px`, overflow: 'hidden' }], { duration: ms, easing: EASE });
  };
  const open = (part, ms) => {
    for (const animation of part.getAnimations?.() ?? []) animation.cancel();
    delete part.dataset.closing;
    part.hidden = false;
    grow(part, 0, part.offsetHeight, ms);
    fade(part.firstElementChild);
  };
  const shut = (part, ms) => {
    if (reduced() || typeof part.animate !== 'function') {
      part.hidden = true;
      return;
    }
    // Kept closed until the part is hidden, so that no frame shows it open again.
    const animation = part.animate([{ height: `${part.offsetHeight}px`, overflow: 'hidden', opacity: 1 }, { height: '0px', overflow: 'hidden', opacity: 0 }], { duration: ms, easing: EASE, fill: 'forwards' });
    part.dataset.closing = 'yes';
    animation.onfinish = () => {
      if (part.dataset.closing) part.hidden = true;
      animation.cancel();
    };
  };
  const unfold = (button, part) => {
    const opens = button.getAttribute('aria-expanded') !== 'true';
    button.setAttribute('aria-expanded', String(opens));
    if (opens) open(part, 240);
    else shut(part, 180);
    return opens;
  };

  return { make, words, shape, icon, chev, star, fade, grow, open, shut, unfold };
}

/**
 * The nodes of one conversation's runs. A run keeps one element from its first line to its folded one, so that what the
 * reader opened stays open through every redraw of the list. `say` reads a line out, `grown` hears that a card changed
 * its height by itself, `toggled` that the reader opened or closed something.
 */
export function workView({ doc, reduced, say, grown, toggled }) {
  const records = new Map();
  const observer = typeof globalThis.ResizeObserver === 'function' ? new globalThis.ResizeObserver(() => grown()) : null;

  const { make, words, shape, icon, chev, star, fade, grow, shut, unfold } = kit(doc, reduced);
  /** The list stays under the finger. */
  const toggle = (button, part) => {
    toggled();
    return unfold(button, part);
  };
  const glasses = () =>
    shape('svg', { class: 'mk', width: '28', height: '16', viewBox: '0 0 28 16', 'aria-hidden': 'true' }, shape('path', { class: 'temple', d: TEMPLES }), shape('path', { class: 'base', d: LENS }), shape('path', { class: 'run', pathLength: '100', d: LENS }));
  const stepIcon = (state) => (state === 'running' ? star() : icon(state, state, state === 'waiting' ? '14' : '16', state === 'done' || state === 'failed' ? '2.4' : '2'));

  const setVerb = (slot, verb) => {
    const old = slot.lastElementChild;
    if (old.textContent === verb) return;
    if (old.textContent === '') {
      old.textContent = verb;
      fade(old, 220);
      return;
    }
    const next = words('span', { class: 'v' }, verb);
    slot.appendChild(next);
    if (typeof old.animate !== 'function') {
      old.remove();
      return;
    }
    const gone = old.animate(reduced() ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1, transform: 'translateY(0)' }, { opacity: 0, transform: 'translateY(-6px)' }], { duration: reduced() ? 120 : 140, easing: EASE, fill: 'forwards' });
    gone.onfinish = () => old.remove();
    fade(next, 220, 60);
  };

  const recordFor = (key) => {
    let record = records.get(key);
    if (record !== undefined) return record;
    const box = make('div', { class: 'box' });
    record = { node: make('div', { class: 'turn' }, box), box, verb: null, head: null, pos: null, list: null, part: null, rows: new Map(), why: new Set(), said: new Set(), folded: false };
    observer?.observe(record.node);
    records.set(key, record);
    return record;
  };

  /** The line of a question that needs no plan. */
  const line = (record, verb) => {
    if (record.verb !== null && record.head === null) return setVerb(record.verb, verb);
    record.verb = make('span', { class: 'vb', 'aria-hidden': 'true' }, words('span', { class: 'v' }, verb));
    record.head = null;
    record.rows.clear();
    record.box.replaceChildren(make('div', { class: 'wl' }, make('span', { class: 'slot' }, glasses()), record.verb));
    fade(record.box, 200, 0, 6);
  };

  /** The plan card: the line becomes its first line, the steps stand under it. */
  const card = (record, verb) => {
    record.verb = make('span', { class: 'vb', 'aria-hidden': 'true' }, words('span', { class: 'v' }, verb));
    record.pos = words('span', { class: 'pos', 'aria-hidden': 'true' }, '');
    const head = make('button', { type: 'button', class: 'phead', 'aria-expanded': 'true', 'data-worst': 'live' }, make('span', { class: 'slot' }, glasses()), record.verb, record.pos, chev());
    record.list = make('ol', { class: 'steps', 'aria-label': 'Steps' });
    record.part = make('div', { class: 'stw' }, record.list);
    const part = record.part;
    head.addEventListener('click', () => toggle(head, part));
    record.head = head;
    record.rows.clear();
    record.box.replaceChildren(make('div', { class: 'kard plan' }, head, part));
  };

  const fill = (record, li, step) => {
    li.setAttribute('data-st', step.state);
    const body = [make('span', { class: 'slot' }, stepIcon(step.state)), words('span', { class: 'st', title: step.text }, step.text)];
    if (step.note === undefined) {
      li.replaceChildren(make('div', { class: 'row' }, ...body, words('span', { class: 'vh' }, `, ${WORDS[step.state]}`)));
      return;
    }
    const shown = record.why.has(step.id);
    const button = make('button', { type: 'button', class: 'row why', 'aria-expanded': String(shown), 'aria-label': `${step.text}, ${WORDS[step.state]}` }, ...body, chev());
    const part = make('div', { class: 'whyt' }, words('p', {}, step.note));
    part.hidden = !shown;
    button.addEventListener('click', () => {
      if (toggle(button, part)) record.why.add(step.id);
      else record.why.delete(step.id);
    });
    li.replaceChildren(button, part);
  };

  const rows = (record, steps) => {
    for (const step of steps) {
      let row = record.rows.get(step.id);
      const added = row === undefined;
      if (added) {
        row = { li: make('li', {}), seen: '' };
        record.rows.set(step.id, row);
        record.list.appendChild(row.li);
      }
      const seen = `${step.state}\n${step.text}\n${step.note ?? ''}`;
      if (row.seen === seen) continue;
      row.seen = seen;
      fill(record, row.li, step);
      if (!added) fade(row.li.querySelector('.slot'), 160);
    }
  };

  const running = (record, { verb, steps }) => {
    record.node.setAttribute('class', 'turn think');
    record.node.setAttribute('role', 'group');
    record.node.setAttribute('aria-label', 'Rais is thinking');
    if (steps.length === 0) return line(record, verb);
    if (record.head === null) {
      const from = record.box.offsetHeight;
      card(record, verb);
      rows(record, steps);
      grow(record.box, from, record.box.offsetHeight, 420);
      Array.from(record.list.children).forEach((li, at) => fade(li, 200, 60 + at * 90, 6));
    } else {
      setVerb(record.verb, verb);
      rows(record, steps);
    }
    const at = positionOf(steps);
    record.pos.textContent = `${at} of ${steps.length}`;
    record.head.setAttribute('aria-label', `Steps, step ${at} of ${steps.length}`);
    // A new step is read out once; verbs never are.
    const started = steps.filter((step) => step.state === 'running' && !record.said.has(step.id));
    for (const step of started) record.said.add(step.id);
    const newest = started.at(-1);
    if (newest !== undefined) say(`Step ${steps.indexOf(newest) + 1} of ${steps.length}, ${newest.text}`);
  };

  /** The answer is there: the card folds to one line that opens again. */
  const fold = (record, { steps }) => {
    if (record.folded) return;
    record.folded = true;
    record.node.setAttribute('class', 'turn');
    record.node.removeAttribute('role');
    record.node.removeAttribute('aria-label');
    const live = record.head !== null;
    if (!live) card(record, '');
    rows(record, steps);
    const { worst, note } = summaryOf(steps);
    const sum = words('span', { class: 'sum' }, `${steps.length} steps`);
    record.head.replaceChildren(make('span', { class: 'slot' }, icon(worst, worst, '16', '2.4')), sum, chev());
    record.head.setAttribute('data-worst', worst);
    record.head.setAttribute('aria-label', `${steps.length} steps, ${note}`);
    const shown = live && record.head.getAttribute('aria-expanded') === 'true';
    record.head.setAttribute('aria-expanded', 'false');
    if (shown) {
      shut(record.part, 260);
      fade(sum);
    } else record.part.hidden = true;
  };

  return {
    /**
     * Fills the rows the list `msgs` holds for the run and the folded plans; a run without one stands at the end. `focused` is what had the focus before the list was drawn again.
     */
    paint(msgs, { run, plans }, now, focused = null) {
      const kept = new Set([...plans.map((plan) => plan.key), ...(run === null ? [] : [run.key])]);
      for (const [key, record] of records) {
        if (kept.has(key)) continue;
        observer?.unobserve(record.node);
        record.node.remove();
        records.delete(key);
      }
      for (const plan of plans) {
        const row = msgs.querySelector(`[data-run="${plan.key}"]`);
        if (row === null) continue;
        const record = recordFor(plan.key);
        // In place before it folds, so that its height can be measured.
        rehome(record, row, observer);
        fold(record, plan);
      }
      const spot = msgs.querySelector('.think');
      if (showsRun(run, now)) {
        const record = recordFor(run.key);
        if (spot === null) msgs.appendChild(record.node);
        else rehome(record, spot, observer);
        running(record, run);
      } else spot?.remove();
      if (focused !== null && msgs.contains(focused) && doc.activeElement !== focused) focused.focus({ preventScroll: true });
    },
  };
}
