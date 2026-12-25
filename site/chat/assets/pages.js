// The Pages part: the Notion pages of the person's branches. The front with its search, and on top of it the groups,
// each over the one it was opened from. Nothing of it is stored or logged.

import { el, icon } from './common.js?v=98a0073fd3a5';
import { dayOf, movement } from './feedbackShared.js?v=8a2ce4ac3ceb';
import { openLink } from './links.js?v=05b81d165018';
import { mount } from './markdown.js?v=20ceb2654155';

const SEARCH_FROM = 2;
const SEARCH_WAIT_MS = 250;
/** Tiles take their colours in turn. */
const TONES = 6;

const COUNT_WORDS = { pages: ['page', 'pages'], rows: ['entry', 'entries'] };
const countOf = ({ count, kind }) => `${count} ${COUNT_WORDS[kind][count === 1 ? 0 : 1]}`;
const toneOf = (place) => `t${(place % TONES) + 1}`;
/** The id as an attribute may hold it. */
const tokenOf = ({ id }) => id.replace(/[^\w-]/g, '_');

/** The page's own icon, else the first letter of its title. */
const iconTree = ({ icon: own, title }, cls = '') => el('span', { class: `pgicon${cls}`, 'aria-hidden': 'true' }, own || ([...title.trim()][0] ?? '').toUpperCase());

/** What stands under a title: the day of the last edit, the branch of a search result, and whether it is a draft. */
const metaTrees = ({ edited, branch, draft }) => {
  const words = [edited ? dayOf(edited.slice(0, 10)) : '', branch ?? ''].filter(Boolean);
  const trees = [...(words.length > 0 ? [el('span', null, words.join(' · '))] : []), ...(draft ? [el('span', { class: 'pgdraft' }, 'Draft')] : [])];
  return trees.length === 0 ? [] : [el('span', { class: 'pgmeta' }, ...trees)];
};

const opens = (cls, item, ...children) => el('button', { class: cls, type: 'button', 'data-action': 'pg-open', 'data-id': tokenOf(item) }, ...children);
const lineTrees = (line) => (line ? [el('span', { class: 'pgline' }, line)] : []);

const rowTree = (card) =>
  opens('pgrow', card, iconTree(card), el('span', { class: 'pgtext' }, el('span', { class: 'pgname' }, card.title), ...lineTrees(card.line), ...metaTrees(card)));
const rowsTree = (cards) => el('div', { class: 'pgrows' }, ...cards.map(rowTree));

const heroTree = (card) =>
  opens(
    'pghero',
    card,
    el('span', { class: 'pgcover' }, iconTree(card, ' big')),
    el('span', { class: 'pgtext' }, ...metaTrees(card), el('span', { class: 'pgname' }, card.title), ...lineTrees(card.line)),
  );

const tileTree = (group, place) =>
  opens(
    `pgtile ${toneOf(place)}`,
    group,
    iconTree(group),
    el('span', { class: 'pgname' }, group.title),
    el('span', { class: 'pgcount' }, el('span', null, countOf(group)), ...(group.draft ? [el('span', { class: 'pgdraft' }, 'Draft')] : [])),
  );

const frontTrees = ({ home, groups, pages }) => {
  const others = pages.filter(({ id }) => id !== home?.id);
  const trees = [
    ...(home === null ? [] : [heroTree(home)]),
    ...(groups.length === 0 ? [] : [el('div', { class: 'pgtiles' }, ...groups.map(tileTree))]),
    ...(others.length === 0 ? [] : [rowsTree(others)]),
  ];
  return trees.length > 0 ? trees : [nothing()];
};

const nothing = () => el('div', { class: 'rempty' }, el('p', null, 'Nothing found'));
const failure = () => el('div', { class: 'mcenter', role: 'alert' }, el('p', null, 'Notion did not answer'), el('button', { class: 'mb sec', type: 'button', 'data-action': 'pg-retry' }, 'Try again'));
const blocks = (cls, count) => Array.from({ length: count }, () => el('span', { class: cls }));
const loading = (...trees) => el('div', { class: 'mloading pgwait', 'aria-busy': 'true', 'aria-label': 'Loading' }, ...trees);
const frontWait = () => loading(el('span', { class: 'msk pgsk-hero' }), el('div', { class: 'pgtiles' }, ...blocks('msk pgsk-tile', 6)));
const rowsWait = () => loading(...blocks('msk pgsk-row', 4));

