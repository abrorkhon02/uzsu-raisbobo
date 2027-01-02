// Voice messages in the chat: the recording of the microphone, the pill it runs in, the bubble it becomes, its player
// and the one upload request. The chat only wires these together.

import { el, icon } from './common.js?v=d2b1d9a14eb6';
import { pillMotion } from './motion.js?v=3b9f05f6c709';

/** The types asked for, in this order; the first one the browser records is used. */
export const VOICE_TYPES = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'];
export const VOICE_BITS = 32_000;
/** Recording stops by itself here, short of the server's 300 seconds. */
export const MAX_VOICE_MS = 295_000;
export const MIN_VOICE_MS = 1000;
/** A track muted for longer than this ends the recording; a shorter interruption passes. */
const MUTE_GRACE_MS = 1000;

const TICK_MS = 100;
/** How long a stopped recorder has to hand over its last part. */
const FINISH_WAIT_MS = 3000;
/** An upload without an answer for this long counts as a lost connection. */
const UPLOAD_LIMIT_MS = 160_000;
/** The live bars, one to every so many pixels of the pill; the count stands in where the width is not known. */
const LIVE_BARS = 34;
const LIVE_PITCH = 7;
const MAX_LIVE_BARS = 200;
const LOWEST_BAR = 4;
const HIGHEST_BAR = 28;
/** What the live bars show, in decibels: below the first a room is silent, at the second a voice is close and loud. */
const QUIET_DB = -52;
const LOUD_DB = -8;
const SENT_BARS = 28;
/** The live bars of a reader who asked for reduced motion: a fixed shape that never moves. */
const STILL_BARS = [8, 9, 14, 19, 12, 8, 15, 22, 17, 10, 8, 12, 20, 24, 15, 9, 8];
const SEEK_SECONDS = 2;

/** A kept microphone nobody recorded with for this long is let go. */
const KEPT_MS = 10 * 60_000;

/** The one opened microphone kept between two recordings: its stream, whether a recording has it, and how to let it go. */
let kept = null;

const usable = (stream) => stream.getTracks().every((track) => track.readyState !== 'ended' && track.muted !== true);
const stopTracks = (stream) => stream.getTracks().forEach((track) => track.stop());

/**
 * The microphone for one recording: `stream`, `reused` for one kept from before, `done()` once the recording has ended.
 * Telegram for Android asks its own question at every `getUserMedia` and remembers no answer, so there the stream stays
 * open with its track disabled, which hears nothing. It is let go when the page is hidden, left or minimised, when the
 * track ends or stays muted and after KEPT_MS without a recording. Everywhere else it is stopped at once.
 */
async function takeMicrophone() {
  if (kept !== null && !kept.busy && !usable(kept.stream)) kept.drop();
  const held = kept !== null && !kept.busy ? kept : null;
  if (held !== null) {
    held.use();
    return { stream: held.stream, reused: true, done: held.done };
  }
  const stream = await globalThis.navigator.mediaDevices.getUserMedia({ audio: true });
  if (globalThis.Telegram?.WebApp?.platform !== 'android' || kept !== null) return { stream, reused: false, done: () => stopTracks(stream) };
  const made = keep(stream);
  return { stream, reused: false, done: made.done };
}

function keep(stream) {
  let idle = 0;
  let muted = 0;
  /** The page went away while a recording had the microphone: it is let go once that has ended. */
  let gone = false;
  const holder = { stream, busy: true };
  const enable = (on) => {
    for (const track of stream.getTracks()) track.enabled = on;
  };
  const away = () => {
    if (holder.busy) gone = true;
    else holder.drop();
  };
  const hiddenNow = () => document.visibilityState === 'hidden' && away();
  const ended = () => !holder.busy && holder.drop();
  const onMute = () => {
    window.clearTimeout(muted);
    muted = window.setTimeout(ended, MUTE_GRACE_MS);
  };
  const onUnmute = () => window.clearTimeout(muted);
  holder.use = () => {
    holder.busy = true;
    window.clearTimeout(idle);
    enable(true);
  };
  holder.drop = () => {
    if (kept === holder) kept = null;
    window.clearTimeout(idle);
    window.clearTimeout(muted);
    document.removeEventListener('visibilitychange', hiddenNow);
    globalThis.removeEventListener?.('pagehide', away);
    globalThis.Telegram.WebApp.offEvent?.('deactivated', away);
    stopTracks(stream);
  };
  holder.done = () => {
    holder.busy = false;
    if (gone || !usable(stream) || document.visibilityState === 'hidden') return holder.drop();
    enable(false);
    idle = window.setTimeout(holder.drop, KEPT_MS);
  };
  for (const track of stream.getTracks()) {
    track.addEventListener('ended', ended);
    track.addEventListener('mute', onMute);
    track.addEventListener('unmute', onUnmute);
  }
  document.addEventListener('visibilitychange', hiddenNow);
  globalThis.addEventListener?.('pagehide', away);
  // A minimised Mini App is put away too, and may still count as visible.
  globalThis.Telegram.WebApp.onEvent?.('deactivated', away);
  kept = holder;
  return holder;
}

