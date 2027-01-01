// The tiles and rows of the People page, built from what peopleData.js reads out of the answer. Every picture is a
// placeholder with initials here; the page puts the pictures in as they are read. A name and a title are somebody's
// writing: they reach the page as text only.

import { LEADERSHIP, LEADERSHIP_TITLES } from './formRules.js?v=e3201741fad0';
import { glyph, make } from './formSheet.js?v=b57ccf4131f3';
import { COUNTRIES, COUNTRY_GROUNDS, COUNTRY_NAMES, branchesOf, countryCount, EMBLEMS, everybody, firstFaces, firstNameOf, inviteFor, invitedPlace, invitesIn, mayInviteTo, moreFaces, notOnRais, roleLine, search, SLOT_OBJECTS, slotGround, slotName, slotOf, slotView, teamsOf } from './peopleData.js?v=65987f6647d9';
import { initials } from './taskParts.js?v=e35178db8616';

/** From this size a face shows the large photo, not the thumbnail. */
const LARGE_PX = 96;

const control = (cls, action, id, ...children) => make('button', { class: cls, type: 'button', 'data-action': action, ...(id === null ? {} : { 'data-id': id }) }, ...children);
const span = (cls, ...children) => make('span', cls === '' ? {} : { class: cls }, ...children);
/** A name over two lines: the first name, then the rest. */
const twoLines = (name) => {
  const at = name.indexOf(' ');
  return at < 0 ? [name] : [`${name.slice(0, at)} `, make('br', {}), name.slice(at + 1)];
};
const sinceOf = (day) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', year: 'numeric' }).format(new Date(`${day}T00:00:00Z`));
/** The role of an invite's place; its words end on the country. */
export const roleOfInvite = ({ words }) => words.slice(0, words.lastIndexOf(' · '));

/** A person's circle: their picture once it is read, initials on the ground until then, dashed without an account. */
export function face({ key, name, other }, size, ground, me) {
  const absent = notOnRais({ other });
  const mine = key !== null && key === me;
  const node = span(`ppf ${absent ? 'ppabsent' : `ppg-${ground}`}${mine ? ' ppmine' : ''}`, initials(name));
  node.setAttribute('aria-hidden', 'true');
  node.setAttribute('style', `--s:${size}px`);
  if (key !== null) node.setAttribute('data-face', key);
  if (key !== null && size >= LARGE_PX) node.setAttribute('data-large', '');
  return node;
}

/** The picture of a vacant place: a question mark. */
export const emptyFace = (size) => {
  const node = span('ppf ppempty', '?');
  node.setAttribute('aria-hidden', 'true');
  node.setAttribute('style', `--s:${size}px`);
  return node;
};

/** The pointed arch a painted picture stands in: decoration only. */
const arch = () => {
  const node = span('plarch');
  node.setAttribute('aria-hidden', 'true');
  return node;
};

/** The arch and the object of a team or of the leadership: decoration only. */
const objectOf = (slot) => {
  if (SLOT_OBJECTS[slot] === undefined) return [];
  const image = make('img', { class: `ppobj ppobj-${slot}`, src: SLOT_OBJECTS[slot], alt: '', loading: 'lazy', decoding: 'async' });
  image.addEventListener('error', () => {
    image.parentElement?.classList.add('ppunpictured');
    image.remove();
  });
  return [arch(), image];
};
const stack = (entries, ground, me, size) => span('ppstack', ...entries.map((entry, at) => face(entry, typeof size === 'function' ? size(at) : size, ground, me)));

const tileHead = (name, count) => span('pph', span('', name), make('i', {}, String(count)));

export const titleRow = (name, count) =>
  make('div', { class: 'pptitle' }, make('h1', { tabindex: '-1' }, name), ...(count === null ? [] : [span('ppcount', String(count))]));

