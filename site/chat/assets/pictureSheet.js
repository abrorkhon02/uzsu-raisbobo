// The picture somebody shows: the sheet with an own photo or one of the avatars, the circle a photo is moved and zoomed
// under, and the one question before another person's picture is removed. A photo leaves the device only as the two
// small files drawn here, so that nothing else of the chosen file is sent.

import { keepsVertical } from './common.js?v=7b3fe16f990a';
import { glyph, make, sheetFrame } from './formSheet.js?v=8c4e6ea50aeb';
import { spendTap } from './motion.js?v=3b9f05f6c709';

/** Written by site/stamp.mjs from the avatar files, so that a repainted one is read anew. */
const FACES = '8f7b36a50772';
export const faceSrc = (key) => `/app/assets/face-${key}.webp?v=${FACES}`;

/** The avatars in the order of the sheet; the server's list is src/pictures/avatars.ts. */
const AVATARS = [
  ['mosh-1', 'Mosh looking up'],
  ['mosh-2', 'Mosh napping'],
  ['mosh-3', 'Mosh licking a paw'],
  ['mosh-4', 'Mosh waving'],
  ['mosh-5', 'Mosh peeking'],
  ['mosh-6', 'Mosh standing'],
  ['mosh-7', 'Mosh yawning'],
  ['mosh-8', 'Mosh in a do’ppi'],
  ['doppi', 'Do’ppi'],
  ['tea-bowl', 'Tea bowl'],
  ['teapot', 'Teapot'],
  ['pomegranate', 'Pomegranate'],
  ['melon', 'Melon'],
  ['apricot', 'Apricot'],
  ['bread', 'Bread'],
  ['tulip', 'Tulip'],
  ['ikat', 'Ikat'],
  ['suzani', 'Suzani'],
  ['karnay', 'Karnay'],
  ['blue-dome', 'Blue dome'],
  ['mountain', 'Mountain'],
  ['stork', 'Stork'],
  ['knight', 'Knight'],
  ['grapes', 'Grapes'],
  ['cotton', 'Cotton'],
  ['samovar', 'Samovar'],
  ['dutar', 'Dutar'],
  ['doira', 'Doira'],
  ['chapan', 'Chapan'],
  ['plov', 'Plov'],
  ['samsa', 'Samsa'],
  ['walnut', 'Walnut'],
  ['camel', 'Camel'],
  ['snow-leopard', 'Snow leopard'],
  ['dog-alabay', 'Alabay'],
  ['dog-tazy', 'Tazy'],
  ['dog-corgi', 'Corgi'],
  ['dog-dachshund', 'Dachshund'],
  ['dog-husky', 'Husky'],
  ['dog-puppy', 'Puppy'],
  ['cat-ginger', 'Ginger cat'],
  ['cat-tuxedo', 'Tuxedo cat'],
  ['cat-black', 'Black cat'],
  ['cat-siamese', 'Siamese cat'],
  ['cat-calico', 'Calico cat'],
  ['cat-white', 'White cat'],
];

/** The sides of the two files and what each may weigh, as the server takes them. */
const SIDE = 512;
const SMALL = 128;
const PHOTO_BYTES = 200 * 1024;
const THUMB_BYTES = 20 * 1024;
const TYPES = ['image/webp', 'image/jpeg'];
const QUALITIES = [0.85, 0.75, 0.65, 0.55, 0.45, 0.35, 0.25];
/** The most of a chosen photo that is held to draw from: its short side, its long side and its pixels in all. */
const WORK_SHORT = 2048;
const WORK_LONG = 4096;
const WORK_PIXELS = 12e6;
const MAX_ZOOM = 5;
const ZOOM_STEP = 1.25;
const PAN_PX = 24;
/** How many avatars stand in one row. */
const ACROSS = 4;

const FAILED = 'Couldn’t save. Try again';
const OPEN_FAILED = 'Can’t open this photo';
const LARGE = 'This photo is too large. Try another';
const REFUSALS = {
  large: LARGE,
  type: 'This kind of picture can’t be used',
  pixels: 'This photo is the wrong size. Try another',
  animation: 'Moving pictures can’t be used',
  broken: 'This photo is damaged. Try another',
};

