// The "@" list, the "/" list and the chips of the message field: what the text before the caret asks for and what the
// lists hold, then the part of the page that shows it. A pick carries kind and id, or the words of a search. A name the
// server told is shown and never sent, stored or logged.

import { el, feedbackWords, icon, reloadButton, reloading } from './common.js?v=7b3fe16f990a';
import { openLink, webAddress } from './links.js?v=b84a66fccd49';
import { mount } from './markdown.js?v=c06235b31d11';
import { takeOff } from './motion.js?v=dc7539ad5c6e';

export { feedbackWords };

export const MAX_PICKS = 5;
export const PICKS_FULL = `Up to ${MAX_PICKS} in one message`;
const MAX_ROWS = 8;
const CUT = 24;
/** The longest search the server takes. */
const MAX_QUERY_CHARS = 100;
/** How long a changed query rests before it is asked. */
const REST_MS = 100;
const SLOW_MS = 300;
const EXIT_MS = 100;
/** The names the server keeps for a skill of one's own. */
const SKILL_NAME = /^[\p{L}\p{M}\p{N}_-]{1,24}$/u;
/** An unseen mark that opens the tag of a chosen kind in the field. */
export const MARK = '\u2063';

/** `name` heads the things found; everything that names the kind itself reads `one`. */
const KINDS = {
  person: { name: 'People', one: 'Person', icon: 'person', hint: 'name' },
  page: { name: 'Pages', one: 'Page', icon: 'page', hint: 'title' },
  runbook: { name: 'Runbooks', one: 'Runbook', icon: 'book', hint: 'title' },
  team: { name: 'Teams', one: 'Team', icon: 'team', hint: 'name' },
  group: { name: 'Groups', one: 'Group', icon: 'chat', hint: 'name' },
  // Named from its own page only; the list never offers one.
  task: { name: 'Tasks', one: 'Task', icon: 'tasks', hint: 'title' },
};

const isKind = (kind) => typeof kind === 'string' && Object.hasOwn(KINDS, kind);
const cut = (text) => (text.length > CUT ? `${text.slice(0, CUT - 1).trimEnd()}…` : text);
export const tagText = (kind) => `${MARK}\u00a0\u00a0\u00a0\u00a0${KINDS[kind].one}`;
/** The words of a search as the server compares them. */
const plainWords = (words) => words.trim().replace(/\s+/g, ' ');
/** A pick and the row that offers it share this; a page and a runbook of one id are the same. */
const keyOf = (pick) => (pick.search !== undefined ? `search:${pick.kind ?? ''}:${plainWords(pick.search)}` : `${pick.kind === 'runbook' ? 'page' : pick.kind}:${pick.id}`);
const sent = (pick) =>
  pick.search !== undefined ? { search: pick.search, ...(pick.kind === undefined ? {} : { kind: pick.kind }) } : { kind: pick.kind, id: pick.id };

/** What a send and a kept draft carry: kind and id, or the words searched for. Undefined when there is nothing. */
export const pickBody = (picks) => (picks === undefined || picks.length === 0 ? undefined : picks.map(sent));

/** Several lists of picks as one, each thing once and in order. */
export function joinPicks(...lists) {
  const all = new Map();
  for (const pick of lists.flatMap((list) => list ?? [])) if (!all.has(keyOf(pick))) all.set(keyOf(pick), pick);
  return [...all.values()];
}

/** Whether one message can name `pick` beside `picks`, or does already. */
export const roomFor = (picks, pick) => joinPicks(picks, [pick]).length <= MAX_PICKS;

/** The picks a reply or the history names, as the page may show them; anything else is left out. */
export function readPicks(value) {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (item === null || typeof item !== 'object') return [];
    const kind = isKind(item.kind) ? item.kind : undefined;
    if (typeof item.search === 'string') return [{ search: item.search, ...(kind === undefined ? {} : { kind }) }];
    if (kind === undefined || typeof item.id !== 'string') return [];
    const pick = { kind, id: item.id };
    if (item.gone === true) return [{ ...pick, gone: true }];
    if (item.unchecked === true) return [{ ...pick, unchecked: true }];
    if (item.namesake === true) pick.namesake = true;
    for (const field of ['name', 'second', 'role', 'team', 'country', 'url', 'quote']) if (typeof item[field] === 'string' && item[field] !== '') pick[field] = item[field];
    return [pick];
  });
}

/** A question's row once its send is answered: the picks the server shows, and how many it left out. */
export function answeredPicks(row, mine, told, dropped) {
  if (mine === undefined) return row;
  const places = Array.isArray(dropped) ? dropped : [];
  const shown = readPicks(told);
  const picks = shown.length > 0 ? shown : mine.filter((_, place) => !places.includes(place));
  return { ...row, ...(picks.length > 0 ? { mentions: picks } : {}), ...(places.length > 0 ? { dropped: places.length } : {}) };
}

/** What stands behind a name. A long one keeps room for its first letters, so two people of one long name still differ. */
const secondClass = (name, words) => (words.length > 6 ? `${name} long` : name);

/** What a chip shows. `others` are the names beside it: namesakes carry what tells them apart. */
export function chipView(pick, others = []) {
  if (pick.search !== undefined) {
    return { icon: 'search', name: `“${pick.search}”`, short: `“${cut(pick.search)}”`, scope: pick.kind === undefined ? '' : KINDS[pick.kind].one };
  }
  if (pick.gone === true) return { icon: 'alert', name: 'No longer listed', short: 'No longer listed', scope: '' };
  // A draft brought back after a reload keeps no name, and a group that could not be checked has none.
  const name = pick.name ?? KINDS[pick.kind].one;
  const shared = pick.namesake === true || others.filter((other) => other === pick.name).length > 1;
  return { icon: KINDS[pick.kind].icon, name, short: cut(name), scope: shared ? (pick.second ?? pick.role ?? '') : '' };
}

/** The question's chips, above its words. */
export function pickRow(row) {
  const picks = row.mentions;
  if (picks === undefined || picks.length === 0) return [];
  const names = picks.map((pick) => pick.name);
  // The quote over the words is labelled with its page, which needs no chip as well.
  const named = (pick) => Boolean(row.reply?.quote) && pick.id === row.reply.page && pick.name !== undefined && pick.gone !== true;
  const shown = picks.map((pick, at) => ({ pick, at })).filter(({ pick }) => !named(pick));
  if (shown.length === 0) return [];
  return [
    el(
      'div',
      { class: 'mt' },
      ...shown.map(({ pick, at }) => {
        const view = chipView(pick, names);
        return el(
          'button',
          {
            type: 'button',
            class: pick.gone === true ? 'mp gone' : 'mp',
            id: `mp-${row.id}-${at}`,
            'data-action': 'pick-card',
            'data-id': String(row.id),
            'aria-expanded': 'false',
          },
          icon(view.icon, 16),
          el('span', { class: 't' }, view.short),
          ...(view.scope === '' ? [] : [el('span', { class: secondClass('s', view.scope) }, view.scope)]),
        );
      }),
    ),
  ];
}

/** The one calm line under a question whose picks were left out. */
export function droppedLine(row) {
  if (!(row.dropped > 0)) return [];
  const line = row.dropped === 1 ? 'One of those is no longer there, so Rais left it out.' : 'Some of those are no longer there, so Rais left them out.';
  return [el('p', { class: 'left' }, line)];
}

