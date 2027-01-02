// The Questions page, opened from the side menu, from a link of Telegram or from the line under an answer: the first
// question that waits for the person on a tile, the others and those they asked below. A tap opens one on top of the list. Somebody asked answers in a box
// with files; the asker reads the answers and has the menu (taskSurface.js). The open page is read again as an open
// chat is checked (sync.js). A question, an answer and a name are somebody's writing: they reach the page as text only.
// Nothing of it is stored; a draft is kept while the app is open.

import { el, icon, placeTile, placeWait, reloadButton, reloading } from './common.js?v=7b3fe16f990a';
import { movement } from './feedbackShared.js?v=0a261d5f106a';
import { glyph, make, sheetFrame } from './formSheet.js?v=8c4e6ea50aeb';
import { attachMenu, trayDrawing } from './attach.js?v=fed0443350c0';
import { goesAlong, paintProgress } from './files.js?v=a281a60b0344';
import { mount } from './markdown.js?v=3520b6c98633';
import { chosenFiles, storedBytes, storedTree } from './questionFiles.js?v=60c0741a924a';
import { watchChanges } from './sync.js?v=c0f52b3beb01';
import { finePointer, initials } from './taskParts.js?v=321a80cb7f9b';
import { taskSurface } from './taskSurface.js?v=debf297e14c2';

const ANSWER_MAX = 4000;
/** A question longer than this is set smaller, so that its files and the box stay near. */
const LONG_QUESTION = 140;
/** Six lines of the answer field. */
const FIELD_MAX = 144;
const QUIET = { no_answer: 'No answer yet', sending: 'Sending', not_reached: 'Not reached' };
const LINES = {
  closed: 'This question is closed',
  failed: 'Couldn’t send. Try again',
  unsure: 'Couldn’t confirm. Check before sending again',
  limited: 'Too many for now. Try later',
  file: 'Couldn’t open the file',
  gone: 'Choose the files again',
  refused: (name) => `Telegram refused the file: ${name}`,
};
const WITHDRAW_NOTE = 'Its answers are deleted and the messages taken back.';

const kindLine = (from) => el('p', { class: 'qkind' }, icon('chat', 16, '2'), el('b', null, 'Question'), el('span', null, ` from ${from}`));

/** The first question that waits for an answer, on the place's tile with the way to answer it. */
const headTree = ({ id, from, question }) =>
  placeTile(
    'questions',
    'div',
    { class: 'plhead qhead' },
    el('div', { class: 'pltext' }, el('p', { class: 'qfrom plline' }, `From ${from}`), el('h2', { class: 'qrowtext plbig' }, question)),
    el('button', { class: 'plbtn answerbtn', type: 'button', 'data-action': 'q-open', 'data-id': id, 'aria-label': `Answer: ${question}` }, 'Answer'),
  );

const rowTree = ({ id }, words, line) =>
  el(
    'button',
    { class: 'qmine', type: 'button', 'data-action': 'q-open', 'data-id': id },
    el('span', { class: 'qtext' }, el('span', { class: 'qrowtext' }, words), el('span', { class: 'qfrom' }, line)),
    icon('chevron', 18, '2'),
  );

const section = (name, rows) => (rows.length === 0 ? [] : [el('h2', { class: 'tkhead' }, name, el('span', null, String(rows.length))), el('div', { class: 'tkgroup qgroup' }, ...rows)]);

const listTrees = ({ waiting, mine }) => {
  // The server puts the unanswered ones first.
  const first = waiting.find((one) => !one.answered);
  return [
    first === undefined ? listNothing('Nothing to answer') : headTree(first),
    ...section('For you', waiting.filter((one) => one !== first).map((one) => rowTree(one, one.question, one.answered ? `${one.from} · Answered` : one.from))),
    ...section('From you', mine.map((one) => rowTree(one, one.question, one.closed ? 'Closed' : `${one.answered} of ${one.total} ${one.total === 1 ? 'answer' : 'answers'}`))),
  ];
};