/** The type this browser records in, null when it cannot record: then there is no microphone button. */
export function voiceType() {
  const Recorder = globalThis.MediaRecorder;
  if (typeof Recorder !== 'function' || typeof globalThis.navigator?.mediaDevices?.getUserMedia !== 'function') return null;
  return VOICE_TYPES.find((type) => Recorder.isTypeSupported?.(type) === true) ?? null;
}

export const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** The loudest sample of each part of the recording, in six steps of its own loudest one. */
function barsOf(levels) {
  const top = Math.max(0.0125, ...levels);
  return Array.from({ length: SENT_BARS }, (_, at) => {
    const from = Math.floor((at * levels.length) / SENT_BARS);
    const part = levels.slice(from, Math.max(from + 1, Math.floor(((at + 1) * levels.length) / SENT_BARS)));
    return 1 + Math.round((Math.max(0, ...part) / top) * 5);
  });
}

/** The height of a live bar: loudness is heard in decibels, so a quiet voice moves the bars as well as a loud one. */
export function liveBar(level) {
  const heard = level <= 0 ? 0 : (20 * Math.log10(level) - QUIET_DB) / (LOUD_DB - QUIET_DB);
  return LOWEST_BAR + Math.round(Math.min(1, Math.max(0, heard)) * (HIGHEST_BAR - LOWEST_BAR));
}

/** Resolves once the frame now due has been painted. */
const nextFrame = () => new Promise((resolve) => globalThis.requestAnimationFrame(() => window.setTimeout(resolve, 0)));

/** The level of the microphone since the last read, 0 to 1; always 0 where the browser offers no analyser. */
function levelMeter() {
  let context = null;
  let source = null;
  let analyser = null;
  let samples = null;
  // Made on the tap itself: a context made once the permission question is answered stays asleep on iOS.
  try {
    const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    context = Context === undefined ? null : new Context();
    void context?.resume?.()?.catch?.(() => {});
  } catch {
    context = null;
  }
  return {
    listen(stream) {
      try {
        analyser = context.createAnalyser();
        // About one tick of sound, so that no syllable falls between two reads.
        analyser.fftSize = 4096;
        // Held here: a source nobody refers to may be collected while it plays.
        source = context.createMediaStreamSource(stream);
        source.connect(analyser);
        samples = new Uint8Array(analyser.fftSize);
      } catch {
        analyser = null;
      }
    },
    read() {
      if (analyser === null) return 0;
      // The permission question may have put the context to sleep.
      if (context.state === 'suspended') void context.resume().catch(() => {});
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) sum += ((sample - 128) / 128) ** 2;
      return Math.min(1, Math.sqrt(sum / samples.length));
    },
    close() {
      void context?.close?.()?.catch?.(() => {});
      context = null;
      source = null;
      analyser = null;
    },
  };
}

/**
 * Asks for the microphone and records it; rejects when there is none to be had. The recording stops by itself at
 * MAX_VOICE_MS, when the page is hidden or left, when the system ends the track and when it keeps it muted, and keeps
 * what it has.
 * Stopping gives the microphone back (takeMicrophone). `onTick(level, ms)` runs while it records, `onStop` once when
 * it stops.
 */
