// Asking Rais from a Notion page without leaving it: the button at selected words, the one field, and the note that says
// where the question stands. The question goes to the main chat. Nothing typed here is stored or logged.

import { el, icon } from './common.js?v=98a0073fd3a5';
import { quotedIn, quoteOf, selectionPop } from './quote.js?v=9b356159bd54';

/** How long "Sent to Rais" stands before Ask Rais returns. */
const SENT_MS = 4000;
const GAP = 8;
const MARK = 'pageask';
/** The words a question quoted, marked on the page for a moment. */
const QUOTED = 'pagequote';
const QUOTED_MS = 2000;
const WORDS = { sent: 'Sent to Rais', answered: 'Rais answered', unsent: 'Not sent', unanswered: 'No answer' };
/** Runs within a line; every other element stands apart from its neighbours. */
const INLINE = new Set(['a', 'b', 'strong', 'em', 'code', 'span', 'i']);
/** Drawn on a page but no words of it. */
const SKIPPED = '[aria-hidden="true"], .pgof, .pgnext, .qpop, .pgfield';

/** The texts `host` shows, in order; `gap` is told where an element stands apart. A walk also reaches a shut toggle. */
function walk(host, text, gap = () => {}) {
  const step = (node) => {
    if (node.nodeType === 3) return text(node);
    if (node.nodeType !== 1 || node.matches(SKIPPED)) return;
    const apart = !INLINE.has(node.tagName.toLowerCase());
    if (apart) gap();
    for (const child of node.childNodes) step(child);
    if (apart) gap();
  };
  step(host);
}

/**
 * A long selection ends with a whole word, and with no mark for what was left off: the server looks for the quote in the
 * page's own text, where that mark does not stand.
 */
function atWord(text) {
  const whole = text.replace(/\s+/g, ' ').trim();
  const cut = quoteOf(whole);
  if (cut.length === whole.length || whole[cut.length] === ' ') return cut;
  const space = cut.lastIndexOf(' ');
  return space > 0 ? cut.slice(0, space) : cut;
}

/** The words of `range` as `host` shows them, on one line. */
function wordsIn(host, range) {
  let out = '';
  walk(
    host,
    (node) => {
      if (!range.intersectsNode(node)) return;
      const from = node === range.startContainer ? range.startOffset : 0;
      const to = node === range.endContainer ? range.endOffset : node.data.length;
      out += node.data.slice(from, to);
    },
    () => (out += ' '),
  );
  return atWord(out);
}

/** Opens the shut toggles that hide `node`. */
function unfold(host, node) {
  for (let at = node.parentElement; at !== null && at !== host; at = at.parentElement) {
    if (at.matches('.pgkids') && at.parentElement.matches('.pgtoggle.shut')) at.parentElement.querySelector('[data-action="pg-toggle"]').click();
  }
}

/**
 * `asking` is what the main chat gives: `send`, `outcome`, `watch`, `open(clientId)`, `say`, `newId` and the `lines` of
 * its limits. `top()` is the layer on top with the page it shows, if it shows one, or null with the pages closed.
 * `released` runs once a page may be drawn anew.
 */
