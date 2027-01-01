// "My details" inside the app: the form of /app/details in a page that slides over the chat or My profile, with the
// sheet of pictures for whoever may change theirs.

import { caller, el, icon } from './common.js?v=4c34d4c7f64a';
import { detailsForm } from './details.js?v=db51f147db9b';
import { arrival, movement } from './feedbackShared.js?v=d1b6d7fa44f7';
import { mount } from './markdown.js?v=2406815bce6b';
import { pictureSheet } from './pictureSheet.js?v=f5f674425b19';

/**
 * `saved()` runs after a save that was kept, whether or not the page is still open, `left()` once the page is closed.
 * `openChat()` shows the chat; `refocus(opener)` gives the focus back, `opener` being what had it at the opening.
 * `picture` is the person's own: `me()` their key and face, null where there is none to change, `read()` asks for it,
 * `src()` its address or null, `preview(node)` draws it into a circle, `saved(key, face, files)` takes what the server
 * stored, `api` posts the calls of the sheet and `tell(words)` says a line. `draftWaiting`, `say` and `webApp` are the
 * form's; `behind`, `home`, `initData`, `moved` and `opened` are as for the other pages.
 */
export function detailsView({ root, behind, home, initData, reduced, webApp, say, draftWaiting, saved, openChat, opened, moved, refocus: giveBack, left, picture }) {
  const call = caller(initData);
  const make = (tree) => mount(document, tree);
  const { slide } = movement({ behind, reduced });
  /** What is open: its page, its form and where the focus was. */
  let current = null;

  const pictures = pictureSheet({
    root,
    initData,
    api: picture.api,
    reduced,
    webApp,
    tell: picture.tell,
    preview: picture.preview,
    saved: picture.saved,
    moved: () => {
      if (current !== null) current.page.inert = pictures.isOpen();
      moved();
    },
  });

  const open = () => {
    if (current !== null) return;
    opened();
    const opener = document.activeElement;
    // One still sliding away would leave two of every id.
    for (const node of root.querySelectorAll('.dtpage')) node.remove();
    const back = make(el('button', { class: 'mback', type: 'button' }, icon('back'), el('span', null, home())));
    const head = make(el('header', { class: 'mhead' }));
    head.append(back, make(el('h2', null, 'My details')));
    const page = make(el('section', { class: 'rtpage vp dtpage', 'aria-label': 'My details' }));
    // `mount` takes no tabindex of -1.
    page.setAttribute('tabindex', '-1');
    page.append(head);
    page.hidden = true;
    root.append(page);
    // What is pressed in here is the form's alone: the chat acts on the same names.
    page.addEventListener('click', (event) => event.stopPropagation());
    back.addEventListener('click', () => close());
    say('Loading your details');
    let held = false;
    let there = () => true;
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
      titled: true,
      there: () => there(),
      draftWaiting: () => held,
      picture: {
        may: () => picture.me() !== null,
        src: () => picture.src(),
        open: () => pictures.open(picture.me(), () => page.querySelector('#picture')),
      },
    });
    current = { page, form, opener };
    picture.read();
    const run = slide(page, true);
    moved();
    there = arrival(page, run, page);
  };

  const close = ({ refocus = true } = {}) => {
    if (current === null) return true;
    const { page, form, opener } = current;
    pictures.close();
    current = null;
    form.stop();
    say('');
    left();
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
    /** Draws the card anew: what the app knows of the own picture changed. */
    repaint: () => current?.form.repaint(),
    /** The controls Tab goes round while the sheet of pictures is open. */
    stops: pictures.stops,
    /** For Telegram's Back and Escape: the sheet of pictures, then the page. */
    layers: [...pictures.layers, { open: () => current !== null, close: () => close() }],
  };
}
