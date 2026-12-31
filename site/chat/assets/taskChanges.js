// The changes made to tasks from the app, before and after Linear has them. A change shows at once; one request is under
// way for a task at a time, the last choice wins, a refused one is taken back, and what was given away, canceled or
// deleted can be taken back for a while. It draws nothing: the pages ask what lies over the data they read, and are told
// what happened.

/**
 * What became of a write: `ok`, `failed` when nothing was changed, `limited` when the server's limit refused it,
 * `unsure` when it may have been written, or `changed` and `long` as the server says of a text. A delete may also find the
 * task `gone`, another number of `subtasks` under it, or the `day_limit` reached. A task of several people may leave
 * `parts` behind, which the same press asks for again.
 */
export const outcomeOf = ({ status, body }) => {
  if (status === 200) return ({ ok: 'ok', down: 'failed', changed: 'changed', long: 'long', gone: 'gone', subtasks: 'subtasks', limit: 'day_limit', parts: 'parts', hidden: 'failed' })[body?.state] ?? 'unsure';
  if (status === 429) return 'limited';
  return status >= 400 && status < 500 ? 'failed' : 'unsure';
};

const ids = (labels) => (labels ?? []).map((label) => label.id).sort().join();

/** Whether a choice is what the task has already. */
function same(kind, a, b) {
  if (a === undefined || b === undefined) return false;
  if (kind === 'labels') return ids(a) === ids(b);
  // A task nobody has is assigned to null.
  if (kind === 'state' || kind === 'assignee') return a?.id === b?.id;
  return a === b;
}

/** What the call carries for a choice; labels go as what was added and removed since the last one the server took. */
function bodyOf(kind, value, base) {
  if (kind === 'state') return { stateId: value.id };
  if (kind === 'priority') return { priority: value };
  if (kind === 'due') return { due: value };
  if (kind === 'assignee') return { assignee: value?.id ?? null };
  if (kind === 'text') return { title: value.title, text: value.text, version: value.version };
  if (kind === 'deleted') return { subTasks: value.subTasks };
  const had = new Set((base ?? []).map((label) => label.id));
  const has = new Set(value.map((label) => label.id));
  return { labels: { added: [...has].filter((id) => !had.has(id)), removed: [...had].filter((id) => !has.has(id)) } };
}

/** Takes a task that somebody else has now, or that was canceled or deleted, off the person's list. */
const takesAway = (values) => values.deleted !== undefined || values.state?.key === 'canceled' || values.assignee?.me === false;

/**
 * `api.routine` posts the calls. `changed()` follows every change of what lies over the data; `told(id, kind, value,
 * outcome, body, before, batch)` follows every answer. A change of a `batch`, several tasks changed by one press, carries
 * it from the pick to here, and is told also when it never went out: `same` where there was nothing to send, `failed`
 * where it was given up.
 */
