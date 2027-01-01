// The sheet that invites somebody by a link, from the People page: a first name, the place and, where known, the
// address. The places offered are those the server named for the reader and no others. The link goes on through
// Telegram's share sheet; a name reaches the page as text only, and nothing typed is stored.

import { countryWord, emailFits, fitted, LEADERSHIP, nameFits, OTHER, positionWord, teamWord, TITLE_MAX, titleProblem } from './formRules.js?v=e3201741fad0';
import { glyph, make, sheetFrame } from './formSheet.js?v=4f20a49ffc70';
import { pickList } from './pickList.js?v=29016ee82764';
import { initials } from './taskParts.js?v=100ac097b8ad';

/**
 * Telegram on Android drops a link opened more than ten seconds after the last touch, without a word. An answer that
 * comes later than this after the press waits for a press of its own.
 */
export const SHARE_FRESH_MS = 8000;
const LISTS = { country: ['countries', 'Country', countryWord], team: ['teams', 'Team', teamWord], position: ['positions', 'Position', positionWord] };
/** The fields the server names when it refuses one, by the id of the field here. */
const SERVER_FIELDS = { firstName: 'name', email: 'email', country: 'country', team: 'team', position: 'position', title: 'title' };
const BAD = { name: 'Check the name', email: 'Check this email address', country: 'Choose a country', team: 'Choose a team', position: 'Choose a position', title: 'Check the title' };
const FAILED = { full: '20 invites are open. Withdraw one first.', refused: 'You can’t invite for this position' };
const LIMITED = 'Too many for now. Try later';

/**
 * Passes a made link on: Telegram's share sheet, outside Telegram the browser's, else the clipboard, which is said by
 * `tell`. `ready` says that this takes a press of its own, or could not be done.
 */
export async function passOn({ link, text, share }, { webApp, pressedAt, tell }) {
  try {
    if (typeof webApp?.openTelegramLink === 'function' && webApp.platform !== 'unknown') {
      if (Date.now() - pressedAt > SHARE_FRESH_MS) return 'ready';
      webApp.openTelegramLink(share);
      return 'shared';
    }
    if (typeof globalThis.navigator?.share === 'function') await globalThis.navigator.share({ text, url: link });
    else {
      await globalThis.navigator.clipboard.writeText(link);
      tell('Link copied');
    }
    return 'shared';
  } catch {
    return 'ready';
  }
}

/** The link as words to select, for where nothing could pass it on. Hidden until then. */
export function linkField() {
  const field = make('input', { class: 'iv-link', type: 'text', readonly: '', 'aria-label': 'Invite link' });
  field.hidden = true;
  field.addEventListener('focus', () => field.select?.());
  return field;
}

/**
 * `api.routine` posts the calls, `tell(words)` says something in a line of its own, `moved()` runs after something of
 * this opened or closed, `made(invite)` takes a new invite into the list and `reread()` reads the list anew where the
 * reader's rights turned out to differ. The rest is as for the other pages.
 */
