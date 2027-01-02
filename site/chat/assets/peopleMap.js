// The People map of a country: UzSU Global, under it the leadership, under that the departments, each a round picture
// that opens in place into the people of its page. It reads the same views of peopleData.js as the tiles and the pages
// of the departments, and its rows are theirs. The lines are drawn from where the circles stand and are decoration. A
// name and a title reach the page as text only.

import { LEADERSHIP } from './formRules.js?v=e3201741fad0';
import { glyph, make } from './formSheet.js?v=b57ccf4131f3';
import { CALM_MS, CURVE } from './motion.js?v=dc7539ad5c6e';
import { branchesOf, COUNTRY_NAMES, EMBLEMS, firstNameOf, levelOf, notOnRais, roleLine, SLOT_OBJECTS, slotGround, slotName, slotView, teamsOf } from './peopleData.js?v=4d8fd014dec0';
import { emptyFace, face, headedRole, invitedRow, personRow, vacantRow, waitingInvites } from './peopleTiles.js?v=4415c12ca1a0';

const SVG_NS = 'http://www.w3.org/2000/svg';
const OPEN_MS = 250;
const SHUT_MS = 200;
/** The tiles' place taken by the map: each circle grows, one after another, and then the lines show. */
const GROW = { duration: 200, step: 20 };
const LINES = { duration: 120, delay: 200 };
/** From this width on, as for the rest of the page, the departments stand in one row and several may be open. */
export const WIDE_MAP = '(min-width: 1024px)';
/** Narrower than this the map is one column, its lines down the left side. */
const RAIL_PX = 272;
/** About what a letter takes of a name, of a role and of a region's heading, and the width of a phone's map. */
const NAME_PX = 8;
const ROLE_PX = 6.5;
const REGION_PX = 7.5;
const PHONE_MAP = 358;
/** Half the width of the neck a panel comes out of. */
const NECK_PX = 24;
const span = (cls, ...children) => make('span', cls === '' ? {} : { class: cls }, ...children);
const hidden = (node) => {
  node.setAttribute('aria-hidden', 'true');
  return node;
};
const control = (cls, action, id, ...children) => make('button', { class: cls, type: 'button', 'data-action': action, 'data-id': id }, ...children);
const list = (cls, ...items) => make('ul', { class: cls, role: 'list' }, ...items);
const item = (cls, ...children) => make('li', cls === '' ? {} : { class: cls }, ...children);
const peopleWord = (count) => (count === 1 ? 'person' : 'people');

/** A painted picture that leaves no box when it cannot be loaded. */
const picture = (cls, src) => {
  const image = make('img', { class: cls, src, alt: '', decoding: 'async' });
  image.addEventListener('error', () => image.remove());
  return image;
};

/** The landmark that stands before a country's title, the globe before Global's. */
export const landmark = (country) => [picture('ppmland', EMBLEMS[country])];

const circleOf = (data, view) => {
  const ground = slotGround(view.slot);
  const object = SLOT_OBJECTS[view.slot];
  // Without an object its first people stand in the circle.
  const art = object === undefined ? view.all.slice(0, 2).map((entry) => face(entry, 36, ground, data.me)) : [picture(`ppmobj ppmobj-${view.slot}`, object)];
  return hidden(span(`ppmmed ppg-${ground}${object === undefined ? ' ppmfaces' : ''}`, ...art));
};

/** What a department says of itself where its circle alone stands, as its tile does. */
const spoken = (view, mine) => {
  const { top } = view;
  const leader = top !== null ? [top.name, roleLine(top.place, { short: false }), ...(notOnRais(top) ? ['Not on Rais yet'] : [])] : view.vacant ? ['Vacant'] : [];
  return [slotName(view.slot), `${view.count} ${peopleWord(view.count)}`, ...leader, ...(mine ? ['You'] : [])].join(', ');
};

/** The circle of the leadership or of a team with its name: what opens it. */
function headOf(data, view) {
  const ground = slotGround(view.slot);
  const mine = view.all.some((entry) => entry.key !== null && entry.key === data.me);
  const lead = view.slot === LEADERSHIP;
  const edge = !lead && view.top !== null ? face(view.top, 26, ground, data.me) : view.vacant ? emptyFace(26, view.invite) : null;
  const button = control(
    'ppmnode',
    'pp-open',
    `${view.country}_${view.slot}`,
    circleOf(data, view),
    ...(edge === null ? [] : [hidden(span(`ppmedge ppg-${ground}`, edge))]),
    ...(mine ? [hidden(span('ppmyou', 'You'))] : []),
    span('ppmname', span('', slotName(view.slot)), ' ', span('ppmnum', make('i', {}, String(view.count)), glyph('chevron-down', 14))),
    hidden(span(`ppmneck ppg-${ground}`, glyph('chevron-down', 18))),
  );
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-label', spoken(view, mine));
  return button;
}

