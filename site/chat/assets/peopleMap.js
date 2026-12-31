// The map of the People page: a branch or the whole of UzSU as a tree, over the same model as the list. Everything on it
// lies on one layer, which a drag, a pinch, the wheel, two buttons and the keys move. Positions are counted from the
// numbers of people, nothing is measured to lay it out. A name reaches the page as text only.

import { icon, keepsVertical } from './common.js?v=4c34d4c7f64a';
import { glyph, make } from './formSheet.js?v=c06c213cca98';
import { mount } from './markdown.js?v=2406815bce6b';

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 2;
const ZOOM_STEP = 1.25;
/** A finger that travels this far is moving the map, not pressing what is under it. */
const SLOP_PX = 8;
/** How close to the edge of the view a focused node may stand before the map moves to it. */
const EDGE_PX = 8;

// The phone's branch map: a team takes 92 px of its column folded; an open one is as high as its rows.
const FOLDED = 92;
const HEAD_BOX = 64;
const ROW = 60;
const ROWS_FROM = 78;

// The computer's tree. A team is a column: every picture in it has its middle at AXIS, where the line from above comes
// down, and every name starts at EDGE, both counted from the left of the column's buttons.
const COL = 148;
/** How wide a button of a column is; the rest of COL keeps it from the next one. */
const BOX = 144;
const AXIS = 26;
const EDGE = 54;
/** A longer name is cut. */
const NAME = BOX - EDGE - 6;
const HEAD_HEIGHT = 56;
const ROW_HEIGHT = 32;
const STEP = 37;
/** Below this the 13 px of a name are drawn under 11. */
const READABLE = 11 / 13;
const LEADER = 112;
const FOLDED_BRANCH = 130;
/** Where its highest face stands, and how far it keeps from every edge of the view when it is first shown. */
const TREE_TOP = 28;
const TREE_MARGIN = 24;

const spot = (node, left, top, width, height) => {
  node.style.left = `${left}px`;
  node.style.top = `${top}px`;
  if (width !== undefined) node.style.width = `${width}px`;
  if (height !== undefined) node.style.height = `${height}px`;
  return node;
};

const firstName = (name) => name.trim().split(/\s+/)[0];

/**
 * What each of a group is called on the map, as parts: the first name, and the last initial where two share it. The
 * first is cut short when there is no room; the initial stays.
 */
function shortNames(entries) {
  const count = new Map();
  for (const { person } of entries) count.set(firstName(person.name), (count.get(firstName(person.name)) ?? new Set()).add(person.key));
  return new Map(
    entries.map(({ person }) => {
      const words = person.name.trim().split(/\s+/);
      const shared = count.get(words[0]).size > 1 && words.length > 1;
      return [person.key, shared ? [words[0], `${words.at(-1)[0]}.`] : [words[0]]];
    }),
  );
}

const label = ([first, initial]) => [make('span', {}, first), ...(initial === undefined ? [] : [make('i', {}, initial)])];
const named = (className, parts) => make('span', { class: className === '' ? 'pmlabel' : `${className} pmlabel` }, ...label(parts));

const face = (person, size) => make('span', { class: `ppface pm${size}`, 'data-id': person.key, 'aria-hidden': 'true' });
const emptyFace = (size) => make('span', { class: `ppface ppempty pm${size}`, 'aria-hidden': 'true' }, glyph('plus', 16));
const svg = (name, size) => mount(document, icon(name, size, '2'));

/** The empty circle of a place the reader may fill, which opens the invite for it; `fill` is null where they may not. */
const fillButton = ({ id, label }, className, ...children) => make('button', { class: className, type: 'button', 'data-action': 'pp-invite', 'data-id': id, 'aria-label': label }, ...children);
const emptySeat = (fill, className, size) => (fill === null ? emptyFace(size) : fillButton(fill, className, emptyFace(size)));

/** Puts a picture of `size` on the axis of a column, in the middle of a button `height` high. */
const onAxis = (picture, size, height) => spot(picture, AXIS - size / 2, (height - size) / 2, size, size);