/** The Invite of a vacant place. Its id names what the sheet fills in. */
export const fillButton = ({ country, slot }) => {
  const what = slot === LEADERSHIP ? 'leadership' : `${slotName(slot)} executive`;
  const button = control(`ppfill ppg-${slotGround(slot)}`, 'pp-invite', `${country}_${slot}_${slot === LEADERSHIP ? 0 : 'executive'}`, 'Invite');
  button.setAttribute('aria-label', `Invite ${what}, ${COUNTRY_NAMES[country]}`);
  return button;
};

/** What names the Invite beside somebody: the place, its leadership title by its number; `at` tells two of one role apart. */
const placeId = (country, { team, position }, at) => `${country}_${team}_${team === LEADERSHIP ? LEADERSHIP_TITLES.indexOf(position) : position}_${at}`;

/** The Invite beside somebody who is named on a Structure page and is not on Rais. */
function inviteButton(data, entry, country, slot, at) {
  if (!notOnRais(entry) || !mayInviteTo(data, country, slot, entry.place)) return [];
  const asked = invitedPlace(slot, entry.place);
  const button = control('ppinv', 'pp-invite', placeId(country, asked, at), 'Invite');
  button.setAttribute('aria-label', `Invite ${entry.name}`);
  button.setAttribute('data-first', firstNameOf(entry.name));
  if (asked.title !== undefined) button.setAttribute('data-title', asked.title);
  return [button];
}

const words = (name, line, ...more) => span('pptext', span('ppnm', ...[name].flat()), ...(line === '' ? [] : [span('pprole', line)]), ...more);
const youPill = (entry, me) => (entry.key !== null && entry.key === me ? [span('tkpill ppyou', 'You')] : []);
const quietLine = (entry) => (notOnRais(entry) ? [span('ppquiet', 'Not on Rais yet')] : []);

/** The mark that a row opens a page. */
const goOn = () => {
  const node = glyph('chevron', 16);
  node.setAttribute('class', 'ppgo');
  return node;
};

/**
 * One person of a team: a way to their page for somebody listed, words alone for somebody only named. `shown` is what
 * stands for the name where not all of it does.
 */
export function personRow(data, entry, view, size, line, shown = entry.name) {
  const parts = [face(entry, size, slotGround(view.slot), data.me), words(shown, line, ...quietLine(entry))];
  if (entry.person !== undefined) return make('div', { class: 'pprow' }, control('ppopen', 'pp-person', entry.key, ...parts, ...youPill(entry, data.me), goOn()));
  const at = view.all.indexOf(entry);
  // With an open invite the whole row leads to it.
  const open = inviteFor(data, view.country, view.slot, entry);
  if (open !== undefined) {
    const row = control('ppopen', 'pp-invited', open.id, ...parts, span('ppsent', 'Invited'));
    row.setAttribute('data-at', placeId(view.country, invitedPlace(view.slot, entry.place), at));
    return make('div', { class: 'pprow ppinvited' }, row);
  }
  return make('div', { class: notOnRais(entry) ? 'pprow ppgone' : 'pprow' }, make('div', { class: 'ppopen' }, ...parts), ...inviteButton(data, entry, view.country, view.slot, at));
}

export const invitedRow = (invite, line, size = 56) =>
  make(
    'div',
    { class: 'pprow ppinvited' },
    control('ppopen', 'pp-invited', invite.id, face({ key: null, name: invite.firstName, other: {} }, size, '', null), words(invite.firstName, line), span('ppsent', 'Invited')),
  );

const branchTile = (data, [country, name], at) => {
  const ground = COUNTRY_GROUNDS[country];
  const emblem = make('img', { class: 'ppart', src: EMBLEMS[country], alt: '', width: '576', height: '576', loading: 'lazy', decoding: 'async' });
  return control(
    `pptile ppbranch ppg-${ground}${at === 0 ? ' ppfirst' : ''}`,
    'pp-country',
    country,
    make('b', {}, name),
    make('small', {}, String(countryCount(data, country))),
    span('ppscene', arch(), emblem),
    stack(firstFaces(data, country), ground, data.me, (index) => (index > 0 ? 44 : at === 0 ? 72 : 64)),
  );
};

