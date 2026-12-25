// The Skills page, the commands the person made, and What Rais can do, a sentence for each thing Rais does for them. Both
// lie on top of Settings and read the call `skills`. Names and sentences reach them only as text nodes and labels, and
// nothing of them is stored or logged.

import { el, icon } from './common.js?v=98a0073fd3a5';
import { movement } from './feedbackShared.js?v=9c915ac8c0db';
import { mount } from './markdown.js?v=4a4feb8aeece';

/** Each heading of What Rais can do with its glyph and the server's groups that stand under it. */
const HEADINGS = [
  ['Tasks', 'tasks', ['linear', 'changes']],
  ['Chats', 'chat', ['memory', 'polls']],
  ['Runs by itself', 'sun', ['reminders']],
  ['People and pages', 'search', ['knowledge', 'people']],
  ['Meetings', 'cal', ['meetings']],
  ['Mail', 'inbox', ['mail']],
  ['UzSU', 'globe', ['uzsu']],
];
/** Stands in an example where the person's own link goes. */
const LINK = /\s*<link>/g;

const button = (cls, act, children, attrs = {}) => el('button', { class: cls, type: 'button', 'data-action': act, ...attrs }, ...children);

const skillTree = (skill) =>
  el(
    'div',
    { class: 'rrow' },
    button(
      'ropen',
      'sk-open',
      [
        el('span', { class: 'rtile', 'aria-hidden': 'true' }, icon('bolt', 18, '2')),
        el('span', { class: 'rtext' }, el('span', { class: 'rname' }, `/${skill.name}`), el('span', { class: 'rline' }, el('span', null, skill.text))),
      ],
      { 'data-id': skill.id },
    ),
  );

const newTree = (cls) => button(cls, 'sk-new', [icon('plus', 20, '2'), el('span', null, 'New skill')]);

/** `items` in the order of the answer, whose place names each row's button. */
const exampleTrees = (items) => {
  /** Two abilities may give the same sentence; it stands once, where it comes first. */
  const stood = new Set();
  return HEADINGS.flatMap(([head, glyph, groups]) => {
    const rows = groups.flatMap((group) =>
      items.flatMap((item, at) => {
        const words = item.example.replace(LINK, '');
        if (item.group !== group || stood.has(words)) return [];
        stood.add(words);
        return [button('strow', 'sk-use', [el('span', { class: 'stico', 'aria-hidden': 'true' }, icon(glyph, 18, '2')), el('span', { class: 'stex' }, words)], { 'data-id': String(at) })];
      }),
    );
    return rows.length === 0 ? [] : [el('h3', { class: 'sthead' }, head), el('div', { class: 'stcard' }, ...rows)];
  });
};

/**
 * A page over one part of the answer of `skills`. `spec` says which: the items `itemsOf` finds in the reply, their
 * `trees`, what stands there with none, its words, and what a press does. `opened`, `moved` and `focusElse` are as for
 * the other pages.
 */
