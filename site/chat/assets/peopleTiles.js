// The tiles and rows of the People page, built from what peopleData.js reads out of the answer. Every picture is a
// placeholder with initials here; the page puts the pictures in as they are read. A name and a title are somebody's
// writing: they reach the page as text only.

import { LEADERSHIP, LEADERSHIP_TITLES } from './formRules.js?v=e3201741fad0';
import { glyph, make } from './formSheet.js?v=c06c213cca98';
import { COUNTRIES, COUNTRY_GROUNDS, COUNTRY_NAMES, countryCount, everybody, firstFaces, firstNameOf, groupsOf, inviteFor, invitedPlace, invitesIn, mayInviteTo, moreFaces, notOnRais, roleLine, search, SLOT_OBJECTS, slotGround, slotName, slotOf, slotView, teamsOf } from './peopleData.js?v=0e0b61069782';
import { initials } from './taskParts.js?v=100ac097b8ad';

const EMBLEMS = {
  Global: '/app/assets/emblem-global.webp?v=42685a0ecaaf',
  DE: '/app/assets/emblem-germany.webp?v=94f780882591',
  UK: '/app/assets/emblem-uk.webp?v=fe66bc23374c',
};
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
const roleOfInvite = ({ words }) => words.slice(0, words.lastIndexOf(' · '));

/** A person's circle: their picture once it is read, initials on the ground until then, dashed without an account. */
function face({ key, name, other }, size, ground, me) {
  const absent = notOnRais({ other });
  const mine = key !== null && key === me;
  const node = span(`ppf ${absent ? 'ppabsent' : `ppg-${ground}`}${mine ? ' ppmine' : ''}`, initials(name));
  node.setAttribute('aria-hidden', 'true');
  node.setAttribute('style', `--s:${size}px`);
  if (key !== null) node.setAttribute('data-face', key);
  if (key !== null && size >= LARGE_PX) node.setAttribute('data-large', '');
  return node;
}

/** The picture of a vacant place: a plus for whoever may fill it, else the outline of a person. */
const emptyFace = (size, invite, part = 0.3) => {
  const node = span('ppf ppempty', glyph(invite ? 'plus' : 'person', Math.round(size * part)));
  node.setAttribute('aria-hidden', 'true');
  node.setAttribute('style', `--s:${size}px`);
  return node;
};

/** The object of a team or of the leadership: decoration only. */
const objectOf = (slot) => {
  if (SLOT_OBJECTS[slot] === undefined) return [];
  const image = make('img', { class: `ppobj ppobj-${slot}`, src: SLOT_OBJECTS[slot], alt: '', loading: 'lazy', decoding: 'async' });
  image.addEventListener('error', () => {
    image.parentElement?.classList.add('ppunpictured');
    image.remove();
  });
  return [image];
};
/** Whoever leads a team, with the team's object on the right. */
const beside = (slot, picture) => span('ppmid', picture, ...objectOf(slot));

const stack = (entries, ground, me, size) => span('ppstack', ...entries.map((entry, at) => face(entry, typeof size === 'function' ? size(at) : size, ground, me)));

const tileHead = (name, count) => span('pph', span('', name), make('i', {}, String(count)));

export const titleRow = (name, count) =>
  make('div', { class: 'pptitle' }, make('h1', { tabindex: '-1' }, name), ...(count === null ? [] : [span('ppcount', String(count))]));

/** The Invite of a vacant place. Its id names what the sheet fills in. */
const fillButton = ({ country, slot }) => {
  const what = slot === LEADERSHIP ? 'leadership' : `${slotName(slot)} executive`;
  const button = control(`ppfill ppg-${slotGround(slot)}`, 'pp-invite', `${country}_${slot}_${slot === LEADERSHIP ? 0 : 'executive'}`, 'Invite');
  button.setAttribute('aria-label', `Invite ${what}, ${COUNTRY_NAMES[country]}`);
  return button;
};

/** What names the Invite beside somebody: the place, its leadership title by its number; `at` tells two of one role apart. */
const placeId = (country, { team, position }, at) => `${country}_${team}_${team === LEADERSHIP ? LEADERSHIP_TITLES.indexOf(position) : position}_${at}`;

/**
 * The Invite beside somebody who is named on a Structure page and is not on Rais, or "Invited" in its place while an
 * invite for them is open.
 */
