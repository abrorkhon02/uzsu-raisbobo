// The "Your details" form of the Telegram Mini App, served at /app/details. A controller holds the state and makes the
// two calls; the browser glue paints it into the static shell, so nothing on the page is built from a string of markup.
// Typed values go into the bodies of the calls only: never into a URL, storage or the console.

import './press.js?v=28a8f0ff262c';
import { applyTheme, caller, centered, el, icon, reloadButton, reloading } from './common.js?v=4c34d4c7f64a';
import { DRAFT_KEY, sessionStore } from './handoff.js?v=a2e088128397';
import { backSteps } from './layers.js?v=25f450368393';
import { mount } from './markdown.js?v=d7fb17a88e45';

/** The fields in their order on the page. The text ones are typed, the others are chosen from a list. */
const FIELDS = ['name', 'email', 'country', 'team', 'position', 'title'];
const TEXTS = ['name', 'email', 'title'];
const PICKS = ['country', 'team', 'position'];
const LABELS = { name: 'Full name', email: 'Email', country: 'Country', team: 'Team', position: 'Position', title: 'Your title' };
const EMPTY = { name: 'Enter your full name', email: 'Enter your email', country: 'Choose a country', team: 'Choose a team', position: 'Choose a position', title: 'Enter your title' };
const BAD = { name: 'Check your name', email: 'Check this email address', country: EMPTY.country, team: EMPTY.team, position: EMPTY.position, title: 'Check your title' };
const MAX_CHARS = 64;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// The choices as [sent value, shown name], as the server takes them.
const COUNTRIES = [['DE', 'Germany'], ['UK', 'UK'], ['Global', 'Global']];
const TEAMS = [['operations', 'Operations'], ['infocom', 'InfoCom'], ['finance-coop', 'Finance'], ['it', 'IT'], ['strategy', 'Strategy'], ['leadership', 'Leadership'], ['none', 'No team']];
const OTHER = ['other', 'Something else'];
const IN_TEAM = [['executive', 'Executive'], ['officer', 'Officer'], ['member', 'Member'], OTHER];
const IN_LEADERSHIP = [...['Secretary General', 'Deputy', 'Head of Strategy'].map((name) => [name, name]), OTHER];
/** The choices of one list; the positions follow the team. */
const choices = (key, team) => (key === 'country' ? COUNTRIES : key === 'team' ? TEAMS : team === 'leadership' ? IN_LEADERSHIP : IN_TEAM);
/** The fields these choices call for: no position without a team, and a title only for a position in one's own words. */
const asked = ({ team, position }) => FIELDS.filter((key) => (key === 'position' ? team !== 'none' : key !== 'title' || (team !== 'none' && position === 'other')));
/** What a claim can come to, and the icon that stands over its text. */
const OUTCOMES = { waiting: 'clock', held: 'check', often: 'clock', declined: 'alert' };
/** How long "answering" stays before the Mini App closes back to the chat. */
export const RETURN_MS = 2000;
const TOAST_MS = 2500;
const TOAST_LEAVE_MS = 160;
/** A visible area this much shorter than the page's layout means the on-screen keyboard is up. */
const KEYBOARD_PX = 120;

/** Why a typed value does not pass, or '' when it does: trimmed, no control characters, and the lengths the server takes. */
export function problemOf(key, raw) {
  const value = raw.trim();
  if (value === '') return EMPTY[key];
  if (PICKS.includes(key)) return '';
  if (/\p{Cc}/u.test(value)) return BAD[key];
  if (key === 'email') return value.length <= 254 && EMAIL.test(value) ? '' : BAD.email;
  const length = [...value].length;
  if (length > MAX_CHARS) return `At most ${MAX_CHARS} characters`;
  return length >= 2 && !value.includes('@') ? '' : BAD[key];
}

const isDetails = (body) => body !== null && typeof body === 'object' && ['name', 'email', 'position'].every((key) => typeof body[key] === 'string') && typeof body.saved === 'boolean';

/** The API's own refusal carries its JSON. A 403 without it comes from in front of the API, so it is a failed call. */
const refused = (status, body) => status === 403 && typeof body?.state === 'string';