const personTree = ({ name, state, answer, files }, thumbs) =>
  el(
    'li',
    { class: 'qperson' },
    el('span', { class: 'tdav', 'aria-hidden': 'true' }, initials(name)),
    el(
      'div',
      { class: 'qbody' },
      el('b', { class: 'qname' }, name),
      state === 'answered'
        ? el('div', { class: 'qanswer' }, ...(answer === '' ? [] : [el('p', { class: 'qwords' }, answer)]), ...(files.length === 0 ? [] : [el('div', { class: 'qfiles' }, ...files.map((file) => storedTree(file, thumbs.get(file.key))))]))
        : el('p', { class: 'qowes' }, QUIET[state]),
    ),
  );

/** One question as the reader may see it; `thumbs` are the pictures read so far. */
const questionTrees = (view, thumbs) => {
  const files = view.files.length === 0 ? [] : [el('div', { class: 'qfiles own' }, ...view.files.map((file) => storedTree(file, thumbs.get(file.key))))];
  const head = [kindLine(view.mine ? 'you' : view.from), el('h1', { class: view.question.length > LONG_QUESTION ? 'qtitle long' : 'qtitle', id: 'qheading' }, view.question), ...files];
  const closed = view.closed ? [el('p', { class: 'qclosed' }, 'Closed')] : [];
  if (view.mine) {
    const count = view.people.filter((person) => person.state === 'answered').length;
    return [
      ...head,
      el('h2', { class: 'tkhead' }, 'Answers', el('span', null, `${count} of ${view.people.length}`)),
      el('ul', { class: 'tkgroup qpeople' }, ...view.people.map((person) => personTree(person, thumbs))),
      ...closed,
    ];
  }
  const given = view.answer;
  return [
    ...head,
    ...(given === null
      ? []
      : [
          el('h2', { class: 'tkhead' }, 'Your answer'),
          el(
            'div',
            { class: 'tkgroup qown' },
            ...(given.text === '' ? [] : [el('p', { class: 'qwords' }, given.text)]),
            ...(given.files.length === 0 ? [] : [el('div', { class: 'qfiles' }, ...given.files.map((file) => storedTree(file, thumbs.get(file.key))))]),
          ),
        ]),
    ...closed,
  ];
};

const failure = (words) => el('div', { class: 'mcenter', role: 'alert' }, el('p', null, words), reloadButton({ 'data-action': 'q-retry' }));
const loading = () => el('div', { class: 'mloading rlist', 'aria-busy': 'true', 'aria-label': 'Loading' }, ...[0, 1, 2].map(() => el('span', { class: 'msk' })));
const nothing = (words) => el('div', { class: 'rempty' }, el('p', null, words));

/** What stands where the list would: while it loads, when it did not come and when it holds nothing. */
const listWait = () => el('div', { class: 'mloading rlist', 'aria-busy': 'true', 'aria-label': 'Loading' }, placeWait('questions'), ...[0, 1, 2].map(() => el('span', { class: 'msk' })));
const listFailure = (words) =>
  placeTile('questions', 'div', { class: 'plhead mcenter', role: 'alert' }, el('div', { class: 'pltext' }, el('p', { class: 'plbig' }, words), reloadButton({ 'data-action': 'q-retry' })));
const listNothing = (words) => placeTile('questions', 'div', { class: 'plhead rempty' }, el('div', { class: 'pltext' }, el('p', { class: 'plbig' }, words)));

const filesOf = (view) => (view === null ? [] : [...view.files, ...(view.mine ? view.people.flatMap((person) => person.files) : (view.answer?.files ?? []))]);

/**
 * `api.routine` posts the calls, `upload` sends one file and `initData` signs the read of a picture. `changed()` follows
 * an answer or an end, `heard(count)` says how many of the list that was read still wait for an answer, `behind` is what the pages slide over and `home()` the chat, `viewer` the picture viewer of the
 * chat. The rest is as for the other pages.
 */