function inviteButton(data, entry, country, slot, at) {
  if (!notOnRais(entry)) return [];
  const asked = invitedPlace(slot, entry.place);
  const open = inviteFor(data, country, slot, entry);
  if (open !== undefined) {
    const button = control('ppinv', 'pp-invited', open.id, 'Invited');
    button.setAttribute('aria-label', `Invited ${entry.name}`);
    button.setAttribute('data-at', placeId(country, asked, at));
    return [button];
  }
  if (!mayInviteTo(data, country, slot, entry.place)) return [];
  const button = control('ppinv', 'pp-invite', placeId(country, asked, at), 'Invite');
  button.setAttribute('aria-label', `Invite ${entry.name}`);
  button.setAttribute('data-first', firstNameOf(entry.name));
  if (asked.title !== undefined) button.setAttribute('data-title', asked.title);
  return [button];
}

const words = (name, line, ...more) => span('pptext', span('ppnm', name), ...(line === '' ? [] : [span('pprole', line)]), ...more);
const youPill = (entry, me) => (entry.key !== null && entry.key === me ? [span('tkpill ppyou', 'You')] : []);
const quietLine = (entry) => (notOnRais(entry) ? [span('ppquiet', 'Not on Rais yet')] : []);

/** One person of a team's list: a way to their page for somebody listed, words alone for somebody only named. */
function personRow(data, entry, view, at, headed) {
  const ground = slotGround(view.slot);
  const parts = [face(entry, 56, ground, data.me), words(entry.name, roleLine(entry.place, { region: !headed }), ...quietLine(entry))];
  if (entry.person !== undefined) return make('div', { class: 'pprow' }, control('ppopen', 'pp-person', entry.key, ...parts, ...youPill(entry, data.me)));
  // With an open invite the whole row leads to it.
  const open = inviteFor(data, view.country, view.slot, entry);
  if (open !== undefined) {
    const row = control('ppopen', 'pp-invited', open.id, ...parts, span('ppsent', 'Invited'));
    row.setAttribute('data-at', placeId(view.country, invitedPlace(view.slot, entry.place), at));
    return make('div', { class: 'pprow ppinvited' }, row);
  }
  return make('div', { class: notOnRais(entry) ? 'pprow ppgone' : 'pprow' }, make('div', { class: 'ppopen' }, ...parts), ...inviteButton(data, entry, view.country, view.slot, at));
}

