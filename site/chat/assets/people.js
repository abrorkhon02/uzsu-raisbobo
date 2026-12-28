// The People page, opened from Settings: everybody with a confirmed position by branch and team, a search over all of
// UzSU, and one person on top of the list. A name and a title are somebody's writing: they reach the page as text only.
// The last answer and the pictures read are held while the page is open and stored nowhere.

import { el, icon } from './common.js?v=2f7bc57fc039';
import { movement } from './feedbackShared.js?v=c2370396022e';
import { glyph, make } from './formSheet.js?v=1ad84c877807';
import { mount } from './markdown.js?v=bd8a839c7102';
import { faceSrc, pictureSheet } from './pictureSheet.js?v=196a1287a291';
import { initials } from './taskParts.js?v=b5ba5ef28c1a';

/** The branches in the order the page names them. */
const COUNTRIES = [['Global', 'Global'], ['DE', 'Germany'], ['UK', 'UK']];
const COUNTRY_NAMES = Object.fromEntries(COUNTRIES);
const TEAM_NAMES = { operations: 'Operations', infocom: 'InfoCom', 'finance-coop': 'Finance', it: 'IT', strategy: 'Strategy' };
const RANKS = ['leadership', 'executive', 'officer', 'member'];
/** How many thumbnails one call reads. */
const FACE_BATCH = 50;
const AVATAR_KEY = /^[a-z0-9-]{1,32}$/;
const USERNAME = /^[A-Za-z0-9_]{4,32}$/;