/** How far a span has to move to stand inside another; one too long for it shows its start. */
const short = (from, to, low, high) => (from < low + EDGE_PX ? low + EDGE_PX - from : to > high - EDGE_PX ? Math.max(low + EDGE_PX - from, high - EDGE_PX - to) : 0);

/**
 * A first name cut short ends right before the initial. The ellipsis of CSS leaves the room of the letters it took out
 * between the two, so the name is shortened in its text.
 */
function cutNames(layer) {
  const range = document.createRange?.();
  if (range === undefined) return;
  // By parts of a pixel: CSS takes letters out for less than the whole pixels of `scrollWidth` can tell.
  const over = (name) => {
    range.selectNodeContents(name);
    return range.getBoundingClientRect().width > name.getBoundingClientRect().width + 0.01;
  };
  const names = [...layer.querySelectorAll('.pmlabel i')].map((initial) => initial.previousElementSibling);
  // All are written whole before any is measured, so that the page is laid out once for those that fit.
  for (const name of names) {
    name.dataset.full ??= name.textContent;
    if (name.textContent !== name.dataset.full) name.textContent = name.dataset.full;
  }
  for (const name of names.filter(over)) {
    const letters = [...name.dataset.full];
    do {
      letters.pop();
      name.textContent = `${letters.join('')}…`;
    } while (letters.length > 1 && over(name));
  }
}

/** A person as a button, which opens their page as a row of the list does. */
const personButton = (person, me, className, ...children) =>
  make('button', { class: person.key === me ? `${className} pmmine` : className, type: 'button', 'data-action': 'pp-open', 'data-id': person.key, 'aria-label': person.name }, ...children);

const headOf = ({ people }) => (people[0]?.rank === 'executive' ? people[0] : null);
const rowsOf = (count) => Math.ceil(count / 3);
/** How high an open team is with these two groups under its head. */
const openHeight = (officers, members) => ROWS_FROM + rowsOf(officers) * ROW + rowsOf(members) * ROW + (officers > 0 && members > 0 ? 10 : 0) + (members > 0 ? 0 : 5);

/** A team of the phone's map: its name, its head and, when open, the others three across. */
function teamItem(team, { me, open, id }) {
  const head = headOf(team);
  const below = head === null ? team.people : team.people.slice(1);
  const names = shortNames(team.people);
  const opened = open && below.length > 0;
  const mine = team.people.some(({ person }) => person.key === me) && (!opened || head?.person.key === me);
  const second = head === null ? (team.vacant ? ['Vacant'] : []) : names.get(head.person.key);
  const toggle = make(
    'button',
    {
      class: 'pmteambtn',
      type: 'button',
      'data-action': 'pp-team',
      'data-id': id,
      'aria-expanded': String(opened),
      'aria-label': [team.name, ...(head === null ? second : [head.person.name]), String(team.people.length), ...(mine ? ['You'] : [])].join(', '),
    },
    make('b', {}, make('span', {}, team.name), ...(mine ? [make('i', { class: 'pmyou' }, 'You')] : [])),
    make(
      'span',
      { class: 'pmsub' },
      ...(second.length === 0 ? [] : [named('', second)]),
      ...(team.people.length === 0 ? [] : [make('i', { class: 'pmcnt' }, String(team.people.length), ...(below.length === 0 ? [] : [svg('chevron-down', 12)]))]),
    ),
  );
  if (below.length === 0) toggle.disabled = true;
  const item = make(
    'li',
    { class: opened ? 'pmteam pmopened' : 'pmteam' },
    make('h3', {}, toggle),
    head === null ? emptySeat(team.fill, 'pmhead', 44) : personButton(head.person, me, 'pmhead', face(head.person, 44)),
  );
  if (!opened) return { item, height: HEAD_BOX, step: FOLDED };
  const officers = below.filter(({ rank }) => rank !== 'member');
  const members = below.filter(({ rank }) => rank === 'member');
  const cell = (size) => ({ person }) => make('li', {}, personButton(person, me, 'pmmem', face(person, size), named('pmname', names.get(person.key))));
  item.append(
    make('ul', { class: 'pmmembers' }, ...officers.map(cell(36)), ...(officers.length > 0 && members.length > 0 ? [make('li', { class: 'pmrule', 'aria-hidden': 'true' })] : []), ...members.map(cell(32))),
  );
  const height = openHeight(officers.length, members.length);
  return { item, height, step: height + 8 };
}