const invitedRow = (invite, line) =>
  make(
    'div',
    { class: 'pprow ppinvited' },
    control('ppopen', 'pp-invited', invite.id, face({ key: null, name: invite.firstName, other: {} }, 56, '', null), words(invite.firstName, line), span('ppsent', 'Invited')),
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
    emblem,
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
  const one = (entry, at) => {
    const picture = face(entry, at === 0 ? 72 : 56, ground, data.me);
    if (at === 0) picture.classList.add('ppboss');
    const said = span('ppsaid', span('ppnm', ...twoLines(entry.name)), span('pprole', roleLine(entry.place)), ...quietLine(entry));
    return span('ppone', span('ppstage', picture), said);
  };
  const inside = view.top !== null ? [span('pptwo', ...view.all.map(one))] : view.vacant ? [emptyFace(72, view.invite), span('ppnm', 'Vacant')] : [];
  const cls = `pptile ppleads ppg-${ground}${view.all.length > 2 ? ' ppmany' : ''}`;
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
  const boss = top !== null ? face(top, 44, ground, data.me) : open && !invite ? emptyFace(44, false, 0.5) : null;
  boss?.classList.add('ppboss');
  // The Invite of a vacant place takes the line of the others.
  const { shown, more } = invite ? { shown: [], more: 0 } : moreFaces(view);
  const faces = [...(boss === null ? [] : [boss]), ...shown.map((entry) => face(entry, 28, ground, data.me)), ...(more === 0 ? [] : [moreBubble(more)])];
  const crew = faces.length === 0 ? [] : [span(shown.length === 0 ? 'ppcrew ppalone' : 'ppcrew', span('ppfaces', ...faces), ...(open ? [span('ppwho', 'Vacant')] : []))];
  const object = objectOf(view.slot);
  const tile = control(
    `pptile ppteam ppg-${ground}`,
    'pp-team',
    `${view.country}_${view.slot}`,
    tileHead(slotName(view.slot), view.count),
    ...(open && invite ? [span('ppwho', 'Vacant')] : []),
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

/** Whoever leads the team, large on its ground; the vacant place without anybody. */
function hero(data, view, inFoot) {
  const ground = slotGround(view.slot);
  const head = tileHead(slotName(view.slot), view.count);
  const cls = `pptile pphero ppg-${ground}${view.slot === LEADERSHIP ? ' ppchief' : ''}`;
  const { top } = view;
  const chief = view.slot === LEADERSHIP;
  const shown = (picture) => (chief ? picture : beside(view.slot, picture));
  if (top === null) {
    const vacant = view.vacant
      ? [shown(emptyFace(chief ? 144 : 136, view.invite)), span('ppbig', 'Vacant'), ...(view.slot === LEADERSHIP ? [] : [span('ppsub', `${slotName(view.slot)} Executive`)])]
      : [];
    const fill = view.invite && !inFoot ? [fillButton(view)] : [];
    return make('div', { class: fill.length > 0 ? 'ppcell ppfilling' : 'ppcell' }, make('div', { class: view.vacant ? cls : `${cls} ppbare` }, head, ...vacant), ...fill);
  }
  const inside = [
    head,
    shown(face(top, chief ? 256 : 136, ground, data.me)),
    span('ppbig', top.name),
    span('ppsub', roleLine(top.place, { short: false })),
    ...(notOnRais(top) ? [span('ppsub', 'Not on Rais yet')] : []),
  ];
  if (top.person !== undefined) return make('div', { class: 'ppcell' }, control(cls, 'pp-person', top.key, ...inside));
  const invite = inviteButton(data, top, view.country, view.slot, 0);
  return make('div', { class: invite.length > 0 ? 'ppcell ppfilling' : 'ppcell' }, make('div', { class: cls }, ...inside), ...invite);
}

/** A further leader, as a smaller tile. */
function secondTile(data, view, entry, at) {
  const ground = slotGround(LEADERSHIP);
  const inside = [face(entry, 112, ground, data.me), span('pptext', make('b', {}, entry.name), make('small', {}, roleLine(entry.place)), ...quietLine(entry))];
  if (entry.person !== undefined) return make('div', { class: 'ppcell' }, control(`pptile ppsecond ppg-${ground}`, 'pp-person', entry.key, ...inside));
  return make('div', { class: 'ppcell ppbeside' }, make('div', { class: `pptile ppsecond ppg-${ground}` }, ...inside), ...inviteButton(data, entry, view.country, view.slot, at));
}

/** The page of a team or of the leadership; `foot` is the Invite of a team nobody is in. */
export function teamNodes(data, country, slot) {
  const view = slotView(data, country, slot);
  const inFoot = view.invite && view.count === 0 && slot !== LEADERSHIP;
  // An invite that a name already says, on whichever page of the country, is not listed a second time.
  const named = new Set(everybody(data).flatMap((entry) => entry.places.filter((place) => place.country === country).map((place) => inviteFor(data, country, slotOf(place), { ...entry, place })?.id)));
  const invites = invitesIn(data, country, slot).filter((invite) => !named.has(invite.id));
  const list =
    slot === LEADERSHIP
      ? view.rest.map((entry, at) => secondTile(data, view, entry, at + 1))
      : groupsOf(view).map(({ region, people }) => {
          const rows = make('div', { class: 'pprows' }, ...people.map((entry) => personRow(data, entry, view, view.all.indexOf(entry), region !== null)));
          // A region and its people are one block, so that two columns never part them.
          return region === null ? rows : make('div', { class: 'ppgroup' }, make('h2', { class: 'ppregion' }, region), rows);
        });
  if (invites.length > 0) list.push(make('div', { class: 'pprows' }, ...invites.map((invite) => invitedRow(invite, roleOfInvite(invite)))));
  if (view.count === 0 && invites.length === 0) list.push(make('p', { class: 'ppnobody' }, 'Nobody here yet'));
  const nodes = [
    make('h1', { class: 'ppsr', tabindex: '-1' }, `${slotName(slot)}, ${COUNTRY_NAMES[country]}`),
    make('div', { class: 'ppsplit' }, hero(data, view, inFoot), make('div', { class: 'pplist' }, ...list)),
  ];
  const foot = inFoot ? [control('primary', 'pp-invite', fillButton(view).dataset.id, 'Invite')] : [];
  return { nodes, foot, count: view.count };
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
