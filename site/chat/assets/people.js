// The People page, opened from the menu. It starts at UzSU with a tile for each branch and a search over all of them;
// a branch, a team, the leadership and one person are each a page over the one before, and the way back is one step.
// Whoever may invite finds Invite at the head and at a vacant place. peopleData.js reads the answer, peopleTiles.js
// draws it and peopleMap.js draws a branch as a map, whichever was chosen last. The last answer and the pictures read
// are held while the page is open and stored nowhere.

import { reloadButton, reloading } from './common.js?v=d2b1d9a14eb6';
import { arrival, movement } from './feedbackShared.js?v=7d29c4f79653';
import { LEADERSHIP, LEADERSHIP_TITLES, OTHER } from './formRules.js?v=e3201741fad0';
import { glyph, make } from './formSheet.js?v=7e57fb6cb4a6';
import { invitePage } from './invitePage.js?v=6d14286c9664';
import { inviteSheet } from './inviteSheet.js?v=f10e66549fc3';
import { mount } from './markdown.js?v=f8b54a388319';
import { COUNTRY_NAMES, countryCount, folded, mayInviteAnywhere, slotName, totalCount } from './peopleData.js?v=29630077e7cd';
import { landmark, mapView, WIDE_MAP } from './peopleMap.js?v=f7eb3f460f51';
import { countryNodes, personNodes, startNodes, startSkeleton, teamNodes, titleRow } from './peopleTiles.js?v=363471e9068d';
import { faceSrc, pictureSheet } from './pictureSheet.js?v=2f8a938d55fc';
import { initials } from './taskParts.js?v=5cd4b6c25f2c';

/** How many thumbnails one call reads. */
const FACE_BATCH = 50;
/** The tiles and the map change places: the one fades out, the other in. */
const OUT_MS = 100;
const IN_MS = 200;
const AVATAR_KEY = /^[a-z0-9-]{1,32}$/;
const USERNAME = /^[A-Za-z0-9_]{4,32}$/;
const KINDS = ['start', 'country', 'team', 'person'];
/** Set where a branch was last shown as a map: the one thing of this page kept on the device, and about no one. */
const VIEW_KEY = 'pp-view';
const keptMap = () => {
  try {
    return globalThis.localStorage?.getItem(VIEW_KEY) === 'map';
  } catch {
    return false;
  }
};
const keepMap = (map) => {
  try {
    if (map) globalThis.localStorage?.setItem(VIEW_KEY, 'map');
    else globalThis.localStorage?.removeItem(VIEW_KEY);
  } catch {
    // A webview that refuses storage forgets the choice with the page.
  }
};
const wideNow = () => globalThis.matchMedia?.(WIDE_MAP).matches === true;

/** What tells one control of a page from every other. */
const controlKey = ({ dataset: { action, id, n } }) => ({ action, id, n });

/**
 * `api.routine` posts the calls and `initData` signs the read of a photo; `viewer` is the picture viewer of the chat,
 * `behind` what the page slides over, `toast` says a line. `leaving` is the sheet of somebody who leaves, null where there
 * is none; `ownPictured(key, face, files)` hears of a picture changed here, which may be the reader's own. The rest is as for the other pages.
 */
