// "Your details" inside the app: the form of /app/details in a page that slides over the chat or Settings.

import { caller, el, icon } from './common.js?v=4c34d4c7f64a';
import { detailsForm } from './details.js?v=33d6abe92d76';
import { movement } from './feedbackShared.js?v=301175e102a2';
import { mount } from './markdown.js?v=2406815bce6b';

/**
 * `saved()` runs after a save that was kept, whether or not the page is still open, `left()` once the page is closed.
 * `openChat()` shows the chat; `refocus(opener)` gives the focus back, `opener` being what had it at the opening.
 * `draftWaiting`, `say` and `webApp` are the form's; `behind`, `home`, `initData`, `moved` and `opened` are as for the
 * other pages.
 */
export function detailsView({ root, behind, home, initData, reduced, webApp, avatar, say, draftWaiting, saved, openChat, opened, moved, refocus: giveBack, left }) {
  const call = caller(initData);
  const make = (tree) => mount(document, tree);
  const { slide } = movement({ behind, reduced });
  /** What is open: its page, its form, where the focus was and what lies under it. */
  let current = null;

  const open = () => {
    if (current !== null) return;
    opened();
    const opener = document.activeElement;
    const back = make(el('button', { class: 'mback', type: 'button' }, icon('back'), el('span', null, home())));
    const face = document.createElement('img');
    // `mount` takes no address.
    for (const [name, value] of Object.entries({ class: 'av', src: avatar, width: '44', height: '44', alt: '' })) face.setAttribute(name, value);
    const head = make(el('header', { class: 'hdr' }, el('div', { class: 'who' }, el('span', { class: 'avw' }), el('span', { class: 'nm' }, 'Rais'))));
    head.querySelector('.avw').append(face);
    head.prepend(back);
    const page = make(el('section', { class: 'rtpage vp dtpage', 'aria-label': 'Your details' }));
    // Nor a tabindex of -1.
    page.setAttribute('tabindex', '-1');
    page.append(head);
    page.hidden = true;
    // A page it was opened over stays as it was, out of reach.
    const under = [...root.children].filter((node) => node.classList.contains('rtpage') && !node.hidden && !node.inert);
    root.append(page);
    // What is pressed in here is the form's alone: the chat acts on the same names.
    page.addEventListener('click', (event) => event.stopPropagation());
    back.addEventListener('click', () => close());
    say('Loading your details');
    let held = false;
    const form = detailsForm(page, {
      api: {
        get: () => call('/api/details/get', {}),
        save: async (values) => {
          const answer = await call('/api/details/save', values);
          // Asked before `saved`, which hands a message that waited back to the field.
          held = draftWaiting();
          if (answer.status === 200 && answer.body?.state === 'saved') saved();
          return answer;
        },
      },
      head,
      say,
      openChat,
      closeApp: openChat,
      webApp,
      draftWaiting: () => held,
      changed: () => moved(),
    });
    for (const node of under) node.inert = true;
    current = { page, form, opener, under };
    slide(page, true);
    moved();
    page.focus({ preventScroll: true });
  };

  const close = ({ refocus = true } = {}) => {
    if (current === null) return true;
    const { page, form, opener, under } = current;
    current = null;
    form.stop();
    say('');
    left();
    for (const node of under) node.inert = false;
    slide(page, false);
    const gone = () => page.remove();
    void Promise.all((page.getAnimations?.() ?? []).map((running) => running.finished)).then(gone, gone);
    moved();
    if (refocus) giveBack(opener);
    return true;
  };

  return {
    open,
    close,
    isOpen: () => current !== null,
    /** For Telegram's Back and Escape: an open list first. */
    layers: [
      { open: () => current?.form.listOpen() === true, close: () => current.form.closeList() },
      { open: () => current !== null, close: () => close() },
    ],
  };
}
