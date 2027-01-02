// My profile, the Settings page: the person's picture, name and position, a large tile for each thing Rais keeps or does
// for them, with its state, and quiet rows under the tiles. The page a tile or row opens lies on top of this one, which
// stays underneath. It holds counts, states, the time of the next reminder and the person's own picture, stored and logged
// nowhere. The menu shows that picture from here.

import { art, el, icon } from './common.js?v=7b3fe16f990a';
import { arrival, movement } from './feedbackShared.js?v=84eb0643f0ab';
import { make as element } from './formSheet.js?v=8c4e6ea50aeb';
import { mount } from './markdown.js?v=aec4a23e30e5';
import { faceSrc, pictureSheet } from './pictureSheet.js?v=f04c7b3fb63f';
import { berlin } from './routines.js?v=bf5450b37948';

/** The large tiles as [name, label], line by line; a tile left alone on its line takes all of it. */
const TILES = [
  [['details', 'My details']],
  [['routines', 'Routines'], ['reminders', 'Reminders']],
  [['memory', 'Memory'], ['skills', 'Skills']],
];

/** The quiet rows under the tiles, card by card. */
const CARDS = [
  [['stickers', 'smile', 'Stickers from Rais'], ['feedback', 'flag', 'Feedback'], ['news', 'idea', 'What’s new']],
];

const AVATAR_KEY = /^[a-z0-9-]{1,32}$/;

const BERLIN_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' });
/** The number of the day an instant falls on in Berlin. */
const dayOf = (instant) => Date.parse(BERLIN_DATE.format(instant)) / 86_400_000;

/** What a tile says where there is nothing to count: a way in, in the words of a button. */
const invite = (words) => ({ words });

/**
 * The time of the next reminder where it comes today, its weekday within the week, else its date. With none to come,
 * an active one is past due and waits for its delivery.
 */
function nextOf(iso, active) {
  const due = berlin(iso);
  if (due === null) return active > 0 ? ['', 'Due now'] : invite('Add one');
  const away = dayOf(new Date(iso)) - dayOf(Date.now());
  // A phone whose clock runs ahead is already in the next day.
  if (away <= 0) return ['Next', due.time];
  return ['Next', away < 7 ? due.weekday : due.day];
}

/**
 * The tile Routines. The server counts the routines that are on, without the morning brief, which comes on by itself: one
 * that is off was switched off. `stored` says whether there are routines where nothing else tells.
 */
function routinesOf({ routines, brief, stored }) {
  const on = routines + (brief?.on === true ? 1 : 0);
  if (on > 0) return ['', String(on), 'on'];
  return brief !== undefined || stored === true ? ['', 'All off'] : invite('Set one up');
}

/**
 * What a tile says of itself, from the answer of the call `settings`, as [words before, the large part, words after] or an
 * invitation; one without an entry says nothing.
 */
const VALUES = {
  routines: routinesOf,
  reminders: ({ nextReminder, reminders }) => nextOf(nextReminder, reminders),
  skills: ({ skills }) => (skills > 0 ? ['', String(skills)] : invite('Add one')),
  memory: ({ notes }) => {
    if (!notes.enabled) return ['', 'Off'];
    return notes.count > 0 ? ['', String(notes.count), notes.count === 1 ? 'note' : 'notes'] : invite('Tell Rais something');
  },
};

/** The line under the name. The server puts the country after the position, whose words may name it already. */
const placeLine = (role) => {
  const [, words, country] = /^(.*), ([^,]+)$/.exec(role) ?? [];
  return words?.split(/[^\p{L}]+/u).includes(country) ? words : role;
};

/** The lines a tile's value takes, with nothing in them while it is not read. */
const room = (name) => [
  ...(name === 'reminders' ? [el('span', { class: 'stpre' })] : []),
  el('strong', null),
  ...(name === 'routines' || name === 'memory' ? [el('span', { class: 'stunit' })] : []),
];

/** The place kept for a tile or row: what it will hold, unseen, so that it takes the same room, under a bar. */
const waitTree = (cls, content) => el('span', { class: `${cls} stwait`, 'aria-hidden': 'true' }, ...content, el('span', { class: 'stbar' }));

