// One open invite, over the People list: whom it is for, when it was sent and when it ends, the one question before it
// is withdrawn, and a new link to share, which ends the old one. A name reaches the page as text only.

import { icon } from './common.js?v=7b3fe16f990a';
import { arrival, movement } from './feedbackShared.js?v=84eb0643f0ab';
import { glyph, make, sheetFrame } from './formSheet.js?v=8c4e6ea50aeb';
import { linkField, passOn } from './inviteSheet.js?v=744d6b25c5fa';
import { mount } from './markdown.js?v=aec4a23e30e5';
import { initials } from './taskParts.js?v=321a80cb7f9b';

const OLD_ENDS = 'The old link stops working';
const day = (iso) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(new Date(iso));

/**
 * `behind` is what the page slides over and `home` its name. `changed(old, next)` puts a new invite in the old one's
 * place in the list, or takes it out where `next` is null; `reread()` reads the list anew, `left(id)` gives the focus
 * back to the list, and `tell` and `moved` are as for the sheet.
 */
export function invitePage({ root, behind, home, api, reduced, webApp, tell, moved, changed, reread, left }) {
  const { slide } = movement({ behind, reduced });
  /** The page's parts, made at the first opening. */
  let parts = null;
  /** The invite on the page, null while it is closed. */
  let current = null;
  /** Whether the page has arrived; until then it takes no press but Back. */
  let there = () => true;
  /** A link made for it, held while it waits for a press of its own; `waited` once it has been said to be ready. */
  let answer = null;
  let waited = false;
  let busy = false;
  /** The question before it goes, null while closed. */
  let ask = null;

  const build = () => {
    const back = make('button', { class: 'mback', type: 'button' }, mount(document, icon('back')), make('span', {}, home));
    const body = make('div', { class: 'mbody' });
    const note = make('p', { class: 'ivp-note' });
    const manual = linkField();
    const line = make('p', { class: 'ivp-line', role: 'alert' });
    const share = make('button', { class: 'primary', type: 'button' }, glyph('post', 20), make('span', {}, 'Share link'));
    const node = make('section', { class: 'rtpage ppage ppinvite', 'aria-label': 'Invite', tabindex: '-1' }, make('header', { class: 'mhead' }, back), body, make('div', { class: 'ppfoot' }, note, manual, line, share));
    node.hidden = true;
    root.append(node);
    node.addEventListener('click', (event) => event.stopPropagation());
    body.addEventListener('scroll', () => node.classList.toggle('scrolled', body.scrollTop > 0));
    back.addEventListener('click', () => close());
    share.addEventListener('click', () => void shareAgain());
    return { node, back, body, note, manual, line, share };
  };

  const fact = ([label, value]) => make('div', { class: 'strow' }, make('span', {}, label), make('b', {}, value));

  const draw = () => {
    const { firstName, words, sent, ends, by } = current;
    const held = parts.body.contains(document.activeElement);
    const withdraw = make('button', { class: 'strow ivp-del', type: 'button' }, 'Withdraw invite');
    withdraw.addEventListener('click', () => question(withdraw));
    parts.body.replaceChildren(
      make('div', { class: 'ppprofile' }, make('span', { class: 'ppface ppbig ppempty', 'aria-hidden': 'true' }, initials(firstName)), make('h1', { class: 'ppname' }, firstName), make('p', {}, words)),
      make('div', { class: 'stcard ppfacts' }, ...[['Sent', day(sent)], ['Ends', day(ends)], ...(by === undefined ? [] : [['By', by]])].map(fact)),
      make('div', { class: 'stcard ivp-card' }, withdraw),
    );
    if (held) withdraw.focus({ preventScroll: true });
  };

  const paint = () => {
    parts.share.disabled = busy;
    if (busy) parts.share.setAttribute('aria-busy', 'true');
    else parts.share.removeAttribute('aria-busy');
  };

  const open = (invite) => {
    if (current !== null) return;
    parts ??= build();
    current = invite;
    answer = null;
    waited = false;
    busy = false;
    parts.note.textContent = OLD_ENDS;
    parts.line.textContent = '';
    parts.manual.hidden = true;
    draw();
    paint();
    parts.body.scrollTop = 0;
    const run = slide(parts.node, true);
    moved();
    there = arrival(parts.node, run, parts.back);
  };

  const closeAsk = ({ exit, refocus = true } = {}) => {
    if (ask === null) return;
    const was = ask;
    ask = null;
    was.frame.leave(exit);
    parts.node.inert = current === null;
    moved();
    if (refocus) was.from.focus({ preventScroll: true });
  };

  const close = ({ refocus = true } = {}) => {
    if (current === null) return;
    closeAsk({ refocus: false });
    const { id } = current;
    current = null;
    answer = null;
    slide(parts.node, false);
    moved();
    if (refocus) left(id);
  };

  const handOn = async (pressedAt) => {
    const { id } = current;
    busy = true;
    paint();
    const result = await passOn(answer, { webApp, pressedAt, tell });
    if (current?.id !== id) return;
    busy = false;
    paint();
    if (result === 'shared') {
      answer = null;
      waited = false;
      parts.note.textContent = OLD_ENDS;
      parts.manual.hidden = true;
      return;
    }
    // A second time nothing could pass it on: the link stands there to be copied by hand.
    parts.manual.hidden = !waited;
    waited = true;
    parts.manual.value = answer.link;
    parts.note.textContent = 'Link ready';
    parts.share.focus({ preventScroll: true });
  };

  const shareAgain = async () => {
    if (busy || current === null || !there()) return;
    const pressedAt = Date.now();
    if (answer !== null) return handOn(pressedAt);
    const { id, by } = current;
    busy = true;
    paint();
    parts.line.textContent = '';
    const reply = await api.routine('invite_share', { id });
    const made = reply.status === 200 && reply.body?.state === 'made' ? reply.body : null;
    // The list learns of it also where the page was left meanwhile.
    if (made !== null) changed(id, made.invite);
    if (current?.id !== id) return;
    busy = false;
    paint();
    if (made !== null) {
      current = { ...made.invite, ...(by === undefined ? {} : { by }) };
      answer = made;
      draw();
      return handOn(pressedAt);
    }
    if (reply.status === 403) {
      close({ refocus: false });
      return void reread();
    }
    const state = reply.status === 200 ? reply.body?.state : null;
    if (state === 'gone') {
      tell('This invite is no longer open');
      close({ refocus: false });
      changed(id, null);
      return void left(id);
    }
    parts.line.textContent = state === 'refused' ? 'You can’t invite for this position' : reply.status === 429 ? 'Too many for now. Try later' : 'No new link. Try again';
    parts.share.focus({ preventScroll: true });
  };

  const question = (from) => {
    if (ask !== null || busy || !there()) return;
    const { id, firstName } = current;
    const line = make('p', { class: 'ta-too', role: 'status' }, 'The link stops working.');
    const keep = make('button', { type: 'button', class: 'mb sec' }, 'Keep');
    const yes = make('button', { type: 'button', class: 'mb dang' }, 'Withdraw');
    const form = make('div', { class: 'ta-form ta-ask' }, line, make('div', { class: 'ta-actions' }, keep, yes));
    const frame = sheetFrame({ root, title: `Withdraw ${firstName}’s invite?`, content: form, reduced, webApp, cls: 'choice ta-dialog ta-question', close: (exit) => closeAsk({ exit }) });
    const view = { frame, from };
    ask = view;
    parts.node.inert = true;
    moved();
    keep.focus({ preventScroll: true });
    keep.addEventListener('click', () => closeAsk());
    yes.addEventListener('click', async () => {
      if (yes.getAttribute('aria-busy') === 'true') return;
      yes.setAttribute('aria-busy', 'true');
      const reply = await api.routine('invite_withdraw', { id });
      yes.removeAttribute('aria-busy');
      if (reply.status === 200 && ['withdrawn', 'gone'].includes(reply.body?.state)) {
        if (current?.id === id) {
          close({ refocus: false });
          changed(id, null);
          left(id);
        } else changed(id, null);
      } else {
        // Late, for a question or a page that was left: whatever is open now stays, and the failure is said in passing.
        if (ask !== view) tell('Not withdrawn');
        if (reply.status === 403) {
          // The list says what is still theirs.
          if (current?.id === id) close({ refocus: false });
          void reread();
        } else if (ask === view) {
          line.textContent = 'Not withdrawn. Try again';
          line.classList.add('warn');
        }
      }
    });
  };

  return {
    open,
    close,
    isOpen: () => current !== null,
    /** The list was read anew: an invite that is no longer open leaves the page. */
    refresh(invites) {
      if (current === null || busy || ask !== null) return;
      const found = invites.find((invite) => invite.id === current.id);
      if (found === undefined) return void close();
      current = found;
      draw();
    },
    /** Takes the name off the page, for a reader who may not look any more. */
    forget() {
      parts?.body.replaceChildren();
      if (parts !== null) parts.manual.value = '';
    },
    stops: () => ask?.frame.stops() ?? null,
    layers: [
      { open: () => ask !== null, close: () => closeAsk() },
      { open: () => current !== null, close: () => close() },
    ],
  };
}
