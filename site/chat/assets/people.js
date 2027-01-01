// The People page, opened from the menu: everybody with a confirmed position by branch and team, as a list and as a map,
// a search over all of UzSU, and one person on top of either. Whoever may invite finds Invite at the head and at an empty
// place, and the open invites as grey rows of the list. A name and a title are somebody's writing: they reach the page as
// text only.
// The last answer and the pictures read are held while the page is open and stored nowhere.

import { el, icon, reloadButton, reloading } from './common.js?v=4c34d4c7f64a';
import { movement } from './feedbackShared.js?v=301175e102a2';
import { LEADERSHIP, LEADERSHIP_TITLES } from './formRules.js?v=e3201741fad0';
import { glyph, make } from './formSheet.js?v=c06c213cca98';
import { invitePage } from './invitePage.js?v=1cf6f779948e';
import { inviteSheet } from './inviteSheet.js?v=0640c9a02027';
import { mount } from './markdown.js?v=2406815bce6b';
import { peopleMap } from './peopleMap.js?v=f17b2bf7a4a1';
import { faceSrc, pictureSheet } from './pictureSheet.js?v=f5f674425b19';
import { initials } from './taskParts.js?v=100ac097b8ad';

/** The branches in the order the page names them. */
const COUNTRIES = [['Global', 'Global'], ['DE', 'Germany'], ['UK', 'UK']];
const COUNTRY_NAMES = Object.fromEntries(COUNTRIES);
const TEAM_NAMES = { operations: 'Operations', infocom: 'InfoCom', 'finance-coop': 'Finance', it: 'IT', strategy: 'Strategy' };
const RANKS = ['leadership', 'executive', 'officer', 'member'];
/** How many thumbnails one call reads. */
const FACE_BATCH = 50;
const AVATAR_KEY = /^[a-z0-9-]{1,32}$/;
const USERNAME = /^[A-Za-z0-9_]{4,32}$/;
/** From this width of the page the map is the computer's: the tree with its names and the person beside it. */
const WIDE_PX = 872;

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

/** The places the reader may offer by invite, and the open invites they see. */
const offeredPlaces = (data) => data?.may?.invite ?? [];
const openInvites = (data) => data.invites ?? [];
/** The role of an invite's place; its words end on the country. */
const roleOf = ({ words }) => words.slice(0, words.lastIndexOf(' · '));

/** An empty place the reader may fill, with what its Invite button says; null otherwise. */
function fillable(data, country, team) {
  const rank = team === null ? 'leadership' : 'executive';
  if (!offeredPlaces(data).some((place) => place.country === country && place.team === team && place.rank === rank)) return null;
  const what = team === null ? 'leadership' : `${TEAM_NAMES[team]} executive`;
  return { id: `${country}_${team ?? ''}`, label: `Invite ${what}, ${COUNTRY_NAMES[country]}` };
}

/** A branch as the list and the map both draw it: its leaders, and its teams with their people and empty places. */
function branchOf(data, country) {
  const vacant = (team) => data.vacancies.some((each) => each.country === country && each.team === team);
  const teams = data.teams
    .filter((each) => each.country === country)
    .map(({ team }) => ({
      team,
      name: TEAM_NAMES[team],
      vacant: vacant(team),
      fill: vacant(team) ? fillable(data, country, team) : null,
      people: placed(data, country, team)
        .sort((a, b) => RANKS.indexOf(a.place.rank) - RANKS.indexOf(b.place.rank) || a.person.name.localeCompare(b.person.name, 'en'))
        .map(({ person, place }) => ({ person, rank: place.rank, title: inTeam(place) })),
    }));
  return {
    country,
    name: COUNTRY_NAMES[country],
    count: data.people.filter((person) => person.places.some((place) => place.country === country)).length,
    leaders: placed(data, country, null).map(({ person, place }) => ({ person, title: place.title })),
    vacant: vacant(null),
    fill: vacant(null) ? fillable(data, country, null) : null,
    teams,
  };
}