const tileTree = ([name, label], waiting) => {
  const head = el('span', { class: 'stth' }, el('span', { class: 'stname' }, label), art(name));
  if (waiting) return waitTree(`sttile stt-${name}`, [head, el('span', { class: 'stval' }, ...room(name))]);
  // The tile without a state, My details, has an arch for its picture to stand in.
  const state = VALUES[name] === undefined ? el('span', { class: 'plarch', 'aria-hidden': 'true' }) : el('span', { class: 'stval' });
  return el('button', { class: `sttile stt-${name}`, type: 'button', 'data-action': 'st-open', 'data-id': name }, head, state);
};

const rowTree = ([name, glyph, label], waiting) => {
  const toggle = name === 'stickers';
  const content = [icon(glyph, 22, '2'), el('span', { class: 'stname' }, label), toggle ? el('span', { class: 'sw', 'aria-hidden': 'true' }) : icon('chevron', 16, '2')];
  if (waiting) return waitTree('strow', content);
  return el('button', { class: 'strow', type: 'button', ...(toggle ? { role: 'switch' } : {}), 'data-action': toggle ? 'st-switch' : 'st-open', 'data-id': name }, ...content);
};

/**
 * `api.routine('settings')` is the call; `behind` what the page slides over; `feedback()` whether feedback is on;
 * `plans()` what the server last said of this person planning routines, null while it has not; `go(name, row)` opens
 * the page of a tile or row. `person` is the name and initials of whoever opened the app, `initData` signs the read of their
 * photo, `learned()` runs when an answer or their picture arrived, `pictured(key, face, files)` when they changed it here,
 * and `tell(words)` says a line. `opened`, `moved` and `focusElse` are as for the other pages.
 */