/** A name as the search compares it: without case, accents and any kind of apostrophe. */
const folded = (text) =>
  text
    .normalize('NFD')
    .replace(/[\p{M}'`\u00b4\u2018\u2019\u02b9\u02bb\u02bc\u2032]/gu, '')
    .toLowerCase();

const sinceOf = (day) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', year: 'numeric' }).format(new Date(`${day}T00:00:00Z`));

/** The role line under a team's heading, which names the team already. */
const inTeam = ({ team, rank, title }) => (title === `${TEAM_NAMES[team]} ${rank}` ? `${rank[0].toUpperCase()}${rank.slice(1)}` : title);

/** The people with a place in this team of a branch, or with null in its leadership, in the order of the answer. */
const placed = ({ people }, country, team) =>
  people.flatMap((person) => {
    const place = person.places.find((each) => each.country === country && each.team === team);
    return place === undefined ? [] : [{ person, place }];
  });

/** A branch: its leadership, then each of its teams. */
function branchSections(data, country) {
  const vacant = (team) => data.vacancies.some((each) => each.country === country && each.team === team);
  const leaders = placed(data, country, null);
  const leadership = {
    head: 'Leadership',
    count: leaders.length,
    rows: [...(vacant(null) ? [{ line: '' }] : []), ...leaders.map(({ person, place }) => ({ person, line: place.title }))],
  };
  const teams = data.teams
    .filter((each) => each.country === country)
    .map(({ team }) => {
      const members = placed(data, country, team).sort((a, b) => RANKS.indexOf(a.place.rank) - RANKS.indexOf(b.place.rank) || a.person.name.localeCompare(b.person.name, 'en'));
      return {
        head: TEAM_NAMES[team],
        count: members.length,
        rows: [...(vacant(team) ? [{ line: 'Executive' }] : []), ...members.map(({ person, place }) => ({ person, line: inTeam(place) }))],
      };
    });
  return [leadership, ...teams].filter((section) => section.rows.length > 0);
}

/** The whole of UzSU: each branch with its people, each once. */
const allSections = ({ people }) =>
  COUNTRIES.map(([country, head]) => {
    const rows = people.flatMap((person) => {
      const place = person.places.find((each) => each.country === country);
      return place === undefined ? [] : [{ person, line: place.title }];
    });
    return { head, count: rows.length, rows };
  });

const found = ({ people }, words) =>
  people
    .filter((person) => {
      const name = folded(person.name);
      return words.every((word) => name.includes(word));
    })
    .map((person) => ({ person, line: `${person.places[0].title} · ${COUNTRY_NAMES[person.places[0].country]}` }));

/** One person, or the empty place of a row without one. */
const rowTree = ({ person, line }, me) => {
  const text = (name) => el('span', { class: 'tktext' }, el('span', { class: 'tkname' }, name), ...(line === '' ? [] : [el('span', { class: 'tkline' }, line)]));
  if (person === undefined)
    return el('div', { class: 'tkit' }, el('div', { class: 'tkrow ppvacant' }, el('span', { class: 'ppface ppempty', 'aria-hidden': 'true' }, icon('plus', 16)), text('Vacant')));
  const mine = person.key === me;
  return el(
    'div',
    { class: 'tkit' },
    el(
      'button',
      { class: mine ? 'tkrow ppmine' : 'tkrow', type: 'button', 'data-action': 'pp-open', 'data-id': person.key },
      el('span', { class: 'ppface', 'aria-hidden': 'true', 'data-id': person.key }),
      text(person.name),
      ...(mine ? [el('span', { class: 'tkpill ppyou' }, 'You')] : []),
      el('span', { class: 'ppgo', 'aria-hidden': 'true' }, icon('chevron', 16, '2')),
    ),
  );
};

const groupTree = (rows, me) => el('div', { class: 'tkgroup' }, ...rows.map((row) => rowTree(row, me)));

const sectionTrees = ({ head, count, rows }, me) => [
  el('h2', { class: 'tkhead' }, head, ...(count === 0 ? [] : [el('span', null, String(count))])),
  rows.length === 0 ? el('p', { class: 'tkgroup ppnobody' }, 'Nobody yet') : groupTree(rows, me),
];

const factTree = ([label, value]) => el('div', { class: 'strow' }, el('span', null, label), el('b', null, value));

/** One card a place; the first one's role stands under the name already. */
const factsTree = ({ country, team, title, since }, at) =>
  el(
    'div',
    { class: 'stcard ppfacts' },
    ...[
      ...(at === 0 ? [] : [['Role', title]]),
      ...(team === null ? [] : [['Team', TEAM_NAMES[team]]]),
      ['Country', COUNTRY_NAMES[country]],
      ...(since === null ? [] : [['Since', sinceOf(since)]]),
    ].map(factTree),
  );

const failure = () => el('div', { class: 'mcenter', role: 'alert' }, el('p', null, 'Couldn’t load'), el('button', { class: 'mb sec', type: 'button', 'data-action': 'pp-retry' }, 'Try again'));
/** Said over an answer that stays on screen. */
const staleLine = (action) => el('div', { class: 'ppstale', role: 'alert' }, el('p', null, 'Couldn’t load'), el('button', { class: 'mb sec', type: 'button', 'data-action': action }, 'Try again'));
const loading = () => el('div', { class: 'mloading rlist', 'aria-busy': 'true', 'aria-label': 'Loading' }, ...[0, 1, 2].map(() => el('span', { class: 'msk' })));

/**
 * `api.routine` posts the calls and `initData` signs the read of a photo; `viewer` is the picture viewer of the chat,
 * `behind` what the page slides over and `home()` its name. The rest is as for the other pages.
 */
export function peoplePage({ root, behind, home, initData, api, viewer, reduced, webApp, opened, moved, focusElse }) {
  const html = (tree) => mount(document, tree);
  const { slide } = movement({ behind, reduced });

  const backButton = (words) => html(el('button', { class: 'mback', type: 'button', 'data-action': 'pp-back' }, icon('back'), el('span', null, words)));

  const list = make('section', { class: 'rtpage tkpage ppage', 'aria-labelledby': 'pptitle' });
  list.hidden = true;
  const back = backButton('Settings');
  // The head's end is free for Invite and for the switch between list and map.
  const head = make('header', { class: 'mhead' }, back, make('div', { class: 'ppend' }));
  const title = make('h1', { class: 'tktitle', id: 'pptitle', tabindex: '-1' }, 'People');
  const chips = html(
    el(
      'div',
      { class: 'tkchips', role: 'group', 'aria-label': 'Branch' },
      ...[['all', 'UzSU'], ...COUNTRIES].map(([id, name]) => el('button', { class: 'tkopt', type: 'button', 'data-action': 'pp-branch', 'data-id': id, 'aria-pressed': 'false' }, name)),
    ),
  );
  const field = make('input', { type: 'search', placeholder: 'Search', 'aria-label': 'Search people', autocomplete: 'off', enterkeyhint: 'search' });
  const wipe = make('button', { class: 'sx', type: 'button', 'data-action': 'pp-clear', 'aria-label': 'Clear search' }, glyph('close', 14, '2.5'));
  const search = make('label', { class: 'search' }, glyph('search', 20), field, wipe);
  const slot = make('div', {});
  const listBody = make('div', { class: 'mbody' }, title, chips, search, slot);
  list.append(head, listBody);

  const page = make('section', { class: 'rtpage ppage ppperson', 'aria-label': 'Person' });
  page.hidden = true;
  const personBack = backButton('People');
  const sheet = make('div', {});
  const personBody = make('div', { class: 'mbody' }, sheet);
  const foot = make('div', { class: 'ppfoot' });
  foot.hidden = true;
  page.append(make('header', { class: 'mhead' }, personBack), personBody, foot);

  const personMotion = movement({ behind: [list], reduced });

  let listOpen = false;
  /** The key of the person on top of the list. */
  let current = null;
  /** The last answer of `people`; it stays when a later read fails. */
  let data = null;
  let failed = false;
  /** The server no longer shows the list to this person. */
  let gone = false;
  /** The chosen branch, or `all`; null until an answer says where the reader stands. */
  let branch = null;
  let shape = '';
  let reads = 0;
  /** What the server said of the open person's username: null while asked, then 'ok' or 'failed'. */
  let asked = null;
  let username = null;
  /** The pictures read, as addresses the page holds, by kind, person and version. */
  const urls = new Map();
  /** The thumbnails being read. */
  const asking = new Set();
  /** The addresses that drew nothing. */
  const broken = new Set();
  /** Counts the times everything was forgotten, so that a read from before adds nothing. */
  let forgotten = 0;

  const personOf = (key) => data?.people.find((person) => person.key === key);
  const keyOf = (kind, { key, face }) => `${kind}:${key}:${face.photo}`;
  const hasPhoto = (person) => Number.isInteger(person.face?.photo);

  /** The avatar of a person, else the picture of `kind` if it was read. */
  const sourceOf = (person, kind) => {
    if (typeof person.face?.avatar === 'string') return AVATAR_KEY.test(person.face.avatar) ? faceSrc(person.face.avatar) : null;
    return hasPhoto(person) ? (urls.get(keyOf(kind, person)) ?? null) : null;
  };

  /** Puts a picture into the circle, or the initials when there is none or it fails. */
  const fill = (node, person, kind = 'thumb', failing = () => {}) => {
    const src = sourceOf(person, kind);
    if (src === null || broken.has(src)) return void node.replaceChildren(initials(person.name));
    if (node.firstElementChild?.getAttribute('src') === src) return;
    const image = make('img', { src, alt: '' });
    image.addEventListener('error', () => {
      broken.add(src);
      node.replaceChildren(initials(person.name));
      failing();
    });
    node.replaceChildren(image);
  };

  const fillList = () => {
    for (const node of slot.querySelectorAll('.ppface')) {
      const person = personOf(node.dataset.id);
      if (person !== undefined) fill(node, person);
    }
  };

  const readFaces = async () => {
    const turn = forgotten;
    const wanted = data.people.filter((person) => hasPhoto(person) && !urls.has(keyOf('thumb', person)) && !asking.has(keyOf('thumb', person)));
    for (const person of wanted) asking.add(keyOf('thumb', person));
    for (let at = 0; at < wanted.length; at += FACE_BATCH) {
      const batch = wanted.slice(at, at + FACE_BATCH);
      const reply = await api.routine('people_faces', { people: batch.map(({ key }) => key) });
      for (const person of batch) asking.delete(keyOf('thumb', person));
      if (turn !== forgotten || reply.status !== 200 || !Array.isArray(reply.body?.faces)) continue;
      for (const { person: key, type, data: bytes } of reply.body.faces) {
        const person = batch.find((each) => each.key === key);
        if (person === undefined) continue;
        urls.set(keyOf('thumb', person), URL.createObjectURL(new globalThis.Blob([Uint8Array.from(globalThis.atob(bytes), (char) => char.charCodeAt(0))], { type })));
      }
      fillList();
    }
  };

  /** Lets go of the pictures whose version the answer no longer names. */
  const release = () => {
    const kept = new Set((data?.people ?? []).filter(hasPhoto).flatMap((person) => [keyOf('thumb', person), keyOf('photo', person)]));
    for (const [key, url] of urls) {
      if (kept.has(key)) continue;
      URL.revokeObjectURL(url);
      urls.delete(key);
    }
  };

  const draw = () => {
    if (!listOpen) return;
    const words = folded(field.value).split(/\s+/).filter((word) => word !== '');
    const searching = words.length > 0;
    const bare = gone || (data === null && failed);
    chips.hidden = bare;
    search.hidden = bare;
    wipe.hidden = field.value === '';
    // A search looks through all of UzSU, and the chips say so.
    const pressedChip = searching ? 'all' : branch;
    for (const chip of chips.querySelectorAll('.tkopt')) chip.setAttribute('aria-pressed', String(chip.dataset.id === pressedChip));
    const next = JSON.stringify([data, failed, gone, branch, words]);
    if (next === shape) return;
    shape = next;
    const held = slot.contains(document.activeElement) ? document.activeElement.dataset.id : null;
    const top = listBody.scrollTop;
    let trees;
    if (gone) trees = [el('div', { class: 'rempty' }, el('p', null, 'Not available'))];
    else if (data === null) trees = [failed ? failure() : loading()];
    else {
      const results = searching ? found(data, words) : null;
      trees = [
        ...(failed ? [staleLine('pp-retry')] : []),
        ...(results === null
          ? (branch === 'all' ? allSections(data) : branchSections(data, branch)).flatMap((section) => sectionTrees(section, data.me))
          : results.length === 0
            ? [el('div', { class: 'rempty' }, el('p', null, 'Nobody found'), el('button', { class: 'mb sec', type: 'button', 'data-action': 'pp-clear' }, 'Clear search'))]
            : [el('div', { class: 'ppfound' }, groupTree(results, data.me))]),
      ];
    }
    slot.replaceChildren(...trees.map(html));
    fillList();
    listBody.scrollTop = top;
    if (held !== null) (rowOf(held) ?? title).focus({ preventScroll: true });
  };

  const rowOf = (key) => [...slot.querySelectorAll('[data-action="pp-open"]')].find((node) => node.dataset.id === key);

  /** Draws a part of the person anew; a control of it that had the focus keeps it. */
  const redrawing = (within, draw) => {
    const held = within.contains(document.activeElement) ? document.activeElement.dataset.action : undefined;
    draw();
    if (held !== undefined) within.querySelector(`[data-action="${held}"]`)?.focus({ preventScroll: true });
  };

  const drawFoot = () => {
    const person = personOf(current);
    const trees = [];
    if (person !== undefined && current !== data.me) {
      if (asked === 'failed') trees.push(staleLine('pp-again'));
      else if (username !== null) trees.push(el('button', { class: 'primary', type: 'button', 'data-action': 'pp-message' }, icon('chat', 20, '2'), 'Message'));
    } else if (person !== undefined) trees.push(el('button', { class: 'primary', type: 'button', 'data-action': 'pp-picture' }, 'Change picture'));
    redrawing(foot, () => foot.replaceChildren(...trees.map(html)));
    foot.hidden = trees.length === 0;
  };

  const drawPerson = () => {
    const person = personOf(current);
    if (person === undefined) return;
    const face = make('span', { class: current === data.me ? 'ppface ppbig ppmine' : 'ppface ppbig', 'aria-hidden': 'true' });
    let picture = face;
    if (hasPhoto(person)) {
      picture = make('button', { class: 'ppzoom', type: 'button', 'data-action': 'pp-photo', 'aria-label': 'Open photo' }, face);
      const src = sourceOf(person, 'photo');
      picture.disabled = src === null || broken.has(src);
    }
    fill(face, person, 'photo', () => (picture.disabled = true));
    const removable = current !== data.me && person.mayRemove === true && person.face !== null;
    redrawing(sheet, () =>
      sheet.replaceChildren(
        make('div', { class: 'ppprofile' }, picture, html(el('h1', { class: 'ppname' }, person.name)), html(el('p', null, person.places[0].title))),
        ...person.places.map((place, at) => html(factsTree(place, at))),
        ...(removable ? [html(el('button', { class: 'mb del ppremove', type: 'button', 'data-action': 'pp-remove' }, 'Remove picture'))] : []),
      ),
    );
    drawFoot();
  };

  const readPhoto = async (key) => {
    const person = personOf(key);
    if (person === undefined || !hasPhoto(person) || urls.has(keyOf('photo', person))) return;
    const turn = forgotten;
    let blob;
    try {
      const response = await fetch('/api/chat/people_photo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ initData, person: key }) });
      if (response.status !== 200) return;
      blob = await response.blob();
    } catch {
      return;
    }
    if (turn !== forgotten || urls.has(keyOf('photo', person))) return;
    urls.set(keyOf('photo', person), URL.createObjectURL(blob));
    if (current === key) drawPerson();
  };

  /** The username is read each time, since a released one can come to belong to somebody else. */
  const readUsername = async () => {
    const key = current;
    asked = null;
    username = null;
    drawFoot();
    if (key === data.me) return;
    const reply = await api.routine('people_person', { person: key });
    if (current !== key) return;
    // No longer listed, or the reader no longer may look: the list says which.
    if (reply.status === 403) {
      closeOne();
      return void read();
    }
    const ok = reply.status === 200 && reply.body !== null;
    asked = ok ? 'ok' : 'failed';
    username = ok && USERNAME.test(reply.body.username ?? '') ? reply.body.username : null;
    drawFoot();
  };

  const read = async () => {
    reads += 1;
    const turn = reads;
    const reply = await api.routine('people', {});
    if (turn !== reads) return;
    if (reply.status === 200 && Array.isArray(reply.body?.people) && Array.isArray(reply.body.teams) && Array.isArray(reply.body.vacancies)) {
      data = reply.body;
      failed = false;
      gone = false;
      branch ??= personOf(data.me)?.places[0].country ?? 'all';
      release();
      if (current !== null && personOf(current) === undefined) closeOne();
      draw();
      // A person opened over the answer before this one is told anew.
      if (current !== null) {
        drawPerson();
        void readPhoto(current);
      }
      void readFaces();
      return;
    }
    if (reply.status === 403) {
      // Nothing of it stays on screen or in memory.
      if (current !== null) closeOne();
      data = null;
      gone = true;
      forgotten += 1;
      release();
      sheet.replaceChildren();
      foot.replaceChildren();
    } else failed = true;
    draw();
  };

  const open = () => {
    if (listOpen) return;
    opened();
    // Added at the first opening: until then the page holds nothing of it, for anybody without the row.
    if (!list.isConnected) root.append(list, page);
    listOpen = true;
    failed = false;
    gone = false;
    shape = '';
    field.value = '';
    broken.clear();
    back.querySelector('span').textContent = home();
    draw();
    listBody.scrollTop = 0;
    slide(list, true);
    moved();
    title.focus({ preventScroll: true });
    void read();
  };

  /** What the server stored for somebody: it shows at once wherever they stand, and the list is read again. */
  const pictured = (key, face, files) => {
    const person = personOf(key);
    if (person !== undefined) {
      person.face = face;
      if (files !== undefined) {
        urls.set(keyOf('photo', person), URL.createObjectURL(files.photo));
        urls.set(keyOf('thumb', person), URL.createObjectURL(files.thumb));
      }
      release();
      draw();
      if (current === key) drawPerson();
      // The button that asked for a removal is gone with the picture.
      if (current === key && document.activeElement === document.body) personBack.focus({ preventScroll: true });
    }
    // An answer still on its way may be from before.
    if (listOpen) void read();
  };

  const pictures = pictureSheet({
    root,
    initData,
    api,
    reduced,
    webApp,
    preview: (node) => {
      const person = personOf(data?.me);
      if (person !== undefined) fill(node, person, sourceOf(person, 'photo') === null ? 'thumb' : 'photo');
    },
    saved: pictured,
    moved: () => {
      page.inert = current === null || pictures.isOpen();
      moved();
    },
  });

  const openOne = (key) => {
    current = key;
    drawPerson();
    personBody.scrollTop = 0;
    personMotion.slide(page, true);
    list.inert = true;
    moved();
    personBack.focus({ preventScroll: true });
    void readPhoto(key);
    void readUsername();
  };

  const leaveOne = () => {
    pictures.close();
    personMotion.slide(page, false);
    current = null;
  };

  const closeOne = () => {
    if (current === null) return;
    const key = current;
    leaveOne();
    list.inert = false;
    moved();
    (rowOf(key) ?? title).focus({ preventScroll: true });
  };

  const close = ({ refocus = true } = {}) => {
    if (!listOpen) return true;
    // Left from the person, their page slides away and the list under it goes at once.
    if (current !== null) {
      leaveOne();
      Object.assign(list, { hidden: true, inert: true });
    } else slide(list, false);
    listOpen = false;
    moved();
    if (refocus) focusElse();
    return true;
  };

  const choose = (id) => {
    branch = id;
    field.value = '';
    draw();
    listBody.scrollTop = 0;
  };

  const message = () => {
    const url = `https://t.me/${username}`;
    if (typeof webApp?.openTelegramLink === 'function') webApp.openTelegramLink(url);
    else window.open(url, '_blank', 'noopener,noreferrer');
  };

  const pressed = (event) => {
    event.stopPropagation();
    const target = event.target.closest('[data-action]');
    const action = target?.dataset.action;
    if (action === 'pp-back') {
      if (current !== null) closeOne();
      else close();
    } else if (action === 'pp-open') openOne(target.dataset.id);
    else if (action === 'pp-branch') choose(target.dataset.id);
    else if (action === 'pp-clear') {
      // Its own default would hand the press on to the label.
      event.preventDefault();
      field.value = '';
      draw();
      field.focus({ preventScroll: true });
    } else if (action === 'pp-retry') {
      failed = false;
      draw();
      void read();
    } else if (action === 'pp-again') void readUsername();
    else if (action === 'pp-message') message();
    else if (action === 'pp-picture') pictures.open(personOf(current), () => foot.querySelector('[data-action="pp-picture"]'));
    else if (action === 'pp-remove') pictures.askRemove(personOf(current), () => sheet.querySelector('[data-action="pp-remove"]') ?? personBack);
    else if (action === 'pp-photo') {
      const person = personOf(current);
      viewer.open([{ src: sourceOf(person, 'photo'), name: person.name }], 0, () => target);
    }
  };
  list.addEventListener('click', pressed);
  page.addEventListener('click', pressed);
  field.addEventListener('input', (event) => {
    // The side menu takes every field's words for its own list.
    event.stopPropagation();
    draw();
    listBody.scrollTop = 0;
  });
  for (const node of [listBody, personBody]) node.addEventListener('scroll', () => node.parentElement.classList.toggle('scrolled', node.scrollTop > 0));

  return {
    open,
    close,
    isOpen: () => listOpen,
    /** The controls Tab goes round while a sheet of a picture is open. */
    stops: () => pictures.stops(),
    /** For Telegram's Back and Escape: what lies over the person, the person, then the list. */
    layers: [
      ...pictures.layers,
      { open: () => current !== null, close: closeOne },
      { open: () => listOpen, close: () => close() },
    ],
  };
}
