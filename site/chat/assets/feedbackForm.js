// The feedback form: what happened, its kind, whom it concerns, who will read it, and the send. It slides over the chat
// like a thread. Trees are mounted by the Markdown module and the fields are created here, so what a person writes
// reaches the page only as a field value or a text node. Text, names and access keys live in memory only: none is
// stored, logged or put into the address.

import { el, icon, keepsOpen, keepsVertical } from './common.js?v=7b3fe16f990a';
import {
  arrival, button, caller, COUNTRIES, countryName, FADE, field, HOLDS_KEY, KINDS, kindOf, LIMIT, line, make, movement, NOT_SENT, pageHead, question, TOO_LONG,
} from './feedbackShared.js?v=0a261d5f106a';
import { CALM_MS, CURVE, GLIDE_MS } from './motion.js?v=3b9f05f6c709';

const FIND_AFTER_MS = 300;
/** The fewest letters the register is searched with. */
const FIND_FROM = 3;
const NAME_MAX = 100;

const PICKS = { kind: 'Kind', about: 'About', seen: 'Seen by' };

const EMPTY = 'Write what happened';
const CHANGED = 'The readers have changed';
const NO_READER = 'Nobody can read this yet';
const NO_NAMES = 'Couldn’t load. Try again';
const NO_SEARCH = 'Couldn’t search';

const firstName = (name) => name.trim().split(/\s+/)[0];
const LIST = new Intl.ListFormat('en-GB', { type: 'conjunction' });
/** Who reads, in one line. Only the names of people are cut to the first; anything else is shown whole. */
const inLine = ({ names, named }) => LIST.format(named ? names.map(firstName) : names);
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
 * `mine` opens "My cases"; `opened` closes what else stands open, and is false when that asks first and runs `then`
 * once it has gone; `covered` is whether another page holds unsent words; `moved` follows every change of what is open
 * here.
 */