export async function openRecording(type, { onTick, onStop, meter = levelMeter() }) {
  let microphone = null;
  const release = () => {
    microphone?.done();
    microphone = null;
    meter.close();
  };
  let recorder;
  const chunks = [];
  const begin = async () => {
    microphone = await takeMicrophone();
    recorder = new globalThis.MediaRecorder(microphone.stream, { mimeType: type, audioBitsPerSecond: VOICE_BITS });
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    // Parts every second, so what was said before a mute is already here.
    recorder.start(1000);
  };
  try {
    try {
      await begin();
    } catch (error) {
      if (microphone?.reused !== true) throw error;
      // The kept microphone turned out dead: it is let go and asked for once more.
      stopTracks(microphone.stream);
      microphone.done();
      await begin();
    }
  } catch (error) {
    release();
    throw error;
  }
  const { stream } = microphone;
  meter.listen(stream);
  const started = Date.now();
  const levels = [];
  let length = null;
  let timer = 0;
  let muted = 0;
  let ended;
  const done = new Promise((resolve) => {
    ended = resolve;
  });
  const onHidden = () => {
    if (document.visibilityState === 'hidden') stop();
  };
  function stop() {
    if (length !== null) return;
    length = Math.min(MAX_VOICE_MS, Date.now() - started);
    window.clearInterval(timer);
    window.clearTimeout(muted);
    document.removeEventListener('visibilitychange', onHidden);
    globalThis.removeEventListener?.('pagehide', stop);
    // A kept microphone serves the next recording, which must not hear from this one.
    for (const track of stream.getTracks()) for (const [event, listener] of listening) track.removeEventListener?.(event, listener);
    if (recorder.state === 'inactive') ended();
    else recorder.stop();
    release();
    onStop(length);
  }
  recorder.onstop = () => {
    stop();
    ended();
  };
  recorder.onerror = () => stop();
  const listening = [
    ['ended', stop],
    [
      'mute',
      () => {
        window.clearTimeout(muted);
        muted = window.setTimeout(stop, MUTE_GRACE_MS);
      },
    ],
    ['unmute', () => window.clearTimeout(muted)],
  ];
  for (const track of stream.getTracks()) for (const [event, listener] of listening) track.addEventListener(event, listener);
  document.addEventListener('visibilitychange', onHidden);
  globalThis.addEventListener?.('pagehide', stop);
  timer = window.setInterval(() => {
    const ms = Date.now() - started;
    if (ms >= MAX_VOICE_MS) return stop();
    const level = meter.read();
    levels.push(level);
    onTick(level, ms);
  }, TICK_MS);
  onHidden();
  return {
    elapsed: () => length ?? Date.now() - started,
    stopped: () => length !== null,
    async finish() {
      stop();
      // A recorder that never says it stopped leaves the parts it gave so far, one a second.
      let wait = 0;
      await Promise.race([
        done,
        new Promise((resolve) => {
          wait = window.setTimeout(resolve, FINISH_WAIT_MS);
        }),
      ]);
      window.clearTimeout(wait);
      const recorded = recorder.mimeType || type;
      return { blob: new globalThis.Blob(chunks, { type: recorded }), type: recorded, seconds: Math.max(1, Math.floor(length / 1000)), bars: barsOf(levels) };
    },
    cancel() {
      stop();
      chunks.length = 0;
    },
  };
}

const MIC_LINES = new Map([
  ['NotAllowedError', 'Not allowed'],
  ['SecurityError', 'Not allowed'],
  ['NotFoundError', 'Not found'],
  ['OverconstrainedError', 'Not found'],
]);

/** The line for a microphone that did not open, by the name of its error. */
export const micLine = (name) => MIC_LINES.get(name) ?? 'Couldn’t start';

/**
 * The microphone of the composer and the pill that takes the composer's place while it records. `open()` says whether
 * the composer takes a question at all, `empty()` whether it holds no words of its own (files go with a recording),
 * `ready()` whether a send would go out now.
 */
