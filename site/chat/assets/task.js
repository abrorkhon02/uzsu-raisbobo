// One task, on top of the My tasks list: its status, priority, assignee, deadline and labels as chips, its text and its
// comments, read with the call `task`. The text and the comments are somebody's writing: they reach the page only through
// the app's own Markdown, without pictures, and their links follow the app's link rule. A chip opens its choice and the
// button at the top the whole menu (taskSurface.js); a comment is written with `task_comment`. Nothing of it is stored or
// logged; a comment not sent yet is kept while the app is open.
//
// A task for several people shows who asked and, above the text, its people with who is done. Its main task, which only
// whoever asked can open, is read only.

import { el, icon, reloadButton, reloading } from './common.js?v=7b3fe16f990a';
import { dayOf, movement } from './feedbackShared.js?v=84eb0643f0ab';
import { glyph, make } from './formSheet.js?v=8c4e6ea50aeb';
import { linkOf, openLink } from './links.js?v=639101a03f4e';
import { mount, parseInline, readBlocks, tableBudget } from './markdown.js?v=aec4a23e30e5';
import { outcomeOf } from './taskChanges.js?v=81e4f63a4a30';
import { finePointer, initials, isFinished } from './taskParts.js?v=28c61287d975';
import { chipNode, presentOf } from './taskSurface.js?v=2caf1240ae49';

const PICTURE = /!\[[^\]\n]*\]\((?:[^()\n]|\([^()\n]*\))*\)/g;
const CHECK = /^\[([ xX])\](?:\s+|$)/;

/** A list item written `[ ] words` or `[x] words` with a box in place of the brackets; the box is not pressable. */
function withChecks(node) {
  if (typeof node === 'string' || node.children === undefined) return node;
  const children = node.children.map(withChecks);
  if (children.some((child) => child.attrs?.class === 'tdck')) return { ...node, attrs: { ...node.attrs, class: 'tdchecks' }, children };
  if (node.tag !== 'li' || typeof children[0] !== 'string') return { ...node, children };
  const found = CHECK.exec(children[0]);
  if (found === null) return { ...node, children };
  const done = found[1] !== ' ';
  const nested = children.filter((child) => child.tag === 'ul');
  const words = [children[0].slice(found[0].length), ...children.slice(1).filter((child) => child.tag !== 'ul')];
  const box = el('span', { class: 'tdbox', role: 'img', 'aria-label': done ? 'Done' : 'Not done' }, ...(done ? [icon('check', 13, '3')] : []));
  return el('li', { class: 'tdck' }, el('span', { class: 'tdckrow' }, box, el('span', { class: 'tdckwords' }, ...words)), ...nested);
}

/** A task's text as the app draws it: the app's Markdown, without pictures. */
export const textTrees = (text, budget = tableBudget()) =>
  readBlocks(text.replace(PICTURE, ''), budget).map((block) => (block.opener === undefined ? withChecks(block.node) : el('h3', null, ...parseInline(block.opener))));