export function questionsPage({ root, behind, home, initData, api, upload, viewer, reduced, webApp, toast, say, opened, moved, focusElse, changed, heard }) {
  /** A picture may only be one the page holds: a thumbnail read back, or a file chosen here. */
  const html = (tree) => mount(document, tree, [...thumbs.values(), ...[...drafts.values()].flatMap((draft) => draft.files?.list().flatMap((file) => (file.url === undefined ? [] : [file.url])) ?? [])]);
  const { slide } = movement({ behind, reduced });
  const bytes = storedBytes({ initData, api });
  /** The pictures read for thumbnails, by file key. */
  const thumbs = new Map();
  /** The words and files of an answer not sent yet, by question. */
  const drafts = new Map();

  const backButton = (words) => html(el('button', { class: 'mback', type: 'button', 'data-action': 'q-back' }, icon('back'), el('span', null, words)));

  const list = make('section', { class: 'rtpage tkpage qpage', 'aria-labelledby': 'qlisttitle' });
  list.hidden = true;
  const listTitle = make('h1', { class: 'tktitle qlisttitle', id: 'qlisttitle', tabindex: '-1' }, 'Questions');
  const listSlot = make('div', { class: 'qslot' });
  const listBody = make('div', { class: 'mbody' }, listTitle, listSlot);
  list.append(make('header', { class: 'mhead' }, backButton('Chat')), listBody);

  const page = make('section', { class: 'rtpage tkpage qpage qdetail', 'aria-label': 'Question' });
  page.hidden = true;
  const back = backButton('Questions');
  const more = html(el('button', { class: 'tdmore', type: 'button', 'data-action': 'q-more', 'aria-label': 'More', 'aria-haspopup': 'menu' }, icon('dots', 22, '2')));
  const slot = make('div', { class: 'qslot' });
  const body = make('div', { class: 'mbody' }, slot);

  // The answer box is the chat's composer, its parts and its look.
  const tray = make('div', { class: 'tray', role: 'list', 'aria-label': 'Files' });
  const trayslot = make('div', { class: 'trayslot' }, make('div', { class: 'traybox' }, tray));
  const plus = make('button', { class: 'pb', type: 'button', 'data-action': 'q-attach', 'aria-label': 'Add files and photos', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, glyph('plus', 24));
  const field = make('textarea', { rows: '1', maxlength: String(ANSWER_MAX), enterkeyhint: 'send' });
  const go = make('button', { class: 'go', type: 'submit', 'aria-label': 'Send' }, glyph('send', 20));
  const item = (action, glyphName, name) => make('button', { role: 'menuitem', type: 'button', 'data-action': action }, glyph(glyphName, 22), make('span', {}, name));
  const menu = make('div', { class: 'popmenu', role: 'menu', 'aria-label': 'Attach' }, item('attach-photo', 'photo', 'Photo'), item('attach-file', 'file', 'File'), item('attach-camera', 'camera', 'Camera'));
  menu.hidden = true;
  const note = make('p', { class: 'note' });
  note.hidden = true;
  const picker = (accept, capture) => {
    const input = make('input', { type: 'file', multiple: '', ...(accept === null ? {} : { accept }), ...(capture ? { capture: 'environment' } : {}) });
    input.hidden = true;
    return input;
  };
  // What the chat's own pickers take.
  const accepted = (id) => document.getElementById(id)?.getAttribute('accept') ?? null;
  const picks = { 'attach-photo': picker(accepted('pick-photo')), 'attach-file': picker(accepted('pick-file')), 'attach-camera': picker(accepted('pick-camera'), true) };
  const composer = make('form', { class: 'composer qcompose' }, note, trayslot, make('div', { class: 'pill' }, plus, field, go, menu), ...Object.values(picks));
  composer.hidden = true;
  page.append(make('header', { class: 'mhead' }, back, more), body, composer);
  root.append(list, page);

  /** The list page is under the question; `alone` is what the question was opened from, without the list. */
  let listOpen = false;
  let current = null;
  let alone = null;
  /** The last answers of the server. */
  let listed = null;
  let view = null;
  let viewGone = false;
  let failed = false;
  /** What each page has drawn, so that a read that says the same leaves the nodes alone. */
  let listShape = '';
  let viewShape = '';
  let sending = false;
  /** The row of the list that opened the question. */
  let last = null;

  const surface = taskSurface({ root, reduced, webApp, moved: () => moved() });
  const attach = attachMenu({ add: plus, attach: menu, reduced, opening: () => surface.close({ back: false }), changed: () => moved() });
  const drawTray = trayDrawing({ tray, trayslot, add: plus, build: (trees) => trees.map(html), reduced, focusField: () => field.focus({ preventScroll: true }), say });

  const draftOf = (id) => {
    let draft = drafts.get(id);
    if (draft === undefined) {
      draft = { text: '', line: '', files: null };
      draft.files = chosenFiles({
        upload: (blob, fileId, name, progress) =>
          upload(blob, fileId, name, (part) => {
            progress(part);
            const file = draft.files.list().find((one) => one.fileId === fileId);
            if (file !== undefined && current === id) paintProgress(tray, file);
          }),
        api,
        changed: () => current === id && paintComposer(),
      });
      drafts.set(id, draft);
    }
    return draft;
  };

  const paintComposer = () => {
    const answering = view !== null && !view.mine && !view.closed;
    composer.hidden = !answering;
    if (!answering) return;
    const draft = draftOf(current);
    const files = draft.files.list();
    drawTray(files);
    const ready = !sending && (field.value.trim() !== '' || files.some(goesAlong));
    go.classList.toggle('on', ready || sending);
    go.disabled = sending;
    go.setAttribute('aria-busy', String(sending));
    plus.disabled = sending || draft.files.full();
    field.readOnly = sending;
    const words = view.answer === null ? 'Answer' : 'Change answer';
    field.setAttribute('placeholder', words);
    field.setAttribute('aria-label', words);
    note.textContent = draft.line;
    note.hidden = draft.line === '';
  };

  const grow = () => {
    field.style.height = 'auto';
    if (field.scrollHeight > 0) field.style.height = `${Math.min(field.scrollHeight, FIELD_MAX)}px`;
  };

  /** The pictures of the question on screen are read once each and drawn into their tiles. */
  const readPictures = (id) => {
    for (const file of filesOf(view)) {
      if (file.kind !== 'image' || thumbs.has(file.key)) continue;
      void bytes.picture(id, file).then((url) => {
        if (url === null || current !== id) return;
        thumbs.set(file.key, url);
        for (const node of slot.querySelectorAll('.qfile')) if (node.dataset.id === file.key) node.replaceWith(html(storedTree(file, url)));
      });
    }
  };

  const drawList = () => {
    if (!listOpen) return;
    const next = JSON.stringify([listed, failed]);
    if (next === listShape) return;
    listShape = next;
    const held = listSlot.contains(document.activeElement) ? document.activeElement.dataset.id : null;
    const top = listBody.scrollTop;
    const trees =
      listed === null ? [failed ? listFailure('Couldn’t load your questions') : listWait()] : listed.waiting.length + listed.mine.length === 0 ? [listNothing('No questions yet.')] : listTrees(listed);
    listSlot.replaceChildren(...trees.map(html));
    listBody.scrollTop = top;
    if (held !== null) (rowOf(held) ?? listTitle).focus({ preventScroll: true });
  };

  const drawView = () => {
    if (current === null) return;
    const next = JSON.stringify([view, viewGone, view === null && failed]);
    more.hidden = view?.mine !== true;
    paintComposer();
    if (next === viewShape) return;
    viewShape = next;
    const active = slot.contains(document.activeElement) ? document.activeElement : null;
    const top = body.scrollTop;
    const trees = viewGone ? [nothing('Not available')] : view === null ? [failed ? failure('Couldn’t load the question') : loading()] : questionTrees(view, thumbs);
    slot.replaceChildren(...trees.map(html));
    // Focus can be given to the question's words, as after a picture is closed.
    slot.querySelector('.qtitle')?.setAttribute('tabindex', '-1');
    body.scrollTop = top;
    if (view !== null) readPictures(current);
    if (active !== null) (fileNode(active.dataset.id) ?? heading()).focus({ preventScroll: true });
  };

  const heading = () => slot.querySelector('.qtitle') ?? back;
  const fileNode = (key) => [...slot.querySelectorAll('.qfile')].find((node) => node.dataset.id === key) ?? null;
  const rowOf = (id) => [...listSlot.querySelectorAll('[data-action="q-open"]')].find((node) => node.dataset.id === id);

  const readList = async () => {
    const reply = await api.routine('questions', {});
    const ok = reply.status === 200 && Array.isArray(reply.body?.waiting);
    if (ok) {
      listed = reply.body;
      heard(listed.waiting.filter((one) => !one.answered).length);
    }
    failed = !ok;
    drawList();
    return ok;
  };

  const readView = async () => {
    const id = current;
    if (id === null) return true;
    const reply = await api.routine('question', { question: id });
    if (current !== id) return true;
    const ok = reply.status === 200 && typeof reply.body?.id === 'string';
    if (ok) {
      view = reply.body;
      viewGone = false;
    } else if (reply.status === 403) {
      // Withdrawn, or never this person's: nothing of it stays on screen.
      view = null;
      viewGone = true;
      surface.close({ back: false });
    }
    failed = !ok && !viewGone;
    drawView();
    return ok || viewGone;
  };

  const read = () => (current !== null ? readView() : readList());

  const asleep = () => (!listOpen && current === null) || document.visibilityState === 'hidden';
  const watcher = watchChanges(read, asleep);
  const shownAgain = () => {
    if (!asleep() && webApp?.isActive !== false) watcher.check();
  };
  document.addEventListener('visibilitychange', shownAgain);
  webApp?.onEvent?.('activated', shownAgain);

  /** Shows one question; `over` is what it slides over. */
  const showOne = (id, over) => {
    current = id;
    view = null;
    viewGone = false;
    failed = false;
    viewShape = '';
    const draft = draftOf(id);
    field.value = draft.text;
    tray.replaceChildren();
    trayslot.classList.remove('on');
    slot.replaceChildren();
    body.scrollTop = 0;
    over.splice(0, over.length);
    drawView();
    grow();
  };

  const underOne = [];
  const detailMotion = movement({ behind: underOne, reduced });

  const open = () => {
    if (listOpen && current === null) return;
    if (current !== null) close({ refocus: false });
    opened();
    listOpen = true;
    failed = false;
    listShape = '';
    drawList();
    listBody.scrollTop = 0;
    slide(list, true);
    moved();
    listTitle.focus({ preventScroll: true });
    void readList();
    watcher.start();
  };

  /** One question over the list, the list kept where it stands. */
  const openRow = (id) => {
    last = id;
    showOne(id, underOne);
    underOne.push(list);
    back.querySelector('span').textContent = 'Questions';
    detailMotion.slide(page, true);
    list.inert = true;
    moved();
    back.focus({ preventScroll: true });
    void readView();
    watcher.start();
  };

  /** One question over the chat, from a link or the line under an answer: back leads where the person was. */
  const openOne = (id, from) => {
    if (current === id && alone !== null) return void readView();
    if (listOpen || current !== null) close({ refocus: false });
    opened();
    alone = from ?? home();
    showOne(id, underOne);
    underOne.push(...behind);
    back.querySelector('span').textContent = 'Chat';
    detailMotion.slide(page, true);
    moved();
    back.focus({ preventScroll: true });
    void readView();
    watcher.start();
  };

  const leaveOne = () => {
    surface.close({ back: false });
    attach.close();
    confirm.close({ refocus: false });
    detailMotion.slide(page, false);
    current = null;
    view = null;
  };

  const closeOne = () => {
    if (current === null) return;
    if (alone !== null) return void close();
    const id = last;
    leaveOne();
    list.inert = false;
    moved();
    listShape = '';
    drawList();
    (rowOf(id) ?? listTitle).focus({ preventScroll: true });
    void readList();
  };

  const close = ({ refocus = true } = {}) => {
    if (!listOpen && current === null) return true;
    const from = alone;
    const overList = current !== null && listOpen;
    if (current !== null) leaveOne();
    // Left from the question, the question slides away and the list under it goes at once.
    if (overList) Object.assign(list, { hidden: true, inert: true });
    else if (listOpen) slide(list, false);
    listOpen = false;
    alone = null;
    bytes.drop();
    thumbs.clear();
    moved();
    if (refocus) {
      if (from?.isConnected) from.focus({ preventScroll: true });
      else focusElse();
    }
    return true;
  };

  /** The one question before a withdrawal. */
  const confirm = (() => {
    let frame = null;
    const shut = ({ exit, refocus = true } = {}) => {
      if (frame === null) return;
      const was = frame;
      frame = null;
      was.leave(exit);
      page.inert = false;
      moved();
      if (refocus) more.focus({ preventScroll: true });
    };
    const ask = () => {
      const line = make('p', { class: 'ta-too', role: 'status' }, WITHDRAW_NOTE);
      const keep = make('button', { type: 'button', class: 'mb sec' }, 'Keep');
      const yes = make('button', { type: 'button', class: 'mb dang' }, 'Withdraw');
      const form = make('div', { class: 'ta-form ta-ask' }, line, make('div', { class: 'ta-actions' }, keep, yes));
      frame = sheetFrame({ root, title: 'Withdraw this question?', content: form, reduced, webApp, cls: 'choice ta-dialog ta-question', close: (exit) => shut({ exit }) });
      page.inert = true;
      moved();
      keep.focus({ preventScroll: true });
      keep.addEventListener('click', () => shut());
      yes.addEventListener('click', async () => {
        const id = current;
        if (yes.getAttribute('aria-busy') === 'true') return;
        yes.setAttribute('aria-busy', 'true');
        const reply = await api.routine('question_withdraw', { question: id });
        yes.removeAttribute('aria-busy');
        if (current !== id || frame === null) return;
        if (reply.status !== 200) {
          line.textContent = LINES.failed;
          line.classList.add('warn');
          return;
        }
        shut({ refocus: false });
        toast.tell('Question withdrawn', { done: true });
        listed = null;
        drafts.delete(id);
        changed();
        closeOne();
      });
    };
    return { ask, close: shut, isOpen: () => frame !== null, stops: () => frame?.stops() ?? null };
  })();

  /** Close and Send again act at once; the page is read again, and says what became of it. */
  const act = async (action) => {
    const id = current;
    const reply = await api.routine(action, { question: id });
    if (current !== id) return;
    if (reply.status !== 200) toast.tell(reply.status === 429 ? LINES.limited : 'Couldn’t do that. Try again');
    else changed();
    await readView();
  };

  const openMenu = (keyboard) => {
    if (view?.mine !== true) return;
    const extras = () => [
      ...(view?.closed === false ? [{ icon: 'check', name: 'Close', run: () => void act('question_close') }] : []),
      ...(view?.again === true ? [{ icon: 'retry', name: 'Send again', run: () => void act('question_again') }] : []),
      { icon: 'trash', name: 'Withdraw', danger: true, returns: false, run: () => confirm.ask() },
    ];
    const subject = { title: () => 'Question', value: () => null, choices: () => ({}), load: () => {}, pick: () => {}, readOnly: () => true, label: () => 'Question', extras };
    const box = more.getBoundingClientRect();
    surface.open({ subject, point: { x: box.right - 256, y: box.bottom + 4 }, under: page, keyboard, back: () => more.focus({ preventScroll: true }) });
  };

  const openFile = async (key, node) => {
    const id = current;
    const all = filesOf(view);
    const file = all.find((one) => one.key === key);
    if (file === undefined) return;
    if (file.kind === 'image') {
      // The pictures that stand together are swiped through together.
      const beside = [...(node.closest('.qfiles')?.querySelectorAll('.qfile') ?? [node])].map((tile) => all.find((one) => one.key === tile.dataset.id)).filter((one) => one?.kind === 'image');
      const urls = await Promise.all(beside.map((one) => bytes.picture(id, one)));
      const pictures = beside.flatMap((one, at) => (urls[at] === null ? [] : [{ key: one.key, src: urls[at], name: one.name }]));
      const at = pictures.findIndex((one) => one.key === key);
      if (current !== id) return;
      if (at < 0) return void toast.tell(LINES.file);
      viewer.open(pictures, at, () => fileNode(key) ?? heading());
      return;
    }
    const url = await bytes.link(id, file);
    if (current !== id) return;
    if (url === null) return void toast.tell(LINES.file);
    if (webApp?.openLink) webApp.openLink(url);
    else globalThis.open?.(url, '_blank', 'noopener');
  };

  const send = async () => {
    if (sending || current === null || view === null || view.mine || view.closed) return;
    const id = current;
    const draft = draftOf(id);
    const text = field.value.trim();
    if (text === '' && !draft.files.list().some(goesAlong)) return;
    sending = true;
    draft.line = '';
    const typing = composer.contains(document.activeElement);
    paintComposer();
    await draft.files.arrived();
    const files = draft.files.ids();
    let reply = null;
    if (text !== '' || files.length > 0) reply = await api.routine('question_answer', { question: id, text, files });
    sending = false;
    const state = reply?.status === 200 ? reply.body?.state : null;
    if (state === 'saved') {
      draft.text = '';
      draft.line = '';
      draft.files.clear();
      changed();
      say('Answer sent');
    } else if (reply !== null) {
      // The words stay in the box for another try.
      if (reply.status === 410) draft.files.lost();
      draft.line =
        state === 'closed' ? LINES.closed : state === 'refused_file' ? LINES.refused(reply.body.name) : reply.status === 410 ? LINES.gone : reply.status === 429 ? LINES.limited : reply.status === 0 ? LINES.unsure : LINES.failed;
      say(draft.line);
    }
    if (current !== id) return;
    field.value = draft.text;
    grow();
    paintComposer();
    // Whatever became of the send, the page says what the server holds now.
    if (reply !== null) await readView();
    // The box may be gone with a question that closed, and its button is off while it sends: the focus stays on the page.
    if (typing && current === id) {
      if (composer.hidden) heading().focus({ preventScroll: true });
      else if (document.activeElement === document.body) field.focus({ preventScroll: true });
    }
    if (state === 'saved') body.scrollTop = body.scrollHeight;
  };

  field.addEventListener('input', (event) => {
    // The side menu takes every field's words for its own list.
    event.stopPropagation();
    if (current === null) return;
    const draft = draftOf(current);
    draft.text = field.value;
    draft.line = '';
    grow();
    paintComposer();
  });
  field.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || !finePointer()) return;
    event.preventDefault();
    void send();
  });
  composer.addEventListener('submit', (event) => {
    event.preventDefault();
    void send();
  });
  for (const input of Object.values(picks)) {
    input.addEventListener('change', (event) => {
      event.stopPropagation();
      if (current !== null && input.files.length > 0) {
        draftOf(current).line = '';
        draftOf(current).files.add([...input.files]);
      }
      input.value = '';
    });
  }

  const pressed = (event) => {
    event.stopPropagation();
    const target = event.target.closest('[data-action]');
    const action = target?.dataset.action;
    if (action === 'q-attach') return attach.isOpen() ? attach.close() : attach.open();
    attach.close();
    if (action === 'q-back') {
      if (current !== null && page.contains(target)) closeOne();
      else close();
    }
    else if (action === 'q-open') openRow(target.dataset.id);
    else if (action === 'q-more') openMenu(event.detail === 0);
    else if (action === 'q-file') void openFile(target.dataset.id, target);
    else if (action === 'q-retry') void reloading(target, read, () => (current === null ? listTitle : heading()).focus({ preventScroll: true }));
    else if (action in picks) picks[action].click();
    else if (action === 'file-remove' || action === 'file-cancel') {
      draftOf(current).line = '';
      draftOf(current).files.remove(target.dataset.id);
    } else if (action === 'photo-open') {
      const file = draftOf(current).files.list().find((one) => one.key === target.dataset.id);
      if (file !== undefined) viewer.open([{ src: file.url, name: file.name }], 0, () => target);
    }
  };
  list.addEventListener('click', pressed);
  page.addEventListener('click', pressed);
  page.addEventListener('keydown', (event) => {
    if (attach.key(event)) event.stopPropagation();
  });
  for (const node of [listBody, body]) node.addEventListener('scroll', () => node.parentElement.classList.toggle('scrolled', node.scrollTop > 0));

  return {
    open,
    openOne,
    close,
    isOpen: () => listOpen || current !== null,
    /** The controls of the sheet that is open over a question, for the page to hold Tab inside. */
    stops: () => surface.stops() ?? confirm.stops(),
    /** For Telegram's Back and Escape: the menus, the question, then the list. */
    layers: [
      { open: surface.isOpen, close: () => surface.back() },
      { open: confirm.isOpen, close: () => confirm.close() },
      { open: attach.isOpen, close: () => attach.back() },
      { open: () => current !== null, close: closeOne },
      { open: () => listOpen, close: () => close() },
    ],
  };
}