/** Why a call did not do what was asked, in a line. */
const lineOf = ({ status, body }, failed = FAILED) => {
  if (status === 429) return 'Too many for now. Try later';
  if (status === 403) return 'You can’t change this picture';
  if (status === 413) return LARGE;
  return REFUSALS[body?.reason] ?? failed;
};
const done = ({ status, body }, state) => status === 200 && body?.state === state;

const canvasOf = (width, height) => Object.assign(document.createElement('canvas'), { width, height });

/** Draws a rectangle of `source` over the whole canvas, on white: a JPEG has no see-through parts. */
function paint(canvas, source, x, y, width, height) {
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, x, y, width, height, 0, 0, canvas.width, canvas.height);
}

/**
 * The chosen file as a canvas, turned as the file says and made smaller where it is very large; null when the browser
 * cannot open it.
 */
function opened(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const image = new globalThis.Image();
    const finish = (canvas) => {
      URL.revokeObjectURL(url);
      resolve(canvas);
    };
    image.onerror = () => finish(null);
    image.onload = () => {
      const { naturalWidth: width, naturalHeight: height } = image;
      if (!width || !height) return finish(null);
      const ratio = Math.min(1, WORK_SHORT / Math.min(width, height), WORK_LONG / Math.max(width, height), Math.sqrt(WORK_PIXELS / (width * height)));
      try {
        const canvas = canvasOf(Math.max(1, Math.round(width * ratio)), Math.max(1, Math.round(height * ratio)));
        paint(canvas, image, 0, 0, width, height);
        finish(canvas);
      } catch {
        finish(null);
      }
    };
    image.src = url;
  });
}

/** The canvas as a file of `type` that weighs `most` at most; null where the browser writes another type, or none that light. */
async function encoded(canvas, type, most) {
  for (const quality of QUALITIES) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, quality));
    if (blob === null || blob.type !== type) return null;
    if (blob.size <= most) return blob;
  }
  return null;
}

/** The two files of a square of `source`, of one type: WebP where the browser writes it, else JPEG. */
async function filesOf(source, { x, y, side }) {
  const large = canvasOf(SIDE, SIDE);
  paint(large, source, x, y, side, side);
  const small = canvasOf(SMALL, SMALL);
  paint(small, large, 0, 0, SIDE, SIDE);
  for (const type of TYPES) {
    const photo = await encoded(large, type, PHOTO_BYTES);
    const thumb = photo === null ? null : await encoded(small, type, THUMB_BYTES);
    if (thumb !== null) return { photo, thumb };
  }
  return null;
}

/**
 * `api.routine` posts the calls and `initData` signs the upload. `preview(node)` draws the person's picture of now into a
 * circle, `saved(key, face, files)` takes what the server stored, with the two files of a photo, `tell(words)` says a
 * line on the page and `moved()` runs after something of this opened or closed. The rest is as for the other pages.
 */