/** `api.routine` posts the calls. The rest is as for the other pages. */
export function pagesPage({ root, behind, home, api, reduced, webApp, moved, focusElse }) {
  const make = (tree) => mount(document, tree);

  /** A layer with its way back, which slides over `under`. */
  const sheetOf = (under, label) => {
    const node = make(el('section', { class: 'rtpage pgpage', 'aria-label': label }));
    node.hidden = true;
    const back = make(el('button', { class: 'mback', type: 'button', 'data-action': 'pg-back' }, icon('back'), el('span', null, '')));
    const head = make(el('header', { class: 'mhead' }));
    head.append(back);
    const body = make(el('div', { class: 'mbody' }));
    node.append(head, body);
    root.append(node);
    node.addEventListener('click', press);
    body.addEventListener('scroll', () => node.classList.toggle('scrolled', body.scrollTop > 0));
    return { node, head, body, back: back.querySelector('span'), slide: movement({ behind: under, reduced }).slide, known: new Map(), shape: '' };
  };

  let open = false;
  /** The branches as last read, kept to be shown at once while they are read anew. */
  let kept = null;
  /** The last read got no answer: 'failed', or 'none' for a person without a branch. */
  let missed = null;
  let reading = null;
  /** The branch chosen with the switch, kept while the app is open. */
  let chosen = null;

  /** What the field asks for, what is asked of the server now and what it answered last. */
  let wanted = '';
  let asked = null;
  let found = null;
  let timer = null;

  /** The groups that are open, the lowest first, and their answers by id. */
  const stack = [];
  const layers = [];
  const groups = new Map();

  const press = (event) => {
    event.stopPropagation();
    const target = event.target.closest('[data-action]');
    const action = target?.dataset.action;
    if (action === 'pg-back') back();
    else if (action === 'pg-open') pick(target.dataset.id);
    else if (action === 'pg-branch') choose(target.dataset.id);
    else if (action === 'pg-retry') retry();
  };

  const front = sheetOf(behind, 'Pages');
  const title = make(el('h1', { class: 'tktitle' }, 'Pages'));
  title.setAttribute('tabindex', '-1');
  const field = document.createElement('input');
  field.setAttribute('type', 'search');
  field.setAttribute('placeholder', 'Search');
  field.setAttribute('aria-label', 'Search');
  field.setAttribute('maxlength', '100');
  const search = document.createElement('label');
  search.setAttribute('class', 'pgsearch');
  search.append(make(icon('search', 18)), field);
  const slot = make(el('div', { class: 'pgslot' }));
  front.body.append(title, search, slot);
  const branches = make(el('div', { class: 'pgswitch', role: 'group', 'aria-label': 'Branch' }));
  branches.hidden = true;
  front.head.append(branches);

  /** Puts `trees` into a slot, unless they say what is there; the focus stays with the same row. */
  const draw = (layer, into, what, trees) => {
    const next = JSON.stringify(what);
    if (next === layer.shape) return;
    layer.shape = next;
    const active = into.contains(document.activeElement) ? document.activeElement.dataset?.id : undefined;
    const top = layer.body.scrollTop;
    into.replaceChildren(...trees().map(make));
    layer.body.scrollTop = top;
    if (active !== undefined) [...into.querySelectorAll('[data-id]')].find((node) => node.dataset.id === active)?.focus({ preventScroll: true });
  };

  const branchNow = () => kept?.find(({ key }) => key === chosen) ?? kept?.[0];

  const drawSwitch = () => {
    const two = (kept?.length ?? 0) > 1;
    branches.hidden = !two;
    const current = branchNow();
    const next = two ? kept.map(({ key, name }) => el('button', { type: 'button', 'data-action': 'pg-branch', 'data-id': key, 'aria-pressed': String(key === current.key) }, name)) : [];
    const shown = [...branches.children];
    // The same buttons stay, so that the focus does too.
    if (shown.length === next.length && shown.every((node, at) => node.dataset.id === next[at].attrs['data-id'])) {
      shown.forEach((node, at) => node.setAttribute('aria-pressed', next[at].attrs['aria-pressed']));
    } else branches.replaceChildren(...next.map(make));
  };

  const drawFront = () => {
    if (!open) return;
    drawSwitch();
    front.known = new Map();
    if (wanted !== '') {
      if (found === null) return draw(front, slot, 'seeking', () => [rowsWait()]);
      if (found.failed) return draw(front, slot, 'search failed', () => [failure()]);
      found.items.forEach((card) => front.known.set(tokenOf(card), card));
      return draw(front, slot, found.items, () => (found.items.length > 0 ? [rowsTree(found.items)] : [nothing()]));
    }
    const branch = branchNow();
    if (branch === undefined) {
      if (missed === 'none') return draw(front, slot, 'none', () => [nothing()]);
      return missed === null ? draw(front, slot, 'loading', () => [frontWait()]) : draw(front, slot, 'failed', () => [failure()]);
    }
    if (branch.down) return draw(front, slot, ['down', branch.key], () => [failure()]);
    for (const card of [...branch.pages, ...(branch.home === null ? [] : [branch.home])]) front.known.set(tokenOf(card), card);
    for (const group of branch.groups) front.known.set(tokenOf(group), { group: true, ...group });
    // The home page opens what its card says, also where it has pages of its own.
    if (branch.home?.group) front.known.set(tokenOf(branch.home), branch.home);
    draw(front, slot, [branch.key, branch.home, branch.groups, branch.pages], () => frontTrees(branch));
  };

  const read = () => {
    reading ??= api.routine('pages', {}).then(({ status, body }) => {
      reading = null;
      if (status === 200 && body?.state === 'ok') {
        // A branch that does not answer keeps what was read of it.
        kept = body.branches.map((branch) => (branch.down ? (kept?.find(({ key, down }) => key === branch.key && !down) ?? branch) : branch));
        missed = null;
      } else if (status === 200 && body?.state === 'none') {
        kept = null;
        missed = 'none';
      } else missed = 'failed';
      drawFront();
    });
    return reading;
  };

  /** One search at a time; what was typed meanwhile is asked after it. */
  const seek = () => {
    if (asked !== null || wanted === '') return;
    asked = wanted;
    void api.routine('pages_search', { query: asked }).then(({ status, body }) => {
      const query = asked;
      asked = null;
      if (query !== wanted) {
        if (timer === null) seek();
        return;
      }
      const items = status === 200 && body?.state === 'ok' ? body.items : status === 200 && body?.state === 'none' ? [] : null;
      found = items === null ? { failed: true } : { items };
      drawFront();
    });
  };

  const typed = () => {
    const words = field.value.trim();
    clearTimeout(timer);
    timer = null;
    wanted = words.length < SEARCH_FROM ? '' : words;
    if (wanted === '') {
      found = null;
      drawFront();
      return;
    }
    // A failure does not stand over a new question.
    if (found?.failed) found = null;
    timer = setTimeout(() => {
      timer = null;
      seek();
    }, SEARCH_WAIT_MS);
    drawFront();
  };
  // The side menu takes every search field's words for its own list.
  field.addEventListener('input', (event) => {
    event.stopPropagation();
    typed();
  });

  const choose = (key) => {
    if (chosen === key) return;
    chosen = key;
    front.body.scrollTop = 0;
    drawFront();
  };

  /** The page behind a card opens in Notion. */
  const openPage = (card) => void openLink(webApp, `https://www.notion.so/${card.id.replaceAll('-', '')}`);

  const drawGroup = (depth) => {
    const view = stack[depth];
    const layer = layers[depth];
    const answer = groups.get(view.id);
    const head = answer ?? view.card;
    const items = answer === undefined ? [] : [...(answer.page === undefined ? [] : [{ ...view.card, id: answer.page, title: answer.title, icon: answer.icon, draft: answer.draft, group: false, self: true }]), ...answer.items];
    layer.known = new Map(items.map((card) => [tokenOf(card), card]));
    layer.back.textContent = depth === 0 ? 'Pages' : stack[depth - 1].card.title;
    layer.node.setAttribute('aria-label', head.title);
    view.title.textContent = head.title;
    view.icon.textContent = iconTree(head).children[0];
    const rest = answer === undefined ? (view.failed ? 'failed' : 'loading') : [view.id, answer.draft, items];
    draw(layer, view.slot, rest, () => {
      if (answer === undefined) return [view.failed ? failure() : rowsWait()];
      return [...(answer.draft && answer.page === undefined ? [el('span', { class: 'pgdraft' }, 'Draft')] : []), ...(items.length > 0 ? [rowsTree(items)] : [nothing()])];
    });
  };

  const readGroup = (view) =>
    void api.routine('pages_group', { id: view.id }).then(({ status, body }) => {
      if (status === 200 && body?.state === 'ok') {
        groups.set(view.id, body);
        view.failed = false;
      } else view.failed = true;
      const depth = stack.indexOf(view);
      if (depth >= 0) drawGroup(depth);
    });

  const topLayer = () => (stack.length === 0 ? front : layers[stack.length - 1]);

  const openGroup = (card, tone) => {
    const under = topLayer();
    const depth = stack.length;
    layers[depth] ??= sheetOf([under.node], 'Pages');
    const layer = layers[depth];
    const heading = make(el('h1', { class: 'pgtitle' }, card.title));
    heading.setAttribute('tabindex', '-1');
    const mark = make(el('span', { class: 'pgicon big', 'aria-hidden': 'true' }));
    const into = make(el('div', { class: 'pgslot' }));
    layer.body.replaceChildren(make(el('div', { class: `pghead ${tone}` })), into);
    layer.body.firstElementChild.append(mark, heading);
    layer.shape = '';
    const view = { id: card.id, card, tone, title: heading, icon: mark, slot: into, failed: false, from: tokenOf(card) };
    stack.push(view);
    drawGroup(depth);
    layer.body.scrollTop = 0;
    layer.node.classList.remove('scrolled');
    layer.slide(layer.node, true);
    under.node.inert = true;
    moved();
    heading.focus({ preventScroll: true });
    readGroup(view);
  };

  const pick = (token) => {
    const layer = topLayer();
    const card = layer.known.get(token);
    if (card === undefined) return;
    if (!card.group) return openPage(card);
    const place = stack.length === 0 ? (branchNow()?.groups.findIndex(({ id }) => id === card.id) ?? -1) : -1;
    openGroup(card, place >= 0 ? toneOf(place) : (stack.at(-1)?.tone ?? toneOf(0)));
  };

  const back = () => {
    if (stack.length === 0) return close();
    const view = stack.pop();
    const layer = layers[stack.length];
    const under = topLayer();
    layer.slide(layer.node, false);
    under.node.inert = false;
    moved();
    const row = [...under.body.querySelectorAll('[data-action="pg-open"]')].find((node) => node.dataset.id === view.from);
    (row ?? (stack.length === 0 ? title : stack.at(-1).title)).focus({ preventScroll: true });
  };

  const retry = () => {
    const view = stack.at(-1);
    if (view !== undefined) {
      view.failed = false;
      drawGroup(stack.length - 1);
      view.title.focus({ preventScroll: true });
      return readGroup(view);
    }
    title.focus({ preventScroll: true });
    if (wanted !== '') {
      found = null;
      drawFront();
      return seek();
    }
    missed = null;
    if (branchNow()?.down) kept = null;
    drawFront();
    void read();
  };

  const show = () => {
    if (open) return;
    open = true;
    missed = null;
    wanted = '';
    found = null;
    field.value = '';
    front.shape = '';
    front.back.textContent = home();
    drawFront();
    front.body.scrollTop = 0;
    front.node.classList.remove('scrolled');
    front.slide(front.node, true);
    moved();
    title.focus({ preventScroll: true });
    void read();
  };

  const close = ({ refocus = true } = {}) => {
    if (!open) return true;
    const top = topLayer();
    open = false;
    clearTimeout(timer);
    timer = null;
    // Left from a group, the group slides away and what lies under it goes at once.
    for (const layer of [front, ...layers.slice(0, stack.length)]) {
      if (layer !== top) Object.assign(layer.node, { hidden: true, inert: true });
    }
    stack.length = 0;
    top.slide(top.node, false);
    moved();
    if (refocus) focusElse();
    return true;
  };

  return {
    open: show,
    close,
    isOpen: () => open,
    /** For Telegram's Back and Escape: the group on top, then the front. */
    layers: [
      { open: () => stack.length > 0, close: () => back() },
      { open: () => open, close: () => close() },
    ],
  };
}
