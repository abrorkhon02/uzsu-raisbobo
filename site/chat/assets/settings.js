// My profile, the Settings page: the person's picture, name and position, and a row for each thing Rais keeps or does for
// them, with its state at the end. The page a row opens lies on top of this one, which stays underneath. It holds counts,
// states and the person's own picture, stored and logged nowhere. The menu shows that picture from here.

import { el, icon } from './common.js?v=4c34d4c7f64a';
import { movement } from './feedbackShared.js?v=301175e102a2';
import { make as element } from './formSheet.js?v=c06c213cca98';
import { mount } from './markdown.js?v=2406815bce6b';
import { faceSrc, pictureSheet } from './pictureSheet.js?v=f5f674425b19';
import { whenOf } from './routines.js?v=5d41bf049262';

/** Each group with its rows as [name, glyph, label]. */
const GROUPS = [
  ['About you', [['details', 'person', 'My details'], ['memory', 'page', 'Memory']]],
  ['Runs by itself', [['brief', 'sun', 'Morning brief'], ['routines', 'clock', 'Routines'], ['reminders', 'bell', 'Reminders'], ['stickers', 'smile', 'Stickers from Rais']]],
  ['More', [['skills', 'bolt', 'Skills'], ['cando', 'spark', 'What Rais can do'], ['cases', 'inbox', 'My feedback'], ['feedback', 'flag', 'Give feedback']]],
];

const AVATAR_KEY = /^[a-z0-9-]{1,32}$/;

/** What the row says of itself, from the answer of the call `settings`; a row without one says nothing. */
const VALUES = {
  brief: ({ brief }) => (brief.on ? whenOf(brief.days, brief.time) : 'Off'),
  routines: ({ routines }) => `${routines} on`,
  reminders: ({ reminders }) => String(reminders),
  skills: ({ skills }) => String(skills),
  memory: ({ notes }) => (notes.enabled ? `${notes.count} ${notes.count === 1 ? 'note' : 'notes'}` : 'Off'),
};

const rowTree = ([name, glyph, label], waiting) => {
  const tile = el('span', { class: 'rtile', 'aria-hidden': 'true' }, ...(waiting ? [] : [icon(glyph, 18, '2')]));
  if (waiting) return el('span', { class: 'strow stwait', 'aria-hidden': 'true' }, tile, el('span', { class: 'stbar' }));
  if (name === 'stickers') return el('button', { class: 'strow', type: 'button', role: 'switch', 'data-action': 'st-switch', 'data-id': name }, tile, el('span', { class: 'stname' }, label), el('span', { class: 'sw', 'aria-hidden': 'true' }));
  return el('button', { class: 'strow', type: 'button', 'data-action': 'st-open', 'data-id': name }, tile, el('span', { class: 'stname' }, label), el('span', { class: 'stval' }), icon('chevron', 16, '2'));
};

/**
 * `api.routine('settings')` is the call; `behind` what the page slides over; `feedback()` whether feedback is on;
 * `plans()` what the server last said of this person planning routines, null while it has not; `go(name, row)` opens
 * the page of a row. `person` is the name and initials of whoever opened the app, `initData` signs the read of their
 * photo, `learned()` runs when an answer or their picture arrived, `pictured(key, face, files)` when they changed it here,
 * and `tell(words)` says a line. `opened`, `moved` and `focusElse` are as for the other pages.
 */