/** The first word of each name that only one person of the team has. */
const onlyOne = (entries) => {
  const firsts = entries.map((entry) => firstNameOf(entry.name));
  return new Set(firsts.filter((first) => firsts.indexOf(first) === firsts.lastIndexOf(first)));
};

/** A role as the map shows it: its first part, and what is left of it. An officer's or member's rank alone says nothing. */
function mapRole(place, line) {
  if (['officer', 'member'].includes(levelOf(place)) && /^(officer|member)$/i.test(line)) return ['', ''];
  const first = line.split(/ \/ |, also /)[0];
  return [first, line.slice(first.length)];
}
/** Its rest is said to a screen reader and not shown. */
const roleOn = ([first, rest]) => (rest === '' ? first : [span('', first), span('ppsr', rest)]);

/**
 * Whether the rows of people and the headings of regions fit two columns of a map `width` wide, a name and a role each on
 * one line. Judged by the words, so that it holds before anything is laid out.
 */
function fitTwo(width, rows, regions) {
  const column = (width - 32) / 2;
  // Beside the face of 36 and the spaces round it.
  const text = column - 52;
  return (
    rows.every(({ name, role }) => name.length * NAME_PX <= text && role.length * ROLE_PX <= text) &&
    regions.every((region) => region.split(/(?<=[\s-])/).every((word) => word.trim().length * REGION_PX <= column - 8))
  );
}

/**
 * The people of one team, in the order of its page: whoever leads it, the Head of Office, whoever has no region and
 * each region, then the open invites. On a phone a team's lower part stands in two columns under first names where all
 * of them are short; `width` is the map's.
 */
function panelOf(data, view, wide, width) {
  const ground = slotGround(view.slot);
  const lead = view.slot === LEADERSHIP;
  const { office, officers, regions } = branchesOf(view);
  const invites = waitingInvites(data, view.country, view.slot);
  const below = [...officers, ...regions.flatMap(({ people }) => people)];
  const roleOf = (entry) => mapRole(entry.place, roleLine(entry.place, { headed: true }));
  // Under its region's heading, a coordinator's role says nothing more.
  const roleThere = (entry) => {
    const line = roleLine(entry.place, { region: false, headed: true });
    return line === 'Regional Coordinator' ? ['', ''] : mapRole(entry.place, line);
  };
  const single = onlyOne(view.all);
  const shortened = (entry) => (single.has(firstNameOf(entry.name)) ? firstNameOf(entry.name) : entry.name);
  const words = (entry, [role]) => ({ name: `${shortened(entry)}${entry.key !== null && entry.key === data.me ? ' You' : ''}`, role });
  const paired =
    !lead &&
    officers.length + regions.length > 1 &&
    (wide
      ? regions.length > 1 || below.length > 12
      : fitTwo(
          width,
          [...officers.map((entry) => words(entry, roleOf(entry))), ...regions.flatMap(({ people }) => people.map((entry) => words(entry, roleThere(entry))))],
          regions.map(({ region }) => region),
        ));
  const nameOf = (entry) => {
    const first = shortened(entry);
    if (wide || !paired || first === entry.name) return entry.name;
    // The rest of the name is said to a screen reader and not shown.
    return [first, span('ppsr', entry.name.slice(entry.name.indexOf(first) + first.length))];
  };
  const row = (entry, size, role, shown = entry.name) => {
    const node = personRow(data, entry, view, size, roleOn(role), { shown, said: false });
    // One person may stand in two teams of a country: the press is told apart, so that it gets the focus back.
    node.querySelector('[data-action="pp-person"]')?.setAttribute('data-n', view.slot);
    // "You" goes in the line of the name, and under it where the two do not fit, so that no name is broken for it.
    const you = node.querySelector('.ppyou');
    if (you !== null) node.querySelector('.ppnm').append(' ', you);
    return node;
  };
  // Every face of a panel has one size.
  const size = wide ? 28 : 36;
  const head = [
    ...(view.top !== null ? [item('ppmboss', row(view.top, size, mapRole(view.top.place, roleLine(view.top.place, { short: false, headed: true }))))] : view.vacant ? [item('ppmboss', vacantRow(view, false, size))] : []),
    ...office.map((entry) => item('', row(entry, size, roleOf(entry)))),
  ];
  const rest = [
    ...officers.map((entry) => item('', row(entry, size, roleOf(entry), nameOf(entry)))),
    ...regions.map(({ region, people }) => item('ppmregion', make('h3', {}, region), list('', ...people.map((entry) => item('', row(entry, size, roleThere(entry), nameOf(entry))))))),
  ];
  const invited = (invite) => {
    const { team, position } = invite.place;
    const line = headedRole(invite);
    return item('', invitedRow(invite, team !== LEADERSHIP && ['officer', 'member'].includes(position) && /^(officer|member)$/i.test(line) ? '' : line, size));
  };
  const title = control('ppmtitle', 'pp-team', `${view.country}_${view.slot}`, span('', slotName(view.slot)), ' ', make('i', {}, String(view.count)), glyph('chevron', 16));
  title.setAttribute('aria-label', `${slotName(view.slot)}, ${view.count} ${peopleWord(view.count)}, open its page`);
  // The leadership is one list, side by side where there is room.
  const lists = lead ? [list('ppmpeople ppmleaders ppmhead', ...head, ...rest)] : [...(head.length > 0 ? [list('ppmpeople ppmhead', ...head)] : []), ...(rest.length > 0 ? [list(`ppmpeople ppmrest${paired ? ' ppmtwo' : ''}`, ...rest)] : [])];
  return make(
    'div',
    { class: `ppmpanel ppg-${ground}${paired ? ' ppmbroad' : ''}` },
    // The heading is the department's name, not what its button does.
    make('h2', { 'aria-label': slotName(view.slot) }, title),
    ...lists,
    ...(invites.length > 0 ? [list('ppmpeople', ...invites.map(invited))] : []),
    // A free place says by itself that nobody is there.
    ...(view.count === 0 && invites.length === 0 && !view.vacant ? [make('p', { class: 'ppmnobody' }, 'Nobody here yet')] : []),
  );
}

