// The forms of the tasks: the title and text of one, a new one, and the question before one is deleted. What was typed is
// kept while the app is open, so that a sheet closed by mistake loses nothing. Nothing of it is stored or logged.

import { reloadButton, reloading } from './common.js?v=d2b1d9a14eb6';
import { make, sheetFrame } from './formSheet.js?v=7e57fb6cb4a6';
import { mount } from './markdown.js?v=f8b54a388319';
import { outcomeOf } from './taskChanges.js?v=81e4f63a4a30';
import { GONE_LINE, LIMIT_LINE } from './taskParts.js?v=5cd4b6c25f2c';
import { chipNode } from './taskSurface.js?v=1da8dd90ed82';

const TITLE_MAX = 200;
const TEXT_MAX = 10_000;
const CREATE_LINES = { down: 'Linear did not answer', unsure: 'Couldn’t confirm the task', refused: 'Not allowed', limited: LIMIT_LINE };
const SAVE_LINES = { failed: 'Couldn’t save the task', unsure: 'Couldn’t confirm the change', changed: 'Changed in Linear meanwhile', long: 'This text is too long to change here', limited: LIMIT_LINE };
const MADE_BEFORE = 'Already created';
const subTaskLine = (count) => (count === 0 ? '' : count === 1 ? 'Its sub-task goes too.' : `Its ${count} sub-tasks go too.`);
/** What goes with a task: the parts of one for several people by their people, then any other sub-task. */
const goesLine = (count, parts = []) =>
  parts.length === 0 ? subTaskLine(count) : [`${parts.length} ${parts.length === 1 ? 'part' : 'parts'}: ${parts.join(', ')}.`, subTaskLine(Math.max(0, count - parts.length))].filter(Boolean).join(' ');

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
  const sheet = (title, form, under, back, cls = '') => {
    close({ refocus: false });
    const frame = sheetFrame({ root, title, content: form, reduced, webApp, cls: `choice ta-dialog${cls}`, close: (exit) => close({ exit }) });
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
    const again = mount(document, reloadButton());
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
    /** The text is too long to be changed here: the field is read only and only the title goes. */
    let long = false;
    let saving = false;
    const here = () => open === mine;
    const typed = () => ({ title: name.value, text: text.value });
    const differs = (a, b) => a.title !== b.title || a.text !== b.text;
    const tell = (words) => (line.textContent = words);
    const paint = () => {
      const loaded = version !== null;
      name.disabled = !loaded && base === null;
      text.disabled = !loaded && base === null;
      text.readOnly = long;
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
      // Refused is an answer: there is no such task for this person, so there is nothing to load again.
      again.hidden = task !== null || reply.status === 403;
      if (task === null) {
        tell(reply.status === 429 ? LIMIT_LINE : reply.status === 403 ? GONE_LINE : 'Linear did not answer');
        return null;
      }
      const fresh = { title: task.title, text: task.text ?? '' };
      const moved = base !== null && differs(base, fresh);
      // A field the person left alone follows what stands there now.
      for (const [key, field] of [['title', name], ['text', text]]) if (base === null || field.value === base[key]) field.value = fresh[key];
      base = fresh;
      version = task.version;
      long = task.long === true;
      keep();
      return moved;
    };

    const load = async () => {
      // While a failed read is asked again, its line stands.
      if (again.hidden) tell('');
      paint();
      const changed = await read();
      if (changed === null) return paint();
      offerTheirs(changed && differs(typed(), base));
      // Words typed before the text grew too long stay in the field, and can be given up only by the person.
      if (theirs.hidden) {
        theirs.hidden = !(long && text.value !== base.text);
        tell(note || (long ? SAVE_LINES.long : ''));
      }
      paint();
    };

    const submit = async () => {
      if (saving || version === null || name.value.trim() === '') return;
      // Of a text too long for here nothing goes but what was read; what was typed stays kept.
      const sent = { title: name.value, text: long ? base.text : text.value };
      if (!differs(sent, base)) {
        keep();
        return close();
      }
      saving = true;
      offerTheirs(false);
      paint();
      const outcome = await engine.text(id, { ...sent, version, titled: sent.title !== base.title });
      // What stands there now is read, so that theirs can be loaded.
      if (outcome === 'changed' && here()) await read();
      saving = false;
      if (outcome === 'ok') {
        // What was typed and did not go stays kept.
        const held = drafts.get(id);
        if (held !== undefined && differs(held, sent)) drafts.set(id, { ...held, base: sent });
        else drafts.delete(id);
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
    again.addEventListener('click', () => void reloading(again, load, () => mine.frame.sheet.focus({ preventScroll: true })));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void submit();
    });
    void load();
  };

  /** `preset` is the team and the column a board opens it for. */
  const create = ({ teams, under, back, preset }) => {
    if (draft === null) draft = { id: uuid(), title: '', team: null, state: null, priority: 0, assignee: null, due: null, labels: [] };
    const mineDraft = draft;
    if (preset !== undefined && mineDraft.sending !== true && teams.some((one) => one.id === preset.team)) {
      if (mineDraft.team !== preset.team) Object.assign(mineDraft, { team: preset.team, state: null, assignee: null, labels: [] });
      // A status that came from a column gives way to the column in sight now; one picked by hand stays.
      if (mineDraft.state !== null && mineDraft.state === mineDraft.given) mineDraft.state = null;
      mineDraft.wanted = preset.state;
    } else delete mineDraft.wanted;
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
    // A send goes on although its form may be left and opened again: its answer is for the form that stands then.
    mineDraft.form = { sheet: mine, under, back, tell: (words) => (line.textContent = words), paint: () => paint() };

    const choicesOf = () => read.get(mineDraft.team)?.data ?? null;
    const subject = {
      title: () => 'New task',
      choices: () => ({ teams: labelled, ...choicesOf() }),
      extras: () => [],
      late: () => false,
      load: ({ again = false } = {}) => {
        const at = mineDraft.team;
        if (!again) read.set(at, { data: null });
        return api.routine('task_choices', { team: at }).then((reply) => {
          const ok = reply.status === 200 && reply.body?.state === 'ok';
          read.set(at, { data: ok ? reply.body : { failed: true, limited: reply.status === 429 } });
          // The column of the board it was opened from, once the team's columns are known.
          if (ok && at === preset?.team && mineDraft.team === at && mineDraft.state === null) mineDraft.given = mineDraft.state = reply.body.states.find((one) => one.id === mineDraft.wanted) ?? null;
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
        return own === undefined ? null : { ...own, name: me(), me: true };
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
      const saving = mineDraft.sending === true;
      chips.replaceChildren(...['team', 'state', 'priority', 'assignee', 'due', 'labels'].map((kind) => chipNode(kind, subject)));
      for (const chip of chips.children) chip.disabled = saving;
      if (held !== null) chips.querySelector(`[data-kind="${held}"]`)?.focus({ preventScroll: true });
      // Read only and not disabled, so that the field keeps the focus and a phone its keyboard.
      name.readOnly = saving;
      busy(save, saving);
      if (!saving) save.disabled = name.value.trim() === '';
    };

    /** An earlier send, whose answer was lost, made this task otherwise: what was typed goes into its edit form. */
    const openEarlier = async (id, title) => {
      missed();
      const reply = await api.routine('task', { id });
      mineDraft.sending = false;
      const now = mineDraft.form;
      const standing = () => open === now.sheet;
      const task = reply.status === 200 && reply.body?.state === 'ok' ? reply.body.task : null;
      // Refused: somebody else's by now, so there is nothing here to edit.
      if (task === null && reply.status !== 403) {
        if (!standing()) return void toast.tell(MADE_BEFORE);
        now.tell(reply.status === 429 ? LIMIT_LINE : CREATE_LINES.down);
        return now.paint();
      }
      if (draft === mineDraft) draft = null;
      toast.unsay(Object.values(CREATE_LINES));
      if (task !== null) {
        const theirs = { title: task.title, text: task.text ?? '' };
        drafts.set(id, { title, text: theirs.text, base: theirs });
        if (standing()) return edit({ id, title, under: now.under, back: now.back, note: MADE_BEFORE });
      }
      if (standing()) close();
      toast.tell(MADE_BEFORE);
    };

    const submit = async () => {
      if (mineDraft.sending === true || name.value.trim() === '') return;
      mineDraft.sending = true;
      line.textContent = '';
      const { id, team: teamId, state, priority, assignee, due, labels } = mineDraft;
      const sent = name.value.trim();
      // The row and the note are made of what goes out.
      const made = { title: sent, team: team().name, workspace: team().workspace, state: subject.value('state'), priority, due, assignee: subject.value('assignee') };
      paint();
      const reply = await api.routine('task_create', {
        id,
        team: teamId,
        title: sent,
        priority,
        due,
        ...(state === null ? {} : { stateId: state.id }),
        ...(assignee === null ? {} : { assignee: assignee.id }),
        ...(labels.length === 0 ? {} : { labels: labels.map((label) => label.id) }),
      });
      const answer = reply.status === 200 ? reply.body?.state : null;
      if (answer === 'exists') return openEarlier(reply.body.id, sent);
      mineDraft.sending = false;
      const now = mineDraft.form;
      const standing = () => open === now.sheet;
      if (answer === 'ok') {
        lastTeam = teamId;
        if (draft === mineDraft) draft = null;
        toast.unsay(Object.values(CREATE_LINES));
        say('Task created');
        if (standing()) close({ refocus: false });
        created(reply.body.id, made);
        return;
      }
      const outcome = reply.status === 403 ? 'refused' : reply.status === 429 ? 'limited' : outcomeOf(reply) === 'failed' ? 'down' : 'unsure';
      if (!standing()) return void toast.tell(CREATE_LINES[outcome]);
      now.tell(CREATE_LINES[outcome]);
      now.paint();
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

  /**
   * The one question before a task is deleted. `count()` is how many sub-tasks go with it, null while that is read,
   * `{ limited }` when it could not be, `{ gone }` when the task is not there and `{ refusal }` when it is not deleted here; `parts()` names whose parts they are
   * for a task of several people, `load()` reads it anew, and `run(count, keyboard)` deletes.
   */
  const remove = ({ title, under, back, count, parts, load, run }) => {
    const line = make('p', { class: 'ta-too', role: 'status' });
    const cancel = make('button', { type: 'button', class: 'mb sec' }, 'Cancel');
    const again = mount(document, reloadButton());
    const yes = make('button', { type: 'button', class: 'mb dang' }, 'Delete');
    const form = make('div', { class: 'ta-form ta-ask' }, line, make('div', { class: 'ta-actions' }, cancel, again, yes));
    const mine = sheet(`Delete “${title}”?`, form, under, back, ' ta-question');

    const paint = () => {
      const known = count();
      const failed = typeof known === 'object' && known !== null;
      const refusal = known?.refusal;
      const gone = known?.gone === true || refusal !== undefined;
      line.classList.toggle('warn', failed);
      line.textContent = gone ? (refusal ?? GONE_LINE) : failed ? (known.limited ? LIMIT_LINE : CREATE_LINES.down) : known === null ? '' : goesLine(known, parts?.());
      cancel.textContent = gone ? 'Close' : 'Cancel';
      // Hidden and disabled, so that Tab does not stop on it.
      again.hidden = again.disabled = !failed || gone;
      yes.hidden = failed;
      busy(yes, known === null);
    };
    mine.paint = paint;
    cancel.addEventListener('click', () => close());
    again.addEventListener('click', () => void reloading(again, () => load({ again: true }), () => cancel.focus({ preventScroll: true })));
    yes.addEventListener('click', (event) => {
      const known = count();
      // A second press reaches a sheet that is on its way out.
      if (open !== mine || typeof known !== 'number') return;
      close();
      run(known, event.detail === 0);
    });
    paint();
    cancel.focus({ preventScroll: true });
  };

  return {
    edit,
    create,
    remove,
    /** Draws the open question anew with what has arrived. */
    redraw: () => open?.paint?.(),
    close,
    isOpen: () => open !== null,
    stops: () => open?.frame.stops() ?? null,
  };
}