/**
 * The words after an "@" at the start or after a space, up to the caret; null when it is ordinary text: an address, a
 * space after "@", a sentence mark, more than 40 characters or a fifth word.
 */
function mentionAt(before) {
  const found = /(^|\s)@([^@\n]*)$/.exec(before);
  if (found === null) return null;
  const words = found[2];
  if (/^\s/.test(words) || words.length > 40 || words.trim().split(/\s+/).length > 4 || /[?!,;]|\.\s/.test(words)) return null;
  return { at: found.index + found[1].length, q: words.trim() };
}

/** What the text before the caret asks for: the skills, a mention, or a search inside the chosen kind `tag`. */
export function askOf(value, caret, tag = null) {
  if (tag !== null) {
    const at = value.indexOf(MARK);
    const end = at + tagText(tag).length;
    return at < 0 || caret < end ? null : { type: 'in', kind: tag, at, q: value.slice(end, caret).trim() };
  }
  const before = value.slice(0, caret);
  // Words for the feedback form are not the start of a skill.
  if (feedbackWords(value) !== null && !/^\/feedback$/i.test(value)) return null;
  const slash = /^\/([^\n]*)$/.exec(before);
  if (slash !== null) return { type: 'slash', at: 0, q: slash[1] };
  const mention = mentionAt(before);
  return mention === null ? null : { type: 'at', ...mention };
}

/** The message in a field: without the tag of a chosen kind and what is typed under it. */
export function wordsOf(value) {
  const at = value.indexOf(MARK);
  return at < 0 ? value : value.slice(0, at);
}

const kindRow = (kind, group) => ({ type: 'kind', kind, name: KINDS[kind].one, icon: KINDS[kind].icon, group });
const thingRow = (row, group) => ({
  type: 'thing',
  pick: {
    kind: row.kind,
    id: row.id,
    name: row.name,
    ...(typeof row.second === 'string' ? { second: row.second } : {}),
    ...(row.namesake === true ? { namesake: true } : {}),
  },
  name: row.name,
  say: KINDS[row.kind].one,
  icon: KINDS[row.kind].icon,
  meta: row.second ?? '',
  group,
});
export const searchRow = (words, kind) => ({
  type: 'search',
  pick: { search: words, ...(kind === null ? {} : { kind }) },
  name: `Search for “${words}”`,
  icon: 'search',
  meta: kind === null ? '' : KINDS[kind].one,
});
const tooLong = (words) => plainWords(words).length > MAX_QUERY_CHARS;
/** "Search for ...", unless there is nothing to look for, too much of it, or the same search is picked already. */
function searchRows(q, kind, picks) {
  if (q === '' || tooLong(q)) return [];
  const row = searchRow(q, kind);
  return picks.some((pick) => keyOf(pick) === keyOf(row.pick)) ? [] : [row];
}

/**
 * The rows of one answer of `mentions`. A bare "@" shows the recent picks and then the kinds; typed words show the
 * matching kinds, the things under a heading each and "Search for" last. What is already picked is left out.
 */
export function mentionItems(body, { q, kind }, picks = []) {
  const taken = new Set(picks.map(keyOf));
  const things = (Array.isArray(body?.rows) ? body.rows : []).filter(
    (row) => isKind(row?.kind) && typeof row.id === 'string' && typeof row.name === 'string' && !taken.has(keyOf(row)),
  );
  const kinds = kind === null ? (Array.isArray(body?.kinds) ? body.kinds : []).map((item) => (typeof item === 'string' ? item : item?.kind)).filter(isKind) : [];
  const search = searchRows(q, kind, picks);
  if (kind !== null) return [...things.slice(0, MAX_ROWS - search.length).map((row) => thingRow(row)), ...search];
  if (q === '') return [...things.slice(0, 3).map((row) => thingRow(row, 'Recent')), ...kinds.map((item) => kindRow(item, ''))].slice(0, MAX_ROWS);
  const head = kinds.map((item) => kindRow(item, ''));
  const found = things.slice(0, MAX_ROWS - 1 - head.length);
  const order = [...new Set(found.map((row) => row.kind))];
  return [...head, ...order.flatMap((item) => found.filter((row) => row.kind === item).map((row) => thingRow(row, KINDS[item].name))), ...search];
}

const typedName = (words) => words.normalize('NFC').toLowerCase();

/**
 * The skills of the "/" list: those whose name starts with what follows the slash, or whose sentence, title or line has
 * a word that does. A skill without a title is the person's own.
 */
export function skillItems(skills, q) {
  const wanted = typedName(q);
  const says = (words) => typeof words === 'string' && ` ${typedName(words)}`.includes(` ${wanted}`);
  return skills
    .filter((skill) => wanted === '' || skill.name.startsWith(wanted) || [skill.text, skill.title, skill.line].some(says))
    .map((skill) => {
      const own = skill.title === undefined;
      return { type: 'skill', skill, own, name: `/${skill.name}`, meta: (own ? skill.text : skill.line) ?? '', group: own ? 'Yours' : 'Built in' };
    });
}

/** The commands the page answers itself by opening a page or the list: nothing of them is sent. The server keeps their names, `also` included, from skills. */
export const PAGE_COMMANDS = [
  { name: 'feedback', line: 'Give feedback' },
  { name: 'my_feedback', also: ['my-feedback', 'cases', 'my-cases', 'my_cases', 'mycases'], line: 'My feedback', was: 'Your feedback' },
  { name: 'memory', also: ['my-memory'], line: 'Memory', was: 'What Rais remembers' },
  { name: 'chat', also: ['new-chat'], line: 'New chat' },
  { name: 'routines', also: ['my-routines'], line: 'Routines' },
  { name: 'reminders', line: 'Reminders' },
  { name: 'settings', line: 'My profile' },
  { name: 'skills', also: ['my-skills', 'my_skills', 'commands'], line: 'Skills', was: 'Everything Rais can do' },
];

/** The page's own commands in the "/" list, of those in `open`. Routines and Reminders have their place under the list, and `/skills` is the list itself. */
export function pageItems(open, q) {
  const wanted = typedName(q);
  return PAGE_COMMANDS.filter(({ name, also = [], line, was = '' }) => {
    if (!open.includes(name) || name === 'routines' || name === 'reminders' || (name === 'skills' && wanted === '')) return false;
    // `was` is the line of before the places got one name each, whose words still find the command.
    return wanted === '' || [name, ...also].some((word) => word.startsWith(wanted)) || [line, was].some((words) => ` ${typedName(words)}`.includes(` ${wanted}`));
  }).map(({ name, line }) => ({ type: 'page', page: name, name: `/${name}`, meta: line, group: 'Built in' }));
}

/** The page command a text is, of those in `open`; null for any other text, one with words behind the command included. */
export function pageCommand(open, value) {
  const typed = /^\s*\/(\S+)\s*$/.exec(value)?.[1];
  const found = typed === undefined ? undefined : PAGE_COMMANDS.find(({ name, also = [] }) => [name, ...also].includes(typedName(typed)));
  return found !== undefined && open.includes(found.name) ? found.name : null;
}

/** The rows of the "/" list with the one whose exact name was typed first, its group ahead of the other. */
export function exactFirst(list, q) {
  const wanted = typedName(q).trim();
  const exact = list.find((row) => (row.type === 'skill' && row.skill.name === wanted) || (row.type === 'page' && pageCommand([row.page], `/${wanted}`) === row.page));
  if (exact === undefined) return list;
  const rest = list.filter((row) => row !== exact);
  return [exact, ...rest.filter((row) => row.group === exact.group), ...rest.filter((row) => row.group !== exact.group)];
}