function answerPage(spec, { root, behind, home, api, reduced, opened, moved, focusElse }) {
  const make = (tree) => mount(document, tree);
  const { slide } = movement({ behind, reduced });
  const page = make(el('section', { class: `rtpage ${spec.cls}`, 'aria-labelledby': `${spec.cls}-title` }));
  page.hidden = true;
  page.append(
    make(el('header', { class: 'mhead' }, button('mback', 'sk-back', [icon('back'), el('span', null, 'Settings')]), el('h2', { id: `${spec.cls}-title` }, spec.title))),
    make(el('div', { class: 'mbody' })),
  );
  root.append(page);
  const title = page.querySelector('h2');
  // Focused when the page comes in, and left out of Tab's round.
  title.setAttribute('tabindex', '-1');
  const body = page.querySelector('.mbody');
  const back = page.querySelector('.mback span');

  let open = false;
  /** The items of the last answer, shown at once on the next opening while it is read anew. */
  let kept = null;
  /** The last read got no answer. */
  let failed = false;
  let reads = 0;
  /** What is drawn, so that an answer that says the same leaves the rows alone. */
  let shape = '';

  /** The button of an action, of one row where `id` names it. */
  const control = (act, id) => [...body.querySelectorAll(`[data-action="${act}"]`)].find((node) => node.dataset.id === id);

  const view = () => {
    if (kept === null) return failed ? 'failed' : 'loading';
    return kept.length === 0 ? 'empty' : 'list';
  };

  const treesOf = (what) => {
    if (what === 'loading') return [el('div', { class: 'mloading rlist', 'aria-busy': 'true', 'aria-label': 'Loading' }, ...[0, 1, 2, 3].map(() => el('span', { class: 'msk' })))];
    if (what === 'failed') return [el('div', { class: 'mcenter', role: 'alert' }, el('p', null, spec.failed), button('mb sec', 'sk-retry', ['Try again']))];
    if (what === 'empty') return spec.none();
    return spec.trees(kept);
  };

  const edges = () => {
    page.classList.toggle('scrolled', body.scrollTop > 0);
    body.classList.toggle('below', body.scrollHeight - body.scrollTop - body.clientHeight > 1);
  };

  const draw = () => {
    if (!open) return;
    const what = view();
    const next = JSON.stringify([what, kept]);
    if (next === shape) return;
    shape = next;
    const active = body.contains(document.activeElement) ? document.activeElement : null;
    const top = body.scrollTop;
    body.replaceChildren(...treesOf(what).map(make));
    body.scrollTop = top;
    if (active !== null) (control(active.dataset.action, active.dataset.id) ?? title).focus({ preventScroll: true });
    edges();
  };

  const read = async () => {
    reads += 1;
    const turn = reads;
    const reply = await api.skills();
    if (turn !== reads) return;
    const items = reply.status === 200 ? spec.itemsOf(reply.body) : null;
    failed = items === null;
    if (items !== null) kept = items;
    draw();
  };

  const show = () => {
    if (open) return;
    opened();
    open = true;
    failed = false;
    shape = '';
    back.textContent = home();
    page.hidden = false;
    page.inert = false;
    draw();
    body.scrollTop = 0;
    slide(page, true);
    moved();
    title.focus({ preventScroll: true });
    void read();
  };

  const close = ({ refocus = true } = {}) => {
    if (!open) return true;
    open = false;
    slide(page, false);
    moved();
    if (refocus) focusElse();
    return true;
  };

  page.addEventListener('click', (event) => {
    event.stopPropagation();
    const target = event.target.closest('[data-action]');
    const name = target?.dataset.action;
    if (name === 'sk-back') close();
    else if (name === 'sk-retry') {
      failed = false;
      draw();
      title.focus({ preventScroll: true });
      void read();
    } else if (target !== null) {
      const id = target.dataset.id;
      // The row, or what stands in its place by the time the focus comes back.
      spec.press(kept, id, () => (control(name, id) ?? control('sk-new') ?? title).focus({ preventScroll: true }));
    }
  });
  body.addEventListener('scroll', edges);

  return {
    open: show,
    close,
    isOpen: () => open,
    /** Reads the list again after something in it was saved or deleted. */
    reread: () => {
      if (open) void read();
    },
    /** A sheet lies over the page, which then takes no part. */
    cover: (covered) => {
      if (open) page.inert = covered;
    },
    /** For Telegram's Back and Escape. */
    layers: [{ open: () => open, close: () => close() }],
  };
}

/** `api.skills()` is the call and `sheet()` the sheet that makes and edits a skill. */
export function skillsPage({ sheet, ...options }) {
  return answerPage(
    {
      cls: 'skpage',
      title: 'Skills',
      failed: 'Couldn’t load skills',
      // A built-in skill has a title; the person's own have none.
      itemsOf: (body) => (Array.isArray(body?.skills) ? body.skills.filter((skill) => skill?.title === undefined && typeof skill?.id === 'string' && typeof skill.name === 'string') : null),
      trees: (skills) => [el('div', { class: 'rlist' }, ...skills.map(skillTree)), newTree('swrow rnew')],
      none: () => [el('div', { class: 'rempty' }, el('p', null, 'No skills yet'), newTree('mb sec'))],
      press: (skills, id, refocus) => {
        const skill = skills?.find((own) => own.id === id);
        sheet().open(skill === undefined ? {} : { id: skill.id, name: skill.name, text: skill.text }, { back: refocus });
      },
    },
    options,
  );
}

/** `write(words)` closes the pages and puts the words into the field, where nothing stands yet; nothing is sent. */
export function examplesPage({ write, ...options }) {
  return answerPage(
    {
      cls: 'cdpage',
      title: 'What Rais can do',
      failed: 'Couldn’t load examples',
      itemsOf: (body) => (Array.isArray(body?.examples) ? body.examples.filter((item) => typeof item?.example === 'string') : null),
      trees: exampleTrees,
      none: () => [],
      press: (items, id) => {
        const { example } = items[id];
        const words = example.replace(LINK, '');
        // With the link left out, the caret waits a space behind the words for it.
        write(words === example ? words : `${words} `);
      },
    },
    options,
  );
}
