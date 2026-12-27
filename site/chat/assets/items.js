// One action of a card as the page draws it: what will happen, its words, its facts with the old and the new value, and
// the field for a change. The first part is pure; `itemNodes` builds the nodes, every word of them set as text.
import { numbered } from './steps.js?v=e169a2903f80';

/** The asker's own words that go out as they stand: never cut. */
const SENT = new Set(['add_comment', 'chat_reminder', 'send_idea']);
/** What takes something away names its act on the button, which is red. */
const TAKES = { meeting_cancel: 'Cancel meeting', forget_message: 'Delete', unpin_message: 'Remove', close_poll: 'Close poll' };

const readPart = (part) => (typeof part?.title !== 'string' ? null : {
  what: typeof part.what === 'string' ? part.what : '',
  title: part.title,
  ...(typeof part.text === 'string' && part.text !== '' ? { text: part.text } : {}),
  facts: (Array.isArray(part.facts) ? part.facts : [])
    .filter((fact) => typeof fact?.label === 'string' && typeof fact.value === 'string')
    .map(({ label, value, before }) => ({ label, value, ...(typeof before === 'string' ? { before } : {}) })),
  ...(part.leftOut === true ? { leftOut: true } : {}),
});

/**
 * The actions of a card as the server tells them. A card without any is one action under its headline, and so is one with
 * an action that cannot be read: it runs as a whole, with the actions that can be read named in its text.
 */
export function readParts(card) {
  const items = Array.isArray(card.items) ? card.items : [];
  const parts = numbered(items, readPart);
  if (parts !== null && parts.length > 0) return parts;
  const named = items.map(readPart).filter((part) => part !== null).map((part) => part.title);
  return [{ step: 1, what: '', title: card.title, ...(named.length > 0 ? { text: named.join('\n') } : {}), facts: [] }];
}

export const shortOf = (part) => part.what.replace(/ in (Linear|Google Calendar)$/, '');
/** The small line of a row: what, who and when. A new task with neither names its team. */
export const metaOf = (part) => {
  const said = (labels) => labels.map((label) => part.facts.find((fact) => fact.label === label)?.value ?? '').filter(Boolean);
  const facts = said(['Assignee', 'Due', 'When']);
  return [shortOf(part), ...(facts.length === 0 && part.what.startsWith('New task') ? said(['Team']) : facts)].filter(Boolean).join(' · ');
};
export const yesOf = (kind) => TAKES[kind];
/** What the button that runs a card says. */
export const sayOf = (kind) => TAKES[kind] ?? (kind === 'send_idea' ? 'Send' : 'Do it');
/** A press on these takes words off a page or changes them, so every one of them stands on the card. */
const EDITS = new Set(['notion_remove_text', 'notion_change_text']);
export const uncut = (kind, part) => SENT.has(kind) || EDITS.has(kind) || part.what.startsWith('Comment');
export const iconOf = (kind, part) => {
  if (kind === 'chat_reminder') return 'msg';
  if (kind.startsWith('meeting') || kind === 'set_due_date' || (kind === 'linear_batch' && part.facts.some((fact) => fact.label === 'Due') && !part.what.startsWith('New'))) return 'date';
  return kind.startsWith('notion') || kind === 'add_comment' || kind === 'save_fact' || kind === 'forget_message' || part.what.startsWith('Comment') ? 'note' : 'create';
};

/** The nodes of one action, built with the `kit` of the cards. */
export function itemNodes({ make, words, icon }) {
  const factOf = ({ label, value, before }) => [
    words('dt', {}, label),
    before === undefined
      ? words('dd', {}, value)
      : make('dd', {}, words('s', {}, before), icon('arrow', 'arrow', '14', '2'), words('span', { class: 'vh' }, ' to '), words('b', {}, value)),
  ];
  /** The words and the facts. `opened` are words the person opened with Show more. */
  const detail = (kind, part, key, opened) => {
    const nodes = [];
    if (part.text !== undefined) {
      const full = uncut(kind, part);
      nodes.push(words('p', { class: full || opened ? 'desc' : 'desc clamp' }, part.text));
      if (!full) nodes.push(words('button', { type: 'button', class: 'more', 'data-key': `more-${key}`, 'data-part': key }, opened ? 'Show less' : 'Show more'));
    }
    if (part.facts.length > 0) nodes.push(make('dl', { class: 'facts' }, ...part.facts.flatMap(factOf)));
    return nodes;
  };
  const field = (key, busy) => {
    const input = make('input', { type: 'text', 'aria-label': 'Change something', placeholder: 'Change something', autocomplete: 'off', enterkeyhint: 'send', 'data-key': `field-${key}`, 'data-part': key });
    if (busy) input.setAttribute('disabled', '');
    const send = make('button', { type: 'submit', class: 'snd', 'data-key': `send-${key}`, 'aria-label': 'Send the change' }, make('span', {}, icon('up', 'up', '18', '2.4')));
    send.hidden = true;
    return make('form', { class: 'field', novalidate: '', 'data-part': key }, input, send);
  };
  return { detail, field };
}

/** Show more stands only under words that are cut. */
export const measure = (root) => {
  for (const more of root.querySelectorAll('.more')) {
    const desc = more.previousElementSibling;
    more.hidden = desc.classList.contains('clamp') && desc.scrollHeight <= desc.clientHeight + 1;
  }
};