export function voiceComposer({ nodes: { pill, mic, field, rec, time, wave, send }, reduced, open, empty, ready, opening, started, closed, refused, announce, holding, hold, deliver }) {
  const type = voiceType();
  const swap = pillMotion({ rec, wave, send, reduced });
  /** Stands for the pill on screen, from the tap until it goes; `recording` follows once the microphone is there. */
  let live = null;
  let recording = null;
  let bars = [];
  let levels = [];
  let shown = 0;

  const draw = () => {
    const still = reduced();
    bars.forEach((bar, at) => {
      const height = still ? STILL_BARS[at % STILL_BARS.length] : liveBar(levels[at - bars.length + levels.length] ?? 0);
      bar.style.transform = `scaleY(${Number((height / HIGHEST_BAR).toFixed(3))})`;
    });
  };

  /** As many bars as the pill has room for. */
  const fill = () => {
    const count = Math.floor((wave.clientWidth || 0) / LIVE_PITCH) || LIVE_BARS;
    bars = Array.from({ length: count }, () => document.createElement('i'));
    wave.replaceChildren(...bars);
    draw();
  };

  const sync = () => {
    mic.hidden = type === null || !open() || !empty();
    if (live === null) return;
    if (!open()) return cancel();
    // Nothing can be sent before the microphone runs.
    send.disabled = recording === null || !ready();
  };

  /** Puts the composer back; a focus that was on the pill goes to the microphone, or to the field where that is hidden. */
  const close = ({ shrink }) => {
    const held = rec.contains(document.activeElement);
    live = null;
    recording = null;
    holding(false);
    pill.hidden = false;
    closed();
    rec.classList.remove('starting');
    swap.leave({ shrink });
    sync();
    if (held) (mic.hidden ? field : mic).focus({ preventScroll: true });
  };

  function cancel() {
    if (live === null) return;
    recording?.cancel();
    close({ shrink: true });
  }

  const start = async () => {
    if (live !== null || mic.hidden) return;
    opening();
    const ticket = {};
    live = ticket;
    // Made on the tap itself: a context made once the permission question is answered stays asleep on iOS.
    const meter = levelMeter();
    levels = [];
    shown = 0;
    time.textContent = clock(0);
    rec.classList.remove('stopped');
    rec.classList.add('starting');
    pill.hidden = true;
    swap.grow();
    fill();
    sync();
    const drop = rec.querySelector('button');
    drop.focus({ preventScroll: true });
    // The pill is on screen before the microphone is opened, which can hold the page up.
    await nextFrame();
    if (live !== ticket) return meter.close();
    let made;
    try {
      made = await openRecording(type, {
        meter,
        onTick: (level, ms) => {
          levels = [...levels, level].slice(-MAX_LIVE_BARS);
          if (!reduced()) draw();
          const seconds = Math.floor(ms / 1000);
          if (seconds !== shown) time.textContent = clock((shown = seconds));
        },
        onStop: (ms) => {
          if (live !== ticket) return;
          time.textContent = clock(Math.floor(ms / 1000));
          rec.classList.add('stopped');
        },
      });
    } catch (error) {
      if (live !== ticket) return;
      close({ shrink: true });
      refused(micLine(error?.name), error?.name === 'NotAllowedError');
      return;
    }
    // Cancelled, or the chat locked, while the permission question was open.
    if (live !== ticket) return made.cancel();
    if (!open()) {
      made.cancel();
      return close({ shrink: true });
    }
    recording = made;
    holding(true);
    // What was played during the permission question would be heard by the microphone.
    started();
    time.textContent = clock(Math.floor(made.elapsed() / 1000));
    rec.classList.remove('starting');
    // A page hidden during the permission question has stopped the recording already.
    rec.classList.toggle('stopped', made.stopped());
    sync();
    // The focus moves on to send, unless it was taken elsewhere during the permission question.
    if (!send.disabled && document.activeElement === drop) send.focus({ preventScroll: true });
    announce('Recording');
  };

  const finish = async () => {
    if (recording === null || !ready()) return;
    if (recording.elapsed() < MIN_VOICE_MS) return cancel();
    const taken = recording;
    close({ shrink: false });
    hold();
    let recorded = null;
    try {
      recorded = await taken.finish();
    } catch {
      // Delivered as null: the chat gives the send back and says that nothing was recorded.
    }
    deliver(recorded);
  };

  return { start, cancel, send: finish, sync, active: () => live !== null, running: () => recording !== null && !recording.stopped() };
}

const MARK = /^\[voice message\](?: (.*))?$/;

