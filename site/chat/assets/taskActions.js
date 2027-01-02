// What the list and the page of a task share about changing one: what it shows and may be changed to (the call
// `task_choices`), what a pick does, the line for what did not go through and the note with Undo.

import { dayOf } from './feedbackShared.js?v=0a261d5f106a';
import { openLink } from './links.js?v=639101a03f4e';
import { taskChanges } from './taskChanges.js?v=81e4f63a4a30';
import { GONE_LINE, isClosed, LIMIT_LINE, mergedTask, STATUS_NAMES, stateName, today } from './taskParts.js?v=321a80cb7f9b';

/** How long the note after a task left the list stays; a pointer or the focus on it holds it longer. */
const UNDO_NOTE_MS = 10_000;
/** How long the server holds the undo, and the same a little short of it for the time the answer took. */
const SERVER_MS = 60_000;
const UNDO_HELD_MS = SERVER_MS - 5000;
const MOVE_LINES = { failed: 'Couldn’t move the task', unsure: 'Couldn’t confirm the move', limited: LIMIT_LINE };
const CHANGE_LINES = { failed: 'Couldn’t change the task', unsure: 'Couldn’t confirm the change', limited: LIMIT_LINE };
const UNDO_LINES = { failed: 'Couldn’t undo', unsure: 'Couldn’t confirm the undo', limited: LIMIT_LINE };
const PRIORITY_DONE = { 0: 'No priority', 1: 'Urgent now', 2: 'High now', 3: 'Medium now', 4: 'Low now' };
const DELETE_LINES = { failed: 'Couldn’t delete the task', unsure: 'Couldn’t confirm the delete', limited: LIMIT_LINE, day_limit: 'That was the 10th today. More tomorrow.', gone: 'Somebody already deleted it.' };
const LINES = [MOVE_LINES, CHANGE_LINES, UNDO_LINES, DELETE_LINES].flatMap(Object.values);
/** A part of a task for several people that did not go, or did not come back, named by its person. */
const partsLine = (verb, names) => `Couldn’t ${verb} the part of ${names.join(', ')}`;

/**
 * `changed()` follows every change of what lies over the data, `reread(id)` asks for the list and the data of a task
 * anew, where the page cannot tell what Linear holds, and `leaving(id)` runs as a task is given away or canceled. `ask(task)` is Ask Rais, `edit(id, title)` opens the form of
 * the title and text, `remove(id, title)` asks before a delete, and `redraw()` follows the choices that arrive.
 * `deleted(id)` follows a task that Linear no longer has, and `askAgain(id, asked)` asks once more with what was picked,
 * false where the person has moved on. `returned(id, keyboard)` puts the focus on the row of a task that is back, and `instead(id)`
 * gives the row that stands where that one did.
 */
