// What the list and the page of a task share about changing one: what it shows and may be changed to (the call
// `task_choices`), what a pick does, the line for what did not go through and the note with Undo.

import { openLink } from './links.js?v=32f0c3e17614';
import { taskChanges } from './taskChanges.js?v=464574f6068e';
import { isClosed, LIMIT_LINE, mergedTask, STATUS_NAMES, today } from './taskParts.js?v=100ac097b8ad';

/** How long the note after a task left the list stays; a pointer or the focus on it holds it longer. */
const UNDO_NOTE_MS = 10_000;
/** How long the server holds the undo, a little short of its minute for the time the answer took. */
const UNDO_HELD_MS = 55_000;
const MOVE_LINES = { failed: 'Couldn’t move the task', unsure: 'Couldn’t confirm the move', limited: LIMIT_LINE };
const CHANGE_LINES = { failed: 'Couldn’t change the task', unsure: 'Couldn’t confirm the change', limited: LIMIT_LINE };
const UNDO_LINES = { failed: 'Couldn’t undo', unsure: 'Couldn’t confirm the undo', limited: LIMIT_LINE };
const DELETE_LINES = { failed: 'Couldn’t delete the task', unsure: 'Couldn’t confirm the delete', limited: LIMIT_LINE, day_limit: 'That was the 10th today. More tomorrow.', gone: 'Somebody already deleted it.' };
const LINES = [MOVE_LINES, CHANGE_LINES, UNDO_LINES, DELETE_LINES].flatMap(Object.values);
/** A part of a task for several people that did not go, or did not come back, named by its person. */
const partsLine = (verb, names) => `Couldn’t ${verb} the part of ${names.join(', ')}`;

/**
 * `changed()` follows every change of what lies over the data, `reread(id)` asks for the list and the data of a task
 * anew, where the page cannot tell what Linear holds, and `leaving(id)` runs as a task is given away or canceled. `ask(task)` is Ask Rais, `edit(id, title)` opens the form of
 * the title and text, `remove(id, title)` asks before a delete, and `redraw()` follows the choices that arrive.
 * `deleted(id)` follows a task that Linear no longer has, and `askAgain(id, asked)` asks once more with what was picked,
 * false where the person has moved on. `returned(id)` puts the focus on the row of a task that is back, and `instead(id)`
 * gives the row that stands where that one did.
 */
