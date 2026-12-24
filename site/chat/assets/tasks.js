// The My tasks page, on top of Settings: the person's open tasks in Linear, under the heading of when each is due. It
// also holds the answer of the call `tasks` for the row in Settings. Nothing of it is stored or logged.

import { el, icon } from './common.js?v=98a0073fd3a5';
import { dayOf, movement } from './feedbackShared.js?v=9c915ac8c0db';
import { mount } from './markdown.js?v=4a4feb8aeece';

const GROUPS = [['late', 'Late'], ['week', 'This week'], ['later', 'Later'], ['none', 'No date']];
/** What the call answers about tasks; anything else, such as the answer over the limit, is a failed read. */
const STATES = new Set(['ok', 'none', 'down']);

/** `at` is the task's place in the answer, which names its button. */
const taskTree = (task, at) =>
  el(
    'button',
    { class: 'tkrow', type: 'button', 'data-action': 'tk-open', 'data-id': String(at) },
    el(
      'span',
      { class: 'tktext' },
      el('span', { class: 'tkname' }, task.title),
      // A long team name gives way, so that the day stays.
      el('span', { class: task.group === 'late' ? 'tkline warn' : 'tkline' }, el('span', { class: 'tkteam' }, task.team), ...(task.due === null ? [] : [el('span', { class: 'tkdue' }, ` · ${dayOf(task.due)}`)])),
    ),
    icon('chevron', 16, '2'),
  );

const listTrees = ({ tasks, more }) => [
  ...GROUPS.flatMap(([group, head]) => {
    const own = tasks.flatMap((task, at) => (task.group === group ? [taskTree(task, at)] : []));
    return own.length === 0 ? [] : [el('h3', { class: 'sthead' }, head), el('div', { class: 'tklist' }, ...own)];
  }),
  ...(more > 0 ? [el('p', { class: 'tkmore' }, `${more} more in Linear`)] : []),
];

const failure = (words) => el('div', { class: 'mcenter', role: 'alert' }, el('p', null, words), el('button', { class: 'mb sec', type: 'button', 'data-action': 'tk-retry' }, 'Try again'));

/**
 * `api.routine('tasks')` is the call, `follow(url)` opens a task in Linear and `changed()` follows every answer. The
 * rest is as for the other pages.
 */
export function tasksPage({ root, behind, home, api, reduced, follow, changed, opened, moved, focusElse }) {
  const make = (tree) => mount(document, tree);
  const { slide } = movement({ behind, reduced });
  const page = make(el('section', { class: 'rtpage tkpage', 'aria-labelledby': 'tktitle' }));
  page.hidden = true;
  page.append(
    make(el('header', { class: 'mhead' }, el('button', { class: 'mback', type: 'button', 'data-action': 'tk-back' }, icon('back'), el('span', null, 'Settings')), el('h2', { id: 'tktitle' }, 'My tasks'))),
    make(el('div', { class: 'mbody' })),
  );
  root.append(page);
  const title = page.querySelector('h2');
  title.setAttribute('tabindex', '-1');
  const body = page.querySelector('.mbody');
  const back = page.querySelector('.mback span');

  let open = false;
  /** The last answer of the server, shown at once while it is read anew. */
  let kept = null;
  /** The last read got no answer about tasks. */
  let failed = false;
  /** The read under way; whoever asks meanwhile waits for the same one. */
  let pending = null;
  /** What is drawn, so that an answer that says the same leaves the rows alone, and the tasks behind the buttons. */
  let shape = '';
  let drawn = [];

  const view = () => {
    if (kept === null) return failed ? 'failed' : 'loading';
    if (kept.state === 'down') return 'down';
    return kept.state === 'ok' && kept.tasks.length > 0 ? 'list' : 'empty';
  };

  const treesOf = (what) => {
    if (what === 'loading') return [el('div', { class: 'mloading rlist', 'aria-busy': 'true', 'aria-label': 'Loading' }, ...[0, 1, 2, 3].map(() => el('span', { class: 'msk' })))];
    if (what === 'failed') return [failure('Couldn’t load your tasks')];
    if (what === 'down') return [failure('Linear did not answer')];
    if (what === 'empty') return [el('div', { class: 'rempty' }, el('p', null, 'No open tasks'))];
    return listTrees(kept);
  };

  const draw = () => {
    if (!open) return;
    const what = view();
    const next = JSON.stringify([what, what === 'list' ? [kept.tasks, kept.more] : null]);
    if (next === shape) return;
    shape = next;
    const active = body.contains(document.activeElement) ? document.activeElement : null;
    const held = drawn[active?.dataset.id]?.url;
    const top = body.scrollTop;
    drawn = what === 'list' ? kept.tasks : [];
    body.replaceChildren(...treesOf(what).map(make));
    body.scrollTop = top;
    if (active === null) return;
    // Back to the same task, wherever it stands now.
    const at = String(drawn.findIndex((task) => task.url === held));
    ([...body.querySelectorAll('[data-action="tk-open"]')].find((node) => node.dataset.id === at) ?? title).focus({ preventScroll: true });
  };

  const read = () => {
    pending ??= api.routine('tasks', {}).then((reply) => {
      pending = null;
      failed = !(reply.status === 200 && STATES.has(reply.body?.state));
      if (!failed) kept = reply.body;
      draw();
      changed();
    });
    return pending;
  };

  /** Forgets an answer that listed nothing to keep on screen, so that the wait for the next one shows. */
  const anew = () => {
    failed = false;
    if (kept?.state === 'down') kept = null;
  };

  const show = () => {
    if (open) return;
    opened();
    open = true;
    anew();
    shape = '';
    back.textContent = home();
    draw();
    body.scrollTop = 0;
    page.classList.remove('scrolled');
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
    if (target?.dataset.action === 'tk-back') close();
    else if (target?.dataset.action === 'tk-open') follow(drawn[target.dataset.id].url);
    else if (target?.dataset.action === 'tk-retry') {
      anew();
      draw();
      title.focus({ preventScroll: true });
      void read();
    }
  });
  body.addEventListener('scroll', () => page.classList.toggle('scrolled', body.scrollTop > 0));

  return {
    open: show,
    close,
    isOpen: () => open,
    read,
    /** The last answer about this person's tasks; null before the first one. */
    answer: () => kept,
    /** For Telegram's Back and Escape. */
    layers: [{ open: () => open, close: () => close() }],
  };
}
