// The cards about positions at the end of the main chat, and the page that adjusts a claim before it is confirmed.
// Somebody who decides gets a card of each claim told to them; the claimant sees where their own stands and who
// confirms. The server says what may be done: its places are the only ones offered, and what it answers to a press is
// what the card shows next. Names, titles and group names reach the page as text only; nothing of a claim is stored.

import { el, reloadButton, reloading } from './common.js?v=4c34d4c7f64a';
import { movement } from './feedbackShared.js?v=6d6645595df5';
import { glyph, make } from './formSheet.js?v=e77db784ea3c';
import { mount } from './markdown.js?v=d7fb17a88e45';
import { initials } from './taskParts.js?v=100ac097b8ad';

/** How long the claimant sees that their place was confirmed: the card is news, not a standing badge. */
const NEWS_MS = 24 * 60 * 60 * 1000;
const TITLE_MAX = 64;
const LEADERSHIP = 'leadership';
const OTHER = 'other';
const COUNTRIES = { DE: 'Germany', UK: 'UK', Global: 'Global' };
const TEAMS = { operations: 'Operations', infocom: 'InfoCom', 'finance-coop': 'Finance', it: 'IT', strategy: 'Strategy', [LEADERSHIP]: 'Leadership' };
const LEADERSHIP_TITLES = ['Secretary General', 'Deputy', 'Head of Strategy'];
const RANKS = { executive: 'Executive', officer: 'Officer', member: 'Member' };
const LINES = { refused: 'You can’t confirm this', failed: 'Try again', limited: 'Too many for now. Try later' };
const ADD_LINE = 'Add your position so it can be confirmed.';

const unique = (values) => [...new Set(values)];

/** What the lists offer for `choice`, from the places the server sent and nothing else. */
function offered(places, { country, team }) {
  const countries = unique(places.map((place) => place.country));
  const at = countries.includes(country) ? country : countries[0];
  const found = unique(places.filter((place) => place.country === at).map((place) => place.team));
  const teams = [...found.filter((one) => one !== LEADERSHIP), ...found.filter((one) => one === LEADERSHIP)];
  const within = teams.includes(team) ? team : teams[0];
  const ranks = places.filter((place) => place.country === at && place.team === within).map((place) => place.rank);
  const positions =
    within === LEADERSHIP
      ? [...LEADERSHIP_TITLES, OTHER]
      : [...Object.keys(RANKS).filter((rank) => ranks.includes(rank)), ...(ranks.includes('member') ? [OTHER] : [])];
  return { countries, teams, positions, country: at, team: within };
}

/** The list entry a claim stands for. */
function positionOf({ team, rank, title }) {
  if (team === LEADERSHIP) return LEADERSHIP_TITLES.includes(title) || title === null ? title : OTHER;
  return rank === 'member' && title !== null ? OTHER : rank;
}

/** The choice brought into what is offered for it. */
function fitted(places, choice) {
  const lists = offered(places, choice);
  const position = lists.positions.includes(choice.position) ? choice.position : lists.positions[0];
  return { lists, choice: { ...choice, country: lists.country, team: lists.team, position } };
}

const titleProblem = (value) => {
  const text = value.trim();
  if (text === '') return 'Enter a title';
  if ([...text].length > TITLE_MAX) return `At most ${TITLE_MAX} characters`;
  return [...text].length < 2 || text.includes('@') || /\p{Cc}/u.test(text) ? 'Check the title' : '';
};

/** What a choice asks the server to confirm. */
function placeOf({ country, team, position, title }) {
  if (team === LEADERSHIP) return { country, team, rank: LEADERSHIP, title: position === OTHER ? title.trim() : position };
  return { country, team, rank: position === OTHER ? 'member' : position, title: position === OTHER ? title.trim() : null };
}

// The parts of a card.

const personHead = (name, sub) =>
  make('div', { class: 'ph-head' }, make('span', { class: 'pa', 'aria-hidden': 'true' }, initials(name)), make('div', { class: 't' }, make('b', {}, name), ...(sub === null ? [] : [make('span', { class: 'sub' }, sub)])));

const facts = (rows) => make('dl', { class: 'facts' }, ...rows.flatMap(([label, ...value]) => [make('dt', {}, label), make('dd', {}, ...value)]));

const sub = (words) => make('span', { class: 'sub' }, words);

