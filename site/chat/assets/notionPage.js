// One Notion page, drawn from the blocks of the server, and the small parts the Pages layers share. A page is kept in
// memory while the app is open; nothing of it is stored or logged.

import { el, icon, reloadButton } from './common.js?v=4c34d4c7f64a';
import { dayOf } from './feedbackShared.js?v=d7fc2d3e6142';
import { openLink, webAddress } from './links.js?v=659a81f6858a';
import { LIMIT_LINE } from './taskParts.js?v=100ac097b8ad';

/** A page read longer ago than this is read again when it is opened. */
const FRESH_MS = 10 * 60_000;
const COPIED_MS = 1500;
const AGAIN_MS = 2000;
/** An emoji at the start of a heading. */
const EMOJI = /^(?:\p{Regional_Indicator}{2}|[#*0-9]\uFE0F\u20E3|(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}(?=[\uFE0F\p{Emoji_Modifier}]))[\uFE0F\p{Emoji_Modifier}]*(?:\u200D\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*)*)\s*/u;

/** The id as an attribute may hold it. */
export const tokenOf = ({ id }) => id.replace(/[^\w-]/g, '_');
const glyphOf = ({ icon: own, title }) => own || ([...title.trim()][0] ?? '').toUpperCase();
/** The page's own icon, else the first letter of its title. */
export const iconTree = (card, cls = '') => el('span', { class: `pgicon${cls}`, 'aria-hidden': 'true' }, glyphOf(card));
export const draftTree = () => el('span', { class: 'pgdraft' }, 'Draft');
export const nothing = () => el('div', { class: 'rempty' }, el('p', null, 'Nothing found'));
export const failure = (words) => el('div', { class: 'mcenter', role: 'alert' }, el('p', null, words), reloadButton({ 'data-action': 'pg-retry' }));
/** What to say of a call that got no answer: our own limit, the check of the person in Telegram, a right that is gone, else Notion. */
export const failureWords = ({ status, body }) => {
  if (status === 429) return LIMIT_LINE;
  if (status === 403) return 'Not available';
  return status === 503 && body?.state === 'busy' ? 'Telegram did not answer' : 'Notion did not answer';
};
export const loading = (...trees) => el('div', { class: 'mloading pgwait', 'aria-busy': 'true', 'aria-label': 'Loading' }, ...trees);
export const blanks = (cls, count) => Array.from({ length: count }, () => el('span', { class: cls }));

/** Asks for something of the Pages part; one the server has no room for (429) is asked for once more while it is still `wanted`. */
export const askPages = async (api, action, body, wanted = () => true) => {
  const first = await api.routine(action, body);
  if (first.status !== 429) return first;
  await new Promise((done) => globalThis.setTimeout(done, AGAIN_MS));
  return wanted() ? api.routine(action, body) : first;
};

const addressOf = (id) => `https://www.notion.so/${id.replaceAll('-', '')}`;
const plainOf = (spans) => spans.map(({ t }) => t).join('');

/** A run of text. `link` gives the id by which a page of the app is opened. */
const spanTree = (span, link) => {
  let tree = span.t;
  if (span.c) tree = el('code', null, tree);
  if (span.s) tree = el('span', { class: 'pgs' }, tree);
  if (span.i) tree = el('i', null, tree);
  if (span.b) tree = el('b', null, tree);
  if (span.a === undefined) return tree;
  // The app's link rule takes web addresses alone; anything else stays text.
  if (typeof span.a === 'string') return webAddress(span.a) === null ? tree : el('a', { href: span.a }, tree);
  const id = link({ id: span.a.page, group: span.a.group === true, title: '', icon: null });
  return el('span', { class: 'pgto', role: 'link', tabindex: '0', 'data-action': 'pg-link', 'data-id': id }, tree);
};

/** The trees of a page's blocks. `page` collects what a press needs: where links lead and what a copy takes. */
function blockTrees(page) {
  const link = (target) => {
    const id = tokenOf(target);
    // A link with a title says more of the page than one inside a text.
    if (!page.links.get(id)?.title) page.links.set(id, target);
    return id;
  };
  const text = (spans, cls = '') => el('div', { class: `pgtx${cls}` }, ...spans.map((span) => spanTree(span, link)));
  const kids = (blocks, path) => (blocks === undefined ? [] : [el('div', { class: 'pgkids' }, ...flow(blocks, path))]);
  const row = (attrs, mark, name, end) => el(attrs === null ? 'div' : 'button', { class: 'pgref', ...(attrs === null ? {} : { type: 'button', ...attrs }) }, mark, el('span', { class: 'pgrefname' }, name), ...(end ? [icon(end, 16)] : []));
  const markOf = (name) => el('span', { class: 'pgicon', 'aria-hidden': 'true' }, icon(name, 18));

  const callout = (block, path, cls) => {
    const mark = block.icon ? [el('span', { class: 'pgem', 'aria-hidden': 'true' }, block.icon)] : [];
    const words = block.text.length > 0 ? [text(block.text)] : [];
    const below = block.children === undefined ? [] : flow(block.children, path);
    // With blocks below, the callout's own line is their title beside the icon, and they take the whole width.
    if (mark.length > 0 && words.length > 0 && below.length > 0) return el('div', { class: `${cls} titled` }, el('div', { class: 'pgcallhead' }, ...mark, ...words), el('div', { class: 'pgflow' }, ...below));
    return el('div', { class: cls }, ...mark, el('div', { class: 'pgflow' }, ...words, ...below));
  };

  const toggle = (block, path) => {
    if (block.children === undefined) return text(block.text);
    const open = page.open.has(path);
    const attrs = { type: 'button', 'data-action': 'pg-toggle', 'data-id': path, 'aria-expanded': String(open) };
    // A link may not stand inside a button, so a title with one has the arrow alone as its button.
    const head = block.text.some((span) => span.a !== undefined)
      ? el('div', { class: 'pgtogrow' }, el('button', { class: 'pgtogarrow', ...attrs, 'aria-label': plainOf(block.text) }, icon('chevron', 16)), text(block.text))
      : el('button', { class: 'pgtogrow', ...attrs }, el('span', { class: 'pgtogarrow' }, icon('chevron', 16)), text(block.text));
    return el('div', { class: `pgtoggle${open ? '' : ' shut'}` }, head, ...kids(block.children, path));
  };

  const todo = (block, path) =>
    el(
      'div',
      { class: `pgtodo${block.done ? ' done' : ''}` },
      el('span', { class: 'pgbox', role: 'img', 'aria-label': block.done ? 'Done' : 'Not done' }, ...(block.done ? [icon('check', 14, '2.5')] : [])),
      el('div', { class: 'pgflow' }, text(block.text), ...kids(block.children, path)),
    );

  const table = ({ head, rows }) => {
    const cells = (tag, line) => el('tr', null, ...line.map((spans) => el(tag, tag === 'th' ? { scope: 'col' } : null, text(spans, ' pgcell'))));
    return el(
      'div',
      { class: 'pgtable', tabindex: '0' },
      el('table', null, ...(head === null ? [] : [el('thead', null, cells('th', head))]), el('tbody', null, ...rows.map((line) => cells('td', line)))),
    );
  };

  const code = (block, path) => {
    page.codes.set(path, block.text);
    return el('div', { class: 'pgcode' }, el('pre', null, el('code', null, block.text)), el('button', { class: 'pgcopy', type: 'button', 'data-action': 'pg-copy', 'data-id': path, 'aria-label': 'Copy' }, icon('copy', 16)));
  };

  const linked = (block) => {
    if (block.id === undefined) return row(null, iconTree(block), block.title);
    const id = link({ id: block.id, group: block.group === true, title: block.title, icon: block.icon });
    return row({ 'data-action': 'pg-link', 'data-id': id }, iconTree(block), block.title, 'chevron');
  };

  const web = ({ url, title }) => {
    const address = webAddress(url);
    const name = title || (address === null ? url : address.hostname);
    return address === null ? row(null, markOf('globe'), name) : el('a', { class: 'pgref', href: url }, markOf('globe'), el('span', { class: 'pgrefname' }, name), icon('external', 16));
  };

  const one = (block, path) => {
    switch (block.type) {
      case 'heading':
        return el('h3', { class: 'pgsub' }, ...block.text.map((span) => spanTree(span, link)));
      case 'text':
        return block.children === undefined ? text(block.text) : el('div', { class: 'pgflow' }, text(block.text), ...kids(block.children, path));
      case 'quote':
        return el('div', { class: 'pgquote' }, icon('quote', 18), el('div', { class: 'pgflow' }, text(block.text), ...kids(block.children, path)));
      case 'toggle':
        return toggle(block, path);
      case 'todo':
        return todo(block, path);
      case 'callout':
        return callout(block, path, `pgcall ${block.tone}`);
      case 'code':
        return code(block, path);
      case 'divider':
        return el('div', { class: 'pghr', role: 'separator' });
      case 'table':
        return table(block);
      case 'file':
        return row({ 'data-action': 'pg-out' }, markOf('file'), block.name || 'Open in Notion', 'external');
      case 'page':
        return linked(block);
      case 'link':
        return web(block);
      default:
        return el('div', null);
    }
  };

  /** Blocks in their order; bullets or numbers that follow each other are one list, so numbers count per run. */
  function flow(blocks, path) {
    const trees = [];
    for (let at = 0; at < blocks.length; ) {
      const { type } = blocks[at];
      if (type !== 'bullet' && type !== 'number') {
        trees.push(one(blocks[at], `${path}-${at}`));
        at += 1;
        continue;
      }
      const items = [];
      for (; blocks[at]?.type === type; at += 1) items.push(el('li', null, text(blocks[at].text), ...kids(blocks[at].children, `${path}-${at}`)));
      trees.push(el(type === 'bullet' ? 'ul' : 'ol', { class: 'pglist' }, ...items));
    }
    return trees;
  }

  const todosOf = (blocks) => blocks.flatMap((block) => [...(block.type === 'todo' ? [block] : []), ...todosOf(block.children ?? [])]);

  /** The card a level 1 or 2 heading opens. */
  const card = ({ head, blocks }, path) => {
    const [first, ...others] = head.text;
    const emoji = first === undefined ? null : EMOJI.exec(first.t);
    const spans = emoji === null ? head.text : [{ ...first, t: first.t.slice(emoji[0].length) }, ...others].filter((span) => span.t !== '');
    const todos = blocks.length > 0 && blocks.every(({ type }) => type === 'todo') ? todosOf(blocks) : [];
    const done = todos.filter((each) => each.done).length;
    // A card that is one callout takes its tone as a whole.
    const alone = blocks.length === 1 && blocks[0].type === 'callout' ? blocks[0] : null;
    const body = alone === null ? flow(blocks, path) : [callout(alone, `${path}-0`, 'pgcall bare')];
    return el(
      'section',
      { class: `pgcard${alone === null ? '' : ` ${alone.tone}`}` },
      el(
        'div',
        { class: 'pgchead' },
        ...(emoji === null ? [] : [el('span', { class: 'pgicon', 'aria-hidden': 'true' }, emoji[0].trim())]),
        el('h2', null, ...spans.map((span) => spanTree(span, link))),
        ...(todos.length > 0 ? [el('span', { class: 'pgof' }, `${done} of ${todos.length}`)] : []),
      ),
      ...(todos.length > 0 ? [el('div', { class: 'pgbar', 'data-n': String(Math.round((done / todos.length) * 100)), 'aria-hidden': 'true' }, el('i', null))] : []),
      ...(body.length > 0 ? [el('div', { class: 'pgflow' }, ...body)] : []),
    );
  };

  return (blocks) => {
    const parts = [{ head: null, blocks: [], at: 0 }];
    blocks.forEach((block, at) => {
      if (block.type === 'heading' && block.level < 3) parts.push({ head: block, blocks: [], at });
      else parts.at(-1).blocks.push(block);
    });
    return parts.flatMap((part) => {
      if (part.head !== null) return [card(part, `${part.at}`)];
      return part.blocks.length > 0 ? [el('div', { class: 'pgflow' }, ...flow(part.blocks, 'top'))] : [];
    });
  };
}

const propTree = ({ name, text, url }) => {
  const address = url ? webAddress(url) : null;
  return el('div', { class: 'pgprop' }, el('span', { class: 'pgkey' }, name), el('span', { class: 'pgval' }, address === null ? text : el('a', { href: url }, webAddress(text) === null ? text : address.hostname)));
};

/**
 * Gives the view of one page on a layer. `follow(card, tone, from)` goes on to another page or group, `live` says
 * whether the view is still on the stack, and `named` runs after each draw, for what carries its title. While
 * `held(layer)`, a page that is shown is not drawn anew; `settle` draws it then.
 */
export function pageViews({ api, webApp, make, held }) {
  /** The pages read, by id. */
  const kept = new Map();

  return ({ layer, card, tone, follow, live, named }) => {
    let page = kept.get(card.id)?.page;
    /** The last read gave no page: 'failed', or 'gone' for one that is not the person's to open. */
    let missed = null;
    let shape = null;
    /** A newer state waits for a selection or an open field to go. */
    let owed = false;
    /** Shows the words a question quoted; kept until the read of the page has answered. */
    let sought = null;
    const look = () => {
      if (page !== undefined) sought?.();
    };
    const found = { links: new Map(), codes: new Map(), open: new Set() };
    const blocks = blockTrees(found);

    const band = make(el('div', { class: `pgband ${tone}`, 'aria-hidden': 'true' }));
    const column = make(el('div', { class: 'pgcol' }));
    const mark = make(el('span', { class: 'pgicon big pgmark', 'aria-hidden': 'true' }));
    const heading = make(el('h1', { class: 'pgh1' }, card.title));
    heading.setAttribute('tabindex', '-1');
    const under = make(el('div', { class: 'pgunder' }));
    column.append(mark, heading, under);

    const trees = () => {
      if (page === undefined) {
        if (missed !== null) return [missed === 'gone' ? nothing() : failure(missed)];
        return [el('div', { class: 'pgby' }), loading(...blanks('msk pgsk-row', 3))];
      }
      const props = page.props.filter(({ text }) => text !== '');
      const next = page.next;
      const onward = next === null ? null : tokenOf(next);
      if (next !== null) found.links.set(onward, { ...next, group: false });
      return [
        el('div', { class: 'pgby' }, el('span', null, [dayOf(page.edited.slice(0, 10)), `${page.minutes} min`].filter(Boolean).join(' · ')), ...(page.draft ? [draftTree()] : [])),
        ...(props.length > 0 ? [el('div', { class: 'pgprops' }, ...props.map(propTree))] : []),
        el(
          'div',
          { class: 'pgdocbody' },
          ...blocks(page.blocks),
          ...(next === null
            ? []
            : [el('button', { class: 'pgnext', type: 'button', 'data-action': 'pg-link', 'data-id': onward }, el('span', { class: 'pgtext' }, el('span', { class: 'pgkey' }, 'Next'), el('span', { class: 'pgname' }, next.title)), icon('chevron', 16))]),
          ...(page.cut ? [el('button', { class: 'pgnext', type: 'button', 'data-action': 'pg-out' }, el('span', { class: 'pgtext' }, el('span', { class: 'pgname' }, 'Continue in Notion')), icon('external', 16))] : []),
        ),
      ];
    };

    const name = () => (page ?? card).title;

    const draw = () => {
      const head = page ?? card;
      heading.textContent = head.title;
      mark.textContent = glyphOf(head);
      layer.top.textContent = head.title;
      layer.asks.hidden = page === undefined;
      const what = JSON.stringify(page ?? missed);
      owed = what !== shape && shape !== null && held(layer);
      if (what !== shape && !owed) {
        shape = what;
        const top = layer.body.scrollTop;
        found.links.clear();
        found.codes.clear();
        under.replaceChildren(...trees().map(make));
        for (const bar of under.querySelectorAll('.pgbar')) bar.firstElementChild.style.width = `${bar.dataset.n}%`;
        layer.body.scrollTop = top;
        look();
      }
      named();
    };

    const read = () => {
      const at = kept.get(card.id)?.at;
      if (at !== undefined && Date.now() - at < FRESH_MS) return;
      return askPages(api, 'notion_page', { id: card.id }).then(({ status, body }) => {
        if (status === 200 && body?.state === 'ok') {
          page = body.page;
          missed = null;
          // What Notion did not give anew is asked for at the next opening.
          kept.set(card.id, { page, at: body.stale ? 0 : Date.now() });
        } else if (status === 403) {
          kept.delete(card.id);
          page = undefined;
          missed = 'gone';
        } else missed = failureWords({ status, body });
        if (live()) draw();
        sought = null;
      });
    };

    const out = () => void openLink(webApp, page?.url ?? addressOf(card.id));

    const copy = (button) =>
      void globalThis.navigator?.clipboard?.writeText(found.codes.get(button.dataset.id)).then(
        () => {
          button.replaceChildren(make(icon('check', 16)));
          globalThis.setTimeout(() => button.replaceChildren(make(icon('copy', 16))), COPIED_MS);
        },
        // A refused clipboard shows nothing.
        () => {},
      );

    return {
      heading,
      name,
      page: () => page,
      seek: (show) => {
        sought = show;
        look();
      },
      settle: () => {
        if (owed && !held(layer)) draw();
      },
      start: () => {
        layer.body.replaceChildren(band, column);
        draw();
      },
      read,
      retry: () => read(),
      press: (action, target) => {
        if (action === 'pg-link') follow(found.links.get(target.dataset.id), tone, target);
        else if (action === 'pg-out') out();
        else if (action === 'pg-copy') copy(target);
        else if (action === 'pg-toggle') {
          const path = target.dataset.id;
          const open = !found.open.has(path);
          found.open[open ? 'add' : 'delete'](path);
          target.closest('.pgtoggle').classList.toggle('shut', !open);
          target.setAttribute('aria-expanded', String(open));
        }
      },
    };
  };
}