/** The day of a moment as the reader's clock has it. */
const momentDay = (at) => {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? '' : dayOf(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`);
};

const commentTree = ({ name, at, text }, budget) =>
  el(
    'div',
    { class: 'tdcm' },
    el('span', { class: 'tdav', 'aria-hidden': 'true' }, name === null ? icon('person', 18, '2') : initials(name)),
    el('div', { class: 'tdbubble' }, el('div', { class: 'tdwho' }, ...(name === null ? [] : [el('b', null, name)]), el('span', null, momentDay(at))), el('div', { class: 'tdmd' }, ...textTrees(text, budget))),
  );

/** A part of a task for several people with no text of its own comes with the text of the task, which stands in its place. */
const textOf = (task) => task.sharedText ?? task.text ?? '';

const textAndComments = (task) => {
  // The tables of the text and of the comments are drawn from one budget.
  const budget = tableBudget();
  return [
    ...(textOf(task).trim() === '' ? [] : [el('div', { class: 'tdcard tdmd' }, ...textTrees(textOf(task), budget))]),
    ...(task.comments.length === 0 ? [] : [el('h2', { class: 'tkhead' }, 'Comments', el('span', null, String(task.comments.length))), el('div', { class: 'tdcomments' }, ...task.comments.map((comment) => commentTree(comment, budget)))]),
  ];
};

/** What the task is, each a chip that opens its choice; one chip for each label. */
const chips = (subject) => {
  const labels = subject.value('labels') ?? [];
  const nodes = [
    chipNode('state', subject, { cls: 'tdstate' }),
    ...['priority', 'assignee', 'due'].map((kind) => chipNode(kind, subject)),
    ...(labels.length === 0 ? [chipNode('labels', subject)] : labels.map((label) => chipNode('labels', subject, { label: label.name }))),
  ];
  return make('div', { class: 'ta-chips' }, ...nodes);
};

/** The chips of a task that is only read: what it is, with nothing to press and no chip for what it has not. */
const facts = (subject) => {
  const fact = (kind, words = presentOf(kind, subject).words) => {
    const { late, mark } = presentOf(kind, subject);
    const name = make('span', { class: 'ta-grow' }, words);
    return make('span', { class: late ? 'ta-chip still late' : 'ta-chip still' }, make('span', { class: 'ta-ico' }, mark()), name);
  };
  const nodes = [
    fact('state'),
    ...['priority', 'due'].flatMap((kind) => (presentOf(kind, subject).unset ? [] : [fact(kind)])),
    ...(subject.value('labels') ?? []).map((label) => fact('labels', label.name)),
  ];
  return make('div', { class: 'ta-chips' }, ...nodes);
};

/**
 * The people of a task for several people and who of them is done. The reader's own row follows `state`, the status the
 * open part has now, and has the button Done while that part is open.
 */
const peopleTrees = (people, state, meName) => {
  const rows = people.map((one) => (one.mine ? { ...one, done: one.rest && isFinished(state) } : one));
  const personTree = ({ name, done, mine }) => {
    const press = mine === true && !isFinished(state);
    // Without the button the mark says the whole row: the name and whether it is done.
    const unheard = press ? {} : { 'aria-hidden': 'true' };
    return el(
      'li',
      { class: mine ? 'tdperson mine' : 'tdperson' },
      el('span', { class: 'tdav', 'aria-hidden': 'true' }, initials(mine ? (meName ?? name) : name)),
      el('span', { class: 'tdpname', ...unheard }, name),
      press
        ? el('button', { class: 'tddone', type: 'button', 'data-action': 'td-done', 'aria-label': 'Mark your part done' }, 'Done')
        : el('span', { class: done ? 'tdmark done' : 'tdmark', role: 'img', 'aria-label': `${name}, ${done ? 'done' : 'open'}` }, ...(done ? [icon('check', 14, '3')] : [])),
    );
  };
  return [
    el('h2', { class: 'tkhead' }, 'People', el('span', null, `${rows.filter((one) => one.done).length} of ${rows.length} done`)),
    el('ul', { class: 'tdpeople' }, ...rows.map(personTree)),
  ];
};

const FAILURES = { down: 'Linear did not answer', failed: 'Couldn’t load the task' };
const NOT_SENT = 'Couldn’t send the comment';
const SEND_UNSURE = 'Couldn’t confirm the comment';
/** What a comment holds at most, in characters. */
const COMMENT_MAX = 4000;
/** Five lines of the comment field. */
const FIELD_MAX = 120;

const nameOf = (user) => [user?.first_name, user?.last_name].filter((part) => typeof part === 'string' && part.trim() !== '').join(' ') || null;

/**
 * `api.routine` posts the calls, `back()` leaves the page and `behind` is what it slides over. `unsure()` follows a
 * comment that may or may not have reached Linear. `ask(task)` puts Ask Rais beside the comment field, with his picture at
 * `avatar`; without it the field has the whole width. `actions` changes the task and `surface` holds its choices.
 */
export function taskPage({ root, behind, api, reduced, webApp, back, toast, say, uuid, unsure, ask, avatar, actions, surface, take }) {
  const html = (tree) => mount(document, tree);
  const { slide } = movement({ behind, reduced });
  const page = html(el('section', { class: 'rtpage tdpage', 'aria-labelledby': 'tdtitle' }));
  page.hidden = true;
  const more = html(el('button', { class: 'tdmore', type: 'button', 'data-action': 'td-more', 'aria-label': 'More', 'aria-haspopup': 'menu' }, icon('dots', 22, '2')));
  const title = html(el('h1', { class: 'tdtitle', id: 'tdtitle' }));
  title.setAttribute('tabindex', '-1');
  const team = html(el('p', { class: 'tdteam' }));
  const body = html(el('div', { class: 'mbody' }));
  body.append(title, team);

  const field = make('textarea', { class: 'tdtext', rows: '1', maxlength: String(COMMENT_MAX), placeholder: 'Comment', 'aria-label': 'Comment' });
  const sendButton = make('button', { type: 'button', class: 'go tdsend', 'data-action': 'td-send', 'aria-label': 'Send' }, glyph('send', 22));
  const dock = make('div', { class: 'tddock' });
  if (ask !== undefined) dock.append(make('button', { type: 'button', class: 'tdask', 'data-action': 'td-ask' }, ...(avatar === undefined ? [] : [make('img', { src: avatar, alt: '' })]), 'Ask Rais'));
  // A label, so that a tap beside the words lands in the field too.
  dock.append(make('label', { class: 'tdfield' }, field, sendButton));
  dock.hidden = true;

  const backTo = html(el('span', null, ''));
  const backButton = html(el('button', { class: 'mback', type: 'button', 'data-action': 'td-back' }, icon('back')));
  backButton.append(backTo);
  const head = html(el('header', { class: 'mhead' }));
  head.append(backButton);
  page.append(head, body, dock);
  page.querySelector('.mhead').append(more);
  root.append(page);

  let open = false;
  /** The id of the task on the page. */
  let id = null;
  /** The answer about it, null while there is none. */
  let task = null;
  /** `down` or `failed` once a read got no task. */
  let failed = null;
  let reads = 0;
  /** What the list already knows of it, shown until the task is read. */
  let row = null;
  /** The mark of the read the task came with. */
  let mark = 0;
  /** A comment not sent yet, by task: its `text`, and the words last `sent` with their `key`, so a retry writes once. */
  const drafts = new Map();
  /** The tasks a comment is on its way to. */
  const sending = new Set();
  /** How much of the page the keyboard covers. */
  let kb = 0;
  /** The drawer the task is shown in, over a team's board; null where the task is a page. */
  let drawer = null;

  /** The task as last read; a menu asked about one that was left keeps what it was. */
  const subjectOf = (at) => {
    // Whose task it is was said by the board it was opened from.
    const full = () => ({ ...task, mark, ...(row.board ? { meId: row.meId, columns: row.columns } : {}) });
    let known = full();
    const subject = actions.subject(at, () => (at === id && task !== null ? (known = full()) : known));
    return row.board ? { ...subject, meId: row.meId, meName: row.meName } : subject;
  };
  const titled = () => actions.engine.overrides(id, mark).title ?? (task ?? row).title;

  /** A toast stands above the field while the task is on screen. */
  const seat = () => {
    const docked = open && !dock.hidden;
    root.classList.toggle('tkdock', docked);
    if (docked) root.style.setProperty?.('--dock', `${(dock.offsetHeight || 0) + kb}px`);
  };

  /** The field grows with its words, to five lines. */
  const size = () => {
    field.style.height = 'auto';
    const high = field.scrollHeight;
    field.style.height = high > 0 ? `${Math.min(high, FIELD_MAX)}px` : '';
    seat();
  };

  const paintSend = () => {
    sendButton.classList.toggle('on', field.value.trim() !== '');
    sendButton.disabled = sending.has(id);
  };

  const treesOf = () => {
    if (task !== null) return textAndComments(task).map(html);
    if (failed !== null) return [el('div', { class: 'mcenter', role: 'alert' }, el('p', null, FAILURES[failed]), reloadButton({ 'data-action': 'td-retry' }))].map(html);
    return [el('div', { class: 'mloading rlist', 'aria-busy': 'true', 'aria-label': 'Loading' }, ...[0, 1, 2, 3].map(() => el('span', { class: 'msk' })))].map(html);
  };

  /** Above the text: who asked, the chips and the people of a task for several people, all of them with the read itself. */
  const factsAndPeople = () => {
    if (task === null) return [];
    const subject = subjectOf(id);
    const set = task.readOnly === true ? facts(subject) : chips(subject);
    // On a board anybody of the team assigns themselves a task nobody has, and sees one that has stood still.
    if (row.board && row.meId !== null && task.readOnly !== true && subject.value('assignee') === null) set.append(make('button', { type: 'button', class: 'ta-chip take', 'data-action': 'td-take' }, make('span', { class: 'ta-grow' }, 'Assign to me')));
    return [
      ...(task.askedBy === undefined ? [] : [make('p', { class: 'tdby' }, `Asked by ${task.askedBy}`)]),
      set,
      ...(row.stuck ? [make('p', { class: 'bd-stuckline' }, glyph('stuck', 18), `No change for ${row.stuck} days`)] : []),
      ...(task.people === undefined ? [] : peopleTrees(task.people, subject.value('state').key, row.meName).map(html)),
    ];
  };

  /** The keys go to the reader's own row: its button while it has one. */
  const focusOwn = () => (body.querySelector('.tddone') ?? body.querySelector('.tdperson.mine'))?.focus({ preventScroll: true });

  /** Done on the reader's own row: the status is changed as by a pick on its chip. */
  const finish = () => {
    const state = task.states.find((one) => one.key === 'done') ?? task.states.find((one) => one.key === 'review');
    if (state === undefined) return;
    subjectOf(id).pick('state', state.id);
    focusOwn();
  };

  const draw = () => {
    title.textContent = titled();
    // A card of a board knows the number Linear gives the task.
    team.textContent = row.ref ? `${(task ?? row).team}, ${row.ref}` : (task ?? row).team;
    const readOnly = task?.readOnly === true;
    more.hidden = task === null || (readOnly && task.mayDelete !== true && task.mayRemind !== true && task.remindWaiting !== true);
    const top = body.scrollTop;
    const focused = [...body.querySelectorAll('.ta-chip')].indexOf(document.activeElement);
    const onPerson = body.querySelector('.tdpeople')?.contains(document.activeElement) === true;
    // The title and the team stay where they are, so that the focus on the title stays too.
    while (body.children.length > 2) body.lastElementChild.remove();
    body.append(...factsAndPeople(), ...treesOf());
    // The reader's row can hold the keys once its button is gone.
    body.querySelector('.tdperson.mine')?.setAttribute('tabindex', '-1');
    body.scrollTop = top;
    if (focused >= 0) body.querySelectorAll('.ta-chip')[focused]?.focus({ preventScroll: true });
    if (onPerson) focusOwn();
    const written = task !== null && !readOnly;
    const appears = dock.hidden && written;
    dock.hidden = !written;
    if (appears) size();
    else seat();
  };

  /** A sent comment leaves the field, unless other words stand there by now. */
  const landed = (at, words) => {
    toast.unsay([NOT_SENT, SEND_UNSURE]);
    if (drafts.get(at)?.text.trim() !== words) return;
    drafts.delete(at);
    if (at !== id) return;
    field.value = '';
    paintSend();
    size();
  };

  const read = async () => {
    reads += 1;
    const turn = reads;
    const at = id;
    const started = actions.engine.mark();
    const reply = await api.routine('task', { id: at });
    if (turn !== reads) return;
    const answer = reply.status === 200 ? reply.body : null;
    if (answer?.state === 'ok') {
      task = answer.task;
      mark = started;
      // A comment whose answer was lost shows that it was written after all.
      const draft = drafts.get(at);
      if (draft?.key !== undefined && task.comments.some((one) => one.id.endsWith(draft.key))) landed(at, draft.sent);
    } else failed = answer?.state === 'down' ? 'down' : 'failed';
    draw();
  };

  /** The choice of a chip, or with no `kind` the whole menu. */
  const pick = (button, kind, keyboard) => {
    const subject = subjectOf(id);
    const at = [...body.querySelectorAll('.ta-chip')].indexOf(button);
    const box = button.getBoundingClientRect();
    actions.load(id);
    surface.open({
      subject,
      kind,
      keyboard,
      under: page,
      ...(kind === null ? { point: { x: box.right - 256, y: box.bottom + 4 } } : { anchor: button }),
      back: () => (kind === null ? more : body.querySelectorAll('.ta-chip')[at])?.focus({ preventScroll: true }),
    });
  };

  const send = async () => {
    const at = id;
    const words = field.value.trim();
    if (task === null || words === '' || sending.has(at)) return;
    // With a mouse the keys stay in the field, as in the chat.
    if (finePointer()) field.focus({ preventScroll: true });
    const draft = drafts.get(at) ?? {};
    // The same words go out under the same key, so that a retry never writes them twice.
    if (draft.sent !== words) Object.assign(draft, { sent: words, key: uuid() });
    drafts.set(at, Object.assign(draft, { text: field.value }));
    const { key } = draft;
    sending.add(at);
    paintSend();
    const outcome = outcomeOf(await api.routine('task_comment', { id: at, key, text: words }));
    sending.delete(at);
    paintSend();
    if (outcome !== 'ok') {
      toast.tell(outcome === 'unsure' ? SEND_UNSURE : NOT_SENT);
      if (outcome === 'unsure') {
        unsure();
        if (open && at === id) await read();
      }
      return;
    }
    landed(at, words);
    say('Comment sent');
    if (!open || at !== id) return;
    // A read still under way may have left before the comment was written.
    if (task === null) return void read();
    if (task.comments.some((one) => one.id.endsWith(key))) return;
    task.comments = [...task.comments, { id: key, name: nameOf(webApp?.initDataUnsafe?.user), at: new Date().toISOString(), text: words }];
    draw();
    body.scrollTop = body.scrollHeight;
  };

  /**
   * `known` is the task's row in the list or its card on a board, `under` what the way back is named after and `into` the
   * drawer of a board, where it is shown in one.
   */
  const show = (known, under = 'My tasks', into = null) => {
    if (open && drawer !== into) close({ still: true });
    // A drawer on its way out would hide the page it is opened on now.
    if (into === null) drawer?.finish();
    drawer = into;
    backTo.textContent = under;
    row = known;
    id = known.id;
    task = null;
    failed = null;
    mark = 0;
    open = true;
    field.value = drafts.get(id)?.text ?? '';
    paintSend();
    draw();
    if (drawer !== null) drawer.enter(page, { desk: (globalThis.innerWidth ?? 0) >= 600 });
    body.scrollTop = 0;
    page.classList.remove('scrolled');
    if (drawer === null) slide(page, true);
    // Beside a board a pointer leaves the keys where they were.
    title.focus({ preventScroll: true });
    void read();
  };

  /** `still` takes it away at once, for when the list under it goes too. */
  const close = ({ still = false } = {}) => {
    if (!open) return;
    open = false;
    reads += 1;
    seat();
    if (drawer !== null) return drawer.leave({ still });
    if (still) Object.assign(page, { hidden: true, inert: true });
    else slide(page, false);
    return undefined;
  };

  page.addEventListener('click', (event) => {
    event.stopPropagation();
    // Enter on a link is followed by the chat's handler of the whole page.
    if (event.target.closest('a[href], a[data-url]') !== null) {
      event.preventDefault();
      void openLink(webApp, linkOf(event));
      return;
    }
    const chip = event.target.closest('.ta-chip');
    if (chip?.dataset.kind !== undefined) return pick(chip, chip.dataset.kind, event.detail === 0);
    const target = event.target.closest('[data-action]');
    const action = target?.dataset.action;
    if (action === 'td-back') back();
    else if (action === 'td-more') pick(more, null, event.detail === 0);
    else if (action === 'td-send') void send();
    else if (action === 'td-done') finish();
    else if (action === 'td-take') take(id);
    else if (action === 'td-ask') ask(task);
    // A read that failed again draws a new button, which takes the focus the old one had.
    else if (action === 'td-retry') void reloading(target, read, () => (body.querySelector('[data-action="td-retry"]') ?? title).focus({ preventScroll: true }));
  });
  field.addEventListener('input', () => {
    drafts.set(id, Object.assign(drafts.get(id) ?? {}, { text: field.value }));
    paintSend();
    size();
  });
  // With a mouse Enter sends and Shift+Enter breaks the line, as in the chat.
  field.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || !finePointer()) return;
    event.preventDefault();
    void send();
  });
  body.addEventListener('scroll', () => page.classList.toggle('scrolled', body.scrollTop > 0));

  // The field stands above the keyboard where that lies over the page.
  const port = globalThis.visualViewport;
  const fit = () => {
    kb = (port.scale ?? 1) > 1 ? 0 : Math.max(0, Math.round(globalThis.innerHeight - port.height - port.offsetTop)) || 0;
    page.style.setProperty?.('--kb', `${kb}px`);
    seat();
  };
  if (port !== undefined && port !== null) {
    for (const type of ['resize', 'scroll']) port.addEventListener(type, fit);
    fit();
  }

  return {
    open: show,
    close,
    isOpen: () => open,
    node: page,
    /** The id of the task on the page, null when none is. */
    current: () => (open ? id : null),
    titled,
    focus: () => title.focus({ preventScroll: true }),
    /** Draws anew with what was changed. */
    redraw: () => {
      if (open && task !== null) draw();
    },
    reread: (at) => {
      if (open && at === id) void read();
    },
  };
}
