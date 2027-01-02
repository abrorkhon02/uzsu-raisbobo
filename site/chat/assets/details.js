// The "Your details" form of the Telegram Mini App. A controller holds the state and makes the two calls; `detailsForm`
// builds the form in a host's page and paints the state into it, never from a string of markup. The page served at
// /app/details hosts it here, and the app as a page of its own (detailsView.js).
// Typed values go into the bodies of the calls only: never into a URL, storage or the console.
// With the code of an invite behind the "#" it is that invite's form; the code is held in memory and nowhere else.

import './press.js?v=9c4bf0f99266';
import { applyTheme, caller, centered, el, icon, reloadButton, reloading } from './common.js?v=7b3fe16f990a';
import { emailFits, MAX_CHARS } from './formRules.js?v=e3201741fad0';
import { DRAFT_KEY, sessionStore } from './handoff.js?v=837359d504e4';
import { announcer, backSteps } from './layers.js?v=18e5f0c1c4dc';
import { mount } from './markdown.js?v=aec4a23e30e5';
import { COUNTRIES, COUNTRY_GROUNDS, EMBLEMS, SLOT_OBJECTS, slotGround } from './peopleData.js?v=29630077e7cd';

/** The fields in their order on the page. The text ones are typed, the others are chosen among radios. */
const FIELDS = ['name', 'email', 'country', 'team', 'position', 'title'];
const TEXTS = ['name', 'email', 'title'];
const PICKS = ['country', 'team', 'position'];
const LABELS = { name: 'Full name', email: 'Email', country: 'Country', team: 'Team', position: 'Position', title: 'Your title' };
const EMPTY = { name: 'Enter your full name', email: 'Enter your email', country: 'Choose a country', team: 'Choose a team', position: 'Choose a position', title: 'Enter your title' };
const BAD = { name: 'Check your name', email: 'Check this email address', country: EMPTY.country, team: EMPTY.team, position: EMPTY.position, title: 'Check your title' };
// The choices as [sent value, shown name], as the server takes them.
const TEAMS = [['operations', 'Operations'], ['infocom', 'InfoCom'], ['finance-coop', 'Finance'], ['it', 'IT'], ['strategy', 'Strategy'], ['leadership', 'Leadership'], ['none', 'No team']];
const OTHER = ['other', 'Something else'];
const IN_TEAM = [['executive', 'Executive'], ['officer', 'Officer'], ['member', 'Member'], OTHER];
const IN_LEADERSHIP = [...['Secretary General', 'Deputy', 'Head of Strategy'].map((name) => [name, name]), OTHER];
/** The choices of one field; the positions follow the team. An invite is for a place, so it has no "No team". */
const choices = (key, team, invited) => (key === 'country' ? COUNTRIES : key === 'team' ? (invited ? TEAMS.filter(([value]) => value !== 'none') : TEAMS) : team === 'leadership' ? IN_LEADERSHIP : IN_TEAM);
/** The fields these choices call for: a position once there is a team, and a title only for one in one's own words. */
const asked = ({ team, position }) => FIELDS.filter((key) => (key === 'position' ? team !== '' && team !== 'none' : key !== 'title' || (team !== 'none' && position === 'other')));
/**
 * The fields on screen, in their order. An invite's card stands for what it holds: the place, and for somebody who saved
 * their details before also those. "Change" opens all of it where the card stood.
 */
