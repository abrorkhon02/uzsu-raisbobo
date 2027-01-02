// The tiles and rows of the People page, built from what peopleData.js reads out of the answer. Every picture is a
// placeholder with initials here; the page puts the pictures in as they are read. A name and a title are somebody's
// writing: they reach the page as text only.

import { LEADERSHIP, LEADERSHIP_TITLES } from './formRules.js?v=e3201741fad0';
import { glyph, make } from './formSheet.js?v=b57ccf4131f3';
import { COUNTRIES, COUNTRY_GROUNDS, COUNTRY_NAMES, branchesOf, countryCount, countryFaces, EMBLEMS, everybody, firstNameOf, inviteFor, invitedPlace, invitesIn, mayInviteTo, moreFaces, notOnRais, roleLine, search, SLOT_OBJECTS, slotGround, slotName, slotOf, slotView, teamsOf, withoutOwnName } from './peopleData.js?v=4d8fd014dec0';
import { initials } from './taskParts.js?v=3d5562c40e38';

/** From this size a face shows the large photo, not the thumbnail. */
const LARGE_PX = 96;
/** Every face of a row of faces on a tile; from a computer's width the stylesheet makes them 36. */
const TILE_PX = 32;

const control = (cls, action, id, ...children) => make('button', { class: cls, type: 'button', 'data-action': action, ...(id === null ? {} : { 'data-id': id }) }, ...children);
const span = (cls, ...children) => make('span', cls === '' ? {} : { class: cls }, ...children);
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

/** The circle of a free place: dashed, with a plus for who may invite to it. */
export const emptyFace = (size, plus) => {
  const node = span('ppf ppempty', ...(plus ? [glyph('plus', Math.round(size / 2))] : []));
  node.setAttribute('aria-hidden', 'true');
  node.setAttribute('style', `--s:${size}px`);
  return node;
};

