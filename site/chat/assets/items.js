// One action of a card as the page draws it: what will happen, its words, its facts with the old and the new value, and
// the field for a change. The first part is pure; `itemNodes` builds the nodes, every word of them set as text.
import { numbered } from './steps.js?v=e169a2903f80';

/** The asker's own words that go out as they stand: never cut. */
const SENT = new Set(['add_comment', 'chat_reminder', 'ask_people', 'remind_task', 'send_idea']);
/** What takes something away names its act on the button, which is red. */
const TAKES = { meeting_cancel: 'Cancel meeting', forget_message: 'Delete', unpin_message: 'Remove', close_poll: 'Close poll', linear_remove: 'Remove', linear_suspend: 'Suspend', linear_cancel_invite: 'Cancel invite', withdraw_question: 'Withdraw', delete_tasks: 'Delete' };
/** What a card about somebody's Linear access did, in the word of its button. */
export const ACCESS_DONE = { linear_remove: 'Removed', linear_suspend: 'Suspended', linear_reactivate: 'Back in', linear_cancel_invite: 'Invite canceled' };

const readPart = (part) => (typeof part?.title !== 'string' ? null : {
  what: typeof part.what === 'string' ? part.what : '',
  title: part.title,
  ...(typeof part.act === 'string' ? { act: part.act } : {}),
  ...(typeof part.text === 'string' && part.text !== '' ? { text: part.text } : {}),
  facts: (Array.isArray(part.facts) ? part.facts : [])
    .filter((fact) => typeof fact?.label === 'string' && typeof fact.value === 'string')
    .map(({ label, value, before, act }) => ({ label, value, ...(typeof before === 'string' ? { before } : {}), ...(typeof act === 'string' ? { act } : {}) })),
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
/** One card of an invite by link withdraws it and another makes a link: what it is to do is in its words. */
const withdraws = (kind, part) => kind === 'change_invite' && part?.what === 'Withdraw invite';
export const yesOf = (kind, part) => (withdraws(kind, part) ? 'Withdraw' : TAKES[kind]);
/** What the button that runs a card says. */
export const sayOf = (kind, part) =>
  yesOf(kind, part) ?? (kind === 'send_idea' || kind === 'ask_people' ? 'Send' : kind === 'linear_reactivate' ? 'Let back in' : kind === 'invite_person' || kind === 'change_invite' ? 'Create link' : 'Do it');
/** A press on these takes words off a page or changes them, so every one of them stands on the card. */
const EDITS = new Set(['notion_remove_text', 'notion_change_text']);
export const uncut = (kind, part) => SENT.has(kind) || EDITS.has(kind) || part.what.startsWith('Comment');
export const iconOf = (kind, part) => {
  if (kind === 'chat_reminder' || kind === 'ask_people' || kind === 'remind_task') return 'msg';
  if (ACCESS_DONE[kind] !== undefined) return 'person';
  if (kind.startsWith('meeting') || kind === 'set_due_date' || (kind === 'linear_batch' && part.facts.some((fact) => fact.label === 'Due') && !part.what.startsWith('New'))) return 'date';
  return kind.startsWith('notion') || kind === 'add_comment' || kind === 'save_fact' || kind === 'forget_message' || part.what.startsWith('Comment') ? 'note' : 'create';
};

/** A card about a person heads them with their address, which stands apart from the name. */
export const personOf = (kind, title) => {
  const found = ACCESS_DONE[kind] === undefined && kind !== 'linear_invite' ? null : /^(.+) \(([^()\s]+@[^()\s]+)\)$/.exec(title);
  return found === null ? { name: title } : { name: found[1], address: found[2] };
};

/** A card with a line per place: the server says of each such fact what is done there. */
const byPlace = (facts) => facts.some((fact) => fact.act !== undefined);
/** What the card does not take with it. It comes as a fact of its own, without a workspace. */
const isNote = (kind, fact) => (ACCESS_DONE[kind] !== undefined || kind === 'linear_invite') && fact.label === 'Note';

/** The word of a place that was done, where the server told no line. A removal from the last team suspends, and says so. An invite may have found the person there. */
const doneWord = (kind, act) => (kind === 'linear_invite' ? 'Done' : ACCESS_DONE[`linear_${act}`]);

/**
 * The result of an ended card with a line per place: its lines are those of the places in their order, each led by its
 * workspace. What stands above them is on the card already, and what follows them is how a change is undone. Null when a
 * place has no line.
 */
function cut(sentence, labels) {
  const lines = sentence.split('\n');
  const said = [];
  let from = 0;
  for (const label of labels) {
    const at = lines.findIndex((line, index) => index >= from && line.startsWith(`${label}: `));
    if (at < 0) return null;
    said.push(lines[at].slice(label.length + 2).replace(/⚠️\s*/gu, ''));
    from = at + 1;
  }
  return { said, undo: lines.slice(from).join(' ') };
}

/**
 * The facts of a card that ran, with the result of each place in place of what was to happen there. Null while there is
 * nothing to say about the places.
 */
export function placeResults(item, part) {
  // A card whose action the page cannot read has no facts.
  const places = part.facts.filter((fact) => fact.act !== undefined);
  if (places.length === 0) return null;
  const sentence = item.results?.[0]?.sentence;
  const told = sentence === undefined ? null : cut(sentence, places.map(({ label }) => label));
  if (told === null && item.state !== 'done') return null;
  let at = 0;
  const facts = part.facts.map((fact) => {
    if (fact.act === undefined) return fact;
    const value = told === null ? doneWord(item.kind, fact.act) : told.said[at++];
    return { label: fact.label, value, act: fact.act };
  });
  return [...facts, ...(told === null || told.undo === '' ? [] : [{ label: 'Note', value: told.undo }])];
}

/** The nodes of one action, built with the `kit` of the cards. */
export function itemNodes({ make, words, icon }) {
  const factOf = (kind, fact) => {
    const { label, value, before } = fact;
    // What is not on the card stands quietly across both columns.
    if (isNote(kind, fact)) return [words('dt', { class: 'vh' }, label), words('dd', { class: 'aside' }, value)];
    return [
      words('dt', {}, label),
      before === undefined
        ? words('dd', {}, value)
        : make('dd', {}, words('s', {}, before), icon('arrow', 'arrow', '14', '2'), words('span', { class: 'vh' }, ' to '), words('b', {}, value)),
    ];
  };
  const factList = (kind, facts) => make('dl', { class: byPlace(facts) ? 'facts places' : 'facts' }, ...facts.flatMap((fact) => factOf(kind, fact)));
  /** The words of a title; a person's address goes under their name and breaks after a dot or before the @. */
  const titled = (tag, attrs, kind, title) => {
    const { name, address } = personOf(kind, title);
    if (address === undefined) return words(tag, attrs, title);
    const pieces = address.split(/(?<=\.)|(?=@)/).flatMap((piece, index) => [...(index === 0 ? [] : [make('wbr', {})]), words('span', {}, piece)]);
    return make(tag, attrs, words('span', {}, `${name} `), make('span', { class: 'addr' }, ...pieces));
  };
  /** The words and the facts. `opened` are words the person opened with Show more. */
  const detail = (kind, part, key, opened) => {
    const nodes = [];
    if (part.text !== undefined) {
      const full = uncut(kind, part);
      nodes.push(words('p', { class: full || opened ? 'desc' : 'desc clamp' }, part.text));
      if (!full) nodes.push(words('button', { type: 'button', class: 'more', 'data-key': `more-${key}`, 'data-part': key }, opened ? 'Show less' : 'Show more'));
    }
    if (part.facts.length > 0) nodes.push(factList(kind, part.facts));
    return nodes;
  };
  const field = (key, busy) => {
    const input = make('input', { type: 'text', 'aria-label': 'Change something', placeholder: 'Change something', autocomplete: 'off', enterkeyhint: 'send', 'data-key': `field-${key}`, 'data-part': key });
    if (busy) input.setAttribute('disabled', '');
    const send = make('button', { type: 'submit', class: 'snd', 'data-key': `send-${key}`, 'aria-label': 'Send the change' }, make('span', {}, icon('up', 'up', '18', '2.4')));
    send.hidden = true;
    return make('form', { class: 'field', novalidate: '', 'data-part': key }, input, send);
  };
  return { detail, factList, titled, field };
}

/** Show more stands only under words that are cut. */
export const measure = (root) => {
  for (const more of root.querySelectorAll('.more')) {
    const desc = more.previousElementSibling;
    more.hidden = desc.classList.contains('clamp') && desc.scrollHeight <= desc.clientHeight + 1;
  }
};
