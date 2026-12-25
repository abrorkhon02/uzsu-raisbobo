// The "Your details" form of the Telegram Mini App, served at /app/details. A controller holds the state and makes the
// two calls; the browser glue paints it into the static shell, so nothing on the page is built from a string of markup.
// Typed values go into the bodies of the calls only: never into a URL, storage or the console.

import './press.js?v=0d2309d2454c';
import { applyTheme, caller, centered, el, icon } from './common.js?v=98a0073fd3a5';
import { DRAFT_KEY, sessionStore } from './handoff.js?v=a2e088128397';
import { backSteps } from './layers.js?v=25f450368393';
import { mount } from './markdown.js?v=20ceb2654155';

const FIELDS = ['name', 'email', 'position'];
const LABELS = { name: 'Full name', email: 'Email', position: 'Position' };
const EMPTY = { name: 'Enter your full name', email: 'Enter your email', position: 'Enter your position' };
const BAD = { name: 'Check your name', email: 'Check this email address', position: 'Check your position' };
const MAX_CHARS = 64;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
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
  if (/\p{Cc}/u.test(value)) return BAD[key];
  if (key === 'email') return value.length <= 254 && EMAIL.test(value) ? '' : BAD.email;
  const length = [...value].length;
  if (length > MAX_CHARS) return `At most ${MAX_CHARS} characters`;
  return length >= 2 && !value.includes('@') ? '' : BAD[key];
}

const isDetails = (body) => body !== null && typeof body === 'object' && FIELDS.every((key) => typeof body[key] === 'string') && typeof body.saved === 'boolean';

/** The API's own refusal carries its JSON. A 403 without it comes from in front of the API, so it is a failed call. */
const refused = (status, body) => status === 403 && typeof body?.state === 'string';

/**
 * The form's state and its two server calls. `api` has get() and save(values), each resolving to { status, body }
 * (status 0 for a network failure). `refused` counts the submits that marked a field and `saves` the later edits kept,
 * so the screen acts once on each. While `draftWaiting` says the chat holds an unsent message, a save ends on the
 * screen that opens the chat: closing the Mini App would lose the message.
 */