/** The leadership of a branch: three across, the first in the middle. */
function leadership(branch, me) {
  const { leaders } = branch;
  const names = shortNames(leaders);
  // In the order of the list; only the place on the screen puts the first between the second and the third.
  const order = leaders.length > 2 ? [2, 1, 3] : [];
  const items = leaders.map(({ person, title }, at) => {
    const item = make('li', {}, personButton(person, me, 'pmlead', face(person, 48), make('b', { class: 'pmlabel' }, ...label(names.get(person.key))), make('span', {}, title)));
    const column = at < 3 ? (order[at] ?? at + 1) : (at % 3) + 1;
    item.style.order = String(Math.floor(at / 3) * 3 + column);
    // The line to the one at its left.
    if (column > 1) item.classList.add('pmjoin');
    return item;
  });
  if (leaders.length === 0) {
    const words = [emptyFace(48), make('b', {}, branch.vacant ? 'Vacant' : 'Nobody yet')];
    items.push(make('li', {}, branch.fill === null ? make('span', { class: 'pmlead pmvacant' }, ...words) : fillButton(branch.fill, 'pmlead pmvacant', ...words)));
  }
  return make('ul', { class: 'pmleads', 'aria-label': 'Leadership' }, ...items);
}

function branchTree(branch, { me, opened }) {
  const tree = make('div', { class: 'pmbranch' }, leadership(branch, me));
  // A branch with nobody in it is its one empty place: no team is drawn under it.
  if (branch.count === 0 || branch.teams.length === 0) return tree;
  const columns = [0, 0];
  let trunk = 0;
  const items = branch.teams.map((team, at) => {
    const id = `${branch.country}_${team.team}`;
    const { item, height, step } = teamItem(team, { me, open: opened.has(id), id });
    const side = at % 2;
    item.classList.add(side === 0 ? 'pml' : 'pmr');
    item.style.top = `${columns[side]}px`;
    item.style.height = `${height}px`;
    trunk = Math.max(trunk, columns[side] + HEAD_BOX / 2);
    columns[side] += step;
    return item;
  });
  const teams = make('ul', { class: 'pmteams', 'aria-label': 'Teams' }, ...items);
  teams.style.height = `${Math.max(...columns)}px`;
  // With two leaders the trunk starts on the line between them, else under their names.
  teams.style.setProperty('--pm-from', `${branch.leaders.length === 2 ? -78 : -4}px`);
  teams.style.setProperty('--pm-to', `${trunk}px`);
  tree.append(teams);
  return tree;
}

const leaderLine = (branch) => {
  if (branch.count === 0) return branch.vacant ? 'Vacant' : 'Nobody yet';
  const first = branch.leaders[0];
  return [first === undefined ? (branch.vacant ? 'Vacant' : null) : firstName(first.person.name), String(branch.count)].filter((part) => part !== null).join(' · ');
};

