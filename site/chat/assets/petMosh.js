// Mosh, asleep above the words of an own task list with no open task. After a few breaths he now and then smiles in his
// sleep. A press plays how he is petted, one take from asleep to asleep; a press while it plays changes nothing. tasks.js
// imports this only then. His pictures are eight sheets and pet-mosh.json, which says where their pieces lie and in which
// order they come. Thirty pictures a second; nothing of him is kept once he is stopped.

const PLACES = '/app/assets/pet-mosh.json?v=12dcdcae43a2';
/** The first holds all of his sleep. */
const SHEETS = [
  '/app/assets/pet-mosh-0.webp?v=086467c6ed84',
  '/app/assets/pet-mosh-1.webp?v=414f3f685bbd',
  '/app/assets/pet-mosh-2.webp?v=9cb14b9a70f5',
  '/app/assets/pet-mosh-3.webp?v=c185626acdbf',
  '/app/assets/pet-mosh-4.webp?v=873cdc346021',
  '/app/assets/pet-mosh-5.webp?v=45dc7c184a4a',
  '/app/assets/pet-mosh-6.webp?v=627a345948fb',
  '/app/assets/pet-mosh-7.webp?v=1bc2288bce63',
];
const PICTURE_MS = 1000 / 30;
/** Pressed in the middle of a breath or of a smile, he first ends it, this many pictures at a time. */
const HURRY = 3;
/** With less motion one smiling picture of the take shows, for this long. */
const SMILE = 100;
const STILL = 60;
/** How long the smile in his sleep stays, in pictures. */
const HOLD = 45;

/**
 * Loads his pictures into `host` and says with `came` whether they are there. `covered()` tells whether a page lies over
 * him, `random` picks after how many breaths he smiles next. Returns `stop`, which takes him away, and `look`, to be
 * called when a page over him came or went.
 */
export function petMosh({ host, reduced, webApp, came, covered, random = Math.random }) {
  let stopped = false;
  let end = () => {};
  let look = () => {};
  /** Called once the pictures of his petting are in; asleep he shows before that. */
  let awake = () => {};

  // Both answer with a promise whatever happens, so that no failure goes unheard.
  const picture = async (src) => {
    const image = new window.Image();
    image.src = src;
    await image.decode();
    return image;
  };
  const places = async () => {
    const reply = await fetch(PLACES);
    if (!reply.ok) throw new Error('no places');
    return reply.json();
  };

  const start = ({ size, base, movements }, sheets) => {
    const button = document.createElement('button');
    button.setAttribute('class', 'tkpetbtn');
    button.setAttribute('type', 'button');
    button.setAttribute('aria-label', 'Pet Mosh');
    const canvas = document.createElement('canvas');
    canvas.setAttribute('width', String(size));
    canvas.setAttribute('height', String(size));
    canvas.setAttribute('aria-hidden', 'true');
    button.append(canvas);
    const context = canvas.getContext('2d');

    let movement = 'sleep';
    let at = 0;
    let drawn = '';
    let timer = null;
    let inView = true;
    /** The pictures of his petting are in; a press before that is kept until they are. */
    let ready = false;
    let asked = false;
    /** How long the one picture has shown, with less motion. */
    let shown = 0;
    /** Whole breaths until he smiles in his sleep: four to seven. */
    const breaths = () => 4 + Math.floor(random() * 4);
    let left = breaths();
    /** How long the smile has stayed, and whether it is on its way back. */
    let held = 0;
    let back = false;

    const show = (name, picture) => {
      movement = name;
      at = picture;
      const { patches, frames } = movements[name];
      const which = frames[at];
      const next = `${name} ${which}`;
      if (next === drawn) return;
      drawn = next;
      const put = ([sheet, sx, sy, width, height, x, y]) => {
        context.clearRect(x, y, width, height);
        context.drawImage(sheets[sheet], sx, sy, width, height, x, y, width, height);
      };
      context.clearRect(0, 0, size, size);
      put(base);
      if (patches[which] !== null) put(patches[which]);
    };

    const fallAsleep = () => {
      asked = false;
      shown = 0;
      left = breaths();
      show('sleep', 0);
    };

    const dream = () => {
      held = 0;
      back = false;
      show('dream', 0);
    };

    /** One picture further. */
    const tick = () => {
      const { length } = movements[movement].frames;
      if (reduced()) {
        // Nothing moves: he sleeps, smiles for a while, and sleeps.
        if (movement === 'sleep' && ready && asked) show('pet', SMILE);
        shown += 1;
        if (movement === 'pet' && shown < STILL) return;
        fallAsleep();
        halt();
      } else if (movement === 'pet') {
        // The last picture of the take is the first of his sleep.
        if (at + 1 < length) show('pet', at + 1);
        else fallAsleep();
      } else if (movement === 'dream') {
        // Pressed, he goes back the way he came and is petted from picture 0, which all movements share.
        if (asked && at > 0) show('dream', Math.max(0, at - HURRY));
        else if (asked) show('pet', 1);
        else if (!back && at + 1 < length) show('dream', at + 1);
        else if (!back && ++held < HOLD) return;
        else {
          back = true;
          if (at > 1) show('dream', at - 1);
          else fallAsleep();
        }
      } else if (!ready || !asked) {
        const next = (at + 1) % length;
        // A smile starts where a breath ends, and only with all his pictures in.
        if (next === 0 && ready && --left === 0) dream();
        else show('sleep', next);
      } else if (at === 0) show('pet', 1);
      else if (at < length / 2) show('sleep', Math.max(0, at - HURRY));
      else show('sleep', at + HURRY < length ? at + HURRY : 0);
    };

    const halt = () => {
      window.clearInterval(timer);
      timer = null;
    };
    /** The pictures run only while he can be seen. */
    const run = () => {
      const seen = inView && !covered() && document.visibilityState !== 'hidden' && webApp?.isActive !== false;
      if (!seen) halt();
      else if (timer === null && !(reduced() && movement === 'sleep' && !(ready && asked))) timer = window.setInterval(tick, PICTURE_MS);
    };

    button.addEventListener('click', () => {
      asked = true;
      run();
    });
    awake = () => {
      ready = true;
      run();
    };
    button.addEventListener('contextmenu', (event) => event.preventDefault());

    show('sleep', 0);
    host.replaceChildren(button);
    const watcher = window.IntersectionObserver === undefined ? null : new window.IntersectionObserver((entries) => {
      inView = entries.at(-1).isIntersecting;
      run();
    });
    watcher?.observe(button);
    document.addEventListener('visibilitychange', run);
    webApp?.onEvent?.('activated', run);
    webApp?.onEvent?.('deactivated', run);
    look = run;
    end = () => {
      halt();
      watcher?.disconnect();
      document.removeEventListener('visibilitychange', run);
      webApp?.offEvent?.('activated', run);
      webApp?.offEvent?.('deactivated', run);
      button.remove();
    };
    run();
  };

  const load = async () => {
    const [first, ...others] = SHEETS;
    const [described, asleep] = await Promise.all([places(), picture(first)]);
    if (stopped) return;
    const sheets = [asleep];
    start(described, sheets);
    came(true);
    // The rest is many times as large. Without it he goes on sleeping.
    const rest = await Promise.all(others.map(picture)).catch(() => null);
    if (stopped || rest === null) return;
    sheets.push(...rest);
    awake();
  };
  // Whatever fails, the page stays as it is without him.
  load().catch(() => {
    if (stopped) return;
    end();
    came(false);
  });

  return {
    look: () => {
      if (!stopped) look();
    },
    stop: () => {
      stopped = true;
      end();
    },
  };
}