export function peoplePage({ root, behind, initData, api, viewer, reduced, webApp, toast, opened, moved, focusElse, leaving = null, ownPictured }) {
  /** The page sheets by depth, the start first: each is made once and used again. */
  const sheetsAt = [];
  /** What is open, the start first, as `{ kind, country, slot, key, from }`. */
  let stack = [];
  /** Whether a branch is shown as the map and not as tiles. */
  let asMap = keptMap();

  let listOpen = false;
  /** The last answer of `people`; it stays when a later read fails. */
  let data = null;
  let failed = false;
  /** The server no longer shows the list to this person. */
  let gone = false;
  let reads = 0;
  /** The pictures read, as addresses the page holds, by kind, person and version. */
  const urls = new Map();
  /** The pictures being read. */
  const asking = new Set();
  /** The addresses that drew nothing. */
  const broken = new Set();
  /** Counts the times everything was forgotten, so that a read from before adds nothing. */
  let forgotten = 0;
  /** What the invite page slides over: whatever is on top when it opens. */
  const beneath = [];

  const personOf = (key) => data?.people.find((person) => person.key === key);
  const keyOf = (kind, { key, face }) => `${kind}:${key}:${face.photo}`;
  const hasPhoto = (person) => Number.isInteger(person.face?.photo);

  /** The avatar of a person, else the picture of `kind` if it was read. */
  const sourceOf = (person, kind) => {
    if (typeof person.face?.avatar === 'string') return AVATAR_KEY.test(person.face.avatar) ? faceSrc(person.face.avatar) : null;
    return hasPhoto(person) ? (urls.get(keyOf(kind, person)) ?? null) : null;
  };

  /**
   * Puts a picture into the circle, or the initials when there is none or it fails. A large one shows the thumbnail
   * until the photo is read.
   */
  const fill = (node, person, kind = 'thumb', failing = () => {}) => {
    const src = sourceOf(person, kind) ?? (kind === 'photo' ? sourceOf(person, 'thumb') : null);
    if (src === null || broken.has(src)) return void node.replaceChildren(initials(person.name));
    if (node.firstElementChild?.getAttribute('src') === src) return;
    const image = make('img', { src, alt: '', loading: 'lazy', decoding: 'async' });
    image.addEventListener('error', () => {
      broken.add(src);
      node.replaceChildren(initials(person.name));
      failing();
    });
    node.replaceChildren(image);
  };

  /** A photo opens larger once it is read. */
  const zoomable = (within) => {
    for (const zoom of within.querySelectorAll('.ppzoom')) {
      const person = personOf(zoom.querySelector('[data-face]').dataset.face);
      const src = person === undefined ? null : sourceOf(person, 'photo');
      zoom.disabled = src === null || broken.has(src);
    }
  };

  /** Puts the pictures read into the circles of a page. */
  const fillFaces = (within) => {
    for (const node of within.querySelectorAll('[data-face]')) {
      const person = personOf(node.dataset.face);
      if (person !== undefined) fill(node, person, node.hasAttribute('data-large') ? 'photo' : 'thumb', () => zoomable(within));
    }
    zoomable(within);
  };
  const fillAll = () => {
    for (const { node } of sheetsAt) fillFaces(node);
  };

  const readPhoto = async (key) => {
    const person = personOf(key);
    if (person === undefined || !hasPhoto(person)) return;
    const version = keyOf('photo', person);
    if (urls.has(version) || asking.has(version)) return;
    const turn = forgotten;
    asking.add(version);
    let blob = null;
    try {
      const response = await fetch('/api/chat/people_photo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ initData, person: key }) });
      if (response.status === 200) blob = await response.blob();
    } catch {
      // Without the photo the thumbnail or the initials stand.
    }
    asking.delete(version);
    if (blob === null || turn !== forgotten || urls.has(version)) return;
    urls.set(version, URL.createObjectURL(blob));
    fillAll();
  };

  /** Asks for the large photos a page shows. */
  const readLarge = (within) => {
    for (const node of within.querySelectorAll('[data-large]')) void readPhoto(node.dataset.face);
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
      fillAll();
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

  const topSheet = () => sheetsAt[stack.length - 1];
  const controlOf = (sheet, wanted) =>
    [...sheet.node.querySelectorAll('[data-action]')].find((node) => node.dataset.action === wanted.action && node.dataset.id === wanted.id && node.dataset.n === wanted.n) ?? null;
  /** Where the focus goes when the control it was on is gone. */
  const restingPlace = () => (stack.length === 1 ? title : topSheet().back);
  const refocus = (wanted) => ((wanted === null ? null : controlOf(topSheet(), wanted)) ?? restingPlace()).focus({ preventScroll: true });

  const nameOf = (view) => {
    if (view.kind === 'start') return 'UzSU';
    if (view.kind === 'country') return COUNTRY_NAMES[view.country];
    if (view.kind === 'team') return slotName(view.slot);
    return personOf(view.key)?.name ?? 'Back';
  };

  /** Draws a part anew; a control of it that had the focus keeps it. */
  const redrawing = (within, draw) => {
    const held = within.contains(document.activeElement) ? controlKey(document.activeElement) : null;
    draw();
    if (held !== null) [...within.querySelectorAll('[data-action]')].find((node) => node.dataset.action === held.action && node.dataset.id === held.id)?.focus({ preventScroll: true });
  };

  const reloadTree = (action) => mount(document, reloadButton({ 'data-action': action }));
  const failure = () => make('div', { class: 'mcenter', role: 'alert' }, make('p', {}, 'Couldn’t load'), reloadTree('pp-retry'));
  /** Said over an answer that stays on screen. */
  const staleLine = (action) => make('div', { class: 'ppstale', role: 'alert' }, make('p', {}, 'Couldn’t load'), reloadTree(action));

  const showFoot = (sheet, trees) => {
    redrawing(sheet.foot, () => sheet.foot.replaceChildren(...trees));
    sheet.foot.hidden = trees.length === 0;
  };

  /** The one action of a person's page: Message, or the reader's own picture. */
  const drawFoot = (view) => {
    const depth = stack.indexOf(view);
    if (depth < 0) return;
    const trees = [];
    if (personOf(view.key) !== undefined) {
      if (view.key === data.me) trees.push(make('button', { class: 'primary', type: 'button', 'data-action': 'pp-picture' }, 'Change picture'));
      else if (view.asked === 'failed') trees.push(staleLine('pp-again'));
      else if (view.username !== null) trees.push(make('button', { class: 'primary', type: 'button', 'data-action': 'pp-message' }, glyph('chat', 20), 'Message'));
    }
    showFoot(sheetsAt[depth], trees);
  };

  const typed = () => folded(field.value).split(/\s+/).filter((word) => word !== '');
  const clearSearch = () => {
    field.value = '';
    draw();
    field.focus({ preventScroll: true });
  };

  /** The name and number of a page in the head, which a wide window shows in place of the title under it. */
  const headTitle = (sheet, name, count, before = []) => sheet.top.replaceChildren(...before, name, ...(count === null ? [] : [make('i', {}, String(count))]));

  const dropMap = (sheet) => {
    sheet.map?.dispose();
    sheet.map = null;
  };

  /** The sign of the other view, beside the title of a country. */
  const drawSwap = (sheet) => {
    sheet.swap.replaceChildren(glyph(asMap ? 'tiles' : 'map', 22));
    sheet.swap.setAttribute('aria-label', asMap ? 'Show as tiles' : 'Show as map');
  };

  const drawStart = (sheet, stale) => {
    const count = data === null || gone ? null : totalCount(data);
    total.textContent = count === null ? '' : String(count);
    headTitle(sheet, 'UzSU', count);
    let nodes;
    if (gone) nodes = [make('div', { class: 'rempty' }, make('p', {}, 'Not available'))];
    else if (data === null) nodes = [failed ? failure() : startSkeleton()];
    else nodes = [...stale, ...startNodes(data, typed())];
    slot.replaceChildren(...nodes);
  };

  const drawCountry = (sheet, view, stale) => {
    const count = countryCount(data, view.country);
    dropMap(sheet);
    headTitle(sheet, COUNTRY_NAMES[view.country], count, asMap ? landmark(view.country) : []);
    if (!asMap) return void sheet.body.replaceChildren(...stale, ...countryNodes(data, view.country));
    const title = titleRow(COUNTRY_NAMES[view.country], count);
    title.prepend(...landmark(view.country));
    sheet.map = mapView({
      data,
      country: view.country,
      open: view.open,
      wide: wideNow(),
      scroller: sheet.body,
      reduced,
      filled: fillFaces,
      left: view.left,
      scrolledTo: (left) => (view.left = left),
    });
    sheet.body.replaceChildren(...stale, title, ...sheet.map.nodes);
    sheet.map.shown();
  };

  const drawTeam = (sheet, view, stale) => {
    const { nodes, foot } = teamNodes(data, view.country, view.slot);
    sheet.body.replaceChildren(...stale, ...nodes);
    showFoot(sheet, foot);
  };

  const drawPerson = (sheet, view, stale) => {
    const person = personOf(view.key);
    const mine = view.key === data.me;
    const removable = !mine && person.mayRemove === true && person.face !== null;
    sheet.body.replaceChildren(
      ...stale,
      ...personNodes(data, person),
      ...(removable ? [make('button', { class: 'mb del ppremove', type: 'button', 'data-action': 'pp-remove' }, 'Remove picture')] : []),
      // Its own line at the end. With more than one branch in reach the sheet asks which.
      ...(view.ends.length > 0 && !mine ? [make('button', { class: 'mb del ppleft', type: 'button', 'data-action': 'pp-left' }, view.ends.length === 1 ? view.ends[0].label : 'Left a branch')] : []),
    );
    drawFoot(view);
  };

  const render = (view, depth) => {
    const sheet = sheetsAt[depth];
    sheet.label.textContent = depth === 0 ? 'Chat' : nameOf(stack[depth - 1]);
    sheet.invite.hidden = view.kind === 'person' || data === null || gone || !mayInviteAnywhere(data);
    sheet.swap.hidden = view.kind !== 'country' || data === null || gone;
    if (!sheet.swap.hidden) drawSwap(sheet);
    sheet.node.classList.toggle('ppm-on', view.kind === 'country' && asMap);
    const shape = JSON.stringify([view.kind, view.country, view.slot, view.key, view.ends, data, failed, gone, view.kind === 'start' ? typed() : null, view.kind === 'country' ? [asMap, wideNow()] : null]);
    if (shape === sheet.shape) return;
    sheet.shape = shape;
    const active = document.activeElement;
    const held = sheet.body.contains(active) || sheet.foot.contains(active) ? active : null;
    const top = sheet.body.scrollTop;
    const stale = failed && data !== null ? [staleLine('pp-retry')] : [];
    if (view.kind === 'start') drawStart(sheet, stale);
    // A page over the start stands only over an answer.
    else if (data !== null) ({ country: drawCountry, team: drawTeam, person: drawPerson })[view.kind](sheet, view, stale);
    fillFaces(sheet.node);
    sheet.body.scrollTop = top;
    // What was not drawn anew, as the search field, keeps the focus and its caret.
    if (held !== null && !sheet.node.contains(held)) (controlOf(sheet, controlKey(held)) ?? (depth === 0 ? title : sheet.back)).focus({ preventScroll: true });
    readLarge(sheet.node);
  };

  const draw = () => {
    if (!listOpen) return;
    const bare = gone || (data === null && failed);
    search.hidden = bare;
    wipe.hidden = field.value === '';
    // Somebody who is no longer listed takes their page with them, and what lies over it.
    const lost = data === null ? -1 : stack.findIndex((view) => view.kind === 'person' && personOf(view.key) === undefined);
    while (lost > 0 && stack.length > lost) pop();
    stack.forEach(render);
  };

  /** A page takes no presses while something lies over it. */
  const hold = () => {
    const over = leaving?.isOpen() === true || sheets.isOpen() || invited.isOpen() || pictures.isOpen();
    sheetsAt.forEach(({ node }, depth) => (node.inert = over || depth !== stack.length - 1));
    moved();
  };

  /** What the server said of the open person's username: asked each time, since a released one can come to belong to somebody else. */
  /** With `again` the line of the failed read stands until the answer. */
  const readUsername = async (view, again = false) => {
    if (!again) {
      view.asked = null;
      view.username = null;
      view.ends = [];
    }
    if (view.key === data.me) return;
    view.questions += 1;
    const question = view.questions;
    const reply = await api.routine('people_person', { person: view.key });
    // The page may be gone meanwhile, and only the newest question of it is answered.
    if (!stack.includes(view) || question !== view.questions) return;
    // No longer listed, or the reader no longer may look: the list says which.
    if (reply.status === 403) {
      while (stack.includes(view)) pop();
      return void read();
    }
    const ok = reply.status === 200 && reply.body !== null;
    view.asked = ok ? 'ok' : 'failed';
    view.username = ok && USERNAME.test(reply.body.username ?? '') ? reply.body.username : null;
    view.ends = ok && Array.isArray(reply.body.leave) ? reply.body.leave.filter((each) => each?.country in COUNTRY_NAMES && typeof each.label === 'string') : [];
    draw();
    drawFoot(view);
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
      release();
      draw();
      invited.refresh(data.invites ?? []);
      void readFaces();
      return;
    }
    if (reply.status === 403) {
      // Nothing of it stays on screen or in memory.
      while (stack.length > 1) pop();
      sheets.close({ refocus: false });
      invited.close({ refocus: false });
      invited.forget();
      data = null;
      gone = true;
      forgotten += 1;
      release();
      for (const sheet of sheetsAt) {
        sheet.shape = '';
        dropMap(sheet);
        if (sheet !== start) sheet.body.replaceChildren();
        sheet.foot.replaceChildren();
        sheet.top.replaceChildren();
      }
    } else failed = true;
    draw();
  };

  /** The fade of a view that is going, and null where none is. */
  let going = null;
  /**
   * The tiles and the map change places where the page stands: the sign changes at once, the old view fades out and the
   * new one in, a map growing as it comes. A press of the keyboard and a webview without animations swap at once.
   */
  const swapView = (moving) => {
    const depth = stack.length - 1;
    const view = stack[depth];
    const sheet = topSheet();
    asMap = !asMap;
    keepMap(asMap);
    drawSwap(sheet);
    // One that is on its way out goes on from where it is.
    const from = going === null ? 1 : Number(globalThis.getComputedStyle?.(sheet.body).opacity ?? 1);
    going?.cancel();
    going = null;
    if (!moving || typeof sheet.body.animate !== 'function') return render(view, depth);
    const out = sheet.body.animate([{ opacity: from }, { opacity: 0 }], { duration: OUT_MS, easing: 'linear', fill: 'forwards' });
    going = out;
    out.onfinish = () => {
      going = null;
      if (stack[depth] === view) {
        render(view, depth);
        sheet.body.animate([{ opacity: 0 }, { opacity: 1 }], { duration: IN_MS, easing: 'linear' });
        sheet.map?.enter();
      }
      out.cancel();
    };
  };

  const pressed = (event) => {
    event.stopPropagation();
    const target = event.target.closest('[data-action]');
    const action = target?.dataset.action;
    const id = target?.dataset.id;
    const view = stack.at(-1);
    // A second tap or click on a page still on its way in was meant for what lay there before. Back is always taken.
    if (action !== 'pp-back' && topSheet()?.there() === false) return;
    if (action === 'pp-back') {
      if (stack.length === 1) close();
      else pop();
    } else if (action === 'pp-country') push({ kind: 'country', country: id, open: new Set(), left: null }, target);
    else if (action === 'pp-view') swapView(event.detail !== 0);
    else if (action === 'pp-open') topSheet().map?.toggle(target, event.detail !== 0);
    else if (action === 'pp-peek') topSheet().map?.reveal(id);
    else if (action === 'pp-team') openTeam(id.slice(0, id.indexOf('_')), id.slice(id.indexOf('_') + 1), target);
    else if (action === 'pp-person') push({ kind: 'person', key: id }, target);
    else if (action === 'pp-invite') openSheet(target);
    else if (action === 'pp-invited') openInvited(id);
    else if (action === 'pp-left') {
      // Their page is closed once they are off the list; after "Take back" their row is there again.
      leaving?.openLeave({
        person: view.key,
        places: view.ends,
        from: () => (stack.at(-1) === view ? (topSheet().node.querySelector('.ppleft') ?? topSheet().back) : (controlOf(topSheet(), { action: 'pp-person', id: view.key }) ?? restingPlace())),
      });
    } else if (action === 'pp-clear') {
      // Its own default would hand the press on to the label.
      event.preventDefault();
      clearSearch();
    } else if (action === 'pp-retry') void reloading(target, read, () => restingPlace().focus({ preventScroll: true }));
    else if (action === 'pp-again') void reloading(target, () => readUsername(view, true), () => topSheet().back.focus({ preventScroll: true }));
    else if (action === 'pp-message') message(view.username);
    else if (action === 'pp-picture') pictures.open(personOf(view.key), () => topSheet().foot.querySelector('[data-action="pp-picture"]'));
    else if (action === 'pp-remove') pictures.askRemove(personOf(view.key), () => topSheet().node.querySelector('[data-action="pp-remove"]') ?? topSheet().back);
    else if (action === 'pp-photo') {
      const person = personOf(view.key);
      viewer.open([{ src: sourceOf(person, 'photo'), name: person.name }], 0, () => target);
    }
  };

  const build = (depth) => {
    const label = make('span', {}, 'Chat');
    const back = make('button', { class: 'mback', type: 'button', 'data-action': 'pp-back' }, glyph('back', 20), label);
    const top = make('span', { class: 'pptop', 'aria-hidden': 'true' });
    const invite = make('button', { class: 'ppinvite-head', type: 'button', 'data-action': 'pp-invite' }, 'Invite');
    invite.hidden = true;
    const swap = make('button', { class: 'ppview', type: 'button', 'data-action': 'pp-view' });
    swap.hidden = true;
    const body = make('div', { class: 'mbody' });
    const foot = make('div', { class: 'ppfoot' });
    foot.hidden = true;
    const node = make('section', { class: 'rtpage tkpage ppage', tabindex: '-1' }, make('header', { class: 'mhead' }, back, top, swap, invite), body, foot);
    node.hidden = true;
    node.addEventListener('click', pressed);
    const sheet = { node, back, label, top, swap, invite, body, foot, slide: null, there: () => true, shape: '', map: null };
    body.addEventListener('scroll', () => {
      node.classList.toggle('scrolled', body.scrollTop > 0);
      sheet.map?.scrolled();
    });
    const { slide } = movement({ behind: depth === 0 ? behind : [sheetsAt[depth - 1].node], reduced });
    // Right over the page below, and under whatever came to the window since, such as the page of an invite.
    if (depth > 0) root.insertBefore(node, sheetsAt[depth - 1].node.nextElementSibling);
    return Object.assign(sheet, { slide });
  };

  /** Makes a sheet the page of a view. */
  const dress = (sheet, view) => {
    for (const kind of KINDS) sheet.node.classList.toggle(`ppv-${kind}`, kind === view.kind);
    sheet.node.setAttribute('aria-label', view.kind === 'person' ? 'Person' : view.kind === 'start' ? 'People' : nameOf(view));
    sheet.node.classList.remove('scrolled');
    dropMap(sheet);
    sheet.shape = '';
    if (view.kind !== 'start') {
      sheet.body.replaceChildren();
      sheet.foot.replaceChildren();
      sheet.foot.hidden = true;
      sheet.top.replaceChildren();
    }
  };

  const push = (wanted, from) => {
    const depth = stack.length;
    const sheet = (sheetsAt[depth] ??= build(depth));
    const view = { ...wanted, from: controlKey(from), asked: null, username: null, ends: [], questions: 0 };
    stack.push(view);
    dress(sheet, view);
    render(view, depth);
    const run = sheet.slide(sheet.node, true);
    // Only a shown page takes a scroll place; a used one would keep its last.
    sheet.body.scrollTop = 0;
    // And only a shown one can be measured.
    sheet.map?.settle();
    sheetsAt[depth - 1].node.inert = true;
    moved();
    sheet.there = arrival(sheet.node, run, sheet.back);
    if (view.kind === 'person') void readUsername(view);
  };

  /** One step back, onto what was pressed to get here. */
  const pop = () => {
    if (stack.length < 2) return;
    pictures.close();
    const view = stack.pop();
    const sheet = sheetsAt[stack.length];
    sheet.slide(sheet.node, false);
    topSheet().node.inert = false;
    moved();
    // Under the sheet of somebody who leaves the page stays held and the focus where it is.
    if (leaving?.isOpen() === true) hold();
    else refocus(view.from);
  };

  /** From a person's page, the team right under it is a step back and not one more page. */
  const openTeam = (country, slotId, from) => {
    const below = stack.at(-2);
    if (stack.at(-1).kind === 'person' && below?.kind === 'team' && below.country === country && below.slot === slotId) return pop();
    push({ kind: 'team', country, slot: slotId }, from);
  };

  const tell = (words) => toast?.tell(words);
  const pictures = pictureSheet({
    root,
    initData,
    api,
    reduced,
    webApp,
    tell,
    preview: (node) => {
      const person = personOf(data?.me);
      if (person !== undefined) fill(node, person, 'photo');
    },
    saved: (key, face, files) => {
      // Their own shows in the menu and on My profile as well.
      ownPictured?.(key, face, files);
      pictured(key, face, files);
    },
    moved: () => {
      if (stack.length > 0) topSheet().node.inert = pictures.isOpen();
      moved();
    },
  });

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
      // The button that asked for a removal is gone with the picture.
      if (stack.at(-1)?.key === key && document.activeElement === document.body) topSheet().back.focus({ preventScroll: true });
    }
    // An answer still on its way may be from before.
    if (listOpen) void read();
  };

  /** Puts `next` in the place of the invite `old`, at once, and reads the list anew. */
  const changed = (old, next) => {
    if (data !== null) {
      data.invites = [...(data.invites ?? []).filter((one) => one.id !== old && one.id !== next?.id), ...(next === null ? [] : [next])];
      draw();
    }
    if (listOpen) void read();
  };

  const sheets = inviteSheet({ root, api, reduced, webApp, tell, moved: () => hold(), made: (made) => changed(made.id, made), reread: () => void read() });
  const focusInvite = (id) => refocus({ action: 'pp-invited', id });
  const invited = invitePage({ root, behind: beneath, home: 'People', api, reduced, webApp, tell, moved: () => hold(), changed, reread: () => void read(), left: focusInvite });

  const openInvited = (id) => {
    beneath.splice(0, beneath.length, topSheet().node);
    invited.open((data.invites ?? []).find((one) => one.id === id));
    // Its way back is named after where it leads.
    const back = root.querySelector('.ppinvite .mback span');
    if (back !== null) back.textContent = nameOf(stack.at(-1));
  };

  /** Invite at the head, for the branch and team on screen, or at a place or a name: its id is `country_slot_position`. */
  const openSheet = (target) => {
    const { id, first, title: role } = target.dataset;
    const view = stack.at(-1);
    let wish;
    if (id === undefined) {
      const team = view.slot === undefined || view.slot === 'other' ? {} : { team: view.slot };
      wish = { country: view.country ?? personOf(data.me)?.places[0].country, ...team };
    } else {
      const [country, slotId, position] = id.split('_');
      // A leader's role that is none of the titles is something else.
      wish = { country, team: slotId, position: slotId === LEADERSHIP ? (LEADERSHIP_TITLES[Number(position)] ?? OTHER) : position, firstName: first, title: role };
    }
    // Once the invite is made, "Invited" stands where "Invite" did.
    const returned = () => controlOf(topSheet(), { action: 'pp-invite', id }) ?? topSheet().node.querySelector(`[data-at="${id}"]`) ?? restingPlace();
    sheets.open(data.may.invite, wish, () => (id === undefined ? topSheet().invite : returned()));
  };

  const message = (username) => {
    const url = `https://t.me/${username}`;
    if (typeof webApp?.openTelegramLink === 'function') webApp.openTelegramLink(url);
    else window.open(url, '_blank', 'noopener,noreferrer');
  };

  const open = () => {
    if (listOpen) return;
    opened();
    // Added at the first opening: until then the page holds nothing of it, for anybody without the row.
    if (!start.node.isConnected) root.append(start.node);
    listOpen = true;
    failed = false;
    gone = false;
    field.value = '';
    broken.clear();
    // It always opens at UzSU: where the reader was before is not kept.
    const view = { kind: 'start', from: null };
    stack = [view];
    dress(start, view);
    draw();
    const run = start.slide(start.node, true);
    start.body.scrollTop = 0;
    moved();
    start.there = arrival(start.node, run, title);
    void read();
  };

  const close = ({ refocus: back = true } = {}) => {
    if (!listOpen) return true;
    leaving?.close({ refocus: false });
    sheets.close({ refocus: false });
    pictures.close();
    // The page on top slides away and those under it go at once; under the page of an invite, all of them do.
    const sliding = invited.isOpen() ? -1 : stack.length - 1;
    invited.close({ refocus: false });
    sheetsAt.forEach((sheet, depth) => {
      if (depth === sliding) sheet.slide(sheet.node, false);
      else Object.assign(sheet.node, { hidden: true, inert: true });
    });
    stack = [];
    listOpen = false;
    moved();
    if (back) focusElse();
    return true;
  };

  const start = build(0);
  sheetsAt.push(start);
  // Over the computer's width the map is another one.
  globalThis.matchMedia?.(WIDE_MAP).addEventListener?.('change', () => draw());
  const title = make('h1', { tabindex: '-1' }, 'UzSU');
  const total = make('span', { class: 'ppcount' });
  const field = make('input', { type: 'search', placeholder: 'Search', 'aria-label': 'Search people', autocomplete: 'off', enterkeyhint: 'search' });
  const wipe = make('button', { class: 'sx', type: 'button', 'data-action': 'pp-clear', 'aria-label': 'Clear search' }, glyph('close', 14));
  const search = make('label', { class: 'search' }, glyph('search', 18), field, wipe);
  const slot = make('div', { class: 'ppslot' });
  start.body.append(make('div', { class: 'pptitle' }, title, total), search, slot);
  field.addEventListener('input', (event) => {
    // The side menu takes every field's words for its own list.
    event.stopPropagation();
    draw();
    start.body.scrollTop = 0;
  });

  return {
    open,
    close,
    isOpen: () => listOpen,
    /** A picture changed on another page. */
    pictured,
    /** Brings what the page takes presses on in line with the sheets over it. */
    hold: () => {
      if (listOpen) hold();
    },
    /** Reads the list again after somebody left or came back, and what the reader may end of whoever is open. */
    reread: async () => {
      if (!listOpen) return;
      await read();
      const view = stack.at(-1);
      if (view?.kind === 'person') await readUsername(view, true);
    },
    /** The controls Tab goes round while a sheet or a question is open. */
    stops: () => sheets.stops() ?? invited.stops() ?? pictures.stops(),
    /** For Telegram's Back and Escape: what lies over a page, the page over the start, then the start. */
    layers: [
      ...pictures.layers,
      ...sheets.layers,
      ...invited.layers,
      // Escape alone clears the words of a search first; Telegram's Back leaves as it says.
      { open: (byKey) => byKey === true && listOpen && stack.length === 1 && !search.hidden && typed().length > 0, close: () => clearSearch() },
      { open: () => stack.length > 1, close: () => pop() },
      { open: () => listOpen, close: () => close() },
    ],
  };
}