export function settingsPage({ root, behind, api, reduced, feedback, plans, go, opened, moved, focusElse, failed, person, initData, webApp, tell, learned, pictured }) {
  const make = (tree) => mount(document, tree);
  const { slide } = movement({ behind, reduced });
  const page = make(el('section', { class: 'rtpage stpage', 'aria-labelledby': 'sttitle' }));
  page.hidden = true;
  page.append(
    make(el('header', { class: 'mhead' }, el('button', { class: 'mback', type: 'button', 'data-action': 'st-back' }, icon('back'), el('span', null, 'Chat')), el('h2', { id: 'sttitle' }, 'My profile'))),
    make(el('div', { class: 'mbody' })),
  );
  root.append(page);
  const title = page.querySelector('h2');
  title.setAttribute('tabindex', '-1');
  const body = page.querySelector('.mbody');

  const state = { open: false, covered: false, failed: false };
  /** The last answer, shown at once on the next opening while it is read anew. */
  let kept = null;
  let reads = 0;
  /** The read of `settings` under way. */
  let pending = null;
  /** What is drawn: rows are only built anew when others stand there, so that the pressed one stays the same node. */
  let shape = '';
  let opener = null;
  /** The row whose page was opened. */
  let pressed = null;
  /** The own photo as addresses the page holds, by size and version; null while read. */
  const photos = new Map();
  /** The reads that failed, asked again at the next opening. */
  const missed = new Set();

  const readPhoto = async (size, { key, face }) => {
    const at = `${size}:${face.photo}`;
    if (photos.has(at) || missed.has(at)) return;
    photos.set(at, null);
    let blob = null;
    if (size === 'thumb') {
      const reply = await api.routine('people_faces', { people: [key] });
      const found = reply.status === 200 ? reply.body?.faces?.[0] : undefined;
      if (found !== undefined) blob = new globalThis.Blob([Uint8Array.from(globalThis.atob(found.data), (char) => char.charCodeAt(0))], { type: found.type });
    } else {
      try {
        const response = await fetch('/api/chat/people_photo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ initData, person: key }) });
        if (response.status === 200) blob = await response.blob();
      } catch {
        // The small one or the initials stay.
      }
    }
    if (blob === null) {
      photos.delete(at);
      return void missed.add(at);
    }
    photos.set(at, URL.createObjectURL(blob));
    draw();
    learned();
  };

  /** Lets go of the addresses of every photo but the one of `face`. */
  const release = (face) => {
    for (const [at, url] of photos) {
      if (url === null || at.endsWith(`:${face?.photo}`)) continue;
      URL.revokeObjectURL(url);
      photos.delete(at);
    }
  };

  /** The address of the own picture in this size, null while there is none to show; a photo not read yet is read. */
  const source = (size) => {
    const me = kept?.me;
    if (me !== undefined) release(me.face);
    if (typeof me?.face?.avatar === 'string') return AVATAR_KEY.test(me.face.avatar) ? faceSrc(me.face.avatar) : null;
    if (!Number.isInteger(me?.face?.photo)) return null;
    void readPhoto(size, me);
    return photos.get(`${size}:${me.face.photo}`) ?? null;
  };

  /** Fills a circle that shows the initials: they stand until the picture is there, which then fades in over them. */
  const fill = (node, size = 'thumb') => {
    // The small one serves until the large one is there.
    const src = size === 'large' ? (source('large') ?? source('thumb')) : source('thumb');
    if ((node.getAttribute('data-src') ?? null) === src) return;
    if (src === null) {
      node.removeAttribute('data-src');
      node.replaceChildren(person.initials);
      return;
    }
    node.setAttribute('data-src', src);
    const image = element('img', { src, alt: '' });
    image.addEventListener('load', () => image.classList.add('in', 'fresh'));
    // The fade runs once: a picture that still carried it would fade again whenever the menu is shown. What lies under
    // it goes, never what came over it, and the picture itself is not moved.
    image.addEventListener('animationend', () => {
      image.classList.remove('fresh');
      if (image.parentNode !== node) return;
      while (node.childNodes[0] !== image) node.removeChild(node.childNodes[0]);
    });
    image.addEventListener('error', () => {
      image.remove();
      // The next draw tries it again.
      if (node.getAttribute('data-src') === src) node.removeAttribute('data-src');
    });
    node.append(image);
  };

  // The head of the page: the picture, which opens the sheet for whoever may have one, the name and the position.
  const face = person === null ? null : make(el('span', { class: 'ppface ppbig mepic', 'aria-hidden': 'true' }, person.initials));
  const role = person === null ? null : make(el('p', null));
  const top = person === null ? null : make(el('div', { class: 'ppprofile metop' }));
  if (top !== null) {
    top.append(face, make(el('h3', { class: 'ppname' }, person.name)), role);
    body.append(top);
  }

  const drawTop = () => {
    if (top === null) return;
    const me = kept?.me;
    let change = top.querySelector('.mechange');
    if (me !== undefined && change === null) {
      change = make(el('button', { class: 'mechange', type: 'button', 'data-action': 'st-picture', 'aria-label': 'Change picture' }));
      top.insertBefore(change, face);
      change.append(face, make(el('span', { class: 'mecam', 'aria-hidden': 'true' }, icon('camera', 18, '2'))));
    } else if (me === undefined && change !== null) {
      top.insertBefore(face, change);
      change.remove();
    }
    const line = me?.role ?? '';
    if (role.textContent !== line) role.textContent = line;
    // Its height is kept only until the place is known.
    role.hidden = kept !== null && line === '';
    fill(face, 'large');
  };

  /** What the server stored for the person themselves: it shows at once, here and wherever the menu shows it. */
  const repicture = (key, next, files) => {
    if (kept?.me?.key !== key) return;
    kept = { ...kept, me: { ...kept.me, face: next } };
    if (files !== undefined) {
      photos.set(`large:${next.photo}`, URL.createObjectURL(files.photo));
      photos.set(`thumb:${next.photo}`, URL.createObjectURL(files.thumb));
    }
    draw();
    learned();
    // A read under way was asked before the change and would bring the old picture back.
    if (pending !== null) void load();
  };

  const pictures = pictureSheet({
    root,
    initData,
    api,
    reduced,
    webApp,
    tell,
    preview: (node) => {
      const src = source('large') ?? source('thumb');
      node.replaceChildren(src === null ? person.initials : element('img', { src, alt: '' }));
    },
    saved: (key, next, files) => {
      repicture(key, next, files);
      pictured(key, next, files);
    },
    moved: () => {
      page.inert = state.covered || pictures.isOpen();
      moved();
    },
  });

  const rowOf = (name) => [...body.querySelectorAll('[data-action]')].find((node) => node.dataset.id === name);

  /** 'row', 'wait' while it is not known whether this person has it, or null. */
  const standing = (name) => {
    if (name === 'cases' || name === 'feedback') return feedback() ? 'row' : null;
    // Shown only once the server says so, without a placeholder: there is a switch only once there are stickers.
    if (name === 'stickers') return typeof kept?.stickers === 'boolean' ? 'row' : null;
    if (name !== 'brief' && name !== 'routines') return 'row';
    if (kept !== null) return kept[name] === undefined ? null : 'row';
    if (state.failed) return name === 'routines' && plans() === true ? 'row' : null;
    return plans() === false ? null : 'wait';
  };

  const groupTrees = () =>
    GROUPS.flatMap(([head, rows]) => {
      const shown = rows.map((row) => [row, standing(row[0])]).filter(([, as]) => as !== null);
      if (shown.length === 0) return [];
      const waits = shown.some(([, as]) => as === 'wait');
      return [
        el('h3', { class: 'sthead' }, head),
        el('div', { class: waits ? 'stcard mloading' : 'stcard', ...(waits ? { 'aria-busy': 'true' } : {}) }, ...shown.map(([row, as]) => rowTree(row, as === 'wait'))),
      ];
    });

  const draw = () => {
    if (!state.open) return;
    const next = JSON.stringify(GROUPS.flatMap(([, rows]) => rows.map(([name]) => standing(name))));
    if (next !== shape) {
      shape = next;
      const held = body.contains(document.activeElement) ? document.activeElement.dataset.id : null;
      const scrolled = body.scrollTop;
      // The head stays the same node, so that the picture on it is not drawn again.
      for (const node of [...body.children]) if (node !== top) node.remove();
      body.append(...groupTrees().map(make));
      body.scrollTop = scrolled;
      if (held !== null) (rowOf(held) ?? title).focus({ preventScroll: true });
    }
    for (const row of body.querySelectorAll('[data-action="st-open"]')) row.querySelector('.stval').textContent = valueOf(row.dataset.id);
    body.querySelector('[data-action="st-switch"]')?.setAttribute('aria-checked', String(kept?.stickers === true));
    drawTop();
  };

  const valueOf = (name) => {
    return kept === null ? '' : (VALUES[name]?.(kept) ?? '');
  };

  /** Shown as pressed at once; put back, and said, when the server did not take it. */
  const flip = async () => {
    const wanted = !kept.stickers;
    // A read under way was asked before this press and would paint the old state.
    reads += 1;
    pending = null;
    kept = { ...kept, stickers: wanted };
    draw();
    const reply = await api.routine('stickerswitch', { on: wanted });
    if (reply.status === 200 && reply.body?.on === wanted) return;
    if (kept.stickers === wanted) kept = { ...kept, stickers: !wanted };
    draw();
    failed();
  };

  /** `join` waits for a read already under way instead of asking again. */
  const load = ({ join = false } = {}) => {
    if (join && pending !== null) return pending;
    reads += 1;
    const turn = reads;
    pending = api.routine('settings', {}).then((reply) => {
      if (turn !== reads) return;
      pending = null;
      if (reply.status === 200 && typeof reply.body?.reminders === 'number') {
        kept = reply.body;
        // Read ahead, so that the menu has it when it opens.
        if (Number.isInteger(kept.me?.face?.photo)) void readPhoto('thumb', kept.me);
      } else state.failed = true;
      draw();
      learned();
    });
    return pending;
  };

  /** Reads what has no answer yet, so that the first opening does not show rows that go away. */
  const ahead = () => {
    if (state.open) return;
    missed.clear();
    if (kept === null) void load({ join: true });
    else source('thumb');
  };

  const open = (from = null) => {
    if (state.open) return;
    opened();
    // Opened by a typed command, the focus goes back to the field only with a mouse: a phone would bring its keyboard up.
    opener = from?.matches?.('textarea') && globalThis.matchMedia?.('(hover:hover) and (pointer:fine)').matches !== true ? null : from;
    Object.assign(state, { open: true, covered: false, failed: false });
    pressed = null;
    // A photo that did not come is asked for again.
    missed.clear();
    draw();
    body.scrollTop = 0;
    slide(page, true);
    moved();
    title.focus({ preventScroll: true });
    void load({ join: true });
  };

  const close = ({ refocus = true } = {}) => {
    if (!state.open) return true;
    pictures.close();
    state.open = false;
    slide(page, false);
    moved();
    if (!refocus) return true;
    if (opener?.isConnected === true) opener.focus({ preventScroll: true });
    if (opener === null || document.activeElement !== opener) focusElse();
    return true;
  };

  page.addEventListener('click', (event) => {
    event.stopPropagation();
    const target = event.target.closest('[data-action]');
    if (target?.dataset.action === 'st-back') close();
    else if (target?.dataset.action === 'st-switch') void flip();
    else if (target?.dataset.action === 'st-picture') pictures.open(kept.me, () => top.querySelector('.mechange'));
    else if (target?.dataset.action === 'st-open') {
      pressed = target.dataset.id;
      go(pressed, target);
    }
  });

  return {
    node: page,
    open,
    close,
    isOpen: () => state.open,
    ahead,
    /** For what a row says that arrives from elsewhere. */
    draw,
    /** A page lies on top, and this one takes no part; once it has gone, what it may have changed is read again. */
    cover: (covered) => {
      if (!state.open || covered === state.covered) return;
      state.covered = covered;
      page.inert = covered || pictures.isOpen();
      // Later, since a way out of both pages closes this one right after.
      if (!covered)
        globalThis.queueMicrotask(() => {
          if (!state.open || state.covered) return;
          draw();
          void load();
        });
    },
    /** Back to the row whose page was open. */
    refocus: () => (rowOf(pressed) ?? title).focus({ preventScroll: true }),
    /** Whether the server said that the People page stands for this person. */
    hasPeople: () => kept?.people === true,
    /** Puts the own picture into a circle of the menu. */
    fill,
    /** The picture was changed on another page. */
    pictured: repicture,
    /** The controls Tab goes round while the picture sheet is open. */
    stops: pictures.stops,
    /** For Telegram's Back and Escape: the picture sheet, then the page. */
    layers: [...pictures.layers, { open: () => state.open, close: () => close() }],
  };
}
