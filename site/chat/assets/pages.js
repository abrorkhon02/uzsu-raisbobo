// The Pages part: the Notion pages of the person's branches. The front with its search, and on top of it the groups,
// and the pages, each over the one it was opened from. Nothing of it is stored or logged.

import { el, icon, placeTile, placeWait, reloadButton, reloading } from './common.js?v=7b3fe16f990a';
import { dayOf, movement } from './feedbackShared.js?v=84eb0643f0ab';
import { linkOf, openLink } from './links.js?v=639101a03f4e';
import { mount } from './markdown.js?v=aec4a23e30e5';
import { pageAsk } from './pageAsk.js?v=fa31c3d71724';
import { askPages, blanks, draftTree, failure, failureWords, iconTree, loading, nothing, pageViews, tokenOf } from './notionPage.js?v=79aaccdbdba8';

const SEARCH_FROM = 2;
const SEARCH_WAIT_MS = 250;
/** The pages of groups take their colours in turn. */
const TONES = 6;

const COUNT_WORDS = { pages: ['page', 'pages'], rows: ['entry', 'entries'] };
const countOf = ({ count, kind }) => `${count} ${COUNT_WORDS[kind][count === 1 ? 0 : 1]}`;
const toneOf = (place) => `t${(place % TONES) + 1}`;
/** What stands under a title: the day of the last edit, the branch of a search result, and whether it is a draft. */
const metaTrees = ({ edited, branch, draft }) => {
  const words = [edited ? dayOf(edited.slice(0, 10)) : '', branch ?? ''].filter(Boolean);
  const trees = [...(words.length > 0 ? [el('span', null, words.join(' · '))] : []), ...(draft ? [draftTree()] : [])];
  return trees.length === 0 ? [] : [el('span', { class: 'pgmeta' }, ...trees)];
};

const opens = (cls, item, ...children) => el('button', { class: cls, type: 'button', 'data-action': 'pg-open', 'data-id': tokenOf(item) }, ...children);
const lineTrees = (line) => (line ? [el('span', { class: 'pgline' }, line)] : []);

const rowTree = (card) =>
  opens('pgrow', card, iconTree(card), el('span', { class: 'pgtext' }, el('span', { class: 'pgname' }, card.title), ...lineTrees(card.line), ...metaTrees(card)));
const rowsTree = (cards) => el('div', { class: 'pgrows' }, ...cards.map(rowTree));

/** The home page, on the place's tile. */
const heroTree = (card) =>
  placeTile(
    'pages',
    'button',
    { class: 'plhead pghero', type: 'button', 'data-action': 'pg-open', 'data-id': tokenOf(card) },
    el('span', { class: 'pltext pgtext' }, el('span', { class: 'pgname plbig' }, card.title), ...lineTrees(card.line), ...metaTrees(card)),
  );

const tileTree = (group) => opens('pgtile', group, el('span', { class: 'pgname' }, group.title), el('span', { class: 'pgcount' }, el('span', null, countOf(group)), ...(group.draft ? [draftTree()] : [])));

/** A head that opens nothing: the branch's name where it has no home page, or that it holds nothing. */
const nameTree = (words, cls = 'plhead') => placeTile('pages', 'div', { class: cls }, el('div', { class: 'pltext' }, el('p', { class: 'plbig' }, words)));

/** The other pages of the front, each with the way into it. */
const listTrees = (cards) => [
  el('h2', { class: 'tkhead' }, 'Pages'),
  el('div', { class: 'pgrows pgcards' }, ...cards.map((card) => opens('pgrow', card, card.icon ? iconTree(card) : el('span', { class: 'pgicon', 'aria-hidden': 'true' }, icon('page', 20)), el('span', { class: 'pgtext' }, el('span', { class: 'pgname' }, card.title), ...lineTrees(card.line), ...metaTrees(card)), icon('chevron', 18, '2')))),
];

const frontTrees = ({ name, home, groups, pages }) => {
  const others = pages.filter(({ id }) => id !== home?.id);
  if (home === null && groups.length === 0 && others.length === 0) return [nameTree('Nothing found', 'plhead rempty')];
  return [
    home === null ? nameTree(name) : heroTree(home),
    ...(groups.length === 0 ? [] : [el('div', { class: 'pgtiles' }, ...groups.map(tileTree))]),
    ...(others.length === 0 ? [] : listTrees(others)),
  ];
};

const frontWait = () => loading(placeWait('pages'), el('div', { class: 'pgtiles' }, ...blanks('msk pgsk-tile', 6)));
const rowsWait = () => loading(...blanks('msk pgsk-row', 4));
const frontFailure = (words) =>
  placeTile('pages', 'div', { class: 'plhead mcenter', role: 'alert' }, el('div', { class: 'pltext' }, el('p', { class: 'plbig' }, words), reloadButton({ 'data-action': 'pg-retry' })));