/** A branch of the list: its leadership, then each of its teams, with the open invites under their people. */
function branchSections(data, country) {
  const branch = branchOf(data, country);
  const open = openInvites(data).filter((invite) => invite.place.country === country);
  const invited = (team) => open.filter((invite) => invite.place.team === team).map((invite) => ({ invite, line: roleOf(invite) }));
  const leadership = {
    head: 'Leadership',
    count: branch.leaders.length,
    rows: [...(branch.vacant ? [{ line: '', fill: branch.fill }] : []), ...branch.leaders.map(({ person, title }) => ({ person, line: title })), ...invited(LEADERSHIP)],
  };
  const teams = Object.keys(TEAM_NAMES).map((key) => {
    // A team nobody is in yet stands in the list for its invite.
    const team = branch.teams.find((each) => each.team === key) ?? { name: TEAM_NAMES[key], people: [], vacant: false, fill: null };
    return {
      head: team.name,
      count: team.people.length,
      rows: [...(team.vacant ? [{ line: 'Executive', fill: team.fill }] : []), ...team.people.map(({ person, title }) => ({ person, line: title })), ...invited(key)],
    };
  });
  return [leadership, ...teams].filter((section) => section.rows.length > 0);
}

/** The whole of UzSU: each branch with its people, each once, and its open invites. */
const allSections = (data) =>
  COUNTRIES.map(([country, head]) => {
    const rows = data.people.flatMap((person) => {
      const place = person.places.find((each) => each.country === country);
      return place === undefined ? [] : [{ person, line: place.title }];
    });
    const invited = openInvites(data).filter((invite) => invite.place.country === country);
    return { head, count: rows.length, rows: [...rows, ...invited.map((invite) => ({ invite, line: roleOf(invite) }))] };
  });

const found = (data, words) => {
  const fits = (name) => words.every((word) => folded(name).includes(word));
  return [
    ...data.people.filter((person) => fits(person.name)).map((person) => ({ person, line: `${person.places[0].title} · ${COUNTRY_NAMES[person.places[0].country]}` })),
    ...openInvites(data)
      .filter((invite) => fits(invite.firstName))
      .map((invite) => ({ invite, line: invite.words })),
  ];
};