/** The "/name" a message begins with, followed by nothing or a space; null where it begins otherwise. */
export const commandStart = (text) => /^\/\S+(?=\s|$)/.exec(text)?.[0] ?? null;

/** The skill of the list that a message begins with; a command is read without regard to case. */
export function skillStarting(skills, text) {
  const name = commandStart(text)?.slice(1).toLowerCase();
  return name === undefined ? undefined : skills?.find((skill) => skill.name === name);
}

/** A name for a skill made of a sent message: its longest word, numbered where `skills` has the name; "" without a word. */
export function suggestedName(text, skills) {
  const words = text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const longest = words.reduce((best, word) => ([...word].length > [...best].length ? word : best), '');
  const base = [...longest].slice(0, 16).join('');
  if (base === '') return '';
  let name = base;
  for (let at = 2; skills.some((skill) => skill.name === name); at += 1) name = `${base}${at}`;
  return name;
}

// The page

const SVG = 'http://www.w3.org/2000/svg';

function make(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) if (value !== undefined && value !== false) node.setAttribute(name, value === true ? '' : String(value));
  node.append(...children.filter((child) => child !== null));
  return node;
}

function glyph(name, size = 20) {
  const spec = icon(name, size);
  const node = document.createElementNS(SVG, 'svg');
  for (const [attr, value] of Object.entries(spec.attrs)) node.setAttribute(attr, value);
  const use = document.createElementNS(SVG, 'use');
  use.setAttribute('href', `#i-${name}`);
  node.append(use);
  return node;
}

/** The name with the start of the word that matches what was typed marked. */
function marked(name, q) {
  const at = q === '' ? -1 : ` ${name.toLowerCase()}`.indexOf(` ${q.toLowerCase()}`);
  if (at < 0) return [name];
  return [name.slice(0, at), make('mark', {}, name.slice(at, at + q.length)), name.slice(at + q.length)];
}

const touch = () => globalThis.matchMedia?.('(pointer:coarse)').matches === true;

/** A command's name with the start that was typed marked. */
function command(name, q) {
  const typed = typedName(q);
  if (typed === '' || !name.startsWith(`/${typed}`)) return [name];
  return [make('mark', {}, name.slice(0, typed.length + 1)), name.slice(typed.length + 1)];
}

/** The "/" list: a grid, so that a row of one's own can carry its pencil. "New skill" stays under the rows that scroll. */
function commandGrid(list, q) {
  const rows = list.map((item, at) => {
    const words =
      item.type === 'new'
        ? [glyph('plus'), make('span', { class: 'n' }, item.name)]
        : item.type === 'routines' || item.type === 'reminders'
          ? [glyph(item.type === 'routines' ? 'clock' : 'bell'), make('span', { class: 'n' }, item.name), make('span', { class: 'to' }, glyph('chevron', 16))]
          : [make('span', { class: 'n cm' }, ...command(item.name, q)), make('span', { class: 'd' }, item.meta)];
    const pencil = item.own
      ? make('div', { role: 'gridcell' }, make('button', { type: 'button', class: 'rowbtn', id: `at-e${at}`, 'data-edit': at, tabindex: '-1', 'aria-label': `Edit ${item.name}` }, glyph('edit')))
      : null;
    const cell = make('div', { class: 'opt', role: 'gridcell', id: `at-o${at}`, 'data-i': at }, ...words);
    return { item, node: make('div', { class: 'optrow', role: 'row', 'aria-selected': 'false' }, cell, pencil) };
  });
  const under = (name) => rows.filter(({ item }) => item.group === name).map(({ node }) => node);
  // In the order of the list, which the arrows and the marked row follow.
  const groups = [...new Set(list.map((item) => item.group).filter((group) => group !== undefined))]
    .map((name) => ({ name, held: under(name) }))
    .filter(({ held }) => held.length > 0)
    .map(({ name, held }) => make('div', { role: 'rowgroup', 'aria-label': name }, make('div', { class: 'glabel', 'aria-hidden': 'true' }, name), ...held));
  const adds = rows.filter(({ item }) => ['routines', 'reminders', 'new'].includes(item.type)).map(({ node }) => node);
  return make(
    'div',
    { role: 'grid', id: 'at-list', 'aria-label': 'Commands' },
    groups.length === 0 ? null : make('div', { class: 'scroll', role: 'presentation', tabindex: '-1' }, ...groups),
    adds.length === 0 ? null : make('div', { class: 'atfoot', role: 'rowgroup' }, ...adds),
  );
}

/**
 * The lists and chips of the composer. `closed()` says that no list may show now; `run(text)` sends a skill's message as
 * it is; `changed()` hears a change of the field or the chips that the page did not type; `question(id)` is a row of the
 * chat on screen; `pages()` names the page commands open now and `openPage(name)` answers one; `openSkill(seed)` is asked for the sheet of a skill: an own one with its id, name and text, or a new
 * one, with the name typed when no skill matched it.
 */