/* ---- the lines ---- */

const path = (cls, d) => {
  const node = document.createElementNS(SVG_NS, 'path');
  node.setAttribute('class', cls);
  node.setAttribute('d', d);
  return node;
};
const n = (value) => Math.round(value * 100) / 100;
/** Where a line at `x` leaves (`side` 1) or reaches (`side` -1) a circle. */
const rim = (x, circle, side) => circle.cy + side * (Math.sqrt(Math.max(0, circle.r ** 2 - (x - circle.cx) ** 2)) - 0.5);
/** What makes a circle and the panel that starts at `py` one shape. */
function neck({ cx, cy, r }, py, wide) {
  const [half, flare] = wide ? [20, 10] : [24, 14];
  const a = half + 8;
  const dy = Math.sqrt(Math.max(0, r ** 2 - a ** 2));
  const [l, rt, top] = [cx - half, cx + half, cy + r];
  return `M${n(cx - a)} ${n(cy + dy)}Q${n(l)} ${n(top)} ${n(l)} ${n(top + 7)}V${n(py - flare)}Q${n(l)} ${n(py)} ${n(l - flare)} ${n(py)}V${n(py + 2)}H${n(rt + flare)}V${n(py)}Q${n(rt)} ${n(py)} ${n(rt)} ${n(py - flare)}V${n(top + 7)}Q${n(rt)} ${n(top)} ${n(cx + a)} ${n(cy + dy)}Z`;
}

/**
 * The map of `country`, not yet on the page. `open` is the set of slots that stand open and is kept by the caller;
 * `scroller` is what scrolls it up and down, `filled` puts the pictures into what was drawn anew and `left` is where it
 * was scrolled sideways, null the first time. `shown()` draws it once it is on the page.
 */
