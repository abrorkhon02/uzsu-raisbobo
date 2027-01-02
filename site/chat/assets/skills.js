// The Skills page, the commands the person made and below them a sentence for each thing Rais does for them, and the page
// What's new, the release notes: the newest on a tile, the older ones in a line by day. Each note wears the picture and
// colour of the place it is about. Both lie on top of My profile. Names and sentences reach them only as text nodes and
// labels, and nothing of them is stored or logged.

import { art, el, icon, placeTile, placeWait, reloadButton, reloading } from './common.js?v=d2b1d9a14eb6';
import { arrival, movement } from './feedbackShared.js?v=7d29c4f79653';
import { mount } from './markdown.js?v=f8b54a388319';
import { addDays, today } from './taskParts.js?v=5cd4b6c25f2c';

/** Each heading of what Rais can do with its glyph and the server's groups that stand under it. */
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
        icon('chevron', 18, '2'),
      ],
      { 'data-id': skill.id },
    ),
  );

/** How many skills are the person's own, and the way to a new one, on the place's tile. */
const headTree = (count) =>
  placeTile(
    'skills',
    'div',
    { class: count === 0 ? 'plhead rempty' : 'plhead' },
    el('div', { class: 'pltext' }, el('p', { class: 'plbig' }, count === 0 ? 'No skills yet' : `${count} of your own`), button('plbtn', 'sk-new', [icon('plus', 18, '2.4'), el('span', null, 'New skill')])),
  );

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

/** The head, the person's own skills, and what Rais can do under its headings. */
const skillTrees = ({ own, examples }) => [
  headTree(own.length),
  ...(own.length === 0 ? [] : [el('h3', { class: 'tkhead' }, 'Yours'), el('div', { class: 'rlist' }, ...own.map(skillTree))]),
  ...exampleTrees(examples),
];

/** The places a release note may name; one that names none, or one unknown here, wears the gift box. */
const PLACES = new Set(['people', 'tasks', 'pages', 'questions', 'skills', 'feedback', 'rais', 'mosh']);
const placeOf = ({ place }) => (PLACES.has(place) ? place : 'news');

