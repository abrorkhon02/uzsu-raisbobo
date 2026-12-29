// A thread as a view inside its chat: the full answer it started from at the top, its messages under it, in the chat's
// own list and composer. Here: which thread an answer has, the way in and back, the answer block, the line under an
// answer and the motion between the two views. chat.js holds the conversations; nothing of an answer is stored.

import { centered, el, icon, reloadButton } from './common.js?v=4c34d4c7f64a';
import { cutTitle } from './conversations.js?v=947e6297a1d8';
import { byAge } from './sync.js?v=d30f1c73a8e0';
import { cards, keyLinks, withCopy } from './markdown.js?v=effb0055a0a2';
import { sourceRow } from './sources.js?v=e19a66cf419c';
import { answerText } from './quote.js?v=87cea95c4638';
import { appear, CALM_MS, CURVE, farewell } from './motion.js?v=ffc0f527e727';

const IN_MS = 320;
const OUT_MS = 240;
/** How far the view underneath gives way, as a share of the width, and how much it darkens. */
const UNDER = 0.24;
const SHADED = 'brightness(.6)';
const COUNT_MS = 140;
const LINE_MS = 120;
const RETRY_MS = 4000;
const MAX_RETRY_MS = 60000;

/** A date as the answer page shows it; empty for an invalid one. */
function day(iso, ctx) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(ctx.locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: ctx.timeZone }).format(date);
}

const LOADING_THREAD = 'Loading thread';
const skeleton = () => [
  el('div', { class: 'skb a', 'aria-hidden': 'true' }),
  el('div', { class: 'skb u', 'aria-hidden': 'true' }),
  el('div', { class: 'skb a', 'aria-hidden': 'true' }),
  el('span', { class: 'vh' }, LOADING_THREAD),
];

/**
 * `current` is the entry on screen, `show` puts another one there, `redraw` draws the chat on screen again, `answer`
 * reads an answer page, `stateOf` gives the state of a chat and reads it if it was not, `build` mounts a tree. `avatar`
 * is Rais's picture, `heldBubble` draws the question a thread holds until its messages are read, `height` is
 * that of the list's content and `shift` how far a row of it still is from its place.
 */