function shownFields({ invite, changing, picks }) {
  if (invite === null) return asked(picks);
  if (!changing) return invite.saved ? [] : ['name', 'email'];
  const all = asked(picks);
  return [...all.filter((key) => PICKS.includes(key) || key === 'title'), 'name', 'email'];
}
const wordOf = (list, value) => list.find(([listed]) => listed === value)?.[1] ?? '';
/** Position, team and country in one line, as far as they are chosen. The leadership's own positions name no team. */
function cardLine({ country, team, position }, title) {
  const inTeam = team !== '' && team !== 'none';
  const role = !inTeam ? '' : position === 'other' ? title : wordOf(choices('position', team), position);
  const named = inTeam && !(team === 'leadership' && role !== '') ? wordOf(TEAMS, team) : '';
  return [role, named, wordOf(COUNTRIES, country)].filter(Boolean).join(', ');
}
/** What an arrow does among the radios of one field. */
const ARROWS = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
/** What a claim can come to, and the icon that stands over its text. */
const OUTCOMES = { waiting: 'clock', held: 'check', often: 'clock', declined: 'alert', gone: 'alert' };
/** A code behind the "#", where Telegram's own data may stand before or after it. */
const INVITE = /(?:^#|[#&?])invite=([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/;
/** Telegram's script keeps what it read behind the "#" for the next load, under this name. */
const TELEGRAM_PARAMS = '__telegram__initParams';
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
  if (key === 'email') return emailFits(value) ? '' : BAD.email;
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
    ? { state: claim.state, text: claim.text, by: (Array.isArray(claim.by) ? claim.by : []).filter((one) => typeof one?.name === 'string'), chat: claim.chat !== false }
    : null;

/** Where an answer about an invite leaves the form, once it is not the form itself. */
function endOf(body) {
  if (body?.state === 'joined') return { phase: 'in', group: body.group ?? null, adds: body.adds ?? null, chat: body.chat !== false };
  const claim = claimOf(body);
  return claim === null ? { phase: 'failed' } : { phase: 'sent', claim, inviter: body.inviter ?? null };
}

/**
 * The form's state and its two server calls. `api` has get() and save(values), each resolving to { status, body }
 * (status 0 for a network failure). `refused` counts the submits that marked a field and `saves` the later edits kept,
 * so the screen acts once on each. While `draftWaiting` says the chat holds an unsent message, a save ends on a
 * screen that opens the chat: closing the Mini App would lose the message. With `invited` the calls carry an invite's
 * code: `invite` is then what its card shows, `changing` whether "Change" opened it, and `group` and `inviter` what the
 * end screens lead to. `adds` says who lets in somebody the chat is not open to yet.
 */
export function createDetails({ api, draftWaiting = () => false, invited = false }) {
  let state = { phase: 'loading', edit: false, values: null, picks: { country: '', team: '', position: '' }, errors: {}, saving: false, failed: false, claim: null, refused: 0, saves: 0, invite: null, changing: false, group: null, adds: null, chat: true, inviter: null };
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

  /** The form of an invite, or what stands in its place. */
  const meet = (body) => {
    if (body?.state !== 'invite' || typeof body.place !== 'object') return set(endOf(body));
    opened = Object.fromEntries([...PICKS, 'title'].map((key) => [key, body.place[key] ?? '']));
    const invite = { firstName: body.firstName, words: body.words, saved: body.saved === true, name: body.name, email: body.email };
    return set({ phase: 'form', invite, values: { name: body.name, email: body.email, title: opened.title }, picks: Object.fromEntries(PICKS.map((key) => [key, opened[key]])) });
  };

  /** With `again` the failed screen stands, its button turning, until the answer. */
  const load = async (again = false) => {
    if (!again) set({ phase: 'loading' });
    const { status, body } = await api.get();
    if (refused(status, body)) return set({ phase: 'blocked' });
    if (invited) return status === 200 ? meet(body) : set({ phase: 'failed' });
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

  const change = () => {
    if (state.phase === 'form' && !state.saving && state.invite !== null) set({ changing: true, failed: false });
  };

  /** `texts` are the typed fields; the choices are the state's own. */
  const save = async (texts) => {
    if (state.phase !== 'form' || state.saving) return;
    const all = { ...state.picks, ...Object.fromEntries(TEXTS.map((key) => [key, texts[key].trim()])) };
    const values = Object.fromEntries(shownFields(state).map((key) => [key, all[key]]));
    const errors = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, problem(key, value)]).filter(([, message]) => message !== ''));
    if (Object.keys(errors).length > 0) return set({ errors, failed: false, refused: state.refused + 1 });
    set({ errors: {}, saving: true, failed: false });
    // Nothing on screen to send: the details saved before stand for themselves.
    const { status, body } = await api.save(Object.keys(values).length === 0 ? { known: true } : values);
    if (refused(status, body)) return set({ phase: 'blocked', saving: false });
    if (status === 422 && Array.isArray(body?.fields)) {
      // An invite's card may hold the field that is wrong: it opens, so that the field can be marked.
      const named = (invited ? FIELDS : Object.keys(values)).filter((key) => body.fields.includes(key));
      if (named.length > 0) {
        rejected = { ...rejected, ...Object.fromEntries(named.map((key) => [key, all[key]])) };
        const changing = state.changing || named.some((key) => !(key in values));
        return set({ saving: false, changing: invited && changing, errors: Object.fromEntries(named.map((key) => [key, BAD[key]])), refused: state.refused + 1 });
      }
    }
    if (invited) {
      const end = status === 200 ? endOf(body) : { phase: 'failed' };
      // What was typed stays for another try.
      return set(end.phase === 'failed' ? { saving: false, failed: true } : { saving: false, ...end });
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
    change,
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

/**
 * The code of an invite behind the "#", taken out of the address and out of what Telegram's script stored, so that from
 * here it is held in memory alone. Null without one.
 */
function takeInvite() {
  const code = INVITE.exec(location.hash)?.[1];
  if (code === undefined) return null;
  // Every invite with a code leaves the address; the first one counts.
  const rest = location.hash.replace(new RegExp(INVITE.source, 'g'), (found) => found.slice(0, found.indexOf('invite='))).replace(/^#[&?]+/, '#').replace(/[&?]+$/, '').replace(/&{2,}/g, '&');
  globalThis.history?.replaceState(null, '', `${location.pathname}${location.search}${rest}`);
  try {
    const storage = sessionStore();
    const params = JSON.parse(storage?.getItem(TELEGRAM_PARAMS) ?? 'null');
    if (params !== null) {
      delete params.invite;
      if (String(params._path).includes('invite=')) delete params._path;
      storage.setItem(TELEGRAM_PARAMS, JSON.stringify(params));
    }
  } catch {
    // Storage that refuses kept nothing either.
  }
  return code;
}

/** An element of the form, made directly: `mount` takes no form, field or label. */
function make(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

const mark = (name, size = 14) => mount(document, icon(name, size, '2'));

/** One choice of a field: the button is the radio and its words are its name. */
const radio = (value, cls, ...children) => make('button', { class: cls, type: 'button', role: 'radio', 'aria-checked': 'false', tabindex: '-1', 'data-value': value }, ...children);
const tick = (size) => make('span', { class: 'mark', 'aria-hidden': 'true' }, mark('check', size));

/** A picture beside a name, which goes when it cannot be loaded. */
const decoration = (src, size) => {
  const image = make('img', { src, alt: '', width: size, height: size });
  image.addEventListener('error', () => image.remove());
  return image;
};
const countryRadio = ([value, name]) => radio(value, `choice country ppg-${COUNTRY_GROUNDS[value]}`, decoration(EMBLEMS[value], '48'), make('span', {}, name), tick(12));
/** The object of a team or of the leadership, above its name: decoration only. */
const teamObject = (value) => (SLOT_OBJECTS[value] === undefined ? [] : [decoration(SLOT_OBJECTS[value], '35')]);
const teamRadio = ([value, name]) => radio(value, value === 'none' ? 'choice teamc none' : `choice teamc ppg-${slotGround(value)}`, ...teamObject(value), make('span', {}, name), tick(12));
const positionRadio = ([value, name]) => radio(value, 'pos', make('span', {}, tick(16), name));

/**
 * The form and the screens that can take its place, as they stand while it loads. With `titled` the host's header names
 * the page, so the form brings no heading of its own.
 */
function formNodes({ invited, titled }) {
  const hidden = (node) => Object.assign(node, { hidden: true });
  const off = (node) => Object.assign(node, { disabled: true });
  const field = (key, control) =>
    make('div', { class: 'f', id: `${key}-f` }, make('div', { class: 'fl' }, make('label', { id: `${key}-l`, ...(PICKS.includes(key) ? {} : { for: key }) }, LABELS[key]), make('p', { class: 'err', id: `${key}-e` }, mark('alert'), make('span'))), control);
  const typed = (key, attrs) => field(key, Object.assign(make('input', { id: key, ...attrs, 'aria-required': 'true' }), { readOnly: true }));
  const picked = (key, cls, ...radios) => field(key, make('div', { class: cls, id: key, role: 'radiogroup', 'aria-labelledby': `${key}-l`, 'aria-required': 'true' }, ...radios));
  const action = (name, words) => make('button', { class: 'primary', type: 'button', 'data-action': name }, make('span', {}, words));
  const ending = (id, mid, button, msg = []) => hidden(make('section', { class: 'frm', id }, make('div', { class: 'mid enter' }, ...mid), make('div', { class: 'ft' }, ...msg, button)));
  const noWords = () => make('p', { class: 'msg' });

  // The card of the person, filled from what is typed and chosen. For an invite it says whom it is for and the place.
  const card = make(
    'div',
    { class: 'idc', id: 'card' },
    make('div', { class: 'idc-pic' }, make('span', { class: 'idc-face', id: 'card-face', 'aria-hidden': 'true' }), hidden(make('button', { class: 'idc-pick', id: 'picture', type: 'button', 'data-action': 'picture', 'aria-label': 'Change picture' }, make('span', { 'aria-hidden': 'true' }, mark('edit', 16))))),
    make('div', { class: 't' }, make('b', { id: 'card-name' }), make('span', { id: 'card-line' }), hidden(make('span', { id: 'card-email' })), hidden(make('button', { class: 'chg', id: 'change', type: 'button', 'data-action': 'change' }, 'Change'))),
  );
  const fields = make(
    'div',
    { class: 'fm flds', id: 'fields' },
    ...(titled ? [] : [make('h1', { id: 'heading', tabindex: '-1' }, 'Your details')]),
    card,
    typed('name', { type: 'text', name: 'name', autocomplete: 'name', inputmode: 'text', autocapitalize: 'words', spellcheck: 'false', enterkeyhint: 'next' }),
    typed('email', { type: 'email', name: 'email', autocomplete: 'email', inputmode: 'email', autocapitalize: 'none', spellcheck: 'false', enterkeyhint: 'next', maxlength: '254' }),
    picked('country', 'countries', ...COUNTRIES.map(countryRadio)),
    picked('team', 'teams', ...choices('team', '', invited).map(teamRadio)),
    picked('position', 'positions'),
    hidden(typed('title', { type: 'text', name: 'organization-title', autocomplete: 'organization-title', inputmode: 'text', autocapitalize: 'sentences', enterkeyhint: 'done' })),
  );
  const submit = off(
    make('button', { class: 'primary busy', id: 'submit', type: 'submit', 'aria-busy': 'true' }, make('span', { class: 'spin', 'aria-hidden': 'true' }), hidden(make('span', { id: 'label' }, 'Continue'))),
  );
  const foot = make('div', { class: 'ft' }, make('p', { class: 'msg', id: 'msg', role: 'alert' }), submit, hidden(make('p', { class: 'note ok', id: 'savednote', role: 'status' })));
  const dots = make('div', { class: 'td bubble-dots', 'aria-hidden': 'true' }, make('i'), make('i'), make('i'));

  return [
    // The loading state: the fields hold still until the values are in, and the button cannot submit.
    make('form', { class: 'frm load', id: 'form', method: 'post', novalidate: '', ...(titled ? { 'aria-label': 'My details' } : { 'aria-labelledby': 'heading' }) }, fields, foot),
    ending('answering', [dots, make('h1', { tabindex: '-1' }, 'Rais is answering your question'), hidden(make('p', { class: 'line', id: 'waits' }))], action('close', 'Back to chat'), [noWords()]),
    // What became of the position: who confirms it, or why it was not sent.
    ending('sent', [make('span', { class: 'bigtile', id: 'sent-icon', 'aria-hidden': 'true' }), make('h1', { id: 'sent-text', tabindex: '-1' }), hidden(make('ul', { class: 'by', id: 'deciders' }))], action('chat', 'Open chat')),
    ending('done', [make('span', { class: 'bigtile', 'aria-hidden': 'true' }, mark('check', 30)), make('h1', { tabindex: '-1', 'aria-describedby': 'adds' }, 'You’re in'), hidden(make('p', { class: 'line', id: 'adds' }))], action('chat', 'Open chat'), [noWords()]),
    hidden(make('div', { class: 'msgs center', id: 'gate' })),
  ];
}

/**
 * "Your details" in a page: the form is added after what `page` holds. `page` is a `.vp` that is a `.ui` or stands in
 * one. The host gives `api` (get() and save(values), as `createDetails` takes it), `head` (the page's header),
 * `say(line)` for its live region, `openChat()` for "Open chat", `closeApp()`, and where it has them `webApp`,
 * `invited`, `titled` when the header names the page, `there()` false while it still slides in, `draftWaiting()` and `picture`: `may()` whether the person may
 * change their own, `src()` its address or null, `open()` the sheet of pictures. `repaint()` draws the card anew, for a
 * picture that arrived. `stop()` ends its listeners and timers and leaves it painted, for a page that still slides
 * away. A call on its way still ends in `api`.
 */
export function detailsForm(page, { api, head, say, openChat, closeApp, webApp = null, invited = false, titled = false, there = () => true, draftWaiting = () => false, picture = null }) {
  page.classList.add('dform');
  page.append(...formNodes({ invited, titled }));
  const byId = (id) => page.querySelector(`#${id}`);
  const form = byId('form');
  const fields = byId('fields');
  const button = byId('submit');
  const label = byId('label');
  const msg = byId('msg');
  const note = byId('savednote');
  const answering = byId('answering');
  const done = byId('done');
  const sent = byId('sent');
  const waits = byId('waits');
  const gate = byId('gate');
  const card = byId('card');
  const face = byId('card-face');
  const inputs = Object.fromEntries(FIELDS.map((key) => [key, byId(key)]));
  const details = createDetails({ api, draftWaiting, invited });
  let closed = false;

  const build = (node) => mount(document, node);
  const matches = (query) => globalThis.matchMedia?.(query).matches === true;
  /** The field a node is, or the field of the radio it is. */
  const keyOf = (node) => FIELDS.find((key) => inputs[key] === node || (PICKS.includes(key) && node.parentElement === inputs[key]));
  /** What the focus goes to in a field: of radios the one that takes the Tab. */
  const stopOf = (key) => (PICKS.includes(key) ? inputs[key].querySelector('[tabindex="0"]') : inputs[key]);
  const read = () => Object.fromEntries(TEXTS.map((key) => [key, inputs[key].value]));

  let returnTimer = 0;
  let toastTimer = 0;
  const leave = () => {
    window.clearTimeout(returnTimer);
    closeApp();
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

  /** The positions follow the team: built anew only when the list changes, so that a focused one stays the same node. */
  let positions = null;
  const paintPicks = (picks) => {
    const list = choices('position', picks.team);
    if (list !== positions) inputs.position.replaceChildren(...list.map(positionRadio));
    positions = list;
    for (const key of PICKS) {
      const radios = [...inputs[key].children];
      const stop = radios.find((node) => node.dataset.value === picks[key]) ?? radios[0];
      for (const node of radios) {
        node.setAttribute('aria-checked', String(node.dataset.value === picks[key]));
        node.setAttribute('tabindex', node === stop ? '0' : '-1');
      }
    }
  };

  /** Which fields stand. While loading it holds their places. */
  const paintFields = (state) => {
    const loading = state.phase === 'loading';
    // Somebody with a saved team has a position: its place is there before the answer. An invite's card holds it instead.
    const shown = !invited ? (loading ? FIELDS.filter((key) => key !== 'title') : asked(state.picks)) : loading ? ['name', 'email'] : shownFields(state);
    for (const key of FIELDS) byId(`${key}-f`).hidden = !shown.includes(key);
  };

  const initials = (name) => {
    const words = name.trim().split(/\s+/);
    return [words[0], words.length > 1 ? words.at(-1) : ''].map((word) => [...word][0] ?? '').join('').toUpperCase();
  };

  /** What the circle shows now, so that a picture is not drawn anew at every letter. */
  let faced = null;
  /** The picture that could not be loaded: the initials stand for it. */
  let lost = null;
  const paintFace = (name) => {
    const own = picture?.src() ?? null;
    const src = own === lost ? null : own;
    const next = src ?? initials(name);
    if (next === faced) return;
    faced = next;
    face.classList.toggle('blank', next === '');
    if (src === null) {
      face.replaceChildren(next === '' ? mark('person', 36) : next);
      return;
    }
    const image = make('img', { src, alt: '' });
    image.addEventListener('error', () => {
      lost = src;
      paintCard();
    });
    face.replaceChildren(image);
  };

  /** The card of the person, from what stands in the fields and what is chosen. */
  const paintCard = () => {
    const { phase, invite, changing, picks } = details.state;
    // The end screens stand over the form as it was sent.
    if (phase !== 'form' && phase !== 'loading') return;
    const offered = invite !== null && !changing;
    const name = offered && invite.saved ? invite.name : inputs.name.value.trim() || (invite?.firstName ?? '');
    // A first name over the rest, as on the People page: a line each, so that a long first name leaves the rest its own.
    const space = name.indexOf(' ');
    const words = byId('card-name');
    words.replaceChildren(...(name === '' ? ['Your name'] : space < 0 ? [name] : [make('span', {}, name.slice(0, space + 1)), make('span', {}, name.slice(space + 1))]));
    words.className = name === '' ? 'ghost' : space < 0 ? '' : 'two';
    byId('card-line').textContent = offered ? invite.words : cardLine(picks, inputs.title.value.trim());
    const email = offered && invite.saved ? invite.email : '';
    byId('card-email').textContent = email;
    byId('card-email').hidden = email === '';
    byId('change').hidden = !offered;
    const ground = picks.team === '' || picks.team === 'none' ? '' : ` on ppg-${slotGround(picks.team)}`;
    card.className = `idc${ground}${offered ? ' offer' : ''}`;
    byId('picture').hidden = picture?.may() !== true;
    paintFace(name);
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

  /** What the end screen's one button does, and its words. */
  const lead = (screen, action, words) => {
    const button = screen.querySelector('button');
    button.setAttribute('data-action', action);
    button.querySelector('span').textContent = words;
  };

  /** Where the end of an invite leads: into the group, into the chat, to the inviter, or out. */
  const paintEnd = ({ phase, claim, group, adds, chat, inviter }) => {
    if (phase === 'in') {
      byId('adds').textContent = adds ?? '';
      byId('adds').hidden = adds === null;
      if (group !== null) return void lead(done, 'group', group.text);
      return void (adds === null && chat ? lead(done, 'chat', 'Open chat') : lead(done, 'close', 'Close'));
    }
    if (claim.state === 'often' || (claim.state === 'gone' && inviter === null)) return void lead(sent, 'close', 'Close');
    if (claim.state === 'gone') return void lead(sent, 'write', `Write to ${inviter.name}`);
    // The chat would only say that it is not available.
    if (!claim.chat) return void lead(sent, 'close', 'Close');
    return void lead(sent, 'chat', 'Open chat');
  };

  const openTelegram = (url) => {
    if (typeof webApp?.openTelegramLink === 'function') webApp.openTelegramLink(url);
    else window.open(url, '_blank', 'noopener,noreferrer');
  };

  /** A radio pressed or reached by an arrow: it takes the focus, which also puts a phone's keyboard away. */
  const take = (key, node) => {
    if (details.state.phase !== 'form' || details.state.saving) return;
    node.focus({ preventScroll: true });
    const without = byId('position-f').hidden;
    details.choose(key, node.dataset.value);
    // What a choice brings comes into view: the positions of a team, the field of "Something else".
    if (key === 'team' && without && !byId('position-f').hidden) keepVisible(inputs.position);
    if (key === 'position' && node.dataset.value === 'other') keepVisible(inputs.title);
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
    // Only a header of its own has Rais's picture, which the ring goes round.
    if (!titled) head.classList.toggle('thinking', state.phase === 'answering');

    form.classList.toggle('load', loading);
    for (const key of TEXTS) inputs[key].readOnly = loading || state.saving;
    if (state.picks !== before.picks) paintPicks(state.picks);
    for (const key of PICKS) for (const node of [inputs[key], ...inputs[key].children]) node.setAttribute('aria-disabled', String(loading || state.saving));
    // What "Change" opens stands where the card was.
    if (state.changing && !before.changing) for (const key of [...PICKS, 'title']) fields.insertBefore(byId(`${key}-f`), byId('name-f'));
    if (state.picks !== before.picks || state.invite !== before.invite || state.changing !== before.changing || turned) paintFields(state);
    if (turned && invited && (state.phase === 'sent' || state.phase === 'in')) paintEnd(state);
    if (state.claim !== before.claim && state.claim !== null) {
      paintSent(state.claim);
      waits.textContent = state.claim.text;
      waits.hidden = false;
    }
    const busy = loading || state.saving;
    // The button is written only when it changes. A press on it leaves a typed field, which renders: WebKit drops a press
    // whose label was written anew between press and release.
    if (button.disabled !== busy) {
      button.disabled = busy;
      button.classList.toggle('busy', busy);
      if (busy) button.setAttribute('aria-busy', 'true');
      else button.removeAttribute('aria-busy');
    }
    const spinner = button.querySelector('.spin');
    if (busy && spinner === null) button.insertBefore(build(el('span', { class: 'spin', 'aria-hidden': 'true' })), label);
    else if (!busy && spinner !== null) spinner.remove();
    if (label.hidden !== loading) label.hidden = loading;
    const words = invited ? 'Join' : state.edit ? 'Save' : 'Continue';
    if (!loading && label.textContent !== words) label.textContent = words;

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
    if (turned && invited && (state.phase === 'sent' || state.phase === 'in')) say('');
    if (turned && state.phase === 'form') {
      for (const key of TEXTS) inputs[key].value = state.values[key];
      say('');
      // Only where focus opens no keyboard: on a phone it would cover the title before anything was tapped.
      const first = shownFields(state).find((key) => (state.picks[key] ?? inputs[key].value.trim()) === '');
      // Without a scroll of its own: a page that still slides in would be pulled into view at once.
      if (first !== undefined && matches('(hover:hover) and (pointer:fine)')) stopOf(first).focus({ preventScroll: true });
    }
    paintCard();
    const ended = { answering, sent, in: done }[state.phase];
    if (turned && ended !== undefined) {
      ended.querySelector('h1').focus({ preventScroll: true });
      if (state.phase === 'answering') returnTimer = window.setTimeout(leave, RETURN_MS);
    }
    // Disabling the button for the save took the keyboard focus from it.
    if (state.failed && !before.failed && document.activeElement === document.body) button.focus({ preventScroll: true });
    if (state.saves > before.saves) showToast();
    if (state.refused > before.refused) {
      const marked = shownFields(state).filter((key) => key in state.errors);
      stopOf(marked[0]).focus();
      say(`${marked.length} to fix`);
    }
  };
  const unsubscribe = details.subscribe(render);

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void details.save(read());
  });
  form.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    const key = keyOf(event.target);
    if (PICKS.includes(key)) {
      // Enter and Space are the button's own press; an arrow chooses the neighbour, round the end.
      const radios = [...inputs[key].children];
      const at = radios.indexOf(event.target);
      const to = event.key === 'Home' ? 0 : event.key === 'End' ? radios.length - 1 : Object.hasOwn(ARROWS, event.key) ? (at + ARROWS[event.key] + radios.length) % radios.length : null;
      if (to === null) return;
      event.preventDefault();
      take(key, radios[to]);
      return;
    }
    // Enter in a typed field goes to the next one; in the last one it sends.
    const next = shownFields(details.state)[shownFields(details.state).indexOf(key) + 1];
    if (event.key !== 'Enter' || key === undefined || next === undefined) return;
    event.preventDefault();
    stopOf(next).focus();
  });
  fields.addEventListener('scroll', () => page.classList.toggle('scrolled', fields.scrollTop > 0));
  form.addEventListener('input', (event) => {
    const key = keyOf(event.target);
    if (key === undefined) return;
    details.typed(key, event.target.value);
    paintCard();
  });
  form.addEventListener('focusin', (event) => {
    if (keyOf(event.target) !== undefined) keepVisible(event.target);
  });
  form.addEventListener('focusout', (event) => {
    const key = keyOf(event.target);
    const { phase, saving } = details.state;
    // Taking a focused field out of the page leaves it too.
    if (closed || !TEXTS.includes(key)) return;
    // An empty field passed over is not a mistake yet; the button asks for it.
    if (phase !== 'form' || saving || event.target.value.trim() === '') return;
    const message = details.check(key, event.target.value);
    if (message !== '') say(`${LABELS[key]}. ${message}`);
  });
  const pressed = (event) => {
    // A page still sliding in takes no press, so that a second tap neither chooses nor sends.
    if (!there()) return void event.preventDefault();
    const chosen = event.target.closest('[role="radio"]');
    const key = chosen === null ? undefined : keyOf(chosen);
    if (key !== undefined) return void take(key, chosen);
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (action === 'close') leave();
    else if (action === 'chat') openChat();
    else if (action === 'reload') void reloading(event.target.closest('[data-action]'), () => details.load(true));
    else if (action === 'picture') picture.open();
    else if (action === 'group') openTelegram(details.state.group.url);
    else if (action === 'write') openTelegram(`https://t.me/${details.state.inviter.username}`);
    else if (action === 'change') {
      details.change();
      // The pressed button is gone with its card.
      stopOf('country').focus({ preventScroll: true });
    }
  };
  page.addEventListener('click', pressed);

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
  paintPicks(details.state.picks);
  for (const key of PICKS) for (const node of [inputs[key], ...inputs[key].children]) node.setAttribute('aria-disabled', 'true');
  paintFields(details.state);
  paintCard();
  globalThis.visualViewport?.addEventListener('resize', fit);
  globalThis.visualViewport?.addEventListener('scroll', fit);
  webApp?.onEvent?.('viewportChanged', fit);
  fit();

  void details.load();

  const stop = () => {
    if (closed) return;
    closed = true;
    unsubscribe();
    window.clearTimeout(returnTimer);
    hideToast();
    globalThis.visualViewport?.removeEventListener('resize', fit);
    globalThis.visualViewport?.removeEventListener('scroll', fit);
    webApp?.offEvent?.('viewportChanged', fit);
    page.removeEventListener('click', pressed);
  };

  return {
    repaint: paintCard,
    stop,
  };
}

/** The page at /app/details: on its own, or with the code of an invite behind the "#". */
function boot() {
  const head = document.getElementById('head');
  const code = takeInvite();

  const webApp = globalThis.Telegram?.WebApp ?? null;
  if (webApp !== null) {
    webApp.ready();
    webApp.expand();
    webApp.onEvent?.('themeChanged', () => applyTheme(webApp));
  }
  applyTheme(webApp);

  const call = caller(webApp?.initData ?? '');
  const invite = code === null ? {} : { invite: code };
  detailsForm(document.getElementById('page'), {
    api: { get: () => call('/api/details/get', invite), save: (values) => call('/api/details/save', { ...invite, ...values }) },
    head,
    say: announcer(document.getElementById('announce')),
    openChat: () => location.replace(`/app${location.hash}`),
    closeApp: () => webApp?.close?.(),
    webApp,
    invited: code !== null,
    // Somebody new has no message waiting in the chat.
    draftWaiting: code === null ? hasDraft : () => false,
  });

  // Nothing lies over this page: a Back button left over from the chat goes.
  backSteps({ layers: [], webApp })();
}

// Not inside the app, which has a `#root` and opens the form itself.
if (typeof document !== 'undefined' && document.getElementById('page') !== null && document.getElementById('root') === null) boot();