export function settingsPage({ root, behind, api, reduced, feedback, plans, go, opened, moved, focusElse, failed, person, initData, webApp, tell, learned, pictured }) {
  const make = (tree) => mount(document, tree);
  const { slide } = movement({ behind, reduced });
  const page = make(el('section', { class: 'rtpage stpage', 'aria-labelledby': 'sttitle' }));
  page.hidden = true;
  // Holds the focus while it slides in.
  page.setAttribute('tabindex', '-1');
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
  /** What is drawn: tiles and rows are only built anew when others stand there, so that the pressed one stays the same node. */
  let shape = '';
  let opener = null;
  /** Whether the page has arrived. */
  let there = () => true;
  /** The tile or row whose page was opened. */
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
    // The line keeps its room also where there is no position: nothing below moves when the answer comes.
    const line = placeLine(me?.role ?? '');
    if (role.textContent !== line) role.textContent = line;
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

  /** The own picture, or the initials, in the circle of a sheet of pictures. */
  const preview = (node) => {
    const src = source('large') ?? source('thumb');
    node.replaceChildren(src === null ? person.initials : element('img', { src, alt: '' }));
  };

  const pictures = pictureSheet({
    root,
    initData,
    api,
    reduced,
    webApp,
    tell,
    preview,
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

  /** 'there', 'wait' while it is not known whether this person has it, or null. */
  const standing = (name) => {
    if (name === 'feedback') return feedback() ? 'there' : null;
    // There is a switch only where the server has stickers, which all but a bare one does.
    if (name === 'stickers') return typeof kept?.stickers === 'boolean' ? 'there' : kept === null && !state.failed ? 'wait' : null;
    if (name !== 'routines') return 'there';
    if (kept !== null) return kept[name] === undefined ? null : 'there';
    if (state.failed) return plans() === true ? 'there' : null;
    return plans() === false ? null : 'wait';
  };

  const gridTree = () => {
    let waits = false;
    const blocks = (lines, cls, tree) =>
      lines.flatMap((line) => {
        const shown = line.map((entry) => [entry, standing(entry[0])]).filter(([, as]) => as !== null);
        waits ||= shown.some(([, as]) => as === 'wait');
        return shown.length === 0 ? [] : [el('div', { class: cls }, ...shown.map(([entry, as]) => tree(entry, as === 'wait')))];
      });
    const trees = [...blocks(TILES, 'stpair', tileTree), ...blocks(CARDS, 'stcard', rowTree)];
    return el('div', { class: waits ? 'stgrid mloading' : 'stgrid', ...(waits ? { 'aria-busy': 'true' } : {}) }, ...trees);
  };

  /** A value or an invitation as it stands in a tile. */
  const said = (value) => {
    if (!Array.isArray(value)) return [make(el('span', { class: 'stinvite' }, icon('plus', 14, '2.6'), el('span', null, value.words)))];
    const [before, large, after] = value;
    return [
      ...(before ? [make(el('span', { class: 'stpre' }, before)), ' '] : []),
      make(el('strong', large.includes(' ') ? { class: 'stwords' } : null, large)),
      ...(after ? [' ', make(el('span', null, after))] : []),
    ];
  };

  const draw = () => {
    if (!state.open) return;
    const next = JSON.stringify([...TILES, ...CARDS].flat().map(([name]) => standing(name)));
    if (next !== shape) {
      shape = next;
      const held = body.contains(document.activeElement) ? document.activeElement.dataset.id : null;
      const scrolled = body.scrollTop;
      // The head stays the same node, so that the picture on it is not drawn again.
      for (const node of [...body.children]) if (node !== top) node.remove();
      body.append(make(gridTree()));
      body.scrollTop = scrolled;
      if (held !== null) (rowOf(held) ?? title).focus({ preventScroll: true });
    }
    for (const node of body.querySelectorAll('[data-action="st-open"]')) {
      const id = node.dataset.id;
      const value = kept === null || VALUES[id] === undefined ? undefined : VALUES[id](kept);
      node.querySelector('.stval')?.replaceChildren(...(value === undefined ? waitingValue(id) : said(value)));
      // An invitation is named as one: "Reminders, add one".
      if (value === undefined || Array.isArray(value)) node.removeAttribute('aria-label');
      else node.setAttribute('aria-label', `${node.querySelector('.stname').textContent}, ${value.words[0].toLowerCase()}${value.words.slice(1)}`);
    }
    body.querySelector('[data-action="st-switch"]')?.setAttribute('aria-checked', String(kept?.stickers === true));
    drawTop();
  };

  /** The room of a value that is not read. */
  const waitingValue = (name) => (VALUES[name] === undefined ? [] : room(name).map(make));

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
    pending = api.routine('settings', {}).then(async (reply) => {
      const good = reply.status === 200 && typeof reply.body?.reminders === 'number';
      // With none on and no brief to tell, only the list of routines says whether some are switched off.
      const list = good && reply.body.routines === 0 && reply.body.brief === undefined && turn === reads ? await api.routine('routines', {}) : null;
      if (turn !== reads) return;
      pending = null;
      if (good) {
        kept = list === null ? reply.body : { ...reply.body, stored: list.body?.routines?.length > 0 };
        // Read ahead, so that the menu has it when it opens.
        if (Number.isInteger(kept.me?.face?.photo)) void readPhoto('thumb', kept.me);
      } else state.failed = true;
      draw();
      learned();
    });
    return pending;
  };

  /** Reads what has no answer yet, so that the first opening does not show tiles that go away. */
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
    const run = slide(page, true);
    moved();
    there = arrival(page, run, title);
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
    else if (!there()) return;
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
    /** For what a tile or row says that arrives from elsewhere. */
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
    /** Back to the tile or row whose page was open. */
    refocus: () => (rowOf(pressed) ?? title).focus({ preventScroll: true }),
    /** Whether the server said that the People page stands for this person. */
    hasPeople: () => kept?.people === true,
    /** Puts the own picture into a circle of the menu. */
    fill,
    /** For My details: the own key and face where the picture may be changed, else null, and its address. */
    me: () => kept?.me ?? null,
    src: () => source('large') ?? source('thumb'),
    preview,
    /** The picture was changed on another page. */
    pictured: repicture,
    /** The controls Tab goes round while the picture sheet is open. */
    stops: pictures.stops,
    /** For Telegram's Back and Escape: the picture sheet, then the page. */
    layers: [...pictures.layers, { open: () => state.open, close: () => close() }],
  };
}