export function pageAsk({ asking, avatar, make, top, released }) {
  /** The words typed for a page and not sent yet, by its id. */
  const kept = new Map();
  /** The open field. */
  let opened = null;
  /** The one question the note speaks of. */
  let told = null;
  let note = null;
  let noteShows = '';
  let timer = null;
  /** The layer that carries the classes which hide Ask Rais. */
  let painted = null;

  const selected = (layer) => {
    const selection = document.getSelection();
    return selection !== null && selection.rangeCount > 0 && !selection.isCollapsed && layer.body.contains(selection.anchorNode);
  };

  const pop = selectionPop({
    build: (trees) => trees.map(make),
    buttons: [['ask-sel', 'chat', 'Ask']],
    hostOf: (element) => {
      const at = top();
      if (at?.page === undefined || element === null || element.closest('.pgfield') !== null) return null;
      const body = element.closest('.pgdocbody');
      return body !== null && at.layer.node.contains(body) ? body : null;
    },
    pick: (host, range) => {
      const quote = wordsIn(host, range);
      return quote === '' ? null : { quote, range: range.cloneRange() };
    },
    clips: () => true,
    bounds: () => {
      const { layer } = top();
      return { top: layer.head.getBoundingClientRect().bottom, bottom: layer.body.getBoundingClientRect().bottom };
    },
  });

  /** Ask Rais gives way to the bar at the words, to the field and to the note. */
  const paint = () => {
    const at = top();
    const layer = at?.layer ?? null;
    if (painted !== null && painted !== layer) painted.node.classList.remove('picking', 'asking', 'noted');
    painted = layer;
    const noted = layer !== null && told !== null && told.shows && opened === null && !pop.isOpen();
    layer?.node.classList.toggle('picking', pop.isOpen());
    layer?.node.classList.toggle('asking', opened !== null);
    layer?.node.classList.toggle('noted', noted);
    if (!noted) {
      note?.remove();
      return;
    }
    const what = `${told.clientId} ${told.state}`;
    if (note === null || noteShows !== what) {
      note?.remove();
      noteShows = what;
      note = noteOf(told.state);
    }
    if (note.parentNode !== layer.node) layer.node.appendChild(note);
  };

  const onward = () => make(el('button', { class: 'onward', type: 'button', 'data-action': 'ask-chat' }, 'Open chat'));

  const noteOf = (state) => {
    const node = make(el('div', { class: 'pgnote' }));
    const toast = make(el('div', { class: 'toast' }));
    if (state === 'sent') toast.append(make(icon('check', 20, '2')));
    if (state === 'answered') {
      // `make` takes no address of a picture.
      const face = document.createElement('img');
      face.setAttribute('src', avatar);
      face.setAttribute('alt', '');
      toast.append(face);
    }
    toast.append(make(el('span', null, WORDS[state])), onward());
    if (state !== 'sent') toast.append(make(el('button', { class: 'tx2', type: 'button', 'data-action': 'ask-x', 'aria-label': 'Dismiss' }, icon('close', 18))));
    node.append(toast);
    return node;
  };

  const forget = () => {
    globalThis.clearTimeout(timer);
    told = null;
    paint();
  };

  const stand = (state) => {
    globalThis.clearTimeout(timer);
    told = { ...told, state, shows: true };
    paint();
    asking.say(WORDS[state]);
    if (state !== 'sent') return;
    const mine = told;
    timer = globalThis.setTimeout(() => {
      if (told !== mine) return;
      told = { ...mine, shows: false };
      paint();
    }, SENT_MS);
  };

  /** Follows the question in the main chat. */
  const heard = () => {
    if (told === null || told.clientId === null) return;
    const { clientId } = told;
    const state = asking.outcome(clientId);
    if (state === told.state) return;
    if (state !== null) return stand(state);
    // One that came to nothing is gone from the chat a moment before `back` says why.
    globalThis.setTimeout(() => {
      if (told?.clientId === clientId && asking.outcome(clientId) === null) forget();
    }, 0);
  };
  asking.watch(heard);

  const fine = () => globalThis.matchMedia?.('(pointer:coarse)').matches !== true;

  const unmark = () => globalThis.CSS?.highlights?.delete(MARK);

  let quotedTimer = null;
  /**
   * Brings the words a question quoted into view, with room above them, and marks them. A page that no longer shows them
   * stays as it is.
   */
  const show = (layer, quote) => {
    const host = layer.body.querySelector('.pgdocbody');
    if (host === null) return;
    const texts = [];
    walk(host, (node) => texts.push(node));
    const range = quotedIn(host, quote, false, texts)?.range;
    if (range === undefined) return;
    for (const node of texts.slice(texts.indexOf(range.startContainer), texts.indexOf(range.endContainer) + 1)) unfold(host, node);
    const ceiling = layer.head.getBoundingClientRect().bottom;
    const room = layer.body.getBoundingClientRect().bottom - ceiling;
    // A table or a code block also scrolls sideways.
    const across = range.startContainer.parentElement.closest('.pgtable, pre');
    if (across !== null) across.scrollLeft += Math.min(0, range.getBoundingClientRect().left - across.getBoundingClientRect().left - GAP) || Math.max(0, range.getBoundingClientRect().right - across.getBoundingClientRect().right + GAP);
    const rect = range.getBoundingClientRect();
    layer.body.scrollTop += rect.top - ceiling - Math.max(GAP, Math.min(room / 4, room - rect.height));
    globalThis.clearTimeout(quotedTimer);
    globalThis.CSS?.highlights?.set(QUOTED, new globalThis.Highlight(range));
    quotedTimer = globalThis.setTimeout(() => globalThis.CSS?.highlights?.delete(QUOTED), QUOTED_MS);
  };

  /** Brings what was asked about, or the field, where both can be seen. */
  const reveal = () => {
    if (opened === null) return;
    const { layer, node, words, under } = opened;
    const floor = node.getBoundingClientRect();
    const ceiling = layer.head.getBoundingClientRect().bottom + GAP;
    let shift = 0;
    if (under) shift = Math.max(0, floor.bottom + GAP - layer.body.getBoundingClientRect().bottom);
    else if (words !== null) {
      const rect = words.range.getBoundingClientRect();
      // Words too long for the room show their start.
      shift = rect.bottom > floor.top - GAP ? Math.min(rect.bottom - floor.top + GAP, rect.top - ceiling) : Math.min(0, rect.top - ceiling);
    }
    if (shift !== 0) layer.body.scrollTop += shift;
  };

  /** By the selected words with a mouse: below them, and inside the text. */
  const place = () => {
    const { node, words } = opened;
    const base = node.parentNode.getBoundingClientRect();
    const rect = words.range.getBoundingClientRect();
    const left = Math.max(0, Math.min(rect.left - base.left - GAP, base.width - node.offsetWidth));
    node.style.left = `${left}px`;
    node.style.top = `${rect.bottom - base.top + GAP}px`;
  };

  // The field stands above the keyboard where that lies over the page.
  const fit = () => {
    if (opened === null) return;
    const port = globalThis.visualViewport;
    const kb = (port.scale ?? 1) > 1 ? 0 : Math.max(0, Math.round(globalThis.innerHeight - port.height - port.offsetTop)) || 0;
    opened.layer.node.style.setProperty?.('--kb', `${kb}px`);
    if (opened.under) place();
    reveal();
  };

  const outside = (event) => {
    if (event.target.closest?.('.pgfield, .qpop, .pgask, .pgnote') === null) shut();
  };

  const shut = () => {
    const field = opened;
    if (field === null) return;
    opened = null;
    field.node.remove();
    unmark();
    field.layer.node.style.setProperty?.('--kb', '0px');
    for (const type of ['resize', 'scroll']) globalThis.visualViewport?.removeEventListener(type, fit);
    document.removeEventListener('click', outside, true);
    paint();
    released();
  };

  /** One short line over the field about why the words did not go. */
  const explain = (why) => {
    const { line } = opened;
    const words = asking.lines[why] ?? (why === 'waiting' ? 'A message is already waiting' : WORDS.unsent);
    line.replaceChildren(make(el('span', null, words)), ...(why === 'details' ? [onward()] : []));
    line.hidden = false;
    asking.say(words);
    opened.input.focus({ preventScroll: true });
  };

  const send = () => {
    const field = opened;
    if (field === null) return;
    const text = field.input.value.trim();
    if (text === '') return;
    const { page, words, clientId } = field;
    const quoted = words === null ? null : { quote: words.quote, page: page.id, label: 'Quoting', icon: 'quote' };
    const mentions = [{ kind: 'page', id: page.id, name: page.title, url: page.url }];
    let went = clientId;
    const back = (why) => {
      if (told?.clientId === went) forget();
      kept.set(page.id, text);
      const at = top();
      if (at === null) return;
      if (opened === null && at.page?.id === page.id) {
        open(words);
        return explain(why);
      }
      told = { clientId: null };
      stand('unsent');
    };
    const result = asking.send(text, { mentions, quoted, clientId, back });
    if (result.refused !== undefined) return explain(result.refused);
    went = result.clientId;
    kept.delete(page.id);
    shut();
    told = { clientId: went };
    stand('sent');
    heard();
  };

  /** Opens the field for the selected words, or for the whole page. */
  const open = (words) => {
    const at = top();
    if (at?.page === undefined) return;
    shut();
    const { layer, page } = at;
    const input = document.createElement('textarea');
    for (const [name, value] of [['rows', '1'], ['maxlength', '4000'], ['placeholder', 'Ask about this'], ['aria-label', 'Ask about this'], ['enterkeyhint', 'send']]) input.setAttribute(name, value);
    input.value = kept.get(page.id) ?? '';
    const go = make(el('button', { class: 'go', type: 'button', 'data-action': 'ask-send', 'aria-label': 'Send' }, icon('send', 20, '2')));
    const line = make(el('div', { class: 'pgwhy' }));
    line.hidden = true;
    const row = make(el('div', { class: 'pgline2' }));
    row.append(input, go);
    const node = make(el('div', { class: 'pgfield' }));
    node.append(line, row);

    // A page drawn anew since no longer holds the range.
    const range = words !== null && words.range.startContainer.isConnected !== false ? words.range : null;
    const host = range === null ? null : layer.body.querySelector('.pgdocbody');
    const under = host !== null && fine();
    opened = { layer, page, words: words === null ? null : { ...words, range: range ?? words.range }, node, input, line, under, clientId: asking.newId() };
    (under ? host : layer.node).appendChild(node);
    if (!under) node.classList.add('docked');
    if (range !== null) globalThis.CSS?.highlights?.set(MARK, new globalThis.Highlight(range));

    const size = () => {
      go.classList.toggle('on', input.value.trim() !== '');
      input.style.height = 'auto';
      if (input.scrollHeight > 0) input.style.height = `${input.scrollHeight}px`;
    };
    input.addEventListener('input', (event) => {
      // The side menu takes every field's words for its own list.
      event.stopPropagation();
      kept.set(page.id, input.value);
      line.hidden = true;
      size();
      if (opened?.under !== true) reveal();
    });
    // With a mouse Enter sends and Shift+Enter breaks the line, as in the chat.
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing || globalThis.matchMedia?.('(pointer:fine)').matches !== true) return;
      event.preventDefault();
      send();
    });
    // A press on the button keeps the keyboard up.
    go.addEventListener('pointerdown', (event) => event.preventDefault());
    for (const type of ['resize', 'scroll']) globalThis.visualViewport?.addEventListener(type, fit);
    document.addEventListener('click', outside, true);
    paint();
    // Within the press itself, or a phone shows no keyboard.
    input.focus({ preventScroll: true });
    size();
    if (under) place();
    if (globalThis.visualViewport !== undefined) fit();
    else reveal();
  };

  document.addEventListener('selectionchange', () => {
    paint();
    released();
  });

  // From selected words Tab goes to the bar at them, which stands after everything else on the page.
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab' || event.shiftKey || !pop.isOpen()) return;
    const button = top()?.layer.body.querySelector('.qpop .qp');
    if (!button || button === document.activeElement) return;
    event.preventDefault();
    button.focus({ preventScroll: true });
  });

  return {
    show,
    /** Whether the page on `layer` may not be drawn anew now. */
    holds: (layer) => opened?.layer === layer || selected(layer),
    press: (action) => {
      if (action === 'pg-ask') open(null);
      else if (action === 'ask-sel') {
        // The bar goes first: the field marks the words itself.
        const words = pop.take();
        if (words !== null) open(words);
      } else if (action === 'ask-send') send();
      else if (action === 'ask-x') forget();
      else if (action === 'ask-chat') {
        const clientId = opened === null ? (told?.clientId ?? null) : null;
        shut();
        forget();
        asking.open(clientId);
      }
    },
    /** After every change of what lies on top. What was asked is not told once the pages are left. */
    moved: () => {
      const at = top();
      if (opened !== null && opened.layer !== at?.layer) shut();
      pop.clear();
      if (at === null) return forget();
      paint();
    },
    /** For Escape and Telegram's Back: the field, then the bar at the words. */
    layers: [
      {
        open: () => opened !== null,
        close: (byKey) => {
          const { layer, words } = opened;
          shut();
          if (byKey) (words === null ? layer.asks : layer.body.querySelector('.pgh1'))?.focus({ preventScroll: true });
        },
      },
      { quiet: true, open: () => pop.isOpen(), close: () => (pop.take(), paint()) },
    ],
  };
}