/** A day as What's new names it. */
const dayName = (day) => {
  const now = today();
  if (day === now) return 'Today';
  if (day === addDays(now, -1)) return 'Yesterday';
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${day}T00:00:00Z`));
};

const linesTree = (items, cls) => (items.length === 1 ? el('p', { class: cls }, items[0]) : el('ul', { class: cls }, ...items.map((item) => el('li', null, item))));

/** The newest note on a tile with its lines below, the older ones with their picture in the margin, by day. */
const noteTrees = ([first, ...older]) => {
  if (first === undefined) return [];
  let day = first.day;
  return [
    placeTile(placeOf(first), 'div', { class: 'nwcover' }, el('p', { class: 'nwwhen' }, `${dayName(first.day)} · ${first.version}`), el('h2', { class: 'nwbig' }, first.title)),
    ...(first.items.length === 0 ? [] : [linesTree(first.items, 'nwlead')]),
    ...older.flatMap((note) => {
      const head = note.day === day ? [] : [el('h2', { class: 'nwday' }, dayName(note.day))];
      day = note.day;
      return [
        ...head,
        el(
          'div',
          { class: 'nwentry' },
          el('div', { class: 'nwmargin' }, art(placeOf(note), true), el('span', null, note.version)),
          el('div', { class: 'nwwords' }, el('h3', null, note.title), ...(note.items.length === 0 ? [] : [linesTree(note.items, 'nwlist')])),
        ),
      ];
    }),
  ];
};

/**
 * A page over the answer of one call. `spec` says which: the call it `read`s, what `itemsOf` finds in the reply, its
 * `trees`, its words, and what a press does. `opened`, `moved` and `focusElse` are as for the other pages.
 */
function answerPage(spec, { root, behind, home, api, reduced, opened, moved, focusElse }) {
  const make = (tree) => mount(document, tree);
  const { slide } = movement({ behind, reduced });
  const page = make(el('section', { class: `rtpage ${spec.cls}`, 'aria-labelledby': `${spec.cls}-title` }));
  page.hidden = true;
  // Holds the focus while it slides in.
  page.setAttribute('tabindex', '-1');
  page.append(make(el('header', { class: 'mhead' }, button('mback', 'sk-back', [icon('back'), el('span', null, 'My profile')]))), make(el('div', { class: 'mbody' })));
  root.append(page);
  const title = make(el('h1', { class: 'tktitle pltitle', id: `${spec.cls}-title` }, spec.title));
  // Focused when the page comes in, and left out of Tab's round.
  title.setAttribute('tabindex', '-1');
  const body = page.querySelector('.mbody');
  /** What is drawn anew stands under the title, which stays. */
  const slot = make(el('div', { class: 'plslot' }));
  body.append(title, slot);
  const back = page.querySelector('.mback span');

  let open = false;
  /** Whether the page has arrived. */
  let there = () => true;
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
    return 'list';
  };

  const treesOf = (what) => {
    if (what === 'loading') return [el('div', { class: 'mloading rlist', 'aria-busy': 'true', 'aria-label': 'Loading' }, placeWait(spec.place), ...[0, 1, 2, 3].map(() => el('span', { class: 'msk' })))];
    if (what === 'failed')
      return [placeTile(spec.place, 'div', { class: 'plhead mcenter', role: 'alert' }, el('div', { class: 'pltext' }, el('p', { class: 'plbig' }, spec.failed), reloadButton({ 'data-action': 'sk-retry' })))];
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
    slot.replaceChildren(...treesOf(what).map(make));
    body.scrollTop = top;
    if (active !== null) (control(active.dataset.action, active.dataset.id) ?? title).focus({ preventScroll: true });
    edges();
  };

  const read = async () => {
    reads += 1;
    const turn = reads;
    const reply = await spec.read(api);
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
    draw();
    const run = slide(page, true);
    body.scrollTop = 0;
    moved();
    there = arrival(page, run, title);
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
    else if (!there()) return;
    else if (name === 'sk-retry') void reloading(target, read, () => title.focus({ preventScroll: true }));
    else if (target !== null) {
      const id = target.dataset.id;
      // The row, or what stands in its place by the time the focus comes back.
      spec.press?.(kept, name, id, () => (control(name, id) ?? control('sk-new') ?? title).focus({ preventScroll: true }));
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

/**
 * `api.skills()` is the call and `sheet()` the sheet that makes and edits a skill. `write(words)` closes the pages and puts
 * the words into the field, where nothing stands yet; nothing is sent.
 */
export function skillsPage({ sheet, write, ...options }) {
  return answerPage(
    {
      cls: 'skpage',
      place: 'skills',
      title: 'Skills',
      failed: 'Couldn’t load skills',
      read: (api) => api.skills(),
      // A built-in skill has a title; the person's own have none.
      itemsOf: (body) =>
        Array.isArray(body?.skills)
          ? {
              own: body.skills.filter((skill) => skill?.title === undefined && typeof skill?.id === 'string' && typeof skill.name === 'string'),
              examples: (Array.isArray(body.examples) ? body.examples : []).filter((item) => typeof item?.example === 'string'),
            }
          : null,
      trees: skillTrees,
      press: ({ own, examples }, name, id, refocus) => {
        if (name === 'sk-use') {
          const { example } = examples[id];
          const words = example.replace(LINK, '');
          // With the link left out, the caret waits a space behind the words for it.
          return write(words === example ? words : `${words} `);
        }
        const skill = own.find((each) => each.id === id);
        sheet().open(skill === undefined ? {} : { id: skill.id, name: skill.name, text: skill.text }, { back: refocus });
      },
    },
    options,
  );
}

/** What's new: the release notes the server gives, newest first. */
export function newsPage(options) {
  return answerPage(
    {
      cls: 'nwpage',
      place: 'news',
      title: 'What’s new',
      failed: 'Couldn’t load what’s new',
      read: (api) => api.routine('news', {}),
      itemsOf: (body) => (Array.isArray(body?.notes) ? body.notes.filter((note) => typeof note?.version === 'string' && typeof note.day === 'string' && Array.isArray(note.items)) : null),
      trees: noteTrees,
    },
    options,
  );
}