export function inviteSheet({ root, api, reduced, webApp, tell, moved, made, reread }) {
  /** The open sheet, null while there is none. */
  let view = null;

  const close = ({ exit, refocus = true } = {}) => {
    if (view === null) return;
    const was = view;
    view = null;
    was.list.close();
    was.menu.remove();
    was.frame.leave(exit);
    moved();
    if (refocus) was.from()?.focus({ preventScroll: true });
  };

  const controlOf = (v, key) => (key in v.picks ? v.picks[key].button : v.inputs[key]);

  const mark = (v, key, message) => {
    const slot = v.slots[key];
    slot.classList.toggle('on', message !== '');
    slot.querySelector('span').textContent = message;
    const control = controlOf(v, key);
    if (message === '') control.removeAttribute('aria-invalid');
    else control.setAttribute('aria-invalid', 'true');
  };

  const problemOf = (v, key) => {
    if (key === 'team') return v.choice.team === '' ? BAD.team : '';
    const value = v.inputs[key].value.trim();
    if (key === 'name') return value === '' ? 'Enter a first name' : nameFits(value) ? '' : BAD.name;
    if (key === 'email') return value === '' || emailFits(value) ? '' : BAD.email;
    return v.choice.position === OTHER ? titleProblem(value) : '';
  };

  /** Brings a choice into what is offered for it and shows it; a list with one entry is words and no list. */
  const fill = (v, wanted) => {
    const { lists, choice } = fitted(v.places, wanted);
    v.lists = lists;
    // Where there is more than one team, none is picked for somebody: nobody is invited into the first one by mistake.
    v.choice = lists.teams.length > 1 && !lists.teams.includes(wanted.team) ? { ...choice, team: '', position: wanted.position } : choice;
    for (const [key, [plural, , word]] of Object.entries(LISTS)) {
      const { button, shown, fixed } = v.picks[key];
      const one = lists[plural].length === 1;
      button.hidden = one;
      fixed.hidden = !one;
      shown.textContent = fixed.textContent = v.choice[key] === '' ? BAD[key] : word(v.choice[key]);
      mark(v, key, '');
    }
    v.titled.hidden = choice.position !== OTHER;
    v.line.textContent = '';
  };

  const paint = (v) => {
    const held = document.activeElement;
    v.button.disabled = v.busy;
    if (v.busy) v.button.setAttribute('aria-busy', 'true');
    else v.button.removeAttribute('aria-busy');
    for (const input of Object.values(v.inputs)) input.readOnly = v.busy;
    for (const { button } of Object.values(v.picks)) button.setAttribute('aria-disabled', String(v.busy));
    // Disabling the button for the call took the keyboard focus from it.
    if (!v.busy && held === document.body) v.button.focus({ preventScroll: true });
  };

  /** The sheet of a link that is made and waits for a press: whom it is for, and the one button. */
  const ready = (v) => {
    if (v.ready) {
      v.manual.hidden = false;
      return;
    }
    v.ready = true;
    const { firstName, words } = v.answer.invite;
    v.heading.textContent = 'Link ready';
    v.frame.sheet.setAttribute('aria-label', 'Link ready');
    v.manual.value = v.answer.link;
    v.body.replaceChildren(
      make('div', { class: 'iv-who' }, make('span', { class: 'ppface ppempty', 'aria-hidden': 'true' }, initials(firstName)), make('div', {}, make('b', {}, firstName), make('span', {}, words))),
      v.manual,
    );
    v.line.textContent = '';
    v.button.focus({ preventScroll: true });
  };

  const handOn = async (v, pressedAt) => {
    v.busy = true;
    paint(v);
    const result = await passOn(v.answer, { webApp, pressedAt, tell });
    v.busy = false;
    if (view !== v) return;
    paint(v);
    if (result === 'shared') close();
    else ready(v);
  };

  const send = async (v) => {
    if (v.busy) return;
    const pressedAt = Date.now();
    if (v.answer !== null) return handOn(v, pressedAt);
    const wrong = ['name', 'team', 'title', 'email'].filter((key) => {
      const message = problemOf(v, key);
      mark(v, key, message);
      return message !== '';
    });
    if (wrong.length > 0) return void controlOf(v, wrong[0]).focus();
    v.line.textContent = '';
    v.busy = true;
    paint(v);
    const { country, team, position } = v.choice;
    const typed = Object.fromEntries(Object.entries(v.inputs).map(([key, input]) => [key, input.value.trim()]));
    const reply = await api.routine('invite_make', { firstName: typed.name, email: typed.email, country, team, position, ...(position === OTHER ? { title: typed.title } : {}) });
    v.busy = false;
    const answer = reply.status === 200 && reply.body?.state === 'made' ? reply.body : null;
    if (answer !== null) made(answer.invite);
    // Closed while it was on its way: the invite stands in the list, and nothing opens over what came instead.
    if (view !== v) return;
    paint(v);
    if (answer !== null) {
      v.answer = answer;
      return handOn(v, pressedAt);
    }
    if (reply.status === 403) {
      close();
      return void reread();
    }
    if (reply.status === 422 && Array.isArray(reply.body?.fields)) {
      const named = reply.body.fields.map((field) => SERVER_FIELDS[field]).filter((key) => key !== undefined);
      for (const key of named) mark(v, key, BAD[key]);
      if (named.length > 0) return void controlOf(v, named[0]).focus();
    }
    const state = reply.status === 200 ? reply.body?.state : null;
    v.line.textContent = FAILED[state] ?? (reply.status === 429 ? LIMITED : 'Not shared. Try again');
    if (state === 'refused') void reread();
  };

  const errorSlot = (key) => make('p', { class: 'err', id: `iv-${key}-e` }, glyph('alert', 14), make('span', {}));
  const field = (key, label, ...controls) =>
    make('div', { class: 'f', id: `iv-${key}-f` }, make('div', { class: 'fl' }, make('label', { id: `iv-${key}-l`, for: `iv-${key}` }, label), errorSlot(key)), ...controls);
  const textInput = (key, attrs) => make('input', { id: `iv-${key}`, type: 'text', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': `iv-${key}-e`, ...attrs });

  /**
   * Opens the sheet for the places the reader may offer, with what `wish` names of them filled in; `from()` gives the
   * control the focus returns to.
   */
  const open = (offered, wish, from) => {
    if (view !== null || offered.length === 0) return;
    const places = offered.map((place) => ({ ...place, team: place.team ?? LEADERSHIP }));
    const inputs = {
      name: textInput('name', { autocapitalize: 'words', enterkeyhint: 'next', 'aria-required': 'true' }),
      title: textInput('title', { autocapitalize: 'sentences', maxlength: String(TITLE_MAX), enterkeyhint: 'next', 'aria-required': 'true' }),
      email: textInput('email', { type: 'email', inputmode: 'email', autocapitalize: 'none', maxlength: '254', placeholder: 'Optional', enterkeyhint: 'send' }),
    };
    const picks = Object.fromEntries(
      Object.keys(LISTS).map((key) => {
        const shown = make('span', {});
        const button = make('button', { class: 'pick', id: `iv-${key}`, type: 'button', role: 'combobox', 'aria-haspopup': 'listbox', 'aria-expanded': 'false', 'aria-controls': 'iv-menu', 'aria-labelledby': `iv-${key}-l` }, shown, glyph('chevron-down', 18));
        return [key, { button, shown, fixed: make('p', { class: 'iv-fixed', 'aria-labelledby': `iv-${key}-l` }) }];
      }),
    );
    const fields = Object.fromEntries(Object.entries(LISTS).map(([key, [, label]]) => [key, field(key, label, picks[key].button, picks[key].fixed)]));
    const titled = field('title', 'Title', inputs.title);
    const nodes = { name: field('name', 'First name', inputs.name), ...fields, title: titled, email: field('email', 'Email', inputs.email) };
    const body = make('div', { class: 'iv-body flds' }, ...Object.values(nodes));
    const line = make('p', { class: 'iv-line', role: 'alert' });
    const button = make('button', { type: 'submit', class: 'primary' }, glyph('post', 20), make('span', {}, 'Share link'));
    const form = make('form', { class: 'iv-form', novalidate: '' }, body, make('div', { class: 'iv-foot' }, line, button));
    const frame = sheetFrame({ root, title: 'Invite', content: form, reduced, webApp, cls: 'ta-dialog invite', close: (exit) => close({ exit }) });
    const menu = make('div', { class: 'pkm', id: 'iv-menu', role: 'listbox' });
    menu.hidden = true;
    frame.layer.append(menu);
    const slots = Object.fromEntries(Object.entries(nodes).map(([key, node]) => [key, node.querySelector('.err')]));
    const v = { from, frame, menu, places, inputs, picks, slots, titled, body, form, line, button, manual: linkField(), heading: frame.sheet.querySelector('h2'), busy: false, ready: false, answer: null, choice: null, lists: null };
    v.list = pickList({
      box: frame.layer,
      menu,
      fields: Object.fromEntries(Object.entries(picks).map(([key, pick]) => [key, pick.button])),
      choices: (key) => v.lists[LISTS[key][0]].map((value) => [value, LISTS[key][2](value)]),
      chosen: (key) => v.choice[key],
      may: () => view === v && !v.busy,
      opening: (control) => control.scrollIntoView?.({ block: 'nearest' }),
      take: (key, value) => fill(v, { ...v.choice, [key]: value }),
      changed: moved,
    });
    view = v;
    fill(v, { country: wish.country, team: wish.team, position: wish.position ?? 'officer' });
    inputs.name.value = wish.firstName ?? '';
    inputs.title.value = wish.title ?? '';

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void send(v);
    });
    frame.layer.addEventListener('click', (event) => v.list.pressed(event));
    frame.layer.addEventListener('focusin', (event) => v.list.focused(event.target));
    body.addEventListener('scroll', v.list.place);
    form.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      const key = Object.keys(picks).find((one) => picks[one].button === event.target);
      if (key !== undefined) return v.list.key(key, event);
      // Enter in a typed field goes to the next one; in the last one it sends.
      const typed = Object.values(inputs).includes(event.target);
      if (event.key !== 'Enter' || !typed || event.target === inputs.email) return;
      event.preventDefault();
      const stops = stopsOf(v).filter((node) => node.closest('.iv-body') !== null);
      stops[stops.indexOf(event.target) + 1]?.focus();
    });
    frame.layer.addEventListener('input', (event) => {
      // The side menu takes every field's words for its own list.
      event.stopPropagation();
      const key = Object.keys(inputs).find((one) => inputs[one] === event.target);
      if (key === undefined) return;
      line.textContent = '';
      if (slots[key].classList.contains('on')) mark(v, key, problemOf(v, key));
    });
    frame.layer.addEventListener('change', (event) => event.stopPropagation());
    form.addEventListener('focusout', (event) => {
      const key = Object.keys(inputs).find((one) => inputs[one] === event.target);
      // An empty field passed over is not a mistake yet; the button asks for it.
      if (key !== undefined && !v.busy && view === v && event.target.value.trim() !== '') mark(v, key, problemOf(v, key));
    });
    moved();
    // Only where focus opens no keyboard: on a phone it would cover the sheet before anything was tapped.
    if (globalThis.matchMedia?.('(hover:hover) and (pointer:fine)').matches === true) inputs.name.focus({ preventScroll: true });
    else frame.sheet.focus({ preventScroll: true });
  };

  /** The controls Tab goes round, without those that do not stand. */
  const stopsOf = (v) => [...v.frame.sheet.querySelectorAll('button, input')].filter((node) => !node.disabled && node.closest('[hidden]') === null);

  return {
    open,
    close,
    isOpen: () => view !== null,
    stops: () => (view === null ? null : stopsOf(view)),
    /** For Telegram's Back and Escape, the upper first. */
    layers: [
      { open: () => view?.list.isOpen() === true, close: () => view.list.close() },
      { open: () => view !== null, close: () => close() },
    ],
  };
}