/** The whole of UzSU on the phone: Global on top, a card a branch with its teams and their counts. */
function overview(branches, me) {
  const card = (branch) => {
    const global = branch.country === 'Global';
    const first = branch.leaders[0];
    const rows = branch.count === 0 ? [] : branch.teams;
    return make(
      'button',
      { class: global ? 'pmcard pmglobal' : 'pmcard', type: 'button', 'data-action': 'pp-branch', 'data-id': branch.country },
      ...(global ? [] : [make('span', { class: 'pmgo', 'aria-hidden': 'true' }, svg('chevron', 16))]),
      first === undefined ? emptyFace(global ? 48 : 52) : face(first.person, global ? 48 : 52),
      make('b', {}, branch.name),
      make('span', { class: 'pmsub' }, leaderLine(branch)),
      ...(rows.length === 0
        ? []
        : [
            make(
              'span',
              { class: 'pmcounts' },
              ...rows.map((team) =>
                make('span', team.people.some(({ person }) => person.key === me) ? { class: 'pmmine' } : {}, make('span', {}, team.name), ' ', make('i', {}, String(team.people.length))),
              ),
            ),
          ]),
    );
  };
  const [global, ...others] = branches;
  return make('div', { class: 'pmall' }, card(global), make('div', { class: 'pmfork', 'aria-hidden': 'true' }), make('ul', { class: 'pmcards' }, ...others.map((branch) => make('li', {}, card(branch)))));
}

/**
 * The tree of the computer: a branch with its leaders beside it and every team a column of names. With `all`, Global
 * stands on top and the branch that is not `open` is one node. The order in the page is the order of the list.
 */