export function threadViews({ root, msgs, stage, composer, store, avatar, ctx, build, reduced, current, show, redraw, heldBubble, height, shift, answer, stateOf, say }) {
  /** The thread whose loading was told, so that drawing its skeleton again says nothing. */
  let toldLoading = null;
  /** When that was. Its skeleton is made anew with every draw and goes on from there. */
  let waitsSince = 0;
  const isThread = (entry) => entry.kind === 'thread';

  const startedFrom = (item, row) => (item.messageId !== undefined && item.messageId === row.id) || (item.pageId !== undefined && item.pageId === row.pageId);

  /** The thread of an answer: the newest of those that started from its message or its page. */
  const of = (row) => (row.role !== 'rais' ? undefined : store.listed('thread').find((item) => startedFrom(item, row)));

  /** A thread of the answer nothing was asked in yet, which the page still holds for the text typed in it. */
  const unasked = (row) => store.all().find((item) => isThread(item) && item.id === null && !item.removed && startedFrom(item, row));

  /** Where Back leads from a thread: the view it was opened from, else the chat it belongs to. */
  const home = (entry, gone = []) => {
    const from = entry.from;
    if (from !== undefined && !from.removed && !gone.includes(from)) return from;
    const parent = entry.parent === undefined || store.isLost(entry.parent) ? store.main : store.known(entry.parent);
    return parent.removed || gone.includes(parent) ? store.main : parent;
  };

  // The motion between a chat and a thread.

  let run = null;
  /** How far sideways a layer stands right now, in a move that is under way. */
  const offset = (node) => {
    const matrix = /^matrix\(([^)]*)\)$/.exec(globalThis.getComputedStyle(node).transform ?? '');
    return matrix === null ? 0 : Number(matrix[1].split(',')[4]);
  };
  const stop = () => {
    if (run === null) return;
    for (const running of run.running) running.cancel();
    run.ghost.remove();
    root.classList.remove('sliding');
    run = null;
  };
  /** A still copy of the header and the list as they are now, which moves out while the other view moves in. */
  const still = (header) => {
    const ghost = build([el('div', { class: 'tghost', 'aria-hidden': 'true' })])[0];
    for (const node of [header, stage]) {
      const copy = node.cloneNode(true);
      for (const named of [copy, ...copy.querySelectorAll('[id]')]) named.removeAttribute('id');
      // What is open over the list does not come in again with the copy.
      for (const over of copy.querySelectorAll('.moremenu, .rxp, .qpop, .leaving')) over.remove();
      ghost.appendChild(copy);
    }
    ghost.inert = true;
    ghost.style.bottom = `${composer.offsetHeight}px`;
    return ghost;
  };
  /** Holds a still copy of the view over the page; what this returns lets it fade off the one that has taken its place. */
  const hold = () => {
    const ghost = still(root.querySelector('.hdr'));
    const top = msgs.scrollTop;
    stop();
    ghost.classList.add('over');
    stage.parentElement.appendChild(ghost);
    const list = ghost.querySelector('.msgs');
    if (list !== null) list.scrollTop = top;
    return () => {
      const mine = { ghost, calm: true, running: [ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: CALM_MS, easing: 'linear', fill: 'forwards' })] };
      run = mine;
      void mine.running[0].finished.then(
        () => run === mine && stop(),
        () => {},
      );
    };
  };
  /** Whether such a copy fades over the page right now. */
  const covering = () => run?.calm === true;
  /**
   * Runs `swap`, which puts the other view on screen, and moves from the one to the other: `into` a thread or back out
   * of it. A move taken over while another runs starts where that one stands.
   */
  const move = (into, swap) => {
    const header = root.querySelector('.hdr');
    if (typeof stage.animate !== 'function' || typeof stage.cloneNode !== 'function') return swap();
    if (reduced()) {
      const fade = hold();
      const done = swap();
      fade();
      return done;
    }
    const width = stage.offsetWidth;
    const under = -UNDER * width;
    const was = run === null ? null : { live: offset(stage), ghost: offset(run.ghost) };
    const ghost = still(header);
    const top = msgs.scrollTop;
    stop();
    stage.parentElement.appendChild(ghost);
    const list = ghost.querySelector('.msgs');
    if (list !== null) list.scrollTop = top;
    const done = swap();
    const slide = (node, from, to, shade) =>
      node.animate(
        [
          { transform: `translateX(${from}px)`, ...(shade === undefined ? {} : { filter: shade[0] }) },
          { transform: `translateX(${to}px)`, ...(shade === undefined ? {} : { filter: shade[1] }) },
        ],
        { duration: into ? IN_MS : OUT_MS, easing: CURVE, fill: 'both' },
      );
    root.classList.add('sliding');
    ghost.classList.toggle('over', !into);
    const running = into
      ? [slide(ghost, was?.live ?? 0, under, ['none', SHADED]), ...[header, stage].map((node) => slide(node, was?.ghost ?? width, 0))]
      : [slide(ghost, was?.live ?? 0, width), ...[header, stage].map((node) => slide(node, was?.ghost ?? under, 0, [SHADED, 'none']))];
    const mine = { ghost, running };
    run = mine;
    void running[0].finished.then(
      () => run === mine && stop(),
      () => {},
    );
    return done;
  };

  // The ways in and back.

  /** Puts the other view on screen with no move of its own. */
  const cut = (swap) => {
    stop();
    return swap();
  };

  /** Shows the thread `entry`, coming from `from`, at the top of its answer or at its end; `still` without a slide. */
  const open = (entry, { from, at, still: unmoved = false }) => {
    const here = current();
    if (entry === here) return Promise.resolve();
    entry.from = from;
    entry.place = at;
    const reopen = entry.source?.state === 'failed';
    if (reopen) delete entry.source;
    const swap = () => show(entry, { exact: true, quiet: unmoved || !isThread(here) });
    return unmoved ? cut(swap) : isThread(here) ? swap() : move(true, swap);
  };

  /** An answer without a page, as a thread not stored yet shows it: from its row, under the question it answered. */
  const fromRow = (row, rows) => {
    const asked = rows.slice(0, rows.indexOf(row)).reverse().find((item) => item.role === 'user');
    return { origin: row.full ?? row.markdown, sources: row.sources, marks: row.marks, heading: asked === undefined ? '' : cutTitle(asked.markdown) };
  };

  /** The thread of a row, or the entry of one that does not exist before its first message. */
  const entryOf = (row, from) => {
    const known = of(row) ?? unasked(row);
    if (known !== undefined) return known;
    const entry = store.fresh(new Date().toISOString());
    Object.assign(entry, {
      kind: 'thread',
      pageId: row.pageId,
      ...(typeof row.id === 'number' ? { messageId: row.id } : {}),
      ...(from.id === null ? {} : { parent: from.id }),
    });
    return entry;
  };

  /** Opens the full answer of a row in its thread. */
  const openAnswer = (row, { at = 'top', from = current() } = {}) => open(entryOf(row, from), { from, at });

  /**
   * The thread of an answer for a question from the answer's own page, opened at its end, or only read when not
   * `onScreen`. `holder` is the separate chat the answer is in. Without one a known thread keeps its own way back, a new
   * one leads to the main chat.
   */
  const openFrom = (row, holder, { onScreen }) => {
    const known = of(row);
    const entry = known ?? entryOf(row, holder ?? store.main);
    if (onScreen) void open(entry, { from: known === undefined ? (holder ?? store.main) : holder, at: 'end' });
    else stateOf(entry);
    return entry;
  };

  /** Back to where the thread on screen was opened from, to the place the reader left there. */
  const back = ({ still: unmoved = false } = {}) => {
    const left = current();
    if (!isThread(left)) return Promise.resolve();
    const dest = home(left);
    const hadLine = dest.lines?.has(left.messageId) === true;
    const swap = () => show(dest, { quiet: true });
    const done = unmoved ? cut(swap) : move(false, swap);
    const line = [...msgs.querySelectorAll('.tline')].find((node) => node.dataset.id === String(left.messageId));
    const link = msgs.querySelector(`[data-action="thread-start"][data-id="${left.messageId}"]`);
    (line ?? link ?? document.getElementById('menubtn'))?.focus({ preventScroll: true });
    if (line !== undefined && !hadLine) {
      line.animate?.(reduced() ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: reduced() ? 120 : 220, delay: reduced() ? 0 : 80, easing: CURVE, fill: 'backwards' });
    }
    return done;
  };

  // The answer at the top.

  /** Reads the answer page of a thread; a busy server is asked again, later each time, while the thread is on screen. */
  const read = async (entry, tries = 0, again = false) => {
    // Asked again from its button, a failed read stands until the answer.
    if (!again) entry.source = { state: 'loading' };
    const { status, body } = await answer(entry.pageId);
    if (status === 200 && typeof body?.markdown === 'string' && typeof body.question === 'string') {
      entry.source = { state: 'ready', question: body.question, createdAt: body.createdAt, markdown: body.markdown, sources: body.sources, marks: body.marks };
      entry.heading = body.question;
    } else if (status === 410 || status === 403) {
      entry.source = { state: 'gone' };
      entry.chat.refuse(status);
      return;
    } else if (status === 503 || status === 0) {
      // From the button too, a busy server is waited for as on the first read.
      if (again) {
        entry.source = { state: 'loading' };
        if (current() === entry) redraw();
      }
      window.setTimeout(() => {
        if (current() === entry) void read(entry, tries + 1);
        else delete entry.source;
      }, Math.min(RETRY_MS * 2 ** tries, MAX_RETRY_MS));
      return;
    } else entry.source = { state: 'failed' };
    if (current() === entry) redraw();
  };

  /** The chat the answer of a thread is in. */
  const chatAbove = (entry) => (entry.parent === undefined ? store.main : store.known(entry.parent));

  /**
   * Reads the chat a short answer came from again and takes the answer as it stands there now. The status its page would
   * give: 200 while the reader may see it, 403 or 410 when not, 0 when nothing could be read.
   */
  const askAbove = async (entry) => {
    const { chat } = chatAbove(entry);
    if (chat === null) return 0;
    const find = () => chat.state.rows.find((item) => item.id === entry.messageId);
    const held = find();
    const landed = await chat.lookAgain();
    const { phase, rows, hasMore } = chat.state;
    if (phase === 'blocked') return 403;
    if (phase === 'removed') return 410;
    if (!landed) return 0;
    const row = find();
    // A long chat keeps its newest rows only, so an answer older than those is not known to be gone.
    if (row === undefined) return hasMore && (held === undefined || rows.length === 0 || byAge(held, rows[0]) < 0) ? 200 : 410;
    if (row.closed === true) return 410;
    const now = fromRow(row, rows);
    if (JSON.stringify([now.origin, now.sources, now.marks]) !== JSON.stringify([entry.origin, entry.sources, entry.marks])) {
      Object.assign(entry, now);
      if (current() === entry) redraw();
    }
    return 200;
  };

  /**
   * A thread not stored yet has no history, so its page, or for an answer without one the chat it is in, says whether
   * the reader may still see it. What is held stays on screen for any answer but a refusal; a server that gave none is
   * asked again, later each time, while the thread is on screen.
   */
  const recheck = async (tries = 0) => {
    const entry = current();
    if (!isThread(entry) || entry.id !== null) return;
    const paged = entry.pageId !== undefined;
    if (paged ? entry.source?.state !== 'ready' : entry.origin === undefined) return;
    window.clearTimeout(entry.recheck);
    const status = paged ? (await answer(entry.pageId)).status : await askAbove(entry);
    if (status === 410 || status === 403) {
      entry.source = { state: 'gone' };
      entry.chat.refuse(status);
    } else if (status === 503 || status === 0) {
      window.clearTimeout(entry.recheck);
      entry.recheck = window.setTimeout(() => current() === entry && void recheck(tries + 1), Math.min(RETRY_MS * 2 ** tries, MAX_RETRY_MS));
    }
  };

  /** The chat whose message a thread not stored yet follows, when it has no page to show instead; else null. */
  const source = (entry) => (entry.id !== null || entry.pageId !== undefined || entry.origin !== undefined ? null : chatAbove(entry));

  /** Takes the answer from that chat; a reload keeps no text of it, so the chat is read again for it. */
  const follow = (entry) => {
    const from = source(entry);
    if (from === null) return false;
    const state = stateOf(from);
    const row = state.rows.find((item) => item.id === entry.messageId);
    if (row !== undefined) Object.assign(entry, fromRow(row, state.rows));
    return row === undefined && state.phase === 'loading';
  };

  /** Whether the thread on screen still waits for `item` to show what it follows. */
  const awaits = (item) => source(current()) === item;

  /** The answer block of a thread: its node, null while it is being read, undefined when there is nothing to show. */
  const block = (entry) => {
    if (entry.pageId !== undefined && entry.source === undefined) void read(entry);
    const page = entry.source ?? {};
    if (page.state === 'loading' || follow(entry)) return null;
    // The history names the answer a stored thread follows; the page adds its heading and date.
    const markdown = entry.origin ?? page.markdown;
    if (markdown === undefined) return entry.pageId === undefined && entry.id !== null && entry.chat.state.phase === 'loading' ? null : undefined;
    const listed = page.sources === undefined ? { ...entry, markdown: entry.origin } : page;
    const sources = sourceRow(listed.sources);
    // The marks count in the text their sources came with.
    const cited = listed.markdown === markdown ? { sources: listed.sources, marks: listed.marks } : {};
    const print = JSON.stringify([page.state, markdown, sources, cited]);
    if (entry.block?.print !== print) {
      const paged = entry.pageId !== undefined;
      const head = page.state === 'ready' ? [el('h1', null, page.question), el('p', { class: 'by' }, el('time', { datetime: page.createdAt }, day(page.createdAt, ctx())))] : [];
      const [node] = build([el('div', { class: paged ? 'ans' : 'ans short' }, ...head, ...withCopy(keyLinks(cards(markdown, avatar, cited), listed.sources)), ...(sources === null ? [] : [sources]))]);
      entry.block = { print, node, text: answerText(markdown) };
    }
    return entry.block.node;
  };

  /** The plain text of the answer the thread on screen follows, drawn yet or not; undefined while it is not read. */
  const words = () => {
    block(current());
    return current().block?.text;
  };

  /** The plain text of the answer on screen, by its block; undefined while it does not show. */
  const textIn = (node = msgs.querySelector('.ans')) => {
    const { block: shown } = current();
    return node !== null && shown?.node === node ? shown.text : undefined;
  };

  // The line under an answer that has a thread. Inside a thread there is none: a thread under it opens from the menu.

  /** The chat whose lines are on screen: only there is one seen to come and go. */
  let linedFor = null;
  const lines = (state) => {
    const entry = current();
    const seen = linedFor === entry;
    linedFor = state.phase === 'ready' ? entry : null;
    entry.lines = new Set();
    const offers = [];
    // A line that says the same stays the node it was, so the focus on it stays too.
    const old = new Map([...msgs.querySelectorAll('.tline')].map((node) => [node.dataset.id, node]));
    for (const bubble of state.phase === 'ready' && !isThread(entry) ? msgs.querySelectorAll('.ai[data-id]') : []) {
      const row = state.rows.find((item) => String(item.id) === bubble.dataset.id);
      const thread = row === undefined ? undefined : of(row);
      const count = thread === undefined ? 0 : (thread.messages ?? 0);
      // The line stands in place of an offer to start the thread.
      const way = msgs.querySelector(`[data-action="thread-start"][data-id="${bubble.dataset.id}"]`);
      // The keyboard goes from the one to the other.
      const held = way !== null && way === document.activeElement;
      if (way !== null) {
        if (count > 0 && way.classList.contains('offer')) way.hidden = true;
        else if (way.hidden) offers.push(way);
      }
      if (count === 0) continue;
      const words = `${count} ${count === 1 ? 'message' : 'messages'}`;
      const label = `Thread, ${words}${thread.unread ? ', new reply' : ''}`;
      let line = old.get(bubble.dataset.id);
      old.delete(bubble.dataset.id);
      if (line?.getAttribute('aria-label') !== label) {
        const [drawn] = build([
          el(
            'button',
            { class: thread.unread ? 'tline new' : 'tline', type: 'button', 'data-action': 'thread-open', 'data-id': String(row.id), 'aria-label': label },
            ...(thread.unread ? [el('span', { class: 'nd', 'aria-hidden': 'true' })] : []),
            icon('thread', 18),
            el('span', { class: 'tw2' }, `Thread · ${words}`),
            icon('chevron', 16, '2.25'),
          ),
        ]);
        if (line === undefined) {
          line = drawn;
          if (seen) appear([line], LINE_MS);
        }
        else {
          // The button stays; new words in it must not take the keyboard off it.
          line.className = drawn.className;
          line.setAttribute('aria-label', label);
          line.replaceChildren(...drawn.childNodes);
          appear([line.querySelector('.tw2')], reduced() ? undefined : COUNT_MS);
        }
      }
      const nodes = [...msgs.children];
      let at = nodes.indexOf(bubble) + 1;
      if (nodes[at]?.classList.contains('rxs')) at += 1;
      if (nodes[at] !== line) msgs.insertBefore(line, nodes[at] ?? null);
      if (held && way.hidden) line.focus({ preventScroll: true });
      entry.lines.add(row.id);
    }
    for (const node of old.values()) {
      const go = seen ? farewell(node, { reduced, host: stage, to: 'none', ms: LINE_MS }) : null;
      node.remove();
      go?.();
    }
    // Only now, so a line that goes fades where it stood.
    for (const way of offers) way.hidden = false;
    if (seen) appear(offers, LINE_MS);
  };

  /** Fades the header's title in once the answer's heading has scrolled away, and lines the header off the list. */
  const head = () => {
    const header = root.querySelector('.hdr');
    if (header === null) return;
    const thread = isThread(current());
    const heading = thread ? msgs.querySelector('.ans h1') : null;
    // While the answer is read, and once the thread is removed, the way back stands alone in the middle; without a heading
    // it stands where it does over a title.
    const bare = msgs.querySelector('.skb') !== null || current().chat.state.phase === 'removed';
    header.classList.toggle('titled', thread && (heading === null ? !bare : heading.getBoundingClientRect().bottom - shift(heading.parentElement) < header.getBoundingClientRect().bottom));
    header.classList.toggle('scrolled', thread && msgs.scrollTop > 2);
  };

  /** Takes a list just drawn for the view it is in: the lines, and on a thread its answer above the messages. */
  const paint = (state) => {
    const entry = current();
    root.querySelector('.hdr')?.classList.toggle('thdr', isThread(entry));
    lines(state);
    if (!isThread(entry) || state.phase === 'blocked' || state.phase === 'removed') {
      msgs.querySelector('.ans')?.remove();
      toldLoading = null;
      return;
    }
    const node = block(entry);
    const held = state.phase !== 'ready' && entry.followUp !== undefined ? heldBubble(entry) : [];
    if (node !== null) toldLoading = null;
    else {
      const now = globalThis.performance?.now?.() ?? Date.now();
      if (toldLoading !== entry) {
        say(LOADING_THREAD);
        waitsSince = now;
      }
      toldLoading = entry;
      // What was asked here on this visit stands under the skeleton, and at the end of the list once the answer is there.
      const asked = state.phase === 'ready' && state.rows.some((row) => row.local === true || row.localId !== undefined);
      if (asked) entry.place = 'end';
      msgs.classList.remove('center', 'empty');
      msgs.classList.add('msgs', 'load', 'inthread');
      const bones = build(skeleton());
      for (const node of bones) node.style.setProperty('--waited', `${Math.round(now - waitsSince)}ms`);
      msgs.replaceChildren(...bones, ...(asked ? msgs.children : held));
      return;
    }
    // While the thread's messages are read, or the server is too busy for them, the answer stands alone.
    if (state.phase === 'loading' || (state.phase === 'failed' && state.busy)) msgs.replaceChildren(...held);
    if (state.phase !== 'failed' || state.busy) msgs.className = 'msgs';
    // The list keeps its nodes, so an answer that was read anew takes the place of the one before it.
    const old = [...msgs.children].find((item) => item.classList.contains('ans'));
    if (old !== undefined && old !== node) old.remove();
    if (node !== undefined) {
      if (msgs.firstElementChild !== node) msgs.insertBefore(node, msgs.firstElementChild);
    } else if (entry.source?.state === 'failed' && entry.id === null && state.rows.length === 0) {
      msgs.className = 'msgs center';
      msgs.replaceChildren(...build(centered(icon('alert', 28), 'Couldn’t load this answer', [reloadButton({ 'data-action': 'thread-retry' })])));
    }
    msgs.classList.add('inthread');
  };

  /** Puts a thread just opened where it is read from; false once that is done, so the reader's own place counts. */
  const place = (state) => {
    const entry = current();
    if (!isThread(entry) || entry.place === undefined) return false;
    msgs.scrollTop = entry.place === 'top' ? 0 : height();
    if (state.phase === 'ready' && entry.source?.state !== 'loading') delete entry.place;
    return true;
  };

  const reread = (entry) => read(entry, 0, true);

  return { reread, of, home, hold, covering, open, openAnswer, openFrom, back, paint, place, lines, head, words, textIn, isThread, awaits, recheck };
}
