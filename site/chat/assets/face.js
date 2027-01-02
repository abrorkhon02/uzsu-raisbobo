// His face at the top of the chat: large while the chat is empty, at its top or while he works, folded to the size of an
// avatar while messages run under it or the keyboard is up, and with the glass while a tool of his runs. A chat with its
// own name shows him only while he works or while it is empty, a thread not at all.

/** How long a picture stands before the other one takes its place. */
const HOLD_MS = 1200;
/** Messages this far up run under the large face, and only this near the top again do they not. */
const FOLD_AT = 24;
const GROW_AT = 8;
/** What the visible height has to lose, with a field in use, for a keyboard to be up. */
const KEYBOARD_PX = 120;

/**
 * `face` holds the picture at rest and, over it, the one with the glass, each a still whose `data-loop` moves; `still`
 * stands in for one that did not load. Whether he works is the `thinking` class of `root`.
 */
export function faceView({ root, header, face, msgs, stage, webApp, still }) {
  let shown = { key: undefined, kind: 'main', tool: false, ready: false };
  let under = false;
  let keyboard = false;
  let look = false;
  let since = -Infinity;
  let timer = 0;
  let due = false;
  let settled = false;
  /** The tallest the window has been at each width: a keyboard takes from it. */
  const tallest = new Map();
  /** Whether a page stands over the chat. */
  let away = false;
  /** Each picture with the still the page came with, and its loop once that has arrived. */
  const pictures = [...face.querySelectorAll('img')].map((img) => ({ img, quiet: img.getAttribute('src'), loop: img.dataset.loop, moves: false }));
  /** A still behind a page, which looks the same and gives the browser nothing to draw over and over. */
  const move = () => {
    for (const { img, quiet, loop, moves } of pictures) if (moves) img.src = away ? quiet : loop;
  };
  /** The loops are fetched once the chat stands, so that opening it waits for the stills alone. */
  const fetchLoops = () => {
    if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true || globalThis.Image === undefined) return;
    for (const each of pictures) {
      const loading = new globalThis.Image();
      loading.onload = () => {
        each.moves = true;
        move();
      };
      loading.src = each.loop;
    }
  };

  const picture = (wanted) => {
    window.clearTimeout(timer);
    if (wanted === look) return;
    const held = since + HOLD_MS - Date.now();
    if (held > 0) {
      timer = window.setTimeout(() => picture(wanted), held);
      return;
    }
    look = wanted;
    since = Date.now();
    face.classList.toggle('look', wanted);
  };

  const apply = () => {
    due = false;
    const { kind, tool, ready } = shown;
    const working = root.classList.contains('thinking');
    // A chat nothing was said in has no name of its own yet.
    const faced = kind === 'main' || (kind === 'own' && (working || msgs.classList.contains('empty')));
    under = msgs.scrollTop > (under ? GROW_AT : FOLD_AT);
    const big = faced && !keyboard && (working || !under);
    header.classList.toggle('faced', faced);
    header.classList.toggle('big', big);
    // A name under the folded face stands lower than it otherwise would, so the ground has to reach behind it there too.
    header.classList.toggle('veil', (big || (kind === 'own' && faced)) && msgs.scrollTop > GROW_AT);
    picture(working && tool);
    // A chat that just opened stands as it is; what changes from then on moves.
    if (ready && !settled) {
      settled = true;
      window.requestAnimationFrame(() =>
        window.requestAnimationFrame(() => {
          header.classList.add('easing');
          fetchLoops();
        }),
      );
    }
  };
  /** Once per task, after whatever draws the list has also placed it. */
  const later = () => {
    if (due) return;
    due = true;
    globalThis.queueMicrotask(apply);
  };

  const judge = () => {
    const port = globalThis.visualViewport;
    // A pinch zoom shrinks what is visible and is no keyboard.
    if ((port?.scale ?? 1) > 1.01) return;
    const heights = [port?.height, webApp?.viewportHeight, document.documentElement.clientHeight].filter((height) => height > 0);
    if (heights.length === 0) return;
    const height = Math.min(...heights);
    const width = document.documentElement.clientWidth;
    const full = Math.max(tallest.get(width) ?? 0, height);
    tallest.set(width, full);
    const up = document.activeElement?.matches?.('input, textarea') === true && full - height > KEYBOARD_PX;
    if (up === keyboard) return;
    keyboard = up;
    later();
  };
  judge();
  globalThis.addEventListener?.('resize', judge);
  globalThis.visualViewport?.addEventListener?.('resize', judge);
  webApp?.onEvent?.('viewportChanged', judge);
  document.addEventListener('focusin', judge);
  document.addEventListener('focusout', judge);
  msgs.addEventListener('scroll', later);

  for (const each of pictures) {
    const { img } = each;
    const fail = () => {
      // The still for reduced motion would win over the address set here.
      img.parentElement.querySelector('source')?.remove();
      each.quiet = still;
      img.src = still;
    };
    if (img.complete === true && img.naturalWidth === 0) fail();
    else img.addEventListener('error', fail, { once: true });
  }

  return {
    /**
     * `kind` is 'main', 'own' for a chat with its own name, or 'thread'; `tool` says that a tool of his runs. The room
     * of the list is set at once, since the list is placed by it.
     */
    draw(next) {
      for (const node of [header, stage]) node.classList.toggle('own', next.kind === 'own');
      if (next.key !== shown.key) {
        under = false;
        since = -Infinity;
      }
      shown = next;
      later();
    },
    /** Says whether a page stands over the chat. */
    behind(page) {
      if (page === away) return;
      away = page;
      move();
    },
    /** How far down from the top of the list the large face reaches now; 0 while it is folded or not there. */
    reach: () => (header.classList.contains('big') ? Number.parseFloat(globalThis.getComputedStyle(msgs).paddingTop) || 0 : 0),
  };
}