/** A stored voice message as its words and the caption line before them; null for any other text. */
export function storedVoice(markdown) {
  const lines = markdown.split('\n');
  const at = lines.slice(0, 2).findIndex((line) => MARK.test(line));
  if (at < 0 || (at === 1 && lines[0].startsWith('['))) return null;
  return { caption: lines.slice(0, at).join('\n'), words: [MARK.exec(lines[at])[1] ?? '', ...lines.slice(at + 1)].join('\n').trim() };
}

/** The inside of a voice bubble: a player while the page holds the recording, else the mark of a voice message. */
export function voiceRow(voice) {
  if (voice.url === undefined) {
    return el('div', { class: 'vrow' }, el('span', { class: 'vmark', 'aria-hidden': 'true' }, icon('mic')), el('span', { class: 'vname' }, 'Voice message'));
  }
  return el(
    'div',
    { class: 'vrow' },
    // Both icons stand in the button, so one can cross over into the other.
    el('button', { class: 'play', type: 'button', 'data-action': 'voice-play', 'data-id': voice.key, 'aria-label': 'Play voice message' }, icon('play', 18), icon('pause', 18)),
    el('span', { class: 'vw', role: 'slider', tabindex: '0', 'data-action': 'voice-seek', 'data-id': voice.key, 'aria-label': 'Voice message position' }, ...voice.bars.map((step) => el('i', { class: `b${step}` }))),
    el('span', { class: 'vd' }, clock(voice.seconds)),
  );
}

export const transcriptLine = (words) => el('p', { class: 'tr' }, el('span', { class: 'tr-l' }, 'Transcript'), ` ${words}`);

/**
 * The one player of the chat: starting a recording's playback ends any other. `voiceOf(key)` is null once its bubble is
 * gone; while `blocked()` nothing is played or moved.
 */
export function voicePlayer({ root, voiceOf, blocked, reduced }) {
  let audio = null;
  let current = null;
  let frame = 0;

  /** Fills the bars up to `part` of the whole. The one being passed lights up by degrees; with reduced motion it steps. */
  const fillBars = (wave, part) => {
    const bars = [...wave.children];
    const head = part * bars.length;
    const full = reduced() ? Math.round(head) : Math.floor(head);
    bars.forEach((bar, index) => {
      bar.classList.toggle('p', index < full);
      bar.style.opacity = !reduced() && index === full && head > full ? String(Number((0.45 + 0.55 * (head - full)).toFixed(2))) : '';
    });
  };

  /** While it plays the bars follow every frame; the browser's own ticks are four a second. */
  const sweep = () => {
    frame = 0;
    if (current === null || audio.paused || reduced()) return;
    for (const wave of root.querySelectorAll('[data-action="voice-seek"]')) {
      if (wave.dataset.id === current.key) fillBars(wave, Math.min(current.seconds, audio.currentTime) / current.seconds);
    }
    frame = globalThis.requestAnimationFrame(sweep);
  };

  const paint = () => {
    if (current !== null && voiceOf(current.key) === null) {
      current = null;
      audio.pause();
      audio.removeAttribute?.('src');
    }
    for (const wave of root.querySelectorAll('[data-action="voice-seek"]')) {
      const voice = voiceOf(wave.dataset.id);
      if (voice === null) continue;
      const mine = current?.key === voice.key;
      const at = mine ? Math.min(voice.seconds, audio.currentTime) : 0;
      wave.classList.toggle('on', mine && (at > 0 || !audio.paused));
      fillBars(wave, at / voice.seconds);
      wave.setAttribute('aria-valuemin', '0');
      wave.setAttribute('aria-valuemax', String(voice.seconds));
      wave.setAttribute('aria-valuenow', String(Math.floor(at)));
      wave.setAttribute('aria-valuetext', `${clock(at)} of ${clock(voice.seconds)}`);
    }
    for (const button of root.querySelectorAll('[data-action="voice-play"]')) {
      const playing = current?.key === button.dataset.id && !audio.paused;
      button.setAttribute('aria-label', playing ? 'Pause voice message' : 'Play voice message');
      button.classList.toggle('on', playing);
    }
    if (frame === 0 && current !== null && !audio.paused && !reduced()) frame = globalThis.requestAnimationFrame(sweep);
  };

  const take = (key) => {
    const voice = voiceOf(key);
    if (voice === null || blocked()) return false;
    if (audio === null) {
      audio = new globalThis.Audio();
      for (const type of ['play', 'pause', 'timeupdate']) audio.addEventListener(type, paint);
      audio.addEventListener('ended', () => {
        audio.currentTime = 0;
        paint();
      });
    }
    if (current?.key !== key) {
      audio.pause();
      audio.src = voice.url;
      current = voice;
    }
    return true;
  };

  return {
    paint,
    toggle(key) {
      if (!take(key)) return;
      if (audio.paused) void audio.play()?.catch?.(paint);
      else audio.pause();
      paint();
    },
    /** Moves by two seconds, forwards for 1 and back for -1. */
    seek(key, direction) {
      if (!take(key)) return;
      const to = Math.max(0, Math.min(current.seconds, audio.currentTime + direction * SEEK_SECONDS));
      try {
        audio.currentTime = to;
      } catch {
        // A recording without a seek index may refuse; it is played from the start below.
      }
      if (to > 0 && audio.currentTime === 0 && audio.paused) void audio.play()?.catch?.(paint);
      paint();
    },
    stop() {
      audio?.pause();
    },
  };
}