/** What the search found: people with an account open their page, the others the team they are named in. */
function foundRows(data, { people, invites }) {
  const rows = people.map((entry, at) => {
    const place = entry.places[0];
    const slot = slotOf(place);
    const parts = [face(entry, 56, slotGround(slot), data.me), words(entry.name, `${roleLine(place, { short: false })} · ${COUNTRY_NAMES[place.country]}`, ...quietLine(entry))];
    const open =
      entry.person !== undefined
        ? control('ppopen', 'pp-person', entry.key, ...parts, ...youPill(entry, data.me))
        : control('ppopen', 'pp-team', `${place.country}_${slot}`, ...parts);
    // Two of them may lead to one team: the press is told apart, so that it gets the focus back.
    if (entry.person === undefined) open.setAttribute('data-n', String(at));
    return make('div', { class: notOnRais(entry) ? 'pprow ppgone' : 'pprow' }, open);
  });
  return [...rows, ...invites.map((invite) => invitedRow(invite, invite.words))];
}

/** Under the search field: the branches, or what the words found in all of them. */
export function startNodes(data, typed) {
  if (typed.length === 0) return [make('div', { class: 'ppbranches' }, ...COUNTRIES.map((country, at) => branchTile(data, country, at)))];
  const rows = foundRows(data, search(data, typed));
  if (rows.length > 0) return [make('div', { class: 'pprows ppfound' }, ...rows)];
  return [make('div', { class: 'rempty' }, make('p', {}, 'Nobody found'), control('mb sec', 'pp-clear', null, 'Clear search'))];
}

/** The room of the branch tiles while the first answer is on its way. */
export const startSkeleton = () =>
  make('div', { class: 'ppbranches mloading', 'aria-busy': 'true', 'aria-label': 'Loading' }, ...COUNTRIES.map((_, at) => span(at === 0 ? 'msk ppbone ppfirst' : 'msk ppbone')));

/** A tile in its cell, with the Invite of a vacant place over its lower edge. */
const cell = (view, tile, cls = '') => make('div', { class: `ppcell${cls}${view.invite ? ' ppfilling' : ''}` }, tile, ...(view.invite ? [fillButton(view)] : []));

function leadershipTile(data, view) {
  const ground = slotGround(LEADERSHIP);
  const one = (picture, ...said) => span('ppone', span('ppstage', picture), span('ppsaid', ...said));
  const leader = (entry) => {
    const first = entry === view.top;
    const picture = face(entry, first ? 72 : 56, ground, data.me);
    if (first) picture.classList.add('ppboss');
    return one(picture, span('ppnm', ...twoLines(entry.name)), span('pprole', roleLine(entry.place)), ...quietLine(entry));
  };
  // A vacant place comes first, before whoever is a deputy there.
  const ones = [...(view.vacant && view.count > 0 ? [one(emptyFace(72), span('ppnm', 'Vacant'))] : []), ...view.all.map(leader)];
  const inside = ones.length > 0 ? [span('pptwo', ...ones)] : view.vacant ? [emptyFace(72), span('ppnm', 'Vacant')] : [];
  const cls = `pptile ppleads ppg-${ground}${ones.length > 2 ? ' ppmany' : ''}`;
  return cell(view, control(cls, 'pp-team', `${view.country}_${LEADERSHIP}`, tileHead('Leadership', view.count), ...inside, ...objectOf(LEADERSHIP)), ' pplead');
}

/** The number of people who have no face on a tile. */
const moreBubble = (count) => {
  const node = span('ppf ppmore', `+${count}`);
  node.setAttribute('aria-hidden', 'true');
  node.setAttribute('style', '--s:28px');
  return node;
};

