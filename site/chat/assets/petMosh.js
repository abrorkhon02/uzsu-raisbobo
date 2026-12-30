// Mosh, asleep above the words of an own task list with no open task. A press plays how he is petted, one take from
// asleep to asleep; a press while it plays changes nothing. tasks.js imports this only then. His pictures are six sheets
// and pet-mosh.json, which says where their pieces lie and in which order they come. Thirty pictures a second; nothing
// of him is kept once he is stopped.

const PLACES = '/app/assets/pet-mosh.json?v=313bcb7c654a';
/** The first holds all of his sleep. */
const SHEETS = [
  '/app/assets/pet-mosh-0.webp?v=1f281446a714',
  '/app/assets/pet-mosh-1.webp?v=d37da7917b8c',
  '/app/assets/pet-mosh-2.webp?v=39e28931e4e0',
  '/app/assets/pet-mosh-3.webp?v=41493b42d365',
  '/app/assets/pet-mosh-4.webp?v=0cfbce9dfb55',
  '/app/assets/pet-mosh-5.webp?v=d996cfab6bce',
];
const PICTURE_MS = 1000 / 30;
/** Pressed in the middle of a breath, he first ends it, this many pictures at a time. */
const HURRY = 3;
/** With less motion one smiling picture of the take shows, for this long. */
const SMILE = 65;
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
      show('sleep', 0);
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
      } else if (!ready || !asked) show('sleep', (at + 1) % length);
      else if (at === 0) show('pet', 1);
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
    // The rest is four times as large. Without it he goes on sleeping.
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