function wideTree(branches, { me, view, open }) {
  const all = view === 'all';
  const shown = all ? branches.filter(({ country }) => country !== 'Global') : branches.filter(({ country }) => country === view);
  const main = all ? (shown.find(({ country }) => country === open) ?? shown[0]) : shown[0];
  const top = all ? 126 : TREE_TOP;

  // The centres, with the open branch at 0; everything is moved right to start at 0 afterwards.
  const columns = main.count === 0 ? [] : main.teams;
  // From the first axis to the last; the branch stands over the middle of that, and the names reach further right.
  const across = Math.max(0, columns.length - 1) * COL;
  const before = columns.length === 0 ? 0 : across / 2 + AXIS;
  const after = columns.length === 0 ? 0 : across / 2 + BOX - AXIS;
  const reach = (side) => side * LEADER + 46;
  const others = Math.max(0, main.leaders.length - 1);
  let left = Math.max(before, reach(Math.ceil(others / 2)), 75);
  let right = Math.max(after, reach(Math.floor(others / 2)), 75);
  const centres = new Map([[main.country, 0]]);
  shown.forEach((branch, at) => {
    if (branch === main) return;
    const first = at < shown.indexOf(main);
    const centre = first ? -Math.max(before + 35, reach(Math.ceil(others / 2)) + 45) : Math.max(after + 35, reach(Math.floor(others / 2)) + 45);
    centres.set(branch.country, centre);
    if (first) left = Math.max(left, -centre + FOLDED_BRANCH / 2);
    else right = Math.max(right, centre + FOLDED_BRANCH / 2);
  });
  const above = all ? [...centres.values()].reduce((sum, centre) => sum + centre, 0) / centres.size : 0;
  if (all) right = Math.max(right, above + 186);

  const x = (centre) => centre + left;
  const lines = [];
  const line = (fromX, fromY, toX, toY) => {
    const node = make('span', { class: 'pmline', 'aria-hidden': 'true' });
    lines.push(spot(node, fromX - (fromX === toX ? 0.75 : 0), fromY - (fromY === toY ? 0.75 : 0), Math.max(1.5, toX - fromX), Math.max(1.5, toY - fromY)));
  };

  /** The node of a branch: the face of its first leader, and its name, which is a button where it leads somewhere. */
  const nodeOf = (branch, centre, action, extra) => {
    const first = branch.leaders[0];
    const words = [make('b', {}, branch.name), make('span', {}, leaderLine(branch)), ...extra];
    const attrs = action === null ? { class: 'pmbrname' } : { class: 'pmbrname', type: 'button', 'data-action': action, 'data-id': branch.country };
    const name = spot(make(action === null ? 'span' : 'button', attrs, ...words), x(centre) - 60, top + 54, 120);
    const picture =
      first === undefined
        ? spot(emptySeat(branch.fill, 'pmnode', 52), x(centre) - 26, top, 52, 52)
        : spot(personButton(first.person, me, 'pmnode', face(first.person, 52)), x(centre) - 26, top, 52, 52);
    return [name, picture];
  };

  let deepest = 0;
  const branchItem = (branch) => {
    const centre = centres.get(branch.country);
    if (branch !== main) {
      const teams = branch.teams.length === 0 || branch.count === 0 ? [] : [make('i', { class: 'pmcnt' }, `${branch.teams.length} ${branch.teams.length === 1 ? 'team' : 'teams'}`, svg('chevron-down', 12))];
      return make('li', {}, ...nodeOf(branch, centre, 'pp-unfold', teams));
    }
    const item = make('li', {}, ...nodeOf(branch, centre, all ? 'pp-branch' : null, []));
    const names = shortNames(branch.leaders);
    const beside = branch.leaders.slice(1).map(({ person }, at) => {
      const step = Math.floor(at / 2) + 1;
      const side = at % 2 === 0 ? -1 : 1;
      const own = x(centre) + side * step * LEADER;
      const inner = step === 1 ? 26 : 18;
      const next = x(centre) + side * (step - 1) * LEADER;
      if (side < 0) line(own + 18, top + 26, next - inner, top + 26);
      else line(next + inner, top + 26, own - 18, top + 26);
      return make('li', {}, spot(personButton(person, me, 'pmside', face(person, 36), named('', names.get(person.key))), own - 45, top + 8, 90));
    });
    if (beside.length > 0) item.append(make('ul', { 'aria-label': 'Leadership' }, ...beside));
    if (columns.length === 0) return item;
    const centreOf = (at) => x(centre) - across / 2 + at * COL;
    line(x(centre), top + 98, x(centre), top + 124);
    line(centreOf(0), top + 124, centreOf(columns.length - 1), top + 124);
    const items = columns.map((team, at) => {
      const start = centreOf(at) - AXIS;
      const head = headOf(team);
      const below = head === null ? team.people : team.people.slice(1);
      const short = shortNames(team.people);
      deepest = Math.max(deepest, below.length);
      line(centreOf(at), top + 124, centreOf(at), top + (head === null ? 144 : 136));
      const second = head === null ? make('span', {}, team.vacant ? 'Vacant' : '') : named('', short.get(head.person.key));
      // A team's name with nothing under it stands level with the middle of the picture.
      const words = [spot(make('b', {}, team.name), EDGE, head === null && !team.vacant ? 17 : 8, NAME), spot(second, EDGE, 30, NAME)];
      const picture = onAxis(head === null ? emptyFace(40) : face(head.person, 40), 40, HEAD_HEIGHT);
      let headNode;
      if (head !== null) headNode = personButton(head.person, me, 'pmcol', picture, ...words);
      else if (team.fill !== null) headNode = fillButton(team.fill, 'pmcol', picture, ...words);
      else {
        headNode = make('button', { class: 'pmcol', type: 'button' }, picture, ...words);
        headNode.disabled = true;
      }
      if (head !== null || team.fill === null) headNode.setAttribute('aria-label', `${team.name}, ${head === null ? 'Vacant' : head.person.name}`);
      const rows = below.map(({ person }, row) => {
        const button = personButton(person, me, 'pmrow', onAxis(face(person, 28), 28, ROW_HEIGHT), spot(named('', short.get(person.key)), EDGE, 8, NAME));
        return make('li', {}, spot(button, start, top + 198 + row * STEP, BOX, ROW_HEIGHT));
      });
      return make('li', {}, make('h3', {}, spot(headNode, start, top + 136, BOX, HEAD_HEIGHT)), ...(rows.length === 0 ? [] : [make('ul', {}, ...rows)]));
    });
    item.append(make('ul', { 'aria-label': 'Teams' }, ...items));
    return item;
  };

  const items = [];
  if (all) {
    const global = branches.find(({ country }) => country === 'Global');
    const first = global.leaders[0];
    const at = x(above);
    const picture = first === undefined ? emptySeat(global.fill, 'pmnode', 52) : personButton(first.person, me, 'pmnode', face(first.person, 52));
    const name = make('button', { class: 'pmrootname', type: 'button', 'data-action': 'pp-branch', 'data-id': 'Global' }, make('b', {}, global.name), make('span', {}, leaderLine(global)));
    items.push(make('li', {}, spot(name, at + 36, 34, 150), spot(picture, at - 26, TREE_TOP, 52, 52)));
    const stops = [above, ...centres.values()].map(x);
    line(at, 80, at, 104);
    line(Math.min(...stops), 104, Math.max(...stops), 104);
    for (const centre of centres.values()) line(x(centre), 104, x(centre), top);
  }
  items.push(...shown.map(branchItem));
  const tree = make('div', { class: 'pmtree' }, ...lines, make('ul', { 'aria-label': 'Branches' }, ...items));
  // Under the last row there is the margin too.
  const height = columns.length === 0 ? top + 130 : top + 193 + deepest * STEP + TREE_MARGIN;
  return { tree, width: left + right, height };
}