/** A button of a card; while one of the card is on its way all are still, and the pressed one spins. */
function press(cls, action, words, busy, run) {
  const button = make('button', { type: 'button', class: cls, 'data-action': action }, words);
  button.disabled = busy !== undefined;
  if (busy === action) button.setAttribute('aria-busy', 'true');
  button.addEventListener('click', run);
  return button;
}

/**
 * `api.routine` posts the calls. `repaint()` draws the chat again with these cards, `toForm()` leaves for the details
 * form, `time(iso)` words a moment and `avatar` is Rais's picture. The rest is as for the other pages.
 */
export function positionCards({ root, behind, api, reduced, webApp, toast, say, repaint, toForm, time, avatar, opened, moved, focusElse }) {
  const { slide } = movement({ behind, reduced });
  let own = null;
  let ask = false;
  /** The cards of claims by id, in the server's order; a closed one stays while the app is open. */
  const cards = new Map();
  /** The press under way of a card, by id. */
  const busy = new Map();
  /** What a card says of its last press, by id: it stands above the buttons, where no toast would cover them. */
  const noted = new Map();
  /** The row each card arrived after, so that what is said later stands below it. */
  const after = new Map();
  /** What each node shows, so that a draw that says the same leaves its controls alone. */
  const drawn = new WeakMap();
  let failed = false;
  let reading = null;
  let again = false;
  /** The claim the page adjusts. */
  let current = null;
  /** The page waits for the read it asked for before it says that the claim is not there. */
  let awaiting = false;

  // Reading.

  const merge = (sent) => {
    const seen = new Set();
    for (const card of sent) {
      seen.add(card.id);
      const held = cards.get(card.id);
      if (held?.state === 'closed' || (held?.version ?? 0) > card.version) continue;
      // Said of the claim as it was.
      if (held?.version !== card.version) noted.delete(card.id);
      cards.set(card.id, card);
    }
    for (const [id, held] of cards) if (held.state === 'open' && !seen.has(id) && !busy.has(id)) cards.delete(id);
  };

  const once = async () => {
    const reply = await api.routine('positions', {});
    failed = reply.status !== 200 || !Array.isArray(reply.body?.cards);
    if (failed) return;
    own = reply.body.own;
    // The server says it once, so it is kept until the app closes.
    ask ||= reply.body.ask === true;
    merge(reply.body.cards);
  };

  /** Reads where everything stands; a call for it while one runs reads once more after it. */
  const read = () => {
    if (reading !== null) {
      again = true;
      return reading;
    }
    reading = (async () => {
      do {
        again = false;
        await once();
      } while (again);
      reading = null;
      awaiting = false;
      repaint();
      drawPage();
    })();
    return reading;
  };

  // Deciding.

  /** One press of a card: what became of it and what to say, or null for a press that was not sent. */
  const decide = async (id, choice, action, place = {}) => {
    const held = cards.get(id);
    if (held?.state !== 'open' || busy.has(id)) return null;
    busy.set(id, action);
    noted.delete(id);
    repaint();
    drawPage();
    const reply = await api.routine('position_decide', { id, version: held.version, choice, ...place });
    busy.delete(id);
    let state = null;
    let words = null;
    if (reply.status === 200 && reply.body?.card?.id === id) {
      const card = reply.body.card;
      // The server's closed card names no groups; those that were on screen stay.
      cards.set(id, card.state === 'closed' ? { ...card, groups: held.groups } : card);
      state = reply.body.state;
      words = reply.body.text ?? null;
      // The words of the server are said by their toast.
      if (card.state === 'closed') say(card.status);
    } else if (reply.status === 403) {
      cards.delete(id);
      state = 'refused';
      words = LINES.refused;
      void read();
    } else words = reply.status === 429 ? LINES.limited : LINES.failed;
    repaint();
    return { state, words };
  };

  const onCard = async (id, choice, action) => {
    const outcome = await decide(id, choice, action);
    if (outcome?.words == null) return;
    // A card that keeps its buttons says it itself; a toast would lie over them.
    if (cards.get(id)?.state !== 'open') return void toast.tell(outcome.words);
    noted.set(id, outcome.words);
    repaint();
    say(outcome.words);
  };

  // The cards.

  const addressOf = (username) => `https://t.me/${encodeURIComponent(username)}`;
  /** Writing to somebody stays inside Telegram, so it opens without the question about a link. */
  const message = (username) => {
    const address = addressOf(username);
    if (typeof webApp?.openTelegramLink === 'function') webApp.openTelegramLink(address);
    else window.open(address, '_blank', 'noopener,noreferrer');
  };

  const telegramRow = ({ username }) => {
    if (username === null) return ['Telegram', 'No username'];
    const link = make('a', { class: 'plink', href: addressOf(username), rel: 'noopener noreferrer' }, `@${username}`, glyph('external', 14));
    link.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      message(username);
    });
    return ['Telegram', link];
  };

  const openCard = (card) => {
    const pressed = busy.get(card.id);
    const groups = card.groups.length === 0 ? 'None' : card.groups.join(', ');
    return [
      personHead(card.name, card.place),
      facts([telegramRow(card), ['Groups', groups], ['Linear', card.linear, sub(card.email), ...(card.linearName === null ? [] : [sub(card.linearName)])]]),
      ...(noted.has(card.id) ? [make('p', { class: 'pnote' }, noted.get(card.id))] : []),
      make(
        'div',
        { class: 'btns pbtns' },
        press('yes wide', 'pos-confirm', 'Confirm', pressed, () => void onCard(card.id, 'confirm', 'pos-confirm')),
        press('no', 'pos-adjust', 'Adjust', pressed, () => openAdjust(card.id)),
        press('no', 'pos-decline', 'Not right', pressed, () => void onCard(card.id, 'decline', 'pos-decline')),
      ),
    ];
  };

  const closedCard = (card) => [
    personHead(card.name, card.place),
    facts([
      telegramRow(card),
      ...(card.groups === undefined ? [] : [['Groups', card.groups.length === 0 ? 'None' : card.groups.join(', ')]]),
      ...(card.linear === undefined ? [] : [['Linear', card.linear]]),
      [
        'Status',
        card.status === 'Confirmed' ? make('span', { class: 'ok' }, glyph('check', 16), card.status) : card.status,
        ...(card.by === null ? [] : [sub(card.at === null ? card.by : `${card.by} · ${time(card.at)}`)]),
      ],
    ]),
  ];

  const headOf = (decider) => personHead(decider.name, decider.role);
  const cardTitle = (words) => make('h3', { class: 'ktitle' }, words);

  const ownCard = () => {
    if (own.state === 'claimed') return [cardTitle(own.text), make('p', { class: 'pplace' }, own.place), ...own.by.map(headOf)];
    const decider = own.by === null ? [] : [headOf(own.by)];
    if (own.state === 'confirmed') return [cardTitle('Confirmed'), make('p', { class: 'pplace' }, own.place), ...decider];
    const change = press(own.username === null ? 'yes wide' : 'yes', 'pos-change', 'Change position', undefined, () => toForm());
    const write = own.username === null ? [] : [press('no', 'pos-message', 'Message', undefined, () => message(own.username))];
    return [cardTitle('Not confirmed'), ...decider, make('div', { class: 'btns pbtns' }, change, ...write)];
  };

  const askCard = () => [make('p', { class: 'pask' }, ADD_LINE), make('div', { class: 'btns pbtns' }, press('yes wide', 'pos-add', 'Add your position', undefined, () => toForm()))];

  /** Whether the claimant's own card is shown: a confirmed one only while it is news. */
  const ownShows = () => own !== null && (own.state !== 'confirmed' || (own.at !== null && Date.now() - Date.parse(own.at) < NEWS_MS));
  const ownKey = () => `own-${own.state}`;
  const keys = () => [...(ask && own === null ? ['ask'] : []), ...(ownShows() ? [ownKey()] : []), ...cards.keys()];

  /** The cards the chat draws, each with the row it stands after; `last` is the newest stored row now. */
  const slots = (last) => {
    const now = keys();
    for (const key of after.keys()) if (!now.includes(key)) after.delete(key);
    for (const key of now) if (!after.has(key)) after.set(key, last);
    return now.map((key) => ({ key, after: after.get(key) }));
  };

  const modelOf = (key) => {
    if (key === 'ask') return { model: 'ask', build: askCard, label: 'Your position' };
    if (ownShows() && key === ownKey()) return { model: own, build: ownCard, label: 'Your position' };
    const card = cards.get(key);
    if (card === undefined) return null;
    return { model: [card, busy.get(key) ?? null, noted.get(key) ?? null], build: () => (card.state === 'open' ? openCard(card) : closedCard(card)), label: `Position of ${card.name}` };
  };

  /** Fills the places the chat drew for the cards. */
  const paint = (msgs) => {
    for (const node of msgs.querySelectorAll('.poscard')) {
      const shown = modelOf(node.dataset.id.slice(4));
      if (shown === null) continue;
      const shape = JSON.stringify(shown.model);
      if (drawn.get(node) === shape) continue;
      drawn.set(node, shape);
      const held = node.contains(document.activeElement) ? (document.activeElement.dataset.action ?? '') : null;
      const card = make('div', { class: 'kard pcard', role: 'group', 'aria-label': shown.label, tabindex: '-1' }, ...shown.build());
      node.replaceChildren(card);
      if (held === null) continue;
      const next = [...card.querySelectorAll('[data-action]')].find((one) => one.dataset.action === held && !one.disabled);
      (next ?? card).focus({ preventScroll: true });
    }
  };

  // The page that adjusts.

  const back = make('button', { type: 'button', class: 'mback', 'data-action': 'pos-back' }, glyph('back', 20), make('span', {}, 'Chat'));
  const who = make('div', { class: 'who' }, make('span', { class: 'avw' }, make('img', { class: 'av', src: avatar, width: '44', height: '44', alt: '' })), make('span', { class: 'nm' }, 'Rais'));
  const body = make('div', { class: 'posbody' });
  const foot = make('div', { class: 'posfoot' });
  const page = make('section', { class: 'rtpage pospage', 'aria-label': 'Adjust position', tabindex: '-1' }, make('header', { class: 'hdr' }, back, who), body, foot);
  page.hidden = true;
  root.append(page);

  /** The form on the page: its claim, its choice and its controls. */
  let form = null;
  let shape = '';

  const options = (select, values, chosen, wordOf) => {
    select.replaceChildren(
      ...values.map((value) => make('option', { value }, wordOf(value))),
    );
    select.value = chosen;
  };

  const list = (key, label) => {
    const select = make('select', { id: `pos-${key}` });
    const node = make('div', { class: 'f' }, make('label', { for: `pos-${key}` }, label), make('div', { class: 'pick' }, select, glyph('chevron-down', 18)));
    return { node, select };
  };

  const makeForm = (card) => {
    const lists = { country: list('country', 'Country'), team: list('team', 'Team'), position: list('position', 'Position') };
    const title = make('input', { id: 'pos-title', type: 'text', maxlength: String(TITLE_MAX), autocomplete: 'off', autocapitalize: 'sentences', enterkeyhint: 'done' });
    const problem = make('p', { class: 'ferr', role: 'alert' });
    const titled = make('div', { class: 'f' }, make('label', { for: 'pos-title' }, 'Title'), title, problem);
    const line = make('p', { class: 'msg', role: 'alert' });
    const save = make('button', { type: 'button', class: 'primary', 'data-action': 'pos-save' }, make('span', {}, 'Save and confirm'));
    const made = { id: card.id, version: card.version, places: card.places, lists, title, titled, problem, line, save, choice: null };

    const fill = (wanted) => {
      const fit = fitted(made.places, wanted);
      made.choice = fit.choice;
      options(lists.country.select, fit.lists.countries, fit.choice.country, (value) => COUNTRIES[value] ?? value);
      options(lists.team.select, fit.lists.teams, fit.choice.team, (value) => TEAMS[value] ?? value);
      options(lists.position.select, fit.lists.positions, fit.choice.position, (value) => (value === OTHER ? 'Something else' : (RANKS[value] ?? value)));
      titled.hidden = fit.choice.position !== OTHER;
    };
    for (const [key, { select }] of Object.entries(lists)) {
      select.addEventListener('change', () => {
        line.textContent = '';
        fill({ ...made.choice, [key]: select.value });
      });
    }
    title.addEventListener('input', () => {
      made.choice = { ...made.choice, title: title.value };
      if (problem.textContent !== '') problem.textContent = titleProblem(title.value);
    });
    save.addEventListener('click', () => void confirmAdjusted());
    title.value = card.title ?? '';
    fill({ country: card.country, team: card.team, position: positionOf(card), title: title.value });
    made.fill = fill;
    return made;
  };

  const confirmAdjusted = async () => {
    const held = form;
    if (held === null || busy.has(held.id)) return;
    if (held.choice.position === OTHER) {
      held.problem.textContent = titleProblem(held.choice.title);
      if (held.problem.textContent !== '') return void held.title.focus();
    }
    held.line.textContent = '';
    const outcome = await decide(held.id, 'adjust', 'pos-save', placeOf(held.choice));
    if (outcome === null) return;
    // Left open for another try, or for the claim as it is now.
    if (current === held.id && (outcome.state === null || outcome.state === 'changed')) {
      drawPage();
      if (form !== null) form.line.textContent = outcome.words ?? '';
      return;
    }
    if (current === held.id) closePage();
    if (outcome.words !== null) toast.tell(outcome.words);
  };

  const paintBusy = () => {
    const sending = busy.has(form.id);
    form.save.disabled = sending;
    if (sending) form.save.setAttribute('aria-busy', 'true');
    else form.save.removeAttribute('aria-busy');
    for (const { select } of Object.values(form.lists)) select.disabled = sending;
    form.title.readOnly = sending;
  };

  const drawForm = (card) => {
    const next = JSON.stringify([card.id, card.version, card.name, card.username, card.places]);
    if (next !== shape) {
      shape = next;
      const kept = form?.id === card.id && form.version === card.version ? form : null;
      if (kept === null) {
        form = makeForm(card);
        body.replaceChildren(
          make('div', { class: 'solo' }, personHead(card.name, card.username === null ? 'No username' : `@${card.username}`)),
          form.lists.country.node,
          form.lists.team.node,
          form.lists.position.node,
          form.titled,
        );
        foot.replaceChildren(form.line, form.save);
      } else {
        // Other places for the same claim: what was chosen stays where it still may.
        kept.places = card.places;
        kept.fill(kept.choice);
      }
    }
    paintBusy();
  };

  /** A read under way or failed, before there is a claim to show. */
  const waiting = () => {
    const next = failed && !awaiting ? 'failed' : 'loading';
    if (shape === next) return;
    shape = next;
    form = null;
    foot.replaceChildren();
    if (next === 'loading') {
      body.replaceChildren(make('div', { class: 'mloading rlist', 'aria-busy': 'true', 'aria-label': 'Loading' }, ...[0, 1, 2].map(() => make('span', { class: 'msk' }))));
      return;
    }
    const retry = mount(document, reloadButton());
    retry.addEventListener('click', () => void reloading(retry, read, () => page.focus({ preventScroll: true })));
    body.replaceChildren(make('div', { class: 'mcenter', role: 'alert' }, make('p', {}, 'Couldn’t load the position'), retry));
  };

  function drawPage() {
    if (current === null) return;
    const card = cards.get(current);
    if (card?.state === 'open') return drawForm(card);
    // Decided by a press elsewhere on this page: the card in the chat says how.
    if (card === undefined && (awaiting || failed)) return waiting();
    if (card === undefined && !busy.has(current)) toast.tell(LINES.refused);
    closePage();
  }

  /** Opens the page for one claim, from its card or from the link of its message in Telegram. */
  function openAdjust(id) {
    if (current === id) return;
    opened();
    current = id;
    shape = '';
    form = null;
    awaiting = !cards.has(id);
    body.replaceChildren();
    foot.replaceChildren();
    body.scrollTop = 0;
    drawPage();
    if (current === null) return;
    slide(page, true);
    moved();
    page.focus({ preventScroll: true });
    // Read afresh, unless a read is on its way already, as at the launch.
    if (reading === null) void read();
  }

  function closePage({ refocus = true } = {}) {
    if (current === null) return true;
    const id = current;
    current = null;
    awaiting = false;
    slide(page, false);
    moved();
    if (!refocus) return true;
    const card = [...root.querySelectorAll('.poscard')].find((node) => node.dataset.id === `pos-${id}`)?.querySelector('.kard');
    if (card != null) (card.querySelector('[data-action="pos-adjust"]') ?? card).focus({ preventScroll: true });
    else focusElse();
    return true;
  }

  back.addEventListener('click', (event) => {
    event.stopPropagation();
    closePage();
  });

  return {
    read,
    slots,
    paint,
    openAdjust,
    close: closePage,
    isOpen: () => current !== null,
    layers: [{ open: () => current !== null, close: () => closePage() }],
  };
}

/** The place in the list where the card of `key` is filled. */
export const positionSlot = (key) => el('div', { class: 'turn poscard', 'data-id': `pos-${key}` });
