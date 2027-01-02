// A new task written in a column of a board (board.js): the field, and the tasks made here that no read of the board has
// yet. Each stands as a card in its column from the first moment. One that was refused, or whose answer was lost, stays
// there as not sent, to be sent again under the same id or given up, also while another team is looked at. Nothing of
// it is stored or logged.

import { make } from './formSheet.js?v=8c4e6ea50aeb';
import { press } from './boardView.js?v=4d051232834d';
import { LIMIT_LINE } from './taskParts.js?v=321a80cb7f9b';

const DOWN = 'Linear did not answer';

/** Whether a task of the board is this one made here: the server names the workspace before the id it was sent with. */
const isIt = (id, made) => id === made || id.endsWith(`:${made}`);

const lineOf = ({ status, body }) => {
  if (status === 403) return 'Not allowed';
  if (status === 429) return LIMIT_LINE;
  if (body?.state === 'day_limit') return 'Daily limit reached';
  return body?.state === 'unsure' || status === 0 ? 'Couldn’t confirm the task' : DOWN;
};

/**
 * `team()` is the team on the board, null while none is, and `place(group)` what a task made in a group gets: its
 * `column` and, where the columns are people, the `person`. `changed()` draws the board, `reread()` reads it past its
 * copy, and `closed(group)` follows the field as it goes.
 */
export function boardNew({ api, uuid, toast, say, team, place, changed, reread, closed, writing }) {
  /** The field, by the group it stands in. */
  let field = null;
  /** Words of a field that another grouping took away, for the next one. */
  let kept = '';
  /** By team, the cards of the tasks made here; `local` is `sending` or `unsent` until the server has it. */
  const made = new Map();
  const cardsOf = (at) => made.get(at) ?? [];
  /** What was made here since this visit of the board began, the newest first. */
  let recent = [];

  const send = async (at, card) => {
    card.local = 'sending';
    changed();
    const reply = await api.routine('task_create', { id: card.id, team: at, title: card.title, ...(card.person === undefined ? { stateId: card.stateId } : { assignee: card.person?.id ?? null }) });
    const state = reply.status === 200 ? reply.body?.state : null;
    if (state === 'ok' || state === 'exists') {
      delete card.local;
      card.id = reply.body.id;
      say('Task created');
      toast.tell(state === 'ok' ? `Created in ${card.into}` : 'Already created', { done: true });
    } else {
      card.local = 'unsent';
      toast.tell(lineOf(reply));
    }
    changed();
    // It may be there although its answer was lost: then the read takes the place of the card.
    if (team()?.id === at) reread();
  };

  const submit = () => {
    const { box } = field;
    const title = box.value.trim();
    const to = place(field.group);
    if (title === '' || to === undefined) return void box.focus();
    const at = team().id;
    const { column, person } = to;
    const card = { id: uuid(), ref: '', title, stateId: column.id, into: column.name, person, assignee: person ?? null, due: null, priority: 0, labels: [], updatedAt: new Date().toISOString() };
    made.set(at, [...cardsOf(at), card]);
    recent.unshift(card);
    writing(card);
    // The card holds the words from now on, and the field is free for the next.
    box.value = '';
    return void send(at, card);
  };

  const drop = (at, card) => made.set(at, cardsOf(at).filter((each) => each !== card));
  const unsent = (id) => cardsOf(team()?.id).find((card) => card.id === id && card.local === 'unsent');

  return {
    /** The field, where it stands in this group. */
    field: (group) => (field?.group === group ? field.form : null),
    isOpen: () => field !== null,
    typing: () => field !== null && document.activeElement === field.box,
    focus: () => field?.box.focus({ preventScroll: true }),
    open(group) {
      const box = make('textarea', { 'aria-label': 'New task', placeholder: 'What needs to be done?', maxlength: '200', rows: '2' });
      const form = make('form', { class: 'bd-new' }, box, make('div', {}, press('bd-btn', 'noadd', {}, 'Cancel'), make('button', { type: 'submit', class: 'bd-btn pri' }, 'Create')));
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        submit();
      });
      box.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
        event.preventDefault();
        submit();
      });
      box.value = kept;
      kept = '';
      field = { group, form, box };
    },
    /** What stands typed in the field. */
    words: () => field?.box.value ?? '',
    /** `keep` holds the words for the next field. */
    close({ quiet = false, keep = false } = {}) {
      if (!keep) kept = '';
      if (field === null) return;
      if (keep) kept = field.box.value;
      const { group } = field;
      field = null;
      if (!quiet) closed(group);
    },
    /** Where a task made on this visit stands among them, the newest first; -1 for any other. */
    fresh: (id) => recent.findIndex((card) => isIt(id, card.id)),
    /** A task made in the sheet, which stands with those written here. */
    note: (id) => recent.unshift({ id }),
    /** A new visit of the board begins. */
    visit: () => (recent = []),
    /** The tasks made here for a team that its last read did not have. */
    cards: () => cardsOf(team()?.id),
    /** Follows a read of this team's board, which has the tasks from now on. */
    read: (at, tasks) => made.set(at, cardsOf(at).filter((card) => !tasks.some((task) => isIt(task.id, card.id)))),
    again(id) {
      const card = unsent(id);
      if (card !== undefined) void send(team().id, card);
    },
    discard(id) {
      const card = unsent(id);
      if (card === undefined) return;
      drop(team().id, card);
      changed();
    },
  };
}