/** A team's tile shows faces and no name, so the words of whoever leads it are in the spoken name of the control. */
function teamTile(data, view, wide) {
  const ground = slotGround(view.slot);
  const { top, invite } = view;
  const open = top === null && view.vacant;
  const boss = top !== null ? face(top, 44, ground, data.me) : open ? emptyFace(44) : null;
  boss?.classList.add('ppboss');
  // The Invite of a vacant place takes the line of the others.
  const { shown, more } = invite ? { shown: [], more: 0 } : moreFaces(view);
  const faces = [...(boss === null ? [] : [boss]), ...shown.map((entry) => face(entry, 28, ground, data.me)), ...(more === 0 ? [] : [moreBubble(more)])];
  const crew = faces.length === 0 ? [] : [span(shown.length === 0 ? 'ppcrew ppalone' : 'ppcrew', span('ppfaces', ...faces))];
  const object = objectOf(view.slot);
  const tile = control(
    `pptile ppteam ppg-${ground}`,
    'pp-team',
    `${view.country}_${view.slot}`,
    tileHead(slotName(view.slot), view.count),
    ...(object.length === 0 ? [] : [span('ppmiddle', ...object)]),
    ...crew,
  );
  const leader = top !== null ? [top.name, roleLine(top.place, { short: false }), ...(notOnRais(top) ? ['Not on Rais yet'] : [])] : open ? ['Vacant'] : [];
  tile.setAttribute('aria-label', [slotName(view.slot), `${view.count} ${view.count === 1 ? 'person' : 'people'}`, ...leader].join(', '));
  return cell(view, tile, wide ? ' ppwide' : '');
}

export function countryNodes(data, country) {
  const teams = teamsOf(data, country);
  return [
    titleRow(COUNTRY_NAMES[country], countryCount(data, country)),
    leadershipTile(data, slotView(data, country, LEADERSHIP)),
    // An odd last tile takes a whole row wherever it stands alone in one.
    make('div', { class: 'ppteams' }, ...teams.map((view, at) => teamTile(data, view, teams.length % 2 === 1 && at === teams.length - 1))),
  ];
}

const peopleWord = (count) => (count === 1 ? 'person' : 'people');

/** The head of a team's page: its name, its number of people and the object of its tile. */
const band = ({ slot, count }) =>
  make(
    'div',
    { class: 'ppband' },
    // The heading above says the name to a screen reader, with the country.
    span('ppbandtext', make('span', { class: 'ppbandname', 'aria-hidden': 'true' }, slotName(slot)), span('ppbandsum', `${count} ${peopleWord(count)}`)),
    ...objectOf(slot),
  );

/** The place of whoever should lead the team, without anybody in it. */
export function vacantRow(view, filled, size = 56) {
  const line = view.slot === LEADERSHIP ? '' : `${slotName(view.slot)} Executive`;
  return make('div', { class: 'pprow ppvacant' }, make('div', { class: 'ppopen' }, emptyFace(size), words('Vacant', line)), ...(view.invite && !filled ? [fillButton(view)] : []));
}

/** The open invites of a team that no name says already, on whichever page of the country. */
export function waitingInvites(data, country, slot) {
  const named = new Set(everybody(data).flatMap((entry) => entry.places.filter((place) => place.country === country).map((place) => inviteFor(data, country, slotOf(place), { ...entry, place })?.id)));
  return invitesIn(data, country, slot).filter((invite) => !named.has(invite.id));
}

const list = (cls, items, attrs = {}) => make('ul', { class: cls, role: 'list', ...attrs }, ...items);
/** A row or a label and, where somebody stands under it, their list. */
const branch = (cls, head, below) => make('li', { class: `${cls}${below.length > 0 ? ' pphas' : ''}`.trim() }, head, ...below);

/**
 * Who works under whom, as nested lists: the executive, the Head of Office, then the officers and each region with its
 * people. The lines between them are drawn by the stylesheet, into every list that stands under a row or a label.
 * `fan` says that the branches are few enough to stand side by side in a wide window.
 */