export function feedbackForm({ root, behind, home, api, reduced, toast, mine, listed, opened, covered, moved, focusElse }) {
  const webApp = globalThis.Telegram?.WebApp ?? null;
  const { layer, slide: slidePage } = movement({ behind, reduced });
  const call = caller(api);

  const page = make(el('section', { class: 'fbpage' }));
  const scrim = make(el('div', { class: 'fbscrim', 'data-action': 'fb-unpick' }));
  const sheet = make(el('div', { class: 'fbpick', role: 'dialog', 'aria-modal': 'true' }));
  const ask = make(el('div', { class: 'fbdlg' }));
  for (const node of [page, scrim, sheet, ask]) node.hidden = true;

  page.append(
    make(pageHead('fb-back', 'fbtitle')),
    make(el('div', { class: 'fbbody' }, el('div', { class: 'fbform' }), el('div', { class: 'fbkey' }))),
    make(el('div', { class: 'fbfoot' })),
  );
  root.append(page, scrim, sheet, ask);

  const title = page.querySelector('h2');
  // Focused when the page comes in, and left out of Tab's round.
  title.setAttribute('tabindex', '-1');
  // Holds the focus while it slides in.
  page.setAttribute('tabindex', '-1');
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
    pick: null,
    asking: false,
    query: '',
    matches: null,
    findError: null,
  };
  let opener = null;
  /** Whether the page has arrived. */
  let there = () => true;
  /** Each question about the readers has its turn, so that a late answer to an older one is dropped. */
  let readersTurn = 0;
  let findTurn = 0;
  let findTimer = null;
  /** What had the focus before the picker or the question took it. */
  let heldFocus = null;

  const draft = (globalOnly = state.form.globalOnly) => ({
    kind: state.form.kind,
    country: state.form.country,
    globalOnly,
    persons: state.form.persons.map(({ id, name }) => (id === undefined ? { name } : { id })),
  });

  const readersOf = (reply) =>
    reply.status === 200 && Array.isArray(reply.body?.readers) ? { names: reply.body.readers.filter((name) => typeof name === 'string'), named: reply.body.named === true } : null;

  const askReaders = async () => {
    const turn = ++readersTurn;
    state.other = null;
    state.errors.rows = null;
    // The names on the page are kept until the new ones are here, to be seen going.
    const { status, before } = state.readers;
    state.readers = { status: 'loading', names: [], shown: '', before: status === 'ok' ? state.readers : before };
    paint();
    if (state.setup === null) return;
    const reply = await call('readers', draft());
    if (turn !== readersTurn) return;
    const readers = readersOf(reply);
    if (readers !== null) state.readers = { status: 'ok', ...readers, shown: String(reply.body.shown) };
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

  const whoReads = (readers) => [faces(readers.names), el('span', { class: 'tx' }, inLine(readers))];

  const seenRow = () => {
    const { status, names, before } = state.readers;
    if (status === 'ok') return row('fb-seen', 'Seen by', whoReads(state.readers), names.join(', '));
    if (state.setupFailed || status === 'failed') return row('fb-reload', 'Seen by', [el('span', { class: 'tx warn' }, NO_NAMES)], NO_NAMES);
    if (status === 'none') return row('fb-seen', 'Seen by', [el('span', { class: 'tx warn' }, NO_READER)], NO_READER);
    const gone = before === undefined ? [] : [el('span', { class: 'fbgone', 'aria-hidden': 'true' }, ...whoReads(before))];
    return row('fb-seen', 'Seen by', [...gone, el('span', { class: 'fbwait', 'aria-busy': 'true', 'aria-label': 'Loading' })], null);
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

  /** The rows as they were drawn last: one that says the same again is left alone. */
  let drawn = [];

  /** Puts a row in the place of another: what it says fades in, and its height goes on from where the other stood. */
  const swapRow = (old, tree) => {
    const fresh = make(tree);
    const from = typeof fresh.animate === 'function' ? old.getBoundingClientRect().height : 0;
    rows.insertBefore(fresh, old);
    old.remove();
    if (typeof fresh.animate !== 'function') return;
    const calm = reduced();
    if (fresh.querySelector('.fbwait') === null) fresh.querySelector('.fbv').animate([{ opacity: 0 }, { opacity: 1 }], { duration: calm ? CALM_MS : GLIDE_MS, easing: 'ease-out' });
    const to = fresh.getBoundingClientRect().height;
    if (!calm && from > 0 && Math.abs(to - from) >= 1) {
      fresh.animate([{ height: `${from}px`, overflow: 'hidden' }, { height: `${to}px`, overflow: 'hidden' }], { duration: GLIDE_MS, easing: CURVE });
    }
  };

  const paint = () => {
    const keyUp = state.key !== null;
    const name = keyUp ? 'Sent' : 'New feedback';
    title.textContent = keyUp ? '' : name;
    page.setAttribute('aria-label', name);
    formView.hidden = keyUp;
    keyView.hidden = !keyUp;
    send.hidden = keyUp;
    done.hidden = !keyUp;

    const active = document.activeElement;
    const held = rows.contains(active) ? active.dataset.action : null;
    // The Anonymous row is kept and only turned, so that its switch moves to its new place.
    const trees = rowTrees();
    const standing = rows.querySelector('[data-action="fb-anon"]');
    const before = drawn;
    drawn = trees.slice(0, -1).map((tree) => JSON.stringify(tree));
    if (standing === null) rows.replaceChildren(...trees.map(make));
    else {
      standing.setAttribute('aria-checked', String(state.form.anonymous));
      [...rows.children].slice(0, -1).forEach((node, i) => {
        if (drawn[i] !== before[i]) swapRow(node, trees[i]);
      });
    }
    // Who reads is asked again from its own row, which then has another action, and has the first one back if that fails.
    const other = { 'fb-reload': 'fb-seen', 'fb-seen': 'fb-reload' }[held];
    const at = other !== undefined && rows.querySelector(`[data-action="${held}"]`) === null ? other : held;
    if (at !== null) (rows.querySelector(`[data-action="${at}"]`) ?? rows.querySelector('.fbrow'))?.focus({ preventScroll: true });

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
    hold();
  };

  const drawKey = () => {
    keyView.replaceChildren(
      ...(state.key === null
        ? []
        : [
            make(el('span', { class: 'fbtile', 'aria-hidden': 'true' }, icon('check', 28))),
            make(el('h3', null, 'Sent')),
            make(el('p', { id: 'fbwant' }, 'Want to read replies? Keep this key.')),
            make(el('code', { class: 'fbcode', id: 'fbcode' }, state.key)),
            make(button('mb sec', 'fb-copy', [icon('copy', 18), 'Copy key'])),
            make(el('p', { id: 'fbonce' }, 'It is shown once.')),
          ]),
    );
    // With the button that takes the key, the key and that it is shown once are read out.
    keyView.querySelector('[data-action="fb-copy"]')?.setAttribute('aria-describedby', 'fbcode fbonce');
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
    const mine = state.readers.status === 'ok' ? state.readers : null;
    const usual = globalOnly ? state.other : mine;
    const narrow = globalOnly ? mine : state.other;
    return [
      option('fb-scope', 'usual', !globalOnly, usual === null ? 'Usual readers' : inLine(usual), {
        sub: usual === null ? null : usual.names.length === 1 ? '1 person' : `${usual.names.length} people`,
      }),
      option('fb-scope', 'global', globalOnly, 'UzSU Global only', { sub: narrow === null ? null : inLine(narrow) }),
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

  const slide = (coming) => slidePage(page, coming);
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
    const other = readersOf(await call('readers', draft(!state.form.globalOnly)));
    if (turn !== readersTurn || other === null) return;
    state.other = other;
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

  /** What the question's way out goes on to, when leaving was for somewhere else. */
  let leaving;

  /** When the key came up. */
  let keyShownAt = 0;

  /** Whether leaving the page would lose an anonymous report. A send that runs has nothing to discard. */
  const atRisk = () => !state.busy && state.form.anonymous && state.form.text.trim() !== '';

  /** While something would be lost, or is on its way, Telegram asks before it closes and takes no swipe for its own. */
  const hold = () => {
    // A key nobody has seen yet counts too; once it was on the page, keeping it is optional.
    const on = state.busy || atRisk() || (state.key !== null && !state.open);
    keepsOpen(webApp, on, 'feedback');
    keepsVertical(webApp, on, 'feedback');
  };

  const openAsk = (then) => {
    leaving = then;
    if (state.asking) return;
    state.asking = true;
    ask.replaceChildren(...question({ titleId: 'fbasktitle', head: 'Discard this report?', stay: ['fb-stay', 'Keep writing'], go: ['fb-discard', 'Discard'] }));
    page.inert = true;
    layer(ask, true, FADE);
    moved();
    ask.querySelector('[data-action="fb-stay"].mb').focus({ preventScroll: true });
  };

  const closeAsk = ({ refocus = true } = {}) => {
    if (!state.asking) return;
    state.asking = false;
    layer(ask, false, FADE);
    page.inert = !state.open;
    moved();
    if (refocus) area.focus({ preventScroll: true });
  };

  const hide = (refocus) => {
    closePick({ refocus: false });
    state.open = false;
    state.asking = false;
    layer(ask, false, FADE);
    state.key = null;
    drawKey();
    slide(false);
    hold();
    moved();
    if (!refocus) return;
    if (opener?.isConnected === true) opener.focus({ preventScroll: true });
    if (opener === null || document.activeElement !== opener) focusElse();
  };

  /** Takes the page off. An anonymous text is not kept behind a closed page; one on its way stays until its answer is known. */
  const leave = (refocus) => {
    hide(refocus);
    if (state.form.anonymous && !state.busy) fresh();
  };

  /** Leaves the page; false when something would be lost and is asked about first. `then` runs if it is given up. */
  const close = ({ refocus = true, then } = {}) => {
    if (!state.open) return true;
    if (atRisk()) {
      closePick({ refocus: false });
      openAsk(then);
      return false;
    }
    leave(refocus);
    return true;
  };

  const discard = () => {
    const then = leaving;
    leave(then === undefined);
    then?.();
  };

  /** One step back: the question, then the picker, then the page. False when there is nothing to leave. */
  const back = () => {
    if (!state.open) return false;
    if (state.asking) closeAsk();
    else if (state.pick !== null) closePick();
    else close();
    return true;
  };

  /** Returns the run of the page's movement. */
  const show = (from) => {
    if (state.open) return undefined;
    state.open = true;
    opener = from ?? null;
    page.querySelector('.mback span').textContent = home();
    // Opened by a typed command, the page gives the focus back to the field only with a mouse: a phone would bring its keyboard up.
    if (opener?.matches?.('textarea') && globalThis.matchMedia?.('(hover:hover) and (pointer:fine)').matches !== true) opener = null;
    paint();
    const run = slide(true);
    moved();
    grow();
    body.scrollTop = 0;
    return run;
  };

  /** Opens the form, with `text` in it when words are given, which `free` allows. */
  const open = ({ text = '', from = document.activeElement } = {}) => {
    if (!state.open && !opened(() => open({ text, from }))) return;
    const words = text.trim();
    if (words !== '' && words !== state.form.text && state.key === null && !state.busy) {
      state.form.text = words;
      state.errors.text = null;
      edited();
    }
    if (area.value !== state.form.text) area.value = state.form.text;
    const wasOpen = state.open;
    const run = show(from);
    if (wasOpen) return;
    there = arrival(page, run, globalThis.matchMedia?.('(min-width: 872px)').matches ? area : title);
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
    hold();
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
      state.readers = { status: 'ok', ...(readersOf(reply) ?? { names: [], named: false }), shown: String(reply.body.shown) };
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
      // Over the page Feedback there is no way to offer: the person is back on it.
      toast('Sent', { done: true, ...(listed() ? {} : { act: { label: 'My feedback', run: mine } }) });
      return;
    }
    // The key is shown once, so the page comes back for it if it was left while the send ran. Unsent words on another
    // page are not covered for it: the way to it is offered instead.
    closePick({ refocus: false });
    closeAsk({ refocus: false });
    state.key = key;
    drawKey();
    hold();
    if (!state.open && (covered() || !opened(() => open({ from: null })))) {
      toast('Sent', { done: true, act: { label: 'Open', run: () => open({ from: null }) } });
      return;
    }
    const wasOpen = state.open;
    show(null);
    if (wasOpen) paint();
    keyShownAt = Date.now();
    keyView.querySelector('[data-action="fb-copy"]').focus({ preventScroll: true });
  };

  /** Done stands where Send stood: a second tap on Send must not close the key it brought. */
  const doneWithKey = () => {
    if (Date.now() - keyShownAt >= 600) close();
  };

  const copyKey = async () => {
    const { key } = state;
    try {
      await navigator.clipboard.writeText(key);
    } catch {
      toast('Couldn’t copy');
      return;
    }
    if (state.key === key) toast('Copied', { done: true });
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
    // With the last person who may be added the field goes, and the way on is what is left.
    (find.hidden ? sheet.querySelector('.fbclose') : find)?.focus({ preventScroll: true });
  };

  const actions = {
    'fb-back': () => back(),
    'fb-done': doneWithKey,
    'fb-send': () => submit(),
    'fb-copy': () => copyKey(),
    'fb-stay': () => closeAsk(),
    'fb-discard': () => discard(),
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
    // A page still sliding in takes no press but Back; what lies over it is not the page.
    if (page.contains(target) && target.dataset.action !== 'fb-back' && !there()) return;
    actions[target.dataset.action]?.(target.dataset.id);
  };
  for (const node of [page, scrim, sheet, ask]) node.addEventListener('click', onClick);

  area.addEventListener('input', () => {
    state.form.text = area.value;
    const said = state.errors.text !== null || state.errors.foot !== null;
    state.errors.text = null;
    edited();
    if (said) paint();
    else hold();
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
    /** Whether it can take words from elsewhere: it holds none, no key, and nothing is on its way. */
    free: () => !state.busy && state.key === null && state.form.text.trim() === '',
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
