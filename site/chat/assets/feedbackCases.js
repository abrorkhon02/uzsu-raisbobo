// The page Feedback: the way to give some, the list of what a person sent under their name, one case, and the way back to
// an anonymous report by its access key. One page over the chat that goes from the list to a case and back. Case texts and keys live in memory only,
// while their view is open: none is stored, logged or put into the address, and they reach the page only as a field value
// or a text node.

import { el, icon, keepsOpen, keepsVertical, placeTile, reloadButton, reloading } from './common.js?v=7b3fe16f990a';
import { arrival, FADE, HOLDS_KEY, LIMIT, NOT_SENT, TOO_LONG, button, caller, countryName, dayOf, field, kindOf, line, make, movement, pageHead, question } from './feedbackShared.js?v=84eb0643f0ab';

/** Where a case stands, in the words and icons its sender reads. */
const STATES = {
  RECEIVED: ['Received', 'check'],
  SEEN: ['Seen', 'seen'],
  IN_PROGRESS: ['In progress', 'clock'],
  IMPLEMENTED: ['Done', 'done'],
  DECLINED: ['Declined', 'declined'],
  WITHDRAWN: ['Withdrawn', 'withdrawn'],
};
const CLOSED = new Set(['IMPLEMENTED', 'DECLINED', 'WITHDRAWN']);
const stateOf = (status) => STATES[status] ?? STATES.RECEIVED;

const NO_REPORT = 'No report has this key';
const TRIES = 'Too many tries. Try later.';
const NOT_OPENED = 'Couldn’t open. Try again.';
const NOT_WITHDRAWN = 'Not withdrawn. Try again.';
const NO_CASES = 'Couldn’t load your feedback';
const NO_CASE = 'Couldn’t load this feedback';
const GONE = 'This feedback is not here';

/** A state's icon in its circle; the states that say work was done carry the accent. */
const tile = (name, size) => el('span', { class: name === 'clock' || name === 'done' ? 'fbdot on' : 'fbdot', 'aria-hidden': 'true' }, icon(name, size));
const caseOf = (reply) => (reply.status === 200 && reply.body?.state === 'done' && reply.body.case !== null && typeof reply.body.case === 'object' ? reply.body.case : null);

/**
 * `api.feedback(op, fields)` is the call; `behind` what the page slides over; `toast` says words in the app's one toast; `opened` closes what else stands open, and
 * is false when that asks first and runs `then` once it has gone; `moved` follows every change of what is open here.
 * `give(from)` opens the form, which lies over this page.
 */