export function taskActions({ api, uuid, webApp, toast, say, ask, me, gone = () => false, changed, reread, leaving, edit, remove, deleted, askAgain, redraw, returned, instead }) {
  const engine = taskChanges({ api, changed, told });
  /** The choices last read of each task, the number of the last read, and whether it is under way or was `limited`. */
  const read = new Map();
  /** What became of a delete. The row is back already where it did not happen. */
  function toldDelete(id, value, outcome, body) {
    // Of a delete that an earlier press made already, the server names what is `left` of its minute.
    const until = value.at + UNDO_HELD_MS - (SERVER_MS - (body?.left ?? SERVER_MS));
    const token = Date.now() < until ? body?.undo : undefined;
    if (outcome === 'ok') {
      toast.unsay(LINES);
      say('Deleted');
      deleted(id);
      // Its sub-tasks may be rows of the list too.
      if (value.subTasks > 0) reread();
      if (typeof token === 'string') offer([{ id, kind: 'deleted', token, until }], 'Deleted', { keyboard: value.keyboard });
      return;
    }
    if (outcome === 'parts') {
      // The main task is gone all the same.
      deleted(id);
      const line = partsLine('delete', body.failed);
      if (typeof token === 'string') offer([{ id, kind: 'deleted', token, until }], line, { failed: true, keyboard: value.keyboard });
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
    toast.tell(body?.line ?? DELETE_LINES[outcome] ?? DELETE_LINES.failed);
    if (outcome === 'gone') deleted(id);
    if (outcome === 'gone' || outcome === 'unsure') reread(id);
  }

  /** The words of the note with Undo: what was changed, as it is now. */
  const doneWords = (kind, value, before) => {
    if (kind === 'state') return value.key === 'canceled' ? 'Task canceled' : `Moved to ${stateName(value.name)}`;
    if (kind === 'assignee') return value === null ? 'Nobody has it' : value.id === value.mine ? 'Assigned to you' : `Given to ${value.name}`;
    if (kind === 'priority') return PRIORITY_DONE[value];
    if (kind === 'due') return value === null ? 'No deadline' : `Due ${dayOf(value)}`;
    if (kind === 'labels') {
      const had = new Set((before ?? []).map((label) => label.id));
      const added = value.filter((label) => !had.has(label.id));
      const removed = (before ?? []).filter((label) => !value.some((one) => one.id === label.id));
      if (added.length === 1 && removed.length === 0) return `${added[0].name} added`;
      if (removed.length === 1 && added.length === 0) return `${removed[0].name} taken off`;
      return 'Labels changed';
    }
    return value.titled === false ? 'Text changed' : 'Title changed';
  };

  /**
   * Several tasks changed by one press, which travel through the engine as one: what became of each, for the one note.
   * `lost` says that one of those chosen was not there any more, which is said after the note.
   */
  const batchOf = (ids, lost = false) => ({ key: uuid(), left: new Set(ids), lost, done: 0, refused: [], held: [], words: '' });

  /** What Linear holds is not known after this. */
  const unsureOf = (id) => {
    reread(id);
    // The labels of a row are known from its choices only.
    if (read.has(id)) load(id);
  };

  /** One task of a batch has its answer. With the last one the note says how many went and how many did not. */
  function toldBatch(batch, id, kind, value, outcome, body, before) {
    if (outcome === 'ok') {
      batch.done += 1;
      batch.words = doneWords(kind, value, before);
      if (typeof body?.undo === 'string') batch.held.push({ id, kind, token: body.undo, until: Date.now() + UNDO_HELD_MS });
    } else if (outcome !== 'same') batch.refused.push(outcome);
    batch.left.delete(id);
    if (outcome === 'unsure') unsureOf(id);
    if (batch.left.size > 0) return undefined;
    const { done, refused, held, words, key } = batch;
    if (done === 0) {
      if (refused.length === 0) return undefined;
      const alike = refused.every((each) => each === refused[0]) ? refused[0] : 'failed';
      return toast.tell(alike === 'limited' ? LIMIT_LINE : `${alike === 'unsure' ? 'Couldn’t confirm' : kind === 'state' ? 'Couldn’t move' : 'Couldn’t change'} ${refused.length} ${refused.length === 1 ? 'task' : 'tasks'}`);
    }
    toast.unsay(LINES);
    const unsure = refused.filter((each) => each === 'unsure').length;
    const line = [
      words,
      ...(done + refused.length > 1 ? [`${done} ${done === 1 ? 'task' : 'tasks'}`] : []),
      ...(refused.length > unsure ? [`${refused.length - unsure} refused`] : []),
      ...(unsure > 0 ? [`${unsure} not confirmed`] : []),
    ].join(', ');
    if (held.length === 0) return toast.tell(line, { done: refused.length === 0 });
    return offer(held, line, { failed: refused.length > 0, key });
  }

  function told(id, kind, value, outcome, body, before, batch) {
    if (batch !== undefined) {
      toldBatch(batch, id, kind, value, outcome, body, before);
      if (batch.lost && batch.left.size === 0) toast.tell(GONE_LINE);
      return undefined;
    }
    if (kind === 'deleted') return toldDelete(id, value, outcome, body);
    if (kind === 'text') {
      if (outcome === 'unsure') reread(id);
      if (outcome === 'ok' && typeof body?.undo === 'string') offer([{ id, kind: 'title', token: body.undo, until: Date.now() + UNDO_HELD_MS }], doneWords(kind, value));
      return;
    }
    if (outcome !== 'ok') {
      const lines = kind === 'state' ? MOVE_LINES : CHANGE_LINES;
      toast.tell(lines[outcome] ?? lines.failed);
      if (outcome === 'unsure') unsureOf(id);
      return;
    }
    toast.unsay(LINES);
    say(kind === 'state' ? 'Moved' : 'Saved');
    if (typeof body?.undo !== 'string') return;
    offer([{ id, kind, token: body.undo, until: Date.now() + UNDO_HELD_MS }], doneWords(kind, value, before), { keyboard: value?.keyboard });
  }

  /**
   * The note with Undo for what is `held`, one change or those of a batch. `failed` offers it again after an undo that did not go through, with the line that says so;
   * `keyboard` says that the choice was made with it, and puts the focus on Undo.
   */
  const offer = (held, words, { failed = false, keyboard = false, key = `${held[0].id}:${held[0].kind}` } = {}) => {
    const [{ id }] = held;
    const until = Math.min(...held.map((one) => one.until));
    toast.offer(
      {
        words,
        ms: Math.min(UNDO_NOTE_MS, until - Date.now()),
        until,
        // A line about something that failed, or a newer note with Undo, takes its place only for a while.
        yields: true,
        key,
        ...(failed ? { alert: true } : {}),
        after: () => instead(id),
        undo: async (keyboard) => {
          // The row is back before the answer, and the keyboard goes with it.
          const answers = held.map((one) => engine.undo(one.id, one.token, one.kind));
          returned(id, keyboard);
          const results = await Promise.all(answers);
          // Of several, the first that did not come back stands for them.
          const result = results.find((one) => one.outcome !== 'ok') ?? results.find((one) => !one.shown) ?? results[0];
          // Refused also where another window took it back already: a task that can be read is there.
          if (held.length === 1 && result.outcome === 'failed' && !result.held) {
            const there = await api.routine('task', { id });
            if (there.status === 200 && there.body?.state === 'ok') {
              say('Restored');
              await reread();
              returned(id, keyboard);
              return;
            }
          }
          const again = held.filter((_one, at) => results[at].held);
          const line = result.outcome === 'parts' ? partsLine('restore', result.failed) : (UNDO_LINES[result.outcome] ?? UNDO_LINES.failed);
          if (result.outcome === 'ok') say('Restored');
          else if (again.length > 0 && Date.now() < until) offer(again, line, { failed: true, keyboard, key });
          else toast.tell(line);
          // A read since the change may have taken the task off the page, so only a new one shows it again. At the limit
          // a read would be refused too.
          if ((!result.shown || held.some((one) => gone(one.id))) && result.outcome !== 'limited') reread();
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

  /** How many sub-tasks go with a delete: null while that is read, `{ limited }` when it could not be, `{ gone }` for no task, `{ refusal }` with the sentence of the server when it is not deleted here. */
  const subTasks = (id) => {
    const entry = read.get(id);
    if (entry?.data?.gone) return { gone: true };
    if (typeof entry?.data?.refusal === 'string') return { refusal: entry.data.refusal };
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
      if (kind === 'labels') return task.labels === undefined || (task.labelsCut === true && known?.present.labels !== undefined) ? (engine.overrides(id, read.get(id)?.mark).labels ?? known?.present.labels ?? null) : merged().labels;
      if (over[kind] !== undefined) return over[kind];
      if (kind === 'assignee') {
        // A task of a colleague, or of nobody, comes from a board and says so.
        if (task.mine === false) return task.assignee === null || task.assignee === undefined ? null : { id: task.assigneeId ?? known?.present.assigneeId ?? null, name: task.assignee, me: false };
        return { id: task.assigneeId ?? known?.present.assigneeId ?? null, name: me(), me: true };
      }
      const stateId = task.stateId ?? known?.present.stateId;
      // A board names every column, also one a task is not moved to, such as Triage.
      const state = [...(known?.states ?? task.states ?? []), ...(task.columns ?? [])].find((one) => one.id === stateId);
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
      pick: (kind, picked, keyboard, batch) => {
        if (gone(id)) return void toast.tell(GONE_LINE);
        if (kind === 'remind') return void remind(id, picked);
        const known = ready();
        const mine = data().meId;
        const from = value(kind);
        const isMe = (who) => who === (mine ?? known.present.assigneeId);
        const next =
          kind === 'state'
            ? // The page of a task knows its states before the choices are read. Several tasks are given the status itself.
              (typeof picked === 'object' ? picked : (known?.states ?? data().states).find((one) => one.id === picked))
            : kind === 'assignee'
              ? { ...known.members.find((one) => one.id === picked), ...(isMe(picked) ? { me: true, name: me() } : { me: false }), ...(mine === undefined ? {} : { mine }) }
              : picked;
        if ((kind === 'state' && next.key === 'canceled') || (kind === 'assignee' && !next.me)) leaving(id, kind);
        // These two can be taken back, from a note that the keyboard is led to.
        engine.pick(id, kind, keyboard && (kind === 'state' || kind === 'assignee') ? { ...next, keyboard: true } : next, from, batch);
      },
      /** A main task of several people that the person asked for: nothing of it is changed here. */
      readOnly: () => data().readOnly === true,
      extras: () => {
        const { url, mayDelete, readOnly } = data();
        // Not offered again while one is on its way.
        const removable = mayDelete === true && !('deleted' in engine.overrides(id, data().mark));
        const there = (run) => () => (gone(id) ? toast.tell(GONE_LINE) : run());
        const deleting = removable ? [{ icon: 'trash', name: 'Delete', returns: false, danger: true, run: there(() => remove(id, merged().title)) }] : [];
        if (readOnly === true) return deleting;
        return [
          { icon: 'edit', name: 'Edit', returns: false, run: there(() => edit(id)) },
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

  return { engine, subject, load, subTasks, parts, batchOf };
}
