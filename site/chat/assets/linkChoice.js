// A tap on a link to a Linear task or a Notion page in the chat: the server says whether the app can show it to this
// person, and if it can, a window offers both ways. Answers are held in memory only, and no address is logged.

import { icon } from './common.js?v=98a0073fd3a5';
import { askChoice, openLink, opensInApp } from './links.js?v=a5105e68c01c';
import { statusMark } from './taskParts.js?v=56c49497bfc0';

/** How long the server may take before the link opens in the browser like any other. */
const WAIT_MS = 2500;
/** How long an answer about a link is kept. */
const KEPT_MS = 10 * 60 * 1000;
const MARK_PX = 22;

/**
 * What follows a link of the chat: `follow(link, address, leave)`, where `leave` runs before the address opens either
 * way, for what stands over the chat and closes then. `api.routine` posts the call, and `open(target, from)` shows a
 * task or a page in the app; `from` takes the focus once it is left. `forget()` drops what was answered, as a task changes.
 */
export function linkChoice({ api, webApp, open }) {
  /** What the server answered by address: what the app can show, or null. */
  const kept = new Map();
  let waiting = false;

  const read = (address) =>
    api.routine('link_target', { url: address }).then(({ status, body }) => {
      const target = status === 200 && body?.state === 'ok' ? body : null;
      // "Not here" is an answer and is kept like any other; a failure is asked about again.
      if (target !== null || status === 403) kept.set(address, { target, at: Date.now() });
      return target;
    });

  const asked = (address) =>
    new Promise((resolve) => {
      const late = window.setTimeout(() => resolve(null), WAIT_MS);
      void read(address).then((target) => {
        window.clearTimeout(late);
        resolve(target);
      });
    });

  const follow = async (link, address, leave = () => {}) => {
    if (!opensInApp(address)) return openLink(webApp, address, leave);
    if (waiting) return;
    const at = link.getBoundingClientRect();
    const held = kept.get(address);
    let target;
    if (held !== undefined && Date.now() - held.at < KEPT_MS) ({ target } = held);
    else {
      waiting = true;
      link.setAttribute('aria-busy', 'true');
      target = await asked(address);
      waiting = false;
      link.removeAttribute('aria-busy');
      // The person went elsewhere meanwhile, to another chat or a page over this one.
      if (!link.isConnected || link.closest('[inert]') !== null) return;
    }
    if (target === null) return openLink(webApp, address, leave);
    const mark = target.kind === 'task' ? statusMark(target.status, MARK_PX) : icon('page', MARK_PX);
    const way = await askChoice(webApp, link, at, { mark, name: target.title, line: target.line });
    if (way === 'browser') return openLink(webApp, address, leave);
    if (way !== 'rais') return;
    leave();
    // A row of a list that has just closed gave the focus to what opened the list; the way back leads there.
    open(target, document.activeElement === document.body ? link : document.activeElement);
  };

  return { follow, forget: () => kept.clear() };
}