/** `api.routine` posts the calls. `asking` sends what is asked on a page to the main chat; `avatar` is Rais's picture. The rest is as for the other pages. */
export function pagesPage({ root, behind, home, api, reduced, webApp, moved, focusElse, asking, avatar }) {
  const make = (tree) => mount(document, tree);

  /** A layer with its way back, which slides over `under`. */
  const sheetOf = (under, label) => {
    const node = make(el('section', { class: 'rtpage pgpage', 'aria-label': label }));
    node.hidden = true;
    const back = make(el('button', { class: 'mback', type: 'button', 'data-action': 'pg-back' }, icon('back'), el('span', null, '')));
    const head = make(el('header', { class: 'mhead' }));
    // The title and the way to Notion, which only a page has.
    const top = make(el('span', { class: 'pgtop', 'aria-hidden': 'true' }, ''));
    const out = make(el('button', { class: 'pgout', type: 'button', 'data-action': 'pg-out', 'aria-label': 'Open in Notion' }, icon('external')));
    top.hidden = true;
    out.hidden = true;
    head.append(back, top, out);
    const body = make(el('div', { class: 'mbody' }));
    const asks = make(el('button', { class: 'tdask pgask', type: 'button', 'data-action': 'pg-ask' }, 'Ask Rais'));
    asks.hidden = true;
    // `make` takes no address of a picture.
    const face = document.createElement('img');
    face.setAttribute('src', avatar);
    face.setAttribute('alt', '');
    asks.prepend(face);
    node.append(head, body, asks);
    root.append(node);
    const layer = { node, head, body, top, out, asks, back: back.querySelector('span'), slide: movement({ behind: under, reduced }).slide, known: new Map(), shape: '' };
    node.addEventListener('click', press);
    node.addEventListener('keydown', (event) => {
      // Enter on a link inside the app; a web link is followed by the chat's handler of the whole page.
      if (event.key === 'Enter' && event.target.closest('span[data-action="pg-link"]') !== null) press(event);
    });
    body.addEventListener('scroll', () => scrolled(layer));
    return layer;
  };

  /** A page's cover lies under its header, which turns solid before the icon reaches it and takes the title after it. */
  const scrolled = (layer) => {
    const view = stack.find((each) => each.layer === layer);
    const doc = layer.node.classList.contains('pgdoc');
    layer.node.classList.toggle('scrolled', layer.body.scrollTop > (doc ? 40 : 0));
    layer.node.classList.toggle('titled', doc && layer.body.scrollTop > (view?.heading.offsetTop ?? 0) + (view?.heading.offsetHeight ?? 0) - 56);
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

  /** The groups and pages that are open, the lowest first, and the groups' answers by id. */
  const stack = [];
  const layers = [];
  const groups = new Map();

  const press = (event) => {
    event.stopPropagation();
    if (event.target.closest('a[href], a[data-url]') !== null) {
      event.preventDefault();
      void openLink(webApp, linkOf(event));
      return;
    }
    const target = event.target.closest('[data-action]');
    const action = target?.dataset.action;
    if (action === 'pg-back') back();
    else if (action === 'pg-open') pick(target.dataset.id, target);
    else if (action === 'pg-branch') choose(target.dataset.id);
    else if (action === 'pg-retry') void reloading(target, retry, () => (stack.at(-1)?.heading ?? title).focus({ preventScroll: true }));
    else if (action === 'pg-ask' || action?.startsWith('ask-')) asks.press(action);
    else if (action !== undefined) stack.at(-1)?.press?.(action, target);
  };

  const front = sheetOf(behind, 'Notion pages');
  /** What the first page lies over: the front, or the chat when the page was opened from a question there. */
  const beneath = [front.node];
  /** What was pressed in the chat to open that page; null when the pages were opened themselves. */
  let alone = null;
  const title = make(el('h1', { class: 'tktitle' }, 'Notion pages'));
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
      if (found.failed) return draw(front, slot, ['search failed', found.failed], () => [failure(found.failed)]);
      found.items.forEach((card) => front.known.set(tokenOf(card), card));
      return draw(front, slot, found.items, () => (found.items.length > 0 ? [rowsTree(found.items)] : [nothing()]));
    }
    const branch = branchNow();
    if (branch === undefined) {
      if (missed === 'none') return draw(front, slot, 'none', () => [nameTree('Nothing found', 'plhead rempty')]);
      return missed === null ? draw(front, slot, 'loading', () => [frontWait()]) : draw(front, slot, ['failed', missed], () => [frontFailure(missed)]);
    }
    if (branch.down) return draw(front, slot, ['down', branch.key], () => [frontFailure(failureWords({ status: 200 }))]);
    for (const card of [...branch.pages, ...(branch.home === null ? [] : [branch.home])]) front.known.set(tokenOf(card), card);
    for (const group of branch.groups) front.known.set(tokenOf(group), { group: true, ...group });
    // The home page opens what its card says, also where it has pages of its own.
    if (branch.home?.group) front.known.set(tokenOf(branch.home), branch.home);
    draw(front, slot, [branch.key, branch.name, branch.home, branch.groups, branch.pages], () => frontTrees(branch));
  };

  const read = () => {
    reading ??= askPages(api, 'pages', {}).then(({ status, body }) => {
      reading = null;
      if (status === 200 && body?.state === 'ok') {
        // A branch that does not answer keeps what was read of it.
        kept = body.branches.map((branch) => (branch.down ? (kept?.find(({ key, down }) => key === branch.key && !down) ?? branch) : branch));
        missed = null;
      } else if (status === 200 && body?.state === 'none') {
        kept = null;
        missed = 'none';
      } else missed = failureWords({ status, body });
      drawFront();
    });
    return reading;
  };

  /** One search at a time; what was typed meanwhile is asked after it. */
  const seek = () => {
    if (asked !== null || wanted === '') return;
    asked = wanted;
    return askPages(api, 'pages_search', { query: asked }, () => asked === wanted).then(({ status, body }) => {
      const query = asked;
      asked = null;
      if (query !== wanted) {
        if (timer === null) seek();
        return;
      }
      const items = status === 200 && body?.state === 'ok' ? body.items : status === 200 && body?.state === 'none' ? [] : null;
      found = items === null ? { failed: failureWords({ status, body }) } : { items };
      drawFront();
    });
  };

  const typed = () => {
    const words = field.value.trim();
    globalThis.clearTimeout(timer);
    timer = null;
    wanted = words.length < SEARCH_FROM ? '' : words;
    if (wanted === '') {
      found = null;
      drawFront();
      return;
    }
    // A failure does not stand over a new question.
    if (found?.failed) found = null;
    timer = globalThis.setTimeout(() => {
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

  const asks = pageAsk({
    asking,
    avatar,
    make,
    reduced,
    top: () => (open ? { layer: topLayer(), page: stack.at(-1)?.page?.() } : null),
    released: () => stack.forEach((view) => view.settle?.()),
  });
  const shifted = () => {
    asks.moved();
    moved();
  };
  const views = pageViews({ api, webApp, make, held: asks.holds });

  /** The way back and the name of each open layer, which an answer may have changed. */
  const named = () =>
    stack.forEach((view, depth) => {
      view.layer.back.textContent = depth > 0 ? stack[depth - 1].name() : alone === null ? 'Notion pages' : home();
      view.layer.node.setAttribute('aria-label', view.name() || 'Notion pages');
    });

  const groupView = (layer, card, tone) => {
    const heading = make(el('h1', { class: 'pgtitle' }, card.title));
    heading.setAttribute('tabindex', '-1');
    const mark = make(el('span', { class: 'pgicon big', 'aria-hidden': 'true' }));
    const slot = make(el('div', { class: 'pgslot' }));
    let failed = false;

    const view = {
      heading,
      name: () => groups.get(card.id)?.title ?? card.title,
      start: () => {
        const head = make(el('div', { class: `pghead ${tone}` }));
        head.append(mark, heading);
        layer.body.replaceChildren(head, slot);
        layer.shape = '';
        drawGroup();
      },
      read: () =>
        askPages(api, 'pages_group', { id: card.id }).then(({ status, body }) => {
          if (status === 200 && body?.state === 'ok') {
            groups.set(card.id, body);
            failed = false;
          } else failed = failureWords({ status, body });
          if (stack.includes(view)) drawGroup();
        }),
      retry: () => view.read(),
    };

    const drawGroup = () => {
      const answer = groups.get(card.id);
      const head = answer ?? card;
      const items = answer === undefined ? [] : [...(answer.page === undefined ? [] : [{ ...card, id: answer.page, title: answer.title, icon: answer.icon, draft: answer.draft, group: false }]), ...answer.items];
      layer.known = new Map(items.map((item) => [tokenOf(item), item]));
      heading.textContent = head.title;
      mark.textContent = iconTree(head).children[0];
      const rest = answer === undefined ? failed || 'loading' : [card.id, answer.draft, items];
      draw(layer, slot, rest, () => {
        if (answer === undefined) return [failed ? failure(failed) : rowsWait()];
        return [...(answer.draft && answer.page === undefined ? [draftTree()] : []), ...(items.length > 0 ? [rowsTree(items)] : [nothing()])];
      });
      named();
    };

    return view;
  };

  const topLayer = () => (stack.length === 0 ? front : stack.at(-1).layer);

  /** Puts a group or a page over what is shown; `from` is what was pressed, which takes the focus again. */
  const openOver = (card, tone, from) => {
    const under = topLayer();
    const depth = stack.length;
    layers[depth] ??= sheetOf(depth === 0 ? beneath : [under.node], 'Notion pages');
    const layer = layers[depth];
    const doc = card.group !== true;
    layer.node.classList.toggle('pgdoc', doc);
    layer.top.hidden = !doc;
    layer.out.hidden = !doc;
    layer.asks.hidden = true;
    layer.known = new Map();
    const view = doc ? views({ layer, card, tone, follow: openOver, live: () => stack.includes(view), named }) : groupView(layer, card, tone);
    Object.assign(view, { layer, tone, from, token: tokenOf(card) });
    stack.push(view);
    view.start();
    layer.slide(layer.node, true);
    // Only a shown layer takes a scroll place; a used one would keep its last.
    layer.body.scrollTop = 0;
    layer.node.classList.remove('scrolled', 'titled');
    under.node.inert = true;
    shifted();
    view.heading.focus({ preventScroll: true });
    view.read();
  };

  const pick = (token, from) => {
    const card = topLayer().known.get(token);
    if (card === undefined) return;
    const place = stack.length === 0 && card.group ? (branchNow()?.groups.findIndex(({ id }) => id === card.id) ?? -1) : -1;
    openOver(card, place >= 0 ? toneOf(place) : (stack.at(-1)?.tone ?? toneOf(0)), from);
  };

  const back = () => {
    // A page opened from the chat goes back there.
    if (stack.length === (alone === null ? 0 : 1)) return close();
    const view = stack.pop();
    const under = topLayer();
    view.layer.slide(view.layer.node, false);
    under.node.inert = false;
    shifted();
    // What was pressed, or what a new draw put in its place.
    const row = under.body.contains(view.from) ? view.from : [...under.body.querySelectorAll('[data-id]')].find((node) => node.dataset.id === view.token);
    (row ?? (stack.length === 0 ? title : stack.at(-1).heading)).focus({ preventScroll: true });
  };

  /** Asks again for what failed on the layer on top; what is shown stands until the answer. */
  const retry = () => {
    const view = stack.at(-1);
    if (view !== undefined) return view.retry();
    return wanted === '' ? read() : seek();
  };

  const show = () => {
    if (open) return;
    open = true;
    beneath.splice(0, beneath.length, front.node);
    missed = null;
    wanted = '';
    found = null;
    field.value = '';
    front.shape = '';
    front.back.textContent = home();
    drawFront();
    front.slide(front.node, true);
    front.body.scrollTop = 0;
    front.node.classList.remove('scrolled');
    shifted();
    title.focus({ preventScroll: true });
    void read();
  };

  /** One page over the chat: at the `words` a question quoted, where one did. The pages are closed when this is asked. */
  const openAt = (card, words, from) => {
    open = true;
    alone = from;
    Object.assign(front.node, { hidden: true, inert: true });
    beneath.splice(0, beneath.length, ...behind);
    openOver(card, toneOf(0), from);
    const view = stack[0];
    if (words !== undefined) view.seek(() => asks.show(view.layer, words));
  };

  const close = ({ refocus = true } = {}) => {
    if (!open) return true;
    const top = topLayer();
    open = false;
    globalThis.clearTimeout(timer);
    timer = null;
    // Left from a group, the group slides away and what lies under it goes at once.
    for (const layer of [front, ...stack.map((view) => view.layer)]) {
      if (layer !== top) Object.assign(layer.node, { hidden: true, inert: true });
    }
    stack.length = 0;
    top.slide(top.node, false);
    const from = alone;
    alone = null;
    shifted();
    if (refocus) {
      if (from?.isConnected) from.focus({ preventScroll: true });
      else focusElse();
    }
    return true;
  };

  return {
    open: show,
    openAt,
    close,
    isOpen: () => open,
    /** For Telegram's Back and Escape: the field and the bar at selected words, what lies on top, then the front. `arrival` marks what a link opens. */
    layers: [
      ...asks.layers,
      { arrival: true, open: () => stack.length > 0, close: () => back() },
      {
        open: () => open,
        close: (byKey) => {
          if (!byKey || field.value === '') return close();
          field.value = '';
          typed();
        },
      },
    ],
  };
}