export function feedbackCases({ root, behind, home, api, reduced, toast, opened, moved, focusElse, give }) {
  const { layer, slide, swap } = movement({ behind, reduced });
  const call = caller(api);
  const wide = () => globalThis.matchMedia?.('(min-width: 872px)').matches === true;
  const webApp = globalThis.Telegram?.WebApp ?? null;

  const page = make(el('section', { class: 'fbpage fbmine' }));
  const ask = make(el('div', { class: 'fbdlg' }));
  page.hidden = true;
  ask.hidden = true;
  page.append(
    make(pageHead('fbc-back', 'fbctitle')),
    make(
      el(
        'div',
        { class: 'fbbody' },
        // The list's own head: the large title, and on the place's tile how many were sent and the way to give one more.
        el(
          'div',
          { class: 'fbtop' },
          el('p', { class: 'tktitle pltitle', 'aria-hidden': 'true' }, 'Feedback'),
          placeTile('feedback', 'div', { class: 'plhead fbhead' }, el('div', { class: 'pltext' }, el('p', { class: 'plbig fbsent' }), button('plbtn fbgive', 'fbc-give', [icon('plus', 18, '2.4'), el('span', null, 'Give feedback')]))),
        ),
        el('div', { class: 'fblist' }),
        el('div', { class: 'fbcaseview' }),
        el('div', { class: 'fbkeyin' }),
      ),
    ),
    make(el('div', { class: 'fbfoot' })),
  );
  root.append(page);

  const title = page.querySelector('h2');
  title.setAttribute('tabindex', '-1');
  // Holds the focus while it slides in.
  page.setAttribute('tabindex', '-1');
  const backName = page.querySelector('.mback span');
  const body = page.querySelector('.fbbody');
  const views = { list: page.querySelector('.fblist'), case: page.querySelector('.fbcaseview'), key: page.querySelector('.fbkeyin') };
  const foot = page.querySelector('.fbfoot');
  const top = page.querySelector('.fbtop');
  const sent = page.querySelector('.fbsent');

  const sendButton = (cls, action, children, attrs) => make(button(cls, action, [...children, el('span', { class: 'spin', 'aria-hidden': 'true' })], attrs));

  const keyField = field('input', {
    class: 'fbkeyf',
    type: 'text',
    'aria-label': 'Access key',
    placeholder: 'XXXX-XXXX-XXXX-XXXX',
    autocomplete: 'off',
    autocapitalize: 'characters',
    spellcheck: 'false',
    enterkeyhint: 'go',
    maxlength: '64',
  });
  const keyError = make(el('p', { class: 'fberr', id: 'fbkeyerr' }));
  const keyOpen = sendButton('mb pri fbopen', 'fbc-open', [el('span', { class: 'lb' }, 'Open')], { 'aria-label': 'Open' });
  views.key.append(keyField, keyError, keyOpen);

  const moreError = make(el('p', { class: 'fberr' }));
  const moreBox = make(el('div', { class: 'fbans' }));
  const moreField = field('input', { type: 'text', 'aria-label': 'Add details or reply', placeholder: 'Add details or reply', autocomplete: 'off', enterkeyhint: 'send' });
  const moreSend = sendButton('fbsend', 'fbc-more', [el('span', { class: 'lb' }, icon('send', 18))], { 'aria-label': 'Send' });
  moreBox.append(moreField, moreSend);
  const withdraw = sendButton('mb del', 'fbc-ask', [el('span', { class: 'lb' }, 'Withdraw')], { 'aria-label': 'Withdraw' });
  foot.append(moreError, moreBox, withdraw);

  const state = {
    open: false,
    /** The views gone through, `list`, `case` and `key`: the last is on screen, and a step back drops it. */
    trail: [],
    list: { status: 'loading', cases: [] },
    /** What proves the case on screen is this person's: its `reference` or its `key`. */
    proof: null,
    shown: { status: 'loading', case: null },
    keyBusy: false,
    keyError: null,
    sending: false,
    withdrawing: false,
    footError: null,
    asking: false,
    /** The form lies over the page. */
    covered: false,
  };
  let opener = null;
  /** Whether the page has arrived. */
  let there = () => true;
  /** Each question has its turn, and leaving its view ends it, so that a late answer changes nothing. */
  let listTurn = 0;
  let caseTurn = 0;
  let keyTurn = 0;
  /** Where the focus and the scroll stood in each view that was left for the next. */
  const marks = [];

  const view = () => state.trail.at(-1) ?? null;

  /* ---- What is shown ---- */

  const skeleton = () =>
    el('div', { class: 'mloading', 'aria-busy': 'true', 'aria-label': 'Loading' }, el('ul', { class: 'fbcases' }, ...[0, 1, 2].map(() => el('li', { class: 'msk' }))));

  const lost = (words, retry) =>
    el('div', { class: 'mcenter', ...(retry === null ? {} : { role: 'alert' }) }, el('p', null, words), ...(retry === null ? [] : [reloadButton({ 'data-action': retry })]));

  const caseRow = (action, id, glyph, head, under) =>
    el(
      'li',
      null,
      button(
        'fbcase',
        action,
        [tile(glyph, 20), el('span', { class: 'fbct' }, el('span', { class: 'fbch' }, head), el('span', { class: 'fbcu' }, ...under)), icon('chevron', 16)],
        id === null ? {} : { 'data-id': id },
      ),
    );

  const listTrees = () => {
    const { status, cases } = state.list;
    const keyRow = el('ul', { class: cases.length === 0 && status === 'ok' ? 'fbcases' : 'fbcases fbkeyrow' }, caseRow('fbc-key', null, 'key', 'Open with a key', ['Anonymous reports']));
    if (status === 'loading') return [skeleton(), keyRow];
    if (status === 'failed') return [lost(NO_CASES, 'fbc-reload'), keyRow];
    const rows = cases.map(({ reference, kind, status: at, text, day }) => {
      const [word, glyph] = stateOf(at);
      return caseRow('fbc-case', reference, glyph, text, [el('b', null, word), ` · ${kindOf(kind)[1]} · `, el('span', { class: 'fbday' }, dayOf(day))]);
    });
    return rows.length === 0 ? [keyRow] : [el('h3', { class: 'tkhead' }, 'Yours'), el('ul', { class: 'fbcases' }, ...rows), keyRow];
  };

  const step = (glyph, what, day, text) =>
    el(
      'li',
      null,
      tile(glyph, 16),
      el(
        'span',
        { class: 'fbstep' },
        el('b', null, what),
        ...(day === null ? [] : [el('span', { class: 'fbwhen' }, dayOf(day))]),
        ...(text === null ? [] : [el('span', { class: 'fbq' }, text)]),
      ),
    );

  const caseTrees = () => {
    const { status, case: shown } = state.shown;
    if (status === 'loading') return [skeleton()];
    if (status === 'failed') return [lost(NO_CASE, 'fbc-again')];
    if (status === 'gone') return [lost(GONE, null)];
    const [word, glyph] = stateOf(shown.status);
    const [, kindName, kindGlyph] = kindOf(shown.kind);
    const fact = (label, ...value) => el('li', null, el('span', null, label), el('span', null, ...value));
    const history = [
      step('check', 'Received', shown.day, null),
      ...shown.entries.map(({ by, text, day }) => (by === 'team' ? step('chat', 'Reply', day, text) : step('send', 'Added by you', day, text))),
      // The server says where a case stands, not when it got there.
      ...(shown.status === 'RECEIVED' ? [] : [step(glyph, word, null, shown.result)]),
    ];
    return [
      el('span', { class: shown.status === 'IN_PROGRESS' || shown.status === 'IMPLEMENTED' ? 'fbchip on' : 'fbchip' }, icon(glyph, 18), word),
      el('ul', { class: 'fbmeta' }, fact('Kind', icon(kindGlyph, 16), kindName), fact('Country', countryName(shown.country))),
      el('p', { class: 'fbtext' }, shown.text),
      el('h3', { class: 'fbsince' }, 'History'),
      el('ul', { class: 'fbhist' }, ...history),
    ];
  };

  const busyWhen = (node, busy, held) => {
    node.classList.toggle('busy', busy);
    if (busy || held) node.setAttribute('aria-disabled', 'true');
    else node.removeAttribute('aria-disabled');
    if (busy) node.setAttribute('aria-busy', 'true');
    else node.removeAttribute('aria-busy');
  };

  /** Draws a list of rows anew, the focus staying on the control it stood on. */
  const redraw = (node, trees) => {
    const active = document.activeElement;
    const held = node.contains(active) ? { action: active.dataset.action, id: active.dataset.id } : null;
    node.replaceChildren(...trees.map(make));
    if (held !== null) focusOn(held);
  };

  const controlOf = ({ action, id }) => [...page.querySelectorAll('[data-action]')].find((node) => node.dataset.action === action && node.dataset.id === id);
  /** The control named, or the title when it is no longer there. */
  const focusOn = (mark) => ((mark.action === undefined ? null : controlOf(mark)) ?? title).focus({ preventScroll: true });

  const headOf = () => {
    if (view() === 'list') return 'Feedback';
    if (view() === 'key') return 'Open with a key';
    return state.proof?.reference === undefined ? 'Anonymous report' : `Feedback ${state.proof.reference}`;
  };

  const paint = () => {
    const at = view();
    if (at === null) return;
    title.textContent = headOf();
    page.setAttribute('aria-label', headOf());
    backName.textContent = { list: 'Feedback', key: 'Back' }[state.trail.at(-2)] ?? state.home;
    for (const [name, node] of Object.entries(views)) node.hidden = name !== at;
    top.hidden = at !== 'list';
    // The list shows its title large in the body, and the one in the header stays for a screen reader and the focus.
    title.classList.toggle('vh', at === 'list');

    line(keyError, state.keyError);
    keyField.setAttribute('aria-invalid', String(state.keyError === NO_REPORT));
    if (state.keyError === null) keyField.removeAttribute('aria-describedby');
    else keyField.setAttribute('aria-describedby', 'fbkeyerr');
    keyField.readOnly = state.keyBusy;
    busyWhen(keyOpen, state.keyBusy, false);

    const open = at === 'case' && state.shown.status === 'ok' && !CLOSED.has(state.shown.case.status);
    foot.hidden = !open;
    line(moreError, open ? state.footError : null);
    moreField.readOnly = state.sending;
    busyWhen(moreSend, state.sending, state.withdrawing);
    busyWhen(withdraw, state.withdrawing, state.sending);
    hold();
  };

  /** Sends of details that run, also of a case that was left since. */
  let sends = 0;

  /** Details written on the case on screen and not sent, which leaving it would lose. A send that runs has nothing to discard. */
  const unsent = () => !state.sending && view() === 'case' && !foot.hidden && moreField.value.trim() !== '';

  /** While words would be lost, or are on their way, Telegram asks before it closes and takes no swipe for its own. */
  const hold = () => {
    const on = sends > 0 || unsent();
    keepsOpen(webApp, on, 'cases');
    keepsVertical(webApp, on, 'cases');
  };

  const drawList = () => {
    const { status, cases } = state.list;
    // A number that is not known shows nothing.
    sent.textContent = status !== 'ok' ? '' : cases.length === 0 ? 'Nothing sent yet' : `${cases.length} sent`;
    redraw(views.list, listTrees());
  };
  const drawCase = () => {
    redraw(views.case, caseTrees());
    paint();
  };

  /* ---- The list and the case ---- */

  /** With `again` the failed read stands, its button turning, until the answer. */
  const loadList = async (again = false) => {
    const turn = ++listTurn;
    if (!again) {
      // The rows of the last visit stand while they are asked for again.
      if (state.list.status !== 'ok') state.list = { status: 'loading', cases: [] };
      drawList();
    }
    const reply = await call('cases');
    if (turn !== listTurn) return;
    if (reply.status === 200 && Array.isArray(reply.body?.cases)) state.list = { status: 'ok', cases: reply.body.cases };
    else state.list = { status: 'failed', cases: [] };
    drawList();
  };

  const loadCase = async (again = false) => {
    const turn = ++caseTurn;
    if (!again) {
      state.shown = { status: 'loading', case: null };
      drawCase();
    }
    const reply = await call('case', state.proof);
    if (turn !== caseTurn) return;
    const shown = caseOf(reply);
    state.shown = shown !== null ? { status: 'ok', case: shown } : { status: reply.body?.state === 'not_found' ? 'gone' : 'failed', case: null };
    drawCase();
  };

  /** Forgets the case on screen: its text, its key and what was being written about it. */
  const dropCase = () => {
    caseTurn += 1;
    state.proof = null;
    state.shown = { status: 'loading', case: null };
    state.sending = false;
    state.withdrawing = false;
    state.footError = null;
    moreField.value = '';
    hold();
  };

  const dropKey = () => {
    keyTurn += 1;
    state.keyBusy = false;
    state.keyError = null;
    keyField.value = '';
  };

  /* ---- Going from view to view ---- */

  const push = (name) => {
    const active = document.activeElement;
    marks.push({ action: active?.dataset?.action, id: active?.dataset?.id, top: body.scrollTop });
    state.trail.push(name);
    paint();
    body.scrollTop = 0;
    swap([body, foot], 1);
  };

  const pop = () => {
    const left = state.trail.pop();
    const mark = marks.pop() ?? { top: 0 };
    if (left === 'case') {
      dropCase();
      views.case.replaceChildren();
    } else dropKey();
    paint();
    swap([body, foot], -1);
    if (view() === 'list') loadList();
    body.scrollTop = mark.top;
    focusOn(mark);
  };

  const openCase = (reference) => {
    state.proof = { reference };
    state.shown = { status: 'loading', case: null };
    push('case');
    title.focus({ preventScroll: true });
    loadCase();
  };

  /** What takes the focus on the key entry: a phone's keyboard stays away until the field is tapped. */
  const keyStop = () => (keyField.value !== '' ? keyOpen : wide() ? keyField : title);
  const focusKey = () => keyStop().focus({ preventScroll: true });

  const submitKey = async () => {
    if (state.keyBusy) return;
    const key = keyField.value.trim();
    if (key === '') return keyField.focus({ preventScroll: true });
    const turn = ++keyTurn;
    state.keyBusy = true;
    state.keyError = null;
    paint();
    const reply = await call('case', { key });
    if (turn !== keyTurn) return;
    state.keyBusy = false;
    const shown = caseOf(reply);
    if (shown === null) {
      state.keyError = reply.body?.state === 'not_found' ? NO_REPORT : reply.status === 429 ? TRIES : NOT_OPENED;
      paint();
      keyField.focus({ preventScroll: true });
      return;
    }
    // The case view holds the key from here on.
    dropKey();
    state.proof = { key };
    state.shown = { status: 'ok', case: shown };
    push('case');
    drawCase();
    title.focus({ preventScroll: true });
  };

  /* ---- Details and withdrawal ---- */

  /** `details` or `withdraw` for the case on screen, and whether that case was left meanwhile. */
  const change = async (op, fields) => {
    const turn = caseTurn;
    const reply = await call(op, { ...state.proof, ...fields });
    return { reply, left: turn !== caseTurn };
  };

  /** What both changes can be answered with; `otherwise` is the line when none of it fits. */
  const settle = (reply, otherwise) => {
    const shown = caseOf(reply);
    if (shown !== null) state.shown = { status: 'ok', case: shown };
    else if (reply.body?.state === 'not_found') state.shown = { status: 'gone', case: null };
    else if (reply.body?.state === 'closed') return loadCase();
    else {
      const said = { holds_key: HOLDS_KEY, too_long: TOO_LONG, limit: LIMIT }[reply.body?.state];
      state.footError = said ?? (reply.status === 429 ? TRIES : otherwise);
      return paint();
    }
    drawCase();
  };

  /** A change that failed after its case was left has no line to say so in. */
  const missed = (reply, words) => {
    if (caseOf(reply) === null) toast(words);
  };

  const sendMore = async () => {
    if (state.sending || state.withdrawing) return;
    const text = moreField.value.trim();
    if (text === '') return moreField.focus({ preventScroll: true });
    state.sending = true;
    sends += 1;
    state.footError = null;
    paint();
    const { reply, left } = await change('details', { text });
    sends -= 1;
    hold();
    if (left) return missed(reply, NOT_SENT);
    state.sending = false;
    if (caseOf(reply) !== null) moreField.value = '';
    await settle(reply, NOT_SENT);
    // A closed case takes the field away with the focus on it.
    if (view() === 'case' && foot.hidden && foot.contains(document.activeElement)) title.focus({ preventScroll: true });
  };

  /** The question of this page: whether to withdraw the case, or to give up words that were not sent. */
  const raise = (asking, words) => {
    state.asking = asking;
    ask.replaceChildren(...question({ titleId: 'fbcasktitle', ...words }));
    // The question joins the chat when it is first asked, so that one question stands on the page at a time.
    if (ask.isConnected !== true) root.append(ask);
    page.inert = true;
    layer(ask, true, FADE);
    moved();
    ask.querySelector('[data-action="fbc-stay"].mb').focus({ preventScroll: true });
  };

  const openAsk = () => {
    if (state.asking || state.sending || state.withdrawing || state.shown.status !== 'ok') return;
    const { reference } = state.proof;
    raise('withdraw', {
      head: reference === undefined ? 'Withdraw this report?' : `Withdraw feedback ${reference}?`,
      text: 'It closes, and the readers see it as withdrawn.',
      stay: ['fbc-stay', 'Keep it'],
      go: ['fbc-withdraw', 'Withdraw'],
    });
  };

  /** What the discard goes on to. */
  let leaving;

  const openDiscard = (then) => {
    leaving = then;
    if (state.asking !== 'discard') raise('discard', { head: 'Discard your words?', stay: ['fbc-stay', 'Keep writing'], go: ['fbc-discard', 'Discard'] });
  };

  const closeAsk = ({ refocus = true } = {}) => {
    const asked = state.asking;
    if (!asked) return;
    state.asking = false;
    layer(ask, false, FADE);
    page.inert = !state.open;
    moved();
    if (refocus) (asked === 'discard' ? moreField : withdraw).focus({ preventScroll: true });
  };

  const discard = () => {
    if (state.asking !== 'discard') return;
    closeAsk({ refocus: false });
    moreField.value = '';
    hold();
    leaving();
  };

  const confirmWithdraw = async () => {
    if (!state.asking) return;
    closeAsk();
    state.withdrawing = true;
    state.footError = null;
    paint();
    const { reply, left } = await change('withdraw', {});
    if (left) return missed(reply, NOT_WITHDRAWN);
    state.withdrawing = false;
    await settle(reply, NOT_WITHDRAWN);
    if (view() === 'case' && foot.hidden && foot.contains(document.activeElement)) title.focus({ preventScroll: true });
  };

  /* ---- Coming and going ---- */

  /** Brings the page in on `trail`. */
  const show = (trail, from) => {
    state.open = true;
    state.covered = false;
    opener = from ?? null;
    state.home = home();
    state.trail = trail;
    marks.length = 0;
    paint();
    const run = slide(page, true);
    moved();
    body.scrollTop = 0;
    return run;
  };

  const forget = () => {
    closeAsk({ refocus: false });
    dropCase();
    dropKey();
    listTurn += 1;
    state.list = { status: 'loading', cases: [] };
    marks.length = 0;
  };

  /** What was drawn goes once the page is out of sight. */
  const wipe = () => {
    if (state.open) return;
    views.case.replaceChildren();
    views.list.replaceChildren();
  };

  /** Leaves the page; false when unsent words are asked about first. `then` runs if they are given up. */
  const close = ({ refocus = true, then } = {}) => {
    if (!state.open) return true;
    if (unsent()) {
      openDiscard(then ?? (() => close({ refocus })));
      return false;
    }
    state.open = false;
    forget();
    state.trail = [];
    slide(page, false);
    const leaving = page.getAnimations?.() ?? [];
    if (leaving.length === 0) wipe();
    else Promise.allSettled(leaving.map((run) => run.finished)).then(wipe);
    moved();
    if (!refocus) return true;
    if (opener?.isConnected === true) opener.focus({ preventScroll: true });
    if (opener === null || document.activeElement !== opener) focusElse();
    return true;
  };

  /** One step back: the question, then the view, then the page. False when there is nothing to leave. */
  const back = () => {
    if (!state.open) return false;
    if (state.asking) closeAsk();
    else if (state.trail.length <= 1) close();
    else if (unsent()) openDiscard(pop);
    else pop();
    return true;
  };

  /** Opens the list. */
  const open = ({ from = document.activeElement } = {}) => {
    if (state.open || !opened(() => open({ from }))) return;
    there = arrival(page, show(['list'], from), title);
    loadList();
  };

  /** Opens the key entry with `key` in its field, over the chat or over the list that stands open. */
  const openKey = (key, { from = document.activeElement } = {}) => {
    if (unsent()) return openDiscard(() => openKey(key, { from }));
    if (!state.open && !opened(() => openKey(key, { from }))) return;
    closeAsk({ refocus: false });
    dropCase();
    views.case.replaceChildren();
    dropKey();
    keyField.value = key;
    if (!state.open) there = arrival(page, show(['key'], from), keyStop());
    else {
      // What was on screen gives way; the list stays underneath.
      state.trail = state.trail.filter((name) => name === 'list');
      marks.length = state.trail.length === 0 ? 0 : 1;
      state.trail.push('key');
      paint();
      swap([body, foot], 1);
      moved();
      focusKey();
    }
  };

  const actions = {
    'fbc-back': () => back(),
    'fbc-give': (id, target) => give(target),
    'fbc-reload': (id, target) => reloading(target, () => loadList(true)),
    'fbc-again': (id, target) => reloading(target, () => loadCase(true)),
    'fbc-case': (id) => openCase(id),
    'fbc-key': () => {
      push('key');
      focusKey();
    },
    'fbc-open': () => submitKey(),
    'fbc-more': () => sendMore(),
    'fbc-ask': () => openAsk(),
    'fbc-stay': () => closeAsk(),
    'fbc-withdraw': () => confirmWithdraw(),
    'fbc-discard': () => discard(),
  };

  const onClick = (event) => {
    const target = event.target.closest('[data-action]');
    if (target === null || target.getAttribute('aria-disabled') === 'true') return;
    // A page still sliding in takes no press but Back; what lies over it is not the page.
    if (page.contains(target) && target.dataset.action !== 'fbc-back' && !there()) return;
    actions[target.dataset.action]?.(target.dataset.id, target);
  };
  for (const node of [page, ask]) node.addEventListener('click', onClick);

  keyField.addEventListener('input', () => {
    if (state.keyError === null) return;
    state.keyError = null;
    paint();
  });
  moreField.addEventListener('input', () => {
    hold();
    if (state.footError === null) return;
    state.footError = null;
    paint();
  });
  const onEnter = (node, run) =>
    node.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      run();
    });
  onEnter(keyField, submitKey);
  onEnter(moreField, sendMore);

  return {
    open,
    openKey,
    close,
    back,
    isOpen: () => state.open,
    node: page,
    /** The form lies on top, and this page takes no part; once it has gone, the list is read again, with what was sent. */
    cover: (covered) => {
      if (!state.open || covered === state.covered) return;
      state.covered = covered;
      page.inert = covered || state.asking;
      if (!covered)
        globalThis.queueMicrotask(() => {
          if (state.open && !state.covered && view() === 'list') void loadList();
        });
    },
    holds: unsent,
    /** The controls of the question while it is up, which holds Tab and the page behind it. */
    stops: () => (state.asking ? [...ask.querySelectorAll('button')] : null),
    /** What can be open, the topmost first, for Telegram's Back and Escape. */
    layers: [
      { open: () => state.asking, close: back },
      { open: () => state.trail.length > 1, close: back },
      { open: () => state.open, close: back },
    ],
  };
}