export function taskChanges({ api, changed, told }) {
  /** Counts reads and answers, so that data read before a change was confirmed still shows it. */
  let clock = 0;
  const records = new Map();
  const recordOf = (id) => {
    let record = records.get(id);
    if (record === undefined) records.set(id, (record = { want: new Map(), base: {}, done: new Map(), busy: false, flight: null, back: null }));
    return record;
  };

  /** Gives up a change that waits; its batch hears of it. */
  const giveUp = (id, record, change, outcome) => {
    if (record.want.get(change.kind) === change) record.want.delete(change.kind);
    if (change.batch !== undefined) told(id, change.kind, change.value, outcome, undefined, undefined, change.batch);
  };

  const pump = async (id, record) => {
    if (record.busy) return;
    record.busy = true;
    while (record.want.size > 0) {
      const change = record.want.values().next().value;
      const { kind, value, batch } = change;
      if (same(kind, value, record.base[kind])) {
        giveUp(id, record, change, 'same');
        changed();
        continue;
      }
      record.flight = change;
      const reply = await api.routine(kind === 'deleted' ? 'task_delete' : 'task_change', { id, ...bodyOf(kind, value, record.base[kind]) });
      record.flight = null;
      const outcome = outcomeOf(reply);
      const before = record.base[kind];
      // A task somebody else deleted is as gone as one deleted here.
      if (outcome === 'ok' || outcome === 'gone') {
        const former = record.base[kind];
        record.base[kind] = value;
        clock += 1;
        record.done.set(kind === 'text' ? 'title' : kind, { value: kind === 'text' ? value.title : value, at: clock, former, undo: reply.body?.undo });
        if (record.want.get(kind) === change) record.want.delete(kind);
      } else {
        // It may have happened, so nothing is taken for what the task has.
        if (outcome === 'unsure') record.base[kind] = undefined;
        // A newer choice still goes out. Not one of labels after `unsure`: they go as what was added and removed, which
        // nothing can be counted from now.
        const waits = record.want.get(kind);
        if (waits === change) record.want.delete(kind);
        else if (waits !== undefined && outcome === 'unsure' && kind === 'labels') giveUp(id, record, waits, 'failed');
      }
      changed();
      told(id, kind, value, outcome, reply.body, before, batch);
      if (kind === 'text') value.settle(outcome);
    }
    record.busy = false;
  };

  /** What lies over data read at `since`: what was confirmed after that, and what is wanted. */
  const overrides = (id, since = 0) => {
    const record = records.get(id);
    const values = {};
    if (record === undefined) return values;
    for (const [kind, done] of record.done) if (done.at > since) values[kind] = done.value;
    for (const [kind, { value }] of record.want) if (kind !== 'text') values[kind] = value;
    return values;
  };

  return {
    /** The mark of a read that starts now. */
    mark: () => {
      clock += 1;
      return clock;
    },
    overrides,
    hidden: (id, since) => takesAway(overrides(id, since)),
    /** Whether the row is held in the list although the data read at `since` may lack it. */
    kept: (id, since) => (records.get(id)?.back?.at ?? 0) > since,
    /** A choice for a task that shows `from` now, alone or as one of a `batch`. */
    pick(id, kind, value, from, batch) {
      const record = recordOf(id);
      const waits = record.want.get(kind);
      if (waits === undefined) record.base[kind] = from;
      else if (waits !== record.flight) giveUp(id, record, waits, 'same');
      const change = { kind, value, batch };
      record.want.set(kind, change);
      // Chosen back before anything was sent.
      if (record.flight?.kind !== kind && same(kind, value, record.base[kind])) giveUp(id, record, change, 'same');
      changed();
      void pump(id, record);
    },
    /** Title and text, which wait their turn like every change; resolves to what became of them. */
    text(id, value) {
      const record = recordOf(id);
      return new Promise((settle) => {
        record.base.text = undefined;
        record.want.set('text', { kind: 'text', value: { ...value, settle } });
        void pump(id, record);
      });
    },
    /** A row that is in the list although no read has it yet, as a new task. */
    show(id) {
      clock += 1;
      recordOf(id).back = { at: clock };
      changed();
    },
    /**
     * Takes back a task given away, canceled or deleted; the row is back at once. `shown` is false when the value it had
     * before is not known here, so only a new read can show it. `held` says that the server still holds the undo, so
     * that it can be asked again. Where a later change of this kind stands by now, or waits or is on its way, it stays
     * and nothing is asked.
     */
    async undo(id, token, kind) {
      const record = recordOf(id);
      const done = record.done.get(kind);
      // Title and text go as one change, `text`.
      const newer = record.want.has(kind === 'title' ? 'text' : kind);
      if (newer || (done?.undo !== undefined && done.undo !== token)) return { outcome: 'ok', held: false, shown: true };
      record.done.delete(kind);
      record.back = { at: Number.POSITIVE_INFINITY };
      changed();
      const reply = await api.routine('task_undo', { undo: token });
      const outcome = outcomeOf(reply);
      // Refused at the limit before it was looked at, or nothing was written. A deletion may be taken back twice, so
      // one that could not be confirmed is still held too.
      const held = reply.status === 429 || (reply.status === 200 && reply.body?.state === 'down') || (kind === 'deleted' && (outcome === 'unsure' || outcome === 'parts'));
      clock += 1;
      if (outcome === 'ok') {
        record.back = { at: clock };
        record.base[kind] = undefined;
        // What it had before stands again, over a read that may be older than the change before this one.
        if (done?.former !== undefined) record.done.set(kind, { value: done.former, at: clock });
      } else {
        record.back = null;
        if (done !== undefined && outcome !== 'unsure') record.done.set(kind, { ...done, at: clock });
      }
      changed();
      return { outcome, held, shown: outcome === 'ok' && done?.former !== undefined, ...(outcome === 'parts' ? { failed: reply.body.failed } : {}) };
    },
  };
}
