// Mosh, asleep above the words of an own task list with no open task. A press plays how he is petted: he wakes, leans
// from side to side, stretches and falls asleep; a press while he is awake sends him back to sleep. tasks.js imports
// this only then. His pictures are four sheets and pet-mosh.json, which says for each movement where its pieces lie and
// in which order they come. Thirty pictures a second; nothing of him is kept once he is stopped.

const PLACES = '/app/assets/pet-mosh.json?v=818120940f3c';
const SHEETS = {
  sleep: '/app/assets/pet-mosh-sleep.webp?v=f9d8e3499199',
  wake: '/app/assets/pet-mosh-wake.webp?v=572526f83d0d',
  lean: '/app/assets/pet-mosh-lean.webp?v=be34e11c8b9e',
  enough: '/app/assets/pet-mosh-enough.webp?v=5eb81cc6ab7f',
};
const PICTURE_MS = 1000 / 30;
/** Of the 29 stills of `lean`, the one in the middle; they run from far left, 0, to far right. */
const MIDDLE = 14;
/** Twice from side to side, in pictures. */
const ROUND = 72;
const LEANING = 2 * ROUND;
/** Sent back to sleep, he goes a sixth of the way to the middle with each picture, so he settles softly. */
const EASE = 6;
/** With less motion one still shows this long. */
const STILL = 60;

/**
 * Loads his pictures into `host` and says with `came` whether they are there. `covered()` tells whether a page lies over
 * him. Returns `stop`, which takes him away, and `look`, to be called when a page over him came or went.
 */
export function petMosh({ host, reduced, webApp, came, covered }) {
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

  const start = ({ size, movements }, sheets) => {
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
    /** The picture of the movement; for `lean` the still. */
    let at = 0;
    let drawn = '';
    /** How long he has leaned, in pictures. */
    let leaned = 0;
    /** A press sent him back to sleep; the next one wakes him again. */
    let leaving = false;
    let timer = null;
    let inView = true;
    /** The pictures of his petting are in; a press before that is kept until they are. */
    let ready = false;
    let asked = false;

    const draw = () => {
      const { base, patches, frames } = movements[movement];
      const which = frames[at];
      const next = `${movement} ${which}`;
      if (next === drawn) return;
      drawn = next;
      const put = ([sx, sy, width, height, x, y]) => context.drawImage(sheets[movement], sx, sy, width, height, x, y, width, height);
      context.clearRect(0, 0, size, size);
      put(base);
      const patch = patches[which];
      if (patch === null) return;
      context.clearRect(patch[4], patch[5], patch[2], patch[3]);
      put(patch);
    };

    const show = (name, picture) => {
      movement = name;
      at = picture;
      draw();
    };

    const fallAsleep = () => {
      leaving = false;
      leaned = 0;
      show('sleep', 0);
    };

    /** One picture further. */
    const tick = () => {
      const { frames } = movements[movement];
      if (reduced()) {
        // Only a still shows, and nothing changes while he sleeps.
        leaned += 1;
        if (movement === 'sleep' || leaned >= STILL) {
          fallAsleep();
          halt();
        }
      } else if (movement === 'sleep') show('sleep', (at + 1) % frames.length);
      else if (movement === 'enough') {
        // Sent to sleep while he stretches, he does the rest at twice the pace.
        const next = at + (leaving ? 2 : 1);
        if (next >= frames.length) fallAsleep();
        else show('enough', next);
      } else if (movement === 'wake') {
        // He falls asleep again the way he woke.
        if (leaving) {
          if (at === 0) fallAsleep();
          else show('wake', at - 1);
        } else if (at + 1 < frames.length) show('wake', at + 1);
        else show('lean', MIDDLE);
      } else if (leaving) {
        if (at === MIDDLE) show('wake', movements.wake.frames.length - 1);
        else show('lean', at + Math.sign(MIDDLE - at) * Math.ceil(Math.abs(MIDDLE - at) / EASE));
      } else {
        leaned += 1;
        if (leaned > LEANING) show('enough', 0);
        else show('lean', Math.round(MIDDLE - MIDDLE * Math.sin((2 * Math.PI * leaned) / ROUND)));
      }
    };

    const halt = () => {
      window.clearInterval(timer);
      timer = null;
    };
    /** The pictures run only while he can be seen. */
    const run = () => {
      const seen = inView && !covered() && document.visibilityState !== 'hidden' && webApp?.isActive !== false;
      if (!seen) halt();
      else if (timer === null && !(movement === 'sleep' && reduced())) timer = window.setInterval(tick, PICTURE_MS);
    };

    const press = () => {
      if (!ready) asked = !asked;
      else if (movement === 'sleep') {
        if (reduced()) show('lean', 0);
        else show('wake', 0);
      } else if (reduced()) fallAsleep();
      else leaving = !leaving;
      run();
    };
    button.addEventListener('click', press);
    awake = () => {
      ready = true;
      if (asked) press();
    };
    button.addEventListener('contextmenu', (event) => event.preventDefault());

    draw();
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
    const sheets = {};
    const [described] = await Promise.all([places(), picture(SHEETS.sleep).then((image) => (sheets.sleep = image))]);
    if (stopped) return;
    start(described, sheets);
    came(true);
    // The rest is three times as large. Without it he goes on sleeping.
    const rest = Object.keys(SHEETS).filter((name) => name !== 'sleep');
    const images = await Promise.all(rest.map((name) => picture(SHEETS[name]))).catch(() => null);
    if (stopped || images === null) return;
    rest.forEach((name, index) => (sheets[name] = images[index]));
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