/** The claim of a saved answer in the shape the screens read, or null where none was made. */
const claimOf = (claim) =>
  claim && Object.hasOwn(OUTCOMES, claim.state) && typeof claim.text === 'string'
    ? { state: claim.state, text: claim.text, by: (Array.isArray(claim.by) ? claim.by : []).filter((one) => typeof one?.name === 'string') }
    : null;

/**
 * The form's state and its two server calls. `api` has get() and save(values), each resolving to { status, body }
 * (status 0 for a network failure). `refused` counts the submits that marked a field and `saves` the later edits kept,
 * so the screen acts once on each. While `draftWaiting` says the chat holds an unsent message, a save ends on a
 * screen that opens the chat: closing the Mini App would lose the message.
 */
export function createDetails({ api, draftWaiting = () => false }) {
  let state = { phase: 'loading', edit: false, values: null, picks: { country: '', team: '', position: '' }, errors: {}, saving: false, failed: false, claim: null, refused: 0, saves: 0 };
  /** The values the server refused: each stays marked until it is changed. */
  let rejected = {};
  /** The place the form opened with. */
  let opened = {};
  const listeners = new Set();
  const set = (patch) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener(state);
  };
  const problem = (key, value) => (rejected[key] === value.trim() ? BAD[key] : problemOf(key, value));

  /** With `again` the failed screen stands, its button turning, until the answer. */
  const load = async (again = false) => {
    if (!again) set({ phase: 'loading' });
    const { status, body } = await api.get();
    if (refused(status, body)) return set({ phase: 'blocked' });
    if (status !== 200 || !isDetails(body)) return set({ phase: 'failed' });
    opened = Object.fromEntries([...PICKS, 'title'].map((key) => [key, body.place?.[key] ?? '']));
    const picks = Object.fromEntries(PICKS.map((key) => [key, opened[key]]));
    return set({ phase: 'form', edit: body.saved, values: { name: body.name, email: body.email, title: opened.title }, picks });
  };

  /** Marks or clears one field and returns its message. */
  const check = (key, value) => {
    const message = problem(key, value);
    const errors = { ...state.errors };
    if (message === '') delete errors[key];
    else errors[key] = message;
    set({ errors });
    return message;
  };

  const typed = (key, value) => {
    if (state.failed) set({ failed: false });
    if (key in state.errors) check(key, value);
  };

  const choose = (key, value) => {
    if (state.phase !== 'form' || state.saving) return;
    const picks = { ...state.picks, [key]: value };
    // A position that the new team does not have is chosen again.
    if (key === 'team' && value !== 'none' && !choices('position', value).some(([listed]) => listed === picks.position)) picks.position = '';
    set({ picks, failed: false });
    if (key in state.errors) check(key, value);
  };

  /** `texts` are the typed fields; the choices are the state's own. */
  const save = async (texts) => {
    if (state.phase !== 'form' || state.saving) return;
    const all = { ...state.picks, ...Object.fromEntries(TEXTS.map((key) => [key, texts[key].trim()])) };
    const values = Object.fromEntries(asked(all).map((key) => [key, all[key]]));
    const errors = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, problem(key, value)]).filter(([, message]) => message !== ''));
    if (Object.keys(errors).length > 0) return set({ errors, failed: false, refused: state.refused + 1 });
    set({ errors: {}, saving: true, failed: false });
    const { status, body } = await api.save(values);
    if (refused(status, body)) return set({ phase: 'blocked', saving: false });
    if (status === 422 && Array.isArray(body?.fields)) {
      const named = Object.keys(values).filter((key) => body.fields.includes(key));
      if (named.length > 0) {
        rejected = { ...rejected, ...Object.fromEntries(named.map((key) => [key, values[key]])) };
        return set({ saving: false, errors: Object.fromEntries(named.map((key) => [key, BAD[key]])), refused: state.refused + 1 });
      }
    }
    if (status !== 200 || body?.state !== 'saved') return set({ saving: false, failed: true });
    let claim = claimOf(body.claim);
    // A later save that leaves a held place as it was asks for nothing, so there is nothing to tell about it.
    if (state.edit && claim?.state === 'held' && [...PICKS, 'title'].every((key) => (values[key] ?? '') === opened[key])) claim = null;
    const answering = body.waiting === true && !draftWaiting();
    if (claim !== null) return set({ saving: false, claim, phase: answering ? 'answering' : 'sent' });
    if (draftWaiting()) return set({ saving: false, phase: 'in' });
    if (state.edit) return set({ saving: false, saves: state.saves + 1 });
    return set({ saving: false, phase: answering ? 'answering' : 'in' });
  };

  return {
    get state() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load,
    check,
    typed,
    choose,
    save,
  };
}

