// The feedback form: what happened, its kind, whom it concerns, who will read it, and the send. It slides over the chat
// like a thread. Trees are mounted by the Markdown module and the fields are created here, so what a person writes
// reaches the page only as a field value or a text node. Text, names and access keys live in memory only: none is
// stored, logged or put into the address.

import { el, icon } from './common.js?v=4c3843422647';
import { mount } from './markdown.js?v=1dfb22f56072';
import { CALM_MS, CURVE } from './motion.js?v=22ceab49f190';

const IN_MS = 280;
const OUT_MS = 200;
/** How far the chat underneath gives way, as a share of the width, and how much it darkens: as for a thread. */
const UNDER = 0.24;
const SHADED = 'brightness(.6)';
const FIND_AFTER_MS = 300;
/** The fewest letters the register is searched with. */
const FIND_FROM = 3;
const NAME_MAX = 100;

const KINDS = [
  ['IDEA', 'Idea', 'idea'],
  ['FEEDBACK', 'Feedback', 'chat'],
  ['PERSON', 'Working with someone', 'person'],
  ['COMPLIANCE', 'Compliance concern', 'scales'],
];
const COUNTRIES = [
  ['DE', 'Germany'],
  ['UK', 'United Kingdom'],
  ['Global', 'UzSU Global'],
];
const PICKS = { kind: 'Kind', about: 'About', seen: 'Seen by' };

const EMPTY = 'Write what happened';
const TOO_LONG = 'Too long';
const HOLDS_KEY = 'Take the access key out';
const NOT_SENT = 'Not sent. Try again.';
const LIMIT = 'Too many today. Try later.';
const CHANGED = 'The readers have changed';
const NO_READER = 'Nobody can read this yet';
const NO_NAMES = 'Couldn’t load. Try again';
const NO_SEARCH = 'Couldn’t search';

const button = (cls, action, children, attrs = {}) => el('button', { class: cls, type: 'button', 'data-action': action, ...attrs }, ...children);
const kindOf = (value) => KINDS.find(([kind]) => kind === value) ?? KINDS[1];
const countryName = (value) => COUNTRIES.find(([country]) => country === value)?.[1] ?? '';
const firstName = (name) => name.trim().split(/\s+/)[0];
const LIST = new Intl.ListFormat('en-GB', { type: 'conjunction' });
const firstNames = (names) => LIST.format(names.map(firstName));
const initials = (name) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => [...part][0] ?? '')
    .join('')
    .toUpperCase();
const blank = () => ({ text: '', kind: 'FEEDBACK', country: null, persons: [], globalOnly: false, anonymous: false, request: null });

/**
 * `api.feedback(op, fields)` is the call; `behind` what the page slides over; `toast` says words in the app's one toast, with
 * `{ done: true }` for what worked;
 * `opened` closes what else stands open; `moved` follows every change of what is open here.
 */
