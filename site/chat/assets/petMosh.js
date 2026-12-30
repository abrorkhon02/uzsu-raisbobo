// Mosh, asleep above the words of an own task list with no open task, to be stroked. tasks.js imports this only then.
// His pictures are four sheets and pet-mosh.json, which says for each movement where its pieces lie and in which order
// they come. Thirty pictures a second; nothing of him is kept once he is stopped.

const PLACES = '/app/assets/pet-mosh.json?v=71c2e64ff4d1';
const SHEETS = {
  sleep: '/app/assets/pet-mosh-sleep.webp?v=eac38639f88b',
  wake: '/app/assets/pet-mosh-wake.webp?v=aff42c7387fe',
  lean: '/app/assets/pet-mosh-lean.webp?v=da212c08a030',
  enough: '/app/assets/pet-mosh-enough.webp?v=b45d31856260',
};
const PICTURE_MS = 1000 / 30;
/** Of the stills of `lean`, the one in the middle; they run from far left, 0, to far right. */
const MIDDLE = 14;
const STILLS = 29;
/** Counted in pictures: a finger gone this long, and this much stroking in one go, are enough. */
const AWAY = 45;
const STROKED = 240;
/** What the keyboard does: far left, then far right, each held a moment, longer where nothing moves in between. */
const KEYS = [0, STILLS - 1];
const HELD = 12;
const HELD_STILL = 30;
/** He goes a sixth of the way to the finger with each picture, so he follows quickly and settles softly. */
const EASE = 6;
/** A press that has moved this far is a stroke; a finger must go sideways, since up and down scrolls the page. */
const SLOP_PX = 6;

/**
 * Loads his pictures into `host` and says with `came` whether they are there. `covered()` tells whether a page lies over
 * him. Returns `stop`, which takes him away, and `look`, to be called when a page over him came or went.
 */
export function petMosh({ host, reduced, webApp, came, covered }) {
  let stopped = false;
  let end = () => {};
  let look = () => {};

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
    button.setAttribute('aria-label', 'Stroke Mosh');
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
    /** The still a finger or the keyboard asks for. */
    let target = MIDDLE;
    let touching = false;
    /** He had enough under a finger that is still down: it has to be lifted before it counts again. */
    let spent = false;
    let stroked = 0;
    let away = 0;
    let leaving = false;
    /** The stills the keyboard still has to go to, or null while a finger leads. */
    let keys = null;
    let held = 0;
    let from = null;
    let timer = null;
    let inView = true;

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
      stroked = 0;
      away = 0;
      keys = null;
      show('sleep', 0);
    };

    /** One picture further. */
    const tick = () => {
      // With less motion only stills show: he neither breathes, wakes nor stretches.
      const still = reduced();
      if (movement === 'sleep') {
        if (!still) show('sleep', (at + 1) % movements.sleep.frames.length);
      } else if (movement === 'enough') {
        if (still || at + 1 >= movements.enough.frames.length) fallAsleep();
        else show('enough', at + 1);
      } else {
        if (touching) {
          stroked += 1;
          away = 0;
        } else if (keys === null) away += 1;
        if (!leaving && (stroked >= STROKED || away >= AWAY)) {
          leaving = true;
          spent = touching;
          touching = false;
          target = MIDDLE;
        }
        if (movement === 'wake') {
          if (!still && at + 1 < movements.wake.frames.length) show('wake', at + 1);
          else show('lean', still ? target : MIDDLE);
        } else if (leaving && still) fallAsleep();
        else if (at !== target) show('lean', still ? target : at + Math.sign(target - at) * Math.ceil(Math.abs(target - at) / EASE));
        else if (leaving) show('enough', 0);
        else if (keys !== null) {
          held += 1;
          if (held < (still ? HELD_STILL : HELD)) return;
          held = 0;
          keys.shift();
          if (keys.length > 0) target = keys[0];
          else {
            leaving = true;
            target = MIDDLE;
          }
        }
      }
      // With less motion nothing changes while he sleeps.
      if (movement === 'sleep' && reduced()) halt();
    };

    const halt = () => {
      window.clearInterval(timer);
      timer = null;
    };
    /** The pictures run only while he can be seen. */
    const run = () => {
      const seen = inView && !covered() && document.visibilityState !== 'hidden' && webApp?.isActive !== false;
      if (!seen) {
        touching = false;
        halt();
      } else if (timer === null && !(movement === 'sleep' && reduced())) timer = window.setInterval(tick, PICTURE_MS);
    };

    const wake = () => {
      stroked = 0;
      away = 0;
      held = 0;
      leaving = false;
      if (reduced()) show('lean', target);
      else show('wake', 0);
      run();
    };

    button.addEventListener('pointerdown', (event) => {
      spent = false;
      from = { x: event.clientX, y: event.clientY };
    });
    button.addEventListener('pointermove', (event) => {
      // A mouse that only passes over him does nothing.
      if ((event.buttons & 1) === 0) return;
      const box = button.getBoundingClientRect();
      const { clientX: x, clientY: y } = event;
      // A finger stays with what it was put down on, so leaving him is seen here.
      if (x < box.left || x > box.right || y < box.top || y > box.bottom) return void (touching = false);
      if (from === null) return void (from = { x, y });
      if (spent || leaving) return;
      const under = Math.min(STILLS - 1, Math.max(0, Math.floor(((x - box.left) / box.width) * STILLS)));
      if (!touching) {
        const across = Math.abs(x - from.x);
        const down = Math.abs(y - from.y);
        if (movement === 'sleep' && (Math.max(across, down) < SLOP_PX || (event.pointerType !== 'mouse' && across <= down))) return;
        touching = true;
      }
      keys = null;
      target = under;
      if (movement === 'sleep') wake();
      else if (movement === 'lean' && reduced()) show('lean', target);
    });
    const lifted = () => {
      touching = false;
      spent = false;
      from = null;
    };
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) button.addEventListener(type, lifted);
    button.addEventListener('contextmenu', (event) => event.preventDefault());
    button.addEventListener('click', (event) => {
      // Enter, Space and a screen reader's press; a finger or the mouse strokes instead.
      if (event.detail !== 0 || movement !== 'sleep') return;
      keys = [...KEYS];
      target = keys[0];
      wake();
    });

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
    const names = Object.keys(SHEETS);
    const [described, ...images] = await Promise.all([places(), ...names.map((name) => picture(SHEETS[name]))]);
    if (stopped) return;
    start(described, Object.fromEntries(names.map((name, index) => [name, images[index]])));
    came(true);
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
