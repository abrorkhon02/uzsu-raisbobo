// The list of a choice field: it floats over its form, under the field or above it where there is more room, and is
// used by press or by keys. One is open at a time.

import { el, icon } from './common.js?v=4c34d4c7f64a';
import { mount } from './markdown.js?v=ec39611b2643';

/**
 * `box` is what the list floats in, `menu` the element of the list and `fields` the button of each choice by its name,
 * which holds the chosen words. `choices(key)` gives [value, words] pairs, `chosen(key)` the value picked and `may()`
 * whether a list may open now. `opening(field)` runs before one is measured, `take(key, value)` takes a choice and
 * `changed()` runs once a list opened or closed.
 */
export function pickList({ box, menu, fields, choices, chosen, may, opening = () => {}, take, changed = () => {} }) {
  const build = (node) => mount(document, node);
  const keyOf = (node) => Object.keys(fields).find((key) => fields[key] === node);
  /** The list on screen: the field it belongs to, its choices and the one the keys are on. */
  let listed = null;

  const close = () => {
    if (listed === null) return;
    const field = fields[listed.key];
    listed = null;
    menu.hidden = true;
    menu.replaceChildren();
    field.setAttribute('aria-expanded', 'false');
    field.removeAttribute('aria-activedescendant');
    changed();
  };

  /** Puts the list under its field, or above it where only there is room for all of it. */
  const place = () => {
    if (listed === null) return;
    const base = box.getBoundingClientRect();
    const rect = fields[listed.key].getBoundingClientRect();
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
    fields[listed.key].setAttribute('aria-activedescendant', `opt-${listed.at}`);
    menu.children[listed.at].scrollIntoView?.({ block: 'nearest' });
  };

  const open = (key) => {
    close();
    if (!may()) return;
    const options = choices(key);
    opening(fields[key]);
    menu.replaceChildren(
      ...options.map(([value, name], index) => {
        const on = value === chosen(key);
        const row = build(el('div', { class: 'opt', role: 'option', id: `opt-${index}` }, el('span', { class: 'n' }, name), ...(on ? [icon('check', 18, '2')] : [])));
        row.setAttribute('aria-selected', String(on));
        return row;
      }),
    );
    menu.setAttribute('aria-labelledby', fields[key].getAttribute('aria-labelledby'));
    menu.hidden = false;
    fields[key].setAttribute('aria-expanded', 'true');
    listed = { key, options, at: 0 };
    place();
    point(options.findIndex(([value]) => value === chosen(key)));
    changed();
  };

  const pick = (at) => {
    const { key, options } = listed;
    close();
    take(key, options[at][0]);
    fields[key].focus({ preventScroll: true });
  };

  /** The keys of a choice field, as of a list that is not typed into. */
  const pressedKey = (key, event) => {
    if (listed?.key !== key) {
      if (!['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      open(key);
      return;
    }
    const step = { ArrowDown: listed.at + 1, ArrowUp: listed.at - 1, Home: 0, End: listed.options.length - 1 }[event.key];
    if (step !== undefined) {
      event.preventDefault();
      point(step);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      pick(listed.at);
    } else if (event.key === 'Tab') {
      pick(listed.at);
    } else if (event.key.length === 1) {
      const letter = event.key.toLowerCase();
      const from = [...listed.options.keys()].map((index) => (listed.at + 1 + index) % listed.options.length);
      const found = from.find((index) => listed.options[index][1].toLowerCase().startsWith(letter));
      if (found !== undefined) point(found);
    }
  };

  // A press on the list keeps the focus on its field.
  menu.addEventListener('mousedown', (event) => event.preventDefault());

  return {
    close,
    place,
    key: pressedKey,
    isOpen: () => listed !== null,
    /** A press anywhere in the form. True when it was on a field or on a choice, which this took care of. */
    pressed(event) {
      const field = event.target.closest('.pick');
      if (field !== null && keyOf(field) !== undefined) {
        const key = keyOf(field);
        // The focus moves to the field, which also takes a phone's keyboard away.
        field.focus({ preventScroll: true });
        if (listed?.key === key) close();
        else open(key);
        return true;
      }
      const row = event.target.closest('.opt');
      if (row !== null && listed !== null) {
        pick([...menu.children].indexOf(row));
        return true;
      }
      if (event.target.closest('.pkm') === null) close();
      return false;
    },
    /** The focus went to `target`: a list whose field it left closes. */
    focused(target) {
      if (listed !== null && target !== fields[listed.key]) close();
    },
  };
}