/** `busy` says whether something lies over the map, so that its keys do nothing. */
export function peopleMap({ webApp, reduced, busy }) {
  const layer = make('div', { class: 'pmlayer' });
  const view = make('div', { class: 'pmview' }, layer);
  const zoomButton = (way, label, name) => make('button', { type: 'button', 'data-action': 'pp-zoom', 'data-id': way, 'aria-label': label }, mount(document, icon(name, 20, '2')));
  const zooms = make('div', { class: 'pmzoom' }, zoomButton('in', 'Zoom in', 'plus'), zoomButton('out', 'Zoom out', 'minus'));
  const title = make('div', { class: 'pmtitle' });
  const node = make('div', { class: 'ppmap', role: 'group', 'aria-label': 'Map' }, title, view, zooms);

  /** The teams that are open, as `country_team`. */
  const openTeams = new Set();
  /** The branch the computer's tree of UzSU has open, once one was chosen. */
  let chosen = null;
  /** Where the user left each map, by its kind. */
  const places = new Map();
  let key = '';
  /** The size of the tree of the computer; the phone's map is as wide as the view. */
  let size = null;
  let at = { x: 0, y: 0, scale: 1 };
  let shown = false;
  let version = 0;

  /** Where a map stands before anybody moved it: the computer's tree fitted across, the phone's as it is. */
  const fitted = () => {
    const width = view.clientWidth || 0;
    if (size === null || width === 0) return { x: 0, y: 0, scale: 1 };
    // Beside a person the room can be too narrow for the whole tree: its names stay readable and the map is panned.
    const least = layer.querySelector('.pmpicked') === null ? MIN_ZOOM : READABLE;
    const scale = Math.min(1, Math.max(least, (width - 2 * TREE_MARGIN) / size.width));
    return { x: (width - size.width * scale) / 2, y: Math.max(0, TREE_MARGIN - TREE_TOP * scale), scale };
  };

  /**
   * Writes where the layer stands; it never leaves the view, nor a gap a smaller map could not fill. Past the end of a
   * larger tree of the computer there is its margin.
   */
  const place = ({ ease = false } = {}) => {
    const width = view.clientWidth || 0;
    if (width > 0) {
      const margin = size === null ? 0 : TREE_MARGIN;
      const inside = (value, content, space) => {
        const spare = space - content;
        return spare >= 0 ? Math.min(spare, Math.max(0, value)) : Math.min(margin, Math.max(spare - margin, value));
      };
      at.x = inside(at.x, (size?.width ?? width) * at.scale, width);
      at.y = inside(at.y, (layer.offsetHeight || 0) * at.scale, view.clientHeight || 0);
    }
    layer.classList.toggle('ease', ease && !reduced());
    layer.style.transform = `translate(${at.x}px, ${at.y}px) scale(${at.scale})`;
  };

  const moveTo = (next, options) => {
    at = next;
    place(options);
    places.set(key, { ...at });
  };

  /** Scales to `scale` with the part of the map under `from` moving to `to`, from where it stood at `was`. */
  const scaled = (scale, from, to = from, was = at) => {
    const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));
    return { scale: next, x: to.x - ((from.x - was.x) / was.scale) * next, y: to.y - ((from.y - was.y) / was.scale) * next };
  };

  const middle = () => ({ x: (view.clientWidth || 0) / 2, y: (view.clientHeight || 0) / 2 });
  const zoom = (by) => moveTo(scaled(at.scale * by, middle()), { ease: true });
  const reset = () => {
    places.delete(key);
    at = fitted();
    place({ ease: true });
  };

  // ---- fingers, the mouse and the wheel ----

  const fingers = new Map();
  let start = null;
  let dragged = false;

  const point = ({ clientX, clientY }) => {
    const box = view.getBoundingClientRect();
    return { x: clientX - box.left, y: clientY - box.top };
  };
  const centre = ([one, two]) => ({ x: (one.x + two.x) / 2, y: (one.y + two.y) / 2 });
  const apart = ([one, two]) => Math.hypot(one.x - two.x, one.y - two.y) || 1;

  /** Begins again from where the map stands, with the fingers that are down now. */
  const begin = () => {
    const points = [...fingers.values()];
    start = points.length === 0 ? null : { points, at: { ...at } };
  };
  view.addEventListener('pointerdown', (event) => {
    if (event.button > 0) return;
    if (fingers.size === 0) dragged = false;
    fingers.set(event.pointerId, point(event));
    begin();
  });
  view.addEventListener('pointermove', (event) => {
    if (!fingers.has(event.pointerId)) return;
    // A mouse whose button came up out of reach drags no longer.
    if (event.pointerType === 'mouse' && event.buttons === 0) return lift(event);
    fingers.set(event.pointerId, point(event));
    const points = [...fingers.values()];
    if (points.length === 1) {
      const across = points[0].x - start.points[0].x;
      const down = points[0].y - start.points[0].y;
      if (!dragged && Math.hypot(across, down) <= SLOP_PX) return;
      if (!dragged) view.setPointerCapture?.(event.pointerId);
      dragged = true;
      moveTo({ ...start.at, x: start.at.x + across, y: start.at.y + down });
    } else {
      dragged = true;
      moveTo(scaled((start.at.scale * apart(points)) / apart(start.points), centre(start.points), centre(points), start.at));
    }
  });
  const lift = (event) => {
    if (fingers.delete(event.pointerId)) begin();
  };
  for (const type of ['pointerup', 'pointercancel']) view.addEventListener(type, lift);
  // The click that ends a drag is no press.
  view.addEventListener(
    'click',
    (event) => {
      if (!dragged || event.detail === 0) return;
      dragged = false;
      event.stopPropagation();
    },
    true,
  );
  view.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      if (event.ctrlKey) moveTo(scaled(at.scale * Math.exp(-event.deltaY / 100), point(event)));
      else moveTo({ ...at, x: at.x - (event.deltaX ?? 0), y: at.y - event.deltaY });
    },
    { passive: false },
  );
  // A node the keyboard reaches is brought into view.
  view.addEventListener('focusin', (event) => {
    if (!event.target.matches(':focus-visible')) return;
    const box = view.getBoundingClientRect();
    const own = event.target.getBoundingClientRect();
    const x = short(own.left, own.right, box.left, box.right);
    const y = short(own.top, own.bottom, box.top, box.bottom);
    if (x !== 0 || y !== 0) moveTo({ ...at, x: at.x + x, y: at.y + y });
  });

  /** `next`, moved so that `node` of the layer stands in the view with the map there. */
  const showing = (next, node) => {
    const box = view.getBoundingClientRect();
    const base = layer.getBoundingClientRect();
    const own = node.getBoundingClientRect();
    // The layer can still be on its way, so the node is measured against it, not against the view.
    const now = base.width / size.width;
    if (!(now > 0)) return next;
    // How far to move for a side of the node, `from` and `to` of the layer as it is drawn now.
    const along = (low, high, start, from, to) => short(low + start + (from / now) * next.scale, low + start + (to / now) * next.scale, low, high);
    return {
      ...next,
      x: next.x + along(box.left, box.right, next.x, own.left - base.left, own.right - base.left),
      y: next.y + along(box.top, box.bottom, next.y, own.top - base.top, own.bottom - base.top),
    };
  };

  /**
   * Puts the layer where it was left, or fitted, with the person who is open in the view; called once the map stands in
   * the page and has its size. `ease` slides it there from where it stands.
   */
  const settle = ({ ease = false } = {}) => {
    cutNames(layer);
    const saved = places.get(key);
    at = { ...(saved ?? fitted()) };
    const picked = size !== null && (ease || saved === undefined) ? layer.querySelector('.pmpicked') : null;
    if (picked !== null) at = showing(at, picked);
    place({ ease });
    // A map the user had moved stays where the open person could be seen.
    if (picked !== null && saved !== undefined) places.set(key, { ...at });
  };

  const keyed = (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || busy() || event.target.closest?.('input, textarea') != null) return;
    if (event.key === '+' || event.key === '=') zoom(ZOOM_STEP);
    else if (event.key === '-') zoom(1 / ZOOM_STEP);
    else if (event.key === '0') reset();
    else return;
    event.preventDefault();
  };

  return {
    node,
    /** Changes with every change the map makes to what it shows. */
    version: () => version,
    /** The branches in the order of the page, `of` the chosen one or `all`, on a `wide` page or a phone. */
    draw({ me, branches, of, wide }) {
      const branch = branches.find(({ country }) => country === of);
      const own = branches.find(({ country, leaders, teams }) => country !== 'Global' && [...leaders, ...teams.flatMap(({ people }) => people)].some(({ person }) => person.key === me));
      const open = chosen ?? own?.country ?? branches.find(({ country, count }) => country !== 'Global' && count > 0)?.country ?? 'DE';
      key = wide ? `wide:${of}:${of === 'all' ? open : ''}` : `phone:${of}`;
      let tree;
      size = null;
      if (wide) {
        const drawn = wideTree(branches, { me, view: of, open });
        tree = drawn.tree;
        size = drawn;
      } else tree = of === 'all' ? overview(branches, me) : branchTree(branch, { me, opened: openTeams });
      title.replaceChildren(...(wide || of === 'all' ? [] : [make('h1', {}, branch.name), ...(branch.count === 0 ? [] : [make('span', {}, String(branch.count))])]));
      title.hidden = wide || of === 'all';
      zooms.hidden = !wide && of === 'all';
      layer.style.width = size === null ? '' : `${size.width}px`;
      layer.style.height = size === null ? '' : `${size.height}px`;
      layer.replaceChildren(tree);
    },
    settle,
    /** The view became narrower or wider under a map on the screen: it glides to its place. */
    resized() {
      if (shown) settle({ ease: true });
    },
    toggle(id) {
      if (!openTeams.delete(id)) openTeams.add(id);
      version += 1;
    },
    unfold(country) {
      chosen = country;
      version += 1;
    },
    zoom: (way) => zoom(way === 'in' ? ZOOM_STEP : 1 / ZOOM_STEP),
    /** While the map is on the screen its keys work and Telegram keeps its pull down to itself. */
    show(on) {
      if (on === shown) return;
      shown = on;
      fingers.clear();
      document[on ? 'addEventListener' : 'removeEventListener']('keydown', keyed);
      keepsVertical(webApp, on, 'people-map');
    },
    forget() {
      openTeams.clear();
      places.clear();
      chosen = null;
      version += 1;
    },
  };
}
