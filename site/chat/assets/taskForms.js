// The two forms of the tasks: the title and text of one, and a new one. What was typed is kept while the app is open, so
// that a sheet closed by mistake loses nothing. Nothing of it is stored or logged.

import { make, sheetFrame } from './formSheet.js?v=8fea11bd0aad';
import { outcomeOf } from './taskChanges.js?v=2b31ef85e3ea';
import { LIMIT_LINE } from './taskParts.js?v=20a86a68d860';
import { chipNode } from './taskSurface.js?v=4d41027d16b9';

const TITLE_MAX = 200;
const TEXT_MAX = 10_000;
const CREATE_LINES = { down: 'Linear did not answer', unsure: 'Couldn’t confirm the task', day_limit: 'Daily limit reached', refused: 'Not allowed', limited: LIMIT_LINE };
const SAVE_LINES = { failed: 'Couldn’t save the task', unsure: 'Couldn’t confirm the change', changed: 'Changed in Linear meanwhile', long: 'This text is too long to change here', limited: LIMIT_LINE };
const MADE_BEFORE = 'Already created';

const nameBox = (field) => make('label', { class: 'sk-box sk-name' }, field);
const titleField = () => make('input', { type: 'text', 'aria-label': 'Title', placeholder: 'Title', maxlength: String(TITLE_MAX), autocomplete: 'off', enterkeyhint: 'done' });
const busy = (button, on) => {
  button.disabled = on;
  if (on) button.setAttribute('aria-busy', 'true');
  else button.removeAttribute('aria-busy');
};

/**
 * `api.routine` posts the calls and `engine` changes tasks. `saved(id)` follows a saved title or text,
 * `created(id, row)` a new task and `missed()` one that turns out to exist already. `surface` holds the choices a chip
 * opens, and `me()` is the person's own name.
 */