/** One person, an open invite, or the empty place of a row without either. */
const rowTree = ({ person, invite, line, fill }, me) => {
  const text = (name) => el('span', { class: 'tktext' }, el('span', { class: 'tkname' }, name), ...(line === '' ? [] : [el('span', { class: 'tkline' }, line)]));
  const chevron = () => el('span', { class: 'ppgo', 'aria-hidden': 'true' }, icon('chevron', 16, '2'));
  if (invite !== undefined)
    return el(
      'div',
      { class: 'tkit' },
      el(
        'button',
        { class: 'tkrow ppinvited', type: 'button', 'data-action': 'pp-invited', 'data-id': invite.id },
        el('span', { class: 'ppface ppempty', 'aria-hidden': 'true' }, initials(invite.firstName)),
        text(invite.firstName),
        el('span', { class: 'ppsent' }, 'Invited'),
        chevron(),
      ),
    );
  if (person === undefined)
    return el(
      'div',
      { class: 'tkit' },
      el(
        'div',
        { class: 'tkrow ppvacant' },
        el('span', { class: 'ppface ppempty', 'aria-hidden': 'true' }, icon('plus', 16)),
        text('Vacant'),
        ...(fill ? [el('button', { class: 'ppfill', type: 'button', 'data-action': 'pp-invite', 'data-id': fill.id, 'aria-label': fill.label }, 'Invite')] : []),
      ),
    );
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
      chevron(),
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

const failure = () => el('div', { class: 'mcenter', role: 'alert' }, el('p', null, 'Couldn’t load'), reloadButton({ 'data-action': 'pp-retry' }));
/** Said over an answer that stays on screen. */
const staleLine = (action) => el('div', { class: 'ppstale', role: 'alert' }, el('p', null, 'Couldn’t load'), reloadButton({ 'data-action': action }));
const loading = () => el('div', { class: 'mloading rlist', 'aria-busy': 'true', 'aria-label': 'Loading' }, ...[0, 1, 2].map(() => el('span', { class: 'msk' })));

/**
 * `api.routine` posts the calls and `initData` signs the read of a photo; `viewer` is the picture viewer of the chat,
 * `behind` what the page slides over, `toast` says a line. `leaving` is the sheet of somebody who leaves, null where there
 * is none; `ownPictured(key, face, files)` hears of a picture changed here, which may be the reader's own. The rest is as for the other pages.
 */
export function peoplePage({ root, behind, initData, api, viewer, reduced, webApp, toast, opened, moved, focusElse, leaving = null, ownPictured }) {
  const html = (tree) => mount(document, tree);
  const { slide } = movement({ behind, reduced });

  const backButton = (words) => html(el('button', { class: 'mback', type: 'button', 'data-action': 'pp-back' }, icon('back'), el('span', null, words)));

  const list = make('section', { class: 'rtpage tkpage ppage', 'aria-labelledby': 'pptitle' });
  list.hidden = true;
  const back = backButton('Chat');
  const views = html(
    el(
      'div',
      { class: 'ppseg', role: 'group', 'aria-label': 'View' },
      ...[['list', 'List'], ['map', 'Map']].map(([id, name]) => el('button', { type: 'button', 'data-action': 'pp-view', 'data-id': id, 'aria-pressed': String(id === 'list') }, name)),
    ),
  );
  const invite = make('button', { class: 'ppinvite-head', type: 'button', 'data-action': 'pp-invite' }, 'Invite');
  invite.hidden = true;
  // The head's end holds the switch between list and map, and Invite for whoever may.
  const head = make('header', { class: 'mhead' }, back, make('div', { class: 'ppend' }, views, invite));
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
  const slot = make('div', { class: 'ppslot' });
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
  /** `list` or `map`; the list is what the page opens with. */
  let view = 'list';
  /** The key of the person on top of the list, or beside the map. */
  let current = null;
  /** Whether that person stands beside the map and takes nothing over. */
  let aside = false;
  /** The control that opened them, which gets the focus back. */
  let opener = null;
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
  /** The branches in which the reader may end a place of the open person, each `{ country, label }`. */
  let ends = [];
  /** The pictures read, as addresses the page holds, by kind, person and version. */
  const urls = new Map();
  /** The thumbnails being read. */
  const asking = new Set();
  /** The addresses that drew nothing. */
  const broken = new Set();
  /** Counts the times everything was forgotten, so that a read from before adds nothing. */
  let forgotten = 0;

  const map = peopleMap({ webApp, reduced, busy: () => (current !== null && !aside) || viewer.isOpen?.() === true || sheets.isOpen() || invited.isOpen() || leaving?.isOpen() === true });
  const wide = () => list.clientWidth >= WIDE_PX;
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

  /** A branch of the map shown alone, on a phone: Back leads from it to the whole of UzSU. */
  const inBranch = () => view === 'map' && data !== null && branch !== 'all' && !wide();

  /** The list takes no presses while something lies over it. */
  const hold = () => {
    const sheet = leaving?.isOpen() === true;
    list.inert = sheet || sheets.isOpen() || invited.isOpen() || (current !== null && !aside);
    page.inert = sheet || current === null || pictures.isOpen();
    moved();
  };

  const draw = () => {
    if (!listOpen) return;
    const words = folded(field.value).split(/\s+/).filter((word) => word !== '');
    const searching = words.length > 0;
    const bare = gone || (data === null && failed);
    const onMap = view === 'map' && data !== null && !gone;
    const mapped = onMap && !searching;
    const broad = wide();
    // A person stands beside the computer's map only as long as that map does.
    if (current !== null && aside !== (broad && onMap)) {
      leaveOne();
      list.inert = false;
      moved();
    }
    chips.hidden = bare;
    search.hidden = bare;
    views.hidden = data === null || gone;
    invite.hidden = data === null || gone || offeredPlaces(data).length === 0;
    wipe.hidden = field.value === '';
    for (const node of views.querySelectorAll('button')) node.setAttribute('aria-pressed', String(node.dataset.id === view));
    list.classList.toggle('ppmapped', onMap);
    list.classList.toggle('ppwide', onMap && broad);
    list.classList.toggle('ppbranch', inBranch() && !searching);
    list.classList.toggle('ppsearching', searching);
    back.querySelector('span').textContent = inBranch() && !searching ? 'UzSU' : 'Chat';
    // A search looks through all of UzSU, and the chips say so.
    const pressedChip = searching ? 'all' : branch;
    for (const chip of chips.querySelectorAll('.tkopt')) chip.setAttribute('aria-pressed', String(chip.dataset.id === pressedChip));
    const next = JSON.stringify([data, failed, gone, branch, words, view, onMap && broad, map.version()]);
    if (next !== shape) {
      shape = next;
      const held = slot.contains(document.activeElement) ? { ...document.activeElement.dataset } : null;
      const top = listBody.scrollTop;
      let trees;
      if (gone) trees = [html(el('div', { class: 'rempty' }, el('p', null, 'Not available')))];
      else if (data === null) trees = [html(failed ? failure() : loading())];
      else {
        const stale = failed ? [html(staleLine('pp-retry'))] : [];
        if (mapped) {
          map.draw({ me: data.me, branches: COUNTRIES.map(([country]) => branchOf(data, country)), of: branch, wide: broad });
          trees = [...stale, map.node];
        } else {
          const results = searching ? found(data, words) : null;
          trees = [
            ...stale,
            ...(results === null
              ? (branch === 'all' ? allSections(data) : branchSections(data, branch)).flatMap((section) => sectionTrees(section, data.me))
              : results.length === 0
                ? [el('div', { class: 'rempty' }, el('p', null, 'Nobody found'), el('button', { class: 'mb sec', type: 'button', 'data-action': 'pp-clear' }, 'Clear search'))]
                : [el('div', { class: 'ppfound' }, groupTree(results, data.me))]).map(html),
          ];
        }
      }
      slot.replaceChildren(...trees);
      fillList();
      mark();
      listBody.scrollTop = top;
      if (held !== null) (controlOf(held.action, held.id) ?? (list.classList.contains('ppbranch') ? back : title)).focus({ preventScroll: true });
    }
    map.show(mapped);
    if (mapped) map.settle();
  };

  const controlOf = (action, id) => [...slot.querySelectorAll('[data-action]')].find((node) => node.dataset.action === action && node.dataset.id === id);
  const rowOf = (key) => controlOf('pp-open', key);
  const focusInvite = (id) => (controlOf('pp-invited', id) ?? title).focus({ preventScroll: true });
  /** On the computer's map, shows whose facts stand beside it. */
  const mark = () => {
    for (const node of slot.querySelectorAll('[data-action="pp-open"]')) node.classList.toggle('pmpicked', aside && node.dataset.id === current);
  };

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

  /** Where the focus starts on a person: their Back, and beside the map, which has none, their name. */
  const personStart = () => {
    if (!aside) return personBack;
    const name = sheet.querySelector('.ppname');
    name.setAttribute('tabindex', '-1');
    return name;
  };
  const toPerson = () => personStart().focus({ preventScroll: true });

  const drawPerson = () => {
    const person = personOf(current);
    if (person === undefined) return;
    const named = aside && sheet.contains(document.activeElement) && document.activeElement.classList.contains('ppname');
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
        // Its own line at the end. With more than one branch in reach the sheet asks which.
        ...(ends.length > 0 && current !== data.me ? [html(el('button', { class: 'mb del ppleft', type: 'button', 'data-action': 'pp-left' }, ends.length === 1 ? ends[0].label : 'Left a branch'))] : []),
      ),
    );
    if (named) toPerson();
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

  /** Counts the questions for a username. */
  let questions = 0;

  /** The username is read each time, since a released one can come to belong to somebody else. */
  /** With `again` the line of the failed read stands until the answer. */
  const readUsername = async (again = false) => {
    const key = current;
    if (!again) {
      asked = null;
      username = null;
      ends = [];
      sheet.querySelector('.ppleft')?.remove();
      drawFoot();
    }
    if (key === data.me) return;
    const question = ++questions;
    const reply = await api.routine('people_person', { person: key });
    // The same person may have been opened again meanwhile: only the newest question is answered.
    if (current !== key || question !== questions) return;
    // No longer listed, or the reader no longer may look: the list says which.
    if (reply.status === 403) {
      closeOne();
      return void read();
    }
    const ok = reply.status === 200 && reply.body !== null;
    asked = ok ? 'ok' : 'failed';
    username = ok && USERNAME.test(reply.body.username ?? '') ? reply.body.username : null;
    const had = JSON.stringify(ends);
    ends = ok && Array.isArray(reply.body.leave) ? reply.body.leave.filter((each) => each?.country in COUNTRY_NAMES && typeof each.label === 'string') : [];
    if (JSON.stringify(ends) !== had) drawPerson();
    else drawFoot();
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
      invited.refresh(openInvites(data));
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
      sheets.close({ refocus: false });
      invited.close({ refocus: false });
      invited.forget();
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
    if (!list.isConnected) {
      root.append(list, page);
      // The side menu and the window change how wide the page is, and with it which map it has.
      if (globalThis.ResizeObserver !== undefined) new globalThis.ResizeObserver(draw).observe(list);
    }
    listOpen = true;
    view = 'list';
    map.forget();
    failed = false;
    gone = false;
    shape = '';
    field.value = '';
    broken.clear();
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
      if (current === key && document.activeElement === document.body) toPerson();
    }
    // An answer still on its way may be from before.
    if (listOpen) void read();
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
      if (person !== undefined) fill(node, person, sourceOf(person, 'photo') === null ? 'thumb' : 'photo');
    },
    saved: (key, face, files) => {
      // Their own shows in the menu and on My profile as well.
      ownPictured?.(key, face, files);
      pictured(key, face, files);
    },
    moved: () => {
      page.inert = current === null || pictures.isOpen();
      moved();
    },
  });

  /** Puts `next` in the place of the invite `old`, at once, and reads the list anew. */
  const changed = (old, next) => {
    if (data !== null) {
      data.invites = [...openInvites(data).filter((one) => one.id !== old && one.id !== next?.id), ...(next === null ? [] : [next])];
      draw();
    }
    if (listOpen) void read();
  };

  const sheets = inviteSheet({ root, api, reduced, webApp, tell, moved: hold, made: (made) => changed(made.id, made), reread: () => void read() });
  const invited = invitePage({ root, behind: [list], home: 'People', api, reduced, webApp, tell, moved: hold, changed, reread: () => void read(), left: focusInvite });

  /** Invite at the head, for the branch on screen, or at an empty place, `id` its `country_team`. */
  const openSheet = (id) => {
    const [country, team] = id === undefined ? [] : id.split('_');
    let wish = { country: branch === 'all' ? personOf(data.me)?.places[0].country : branch };
    if (team === '') wish = { country, team: LEADERSHIP, position: LEADERSHIP_TITLES[0] };
    else if (team !== undefined) wish = { country, team, position: 'executive' };
    sheets.open(offeredPlaces(data), wish, () => (id === undefined ? invite : (controlOf('pp-invite', id) ?? title)));
  };

  const openOne = (key, from = null) => {
    current = key;
    opener = from;
    aside = list.classList.contains('ppwide');
    page.classList.toggle('ppaside', aside);
    // The computer's map has the whole width until somebody stands beside it.
    list.classList.toggle('ppbeside', aside);
    drawPerson();
    personBody.scrollTop = 0;
    if (aside) {
      Object.assign(page, { hidden: false, inert: false });
      mark();
      map.resized();
    } else {
      personMotion.slide(page, true);
      list.inert = true;
    }
    moved();
    toPerson();
    void readPhoto(key);
    void readUsername();
  };

  const leaveOne = () => {
    pictures.close();
    if (aside) Object.assign(page, { hidden: true, inert: true });
    else personMotion.slide(page, false);
    current = null;
    aside = false;
    list.classList.remove('ppbeside');
  };

  const closeOne = () => {
    if (current === null) return;
    const key = current;
    const beside = aside;
    leaveOne();
    list.inert = false;
    mark();
    moved();
    // Under the sheet of somebody who leaves the list stays held and the focus where it is.
    if (leaving?.isOpen() === true) hold();
    else (opener !== null && slot.contains(opener) ? opener : (rowOf(key) ?? title)).focus({ preventScroll: true });
    if (beside) map.resized();
  };

  const close = ({ refocus = true } = {}) => {
    if (!listOpen) return true;
    leaving?.close({ refocus: false });
    sheets.close({ refocus: false });
    // Left from the person or an invite, their page slides away and the list under it goes at once.
    const covered = (current !== null && !aside) || invited.isOpen();
    if (current !== null) leaveOne();
    invited.close({ refocus: false });
    if (covered) Object.assign(list, { hidden: true, inert: true });
    else slide(list, false);
    listOpen = false;
    map.show(false);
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

  const show = (which) => {
    view = which;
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
      if (target === personBack) closeOne();
      else if (inBranch() && field.value === '') choose('all');
      else close();
    } else if (action === 'pp-open') openOne(target.dataset.id, target);
    else if (action === 'pp-invite') openSheet(target.dataset.id);
    else if (action === 'pp-invited') invited.open(openInvites(data).find((one) => one.id === target.dataset.id));
    else if (action === 'pp-branch') choose(target.dataset.id);
    else if (action === 'pp-view') show(target.dataset.id);
    else if (action === 'pp-team' || action === 'pp-unfold') {
      map[action === 'pp-team' ? 'toggle' : 'unfold'](target.dataset.id);
      draw();
    } else if (action === 'pp-zoom') map.zoom(target.dataset.id);
    else if (action === 'pp-left') {
      const key = current;
      // Their page is closed once they are off the list; after "Take back" their row is there again.
      leaving?.openLeave({ person: key, places: ends, from: () => (current === null ? (rowOf(key) ?? title) : (sheet.querySelector('.ppleft') ?? personStart())) });
    }
    else if (action === 'pp-clear') {
      // Its own default would hand the press on to the label.
      event.preventDefault();
      field.value = '';
      draw();
      field.focus({ preventScroll: true });
    } else if (action === 'pp-retry') void reloading(target, read, () => title.focus({ preventScroll: true }));
    else if (action === 'pp-again') void reloading(target, () => readUsername(true), toPerson);
    else if (action === 'pp-message') message();
    else if (action === 'pp-picture') pictures.open(personOf(current), () => foot.querySelector('[data-action="pp-picture"]'));
    else if (action === 'pp-remove') pictures.askRemove(personOf(current), () => sheet.querySelector('[data-action="pp-remove"]') ?? personStart());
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
      if (current !== null) await readUsername(true);
    },
    /** The controls Tab goes round while a sheet or a question is open. */
    stops: () => sheets.stops() ?? invited.stops() ?? pictures.stops(),
    /** For Telegram's Back and Escape: what lies over the person, the person, a branch of the map, then the page. */
    layers: [
      ...pictures.layers,
      ...sheets.layers,
      ...invited.layers,
      { open: () => current !== null, close: closeOne },
      { open: () => listOpen && inBranch() && field.value === '', close: () => choose('all') },
      { open: () => listOpen, close: () => close() },
    ],
  };
}