export function pictureSheet({ root, initData, api, reduced, webApp, preview, saved, tell, moved }) {
  /** The sheet, the photo being moved and the question, each null while closed. */
  let sheet = null;
  let crop = null;
  let ask = null;
  /** What is under way, so that nothing is sent twice: `read`, `avatar`, `photo` or `remove`. */
  let busy = null;

  /** While something is under way nothing else of the sheet can be pressed, and what was pressed spins. */
  const lock = () => {
    const spin = (node, on) => {
      node.disabled = busy !== null;
      if (on) node.setAttribute('aria-busy', 'true');
      else node.removeAttribute('aria-busy');
    };
    if (sheet !== null) {
      spin(sheet.upload, busy === 'read');
      spin(sheet.save, busy === 'avatar');
      if (sheet.remove !== null) spin(sheet.remove, busy === 'remove');
      for (const option of sheet.options) option.disabled = busy !== null;
    }
    if (crop !== null) spin(crop.save, busy === 'photo');
  };
  /** What had the focus when it was locked: a disabled button gives it up. */
  let held = null;
  const set = (next) => {
    if (next !== null) held = document.activeElement;
    busy = next;
    lock();
    if (next === null && document.activeElement === document.body && held?.isConnected) held.focus({ preventScroll: true });
  };

  const upload = async ({ photo, thumb }) => {
    try {
      const headers = { 'content-type': 'application/octet-stream', 'x-init-data': initData, 'x-thumb-bytes': String(thumb.size) };
      const response = await fetch('/api/chat/picture', { method: 'POST', headers, body: new globalThis.Blob([photo, thumb]) });
      return { status: response.status, body: await response.json().catch(() => null) };
    } catch {
      return { status: 0, body: null };
    }
  };

  // Moving and zooming.

  /** The square of the photo the circle shows, in its pixels: never past an edge. */
  const square = () => {
    const { source, at } = crop;
    const side = Math.min(source.width, source.height) / at.zoom;
    const within = (middle, length) => Math.min(length - side / 2, Math.max(side / 2, middle));
    at.x = within(at.x, source.width);
    at.y = within(at.y, source.height);
    return { x: at.x - side / 2, y: at.y - side / 2, side };
  };

  /** How many screen pixels one pixel of the photo takes. */
  const scale = () => (crop.hole.offsetWidth || 1) / square().side;

  const place = () => {
    if (crop === null) return;
    const by = scale();
    crop.source.style.transform = `translate(${-crop.at.x * by}px, ${-crop.at.y * by}px) scale(${by})`;
    crop.slider.value = String(crop.at.zoom);
  };

  /** Moves the photo by screen pixels. */
  const pan = (across, down) => {
    const by = scale();
    crop.at.x -= across / by;
    crop.at.y -= down / by;
    place();
  };

  /** Zooms with the point `from` screen pixels off the middle of the circle staying where it is. */
  const zoomTo = (zoom, from = { x: 0, y: 0 }) => {
    const before = scale();
    const point = { x: crop.at.x + from.x / before, y: crop.at.y + from.y / before };
    crop.at.zoom = Math.min(MAX_ZOOM, Math.max(1, zoom));
    const after = scale();
    crop.at.x = point.x - from.x / after;
    crop.at.y = point.y - from.y / after;
    place();
  };

  const gestures = (stage) => {
    const fingers = new Map();
    /** A point of the window as seen from the middle of the circle. */
    const off = ({ x, y }) => {
      const box = stage.getBoundingClientRect();
      return { x: x - box.left - box.width / 2, y: y - box.top - box.height / 2 };
    };
    const middle = ([one, two]) => ({ x: (one.x + two.x) / 2, y: (one.y + two.y) / 2 });
    const apart = ([one, two]) => Math.hypot(one.x - two.x, one.y - two.y) || 1;
    stage.addEventListener('pointerdown', (event) => {
      if (event.button > 0) return;
      event.preventDefault();
      stage.setPointerCapture?.(event.pointerId);
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    });
    const lift = (event) => fingers.delete(event.pointerId);
    stage.addEventListener('pointermove', (event) => {
      if (crop === null || busy !== null || !fingers.has(event.pointerId)) return;
      // A mouse whose button came up out of reach drags no longer.
      if (event.pointerType === 'mouse' && event.buttons === 0) return void lift(event);
      const before = [...fingers.values()];
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const after = [...fingers.values()];
      if (after.length === 1) return pan(after[0].x - before[0].x, after[0].y - before[0].y);
      const was = middle(before);
      const now = middle(after);
      zoomTo((crop.at.zoom * apart(after)) / apart(before), off(was));
      pan(now.x - was.x, now.y - was.y);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) stage.addEventListener(type, lift);
    stage.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        if (crop === null || busy !== null) return;
        // A pinch on a trackpad comes as a wheel with Control, in far smaller steps.
        zoomTo(crop.at.zoom * Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.002)), off({ x: event.clientX, y: event.clientY }));
      },
      { passive: false },
    );
  };

  const MOVES = { ArrowLeft: [-PAN_PX, 0], ArrowRight: [PAN_PX, 0], ArrowUp: [0, -PAN_PX], ArrowDown: [0, PAN_PX] };
  const ZOOMS = { '+': ZOOM_STEP, '=': ZOOM_STEP, '-': 1 / ZOOM_STEP, _: 1 / ZOOM_STEP };
  const keyed = (event) => {
    if (crop === null || busy !== null) return;
    // The slider takes the arrows for itself.
    const move = event.target === crop.slider ? undefined : MOVES[event.key];
    const factor = ZOOMS[event.key];
    if (move === undefined && factor === undefined) return;
    event.preventDefault();
    if (move !== undefined) pan(...move);
    else zoomTo(crop.at.zoom * factor);
  };

  const closeCrop = ({ refocus = true } = {}) => {
    if (crop === null) return;
    const was = crop;
    crop = null;
    was.watch?.disconnect();
    // The second tap of a double tap on Close would reach the dimmed page and close the sheet as well.
    spendTap(root);
    was.node.remove();
    sheet.frame.layer.inert = false;
    keepsVertical(webApp, false, 'crop');
    moved();
    if (refocus) sheet.upload.focus({ preventScroll: true });
  };

  const savePhoto = async () => {
    if (busy !== null || crop === null) return;
    const view = sheet;
    const own = crop;
    own.line.textContent = '';
    const shown = square();
    set('photo');
    // A canvas the browser gave up on throws, and the buttons must not stay locked.
    const files = await filesOf(own.source, shown).catch(() => null);
    const reply = files === null ? { status: 0 } : await upload(files);
    set(null);
    if (done(reply, 'saved') && Number.isInteger(reply.body.face?.photo)) {
      saved(view.key, reply.body.face, files);
      if (sheet === view) closeSheet();
      return;
    }
    // Its sheet was closed meanwhile: a newer one is not the place to say it.
    if (sheet !== view) return tell(lineOf(reply));
    (crop === own ? own : view).line.textContent = lineOf(reply);
  };

  const openCrop = (source) => {
    source.setAttribute('class', 'pcrop-img');
    source.setAttribute('aria-hidden', 'true');
    const close = make('button', { type: 'button', class: 'pv-b pv-x', 'aria-label': 'Close' }, glyph('close', 24));
    const hole = make('span', { class: 'pcrop-hole', 'aria-hidden': 'true' });
    const stage = make('div', { class: 'pcrop-stage', tabindex: '0', role: 'group', 'aria-label': 'Move the photo' }, source, hole);
    const smaller = make('button', { type: 'button', class: 'pcrop-z', 'aria-label': 'Smaller' }, glyph('minus', 22));
    const slider = make('input', { type: 'range', min: '1', max: String(MAX_ZOOM), step: '0.01', 'aria-label': 'Zoom' });
    const larger = make('button', { type: 'button', class: 'pcrop-z', 'aria-label': 'Larger' }, glyph('plus', 22));
    const line = make('p', { class: 'pline', role: 'alert' });
    const save = make('button', { type: 'button', class: 'primary' }, 'Save');
    const foot = make('div', { class: 'pcrop-foot' }, make('div', { class: 'pcrop-zoom' }, smaller, slider, larger), line, save);
    const node = make('div', { class: 'pcrop', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Move and zoom' }, close, stage, foot);
    const watch = globalThis.ResizeObserver === undefined ? null : new globalThis.ResizeObserver(place);
    crop = { node, source, hole, slider, line, save, watch, at: { zoom: 1, x: source.width / 2, y: source.height / 2 } };

    close.addEventListener('click', () => closeCrop());
    save.addEventListener('click', () => void savePhoto());
    smaller.addEventListener('click', () => busy === null && zoomTo(crop.at.zoom / ZOOM_STEP));
    larger.addEventListener('click', () => busy === null && zoomTo(crop.at.zoom * ZOOM_STEP));
    // Held where it was while the photo is on its way.
    slider.addEventListener('input', () => (busy === null ? zoomTo(Number(slider.value)) : place()));
    node.addEventListener('keydown', keyed);
    gestures(stage);
    // The page's own handlers hear nothing of it: the side menu takes every field's words for its list.
    for (const type of ['pointerdown', 'click', 'input', 'change']) node.addEventListener(type, (event) => event.stopPropagation());

    root.append(node);
    sheet.frame.layer.inert = true;
    keepsVertical(webApp, true, 'crop');
    watch?.observe(hole);
    place();
    moved();
    close.focus({ preventScroll: true });
  };

  // The sheet.

  const shownOptions = () => sheet.options.filter((option) => option.parentNode !== null && !option.hidden);

  /** Marks the chosen avatar; Tab comes to it, or to the first where none is chosen. */
  const mark = () => {
    if (sheet === null) return;
    const shown = shownOptions();
    const at = shown.find((option) => option.dataset.id === sheet.chosen) ?? shown[0];
    for (const option of sheet.options) {
      option.setAttribute('aria-checked', String(option.dataset.id === sheet.chosen));
      option.setAttribute('tabindex', option === at ? '0' : '-1');
    }
  };

  const drawPreview = () => {
    const { shown, chosen, current } = sheet;
    if (chosen !== null && chosen !== current) shown.replaceChildren(make('img', { src: faceSrc(chosen), alt: '' }));
    else preview(shown);
  };

  const choose = (key) => {
    if (busy !== null) return;
    sheet.chosen = key;
    sheet.line.textContent = '';
    mark();
    drawPreview();
  };

  /** More of the avatars above or below: that edge fades. */
  const fade = () => {
    if (sheet === null) return;
    const { scroll } = sheet;
    scroll.classList.toggle('pmore-up', scroll.scrollTop > 0);
    scroll.classList.toggle('pmore-down', scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 1);
  };

  /** An avatar shows once its file is there, and one whose file does not come is left out. */
  const option = ([key, name]) => {
    const node = make('button', { type: 'button', class: 'popt', role: 'radio', 'aria-label': name, 'aria-checked': 'false', tabindex: '-1', 'data-id': key });
    node.hidden = true;
    const image = make('img', { src: faceSrc(key), alt: '' });
    const settled = () => {
      mark();
      fade();
    };
    image.addEventListener('load', () => {
      node.hidden = false;
      settled();
    });
    image.addEventListener('error', () => {
      node.remove();
      settled();
    });
    node.append(make('span', { class: 'ppface' }, image), make('b', { 'aria-hidden': 'true' }, glyph('tick', 14)));
    node.addEventListener('click', () => choose(key));
    return node;
  };

  const arrows = (event) => {
    const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -ACROSS, ArrowDown: ACROSS }[event.key];
    if (steps === undefined || busy !== null) return;
    const shown = shownOptions();
    const at = shown.indexOf(event.target.closest('button'));
    if (at < 0) return;
    event.preventDefault();
    const next = shown[at + steps];
    if (next === undefined) return;
    choose(next.dataset.id);
    next.focus({ preventScroll: true });
    next.scrollIntoView?.({ block: 'nearest' });
  };

  function closeSheet({ exit, refocus = true } = {}) {
    if (sheet === null) return;
    closeCrop({ refocus: false });
    const was = sheet;
    sheet = null;
    was.frame.leave(exit);
    moved();
    if (refocus) was.from()?.focus({ preventScroll: true });
  }

  const saveAvatar = async () => {
    const view = sheet;
    if (busy !== null || view === null) return;
    if (view.chosen === null || view.chosen === view.current) return closeSheet();
    view.line.textContent = '';
    set('avatar');
    const reply = await api.routine('picture_avatar', { avatar: view.chosen });
    set(null);
    if (done(reply, 'saved')) {
      saved(view.key, reply.body.face);
      if (sheet === view) closeSheet();
    } else if (sheet === view) view.line.textContent = lineOf(reply);
    else tell(lineOf(reply));
  };

  const removeOwn = async () => {
    const view = sheet;
    if (busy !== null || view === null) return;
    view.line.textContent = '';
    set('remove');
    const reply = await api.routine('picture_remove', {});
    set(null);
    if (done(reply, 'removed')) {
      saved(view.key, null);
      if (sheet === view) closeSheet();
    } else if (sheet === view) view.line.textContent = lineOf(reply, 'Couldn’t remove. Try again');
    else tell(lineOf(reply, 'Couldn’t remove. Try again'));
  };

  const take = async (input) => {
    const view = sheet;
    const file = input.files?.[0];
    input.value = '';
    if (file === undefined || busy !== null) return;
    view.line.textContent = '';
    set('read');
    const source = await opened(file);
    set(null);
    if (sheet !== view) return;
    if (source === null) view.line.textContent = OPEN_FAILED;
    else openCrop(source);
  };

  /** Opens the sheet of one's own picture; `from()` gives the control the focus returns to. */
  const open = ({ key, face }, from) => {
    if (sheet !== null) return;
    const current = typeof face?.avatar === 'string' ? face.avatar : null;
    const shown = make('span', { class: 'ppface pprev', 'aria-hidden': 'true' });
    const input = make('input', { type: 'file', accept: 'image/*', class: 'pfile', tabindex: '-1', 'aria-hidden': 'true' });
    const upload = make('button', { type: 'button', class: 'pupload' }, glyph('camera', 20), 'Upload photo');
    const remove = face === null ? null : make('button', { type: 'button', class: 'premove' }, 'Remove');
    const options = AVATARS.map(option);
    const grid = make('div', { class: 'pgrid', role: 'radiogroup', 'aria-label': 'Pictures' }, ...options);
    const scroll = make('div', { class: 'pscroll' }, grid);
    const line = make('p', { class: 'pline', role: 'alert' });
    const save = make('button', { type: 'button', class: 'primary' }, 'Save');
    const acts = make('div', { class: 'pacts' }, upload, ...(remove === null ? [] : [remove]), input);
    const content = make('div', { class: 'pbody' }, shown, acts, scroll, line, save);
    const frame = sheetFrame({ root, title: 'Your picture', content, reduced, webApp, cls: 'pics', close: (exit) => closeSheet({ exit }) });
    sheet = { key, current, chosen: current, from, frame, shown, upload, remove, options, scroll, line, save };

    upload.addEventListener('click', () => input.click());
    input.addEventListener('change', () => void take(input));
    remove?.addEventListener('click', () => void removeOwn());
    save.addEventListener('click', () => void saveAvatar());
    grid.addEventListener('keydown', arrows);
    scroll.addEventListener('scroll', fade);
    for (const type of ['input', 'change']) frame.layer.addEventListener(type, (event) => event.stopPropagation());

    mark();
    drawPreview();
    lock();
    moved();
    frame.sheet.focus({ preventScroll: true });
  };

  // The question before another person's picture goes.

  const closeAsk = ({ exit, refocus = true } = {}) => {
    if (ask === null) return;
    const was = ask;
    ask = null;
    was.frame.leave(exit);
    moved();
    if (refocus) was.from()?.focus({ preventScroll: true });
  };

  const askRemove = ({ key, name }, from) => {
    if (ask !== null) return;
    const line = make('p', { class: 'ta-too', role: 'status' }, 'Their initials show instead.');
    const keep = make('button', { type: 'button', class: 'mb sec' }, 'Keep');
    const yes = make('button', { type: 'button', class: 'mb dang' }, 'Remove');
    const form = make('div', { class: 'ta-form ta-ask' }, line, make('div', { class: 'ta-actions' }, keep, yes));
    const frame = sheetFrame({ root, title: `Remove ${name}’s picture?`, content: form, reduced, webApp, cls: 'choice ta-dialog ta-question', close: (exit) => closeAsk({ exit }) });
    const view = { frame, from };
    ask = view;
    moved();
    keep.focus({ preventScroll: true });
    keep.addEventListener('click', () => closeAsk());
    yes.addEventListener('click', async () => {
      if (yes.getAttribute('aria-busy') === 'true') return;
      yes.setAttribute('aria-busy', 'true');
      const reply = await api.routine('picture_remove', { person: key });
      yes.removeAttribute('aria-busy');
      if (done(reply, 'removed')) {
        saved(key, null);
        if (ask === view) closeAsk();
      } else if (ask === view) {
        line.textContent = lineOf(reply, 'Couldn’t remove. Try again');
        line.classList.add('warn');
      }
    });
  };

  /** The controls Tab goes round in the upper one of what is open, null while nothing is. */
  const stops = () => {
    if (ask !== null) return ask.frame.stops();
    const within = crop?.node ?? sheet?.frame.sheet;
    if (within === undefined) return null;
    return [...within.querySelectorAll('button, input, [tabindex="0"]')].filter((node) => !node.disabled && !node.hidden && node.getAttribute('tabindex') !== '-1');
  };

  return {
    open,
    askRemove,
    /** Everything of this, as its page is left. */
    close() {
      closeSheet({ refocus: false });
      closeAsk({ refocus: false });
    },
    isOpen: () => sheet !== null || ask !== null,
    stops,
    /** For Telegram's Back and Escape, the upper first. */
    layers: [
      { open: () => crop !== null, close: () => closeCrop() },
      { open: () => sheet !== null, close: () => closeSheet() },
      { open: () => ask !== null, close: () => closeAsk() },
    ],
  };
}