export function feedbackForm({ root, behind, api, reduced, toast, opened, moved, focusElse }) {
  const make = (tree) => mount(document, tree);
  const field = (tag, attrs) => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    return node;
  };

  const page = make(el('section', { class: 'fbpage' }));
  const scrim = make(el('div', { class: 'fbscrim', 'data-action': 'fb-unpick' }));
  const sheet = make(el('div', { class: 'fbpick', role: 'dialog', 'aria-modal': 'true' }));
  const ask = make(el('div', { class: 'fbdlg' }));
  for (const node of [page, scrim, sheet, ask]) node.hidden = true;

  page.append(
    make(el('header', { class: 'mhead' }, button('mback', 'fb-back', [icon('back'), 'Chat']), el('h2', { id: 'fbtitle' }))),
    make(el('div', { class: 'fbbody' }, el('div', { class: 'fbform' }), el('div', { class: 'fbkey' }))),
    make(el('div', { class: 'fbfoot' })),
  );
  root.append(page, scrim, sheet, ask);

  const title = page.querySelector('h2');
  // Focused when the page comes in, and left out of Tab's round.
  title.setAttribute('tabindex', '-1');
  const body = page.querySelector('.fbbody');
  const formView = page.querySelector('.fbform');
  const keyView = page.querySelector('.fbkey');
  const foot = page.querySelector('.fbfoot');

  const area = field('textarea', { class: 'fbta', 'aria-label': 'What happened', placeholder: 'What happened?', rows: '4' });
  const textError = make(el('p', { class: 'fberr', id: 'fbtexterr' }));
  const rows = make(el('div', { class: 'fbrows' }));
  const rowsError = make(el('p', { class: 'fberr' }));
  formView.append(area, textError, rows, rowsError);

  const footError = make(el('p', { class: 'fberr' }));
  const send = make(button('mb pri', 'fb-send', [el('span', { class: 'lb' }, 'Send'), el('span', { class: 'spin', 'aria-hidden': 'true' })], { 'aria-label': 'Send' }));
  const done = make(button('mb pri', 'fb-done', ['Done']));
  foot.append(footError, send, done);

  const state = {
    open: false,
    form: blank(),
    /** `country`, `textMax` and `subjectsMax`, once the server has said them. */
    setup: null,
    setupFailed: false,
    readers: { status: 'loading', names: [], shown: '' },
    /** The readers of the choice that is not taken, for the Seen-by picker. */
    other: null,
    busy: false,
    errors: { text: null, rows: null, foot: null },
    key: null,
    copied: false,
    pick: null,
    asking: false,
    query: '',
    matches: null,
    findError: null,
  };
  let opener = null;
  /** Each question about the readers has its turn, so that a late answer to an older one is dropped. */
  let readersTurn = 0;
  let findTurn = 0;
  let findTimer = null;
  /** What had the focus before the picker or the question took it. */
  let heldFocus = null;

  const call = async (op, fields = {}) => {
    try {
      return await api.feedback(op, fields);
    } catch {
      return { status: 0, body: null };
    }
  };

  const draft = (globalOnly = state.form.globalOnly) => ({
    kind: state.form.kind,
    country: state.form.country,
    globalOnly,
    persons: state.form.persons.map(({ id, name }) => (id === undefined ? { name } : { id })),
  });

  const namesOf = (reply) => (reply.status === 200 && Array.isArray(reply.body?.readers) ? reply.body.readers.filter((name) => typeof name === 'string') : null);

  const askReaders = async () => {
    const turn = ++readersTurn;
    state.other = null;
    state.errors.rows = null;
    state.readers = { status: 'loading', names: [], shown: '' };
    paint();
    if (state.setup === null) return;
    const reply = await call('readers', draft());
    if (turn !== readersTurn) return;
    const names = namesOf(reply);
    if (names !== null) state.readers = { status: 'ok', names, shown: String(reply.body.shown) };
    else state.readers = { status: reply.body?.state === 'no_reader' ? 'none' : 'failed', names: [], shown: '' };
    paint();
    if (state.pick === 'seen') drawPick();
  };

  const loadSetup = async () => {
    state.setupFailed = false;
    paint();
    const reply = await call('start');
    if (reply.status !== 200 || !Array.isArray(reply.body?.kinds)) {
      state.setupFailed = true;
      paint();
      return;
    }
    const { country, textMax, subjectsMax } = reply.body;
    state.setup = { country: countryName(country) === '' ? 'Global' : country, textMax, subjectsMax };
    state.form.country ??= state.setup.country;
    await askReaders();
  };

  const grow = () => {
    area.style.height = 'auto';
    if (area.scrollHeight > 0) area.style.height = `${area.scrollHeight}px`;
  };

  const faces = (names) => el('span', { class: 'fbfaces', 'aria-hidden': 'true' }, ...names.slice(0, 4).map((name) => el('i', null, initials(name))));

  const row = (action, label, value, spoken) =>
    button('fbrow', action, [el('span', { class: 'fbl' }, label), el('span', { class: 'fbv' }, ...value), icon('chevron', 16)], {
      'aria-haspopup': 'dialog',
      ...(spoken === null ? {} : { 'aria-label': `${label}: ${spoken}` }),
    });

  const seenRow = () => {
    const { status, names } = state.readers;
    if (status === 'ok') return row('fb-seen', 'Seen by', [faces(names), el('span', { class: 'tx' }, firstNames(names))], names.join(', '));
    if (state.setupFailed || status === 'failed') return row('fb-reload', 'Seen by', [el('span', { class: 'tx warn' }, NO_NAMES)], NO_NAMES);
    if (status === 'none') return row('fb-seen', 'Seen by', [el('span', { class: 'tx warn' }, NO_READER)], NO_READER);
    return row('fb-seen', 'Seen by', [el('span', { class: 'fbwait', 'aria-busy': 'true', 'aria-label': 'Loading' })], null);
  };

  const rowTrees = () => {
    const { kind, country, persons, anonymous } = state.form;
    const [, kindName, glyph] = kindOf(kind);
    const about = [countryName(country), ...persons.map(({ name }) => name)].filter((part) => part !== '').join(', ');
    return [
      row('fb-kind', 'Kind', [icon(glyph, 18), el('span', { class: 'tx' }, kindName)], kindName),
      row('fb-about', 'About', [el('span', { class: 'tx' }, about)], about),
      seenRow(),
      button('fbrow anon', 'fb-anon', [el('span', { class: 'fbl' }, 'Anonymous'), el('span', { class: 'sw', 'aria-hidden': 'true' })], {
        role: 'switch',
        'aria-checked': String(anonymous),
      }),
    ];
  };

  const line = (node, text) => {
    // Set only when it differs, so that a standing line is announced once.
    if (node.textContent !== (text ?? '')) node.textContent = text ?? '';
    node.hidden = text === null;
    // The chat keeps one live region: these lines are alerts only while they say something.
    if (text === null) node.removeAttribute('role');
    else node.setAttribute('role', 'alert');
  };

  const paint = () => {
    const keyUp = state.key !== null;
    const name = keyUp ? 'Your access key' : 'New feedback';
    title.textContent = keyUp ? '' : name;
    page.setAttribute('aria-label', name);
    formView.hidden = keyUp;
    keyView.hidden = !keyUp;
    send.hidden = keyUp;
    done.hidden = !keyUp;

    const active = document.activeElement;
    const held = rows.contains(active) ? active.dataset.action : null;
    rows.replaceChildren(...rowTrees().map(make));
    if (held !== null) (rows.querySelector(`[data-action="${held}"]`) ?? rows.querySelector('.fbrow'))?.focus({ preventScroll: true });

    line(textError, state.errors.text);
    area.setAttribute('aria-invalid', String(state.errors.text !== null));
    if (state.errors.text !== null) area.setAttribute('aria-describedby', 'fbtexterr');
    else area.removeAttribute('aria-describedby');
    line(rowsError, state.errors.rows);
    line(footError, keyUp ? null : state.errors.foot);
    area.readOnly = state.busy;

    const waiting = state.busy || (state.readers.status === 'loading' && !state.setupFailed);
    send.classList.toggle('busy', state.busy);
    send.classList.toggle('gone', state.readers.status === 'none');
    if (waiting) send.setAttribute('aria-disabled', 'true');
    else send.removeAttribute('aria-disabled');
    if (state.busy) send.setAttribute('aria-busy', 'true');
    else send.removeAttribute('aria-busy');
  };

  const drawKey = () => {
    keyView.replaceChildren(
      ...(state.key === null
        ? []
        : [
            make(el('span', { class: 'fbtile', 'aria-hidden': 'true' }, icon('key', 28))),
            make(el('h3', null, 'Your access key')),
            make(el('code', { class: 'fbcode' }, state.key)),
            make(button('mb sec', 'fb-copy', [icon('copy', 18), 'Copy key'])),
            make(el('p', null, 'The only way back to this report. It is shown once.')),
          ]),
    );
  };

  /* ---- The picker ---- */

  const option = (action, id, checked, label, { glyph = null, sub = null } = {}) =>
    button(
      glyph === null ? 'fbopt' : 'fbopt ico',
      action,
      [
        ...(glyph === null ? [] : [icon(glyph, 22)]),
        el('span', { class: 'fbo' }, label, ...(sub === null ? [] : [el('span', { class: 'fbsub' }, sub)])),
        icon('check'),
      ],
      { role: 'radio', 'aria-checked': String(checked), 'data-id': id },
    );

  const group = (name, options) => el('div', { class: 'fbgroup', role: 'radiogroup', 'aria-label': name }, ...options);

  const seenOptions = () => {
    const { globalOnly } = state.form;
    const mine = state.readers.status === 'ok' ? state.readers.names : null;
    const usual = globalOnly ? state.other : mine;
    const narrow = globalOnly ? mine : state.other;
    return [
      option('fb-scope', 'usual', !globalOnly, usual === null ? 'Usual readers' : firstNames(usual), {
        sub: usual === null ? null : usual.length === 1 ? '1 person' : `${usual.length} people`,
      }),
      option('fb-scope', 'global', globalOnly, 'UzSU Global only', { sub: narrow === null ? null : firstNames(narrow) }),
    ];
  };

  // The search field and what surrounds it stay in place while the register answers, so typing is not disturbed.
  const find = field('input', {
    class: 'fbfind',
    type: 'text',
    'aria-label': 'Find a person',
    placeholder: 'Find a person',
    maxlength: String(NAME_MAX),
    autocomplete: 'off',
    enterkeyhint: 'search',
  });
  const chosen = make(el('ul', { class: 'fbchosen' }));
  const found = make(el('div', { class: 'fbfound', 'aria-live': 'polite' }));

  const drawPeople = () => {
    const { persons } = state.form;
    chosen.replaceChildren(
      ...persons.map(({ name }, i) => make(el('li', null, el('span', null, name), button('fbx', 'fb-drop', [icon('close', 18)], { 'data-id': String(i), 'aria-label': `Remove ${name}` })))),
    );
    chosen.hidden = persons.length === 0;
    find.hidden = persons.length >= (state.setup?.subjectsMax ?? 0);
    const query = state.query.trim();
    const trees = [];
    if (!find.hidden && state.findError !== null) trees.push(el('p', { class: 'fberr', role: 'alert' }, state.findError));
    if (!find.hidden && state.matches !== null) {
      const taken = new Set(persons.map(({ id }) => id));
      state.matches.forEach(({ id, name }, i) => {
        if (!taken.has(id)) trees.push(button('fbmatch', 'fb-person', [icon('person', 18), el('span', null, name)], { 'data-id': String(i) }));
      });
      const same = (name) => name.toLowerCase() === query.toLowerCase();
      if (!state.matches.some(({ name }) => same(name)) && !persons.some(({ name }) => same(name)))
        trees.push(button('fbmatch', 'fb-written', [icon('plus', 18), el('span', null, `Add “${query}”`)]));
    }
    found.replaceChildren(...trees.map(make));
  };

  const drawPick = () => {
    const which = state.pick;
    if (which === null) return;
    const active = document.activeElement;
    const held = sheet.contains(active) && active !== find ? { act: active.dataset.action, id: active.dataset.id } : null;
    sheet.setAttribute('aria-label', PICKS[which]);
    const head = [make(el('i', { class: 'grab', 'aria-hidden': 'true' })), make(el('h2', null, PICKS[which]))];
    if (which === 'kind')
      sheet.replaceChildren(...head, make(group('Kind', KINDS.map(([kind, name, glyph]) => option('fb-set-kind', kind, kind === state.form.kind, name, { glyph })))));
    else if (which === 'seen') sheet.replaceChildren(...head, make(group('Seen by', seenOptions())));
    else {
      const scroll = make(el('div', { class: 'fbscroll' }, group('About', COUNTRIES.map(([country, name]) => option('fb-country', country, country === state.form.country, name)))));
      scroll.append(chosen, find, found);
      drawPeople();
      sheet.replaceChildren(...head, scroll, make(button('mb sec fbclose', 'fb-unpick', ['Done'])));
    }
    rove();
    if (held !== null) [...sheet.querySelectorAll('[data-action]')].find((node) => node.dataset.action === held.act && node.dataset.id === held.id)?.focus({ preventScroll: true });
  };

  /** One stop for Tab in the group of radios: the chosen one. The arrows go between them. */
  const rove = () => {
    for (const node of sheet.querySelectorAll('[role="radio"]')) node.setAttribute('tabindex', node.getAttribute('aria-checked') === 'true' ? '0' : '-1');
  };

  /* ---- Coming and going ---- */

  /** Shows or hides a layer; an interrupted move turns round from where it stands. */
  const layer = (node, show, away) => {
    node.turn = (node.turn ?? 0) + 1;
    const turn = node.turn;
    const was = node.hidden;
    const now = was ? null : globalThis.getComputedStyle?.(node);
    const from = now ? { transform: now.transform, opacity: now.opacity } : away;
    for (const running of node.getAnimations?.() ?? []) running.cancel();
    if (show) node.hidden = false;
    node.inert = !show;
    if ((!show && was) || typeof node.animate !== 'function') {
      node.hidden = !show;
      return;
    }
    const still = reduced();
    const to = show ? { transform: 'none', opacity: 1 } : away;
    const frames = still ? [{ opacity: was ? 0 : from.opacity }, { opacity: show ? 1 : 0 }] : [from, to];
    const run = node.animate(frames, { duration: still ? CALM_MS : show ? IN_MS : OUT_MS, easing: still ? 'linear' : CURVE, fill: 'both' });
    run.onfinish = () => {
      if (node.turn !== turn) return;
      if (!show) node.hidden = true;
      run.cancel();
    };
  };

  const slide = (coming) => {
    layer(page, coming, { transform: 'translateX(100%)', opacity: 1 });
    if (reduced()) return;
    const flat = { transform: 'none', filter: 'none' };
    const under = { transform: `translateX(${-UNDER * 100}%)`, filter: SHADED };
    for (const node of behind) node.animate?.(coming ? [flat, under] : [under, flat], { duration: coming ? IN_MS : OUT_MS, easing: CURVE });
  };

  const FADE = { transform: 'none', opacity: 0 };
  /** A sheet rises from the foot; beside the menu it is a small window in the middle and grows into place. */
  const sheetAway = () => (globalThis.matchMedia?.('(min-width: 872px)').matches ? { transform: 'scale(.95)', opacity: 0 } : { transform: 'translateY(100%)', opacity: 1 });

  const openPick = (which) => {
    if (state.busy || state.pick !== null) return;
    heldFocus = document.activeElement?.dataset?.action ?? null;
    state.pick = which;
    state.query = '';
    state.matches = null;
    state.findError = null;
    find.value = '';
    drawPick();
    page.inert = true;
    layer(scrim, true, FADE);
    layer(sheet, true, sheetAway());
    moved();
    (sheet.querySelector('[aria-checked="true"]') ?? sheet.querySelector('button'))?.focus({ preventScroll: true });
    if (which === 'seen') askOther();
  };

  const askOther = async () => {
    if (state.setup === null) return;
    const turn = readersTurn;
    const names = namesOf(await call('readers', draft(!state.form.globalOnly)));
    if (turn !== readersTurn || names === null) return;
    state.other = names;
    if (state.pick === 'seen') drawPick();
  };

  const refocusRow = () => {
    if (heldFocus !== null) rows.querySelector(`[data-action="${heldFocus}"]`)?.focus({ preventScroll: true });
    heldFocus = null;
  };

  const closePick = ({ refocus = true } = {}) => {
    if (state.pick === null) return;
    state.pick = null;
    globalThis.clearTimeout(findTimer);
    findTurn += 1;
    layer(scrim, false, FADE);
    layer(sheet, false, sheetAway());
    page.inert = !state.open;
    moved();
    if (refocus) refocusRow();
  };

  const openAsk = () => {
    if (state.asking) return;
    state.asking = true;
    ask.replaceChildren(
      make(el('div', { class: 'fbscrim', 'data-action': 'fb-stay' })),
      make(
        el(
          'div',
          { class: 'dlg', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'fbasktitle' },
          el('h2', { id: 'fbasktitle' }, 'Close without copying the key?'),
          el('p', null, 'It cannot be shown again.'),
          el('div', { class: 'row2' }, button('mb sec', 'fb-stay', ['Go back']), button('mb dang', 'fb-drop-key', ['Close'])),
        ),
      ),
    );
    page.inert = true;
    layer(ask, true, FADE);
    moved();
    ask.querySelector('[data-action="fb-stay"].mb').focus({ preventScroll: true });
  };

  const closeAsk = () => {
    if (!state.asking) return;
    state.asking = false;
    layer(ask, false, FADE);
    page.inert = !state.open;
    moved();
    keyView.querySelector('[data-action="fb-copy"]')?.focus({ preventScroll: true });
  };

  const hide = (refocus) => {
    closePick({ refocus: false });
    state.open = false;
    state.asking = false;
    layer(ask, false, FADE);
    state.key = null;
    state.copied = false;
    drawKey();
    slide(false);
    root.classList.remove('feedbackon');
    moved();
    if (!refocus) return;
    if (opener?.isConnected === true) opener.focus({ preventScroll: true });
    if (opener === null || document.activeElement !== opener) focusElse();
  };

  /** Leaves the page; false when a key that was not copied is asked about first. */
  const close = ({ refocus = true } = {}) => {
    if (!state.open) return true;
    if (state.key !== null && !state.copied) {
      closePick({ refocus: false });
      openAsk();
      return false;
    }
    hide(refocus);
    // An anonymous text is not kept behind a closed page; one on its way stays until its answer is known.
    if (state.form.anonymous && !state.busy) fresh();
    return true;
  };

  /** One step back: the question, then the picker, then the page. False when there is nothing to leave. */
  const back = () => {
    if (!state.open) return false;
    if (state.asking) closeAsk();
    else if (state.pick !== null) closePick();
    else close();
    return true;
  };

  const show = (from) => {
    if (state.open) return;
    opened();
    state.open = true;
    opener = from ?? null;
    paint();
    slide(true);
    root.classList.add('feedbackon');
    moved();
    grow();
    body.scrollTop = 0;
  };

  /** Opens the form, with `text` in place of what was half written when words are given. */
  const open = ({ text = '', from = document.activeElement } = {}) => {
    const words = text.trim();
    if (words !== '' && state.key === null && !state.busy) {
      state.form.text = words;
      state.errors.text = null;
    }
    if (area.value !== state.form.text) area.value = state.form.text;
    const wasOpen = state.open;
    show(from);
    if (wasOpen) return;
    if (globalThis.matchMedia?.('(min-width: 872px)').matches) area.focus({ preventScroll: true });
    else title.focus({ preventScroll: true });
    if (state.setup === null) loadSetup();
    else if (!state.busy) askReaders();
  };

  /* ---- Sending ---- */

  const failed = (where, text) => {
    state.errors[where] = text;
    paint();
    if (where === 'text' && state.open) area.focus({ preventScroll: true });
  };

  const fresh = () => {
    state.form = { ...blank(), country: state.setup?.country ?? null };
    state.errors = { text: null, rows: null, foot: null };
    state.readers = { status: 'loading', names: [], shown: '' };
    readersTurn += 1;
    area.value = '';
    grow();
  };

  const submit = async () => {
    if (state.busy) return;
    if (state.setupFailed) return loadSetup();
    const { status, shown } = state.readers;
    if (status === 'loading' || status === 'none') return;
    if (status === 'failed') return askReaders();
    state.errors = { text: null, rows: null, foot: null };
    const { text, anonymous } = state.form;
    if (text.trim() === '') return failed('text', EMPTY);
    if (text.length > state.setup.textMax) return failed('text', TOO_LONG);
    state.form.request ??= globalThis.crypto.randomUUID();
    state.busy = true;
    paint();
    const reply = await call('send', { ...draft(), request: state.form.request, text, anonymous, shown });
    state.busy = false;
    const answer = reply.status === 200 ? reply.body?.state : null;
    // With no answer the send may have arrived, so a retry carries the same id.
    if (answer === 'sent') return arrived(reply.body);
    if (!state.open) toast(NOT_SENT);
    if (typeof answer !== 'string') return failed('foot', NOT_SENT);
    state.form.request = null;
    if (answer === 'readers_changed') {
      readersTurn += 1;
      state.other = null;
      state.readers = { status: 'ok', names: namesOf(reply) ?? [], shown: String(reply.body.shown) };
      return failed('rows', CHANGED);
    }
    if (answer === 'no_reader') {
      state.readers = { status: 'none', names: [], shown: '' };
      return paint();
    }
    if (answer === 'holds_key') return failed('text', HOLDS_KEY);
    if (answer === 'empty') return failed('text', EMPTY);
    if (answer === 'too_long') return failed('text', TOO_LONG);
    failed('foot', answer === 'limit' ? LIMIT : NOT_SENT);
  };

  const arrived = ({ key }) => {
    fresh();
    if (typeof key !== 'string') {
      if (state.open) hide(true);
      toast('Sent', { done: true });
      return;
    }
    // The key is shown once, so the page comes back for it if it was left while the send ran.
    closePick({ refocus: false });
    state.key = key;
    state.copied = false;
    drawKey();
    const wasOpen = state.open;
    show(null);
    if (wasOpen) paint();
    keyView.querySelector('[data-action="fb-copy"]').focus({ preventScroll: true });
  };

  const copyKey = async () => {
    const { key } = state;
    try {
      await navigator.clipboard.writeText(key);
    } catch {
      toast('Couldn’t copy');
      return;
    }
    if (state.key !== key) return;
    state.copied = true;
    toast('Copied', { done: true });
  };

  /* ---- What the person does ---- */

  /** What is sent after a change is another report: under the old id the server would answer for the one before. */
  const edited = () => {
    state.form.request = null;
    state.errors.foot = null;
  };

  const changed = () => {
    edited();
    askReaders();
  };

  const addPerson = (person) => {
    if (state.form.persons.length >= state.setup.subjectsMax) return;
    state.form.persons = [...state.form.persons, person];
    state.query = '';
    state.matches = null;
    find.value = '';
    drawPeople();
    changed();
    if (!find.hidden) find.focus({ preventScroll: true });
  };

  const actions = {
    'fb-back': () => back(),
    'fb-done': () => close(),
    'fb-send': () => submit(),
    'fb-copy': () => copyKey(),
    'fb-stay': () => closeAsk(),
    'fb-drop-key': () => hide(true),
    'fb-kind': () => openPick('kind'),
    'fb-about': () => state.setup !== null && openPick('about'),
    'fb-seen': () => state.readers.status !== 'loading' && openPick('seen'),
    'fb-reload': () => (state.setup === null ? loadSetup() : askReaders()),
    'fb-anon': () => {
      if (state.busy) return;
      state.form.anonymous = !state.form.anonymous;
      edited();
      paint();
    },
    'fb-unpick': () => closePick(),
    'fb-set-kind': (id) => {
      const same = state.form.kind === id;
      state.form.kind = id;
      closePick();
      if (!same) changed();
    },
    'fb-scope': (id) => {
      const only = id === 'global';
      const same = state.form.globalOnly === only;
      state.form.globalOnly = only;
      closePick();
      if (!same) changed();
    },
    'fb-country': (id) => {
      if (state.form.country === id) return;
      state.form.country = id;
      drawPick();
      sheet.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
      changed();
    },
    'fb-person': (id) => addPerson(state.matches[Number(id)]),
    'fb-written': () => addPerson({ name: state.query.trim() }),
    'fb-drop': (id) => {
      state.form.persons = state.form.persons.filter((_, i) => i !== Number(id));
      drawPeople();
      changed();
      if (!find.hidden) find.focus({ preventScroll: true });
    },
  };

  const onClick = (event) => {
    const target = event.target.closest('[data-action]');
    if (target === null || target.getAttribute('aria-disabled') === 'true') return;
    actions[target.dataset.action]?.(target.dataset.id);
  };
  for (const node of [page, scrim, sheet, ask]) node.addEventListener('click', onClick);

  area.addEventListener('input', () => {
    state.form.text = area.value;
    const said = state.errors.text !== null || state.errors.foot !== null;
    state.errors.text = null;
    edited();
    if (said) paint();
    grow();
  });

  const search = async (name) => {
    const turn = ++findTurn;
    const reply = await call('people', { name });
    if (turn !== findTurn) return;
    state.matches = reply.status === 200 && Array.isArray(reply.body?.people) ? reply.body.people : null;
    state.findError = state.matches !== null ? null : reply.status === 429 ? LIMIT : NO_SEARCH;
    drawPeople();
  };

  find.addEventListener('input', () => {
    state.query = find.value;
    state.matches = null;
    state.findError = null;
    findTurn += 1;
    globalThis.clearTimeout(findTimer);
    const name = state.query.trim();
    if ([...name].length >= FIND_FROM) findTimer = globalThis.setTimeout(() => search(name), FIND_AFTER_MS);
    drawPeople();
  });

  sheet.addEventListener('keydown', (event) => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    const radios = [...sheet.querySelectorAll('[role="radio"]')];
    const at = radios.indexOf(event.target);
    if (step === undefined || at === -1) return;
    event.preventDefault();
    radios[(at + step + radios.length) % radios.length].focus({ preventScroll: true });
  });

  return {
    open,
    close,
    back,
    isOpen: () => state.open,
    /** The controls of the picker or the question while it is up, which holds Tab and the page behind it. */
    stops: () => {
      const over = state.asking ? ask : state.pick === null ? null : sheet;
      return over === null ? null : [...over.querySelectorAll('button, input')].filter((node) => !node.hidden && node.getAttribute('tabindex') !== '-1');
    },
    /** What can be open, the topmost first, for Telegram's Back and Escape. */
    layers: [
      { open: () => state.asking, close: back },
      { open: () => state.pick !== null, close: back },
      { open: () => state.open, close: back },
    ],
  };
}