/** The dashed circle of somebody to invite, with a small plus at its lower right. */
const toInvite = (circle) => {
  const badge = span('ppbadge', glyph('plus', 10));
  badge.setAttribute('aria-hidden', 'true');
  return span('ppbadged', circle, badge);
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
const tileHead = (name, count) => span('pph', span('', name), make('i', {}, String(count)));

export const titleRow = (name, count) =>
  make('div', { class: 'pptitle' }, make('h1', { tabindex: '-1' }, name), ...(count === null ? [] : [span('ppcount', String(count))]));

/** What the invite sheet is asked for at the free place at the head of a team or of the leadership. */
const freePlace = ({ country, slot }) => `${country}_${slot}_${slot === LEADERSHIP ? 0 : 'executive'}`;

/** What names the invite of somebody named: the place, its leadership title by its number; `at` tells two of one role apart. */
const placeId = (country, { team, position }, at) => `${country}_${team}_${team === LEADERSHIP ? LEADERSHIP_TITLES.indexOf(position) : position}_${at}`;

const words = (name, line, ...more) => span('pptext', span('ppnm', ...[name].flat()), ...(line === '' ? [] : [span('pprole', ...[line].flat())]), ...more);
const youPill = (entry, me) => (entry.key !== null && entry.key === me ? [span('tkpill ppyou', 'You')] : []);
const quietLine = (entry) => (notOnRais(entry) ? [span('ppquiet', 'Not on Rais yet')] : []);

/** The mark that a row opens a page. */
const goOn = () => {
  const node = glyph('chevron', 16);
  node.setAttribute('class', 'ppgo');
  return node;
};

/**
 * One person of a team: a way to their page for somebody listed. Somebody only named who can be invited is the button that
 * does it, and anybody else is words alone. `shown` is what stands for the name where not all of it does, and `said`
 * whether "Not on Rais yet" is written out or only spoken.
 */
export function personRow(data, entry, view, size, line, { shown = entry.name, said = true } = {}) {
  const ground = slotGround(view.slot);
  const circle = face(entry, size, ground, data.me);
  if (entry.person !== undefined) return make('div', { class: 'pprow' }, control('ppopen', 'pp-person', entry.key, circle, words(shown, line), ...youPill(entry, data.me), goOn()));
  const at = view.all.indexOf(entry);
  // With an open invite the whole row leads to it.
  const open = inviteFor(data, view.country, view.slot, entry);
  if (open !== undefined) {
    const row = control('ppopen', 'pp-invited', open.id, circle, words(shown, line, ...quietLine(entry)), span('ppsent', 'Invited'));
    row.setAttribute('data-at', placeId(view.country, invitedPlace(view.slot, entry.place), at));
    return make('div', { class: 'pprow ppinvited' }, row);
  }
  if (!notOnRais(entry)) return make('div', { class: 'pprow' }, make('div', { class: 'ppopen' }, circle, words(shown, line)));
  if (!mayInviteTo(data, view.country, view.slot, entry.place)) {
    const absent = said ? quietLine(entry) : [span('ppsr', 'Not on Rais yet')];
    return make('div', { class: 'pprow ppgone' }, make('div', { class: 'ppopen' }, circle, words(shown, line, ...absent)));
  }
  const asked = invitedPlace(view.slot, entry.place);
  const row = control('ppopen', 'pp-invite', placeId(view.country, asked, at), toInvite(circle), words(shown, line));
  row.setAttribute('aria-label', `Invite ${entry.name}, not on Rais yet`);
  // The name of the button leaves the role out.
  const role = [line].flat().map((part) => part.textContent ?? part).join('');
  if (role !== '') row.setAttribute('aria-description', role);
  row.setAttribute('data-first', firstNameOf(entry.name));
  if (asked.title !== undefined) row.setAttribute('data-title', asked.title);
  return make('div', { class: 'pprow ppgone' }, row);
}

export const invitedRow = (invite, line, size = 56) =>
  make(
    'div',
    { class: 'pprow ppinvited' },
    control('ppopen', 'pp-invited', invite.id, face({ key: null, name: invite.firstName, other: {} }, size, '', null), words(invite.firstName, line), span('ppsent', 'Invited')),
  );

/** A row of faces on a tile, all of one size, the first on top. */
const facesRow = (entries, ground, me, free = null, more = 0) => {
  const faces = [...(free === null ? [] : [free]), ...entries.map((entry) => face(entry, TILE_PX, ground, me)), ...(more === 0 ? [] : [moreBubble(more)])];
  return span('ppfaces', ...faces);
};

const branchTile = (data, [country, name], at) => {
  const ground = COUNTRY_GROUNDS[country];
  const emblem = make('img', { class: 'ppart', src: EMBLEMS[country], alt: '', width: '576', height: '576', loading: 'lazy', decoding: 'async' });
  const { shown, more } = countryFaces(data, country);
  return control(
    `pptile ppbranch ppg-${ground}${at === 0 ? ' ppfirst' : ''}`,
    'pp-country',
    country,
    make('b', {}, name),
    make('small', {}, String(countryCount(data, country))),
    span('ppscene', arch(), emblem),
    facesRow(shown, ground, data.me, null, more),
  );
};

/** The dot before a country holds on to the word before it, so that no line starts with it. */
const BEFORE_COUNTRY = '\u00a0· ';

/** What the search found: people with an account open their page, the others the team they are named in. */
function foundRows(data, { people, invites }) {
  const rows = people.map((entry, at) => {
    const place = entry.places[0];
    const slot = slotOf(place);
    const parts = [face(entry, 56, slotGround(slot), data.me), words(entry.name, `${roleLine(place, { short: false })}${BEFORE_COUNTRY}${COUNTRY_NAMES[place.country]}`, ...quietLine(entry))];
    const open =
      entry.person !== undefined
        ? control('ppopen', 'pp-person', entry.key, ...parts, ...youPill(entry, data.me))
        : control('ppopen', 'pp-team', `${place.country}_${slot}`, ...parts);
    // Two of them may lead to one team: the press is told apart, so that it gets the focus back.
    if (entry.person === undefined) open.setAttribute('data-n', String(at));
    return make('div', { class: notOnRais(entry) ? 'pprow ppgone' : 'pprow' }, open);
  });
  return [...rows, ...invites.map((invite) => invitedRow(invite, invite.words.replaceAll(' · ', BEFORE_COUNTRY)))];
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

const cell = (tile, cls = '') => make('div', { class: `ppcell${cls}` }, tile);

/** The leadership as a row for each of its leaders, a free place first as the dashed circle alone. */
function leadershipTile(data, view) {
  const ground = slotGround(LEADERSHIP);
  const leader = (entry) =>
    span(
      'ppone',
      face(entry, 40, ground, data.me),
      span('ppsaid', span('ppnm', entry.name), span('pprole', roleLine(entry.place)), ...(notOnRais(entry) ? [span('ppsr', 'Not on Rais yet')] : [])),
    );
  const free = view.vacant ? [span('ppone', emptyFace(40, view.invite), span('ppsr', 'Vacant'))] : [];
  const ones = [...free, ...view.all.map(leader)];
  const object = objectOf(LEADERSHIP);
  const tile = control(
    `pptile ppleads ppg-${ground}`,
    'pp-team',
    `${view.country}_${LEADERSHIP}`,
    tileHead('Leadership', view.count),
    ...(ones.length === 0 ? [] : [span('pptwo', ...ones)]),
    ...(object.length === 0 ? [] : [span('ppwheel', ...object)]),
  );
  return cell(tile, ' pplead');
}

/** The number of people who have no face on a tile. */
const moreBubble = (count) => {
  const node = span('ppf ppmore', `+${count}`);
  node.setAttribute('aria-hidden', 'true');
  node.setAttribute('style', `--s:${TILE_PX}px`);
  return node;
};

/** A team's tile shows faces and no name, so the words of whoever leads it are in the spoken name of the control. */
function teamTile(data, view, wide) {
  const ground = slotGround(view.slot);
  const { top } = view;
  const open = top === null && view.vacant;
  const first = top !== null ? face(top, TILE_PX, ground, data.me) : open ? emptyFace(TILE_PX, view.invite) : null;
  const { shown, more } = moreFaces(view);
  const empty = first === null && shown.length === 0 && more === 0;
  const crew = empty ? [] : [span(shown.length === 0 ? 'ppcrew ppalone' : 'ppcrew', facesRow(shown, ground, data.me, first, more))];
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
  return cell(tile, wide ? ' ppwide' : '');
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

/**
 * The place of whoever should lead, without anybody in it: one row under the role, and one button for who may invite.
 * `filled` says that the page has that button elsewhere.
 */
export function vacantRow(view, filled, size = 56) {
  const role = view.slot === LEADERSHIP ? LEADERSHIP_TITLES[0] : `${slotName(view.slot)} Executive`;
  const asks = view.invite && !filled;
  const inside = [emptyFace(size, asks), words(role, asks ? 'Invite' : 'Vacant')];
  if (!asks) return make('div', { class: 'pprow ppvacant' }, make('div', { class: 'ppopen' }, ...inside));
  const row = control('ppopen', 'pp-invite', freePlace(view), ...inside);
  row.setAttribute('aria-label', `Invite ${view.slot === LEADERSHIP ? 'leadership' : `${slotName(view.slot)} executive`}, ${COUNTRY_NAMES[view.country]}`);
  return make('div', { class: 'pprow ppvacant' }, row);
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
  const rowOf = (entry, size, line = roleLine(entry.place, { headed: true })) => personRow(data, entry, view, size, line);
  const branches = [
    ...officers.map((entry) => branch('ppofficer', rowOf(entry, 40), [])),
    ...regions.map(({ region, people }) =>
      branch('ppregion', make('h2', { class: 'pptag' }, span('', region), ' ', make('i', {}, String(people.length))), [
        list('ppleaves', people.map((entry) => branch('', rowOf(entry, 32, roleLine(entry.place, { region: false, headed: true })), [])), { 'aria-label': `${region}, ${people.length} ${peopleWord(people.length)}` }),
      ]),
    ),
  ];
  let below = branches.length > 0 ? [list('ppbranchlist', branches)] : [];
  // The branches hang under the last Head of Office, and under the executive when there is none.
  if (office.length > 0) below = [list('ppoffices', office.map((entry, at) => branch('', rowOf(entry, 48), at === office.length - 1 ? below : [])))];

  const chief = view.top !== null ? rowOf(view.top, 56, roleLine(view.top.place, { short: false, headed: true })) : view.vacant ? vacantRow(view, inFoot) : null;
  const fan = chief !== null && branches.length > 1 && branches.length <= (officers.length > 0 ? 4 : 6);
  // Without anybody at the top the first list is the tree itself, and nothing runs into it.
  const tree = chief !== null ? list('', [branch('ppchief', chief, below)]) : below[0];
  tree?.classList.add('pptree');
  return { tree: tree === undefined ? [] : [tree], fan, columns: branches.length };
}

/** The role of an invite's place as it stands under the heading of its department. */
export const headedRole = (invite) => withoutOwnName(roleOfInvite(invite), invite.place.team);

/** The page of a team or of the leadership; `foot` is the Invite of a team nobody is in. */
export function teamNodes(data, country, slot) {
  const view = slotView(data, country, slot);
  const inFoot = view.invite && view.count === 0 && slot !== LEADERSHIP;
  const invites = waitingInvites(data, country, slot);
  const { tree, fan, columns } = treeOf(data, view, inFoot);
  const chart = make('div', { class: `ppchart ppg-${slotGround(slot)}${fan ? ' ppfan' : ''}${fan && columns > 4 ? ' ppfold' : ''}${fan && columns > 5 ? ' ppsix' : ''}` }, band(view), ...tree);
  chart.setAttribute('style', `--cols:${columns}`);
  if (invites.length > 0) chart.append(make('div', { class: 'pprows ppwaiting' }, ...invites.map((invite) => invitedRow(invite, headedRole(invite), 40))));
  // A free place says by itself that nobody is there.
  if (view.count === 0 && invites.length === 0 && !view.vacant) chart.append(make('p', { class: 'ppnobody' }, 'Nobody here yet'));
  const nodes = [make('h1', { class: 'ppsr', tabindex: '-1' }, `${slotName(slot)}, ${COUNTRY_NAMES[country]}`), chart];
  const foot = inFoot ? [control('primary', 'pp-invite', freePlace(view), 'Invite')] : [];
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