export function mentionBox({ root, composer, pill, text, attach, msgs, calls, say, closed, run, changed, question, webApp, closeMenu, layers, openSkill, pages, openPage, skillsRead }) {
  let picks = [];
  let tag = null;
  /** The skill whose `start` was put into the field, while the field still begins with it. */
  let stem = null;
  let dismissed = null;
  let active = null;
  /** Whether an arrow has chosen a row since the field last changed. */
  let arrowed = false;
  /** The page commands that answer when typed. Routines and New chat do so where no list offers them, as in a thread. */
  const typable = () => [...pages(), 'chat', 'routines'];
  /** Whether the keyboard stands on the pencil of the marked row. */
  let onPencil = false;
  let items = [];
  /** Whether the list on screen is one that could not be read. */
  let broken = false;
  /** The answer on screen, kept apart from the one being asked for. */
  let answer = null;
  let asked = null;
  let askedKind = null;
  let seq = 0;
  let pending = false;
  let slow = false;
  let stale = false;
  let skills = null;
  let panel = null;
  let panelKind = null;
  let card = null;
  let told = '';
  let members = null;
  let learning = null;
  let drawnPicks = [];
  let drawn = '';
  /** Ends the turning of the button under a failed list; null while nothing is asked again. */
  let settle = null;
  // The skills last read, by which the field and the sent messages know a command also while the list is closed.
  let named = null;
  let namesAsked = false;
  let reading = null;
  let lacking = false;

  const chips = make('div', { class: 'chips', hidden: true });
  pill.prepend(chips);
  const mirror = make('div', { class: 'mirror', 'aria-hidden': 'true', hidden: true });
  pill.insertBefore(mirror, text);
  text.setAttribute('aria-autocomplete', 'list');
  text.setAttribute('aria-haspopup', 'listbox');

  const item = (action, name, label) => make('button', { role: 'menuitem', type: 'button', 'data-mention': action }, glyph(name, 22), make('span', {}, label));
  const mentionItem = item('mention', 'at', 'Page');
  // What goes into the message stands between the files and what the plus starts.
  const starts = attach.querySelector('[data-action="task-new"]');
  attach.insertBefore(make('hr'), starts);
  attach.insertBefore(mentionItem, starts);

  const tell = (line) => {
    if (line !== told && line !== '') say(line);
    told = line;
  };
  const off = () => text.disabled || closed();

  /** Whether the person may name people, which names the row of the plus menu. */
  const learn = async () => {
    if (members !== null || learning === true) return;
    learning = true;
    const { status, body } = await calls.mentions({ query: '' });
    learning = false;
    if (status === 200 && Array.isArray(body?.kinds)) members = !body.kinds.some((kind) => ['person', 'team'].includes(typeof kind === 'string' ? kind : kind?.kind));
  };

  const put = (value, caret) => {
    text.value = value;
    text.setSelectionRange(caret, caret);
  };
  const caretEnd = () => text.setSelectionRange(text.value.length, text.value.length);
  /** The tag turns back into the "@" and the words typed after it. */
  const untag = () => {
    if (tag === null) return;
    const value = text.value;
    const at = value.indexOf(MARK);
    const length = tagText(tag).length;
    const caret = text.selectionStart;
    tag = null;
    if (at < 0) return;
    const rest = value.slice(at + length);
    const gap = rest.startsWith(' ') ? 1 : 0;
    put(`${value.slice(0, at)}@${rest.slice(gap)}`, caret <= at ? caret : Math.max(at + 1, caret - length + 1 - gap));
  };
  const state = () => (off() ? null : askOf(text.value, text.selectionStart, tag));

  /** Whether the message is no more than the start of a skill, alone or with a lone "@" behind it. */
  const atStem = () => stem !== null && wordsOf(text.value).trimEnd().replace(/\s*@$/, '') === stem.start.trimEnd();

  /** The skills, read once however many ask at a time; null where they could not be. */
  const readSkills = () => {
    if (reading !== null) return reading;
    namesAsked = true;
    const mine = calls.skills().then(({ status, body }) => {
      const list = status === 200 && Array.isArray(body?.skills) ? body.skills.filter((skill) => typeof skill?.name === 'string') : null;
      if (mine !== reading) return list;
      reading = null;
      if (list !== null) {
        named = list;
        drawMirror();
        skillsRead();
      }
      return list;
    });
    reading = mine;
    return mine;
  };
  /** Reads the skills where nothing did yet; a failed read leaves plain text. */
  const needSkills = () => {
    if (!namesAsked) void readSkills();
  };

  // The command, the tag and what a skill's start still lacks are drawn by a copy of the field behind it, so the field
  // itself stays plain text. Under a command the field's own letters are clear and the copy shows them all.
  const drawMirror = () => {
    if (text.value.startsWith('/')) needSkills();
    const at = tag === null ? -1 : text.value.indexOf(MARK);
    const lacks = tag === null && atStem() && !text.value.trimEnd().endsWith('@') ? (stem.hint ?? '') : '';
    const command = skillStarting(named, text.value) === undefined ? '' : commandStart(text.value);
    lacking = lacks !== '';
    text.classList.toggle('cmd', command !== '');
    mirror.classList.toggle('cmd', command !== '');
    mirror.hidden = at < 0 && lacks === '' && command === '';
    if (mirror.hidden) return text.removeAttribute('aria-description');
    const painted = (words) => (command !== '' && words.startsWith(command) ? [make('span', { class: 'cmdw' }, command), words.slice(command.length)] : [words]);
    const over = { left: `${text.offsetLeft}px`, top: `${text.offsetTop}px`, width: `${text.clientWidth}px`, padding: globalThis.getComputedStyle(text).padding };
    if (lacking) {
      mirror.replaceChildren(...painted(text.value), ...(/\s$/.test(text.value) ? [] : [' ']), make('em', { class: 'lacks' }, lacks));
      Object.assign(mirror.style, over, { height: 'auto' });
      return text.setAttribute('aria-description', lacks);
    }
    Object.assign(mirror.style, over, { height: `${text.offsetHeight}px` });
    if (at < 0) {
      // A line break at the end is a line of the field, and of the copy only with something in it.
      mirror.replaceChildren(...painted(text.value), ...(text.value.endsWith('\n') ? ['\u200b'] : []));
      mirror.scrollTop = text.scrollTop;
      return text.removeAttribute('aria-description');
    }
    const kind = KINDS[tag];
    const rest = text.value.slice(at + tagText(tag).length);
    const label = make('b', {}, make('i', {}, `${MARK}\u00a0\u00a0\u00a0\u00a0`, glyph(kind.icon, 16)), kind.one);
    mirror.replaceChildren(...painted(text.value.slice(0, at)), label, rest, ...(rest.trim() === '' ? [make('em', {}, `${rest === '' ? ' ' : ''}${kind.hint}`)] : []));
    mirror.scrollTop = text.scrollTop;
    text.setAttribute('aria-description', `Searching in ${kind.one}`);
  };
  // The field eases to its height, and the copy follows it.
  if (typeof globalThis.ResizeObserver === 'function') {
    new globalThis.ResizeObserver(() => {
      if (!mirror.hidden) drawMirror();
    }).observe(text);
  }

  const drawChips = () => {
    const names = picks.map((pick) => pick.name);
    const fresh = picks.filter((pick) => !drawnPicks.includes(pick));
    drawnPicks = [...picks];
    chips.hidden = picks.length === 0;
    chips.replaceChildren(
      ...picks.map((pick, at) => {
        const view = chipView(pick, names);
        const ask = make(
          'button',
          { class: 'ask', type: 'button', 'data-chip': at, 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
          glyph(view.icon, 16),
          make('span', { class: 't' }, view.short),
          view.scope === '' ? null : make('span', { class: secondClass('s', view.scope) }, view.scope),
        );
        const drop = make('button', { type: 'button', 'data-drop': at, 'aria-label': `Remove ${view.name}` }, glyph('close', 14));
        return make('span', { class: fresh.includes(pick) ? 'chip new' : 'chip' }, ask, drop);
      }),
    );
  };

  const unlink = () => {
    text.removeAttribute('aria-controls');
    text.removeAttribute('aria-activedescendant');
  };
  const answered = () => {
    settle?.();
    settle = null;
  };

  const closePanel = () => {
    answered();
    items = [];
    onPencil = false;
    unlink();
    if (panel === null) return;
    const leaving = panel;
    panel = null;
    panelKind = null;
    told = '';
    leaving.inert = true;
    for (const node of leaving.querySelectorAll('[id]')) node.removeAttribute('id');
    leaving.classList.add('leaving');
    layers();
    window.setTimeout(() => leaving.remove(), EXIT_MS);
  };
  const forget = () => {
    seq += 1;
    asked = null;
    askedKind = null;
    answer = null;
    pending = false;
    slow = false;
  };

  /** Where the field begins, and the room above it on the part of the screen the keyboard leaves. */
  const room = () => {
    const base = composer.getBoundingClientRect();
    const field = pill.getBoundingClientRect();
    return { bottom: base.bottom - field.top + 6, height: field.top - 6 - (globalThis.visualViewport?.offsetTop ?? 0) };
  };
  /** The list stays under the header when there is room and cuts a row in half when it has to scroll. */
  const fit = () => {
    if (panel === null) return;
    const { bottom, height } = room();
    panel.style.bottom = `${bottom}px`;
    let most = height - 76;
    if (most < 250) most = height - 8;
    panel.style.maxHeight = `${most}px`;
    panel.style.minHeight = '';
    const scroll = panel.querySelector('.scroll');
    if (scroll !== null && scroll.scrollHeight > scroll.clientHeight) {
      const box = scroll.getBoundingClientRect();
      const last = [...scroll.querySelectorAll('.opt')].filter((row) => row.getBoundingClientRect().top + 22 <= box.bottom).pop();
      if (last !== undefined) panel.style.maxHeight = `${panel.offsetHeight - (box.bottom - (last.getBoundingClientRect().top + 24))}px`;
      return;
    }
    // A short list that would leave only the top edge of a bubble showing grows to cover it.
    const top = composer.getBoundingClientRect().bottom - bottom - panel.offsetHeight;
    for (const node of msgs.children) {
      const edge = top - node.getBoundingClientRect().top;
      if (edge > 0 && edge < 16) panel.style.minHeight = `${panel.offsetHeight + edge + 1}px`;
    }
  };

  const paintActive = () => {
    const options = panel === null ? [] : [...panel.querySelectorAll('.opt')];
    // A command's row is marked as a whole, its pencil included.
    options.forEach((option, at) => (option.closest('.optrow') ?? option).setAttribute('aria-selected', String(at === active)));
    const current = options[active];
    const pencil = current?.closest('.optrow')?.querySelector('.rowbtn') ?? null;
    if (pencil === null) onPencil = false;
    for (const node of panel?.querySelectorAll('.rowbtn') ?? []) node.classList.toggle('at', onPencil && node === pencil);
    if (current === undefined) return text.removeAttribute('aria-activedescendant');
    text.setAttribute('aria-activedescendant', (onPencil ? pencil : current).id);
    const scroll = current.closest('.scroll');
    if (scroll === null) return;
    const row = current.getBoundingClientRect();
    const box = scroll.getBoundingClientRect();
    if (active === 0) scroll.scrollTop = 0;
    else if (row.bottom > box.bottom - 6) scroll.scrollTop += row.bottom - box.bottom + 28;
    else if (row.top < box.top + 6) scroll.scrollTop -= box.top - row.top + 28;
  };

  /** `list`: the rows to show, or a line in their place. */
  const drawPanel = ({ type, label, q, list, failed = false, empty }) => {
    items = list;
    broken = failed;
    const shows = JSON.stringify([type, label, q, list.map((row) => [row.type, row.name, row.meta, row.group]), failed, empty]);
    // A failed list marks no row, so that Enter asks again. A list without rows yet leaves the choice to the first that come.
    if (failed) active = -1;
    else if (list.length === 0) active = null;
    // "New skill" standing for no match is not marked, so that Enter still sends what was typed.
    else if (active === null || active >= list.length) active = touch() || (q !== '' && list.every((row) => row.type === 'new')) ? -1 : 0;
    if (panel !== null && shows === drawn) {
      paintActive();
      return fit();
    }
    drawn = shows;
    answered();
    onPencil = false;
    const opt = (row, at) =>
      make(
        'div',
        { class: 'opt', role: 'option', id: `at-o${at}`, 'data-i': at, 'aria-selected': 'false' },
        glyph(row.icon),
        make('span', { class: 'n' }, ...(row.type === 'search' ? [row.name] : marked(row.name, q))),
        row.say === undefined ? null : make('span', { class: 'vh' }, `, ${row.say}`),
        row.meta ? make('span', { class: secondClass('m', row.meta) }, row.meta) : null,
        row.type === 'kind' ? make('span', { class: 'to' }, glyph('chevron', 16)) : null,
      );
    const groups = [];
    list.forEach((row, at) => {
      if (groups.length === 0 || groups.at(-1).name !== row.group) groups.push({ name: row.group, rows: [] });
      groups.at(-1).rows.push(opt(row, at));
    });
    const listed = groups.flatMap((group, at) => {
      if (group.name === undefined) return group.rows;
      if (group.name === '') return [make('div', { role: 'group', 'aria-label': 'Search in' }, ...group.rows)];
      return [make('div', { role: 'group', 'aria-labelledby': `at-g${at}` }, make('div', { class: 'glabel', id: `at-g${at}` }, group.name), ...group.rows)];
    });
    let line = null;
    if (failed) {
      const button = mount(document, reloadButton());
      button.setAttribute('data-retry', '');
      line = make('div', { class: 'fail' }, glyph('alert', 18), make('span', {}, 'Couldn’t search'), button);
    }
    else if (empty === null) line = make('div', { class: 'empty' }, make('i', { class: 'spin', role: 'img', 'aria-label': 'Searching' }));
    else if (list.length === 0) line = make('div', { class: 'empty' }, empty);
    let rows = null;
    if (list.length > 0) rows = type === 'slash' ? commandGrid(list, q) : make('div', { class: 'scroll', role: 'listbox', id: 'at-list', 'aria-label': label, tabindex: '-1' }, ...listed);
    text.setAttribute('aria-haspopup', type === 'slash' ? 'grid' : 'listbox');
    // Choosing a kind narrows the same list, so it does not open again.
    const shownAs = type === 'slash' ? 'slash' : 'at';
    const enter = panel === null || panelKind !== shownAs;
    const next = make('div', { class: enter ? 'atpanel enter' : 'atpanel' }, ...[line, rows].filter(Boolean));
    if (panel !== null && !enter) next.classList.add('still');
    panel?.remove();
    panel = next;
    panelKind = shownAs;
    composer.append(panel);
    layers();
    if (rows === null) unlink();
    else text.setAttribute('aria-controls', 'at-list');
    fit();
    paintActive();
    if (failed) tell('Couldn’t search');
    // The last rows, still standing while the next are asked for, are not counted again over what was just said.
    else if (empty !== null && !pending) {
      const found = list.filter((row) => row.type !== 'new').length;
      tell(found === 0 ? empty : `${found} ${found === 1 ? 'suggestion' : 'suggestions'}`);
    }
  };

  /** Asks for the rows. A bare "@" and a kind just chosen are asked at once, a changed query after a short rest. */
  const ask = async (st, want) => {
    const kind = st.kind ?? null;
    const rests = asked === null ? st.q !== '' : askedKind === kind;
    asked = want;
    askedKind = kind;
    seq += 1;
    const mine = seq;
    pending = true;
    if (answer === null) {
      window.setTimeout(() => {
        if (mine !== seq || !pending) return;
        slow = true;
        update();
      }, SLOW_MS);
    }
    if (rests) {
      await new Promise((rested) => window.setTimeout(rested, REST_MS));
      if (mine !== seq) return;
    }
    const { status, body } = await calls.mentions({ query: st.q, ...(kind === null ? {} : { kind }) });
    if (mine !== seq) return;
    pending = false;
    answer = { body: status === 200 && Array.isArray(body?.rows) ? body : null, q: st.q, kind };
    // A failure like the one before it still draws its list anew, with a button at rest.
    if (settle !== null) drawn = '';
    update();
  };

  const loadSkills = async () => {
    skills = { list: null, failed: false };
    const mine = skills;
    window.setTimeout(() => {
      if (skills === mine && mine.list === null && !mine.failed) {
        mine.slow = true;
        update();
      }
    }, SLOW_MS);
    const list = await readSkills();
    if (skills !== mine) return;
    if (list !== null) mine.list = list;
    else mine.failed = true;
    if (settle !== null) drawn = '';
    update();
  };

  const drawList = () => {
    const st = state();
    if (st === null || (dismissed !== null && st.at === dismissed) || !composer.contains(document.activeElement)) {
      forget();
      skills = null;
      return closePanel();
    }
    stale = false;
    if (st.type === 'slash') {
      forget();
      if (skills === null) void loadSkills();
      // Asked again: the failed list stands until the answer.
      if (settle !== null && skills.list === null && !skills.failed) return;
      if (skills.list === null && !skills.failed && !skills.slow) return closePanel();
      const open = pages();
      const builtIn = skills.list === null ? [] : skillItems(skills.list, st.q);
      // The Reminders page takes the place of the built-in skill that asks for the reminders.
      const found = [...builtIn.filter((row) => !(open.includes('reminders') && row.skill.name === 'reminders')), ...pageItems(open, st.q)];
      const spaced = /\s/.test(st.q);
      // A known command with its words behind it, and ordinary text that starts with a slash, are left alone.
      const first = typedName(st.q.split(/\s/, 1)[0]);
      if (spaced && skills.list?.some((skill) => skill.name === first)) return closePanel();
      if (spaced && found.length === 0 && (skills.list !== null || skills.failed)) return closePanel();
      const list = exactFirst(found, st.q);
      const exactPage = pageCommand(open, `/${typedName(st.q).trim()}`);
      const routines = exactPage === 'routines';
      const reminders = exactPage === 'reminders';
      if (open.includes('routines') && (routines || 'routines'.startsWith(typedName(st.q)))) list.push({ type: 'routines', name: 'Routines' });
      // Its typed name belongs to the built-in skill that asks for the reminders, so the line under the list opens the page.
      if (open.includes('reminders') && 'reminders'.startsWith(typedName(st.q))) list.push({ type: 'reminders', name: 'Reminders' });
      if (skills.list !== null && (st.q === '' || (found.length === 0 && exactPage === null))) {
        list.push({ type: 'new', name: 'New skill', seed: found.length === 0 && SKILL_NAME.test(typedName(st.q)) ? { name: st.q } : {} });
      }
      // Routines and Reminders have no row of their own name, so the line under the list is the marked one when that is typed.
      if ((routines || reminders) && active === null && !touch() && !skills.failed) active = list.findIndex((row) => row.type === (routines ? 'routines' : 'reminders'));
      return drawPanel({ type: 'slash', label: 'Commands', q: st.q, list, failed: skills.failed, empty: skills.list === null && !skills.failed ? null : 'No match' });
    }
    skills = null;
    const kind = st.kind ?? null;
    const label = kind === null ? 'Mention' : KINDS[kind].name;
    if (picks.length >= MAX_PICKS) {
      forget();
      return drawPanel({ type: st.type, label, q: st.q, list: [], empty: PICKS_FULL });
    }
    if (tooLong(st.q)) {
      seq += 1;
      asked = null;
      pending = false;
      return drawPanel({ type: st.type, label, q: st.q, list: [], empty: 'No match' });
    }
    const want = JSON.stringify([kind, st.q]);
    if (asked !== want) void ask(st, want);
    if (answer === null) {
      if (settle !== null) return;
      if (!slow) return closePanel();
      return drawPanel({ type: st.type, label, q: st.q, list: [], empty: null });
    }
    const failed = answer.body === null && !pending;
    const search = searchRows(st.q, kind, picks);
    let list = search;
    if (answer.body !== null) {
      list = mentionItems(answer.body, answer, picks);
      // The last answer stays until the next one. Its search row says the words typed now, and after a change of
      // kind its rows do nothing.
      if (pending) {
        stale = answer.kind !== kind;
        list = [...list.filter((row) => row.type !== 'search'), ...search];
      }
    }
    const waiting = pending && answer.body === null;
    drawPanel({ type: st.type, label, q: st.q, list, failed, empty: waiting && list.length === 0 ? null : kind === null || st.q !== '' ? 'No match' : 'Nothing here' });
  };

  function update() {
    drawMirror();
    drawList();
    if (panel !== null) closeCard();
  }

  const change = () => {
    active = null;
    arrowed = false;
    changed();
    update();
  };
  /** Asks for a failed list again. The list stays, its button turning, until the answer. */
  const retry = () => {
    if (settle !== null) return;
    void reloading(panel.querySelector('[data-retry]'), () => new Promise((done) => (settle = done)));
    const slash = state()?.type === 'slash';
    text.focus({ preventScroll: true });
    forget();
    skills = null;
    told = '';
    slow = true;
    if (slash) {
      void loadSkills();
      skills.slow = true;
    }
    update();
  };

  /** The chips with the last one in view. */
  const drawAdded = () => {
    drawChips();
    chips.scrollTop = chips.scrollHeight;
    chips.scrollLeft = chips.scrollWidth;
  };
  const add = (pick) => {
    const st = state();
    if (st === null || picks.length >= MAX_PICKS) return;
    const value = text.value;
    const before = value.slice(0, st.at);
    const rest = value.slice(text.selectionStart);
    tag = null;
    picks = joinPicks(picks, [pick]);
    put((before + rest).trim() === '' ? '' : before + rest, (before + rest).trim() === '' ? 0 : before.length);
    drawAdded();
    forget();
    change();
    tellAdded(pick);
  };
  const tellAdded = (pick) => tell(`${pick.search === undefined ? KINDS[pick.kind].one : 'Search'} added, ${picks.length} in this message`);

  /** Puts the tag of a kind between two parts of the text, where the next words are looked for. */
  const tagAt = (before, kind, rest) => {
    tag = kind;
    put(`${before}${tagText(tag)} ${rest}`, before.length + tagText(tag).length + 1);
    tell(`Searching in ${KINDS[tag].one}`);
    change();
  };

  /** Takes the typed "/..." out of the field and asks for the sheet of a skill. */
  const toSheet = (seed) => {
    text.focus({ preventScroll: true });
    put(text.value.slice(text.selectionStart), 0);
    change();
    openSkill(seed);
  };
  const editSkill = (at) => {
    const { id, name, text: sentence } = items[at].skill;
    toSheet({ id, name, text: sentence });
  };

  /** Answers a command of the page: `rest` stays in the field, and `/skills` puts the "/" that shows the whole list ahead of it. */
  const toPage = (name, rest = text.value.slice(text.selectionStart)) => {
    if (name === 'skills') put(`/${rest}`, 1);
    else put(rest, 0);
    change();
    if (name !== 'skills') openPage(name);
  };

  const choose = (at) => {
    const row = items[at];
    if (row === undefined || stale) return;
    text.focus({ preventScroll: true });
    if (row.type === 'thing') {
      const namesake = items.filter((other) => other.name === row.name).length > 1;
      return add(namesake ? { ...row.pick, namesake } : row.pick);
    }
    if (row.type === 'search') return add(row.pick);
    if (row.type === 'kind') {
      const st = state();
      if (st === null) return;
      const before = text.value.slice(0, st.at);
      const rest = text.value.slice(text.selectionStart);
      return tagAt(before, row.kind, rest);
    }
    if (row.type === 'new') return toSheet(row.seed);
    if (row.type === 'routines' || row.type === 'reminders' || row.type === 'page') return toPage(row.page ?? row.type);
    const { skill } = row;
    if (row.own) {
      // The loaded list stays: it knows the name now in the field, which closes the list.
      const typed = `/${skill.name} `;
      put(typed + text.value.slice(text.selectionStart).trimStart(), typed.length);
      return change();
    }
    skills = null;
    if (typeof skill.run === 'string') {
      // Held in the field while another send is under way.
      const value = run(`/${skill.name}`) ? '' : `/${skill.name}`;
      put(value, value.length);
      return change();
    }
    stem = skill;
    if (isKind(skill.pick)) return tagAt(skill.start, skill.pick, '');
    put(skill.start, skill.start.length);
    change();
  };

  const remove = (at) => {
    picks = picks.filter((_, place) => place !== at);
    closeCard();
    drawChips();
    text.focus({ preventScroll: true });
    change();
    tell('Removed');
  };

  const backspace = () => {
    if (text.selectionStart !== text.selectionEnd) return false;
    const caret = text.selectionStart;
    if (tag !== null) {
      const at = text.value.indexOf(MARK);
      const end = at + tagText(tag).length;
      if (caret <= at || text.value.slice(end, caret).trim() !== '') return false;
      tag = null;
      put(`${text.value.slice(0, at)}@${text.value.slice(caret)}`, at + 1);
      dismissed = null;
      change();
      return true;
    }
    if (text.value !== '' || picks.length === 0) return false;
    remove(picks.length - 1);
    return true;
  };

  const dismiss = () => {
    untag();
    dismissed = askOf(text.value, text.selectionStart)?.at ?? null;
    change();
  };

  // A chip's card.
  function closeCard(restore = false) {
    if (card === null) return;
    const { node, anchor } = card;
    card = null;
    const inside = node.contains(document.activeElement);
    anchor.setAttribute('aria-expanded', 'false');
    takeOff(node);
    layers();
    if (restore && inside && anchor.isConnected) anchor.focus({ preventScroll: true });
  }
  const placeCard = () => {
    if (card === null) return;
    const { node, anchor } = card;
    if (!anchor.isConnected) return closeCard();
    const base = root.getBoundingClientRect();
    const at = anchor.getBoundingClientRect();
    const top = chips.contains(anchor) ? pill.getBoundingClientRect().top - base.top - 2 : at.top - base.top - 8;
    let y = top - node.offsetHeight;
    const below = y < 8;
    if (below) y = at.bottom - base.top + 8;
    node.classList.toggle('below', below);
    node.style.top = `${y}px`;
    node.style.left = `${Math.max(12, Math.min(at.left - base.left, base.width - node.offsetWidth - 12))}px`;
  };
  const openCard = (anchor, pick, byKeyboard) => {
    if (card?.anchor === anchor) return closeCard(byKeyboard);
    closeCard();
    closeMenu();
    dismiss();
    const view = chipView(pick);
    const close = make('button', { type: 'button', 'data-close': true, 'aria-label': 'Close' }, glyph('close', 16));
    let node;
    if (pick.gone === true) {
      node = make('div', { class: 'atcard enter', role: 'dialog', 'aria-label': 'Removed' }, make('p', {}, 'This is no longer there, so Rais leaves it out.'), close);
    } else {
      let lines;
      if (pick.unchecked === true) lines = [];
      else if (pick.search !== undefined) lines = [pick.kind === undefined ? 'Search' : `Search in ${KINDS[pick.kind].one}`];
      else if (pick.kind === 'person') lines = [pick.role ?? (pick.team ? undefined : pick.second), [pick.team && `${pick.team} team`, pick.country].filter(Boolean).join(' · ')];
      else lines = [[KINDS[pick.kind].one, pick.second].filter(Boolean).join(' · ')];
      const url = typeof pick.url === 'string' && webAddress(pick.url) !== null ? pick.url : null;
      const open = url === null ? null : make('button', { type: 'button', class: 'open' }, 'Open');
      open?.addEventListener('click', () => openLink(webApp, url));
      const words = make('div', { class: 'cx' }, make('b', {}, view.name), ...lines.filter(Boolean).map((line) => make('span', {}, line)));
      node = make('div', { class: 'atcard card enter', role: 'dialog', 'aria-label': view.name }, make('span', { class: 'ci' }, glyph(view.icon, 22)), words, close, open);
    }
    root.append(node);
    card = { node, anchor };
    layers();
    anchor.setAttribute('aria-expanded', 'true');
    placeCard();
    if (byKeyboard) close.focus();
    node.addEventListener('click', (event) => {
      if (event.target.closest('[data-close]') !== null) closeCard(true);
    });
    node.addEventListener('mousedown', (event) => event.preventDefault());
  };

  // Events. The field keeps focus and the phone keyboard stays up while a list or a chip is used.
  composer.addEventListener('mousedown', (event) => {
    if (event.target.closest('.atpanel, .chips') !== null) event.preventDefault();
  });
  composer.addEventListener('click', (event) => {
    const option = event.target.closest('.atpanel .opt');
    if (option !== null) return choose(Number(option.dataset.i));
    const pencil = event.target.closest('[data-edit]');
    if (pencil !== null) return editSkill(Number(pencil.dataset.edit));
    if (event.target.closest('[data-retry]') !== null) return retry();
    const drop = event.target.closest('[data-drop]');
    if (drop !== null) return remove(Number(drop.dataset.drop));
    const chip = event.target.closest('[data-chip]');
    if (chip !== null) return openCard(chip, picks[Number(chip.dataset.chip)], event.detail === 0);
    const menu = event.target.closest('[data-mention]');
    if (menu === null) return;
    closeMenu();
    untag();
    dismissed = null;
    const value = text.value;
    text.value = `${value}${value !== '' && !/\s$/.test(value) ? ' ' : ''}@`;
    text.focus({ preventScroll: true });
    caretEnd();
    change();
  });
  msgs.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-action="pick-card"]');
    if (chip === null) return;
    const pick = question(chip.dataset.id)?.mentions?.[Number(chip.id.slice(chip.id.lastIndexOf('-') + 1))];
    if (pick !== undefined) openCard(chip, pick, event.detail === 0);
  });
  // A press on a chip in a sent message only opens its card. By touch the field gives up the focus: with it the phone keyboard would come up.
  msgs.addEventListener('mousedown', (event) => {
    if (event.target.closest('[data-action="pick-card"]') === null) return;
    event.preventDefault();
    if (document.activeElement === text && globalThis.matchMedia?.('(pointer:coarse)').matches === true) text.blur();
  });
  document.addEventListener('pointerdown', (event) => {
    if (card !== null && !card.node.contains(event.target) && !card.anchor.contains(event.target)) closeCard();
    if (panel !== null && !composer.contains(event.target)) dismiss();
  });
  msgs.addEventListener('scroll', placeCard);
  text.addEventListener('input', (event) => {
    if (tag !== null && !text.value.includes(tagText(tag))) {
      tag = null;
      text.value = text.value.replace(/\u2063\u00a0*/g, '');
    }
    if (stem !== null && !text.value.startsWith(stem.start.trimEnd())) stem = null;
    if (event.data === '/' || event.data === '@' || askOf(text.value, text.selectionStart, tag)?.at !== dismissed) dismissed = null;
    active = null;
    arrowed = false;
    closeCard();
    update();
  });
  text.addEventListener('beforeinput', (event) => {
    if (event.inputType.startsWith('delete') && event.inputType.endsWith('Backward') && backspace()) event.preventDefault();
  });
  text.addEventListener('scroll', () => {
    mirror.scrollTop = text.scrollTop;
  });
  document.addEventListener('selectionchange', () => {
    if (document.activeElement !== text) return;
    const at = tag === null ? -1 : text.value.indexOf(MARK);
    const caret = text.selectionStart;
    // The caret never rests inside the tag.
    if (at >= 0 && caret === text.selectionEnd && caret > at && caret <= at + tagText(tag).length) {
      put(text.value, Math.min(at + tagText(tag).length + 1, text.value.length));
    }
    update();
  });
  // Ahead of the field's own keys, so that an Enter meant for the list never sends.
  composer.addEventListener(
    'keydown',
    (event) => {
      // Enter that ends an input method composition belongs to the keyboard.
      if (event.target !== text || event.isComposing || event.keyCode === 229) return;
      const take = () => {
        event.preventDefault();
        event.stopPropagation();
      };
      if (event.key === 'Backspace') {
        if (text.value === '' && backspace()) take();
        return;
      }
      const enter = event.key === 'Enter' && !event.shiftKey;
      const typed = pageCommand(typable(), text.value);
      // On a computer Enter runs a command typed in full, whatever rows the list holds, unless an arrow chose another.
      // Feedback counts before the page knows whether it is on: a private word must never go to a skill instead.
      if (enter && (typed !== null || feedbackWords(text.value) !== null) && !arrowed && !onPencil && !touch()) return;
      // Half a name is not a message: until the first rows or the skills are there, Enter waits with them.
      if (enter && typed === null && (pending || (skills !== null && skills.list === null && !skills.failed))) return take();
      if (panel === null) return;
      if (broken && !(active >= 0)) {
        if (enter) {
          take();
          return retry();
        }
        if (event.key === 'Tab' && !event.shiftKey) {
          take();
          return panel.querySelector('[data-retry]').focus();
        }
      }
      const count = items.length;
      if (count > 0 && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        take();
        const down = event.key === 'ArrowDown';
        arrowed = true;
        active = active < 0 ? (down ? 0 : count - 1) : (active + (down ? 1 : count - 1)) % count;
        onPencil = false;
        return paintActive();
      }
      // Right at the end of the field goes to the pencil of the marked row, Left goes back.
      const plain = !(event.shiftKey || event.altKey || event.ctrlKey || event.metaKey);
      if (event.key === 'ArrowRight' && plain && !onPencil && items[active]?.own === true && text.selectionStart === text.value.length) {
        take();
        onPencil = true;
        return paintActive();
      }
      if (event.key === 'ArrowLeft' && plain && onPencil) {
        take();
        onPencil = false;
        return paintActive();
      }
      if (onPencil && (enter || (event.key === 'Tab' && !event.shiftKey))) {
        take();
        return editSkill(active);
      }
      const mentioning = panelKind === 'at';
      if (event.key === 'Tab' && !event.shiftKey && count > 0 && active >= 0 && !(mentioning && pending)) {
        take();
        return choose(active);
      }
      // Without a row to take, a "/" is ordinary text and goes; an "@" search, or a list with no row marked, stays.
      if (enter && (mentioning || active >= 0 || items.some((row) => row.type !== 'new'))) {
        take();
        if (active >= 0) choose(active);
      }
    },
    true,
  );
  composer.addEventListener('focusin', () => {
    update();
  });
  composer.addEventListener('focusout', () => {
    // A tap on a row is not lost to the field's blur.
    window.setTimeout(() => {
      if (!composer.contains(document.activeElement)) update();
    }, 120);
  });
  for (const type of ['resize', 'scroll']) {
    globalThis.visualViewport?.addEventListener(type, () => {
      fit();
      placeCard();
    });
  }

  return {
    /** Puts words in the field, with the caret behind them. */
    write: (words) => {
      put(words, words.length);
      change();
    },
    /**
     * Puts `words` at the start of the field, with the caret behind them; what was typed stays behind them. A draft that
     * begins with a command stays as it is: behind other words it would be sent to the chat, a private one too.
     */
    lead: (words) => {
      untag();
      const typed = text.value.trim() === '' ? '' : text.value;
      if (typed.trimStart().startsWith('/')) return;
      const leads = typed.toLowerCase().startsWith(words.toLowerCase());
      if (!leads && typed.length + words.length > text.maxLength) return;
      stem = null;
      put(leads ? typed : `${words}${typed}`, words.length);
      change();
    },
    /** Puts the name of a skill into the empty field, ready to send; a draft that stands there stays as it is. */
    stand: (name) => {
      if (text.value.trim() !== '') return;
      const typed = `/${name} `;
      put(typed, typed.length);
      change();
    },
    /** Forgets the loaded skills, after one was saved or deleted, and reads again those the page shows. */
    skillsChanged: () => {
      skills = null;
      named = null;
      reading = null;
      if (namesAsked) void readSkills();
      skillsRead();
      update();
    },
    /** The skills last read; null before the first read. */
    skillList: () => named,
    readSkills: () => (named === null ? readSkills() : Promise.resolve(named)),
    needSkills,
    isOpen: () => panel !== null || card !== null,
    close: () => (card !== null ? closeCard(true) : dismiss()),
    /** Draws again after the chat changed: a locked or uploading composer has no list. */
    sync: () => {
      if (learning === null && !off()) void learn();
      if (card !== null && !card.anchor.isConnected) closeCard();
      if (panel !== null || off()) update();
    },
    /** The plus menu is about to open: a list closes, and the row of the "@" list is named for whom the person may name. */
    menuOpens: () => {
      if (panel !== null) dismiss();
      closeCard();
      mentionItem.lastChild.textContent = members === false ? 'Person or page' : 'Page';
      void learn();
    },
    /** Takes the lists off the screen and leaves the field as it is, for a recording. */
    hide: () => {
      forget();
      skills = null;
      closeCard();
      closePanel();
    },
    picks: () => picks,
    /** Whether the field holds no more than the start of a skill, which is nothing to send. */
    bare: () => picks.length === 0 && atStem(),
    /** The height the field needs to show what a skill's start lacks; 0 without it. */
    lacksHeight: () => {
      drawMirror();
      return tag === null && lacking ? mirror.scrollHeight : 0;
    },
    /** Adds a pick made outside the list behind the others; what stands in the field stays. */
    append: (pick) => {
      if (!roomFor(picks, pick)) return;
      picks = joinPicks(picks, [pick]);
      drawAdded();
      changed();
      tellAdded(pick);
    },
    /** Puts picks back ahead of any made since. */
    give: (given) => {
      if (given === undefined || given.length === 0) return;
      const keys = new Set(given.map(keyOf));
      picks = [...given, ...picks.filter((pick) => !keys.has(keyOf(pick)))].slice(0, MAX_PICKS);
      drawChips();
      changed();
    },
    /** The skill whose start the field holds, kept with the picks of a chat that is left. */
    stem: () => stem,
    set: (next, start = null) => {
      picks = [...next];
      tag = null;
      stem = start;
      dismissed = null;
      forget();
      skills = null;
      closeCard();
      closePanel();
      drawChips();
      drawMirror();
    },
    clear: () => {
      picks = [];
      stem = null;
      drawChips();
      update();
    },
    /** Answers the page command that is all the field holds; false when it holds anything else. */
    command: () => {
      const name = pageCommand(typable(), text.value);
      // All the field holds is the command, wherever the caret stands in it.
      if (name !== null) toPage(name, '');
      return name !== null;
    },
    /** Takes the tag out of the field, before its text is sent or kept. */
    settle: () => {
      untag();
      drawMirror();
    },
  };
}