export function taskActions({ api, uuid, webApp, toast, say, ask, me, changed, reread, leaving, edit, remove, deleted, askAgain, redraw, returned, instead }) {
  const engine = taskChanges({ api, changed, told });
  /** The choices last read of each task, the number of the last read, and whether it is under way or was `limited`. */
  const read = new Map();
  /** When Delete was first pressed for a task whose answer could not be confirmed: the server's minute runs from then. */
  const unconfirmed = new Map();

  /** What became of a delete. The row is back already where it did not happen. */
  function toldDelete(id, value, outcome, body) {
    const earlier = unconfirmed.get(id);
    // Past that minute, the server holds only what it deletes now.
    const pressed = earlier !== undefined && value.at - earlier < UNDO_HELD_MS ? earlier : value.at;
    if (outcome === 'unsure') unconfirmed.set(id, pressed);
    // At the limit nothing was looked at.
    else if (outcome !== 'limited') unconfirmed.delete(id);
    if (outcome === 'ok') {
      toast.unsay(LINES);
      say('Deleted');
      deleted(id);
      // Its sub-tasks may be rows of the list too.
      if (value.subTasks > 0) reread();
      if (typeof body?.undo === 'string') offer({ id, kind: 'deleted', token: body.undo, until: pressed + UNDO_HELD_MS }, 'Deleted', { keyboard: value.keyboard });
      return;
    }
    if (outcome === 'parts') {
      // The main task is gone all the same.
      deleted(id);
      const line = partsLine('delete', body.failed);
      if (typeof body.undo === 'string') offer({ id, kind: 'deleted', token: body.undo, until: pressed + UNDO_HELD_MS }, line, { failed: true, keyboard: value.keyboard });
      else toast.tell(line);
      reread();
      return;
    }
    if (outcome === 'subtasks') {
      const known = read.get(id)?.data;
      if (known && !known.failed) known.subTasks = body.count;
      if (!askAgain(id, value)) toast.tell(DELETE_LINES.failed);
      return;
    }
    toast.tell(DELETE_LINES[outcome] ?? DELETE_LINES.failed);
    if (outcome === 'gone') deleted(id);
    if (outcome === 'gone' || outcome === 'unsure') reread(id);
  }

  function told(id, kind, value, outcome, body) {
    if (kind === 'deleted') return toldDelete(id, value, outcome, body);
    if (kind === 'text') {
      if (outcome === 'unsure') reread(id);
      return;
    }
    if (outcome !== 'ok') {
      const lines = kind === 'state' ? MOVE_LINES : CHANGE_LINES;
      toast.tell(lines[outcome] ?? lines.failed);
      if (outcome === 'unsure') {
        reread(id);
        // The labels of a row are known from its choices only.
        if (read.has(id)) load(id);
      }
      return;
    }
    toast.unsay(LINES);
    say(kind === 'state' ? 'Moved' : 'Saved');
    if (typeof body?.undo !== 'string') return;
    offer({ id, kind, token: body.undo, until: Date.now() + UNDO_HELD_MS }, kind === 'assignee' ? `Given to ${value.name}` : 'Task canceled', { keyboard: value.keyboard });
  }

  /**
   * The note with Undo. `failed` offers it again after an undo that did not go through, with the line that says so;
   * `keyboard` says that the choice was made with it, and puts the focus on Undo.
   */
  const offer = (held, words, { failed = false, keyboard = false } = {}) => {
    const { id, kind, token, until } = held;
    toast.offer(
      {
        words,
        ms: Math.min(UNDO_NOTE_MS, until - Date.now()),
        until,
        // A line about something that failed, or a newer note with Undo, takes its place only for a while.
        yields: true,
        key: `${id}:${kind}`,
        ...(failed ? { alert: true } : {}),
        after: () => instead(id),
        undo: async (keyboard) => {
          // The row is back before the answer, and the keyboard goes with it.
          const answer = engine.undo(id, token, kind);
          if (keyboard) returned(id);
          const result = await answer;
          // Refused also where another window took it back already: a task that can be read is there.
          if (result.outcome === 'failed' && !result.held) {
            const there = await api.routine('task', { id });
            if (there.status === 200 && there.body?.state === 'ok') {
              say('Restored');
              await reread();
              if (keyboard) returned(id);
              return;
            }
          }
          const line = result.outcome === 'parts' ? partsLine('restore', result.failed) : (UNDO_LINES[result.outcome] ?? UNDO_LINES.failed);
          if (result.outcome === 'ok') say('Restored');
          else if (result.held && Date.now() < until) offer(held, line, { failed: true, keyboard });
          else toast.tell(line);
          // At the limit a read would be refused too.
          if (!result.shown && result.outcome !== 'limited') reread();
        },
      },
      keyboard,
    );
  };

  /** Asks Rais to remind whoever a task of others is for, or takes that back. Nothing shows before the answer. */
  async function remind(id, picked) {
    const takingBack = picked === 'takeback';
    const reply = takingBack
      ? await api.routine('task_unremind', { id })
      : await api.routine('task_remind', { id, when: picked, key: uuid() });
    const { state, line } = reply.status === 200 ? (reply.body ?? {}) : {};
    if (state === 'ok') toast.tell(line, { done: true });
    else if (state === 'not') toast.tell(line);
    else if (reply.status === 429) toast.tell(LIMIT_LINE);
    else toast.tell(takingBack ? 'Couldn’t take the reminder back' : reply.status === 200 ? 'Couldn’t confirm the reminder' : 'Couldn’t set the reminder');
    reread(id);
  }

  /** Reads what may be chosen for a task; what was read before is shown meanwhile. */
  function load(id, { again = false } = {}) {
    const entry = read.get(id) ?? { turn: 0, data: null };
    read.set(id, entry);
    // Asked again from its button, a failed read stands until the answer.
    if (entry.data?.failed && !again) entry.data = null;
    entry.turn += 1;
    entry.reading = true;
    const { turn } = entry;
    const mark = engine.mark();
    return api.routine('task_choices', { id }).then((reply) => {
      if (turn !== entry.turn) return;
      Object.assign(entry, { reading: false, limited: reply.status === 429 });
      if (reply.status === 200 && reply.body?.state === 'ok') Object.assign(entry, { data: reply.body, mark });
      // Refused is an answer: the task is not this person's to change, and the list is read so that its row goes.
      else if (reply.status === 403) {
        entry.data = { failed: true, gone: true };
        reread(id);
      } else if (entry.data === null || entry.data.failed) entry.data = { failed: true, limited: entry.limited };
      redraw();
    });
  }

  /** How many sub-tasks go with a delete: null while that is read, `{ limited }` when it could not be, `{ gone }` for no task. */
  const subTasks = (id) => {
    const entry = read.get(id);
    if (entry?.data?.gone) return { gone: true };
    // The other choices may have come without it.
    if (typeof entry?.data?.subTasks === 'number') return entry.data.subTasks;
    return entry === undefined || (entry.reading && !entry.data?.failed) ? null : { limited: entry.limited };
  };

  /** Whose parts go with a delete of a task for several people, once read. */
  const parts = (id) => read.get(id)?.data?.parts;

  const copy = async (url) => {
    try {
      await navigator.clipboard.writeText(url);
      toast.tell('Link copied', { done: true });
    } catch {
      toast.tell('Couldn’t copy the link');
    }
  };

  /**
   * A task as the menu and the chips see it. `data()` is its row or its page as last read, with the `mark` of that
   * read; what was changed since lies over it.
   */
  const subject = (id, data) => {
    // The answer about a main task that is not the person's own says only what a delete takes: it holds no choices.
    const choices = () => {
      const data = read.get(id)?.data;
      return data?.failed || data?.present ? data : null;
    };
    const ready = () => (choices()?.failed ? null : choices());
    const merged = () => mergedTask(data(), engine.overrides(id, data().mark), today());
    const value = (kind) => {
      const task = data();
      if (kind === 'remind') return task.remindWaiting === true;
      const over = engine.overrides(id, task.mark);
      const known = ready();
      if (kind === 'due') return merged().due;
      if (kind === 'priority') return merged().priority ?? 0;
      // A row of the list has no labels: they are the ones of the choices, with what was changed since those were read.
      if (kind === 'labels') return task.labels === undefined ? (engine.overrides(id, read.get(id)?.mark).labels ?? known?.present.labels ?? null) : merged().labels;
      if (over[kind] !== undefined) return over[kind];
      if (kind === 'assignee') {
        const own = known?.members.find((one) => one.id === known.present.assigneeId);
        return { id: known?.present.assigneeId ?? null, name: task.assignee ?? own?.name ?? me(), me: true };
      }
      const stateId = task.stateId ?? known?.present.stateId;
      const state = (known?.states ?? task.states)?.find((one) => one.id === stateId);
      // A list read after the choices may know a newer status.
      return state !== undefined && (task.stateId !== undefined || state.key === task.status) ? state : { key: task.status, name: STATUS_NAMES[task.status] };
    };
    return {
      id,
      title: () => merged().title,
      value,
      choices,
      load: (options) => load(id, options),
      late: (due) => due !== null && due < today() && !isClosed(value('state').key),
      /** Whether the menu offers a reminder, and whether one of the person's own waits. */
      reminds: () => data().mayRemind === true || data().remindWaiting === true,
      mayRemind: () => data().mayRemind === true,
      pick: (kind, picked, keyboard) => {
        if (kind === 'remind') return void remind(id, picked);
        const known = ready();
        const from = value(kind);
        const next =
          kind === 'state'
            ? // The page of a task knows its states before the choices are read.
              (known?.states ?? data().states).find((one) => one.id === picked)
            : kind === 'assignee'
              ? { ...known.members.find((one) => one.id === picked), me: picked === known.present.assigneeId }
              : picked;
        if ((kind === 'state' && next.key === 'canceled') || (kind === 'assignee' && !next.me)) leaving(id);
        // These two can be taken back, from a note that the keyboard is led to.
        engine.pick(id, kind, keyboard && (kind === 'state' || kind === 'assignee') ? { ...next, keyboard: true } : next, from);
      },
      /** A main task of several people that the person asked for: nothing of it is changed here. */
      readOnly: () => data().readOnly === true,
      extras: () => {
        const { url, mayDelete, readOnly } = data();
        // Not offered again while one is on its way.
        const removable = mayDelete === true && !('deleted' in engine.overrides(id, data().mark));
        const deleting = removable ? [{ icon: 'trash', name: 'Delete', returns: false, danger: true, run: () => remove(id, merged().title) }] : [];
        if (readOnly === true) return deleting;
        return [
          { icon: 'edit', name: 'Edit', returns: false, run: () => edit(id) },
          ...(ask === undefined ? [] : [{ icon: 'chat', name: 'Ask Rais', returns: false, run: () => ask({ id, title: data().title, url }) }]),
          ...(url === undefined
            ? []
            : [
                { icon: 'link', name: 'Copy link', run: () => void copy(url) },
                { icon: 'external', name: 'Open in Linear', run: () => void openLink(webApp, url) },
              ]),
          ...deleting,
        ];
      },
    };
  };

  return { engine, subject, load, subTasks, parts };
}