export function createDetails({ api, draftWaiting = () => false }) {
  let state = { phase: 'loading', edit: false, values: null, errors: {}, saving: false, failed: false, refused: 0, saves: 0 };
  /** The values the server refused: each stays marked until it is changed. */
  let rejected = {};
  const listeners = new Set();
  const set = (patch) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener(state);
  };
  const problem = (key, value) => (rejected[key] === value.trim() ? BAD[key] : problemOf(key, value));

  const load = async () => {
    set({ phase: 'loading' });
    const { status, body } = await api.get();
    if (refused(status, body)) return set({ phase: 'blocked' });
    if (status !== 200 || !isDetails(body)) return set({ phase: 'failed' });
    return set({ phase: 'form', edit: body.saved, values: { name: body.name, email: body.email, position: body.position } });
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

  const save = async (typedValues) => {
    if (state.phase !== 'form' || state.saving) return;
    const values = Object.fromEntries(FIELDS.map((key) => [key, typedValues[key].trim()]));
    const errors = Object.fromEntries(FIELDS.map((key) => [key, problem(key, values[key])]).filter(([, message]) => message !== ''));
    if (Object.keys(errors).length > 0) return set({ errors, failed: false, refused: state.refused + 1 });
    set({ errors: {}, saving: true, failed: false });
    const { status, body } = await api.save(values);
    if (refused(status, body)) return set({ phase: 'blocked', saving: false });
    if (status === 422 && Array.isArray(body?.fields)) {
      const named = FIELDS.filter((key) => body.fields.includes(key));
      if (named.length > 0) {
        rejected = { ...rejected, ...Object.fromEntries(named.map((key) => [key, values[key]])) };
        return set({ saving: false, errors: Object.fromEntries(named.map((key) => [key, BAD[key]])), refused: state.refused + 1 });
      }
    }
    if (status !== 200 || body?.state !== 'saved') return set({ saving: false, failed: true });
    if (draftWaiting()) return set({ saving: false, phase: 'in' });
    if (state.edit) return set({ saving: false, saves: state.saves + 1 });
    return set({ saving: false, phase: body.waiting === true ? 'answering' : 'in' });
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

  // Opened from Settings, the form has a way back to it, by the button, Telegram's Back and Escape. Otherwise a Back button left over from the chat goes.
  const toSettings = () => location.replace(`/app?open=settings${location.hash}`);
  const fromSettings = new globalThis.URLSearchParams(location.search).get('from') === 'settings';
  if (fromSettings) {
    header.append(mount(document, el('button', { class: 'mback', type: 'button', 'data-action': 'settings' }, icon('back'), el('span', null, 'Settings'))));
    backSteps({ layers: [{ open: () => true, close: toSettings }], webApp })();
  } else webApp?.BackButton?.hide?.();

  const call = caller(webApp?.initData ?? '');
  const details = createDetails({ api: { get: () => call('/api/details/get', {}), save: (values) => call('/api/details/save', values) }, draftWaiting: hasDraft });

  const build = (node) => mount(document, node);
  const matches = (query) => globalThis.matchMedia?.(query).matches === true;
  const say = (text) => {
    announce.textContent = text;
  };
  const keyOf = (node) => FIELDS.find((key) => inputs[key] === node);
  const read = () => Object.fromEntries(FIELDS.map((key) => [key, inputs[key].value]));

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

  const paintGate = (blocked) => {
    const nodes = blocked
      ? centered(icon('lock', 28), 'This chat isn’t available to you.')
      : centered(icon('alert', 28), 'Couldn’t load your details', [el('button', { class: 'act', type: 'button', 'data-action': 'reload' }, icon('retry', 18), 'Try again')]);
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
    done.hidden = state.phase !== 'in';
    gate.hidden = !gated;
    page.classList.toggle('gate', blocked);
    header.classList.toggle('thinking', state.phase === 'answering');

    form.classList.toggle('load', loading);
    for (const key of FIELDS) inputs[key].readOnly = loading || state.saving;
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
      for (const key of FIELDS) inputs[key].value = state.values[key];
      say('');
      // Only where focus opens no keyboard: on a phone it would cover the title before anything was tapped.
      const first = FIELDS.find((key) => inputs[key].value.trim() === '');
      if (first !== undefined && matches('(hover:hover) and (pointer:fine)')) inputs[first].focus();
    }
    if (turned && (state.phase === 'answering' || state.phase === 'in')) {
      (state.phase === 'answering' ? answering : done).querySelector('h1').focus({ preventScroll: true });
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
    if (event.key !== 'Enter' || event.isComposing) return;
    const at = FIELDS.indexOf(keyOf(event.target));
    if (at < 0 || at === FIELDS.length - 1) return;
    event.preventDefault();
    inputs[FIELDS[at + 1]].focus();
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
    // An empty field passed over is not a mistake yet; the button asks for it.
    if (key === undefined || phase !== 'form' || saving || event.target.value.trim() === '') return;
    const message = details.check(key, event.target.value);
    if (message !== '') say(`${LABELS[key]}. ${message}`);
  });
  page.addEventListener('click', (event) => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (action === 'close') closeApp();
    else if (action === 'settings') toSettings();
    else if (action === 'chat') location.replace(`/app${location.hash}`);
    else if (action === 'reload') void details.load();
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
      return;
    }
    const height = Math.min(...heights);
    page.style.setProperty('--page-h', `${Math.round(height)}px`);
    page.style.setProperty('--page-top', `${Math.round(viewport?.offsetTop ?? 0)}px`);
    page.classList.toggle('kb', document.documentElement.clientHeight - height > KEYBOARD_PX);
    if (keyOf(document.activeElement) !== undefined) keepVisible(document.activeElement);
  };
  globalThis.visualViewport?.addEventListener('resize', fit);
  globalThis.visualViewport?.addEventListener('scroll', fit);
  webApp?.onEvent?.('viewportChanged', fit);
  fit();

  void details.load();
}

if (typeof document !== 'undefined' && document.getElementById('page') !== null) boot();