// Browser

/** Whether the chat kept a message for after the form; false where storage is absent or refuses. */
function hasDraft() {
  try {
    return Boolean(sessionStore()?.getItem(DRAFT_KEY));
  } catch {
    return false;
  }
}

function boot() {
  const byId = (id) => document.getElementById(id);
  const page = byId('page');
  const header = byId('head');
  const form = byId('form');
  const fields = byId('fields');
  const button = byId('submit');
  const label = byId('label');
  const msg = byId('msg');
  const note = byId('note');
  const answering = byId('answering');
  const done = byId('done');
  const sent = byId('sent');
  const waits = byId('waits');
  const menu = byId('menu');
  const gate = byId('gate');
  const announce = byId('announce');
  const inputs = Object.fromEntries(FIELDS.map((key) => [key, byId(key)]));

  const webApp = globalThis.Telegram?.WebApp ?? null;
  if (webApp !== null) {
    webApp.ready();
    webApp.expand();
    webApp.onEvent?.('themeChanged', () => applyTheme(webApp));
  }
  applyTheme(webApp);

  /** The list on screen: the field it belongs to, its choices and the one the keys are on. */
  let listed = null;
  let syncBack = () => {};
  const closeList = () => {
    if (listed === null) return;
    const field = inputs[listed.key];
    listed = null;
    menu.hidden = true;
    menu.replaceChildren();
    field.setAttribute('aria-expanded', 'false');
    field.removeAttribute('aria-activedescendant');
    syncBack();
  };

  // The way back out: an open list first, then, where the form was opened from Settings, back to it. It is by the button,
  // Telegram's Back and Escape. Otherwise a Back button left over from the chat goes.
  const toSettings = () => location.replace(`/app?open=settings${location.hash}`);
  const fromSettings = new globalThis.URLSearchParams(location.search).get('from') === 'settings';
  if (fromSettings) header.append(mount(document, el('button', { class: 'mback', type: 'button', 'data-action': 'settings' }, icon('back'), el('span', null, 'Settings'))));
  syncBack = backSteps({ layers: [{ open: () => listed !== null, close: closeList }, { open: () => fromSettings, close: toSettings }], webApp });
  syncBack();

  const call = caller(webApp?.initData ?? '');
  const details = createDetails({ api: { get: () => call('/api/details/get', {}), save: (values) => call('/api/details/save', values) }, draftWaiting: hasDraft });

  const build = (node) => mount(document, node);
  const matches = (query) => globalThis.matchMedia?.(query).matches === true;
  const say = (text) => {
    announce.textContent = text;
  };
  const keyOf = (node) => FIELDS.find((key) => inputs[key] === node);
  const read = () => Object.fromEntries(TEXTS.map((key) => [key, inputs[key].value]));

  let returnTimer = 0;
  let toastTimer = 0;
  const closeApp = () => {
    window.clearTimeout(returnTimer);
    webApp?.close?.();
  };

  const hideToast = () => {
    window.clearTimeout(toastTimer);
    note.hidden = true;
    note.className = 'note ok';
    note.replaceChildren();
  };
  const showToast = () => {
    hideToast();
    note.hidden = false;
    note.replaceChildren(build(icon('check', 18, '2')), build(el('span', null, 'Saved')));
    toastTimer = window.setTimeout(() => {
      if (matches('(prefers-reduced-motion: reduce)')) {
        hideToast();
        return;
      }
      note.className = 'note ok leaving';
      toastTimer = window.setTimeout(hideToast, TOAST_LEAVE_MS);
    }, TOAST_MS);
  };

  /** Scrolls the form only, so the focused field and its error slot clear the header and the footer. */
  const keepVisible = (input) => {
    const field = input.closest('.f');
    if (field === null) return;
    const box = fields.getBoundingClientRect();
    const rect = field.getBoundingClientRect();
    const under = box.top + Number.parseFloat(globalThis.getComputedStyle(fields).scrollPaddingTop || '0') - rect.top;
    const over = rect.bottom - box.bottom;
    if (over > 0) fields.scrollTop += over;
    else if (under > 0) fields.scrollTop -= under;
  };

  const paintErrors = (errors) => {
    for (const key of FIELDS) {
      const input = inputs[key];
      const slot = byId(`${key}-e`);
      const message = errors[key] ?? '';
      slot.classList.toggle('on', message !== '');
      slot.querySelector('span').textContent = message;
      if (message === '') {
        input.removeAttribute('aria-invalid');
        input.removeAttribute('aria-describedby');
      } else {
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', `${key}-e`);
      }
    }
  };

  const paintPicks = (picks) => {
    for (const key of PICKS) inputs[key].querySelector('span').textContent = choices(key, picks.team).find(([value]) => value === picks[key])?.[1] ?? '';
    const shownFields = asked(picks);
    for (const key of ['position', 'title']) byId(`${key}-f`).hidden = !shownFields.includes(key);
  };

  const initials = (name) => {
    const words = name.trim().split(/\s+/);
    return [words[0], words.length > 1 ? words.at(-1) : ''].map((word) => [...word][0] ?? '').join('').toUpperCase();
  };

  const paintSent = ({ state: outcome, text, by }) => {
    byId('sent-icon').replaceChildren(build(icon(OUTCOMES[outcome], 30, '2')));
    byId('sent-text').textContent = text;
    const list = byId('deciders');
    list.hidden = by.length === 0;
    list.replaceChildren(
      ...by.map(({ name, role }) =>
        build(el('li', null, el('span', { class: 'pa', 'aria-hidden': 'true' }, initials(name)), el('span', { class: 't' }, el('b', null, name), ...(typeof role === 'string' ? [el('span', { class: 'role' }, role)] : [])))),
      ),
    );
  };

  /** Puts the list under its field, or above it where only there is room for all of it. */
  const placeList = () => {
    if (listed === null) return;
    const base = page.getBoundingClientRect();
    const rect = inputs[listed.key].getBoundingClientRect();
    menu.style.maxHeight = '';
    const wanted = menu.offsetHeight;
    const below = base.bottom - rect.bottom - 13;
    const above = rect.top - base.top - 13;
    const under = wanted <= below || below >= above;
    const height = Math.min(wanted, under ? below : above);
    menu.style.top = `${Math.round(under ? rect.bottom - base.top + 5 : rect.top - base.top - 5 - height)}px`;
    menu.style.left = `${rect.left - base.left}px`;
    menu.style.width = `${rect.width}px`;
    menu.style.maxHeight = `${Math.round(height)}px`;
  };

  /** Moves the keys to one choice. */
  const point = (at) => {
    listed.at = Math.max(0, Math.min(at, listed.options.length - 1));
    [...menu.children].forEach((row, index) => row.classList.toggle('at', index === listed.at));
    inputs[listed.key].setAttribute('aria-activedescendant', `opt-${listed.at}`);
    menu.children[listed.at].scrollIntoView?.({ block: 'nearest' });
  };

  const openList = (key) => {
    closeList();
    const { phase, saving, picks } = details.state;
    if (phase !== 'form' || saving) return;
    const options = choices(key, picks.team);
    keepVisible(inputs[key]);
    menu.replaceChildren(
      ...options.map(([value, name], index) => {
        const chosen = value === picks[key];
        const row = build(el('div', { class: 'opt', role: 'option', id: `opt-${index}` }, el('span', { class: 'n' }, name), ...(chosen ? [icon('check', 18, '2')] : [])));
        row.setAttribute('aria-selected', String(chosen));
        return row;
      }),
    );
    menu.setAttribute('aria-labelledby', `${key}-l`);
    menu.hidden = false;
    inputs[key].setAttribute('aria-expanded', 'true');
    listed = { key, options, at: 0 };
    placeList();
    point(options.findIndex(([value]) => value === picks[key]));
    syncBack();
  };

  const take = (at) => {
    const { key, options } = listed;
    closeList();
    details.choose(key, options[at][0]);
    // "Something else" brings its field: it comes into view under the one that asked for it.
    if (key === 'position' && options[at][0] === 'other') keepVisible(inputs.title);
    inputs[key].focus({ preventScroll: true });
  };

  /** The keys of a choice field, as of a list that is not typed into. */
  const pickKey = (key, event) => {
    const open = listed?.key === key;
    if (!open) {
      if (!['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      openList(key);
      return;
    }
    const step = { ArrowDown: listed.at + 1, ArrowUp: listed.at - 1, Home: 0, End: listed.options.length - 1 }[event.key];
    if (step !== undefined) {
      event.preventDefault();
      point(step);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      take(listed.at);
    } else if (event.key === 'Tab') {
      take(listed.at);
    } else if (event.key.length === 1) {
      const letter = event.key.toLowerCase();
      const from = [...listed.options.keys()].map((index) => (listed.at + 1 + index) % listed.options.length);
      const found = from.find((index) => listed.options[index][1].toLowerCase().startsWith(letter));
      if (found !== undefined) point(found);
    }
  };

  const paintGate = (blocked) => {
    const nodes = blocked
      ? centered(icon('lock', 28), 'This chat isn’t available to you.')
      : centered(icon('alert', 28), 'Couldn’t load your details', [reloadButton({ 'data-action': 'reload' })]);
    gate.replaceChildren(...nodes.map(build));
  };

  let drawn = details.state;
  const render = (state) => {
    const before = drawn;
    drawn = state;
    const turned = state.phase !== before.phase;
    const blocked = state.phase === 'blocked';
    const gated = blocked || state.phase === 'failed';
    const loading = state.phase === 'loading';
    form.hidden = !loading && state.phase !== 'form';
    answering.hidden = state.phase !== 'answering';
    sent.hidden = state.phase !== 'sent';
    done.hidden = state.phase !== 'in';
    gate.hidden = !gated;
    page.classList.toggle('gate', blocked);
    header.classList.toggle('thinking', state.phase === 'answering');

    form.classList.toggle('load', loading);
    for (const key of TEXTS) inputs[key].readOnly = loading || state.saving;
    for (const key of PICKS) inputs[key].setAttribute('aria-disabled', String(loading || state.saving));
    if (state.phase !== 'form' || state.saving) closeList();
    if (state.picks !== before.picks) paintPicks(state.picks);
    if (state.claim !== before.claim && state.claim !== null) {
      paintSent(state.claim);
      waits.textContent = state.claim.text;
      waits.hidden = false;
    }
    const busy = loading || state.saving;
    button.disabled = busy;
    button.classList.toggle('busy', busy);
    if (busy) button.setAttribute('aria-busy', 'true');
    else button.removeAttribute('aria-busy');
    const spinner = button.querySelector('.spin');
    if (busy && spinner === null) button.insertBefore(build(el('span', { class: 'spin', 'aria-hidden': 'true' })), label);
    else if (!busy && spinner !== null) spinner.remove();
    label.hidden = loading;
    if (!loading) label.textContent = state.edit ? 'Save' : 'Continue';

    if (state.errors !== before.errors) paintErrors(state.errors);
    if (state.failed !== before.failed) msg.replaceChildren(...(state.failed ? [build(icon('alert', 16, '2')), build(el('span', null, 'Not saved. Try again'))] : []));
    if (state.saving && !before.saving) {
      hideToast();
      say('Saving');
    } else if (!state.saving && before.saving) say('');

    if (turned && gated) {
      paintGate(blocked);
      say('');
      gate.querySelector('button')?.focus({ preventScroll: true });
    }
    if (turned && state.phase === 'form') {
      for (const key of TEXTS) inputs[key].value = state.values[key];
      say('');
      // Only where focus opens no keyboard: on a phone it would cover the title before anything was tapped.
      const first = asked(state.picks).find((key) => (state.picks[key] ?? inputs[key].value.trim()) === '');
      if (first !== undefined && matches('(hover:hover) and (pointer:fine)')) inputs[first].focus();
    }
    const ended = { answering, sent, in: done }[state.phase];
    if (turned && ended !== undefined) {
      ended.querySelector('h1').focus({ preventScroll: true });
      if (state.phase === 'answering') returnTimer = window.setTimeout(closeApp, RETURN_MS);
    }
    // Disabling the button for the save took the keyboard focus from it.
    if (state.failed && !before.failed && document.activeElement === document.body) button.focus({ preventScroll: true });
    if (state.saves > before.saves) showToast();
    if (state.refused > before.refused) {
      const marked = FIELDS.filter((key) => key in state.errors);
      inputs[marked[0]].focus();
      say(`${marked.length} to fix`);
    }
  };
  details.subscribe(render);

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void details.save(read());
  });
  form.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    const key = keyOf(event.target);
    if (PICKS.includes(key)) return pickKey(key, event);
    // Enter in a typed field goes to the next one; in the last one it sends.
    const next = asked(details.state.picks)[asked(details.state.picks).indexOf(key) + 1];
    if (event.key !== 'Enter' || key === undefined || next === undefined) return;
    event.preventDefault();
    inputs[next].focus();
  });
  // A press on the list keeps the focus on its field.
  menu.addEventListener('mousedown', (event) => event.preventDefault());
  fields.addEventListener('scroll', placeList);
  page.addEventListener('focusin', (event) => {
    if (listed !== null && event.target !== inputs[listed.key]) closeList();
  });
  form.addEventListener('input', (event) => {
    const key = keyOf(event.target);
    if (key !== undefined) details.typed(key, event.target.value);
  });
  form.addEventListener('focusin', (event) => {
    if (keyOf(event.target) !== undefined) keepVisible(event.target);
  });
  form.addEventListener('focusout', (event) => {
    const key = keyOf(event.target);
    const { phase, saving } = details.state;
    if (!TEXTS.includes(key)) return;
    // An empty field passed over is not a mistake yet; the button asks for it.
    if (phase !== 'form' || saving || event.target.value.trim() === '') return;
    const message = details.check(key, event.target.value);
    if (message !== '') say(`${LABELS[key]}. ${message}`);
  });
  page.addEventListener('click', (event) => {
    const field = event.target.closest('.pick');
    if (field !== null) {
      const key = keyOf(field);
      // The focus moves to the field, which also takes a phone's keyboard away.
      field.focus({ preventScroll: true });
      return listed?.key === key ? closeList() : openList(key);
    }
    const row = event.target.closest('.opt');
    if (row !== null && listed !== null) return take([...menu.children].indexOf(row));
    if (event.target.closest('.pkm') === null) closeList();
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (action === 'close') closeApp();
    else if (action === 'settings') toSettings();
    else if (action === 'chat') location.replace(`/app${location.hash}`);
    else if (action === 'reload') void reloading(event.target.closest('[data-action]'), () => details.load(true));
  });

  /**
   * The page is as tall as what is visible: the smaller of the visual viewport and Telegram's height. A pinch zoom is
   * left alone, so zooming in never shrinks the page.
   */
  const fit = () => {
    const viewport = globalThis.visualViewport;
    const heights = [viewport?.height, webApp?.viewportHeight].filter((height) => typeof height === 'number' && height > 0);
    if (heights.length === 0 || (viewport?.scale ?? 1) > 1.01) {
      page.style.removeProperty('--page-h');
      page.style.removeProperty('--page-top');
      page.classList.remove('kb');
      placeList();
      return;
    }
    const height = Math.min(...heights);
    page.style.setProperty('--page-h', `${Math.round(height)}px`);
    page.style.setProperty('--page-top', `${Math.round(viewport?.offsetTop ?? 0)}px`);
    page.classList.toggle('kb', document.documentElement.clientHeight - height > KEYBOARD_PX);
    if (keyOf(document.activeElement) !== undefined) keepVisible(document.activeElement);
    placeList();
  };
  globalThis.visualViewport?.addEventListener('resize', fit);
  globalThis.visualViewport?.addEventListener('scroll', fit);
  webApp?.onEvent?.('viewportChanged', fit);
  fit();

  void details.load();
}

if (typeof document !== 'undefined' && document.getElementById('page') !== null) boot();