export function mapView({ data, country, open, wide, scroller, reduced, filled, left, scrolledTo }) {
  const views = [slotView(data, country, LEADERSHIP), ...teamsOf(data, country)];
  for (const slot of [...open]) if (!views.some((view) => view.slot === slot)) open.delete(slot);
  // A phone has one open at a time.
  if (!wide) for (const slot of [...open].slice(1)) open.delete(slot);

  /** By slot: its view and its parts. */
  const parts = new Map(
    views.map((view) => {
      const button = headOf(data, view);
      const lead = view.slot === LEADERSHIP;
      const node = make('li', { class: `${lead ? 'ppmlead' : 'ppmdept'}`, 'data-slot': view.slot }, button);
      return [view.slot, { view, button, lead, node, box: null, panel: null, closed: 0, opened: 0 }];
    }),
  );
  const teams = views.slice(1);
  // Over a country stands Global, the way to its page; Global's own map starts at its leadership.
  const globe = country === 'Global' ? null : control('ppmglobe', 'pp-country', 'Global', picture('ppmemblem', EMBLEMS.Global), span('ppmname', 'UzSU Global', glyph('chevron', 16)));
  globe?.setAttribute('aria-label', 'UzSU Global');
  const departments = list('ppmteams', ...teams.map((view) => parts.get(view.slot).node));
  const leadership = parts.get(LEADERSHIP);
  leadership.node.append(departments);
  const svg = hidden(document.createElementNS(SVG_NS, 'svg'));
  svg.setAttribute('class', 'ppmlines');
  const world = make('div', { class: 'ppmworld' }, svg, list('ppmtree', globe === null ? leadership.node : item('ppmglobal', globe, list('', leadership.node))));
  const scroll = make('div', { class: 'ppmscroll' }, world);
  const peeks = wide
    ? teams.map((view) => {
        const button = control(`ppmpeek ppg-${slotGround(view.slot)}`, 'pp-peek', `${country}_${view.slot}`, glyph('back', 16), span('', slotName(view.slot)), glyph('chevron', 16));
        button.setAttribute('aria-label', `Show ${slotName(view.slot)}, ${view.count} ${peopleWord(view.count)}`);
        button.hidden = true;
        return [view.slot, button];
      })
    : [];
  const wrap = make('div', { class: `ppmap${wide ? ' ppm-wide' : ''}${teams.length > 4 ? ' ppm-many' : ''}`, role: 'group', 'aria-label': `Map of ${COUNTRY_NAMES[country]}` }, scroll, ...peeks.map(([, button]) => button));

  /**
   * So that what was pressed stays where it was: how far the map is moved right and down from where its layout puts it,
   * and the room added after it to scroll into.
   */
  const moved = { x: 0, y: 0 };
  const room = { x: 0, y: 0 };
  /** Ends the movement under way at once; null where nothing moves. */
  let finish = null;
  /** Whether the room changed while something moved. */
  let late = false;
  let observer = null;

  const shift = () => {
    world.style.left = `${n(moved.x)}px`;
    world.style.top = `${n(moved.y)}px`;
    world.style.paddingRight = `${n(room.x)}px`;
    wrap.style.paddingBottom = `${n(room.y)}px`;
  };

  /* ---- where everything stands ---- */

  const mount = (part) => {
    part.panel = panelOf(data, part.view, wide, wrap.offsetWidth || PHONE_MAP);
    part.box = make('div', { class: 'ppmbox' }, part.panel);
    part.node.insertBefore(part.box, part.lead ? departments : null);
    filled(part.box);
  };
  const unmount = (part) => {
    part.box?.remove();
    part.box = part.panel = null;
    part.under = null;
    Object.assign(part.node.style, { marginBottom: '', flex: '' });
    Object.assign(part.button.style, { width: '', marginLeft: '' });
  };

  const mark = () => {
    for (const [slot, part] of parts) {
      const isOpen = open.has(slot);
      part.node.classList.toggle('ppm-open', isOpen);
      part.button.classList.toggle('ppm-dim', !wide && open.size > 0 && !isOpen);
      part.button.setAttribute('aria-expanded', String(isOpen));
    }
  };

  const circleOfPart = (part) => part.button.firstElementChild;
  const circleHeight = (part) => circleOfPart(part).offsetHeight;
  /** The space between a circle and its panel: on a phone the panel also starts under what stands beside the circle. */
  const dropOf = (part) => {
    if (wide) return 22;
    if (part.lead || world.classList.contains('ppm-rail')) return 30;
    const beside = [...parts.values()].filter((other) => !other.lead && other !== part && other.node.offsetTop === part.node.offsetTop);
    return Math.max(40, ...beside.map((other) => other.node.offsetHeight - circleHeight(part) + 10));
  };

  /**
   * A column on a wide window widens with its panel. `under` is how far from the column's left the circle stands once
   * it is open: in the middle, except where that would put part of the panel outside the window.
   */
  const widen = (part) => {
    const under = part.under ?? part.opened / 2;
    const button = Math.min(part.closed, 2 * under, 2 * (part.opened - under));
    part.node.style.flex = `0 0 ${n(part.opened)}px`;
    Object.assign(part.button.style, { width: `${n(button)}px`, marginLeft: `${n(under - button / 2)}px` });
  };

  /** Lays an open panel where it stays. */
  const place = (part) => {
    if (part.box === null) return;
    const drop = dropOf(part);
    part.box.style.paddingTop = `${drop}px`;
    if (wide && !part.lead) widen(part);
    // On a phone a team's panel lies over the map, the width of both columns; any other one stands under its circle.
    const over = !wide && !part.lead && !world.classList.contains('ppm-rail');
    if (over) {
      const across = departments.getBoundingClientRect();
      const own = part.node.getBoundingClientRect();
      Object.assign(part.box.style, { marginTop: '', top: `${circleHeight(part)}px`, left: `${n(across.left - own.left)}px`, width: `${n(across.width)}px` });
    } else {
      // From the circle's lower edge, over the room of the name it no longer shows.
      Object.assign(part.box.style, { marginTop: `${circleHeight(part) - part.button.offsetHeight}px`, top: '', left: '', width: '' });
    }
    // The row makes room for a panel that lies over it.
    part.node.style.marginBottom = over ? `${n(Math.max(0, circleHeight(part) + drop + part.panel.offsetHeight + 12 - part.node.offsetHeight))}px` : '';
  };

  /* ---- the lines ---- */

  function draw() {
    const base = world.getBoundingClientRect();
    if (base.width === 0) return;
    const circle = (element) => {
      const r = element.getBoundingClientRect();
      return { cx: r.left - base.left + r.width / 2, cy: r.top - base.top + r.height / 2, r: r.width / 2, top: r.top - base.top, bottom: r.bottom - base.top, left: r.left - base.left, right: r.right - base.left, width: r.width };
    };
    const rail = world.classList.contains('ppm-rail');
    const medal = (part) => circle(part.button.firstElementChild);
    const top = medal(leadership);
    const under = leadership.box === null ? null : circle(leadership.box);
    const lines = [];
    if (globe !== null) lines.push(path('ppmspine ppg-lead', `M${n(top.cx)} ${n(circle(globe.firstElementChild ?? globe).bottom - 2)}V${n(top.top + 0.5)}`));
    const necks = [];
    for (const part of parts.values()) {
      if (part.panel === null) continue;
      const at = medal(part);
      necks.push(path(`ppmshape ppg-${slotGround(part.view.slot)}`, neck(at, part.panel.getBoundingClientRect().top - base.top, wide)));
    }

    const strand = (view, d) => {
      const node = path(`ppmstrand ppg-${slotGround(view.slot)}`, d);
      // The strands of the others step back behind an open department.
      const away = !wide && parts.get(view.slot).box === null && teams.some((other) => parts.get(other.slot).box !== null);
      node.style.opacity = `calc(1 - var(--ppm-fade) * ${away ? 1 : 0})`;
      return node;
    };
    if (rail) {
      // Down the left side, and from there into each circle.
      const x = 6;
      const across = teams.map((view, i) => ({ view, at: medal(parts.get(view.slot)), x: x + (teams.length - 1 - i) * 3.8 }));
      for (const [i, { view, at, x: lane }] of across.entries()) {
        const y0 = top.cy + (i - (teams.length - 1) / 2) * 3.8;
        const start = top.cx - Math.sqrt(Math.max(0, top.r ** 2 - (y0 - top.cy) ** 2)) + 0.5;
        lines.push(strand(view, `M${n(start)} ${n(y0)}H${n(lane + 8)}Q${n(lane)} ${n(y0)} ${n(lane)} ${n(y0 + 8)}V${n(at.cy - 8)}Q${n(lane)} ${n(at.cy)} ${n(lane + 8)} ${n(at.cy)}H${n(at.left + 0.5)}`));
      }
    } else if (wide) {
      // Out of the leadership side by side, then each to its column; the farther one turns higher, so that none cross.
      const from = teams.map((_, i) => top.cx + (i - (teams.length - 1) / 2) * 7);
      const ends = teams.map((view) => medal(parts.get(view.slot)));
      teams.forEach((view, i) => {
        const to = ends[i].cx;
        const way = Math.sign(to - from[i]);
        const inner = teams.filter((_, j) => Math.sign(ends[j].cx - from[j]) === way && (way > 0 ? from[j] < from[i] : from[j] > from[i]));
        const bus = ends[i].top - 22 - inner.length * 7;
        const y0 = under === null ? rim(from[i], top, 1) : Math.max(rim(from[i], top, 1), under.bottom - 0.5);
        const turn = Math.min(8, Math.abs(to - from[i]) / 2);
        const elbow = Math.abs(to - from[i]) < 1 ? '' : `V${n(bus - turn)}Q${n(from[i])} ${n(bus)} ${n(from[i] + way * turn)} ${n(bus)}H${n(to - way * turn)}Q${n(to)} ${n(bus)} ${n(to)} ${n(bus + turn)}`;
        lines.push(strand(view, `M${n(from[i])} ${n(y0)}${elbow}V${n(ends[i].top + 0.5)}`));
      });
    } else {
      // One bundle: those to the left circles on its left, to the right ones on its right, the outermost leaving first.
      const alone = teams.length % 2 === 1 ? teams.length - 1 : -1;
      const order = [...teams.filter((_, i) => i % 2 === 0 && i !== alone), ...(alone < 0 ? [] : [teams[alone]]), ...teams.filter((_, i) => i % 2 === 1).reverse()];
      const pitch = teams.length > 4 ? 3 : 3.8;
      for (const view of order) {
        const i = teams.indexOf(view);
        const at = medal(parts.get(view.slot));
        const x = top.cx + (order.indexOf(view) - (order.length - 1) / 2) * pitch;
        const y0 = under === null ? rim(x, top, 1) : Math.max(rim(x, top, 1), under.bottom - 0.5);
        if (i === alone) {
          lines.push(strand(view, `M${n(x)} ${n(y0)}V${n(rim(x, at, -1))}`));
          continue;
        }
        const way = i % 2 === 1 ? 1 : -1;
        const edge = at.cx - way * (at.r - 0.5);
        const end = x + way * 26;
        lines.push(strand(view, `M${n(x)} ${n(y0)}V${n(at.cy - 28)}C${n(x)} ${n(at.cy - 8)} ${n(x + way * 8)} ${n(at.cy)} ${n(end)} ${n(at.cy)}H${n(edge)}`));
      }
    }
    svg.replaceChildren(...lines, ...necks);
  }

  /* ---- sideways, on a wide window ---- */

  /** Shows what lies off each side: the edge fades there, and a department that is wholly gone stands at it by name. */
  function edges() {
    if (!wide) return;
    const view = scroll.getBoundingClientRect();
    const more = scroll.scrollWidth - scroll.clientWidth;
    scroll.classList.toggle('ppm-more-l', scroll.scrollLeft > 1);
    scroll.classList.toggle('ppm-more-r', more - scroll.scrollLeft > 1);
    // One row a side, in the clear band over the departments, where only lines run.
    const beside = { l: 0, r: 0 };
    const y = teams.length === 0 ? 0 : circleOfPart(parts.get(teams[0].slot)).getBoundingClientRect().top - wrap.getBoundingClientRect().top - 48;
    for (const [slot, button] of peeks) {
      const part = parts.get(slot);
      const shapes = [circleOfPart(part), ...(part.panel === null ? [] : [part.panel])].map((element) => element.getBoundingClientRect());
      const sight = Math.max(...shapes.map((r) => Math.min(r.right, view.right) - Math.max(r.left, view.left)));
      button.hidden = view.width === 0 || sight >= 40;
      if (button.hidden) continue;
      const side = shapes[0].left > view.left ? 'r' : 'l';
      button.classList.toggle('ppm-l', side === 'l');
      button.classList.toggle('ppm-r', side === 'r');
      Object.assign(button.style, { top: `${n(y)}px`, left: '', right: '', [side === 'l' ? 'left' : 'right']: `${n(beside[side])}px` });
      beside[side] += button.offsetWidth + 6;
    }
  }

  /** Where the map starts sideways: where it was left, else with UzSU Global in the middle. */
  let across = left;
  const measure = (part) => {
    part.opened = Math.max(part.closed, part.panel.offsetWidth);
  };

  /** Brings the map in line with the room it has. While something moves, that waits for its end. */
  function settle() {
    if (finish !== null) {
      late = true;
      return;
    }
    const width = wrap.offsetWidth;
    // Large text needs the one column as a narrow window does: the map's own size of 16px says how large it is.
    const large = Number.parseFloat(globalThis.getComputedStyle?.(wrap).fontSize) / 16 || 1;
    world.classList.toggle('ppm-rail', !wide && width > 0 && width < RAIL_PX * large);
    // A panel takes its size from its words.
    for (const part of parts.values()) {
      if (part.box === null) continue;
      measure(part);
      place(part);
    }
    if (wide && width > 0 && across === null) across = (scroll.scrollWidth - scroll.clientWidth) / 2;
    if (wide && across !== null) scroll.scrollLeft = across;
    draw();
    edges();
  }

  /* ---- opening and closing ---- */

  /** Where the circle stands in its opened column, so that the panel is in the window: `x` is the circle's middle. */
  const underFor = (part, x) => {
    const view = scroll.getBoundingClientRect();
    const middle = part.opened / 2;
    if (view.width === 0) return middle;
    // The neck takes 34px to each side of the circle's middle.
    const least = Math.max(34, x - (view.right - 12 - part.opened));
    const most = Math.min(part.opened - 34, x - view.left - 12);
    return Math.max(Math.min(middle, most), Math.min(least, part.opened - 34));
  };

  /** What `hold` moves each way. */
  const axes = [
    { axis: 'x', side: 'left', box: scroll, at: 'scrollLeft', full: 'scrollWidth', own: 'clientWidth' },
    { axis: 'y', side: 'top', box: scroller, at: 'scrollTop', full: 'scrollHeight', own: 'clientHeight' },
  ];

  /**
   * Keeps `circle` where it was on the screen. Down or to the right, it scrolls, into room added where there is none;
   * up or to the left, it scrolls back and moves the map where there is no further back to go.
   */
  const hold = (circle, was) => {
    for (const { axis, side, box, at, own } of axes) {
      // Measured after every move: moving the map or the room changes how far there is to scroll.
      const off = () => circle.getBoundingClientRect()[side] - was[side];
      let rest = off();
      if (Math.abs(rest) < 0.5) continue;
      if (rest > 0 && moved[axis] > 0) {
        moved[axis] -= Math.min(rest, moved[axis]);
        shift();
        rest = off();
      }
      box[at] += rest;
      rest = off();
      if (rest >= 1) {
        // A window more than is needed: what is shorter than its window has nothing to scroll until it outgrows it.
        room[axis] += rest + box[own];
        shift();
        box[at] += rest;
      } else if (rest <= -1) {
        moved[axis] -= rest;
        shift();
      }
    }
  };

  /** Gives back the room that is no longer scrolled into. */
  const trim = () => {
    for (const { axis, box, at, full, own } of axes) {
      if (room[axis] === 0) continue;
      room[axis] = Math.max(0, Math.min(room[axis], box[at] + box[own] - (box[full] - room[axis])));
      shift();
    }
  };

  /* ---- the movement ---- */

  /** The circle an element travels with. */
  const anchors = () => [
    ...(globe === null ? [] : [[globe, globe]]),
    [leadership.button, circleOfPart(leadership)],
    ...teams.map((view) => [parts.get(view.slot).node, circleOfPart(parts.get(view.slot))]),
  ];
  const clipOf = (panel) => {
    const clip = globalThis.getComputedStyle?.(panel).clipPath;
    return clip === undefined || clip === '' || clip === 'none' ? null : clip;
  };
  /** A panel cut down to its neck under the circle at `x`, and its whole but for what is below the window. */
  const necked = (box, x) => `inset(0px ${n(Math.max(0, box.width - x - NECK_PX))}px ${n(box.height)}px ${n(Math.max(0, x - NECK_PX))}px round 24px)`;
  const uncovered = (box) => `inset(0px 0px ${n(Math.max(0, box.bottom - scroller.getBoundingClientRect().bottom))}px 0px round 24px)`;

  /** A panel that closes stays where it was, out of reach, while it goes back into its neck. */
  const leave = (panel, box, base) => {
    for (const node of [panel, ...panel.querySelectorAll('[data-action]')]) node.removeAttribute('data-action');
    panel.classList.add('ppmghost');
    panel.inert = true;
    panel.setAttribute('aria-hidden', 'true');
    Object.assign(panel.style, { left: `${n(box.left - base.left)}px`, top: `${n(box.top - base.top)}px`, width: `${n(box.width)}px`, minWidth: `${n(box.width)}px`, maxWidth: `${n(box.width)}px`, marginLeft: '0' });
    world.append(panel);
  };

  /**
   * Moves the map from how it stood, `was`, to how it stands now: circles travel, a panel that opens is uncovered from
   * its neck, one that closes goes back into it and the lines fade over. Only transform, opacity and clip-path move.
   */
  function travel(was, opening, shutting) {
    const calm = reduced();
    const duration = opening === null ? SHUT_MS : OPEN_MS;
    const runs = [];
    const run = (node, frames, ms = duration, more = {}) => runs.push(node.animate(frames, { duration: calm ? CALM_MS : ms, easing: calm ? 'linear' : CURVE, ...more }));
    const middle = (rect) => rect.left + rect.width / 2;
    const shift = (x, y) => `translate(${n(x)}px,${n(y)}px)`;
    // Everything is read before anything moves.
    const base = world.getBoundingClientRect();
    const now = new Map(anchors().map(([node, circle]) => [node, circle.getBoundingClientRect()]));
    const box = opening === null ? null : opening.panel.getBoundingClientRect();
    const under = opening === null ? null : circleOfPart(opening).getBoundingClientRect();
    const targets = shutting.map(({ part }) => circleOfPart(part).getBoundingClientRect());
    if (!calm) {
      for (const [node, from] of was.circles) {
        const to = now.get(node);
        const [x, y] = [middle(from) - middle(to), from.top - to.top];
        if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5) continue;
        const frames = [{ transform: shift(x, y) }, { transform: shift(0, 0) }];
        run(node, frames);
        if (node === leadership.button && leadership.box !== null && leadership !== opening) run(leadership.box, frames);
      }
    }
    // The old drawing of the lines goes as the new one comes.
    const lines = was.lines;
    lines.classList.add('ppmghost');
    Object.assign(lines.style, { left: `${n(was.base.left - base.left)}px`, top: `${n(was.base.top - base.top)}px`, width: `${n(was.base.width)}px`, height: `${n(was.base.height)}px` });
    world.insertBefore(lines, svg);
    run(lines, [{ opacity: 1 }, { opacity: 0 }], duration, { fill: 'forwards' });
    run(svg, [{ opacity: 0 }, { opacity: 1 }]);
    if (opening !== null) run(opening.panel, calm ? [{ opacity: 0 }, { opacity: 1 }] : [{ clipPath: necked(box, middle(under) - box.left) }, { clipPath: uncovered(box) }]);
    shutting.forEach(({ panel, box: from, circle, clip }, at) => {
      leave(panel, from, base);
      // It follows its circle while it goes.
      const frames = calm
        ? [{ opacity: 1 }, { opacity: 0 }]
        : [
            { transform: shift(0, 0), clipPath: clip ?? uncovered(from) },
            { transform: shift(middle(targets[at]) - middle(circle), targets[at].top - circle.top), clipPath: necked(from, middle(circle) - from.left) },
          ];
      run(panel, frames, SHUT_MS, { fill: 'forwards' });
    });
    const ghosts = [lines, ...shutting.map(({ panel }) => panel)];
    wrap.classList.add('ppm-moving');
    const end = () => {
      if (finish !== end) return;
      finish = null;
      for (const animation of runs) animation.cancel();
      for (const node of ghosts) node.remove();
      wrap.classList.remove('ppm-moving');
      trim();
      edges();
      if (late) settle();
      late = false;
    };
    finish = end;
    // A run that is cancelled is over without this.
    void Promise.all(runs.map((animation) => animation.finished)).then(end, () => {});
  }

  function toggle(button, animate) {
    const part = [...parts.values()].find((each) => each.button === button);
    if (part === undefined) return;
    const moving = animate && typeof wrap.animate === 'function';
    const opening = !open.has(part.view.slot);
    const closing = opening ? (wide ? [] : [...open].map((slot) => parts.get(slot))) : [part];
    // How it stands on the screen now, a movement under way and all: the next one sets out from there.
    const was = moving
      ? {
          circles: new Map(anchors().map(([node, circle]) => [node, circle.getBoundingClientRect()])),
          lines: svg.cloneNode(true),
          base: world.getBoundingClientRect(),
          shutting: closing.filter((each) => each.panel !== null).map((each) => ({ part: each, panel: each.panel, box: each.panel.getBoundingClientRect(), circle: circleOfPart(each).getBoundingClientRect(), clip: clipOf(each.panel) })),
        }
      : null;
    const circle = circleOfPart(part);
    const held = circle.getBoundingClientRect();
    finish?.();
    for (const each of closing) {
      if (each.box?.contains(document.activeElement)) button.focus({ preventScroll: true });
      open.delete(each.view.slot);
      unmount(each);
    }
    if (opening) {
      open.add(part.view.slot);
      part.closed = part.node.offsetWidth;
      mount(part);
    }
    mark();
    if (opening) {
      measure(part);
      if (wide && !part.lead) part.under = underFor(part, held.left + held.width / 2);
    }
    for (const each of parts.values()) place(each);
    hold(circle, held);
    if (wide) across = scroll.scrollLeft;
    draw();
    if (moving) travel(was, opening ? part : null, was.shutting);
    else {
      trim();
      edges();
    }
  }

  /** The map comes in where the tiles were: its circles grow one after another and the lines come last. */
  function enter() {
    if (typeof wrap.animate !== 'function') return;
    const circles = [...(globe === null ? [] : [globe.firstElementChild]), circleOfPart(leadership), ...teams.map((view) => circleOfPart(parts.get(view.slot)))];
    if (!reduced()) {
      circles.forEach((node, at) =>
        node.animate([{ opacity: 0, transform: 'scale(.92)' }, { opacity: 1, transform: 'scale(1)' }], { duration: GROW.duration, delay: at * GROW.step, easing: CURVE, fill: 'backwards' }),
      );
      svg.animate([{ opacity: 0 }, { opacity: 1 }], { ...LINES, easing: 'linear', fill: 'backwards' });
    }
  }

  return {
    nodes: [wrap],
    toggle,
    settle,
    enter,
    /** Once it is on the page: what was open stands open, and it is drawn. */
    shown() {
      for (const slot of open) {
        const part = parts.get(slot);
        part.closed = part.node.offsetWidth;
        mount(part);
      }
      mark();
      settle();
      scroll.addEventListener('scroll', () => {
        across = scroll.scrollLeft;
        scrolledTo(across);
        edges();
      });
      if (typeof globalThis.ResizeObserver === 'function') {
        observer = new globalThis.ResizeObserver(() => settle());
        for (const element of [wrap, departments, world]) observer.observe(element);
      }
    },
    /** Scrolled up or down: room made above the map is given back once it is out of sight. */
    scrolled() {
      if (moved.y <= 0 || finish !== null || scroller.scrollTop - moved.y < wrap.offsetTop) return;
      const to = scroller.scrollTop - moved.y;
      moved.y = 0;
      shift();
      scroller.scrollTop = to;
    },
    /** Brings a department that is off one side to the middle. */
    reveal(id) {
      const part = parts.get(id.slice(id.indexOf('_') + 1));
      if (part === undefined) return;
      const view = scroll.getBoundingClientRect();
      const own = part.node.getBoundingClientRect();
      scroll.scrollTo({ left: scroll.scrollLeft + own.left + own.width / 2 - view.left - view.width / 2, behavior: reduced() ? 'auto' : 'smooth' });
      part.button.focus({ preventScroll: true });
    },
    dispose() {
      // Nothing of it is on the page any more, so nothing is left to bring in line.
      finish = null;
      observer?.disconnect();
    },
  };
}