export function taskForms({ root, reduced, webApp, api, uuid, engine, surface, toast, say, moved, saved, created, missed, me }) {
  /** What is open: its `frame`, what takes it out of reach (`under`) and what `back()` focuses. */
  let open = null;
  /** Titles and texts typed and not saved, by task, each with the `base` they were typed over. */
  const drafts = new Map();
  /** The new task being written; kept until it is made. */
  let draft = null;
  let lastTeam = null;

  const close = ({ exit, refocus = true } = {}) => {
    if (open === null) return;
    const was = open;
    open = null;
    was.dropped?.();
    was.frame.leave(exit);
    was.under.inert = false;
    moved();
    if (refocus) was.back();
  };

  /** A sheet with a form in it, a dialog on a wide window. */
  const sheet = (title, form, under, back) => {
    close({ refocus: false });
    const frame = sheetFrame({ root, title, content: form, reduced, webApp, cls: 'choice ta-dialog', close: (exit) => close({ exit }) });
    under.inert = true;
    open = { frame, under, back };
    moved();
    frame.sheet.focus({ preventScroll: true });
    return open;
  };

  /** `note` is a line the form opens with. */
  const edit = ({ id, title, under, back, note = '' }) => {
    const name = titleField();
    const text = make('textarea', { 'aria-label': 'Text', placeholder: 'Text', maxlength: String(TEXT_MAX), rows: '5' });
    const line = make('p', { class: 'sk-line', role: 'status' });
    const theirs = make('button', { type: 'button', class: 'mb sec' }, 'Load theirs');
    const again = make('button', { type: 'button', class: 'mb sec' }, 'Try again');
    const save = make('button', { type: 'submit', class: 'sk-save' }, 'Save');
    const form = make(
      'form',
      { class: 'ta-form ta-editform', novalidate: '' },
      nameBox(name),
      make('label', { class: 'sk-box sk-what' }, text),
      line,
      make('div', { class: 'ta-actions' }, theirs, again, save),
    );
    const mine = sheet('Edit', form, under, back);

    let base = drafts.get(id)?.base ?? null;
    let version = null;
    /** The text is too long to be changed here: only the title goes. */
    let long = false;
    let saving = false;
    const here = () => open === mine;
    const typed = () => ({ title: name.value, text: text.value });
    const differs = (a, b) => a.title !== b.title || a.text !== b.text;
    const tell = (words) => (line.textContent = words);
    const paint = () => {
      const loaded = version !== null;
      name.disabled = !loaded && base === null;
      text.disabled = long || (!loaded && base === null);
      busy(save, saving);
      if (!saving) save.disabled = !loaded || name.value.trim() === '';
    };
    const keep = () => {
      if (base === null) return;
      if (differs(typed(), base)) drafts.set(id, { ...typed(), base });
      else drafts.delete(id);
    };
    const offerTheirs = (on) => {
      theirs.hidden = !on;
      save.textContent = on ? 'Save mine' : 'Save';
      tell(on ? SAVE_LINES.changed : '');
    };

    /** Reads the task as it is now; true when somebody changed the title or text since `base`. */
    const read = async () => {
      const reply = await api.routine('task', { id });
      if (!here()) return null;
      const task = reply.status === 200 && reply.body?.state === 'ok' ? reply.body.task : null;
      again.hidden = task !== null;
      if (task === null) {
        tell(reply.status === 429 ? LIMIT_LINE : 'Linear did not answer');
        return null;
      }
      const fresh = { title: task.title, text: task.text ?? '' };
      const moved = base !== null && differs(base, fresh);
      // A field the person left alone follows what stands there now.
      for (const [key, field] of [['title', name], ['text', text]]) if (base === null || field.value === base[key]) field.value = fresh[key];
      base = fresh;
      version = task.version;
      keep();
      return moved;
    };

    const load = async () => {
      tell('');
      paint();
      const changed = await read();
      if (changed === null) return paint();
      offerTheirs(changed && differs(typed(), base));
      if (theirs.hidden) tell(note);
      paint();
    };

    const submit = async () => {
      if (saving || version === null || name.value.trim() === '') return;
      if (!differs(typed(), base)) {
        drafts.delete(id);
        return close();
      }
      saving = true;
      offerTheirs(false);
      paint();
      const outcome = await engine.text(id, { ...typed(), version });
      // What stands there now is read, so that theirs can be loaded.
      if (outcome === 'changed' && here()) await read();
      saving = false;
      if (outcome === 'ok') {
        drafts.delete(id);
        toast.unsay(Object.values(SAVE_LINES));
        say('Saved');
        if (here()) close();
        saved(id);
        return;
      }
      if (!here()) return void toast.tell(SAVE_LINES[outcome] ?? SAVE_LINES.failed);
      if (outcome === 'changed') offerTheirs(true);
      else if (outcome === 'long') {
        long = true;
        text.value = base.text;
        keep();
        tell(SAVE_LINES.long);
      } else tell(SAVE_LINES[outcome]);
      paint();
    };

    const typedSince = () => {
      keep();
      paint();
    };
    name.value = drafts.get(id)?.title ?? title;
    text.value = drafts.get(id)?.text ?? '';
    theirs.hidden = true;
    again.hidden = true;
    name.addEventListener('input', typedSince);
    text.addEventListener('input', typedSince);
    theirs.addEventListener('click', () => {
      name.value = base.title;
      text.value = base.text;
      drafts.delete(id);
      offerTheirs(false);
      paint();
    });
    again.addEventListener('click', () => void load());
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void submit();
    });
    void load();
  };

  const create = ({ teams, under, back }) => {
    if (draft === null) draft = { id: uuid(), title: '', team: null, state: null, priority: 0, assignee: null, due: null, labels: [] };
    const mineDraft = draft;
    const team = () => teams.find((one) => one.id === mineDraft.team) ?? teams.find((one) => one.id === lastTeam) ?? teams[0];
    const workspaces = new Set(teams.map((one) => one.workspace));
    const labelled = teams.map((one) => ({ ...one, label: workspaces.size > 1 ? `${one.name} · ${one.workspace}` : one.name }));
    mineDraft.team = team().id;
    /** What may be chosen in each team, read while the form is open. */
    const read = new Map();

    const name = titleField();
    name.value = mineDraft.title;
    const chips = make('div', { class: 'ta-chips' });
    const line = make('p', { class: 'sk-line', role: 'status' });
    const save = make('button', { type: 'submit', class: 'sk-save' }, 'Create task');
    const form = make('form', { class: 'ta-form', novalidate: '' }, nameBox(name), chips, line, make('div', { class: 'ta-actions' }, save));
    const mine = sheet('New task', form, under, back);
    const here = () => open === mine;
    let saving = false;

    const choicesOf = () => read.get(mineDraft.team)?.data ?? null;
    const subject = {
      title: () => 'New task',
      choices: () => ({ teams: labelled, ...choicesOf() }),
      extras: () => [],
      late: () => false,
      load: () => {
        const at = mineDraft.team;
        read.set(at, { data: null });
        void api.routine('task_choices', { team: at }).then((reply) => {
          const ok = reply.status === 200 && reply.body?.state === 'ok';
          read.set(at, { data: ok ? reply.body : { failed: true, limited: reply.status === 429 } });
          if (!here()) return;
          paint();
          surface.redraw();
        });
      },
      value: (kind) => {
        const choices = choicesOf();
        const present = choices?.present;
        if (kind === 'team') return labelled.find((one) => one.id === mineDraft.team) ?? null;
        if (kind === 'priority') return mineDraft.priority;
        if (kind === 'due') return mineDraft.due;
        if (kind === 'labels') return mineDraft.labels;
        if (kind === 'state') return mineDraft.state ?? choices?.states?.find((one) => one.id === present.stateId) ?? { key: 'todo', name: 'To do' };
        if (mineDraft.assignee !== null) return mineDraft.assignee;
        if (present === undefined) return { name: me(), me: true };
        const own = choices.members.find((one) => one.id === present.assigneeId);
        return own === undefined ? null : { ...own, me: true };
      },
      pick: (kind, value) => {
        const choices = choicesOf();
        if (kind === 'team') {
          if (value === mineDraft.team) return;
          Object.assign(mineDraft, { team: value, state: null, assignee: null, labels: [] });
          if (!read.has(value)) subject.load();
        } else if (kind === 'state') mineDraft.state = choices.states.find((one) => one.id === value);
        else if (kind === 'assignee') mineDraft.assignee = { ...choices.members.find((one) => one.id === value), me: value === choices.present.assigneeId };
        else mineDraft[kind] = value;
        paint();
      },
    };

    const paint = () => {
      const held = chips.contains(document.activeElement) ? document.activeElement.dataset.kind : null;
      chips.replaceChildren(...['team', 'state', 'priority', 'assignee', 'due', 'labels'].map((kind) => chipNode(kind, subject)));
      if (held !== null) chips.querySelector(`[data-kind="${held}"]`)?.focus({ preventScroll: true });
      busy(save, saving);
      if (!saving) save.disabled = name.value.trim() === '';
    };

    /** An earlier send, whose answer was lost, made this task with another title or team: what was typed goes into its edit form. */
    const openEarlier = async (id, title) => {
      missed();
      const reply = await api.routine('task', { id });
      saving = false;
      const task = reply.status === 200 && reply.body?.state === 'ok' ? reply.body.task : null;
      // Refused: somebody else's by now, so there is nothing here to edit.
      if (task === null && reply.status !== 403) {
        if (!here()) return void toast.tell(MADE_BEFORE);
        line.textContent = reply.status === 429 ? LIMIT_LINE : CREATE_LINES.down;
        return paint();
      }
      if (draft === mineDraft) draft = null;
      toast.unsay(Object.values(CREATE_LINES));
      if (task !== null) {
        const theirs = { title: task.title, text: task.text ?? '' };
        drafts.set(id, { title, text: theirs.text, base: theirs });
        if (here()) return edit({ id, title, under, back, note: MADE_BEFORE });
      }
      if (here()) close();
      toast.tell(MADE_BEFORE);
    };

    const submit = async () => {
      if (saving || name.value.trim() === '') return;
      saving = true;
      line.textContent = '';
      paint();
      const { id, state, priority, assignee, due, labels } = mineDraft;
      const sent = name.value.trim();
      const reply = await api.routine('task_create', {
        id,
        team: mineDraft.team,
        title: sent,
        priority,
        due,
        ...(state === null ? {} : { stateId: state.id }),
        ...(assignee === null ? {} : { assignee: assignee.id }),
        ...(labels.length === 0 ? {} : { labels: labels.map((label) => label.id) }),
      });
      const answer = reply.status === 200 ? reply.body?.state : null;
      if (answer === 'exists') return openEarlier(reply.body.id, sent);
      saving = false;
      if (answer === 'ok') {
        const made = { title: name.value.trim(), team: team().name, workspace: team().workspace, state: subject.value('state'), priority, due, assignee: subject.value('assignee') };
        lastTeam = mineDraft.team;
        if (draft === mineDraft) draft = null;
        toast.unsay(Object.values(CREATE_LINES));
        say('Task created');
        if (here()) close({ refocus: false });
        created(reply.body.id, made);
        return;
      }
      const outcome = answer === 'day_limit' ? 'day_limit' : reply.status === 403 ? 'refused' : reply.status === 429 ? 'limited' : outcomeOf(reply) === 'failed' ? 'down' : 'unsure';
      if (!here()) return void toast.tell(CREATE_LINES[outcome]);
      line.textContent = CREATE_LINES[outcome];
      paint();
    };

    name.addEventListener('input', () => {
      mineDraft.title = name.value;
      line.textContent = '';
      paint();
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void submit();
    });
    chips.addEventListener('click', (event) => {
      const pressed = event.target.closest('.ta-chip');
      if (pressed === null) return;
      const { kind } = pressed.dataset;
      surface.open({ subject, kind, anchor: pressed, under: mine.frame.layer, back: () => chips.querySelector(`[data-kind="${kind}"]`)?.focus({ preventScroll: true }) });
    });
    mine.dropped = () => surface.close({ back: false });
    paint();
    subject.load();
  };

  return {
    edit,
    create,
    close,
    isOpen: () => open !== null,
    stops: () => open?.frame.stops() ?? null,
  };
}