const REFUSAL_LINES = new Map([
  ['off', 'Rais can’t listen yet'],
  ['too_big', 'Too large to send'],
  ['too_long', 'Over 5 minutes'],
  ['capped', 'Up to 10 voice messages a day'],
  ['budget', 'Can’t listen right now'],
  ['empty', 'No speech in it'],
  ['language', 'Can’t hear that language now. Type it'],
  ['unavailable', 'Voice is off right now. Type it'],
  ['failed', 'Couldn’t listen to it'],
]);
/** The refusals another try of the same recording cannot get past. */
export const FINAL_REFUSALS = new Set(['off', 'too_big', 'too_long', 'capped', 'budget', 'empty', 'language', 'unavailable']);

export const voiceRefusalLine = (reason) => REFUSAL_LINES.get(reason) ?? REFUSAL_LINES.get('failed');

/**
 * Has a recording heard and sends it. Resolves to the { status, body } of the call that ended it, or to { refusal } with
 * the reason the recording was not heard. The words are kept on `voice`; a transcript the server no longer holds is made
 * again once, without a word to the reader.
 */
export async function hearAndSend(api, voice, { clientId, pageId, reply, files, onHeard }) {
  for (let again = false; ; again = true) {
    if (voice.words === undefined) {
      const heard = await api.voice(voice.blob, clientId, voice.type);
      if (heard.status === 422 && heard.body?.state === 'voice_refused') return { refusal: heard.body.reason };
      if (heard.status !== 200 || heard.body?.state !== 'heard' || typeof heard.body.transcript !== 'string') return heard;
      voice.words = heard.body.transcript;
      onHeard();
    }
    const sent = await api.sendVoice(clientId, pageId, reply, ...(files === undefined ? [] : [files]));
    if (again || sent.status !== 409 || sent.body?.state !== 'voice_gone') return sent;
    voice.words = undefined;
  }
}

/** The upload of one recording as raw bytes under the client id its send will carry; status 0 for a network failure. */
export function voiceRequest(initData) {
  return (blob, clientId, type, conversation = null) =>
    new Promise((resolve) => {
      const request = new globalThis.XMLHttpRequest();
      const lost = () => resolve({ status: 0, body: null });
      request.onload = () => {
        let body = null;
        try {
          body = JSON.parse(request.responseText);
        } catch {
          body = null;
        }
        resolve({ status: request.status, body });
      };
      request.onerror = lost;
      request.onabort = lost;
      request.ontimeout = lost;
      try {
        request.open('POST', '/api/chat/voice');
        request.timeout = UPLOAD_LIMIT_MS;
        request.setRequestHeader('content-type', 'application/octet-stream');
        request.setRequestHeader('x-init-data', initData);
        request.setRequestHeader('x-client-id', clientId);
        request.setRequestHeader('x-voice-type', type);
        if (conversation !== null) request.setRequestHeader('x-conversation', conversation);
        request.send(blob);
      } catch {
        lost();
      }
    });
}