function treeOf(data, view, inFoot) {
  const { office, officers, regions } = branchesOf(view);
  const rowOf = (entry, size, line = roleLine(entry.place)) => personRow(data, entry, view, size, line);
  const branches = [
    ...officers.map((entry) => branch('ppofficer', rowOf(entry, 40), [])),
    ...regions.map(({ region, people }) =>
      branch('ppregion', make('h2', { class: 'pptag' }, span('', region), ' ', make('i', {}, String(people.length))), [
        list('ppleaves', people.map((entry) => branch('', rowOf(entry, 32, roleLine(entry.place, { region: false })), [])), { 'aria-label': `${region}, ${people.length} ${peopleWord(people.length)}` }),
      ]),
    ),
  ];
  let below = branches.length > 0 ? [list('ppbranchlist', branches)] : [];
  // The branches hang under the last Head of Office, and under the executive when there is none.
  if (office.length > 0) below = [list('ppoffices', office.map((entry, at) => branch('', rowOf(entry, 48), at === office.length - 1 ? below : [])))];

  const chief = view.top !== null ? rowOf(view.top, 56, roleLine(view.top.place, { short: false })) : view.vacant ? vacantRow(view, inFoot) : null;
  const fan = chief !== null && branches.length > 1 && branches.length <= (officers.length > 0 ? 4 : 6);
  // Without anybody at the top the first list is the tree itself, and nothing runs into it.
  const tree = chief !== null ? list('', [branch('ppchief', chief, below)]) : below[0];
  tree?.classList.add('pptree');
  return { tree: tree === undefined ? [] : [tree], fan, columns: branches.length };
}

/** The page of a team or of the leadership; `foot` is the Invite of a team nobody is in. */
export function teamNodes(data, country, slot) {
  const view = slotView(data, country, slot);
  const inFoot = view.invite && view.count === 0 && slot !== LEADERSHIP;
  const invites = waitingInvites(data, country, slot);
  const { tree, fan, columns } = treeOf(data, view, inFoot);
  const chart = make('div', { class: `ppchart ppg-${slotGround(slot)}${fan ? ' ppfan' : ''}${fan && columns > 4 ? ' ppfold' : ''}${fan && columns > 5 ? ' ppsix' : ''}` }, band(view), ...tree);
  chart.setAttribute('style', `--cols:${columns}`);
  if (invites.length > 0) chart.append(make('div', { class: 'pprows ppwaiting' }, ...invites.map((invite) => invitedRow(invite, roleOfInvite(invite), 40))));
  if (view.count === 0 && invites.length === 0) chart.append(make('p', { class: 'ppnobody' }, 'Nobody here yet'));
  const nodes = [make('h1', { class: 'ppsr', tabindex: '-1' }, `${slotName(slot)}, ${COUNTRY_NAMES[country]}`), chart];
  const foot = inFoot ? [control('primary', 'pp-invite', fillButton(view).dataset.id, 'Invite')] : [];
  return { nodes, foot };
}

const placeTile = (place) => {
  const slot = slotOf(place);
  return control(
    `pptile ppplace ppg-${slotGround(slot)}`,
    'pp-team',
    `${place.country}_${slot}`,
    make('b', {}, slotName(slot)),
    make('small', {}, COUNTRY_NAMES[place.country]),
    ...(place.since === null || place.since === undefined ? [] : [make('small', {}, `Since ${sinceOf(place.since)}`)]),
    span('pprole', slot === LEADERSHIP ? place.title : roleLine(place)),
  );
};

/** One person: their picture on the ground of their first team, and each of their places as a way to that team. */
export function personNodes(data, person) {
  const entry = { key: person.key, name: person.name, person };
  const ground = slotGround(slotOf(person.places[0]));
  const picture = face(entry, 280, ground, data.me);
  // Only an own photo opens larger.
  const shown = Number.isInteger(person.face?.photo) ? control('ppzoom', 'pp-photo', null, picture) : picture;
  if (shown !== picture) shown.setAttribute('aria-label', 'Open photo');
  return [
    make('div', { class: `pptile ppportrait ppg-${ground}` }, shown),
    make('h1', { class: 'ppname', tabindex: '-1' }, person.name),
    make('div', { class: 'ppplaces' }, ...person.places.map(placeTile)),
  ];
}
