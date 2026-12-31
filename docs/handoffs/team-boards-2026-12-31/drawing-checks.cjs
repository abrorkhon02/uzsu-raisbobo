// Drives the drawing in headless Chromium by mouse, keys and touch, takes a picture of every state and checks the rules on each.
// The widths and themes run side by side. Usage: node shots.js [filter of picture names]; DRAWING=file checks another drawing.
const path = require('path');
const os = require('os');
const fs = require('fs');
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const dir = __dirname;
const url = 'file://' + path.resolve(dir, process.env.DRAWING || 'drawing.html');
const only = process.argv[2] || '';
const problems = [];
let passed = 0;
const ok = (cond, what) => { if (cond) passed += 1; else problems.push('FAIL ' + what); };

let browser;
const open = async (w, h, hash, touch = false, reducedMotion = 'reduce') => {
  const context = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch, reducedMotion });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(`console ${w} ${hash}: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`pageerror ${w} ${hash}: ${e.message}`));
  await page.goto(url + '#' + hash);
  return page;
};
const check = async (page, name) => {
  const found = await page.evaluate(() => {
    const out = [];
    if (document.documentElement.scrollWidth > innerWidth) out.push('page scrolls sideways');
    const coarse = matchMedia('(pointer:coarse)').matches;
    const small = new Set(); const tight = new Set(); const cut = new Set(); const faint = new Set();
    const rgb = (c) => { const cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true }); cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); return cv.getImageData(0, 0, 1, 1).data; };
    const lum = (c) => { const f = (v) => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }; return .2126 * f(c[0]) + .7152 * f(c[1]) + .0722 * f(c[2]); };
    const cache = {}; const col = (c) => (cache[c] ||= rgb(c));
    const ground = (n) => { const stack = []; for (let p = n; p; p = p.parentElement) { const b = getComputedStyle(p).backgroundColor; const m = /[/,]\s*([\d.]+)\)$/.exec(b); const a = b === 'rgba(0, 0, 0, 0)' ? 0 : /^(rgba|color|oklch|oklab)/.test(b) && m && (b.startsWith('rgba') || b.includes('/')) ? +m[1] : 1; if (a) stack.push([b, a]); if (a === 1) break; } let r = [255, 255, 255]; for (const [b, a] of stack.reverse()) { const c = col(a === 1 ? b : b.replace(/([/,]\s*)[\d.]+\)$/, '$11)')); r = r.map((v, i) => v * (1 - a) + c[i] * a); } return r; };
    for (const n of document.querySelectorAll('.ui *')) {
      if (![...n.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim())) continue;
      const r = n.getBoundingClientRect(); const s = getComputedStyle(n);
      if (r.width <= 1 || r.height <= 1) continue;
      if (parseFloat(s.fontSize) < 13) small.add(n.className + ' ' + n.textContent.slice(0, 20));
      if (n.closest('.lifted,[disabled],.sk')) continue;
      const a = lum(col(s.color)); const b = lum(ground(n)); const c = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
      if (c < 4.5) faint.add(`${n.className || n.tagName} "${n.textContent.trim().slice(0, 14)}" ${c.toFixed(2)}`);
      if (n.matches('.chip span,.btn,.tab span,.fact,.lab,.stuck,.views button,.opt .g,.target span') && n.scrollWidth > n.clientWidth + 1 && s.textOverflow !== 'ellipsis') cut.add(n.textContent.trim().slice(0, 24));
    }
    for (const n of document.querySelectorAll('.ui button,.ui input,.ui .target')) {
      const r = n.getBoundingClientRect();
      if (r.width <= 1 || r.right < 0 || r.left > innerWidth || n.closest('[inert]') || n.matches('.card .open')) continue;
      const a = getComputedStyle(n, '::after'); let w = r.width; let h = r.height;
      if (a.content !== 'none' && a.position === 'absolute') { w -= (parseFloat(a.left) || 0) + (parseFloat(a.right) || 0); h -= (parseFloat(a.top) || 0) + (parseFloat(a.bottom) || 0); }
      if (n.matches('input,textarea') && n.closest('label,form')) h = n.closest('label,form').getBoundingClientRect().height;
      if (n.matches('.lrow .open')) h = n.closest('.lrow').getBoundingClientRect().height;
      const least = coarse ? 43.5 : 24;
      if (w < least || h < least) tight.add(`${n.className || n.tagName} "${(n.textContent || n.getAttribute('aria-label') || '').trim().slice(0, 18)}" ${Math.round(w)}x${Math.round(h)}`);
    }
    if (small.size) out.push('text under 13px: ' + [...small].join(', '));
    if (tight.size) out.push('small targets: ' + [...tight].slice(0, 6).join('; '));
    if (cut.size) out.push('cut: ' + [...cut].join('; '));
    if (faint.size) out.push('contrast: ' + [...faint].slice(0, 8).join('; '));
    if (/\u2014/.test(document.body.innerText)) out.push('em dash');
    return out;
  });
  for (const f of found) problems.push(`${name}: ${f}`);
};
/** Waits until nothing moves any more and nothing is on its way out. */
const rest = (page) => page.waitForFunction(() => !document.querySelector('.leaving') && !document.getAnimations().some((a) => a.playState === 'running' && a.effect.getTiming().iterations !== Infinity));
const shot = async (page, name) => { await rest(page); await page.waitForTimeout(90); await check(page, name); if (name.includes(only)) await page.screenshot({ path: path.join(dir, 'shots', name + '.png') }); };
const cardOf = (page, words) => page.locator('.ui > .app [data-card]', { hasText: words }).first();
const idOf = (page, words) => cardOf(page, words).getAttribute('data-card');
const colOf = (page, id) => page.evaluate((i) => document.querySelector(`.app [data-card="${i}"]`)?.closest('[data-drop],[data-page]')?.getAttribute('aria-label'), id);
const mid = async (loc) => { const b = await loc.boundingBox(); return [b.x + b.width / 2, b.y + Math.min(b.height / 2, 60)]; };
const toast = (page) => page.locator('.toast').innerText().catch(() => '');
const near = (a, b, by = 2) => Math.abs(a - b) <= by;
const tasksUp = (page) => page.locator('.task:not(.leaving)').count();
const box = (page, sel) => page.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; }, sel);
/** Whether a finger on the middle of it would reach it. */
const reachable = (page, sel) => page.evaluate((s) => { const n = document.querySelector(s); const r = n.getBoundingClientRect(); const x = r.left + r.width / 2; const y = r.top + r.height / 2; return y < innerHeight && y > 0 && n.contains(document.elementFromPoint(x, y)); }, sel);
/** A finger, with times of its own, so that how fast it went does not hang on how busy the machine is. */
async function finger(page) {
  const cdp = await page.context().newCDPSession(page);
  let at = 0;
  let last = [0, 0];
  const send = (type, x, y, ms) => { at += ms / 1000; return cdp.send('Input.dispatchTouchEvent', { type, timestamp: at, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] }); };
  const f = {
    down: (x, y) => { at = Date.now() / 1000; last = [x, y]; return send('touchStart', x, y, 0); },
    to: async (y, ms = 120, steps = 4) => { const from = last[1]; for (let i = 1; i <= steps; i++) await send('touchMove', last[0], from + (y - from) * i / steps, ms / steps); last = [last[0], y]; await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))); },
    /** Rests before it lifts: it lets go where it is, without a flick. */
    lift: async () => { await send('touchMove', last[0], last[1], 300); await send('touchEnd', 0, 0, 16); },
    pull: async (x, y, by) => { await f.down(x, y); await f.to(y + by, 400, 8); await f.lift(); await rest(page); },
    flick: async (x, y, by) => { await f.down(x, y); await f.to(y + by, 48, 3); await send('touchEnd', 0, 0, 8); await rest(page); },
  };
  return f;
}

async function phone(theme) {
  const p = await open(375, 812, `t=${theme}&team=git&view=board`, true);
  const n = (s) => `phone-${theme}-${s}`;
  const cdp = await p.context().newCDPSession(p);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  await shot(p, n('board'));
  ok(await p.locator('[data-cards]').count() === 0 && await p.locator('.c1').count() === 0 && await p.locator('.c2').count() > 3, n('one card design, no switch for it'));
  const one = await idOf(p, 'Подготовить список');
  await p.locator(`[data-card="${one}"]`).scrollIntoViewIfNeeded();
  let [x, y] = await mid(p.locator(`[data-card="${one}"] .open`));
  await touch('touchStart', x, y); await p.waitForTimeout(450);
  ok(await p.locator('.tag').isVisible(), n('hold shows the label'));
  ok(await p.locator('.targets').count() === 0, n('no landing places before a move'));
  await shot(p, n('hold'));
  for (let i = 1; i <= 6; i++) await touch('touchMove', x + i * 3, y - i * 3);
  const target = p.locator('.target', { hasText: 'In Review' });
  let [tx, ty] = await mid(target);
  for (let i = 1; i <= 6; i++) await touch('touchMove', x + (tx - x) * i / 6, y + (ty - y) * i / 6);
  ok(await p.evaluate(() => { const a = document.querySelector('.tag').getBoundingClientRect(); return [...document.querySelectorAll('.target')].every((t) => { const b = t.getBoundingClientRect(); return a.bottom <= b.top || a.top >= b.bottom; }); }), n('label covers no landing place'));
  ok(await target.evaluate((t) => t.classList.contains('over')), n('landing place lit'));
  await shot(p, n('landing'));
  await touch('touchEnd'); await p.waitForTimeout(80);
  ok(await colOf(p, one) === 'In Review' && (await toast(p)).includes('Moved to In Review'), n('dropped on In Review'));
  await shot(p, n('moved'));
  await p.locator('.toast button', { hasText: 'Undo' }).tap();
  ok(await colOf(p, one) === 'In Progress', n('undo brings it back'));
  // Hold and let go: the menu
  const two = await idOf(p, 'Fix the QR');
  await p.locator('.page:not([inert])').evaluate((e) => { e.scrollTop = 0; });
  [x, y] = await mid(p.locator(`[data-card="${two}"] .open`));
  await touch('touchStart', x, y); await p.waitForTimeout(450); await touch('touchEnd'); await p.waitForTimeout(120);
  ok(await p.locator('.sheet .opt').count() === 11, n('rest opens the menu, ' + await p.locator('.sheet .opt').count()));
  await shot(p, n('menu'));
  await p.locator('.sheet .opt', { hasText: 'Person' }).tap();
  await shot(p, n('menu-person'));
  await p.locator('[data-do="menu-back"]').tap();
  await p.locator('.sheet .opt', { hasText: 'Labels' }).tap();
  await p.locator('.sheet .opt', { hasText: 'Website' }).tap();
  ok(await p.locator('.sheet .opt[aria-checked="true"]').count() === 3, n('labels stay open and tick'));
  await p.locator('.sheet [data-do="shut"]').tap();
  await p.locator('.toast .x').tap();
  // Take, status mark, swipe
  await p.locator(`[data-card="${two}"] [data-do="take"]`).tap();
  ok((await toast(p)).includes('Yours now'), n('take'));
  await p.locator('.toast button', { hasText: 'Undo' }).tap();
  await p.locator(`[data-card="${two}"] .st`).tap();
  await p.locator('.sheet .opt', { hasText: 'Testing' }).tap();
  ok((await p.locator('.tab', { hasText: 'Testing' }).count()) === 1, n('a used column joins the strip'));
  await p.locator('.toast button', { hasText: 'Undo' }).tap();
  await p.locator('.pager').evaluate((e) => { e.scrollLeft += e.clientWidth / 2; });
  await p.locator('.tab', { hasText: 'Todo' }).tap(); await p.waitForTimeout(200);
  ok((await p.locator('.tab[aria-selected="true"]').innerText()).includes('Todo'), n('strip goes to Todo'));
  ok(await p.evaluate(() => Math.abs(document.querySelector('.pill').getBoundingClientRect().left - document.querySelector('.tab[aria-selected="true"]').getBoundingClientRect().left) < 2), n('strip mark sits on the tab'));
  await shot(p, n('todo'));
  await p.locator('[data-view="list"]').tap(); await shot(p, n('list'));
  await p.locator('[data-view="board"]').tap();
  await p.locator('.tab', { hasText: 'In Progress' }).tap(); await p.waitForTimeout(200);

  // ---------- the drawer from below. The window is 812, the app under the bar of the drawing 756: two thirds are 499, full 746 ----------
  const f = await finger(p);
  const page = p.locator('.page:not([inert])');
  await page.evaluate((e) => { e.scrollTop = 40; });
  const place = () => page.evaluate((e) => `${e.getAttribute('aria-label')} ${e.scrollTop}`);
  const before = await place();
  const openIt = async () => { await p.locator('.page:not([inert]) [data-card]', { hasText: 'A’zolik' }).locator('.open').tap(); await rest(p); };
  const top = async () => (await box(p, '.task:not(.leaving)')).top;
  const seen = async () => 812 - await top();
  const titleAt = async () => mid(p.locator('#ttitle'));
  const gone = async () => { await rest(p); return await tasksUp(p) === 0 && await p.locator('.tdim').count() === 0; };
  const noEntry = () => p.waitForFunction(() => history.state === null).then(() => true, () => false);
  await openIt();
  ok(near(await seen(), 499), n('opens to two thirds, ' + await seen()));
  ok(await p.evaluate(() => { const at = document.elementFromPoint(187, 120); const dim = document.querySelector('.tdim'); return at === dim && Number(getComputedStyle(dim).opacity) === 1 && !!document.querySelector('.page [data-card]'); }), n('the board stays seen behind a dim'));
  ok(await p.locator('.task .grab').isVisible(), n('grab bar'));
  const threeReach = async () => (await reachable(p, '#ttitle')) && (await reachable(p, '.task .chip')) && (await reachable(p, '#cm'));
  ok(await threeReach(), n('title, chips and comment reachable at two thirds'));
  await shot(p, n('two-thirds'));
  let top0 = await top();
  [x, y] = await titleAt();
  await f.down(x, y); await f.to(y - 40);
  ok(near(await top(), top0 - 40), n('follows the finger up by 40'));
  await f.to(y - 100);
  ok(near(await top(), top0 - 100), n('follows the finger up by 100'));
  await f.lift(); await rest(p);
  ok(near(await seen(), 499), n('let go nearer two thirds goes back there'));
  await f.pull(x, y, -200);
  ok(near(await seen(), 746), n('pulled up to full, ' + await seen()));
  ok(await threeReach(), n('title, chips and comment reachable at full'));
  ok((await box(p, '.app > .top .back')).top >= await top(), n('no header button peeks over the full drawer'));
  await shot(p, n('full'));
  top0 = await top();
  [x, y] = await titleAt();
  await f.down(x, y); await f.to(y + 100);
  ok(near(await top(), top0 + 100), n('follows the finger down by 100'));
  await f.lift(); await rest(p);
  ok(near(await seen(), 746), n('a short pull returns to full'));
  await f.pull(x, y, 200);
  ok(near(await seen(), 499), n('pulled down to two thirds'));
  [x, y] = await titleAt();
  await f.flick(x, y, -60);
  ok(near(await seen(), 746), n('flick up makes it full'));
  [x, y] = await titleAt();
  await f.flick(x, y, 60);
  ok(near(await seen(), 499), n('flick down from full goes to two thirds'));
  [x, y] = await titleAt();
  await f.flick(x, y, 60);
  ok(await gone(), n('flick down from two thirds closes'));
  ok(await noEntry(), n('closing by flick leaves no history entry'));
  ok(await place() === before, n(`the board is where it was, ${before} / ${await place()}`));
  await openIt();
  [x, y] = await titleAt();
  await f.pull(x, y, 80);
  ok(near(await seen(), 499), n('a short pull from two thirds returns'));
  await f.pull(x, y, 330);
  ok(await gone(), n('a long slow pull closes'));
  await openIt(); await p.touchscreen.tap(187, 120);
  ok(await gone(), n('a tap on the dim closes'));
  ok(await noEntry(), n('closing by the dim leaves no history entry'));
  await openIt(); await p.keyboard.press('Escape');
  ok(await gone(), n('Esc closes'));
  await openIt(); await p.goBack();
  ok(await gone(), n('Back closes the task'));
  ok(await p.locator('.head h1').innerText() === 'Germany IT', n('Back stays on the board'));
  // Nothing behind the drawer scrolls: not under the dim, not past the end of its text
  const behind = async () => `${await place()} ${await p.locator('.pager').evaluate((e) => Math.round(e.scrollLeft))}`;
  const rewind = (to) => p.evaluate((v) => { const [top, left] = v; document.querySelector('.pager').scrollLeft = left; document.querySelector('.page:not([inert])').scrollTop = top; }, to);
  // A real touch scroll, the kind a browser scrolls by. Raw touch events only reach the handlers.
  const sweep = async (x0, y0, x1, y1) => { await cdp.send('Input.synthesizeScrollGesture', { x: x0, y: y0, xDistance: x1 - x0, yDistance: y1 - y0, gestureSourceType: 'touch', speed: 1200, preventFling: true }); await p.waitForTimeout(350); };
  const spot = [await page.evaluate((e) => e.scrollTop), await p.locator('.pager').evaluate((e) => e.scrollLeft)];
  const still0 = await behind();
  await sweep(187, 600, 187, 450); ok(await behind() !== still0, n('control: with nothing open the same swipe up scrolls the board')); await rewind(spot);
  await sweep(330, 450, 40, 450); ok(await behind() !== still0, n('control: with nothing open the same swipe sideways changes the column')); await rewind(spot); await p.waitForTimeout(200);
  await openIt();
  await sweep(187, 260, 187, 90); ok(await behind() === still0 && await tasksUp(p) === 1, n(`a swipe up on the dim scrolls nothing, ${still0} / ${await behind()}`));
  await sweep(330, 150, 40, 150); ok(await behind() === still0 && await tasksUp(p) === 1, n(`a swipe sideways on the dim changes no column, ${still0} / ${await behind()}`));
  await sweep(187, 700, 187, 100); await rest(p); await sweep(187, 700, 187, 100); await sweep(187, 700, 187, 100);
  ok(await behind() === still0, n(`pulling past the end of the text scrolls nothing behind, ${still0} / ${await behind()}`));
  await p.keyboard.press('Escape'); await gone();
  for (const [kind, words] of [['status', 'Status'], ['person', 'Person'], ['due', 'Deadline']]) {
    await openIt(); await p.locator(`.task .chip[data-kind="${kind}"]`).tap();
    ok(await p.locator('.sheet').isVisible() && (await p.locator('.sheet h2').innerText()) === words, n(`menu for ${kind} comes over the drawer`));
    if (kind === 'status') await shot(p, n('drawer-menu'));
    await p.goBack(); await rest(p);
    ok(await p.locator('.sheet').count() === 0 && await tasksUp(p) === 1, n(`Back closes only the ${kind} menu`));
    ok(await p.locator('.ui > .app').evaluate((e) => e.inert), n(`the board stays out of reach after the ${kind} menu`));
    await p.goBack();
    ok(await gone() && await noEntry(), n(`the next Back closes the task after the ${kind} menu`));
  }
  await openIt();
  await p.locator('.task [data-do="ask"]').tap(); await p.goBack(); await rest(p);
  ok(await p.locator('.chat').count() === 0 && await tasksUp(p) === 1, n('Back closes the chat before the task'));
  [x, y] = await titleAt();
  await f.flick(x, y, -60);
  await p.locator('.task .step').nth(3).tap();
  ok((await p.locator('.task .ch3').first().innerText()).includes('4 of 5'), n('sub-task ticks'));
  await p.locator('.task [data-do="close"]').tap();
  ok(await gone(), n('the close button closes'));
  // Typing: full height, and the field stays seen when the keyboard shortens the window
  await openIt(); await p.locator('#cm').tap(); await rest(p);
  ok(near(await seen(), 746), n('the comment field takes it to full'));
  await p.setViewportSize({ width: 375, height: 480 }); await p.waitForTimeout(100); await rest(p);
  ok(near(await top(), 66) && await reachable(p, '#cm'), n('full and the field seen with the keyboard open, top ' + await top()));
  await shot(p, n('keyboard'));
  await p.setViewportSize({ width: 375, height: 812 }); await p.waitForTimeout(100);
  await p.locator('.task [data-do="close"]').tap(); await rest(p);

  await p.locator('[data-do="mine"]').tap(); await shot(p, n('mine')); await p.locator('[data-do="mine"]').tap();
  await p.locator('#q').fill('постер'); await p.locator('#q').fill('poster'); await shot(p, n('search')); await p.locator('#q').fill('');
  await p.locator('[data-do="new"]').tap(); await shot(p, n('new'));
  await p.locator('#nt').fill('Buy lanyards'); await p.locator('.sheet .btn.pri').tap();
  ok(await colOf(p, await idOf(p, 'Buy lanyards')) === 'In Progress', n('new task in the column'));
  await p.locator('[data-do="teams"]').tap(); await shot(p, n('teams'));
  await p.locator('.sheet .opt', { hasText: 'My tasks' }).tap(); await shot(p, n('mytasks'));
  ok(await p.evaluate(() => document.querySelector('.bar').getBoundingClientRect().top < document.querySelector('.search').getBoundingClientRect().top), n('progress above the search'));
  for (const sim of ['loading', 'empty', 'nolink', 'down', 'one']) {
    await p.locator('#sim').selectOption(sim); await shot(p, n('state-' + sim));
    if (sim === 'empty') ok(!/\b0\b/.test(await p.locator('.head').innerText()), n('no zero line'));
  }
  await p.locator('#sim').selectOption('fail');
  await p.evaluate(() => { document.querySelector('[data-do="teams"]')?.click(); });
  await p.locator('.sheet .opt', { hasText: 'Superheroes' }).tap();
  await p.locator('.page:not([inert]) [data-do="take"]').first().tap(); await p.waitForTimeout(900);
  ok((await toast(p)).includes('Not saved'), n('failed change says so')); await shot(p, n('state-fail'));
  await p.context().close();
}

/** One gesture through raising the sheet, scrolling its text and back: every pixel of the finger is one of either. */
async function handover() {
  const p = await open(375, 640, 't=light&team=git&view=board', true);
  const f = await finger(p);
  await p.locator('.page:not([inert]) [data-card]', { hasText: 'A’zolik' }).locator('.open').tap(); await rest(p);
  const now = () => p.evaluate(() => { const t = document.querySelector('.task'); return [Math.round(t.getBoundingClientRect().top), Math.round(t.querySelector('.scroll').scrollTop)]; });
  const is = async (top, scrolled, what) => { const [a, b] = await now(); ok(near(a, top) && near(b, scrolled), `handover: ${what}, wanted ${top}/${scrolled}, got ${a}/${b}`); };
  await is(255, 0, 'at two thirds');
  const [x, y] = await mid(p.locator('.task .desc'));
  await f.down(x, y);
  await f.to(y - 100); await is(155, 0, 'finger up 100 raises it');
  await f.to(y - 250); await is(66, 61, 'finger up 250: full, then 61 of text');
  await f.to(y - 150); await is(105, 0, 'back down to 150: text first, then the sheet');
  await f.to(y - 250); await is(66, 61, 'and up again');
  await f.lift(); await rest(p);
  await is(66, 61, 'let go while reading stays');
  await f.pull(x, 300, 40); await is(66, 21, 'a pull on scrolled text scrolls it');
  await p.context().close();
}

const WIDEST = { 1000: 680, 1280: 720, 1600: 720 };
async function desk(theme, w, h) {
  const d = await open(w, h, `m=desk&t=${theme}&team=git&view=board&by=status`);
  const m = (s) => `desk-${w}-${theme}-${s}`;
  const seeCol = (name) => d.evaluate((v) => { const c = document.querySelector('.cols'); const n = c.querySelector(`.col[aria-label="${v}"],.stripc[data-col="${v}"]`); c.scrollLeft += n.getBoundingClientRect().left - c.getBoundingClientRect().left - 24; }, name);
  /** The columns of which more than the gap's worth of an edge shows past the left side: a half column. */
  const halves = () => d.evaluate(() => { const c = document.querySelector('.cols'); const edge = c.getBoundingClientRect().left; return [...c.querySelectorAll('.col,.stripc')].filter((n) => { const r = n.getBoundingClientRect(); return r.left < edge - 1 && r.right > edge + 15; }).length; });
  ok(await halves() === 0, m('no half column when the board opens'));
  await shot(d, m('start'));
  // A trackpad's sideways scroll over a card moves the board
  const over = await d.locator('.col .card').first().boundingBox();
  await d.mouse.move(over.x + 40, over.y + 30); await d.mouse.wheel(600, 0);
  ok(await d.waitForFunction(() => document.querySelector('.cols').scrollLeft > 100, null, { timeout: 2000 }).then(() => true, () => false), m('a sideways scroll over a card moves the board'));
  await d.locator('.cols').evaluate((e) => { e.scrollLeft = 0; });
  await seeCol('CAYA'); await shot(d, m('board'));
  const a = await idOf(d, 'Reply to the city');
  const qr = await idOf(d, 'Fix the QR');
  const at = (id) => d.locator(`.app [data-card="${id}"]`);
  const btn = (id) => at(id).locator('.open');
  // Right click
  let [mx, my] = await mid(btn(a)); await d.mouse.move(mx, my); await d.mouse.click(mx, my, { button: 'right' });
  ok(await d.locator('.pop .opt').count() === 11, m('right click menu'));
  await d.locator('.pop .opt', { hasText: 'Person' }).hover(); await d.waitForTimeout(200);
  ok(await d.locator('.pop.sub .opt[aria-checked="true"]').innerText() === 'Kamila Yunusova', m('current person marked'));
  await shot(d, m('menu'));
  await d.locator('.pop.sub .find').fill('tim'); await d.keyboard.press('Enter');
  ok((await toast(d)).includes('Given to Timur'), m('person found and given'));
  await d.keyboard.press('Meta+z');
  await btn(a).focus(); await d.keyboard.press('d'); await d.keyboard.type('12 янв'); await d.keyboard.press('Enter');
  ok((await at(a).innerText()).includes('12 Jan'), m('typed day'));
  await d.keyboard.press('Meta+z');
  // Space held and pressed
  await d.mouse.move(mx, my + 1); await d.mouse.move(mx, my);
  await d.keyboard.down(' '); await d.waitForTimeout(320);
  ok(await d.locator('.look').isVisible(), m('space shows the look'));
  await d.keyboard.up(' '); ok(await d.locator('.look').count() === 0, m('gone on release'));
  const [ax, ay] = await mid(d.locator('.app [data-card]', { hasText: 'A’zolik' }).locator('.open'));
  await d.mouse.move(ax, ay); await d.mouse.move(ax + 2, ay);
  await d.keyboard.press(' '); ok(await d.locator('.look').isVisible(), m('short press keeps it')); await shot(d, m('look'));
  await d.keyboard.press('Escape'); ok(await d.locator('.look').count() === 0, m('Esc closes the look'));
  // Arrows, from the card under the pointer
  await d.mouse.move(mx, my); await d.mouse.move(mx + 2, my); await d.keyboard.press('ArrowDown'); await d.keyboard.press('ArrowRight');
  ok(await d.evaluate(() => document.activeElement.closest('.col')?.getAttribute('aria-label')) === 'In Progress', m('arrow to the next column')); await shot(d, m('focus'));
  await d.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ы', code: 'KeyS', bubbles: true, cancelable: true })));
  ok(await d.locator('.pop.sub .opt').count() === 13, m('S on a Russian keyboard')); await shot(d, m('status-key')); await d.keyboard.press('Escape');
  // Drag with a landing place
  await seeCol('CAYA');
  [mx, my] = await mid(btn(qr)); const rev = d.locator('.col[aria-label="Todo"]'); let rb = await rev.boundingBox();
  await d.mouse.move(mx, my); await d.mouse.down(); await d.mouse.move(mx - 20, my + 5, { steps: 3 }); await d.mouse.move(rb.x + 150, rb.y + 260, { steps: 8 });
  ok(await d.locator('.slot').count() === 1, m('landing place')); await shot(d, m('drag'));
  await d.keyboard.press('Escape'); await d.mouse.up();
  ok(await colOf(d, qr) === 'In Progress' && await d.locator('.slot,.ghost').count() === 0, m('Esc puts it back'));
  [mx, my] = await mid(btn(qr)); const strip = d.locator('.stripc[aria-label^="Open Blocked"]'); const sb = await strip.boundingBox();
  if (sb && sb.x < w - 60) {
    await d.mouse.move(mx, my); await d.mouse.down(); await d.mouse.move(mx + 20, my + 5, { steps: 3 }); await d.mouse.move(sb.x + 20, sb.y + 200, { steps: 6 }); await d.waitForTimeout(400);
    ok(await d.locator('.col[aria-label="Blocked"],.col[data-drop="Blocked"]').count() === 1, m('strip opens under a held card')); await shot(d, m('drag-strip'));
    await d.mouse.up(); ok(await colOf(d, qr) === 'Blocked', m('dropped into Blocked')); await d.keyboard.press('Meta+z');
  }
  // Several
  await seeCol('CAYA');
  const cards = d.locator('.col[aria-label="In Progress"] .card .open');
  await cards.nth(0).click({ modifiers: ['Shift'] }); await cards.nth(2).click({ modifiers: ['Shift'] });
  ok(await d.locator('.card.sel').count() === 3, m('shift click selects a range'));
  await cards.nth(1).click({ button: 'right' }); ok((await d.locator('.pop .cnt').innerText()) === '3 tasks', m('menu for several')); await shot(d, m('several'));
  await d.keyboard.press('p'); await d.locator('.pop.sub .opt', { hasText: 'High' }).click();
  ok((await toast(d)).includes('tasks'), m('change for several'));
  await d.keyboard.press('Meta+z'); await d.keyboard.press('Escape'); ok(await d.locator('.card.sel').count() === 0, m('Esc clears the selection'));

  // ---------- the drawer over the board ----------
  await d.locator('.toast .x').click().catch(() => {});
  await seeCol('CAYA');
  const board = () => d.evaluate(() => { const c = document.querySelector('.cols'); const r = (n) => { const b = n.getBoundingClientRect(); return `${Math.round(b.left)} ${Math.round(b.width)}`; }; return [r(c), r(document.querySelector('.work')), r(c.querySelector('.col[aria-label="Todo"]')), r(c.querySelector('.col[aria-label="In Progress"]')), Math.round(c.scrollLeft)].join(', '); });
  /** The card of the open task is whole, on the screen and left of the drawer. */
  const clear = () => d.evaluate(() => { const card = document.querySelector('.app [data-card].current, .app .lrow.current'); if (!card) return 'no card'; const c = card.getBoundingClientRect(); const t = document.querySelector('.task:not(.leaving)').getBoundingClientRect(); const s = card.closest('.scroll').getBoundingClientRect(); return c.left >= -1 && c.right <= t.left && c.top >= s.top - 1 && c.bottom <= s.bottom + 1 ? 'clear' : `covered ${Math.round(c.left)}-${Math.round(c.right)} ${Math.round(c.top)}-${Math.round(c.bottom)}, drawer ${Math.round(t.left)}, column ${Math.round(s.top)}-${Math.round(s.bottom)}`; });
  const isClear = async (what) => { const got = await clear(); ok(got === 'clear', m(`${what}: ${got}`)); };
  const title = () => d.locator('.task:not(.leaving) .tt').innerText();
  const width = async () => Math.round((await box(d, '.task:not(.leaving)')).width);
  const before = await board();
  await btn(a).click(); await rest(d);
  ok(await board() === before, m(`the board keeps width, columns and place, ${before} / ${await board()}`));
  ok(await width() === 480, m('drawer is 480 wide'));
  ok((await box(d, '.task')).left < (await box(d, '.cols')).right - 400 && await d.locator('.tdim,.scrim').count() === 0, m('it lies over the board, without a dim'));
  await isClear('card of the open task');
  await shot(d, m('task'));
  const other = await idOf(d, 'Welcome letter for Aachen');
  await btn(other).click();
  ok(await tasksUp(d) === 1 && await title() === 'Welcome letter for Aachen', m('a click on another card shows that one'));
  ok(await d.evaluate(() => document.querySelector('.task').getAnimations().length) === 0, m('without the drawer coming again'));
  await isClear('the other card');
  await btn(qr).click(); await rest(d);
  ok((await title()).startsWith('Fix the QR'), m('a card in the next column, with the drawer open'));
  await isClear('card beside the drawer');
  const cols = await box(d, '.cols');
  await d.mouse.click(cols.left + 8, cols.bottom - 6); await rest(d);
  ok(await tasksUp(d) === 0, m('a click on the empty board closes'));
  await btn(a).click(); await rest(d); await d.keyboard.press('Escape'); await rest(d);
  ok(await tasksUp(d) === 0, m('Esc closes the task'));
  // Up and down
  await cards.nth(0).click(); await rest(d);
  const count = await cards.count();
  for (let i = 1; i < count; i++) {
    const was = await title();
    await d.keyboard.press('ArrowDown');
    ok(await title() !== was, m(`arrow down goes to task ${i + 1}`));
    await isClear(`after arrow down to task ${i + 1}`);
  }
  for (let i = count - 1; i > 0; i--) { await d.locator('.task [data-by="-1"]').click(); await isClear(`after Previous to task ${i}`); }
  ok(await d.locator('.task .pos').innerText() === `1 of ${count}`, m('Previous goes back to the first'));
  await d.locator('.task .pos').click();
  for (let i = 0; i < 3; i++) { await d.keyboard.press('ArrowRight'); await isClear(`after arrow right ${i + 1}`); }
  await d.keyboard.press('Escape'); await rest(d);
  // The last column, where the board cannot scroll any further by itself
  await d.locator('.cols').evaluate((e) => { e.scrollLeft = e.scrollWidth; });
  const last = d.locator('.col[aria-label="Done"] .card .open').first();
  await last.click(); await rest(d);
  await isClear('a card of the last column');
  ok(await halves() === 0, m('no half column after making room'));
  await d.keyboard.press('Escape'); await rest(d);
  // Width by the edge
  await seeCol('CAYA'); await btn(qr).click(); await rest(d);
  const drag = async (by) => { const g = await d.locator('.grip').boundingBox(); await d.mouse.move(g.x + 6, 400); await d.mouse.down(); await d.mouse.move(g.x + 6 + by, 400, { steps: 4 }); await d.mouse.up(); await rest(d); };
  await drag(-60); ok(await width() === 540, m('width follows the hand, ' + await width()));
  await drag(-600); ok(await width() === WIDEST[w], m(`widest is ${WIDEST[w]}, got ${await width()}`));
  await isClear('card with the widest drawer');
  await shot(d, m('widest'));
  await drag(700); ok(await width() === 420, m('narrowest is 420, got ' + await width()));
  await d.reload(); await seeCol('CAYA'); await btn(qr).click(); await rest(d); ok(await width() === 420, m('width kept')); await d.keyboard.press('Escape'); await rest(d);
  // Hold Space still works over the open drawer
  await btn(qr).click(); await rest(d);
  [mx, my] = await mid(btn(a)); await d.mouse.move(mx, my); await d.mouse.move(mx + 2, my); await d.keyboard.down(' '); await d.waitForTimeout(320);
  ok(await d.locator('.look').isVisible() && (await box(d, '.look')).right <= (await box(d, '.task')).left, m('the look stays clear of the drawer'));
  await d.keyboard.up(' '); await d.keyboard.press('Escape'); await rest(d);
  // The menu and the keys of the cards with the drawer open
  await btn(qr).click(); await rest(d);
  await btn(a).click({ button: 'right' });
  ok(await d.locator('.pop .opt').count() === 11 && (await title()).startsWith('Fix the QR'), m('right click with the drawer open: the menu, and the task stays'));
  await d.keyboard.press('Escape'); ok(await d.locator('.pop').count() === 0 && await tasksUp(d) === 1, m('Esc closes only the menu'));
  [mx, my] = await mid(btn(a)); await d.mouse.move(mx, my); await d.mouse.move(mx + 2, my); await d.keyboard.press('s');
  ok(await d.locator('.pop.sub .opt[aria-checked="true"]').count() === 1, m('S opens the status menu over the open drawer'));
  await d.keyboard.press('Escape'); ok(await d.locator('.pop').count() === 0 && await tasksUp(d) === 1, m('Esc closes only the status menu'));
  await d.keyboard.press('Escape'); await rest(d);
  // List view
  await d.locator('[data-view="list"]').click(); await d.locator('.lrow .open').first().click(); await rest(d);
  await isClear('row in the list'); await shot(d, m('list-task')); await d.keyboard.press('Escape'); await d.locator('[data-view="board"]').click(); await rest(d);
  // Add here, never while typing
  await seeCol('CAYA');
  await d.locator('[data-do="add"][data-col="Todo"]').click(); await d.keyboard.type('Pads for the camp'); await shot(d, m('add')); await d.keyboard.press('Enter');
  const pid = await idOf(d, 'Pads for'); ok(await colOf(d, pid) === 'Todo' && await d.locator('.card.sel,.pop').count() === 0, m('plus adds in its column')); await d.keyboard.press('Escape');
  // Group by person, fold
  await d.locator('[data-by="person"]').click(); ok(await halves() === 0, m('no half column by person')); await shot(d, m('person'));
  const free = d.locator('.col[aria-label="Nobody"] .card').first(); const fid = await free.getAttribute('data-card');
  const [fx, fy] = await mid(free.locator('.open')); const yb = await d.locator('.col[aria-label="You"]').boundingBox();
  await d.mouse.move(fx, fy); await d.mouse.down(); await d.mouse.move(fx - 30, fy, { steps: 3 }); await d.mouse.move(yb.x + 140, yb.y + 200, { steps: 6 }); await d.mouse.up();
  ok(await colOf(d, fid) === 'You' && (await toast(d)).includes('Yours now'), m('dragged from Nobody to You')); await d.reload();
  await d.locator('[data-by="status"]').click(); ok(await halves() === 0, m('no half column back by status'));
  await d.locator('[data-do="foldcol"][data-col="Backlog"]').click();
  ok(await d.locator('.stripc[data-col="Backlog"]').count() === 1, m('column folds')); await d.reload(); ok(await d.locator('.stripc[data-col="Backlog"]').count() === 1, m('fold is kept'));
  await d.locator('.stripc[data-col="Backlog"]').click();
  await d.locator('[data-view="list"]').click(); await shot(d, m('list')); await d.locator('[data-view="board"]').click();
  await d.locator('body').press('?'); await shot(d, m('keys')); await d.keyboard.press('Escape');
  await d.keyboard.press('/'); await d.keyboard.type('mxsp poster'); ok(await d.locator('.pop,.card.sel').count() === 0, m('keys sleep while typing')); await d.locator('#q').fill('poster'); await shot(d, m('search')); await d.locator('#q').fill('');
  await d.locator('[data-do="teams"]').click(); await shot(d, m('teams')); await d.locator('.pop .opt', { hasText: 'My tasks' }).click(); await shot(d, m('mytasks'));
  for (const sim of ['loading', 'empty', 'nolink', 'down', 'one']) { await d.locator('#sim').selectOption(sim); await shot(d, m('state-' + sim)); }
  await d.locator('#sim').selectOption('fail'); await d.locator('[data-do="teams"]').click(); await d.locator('.pop .opt', { hasText: 'Superheroes' }).click();
  await d.locator('.app [data-do="take"]').first().click(); await d.waitForTimeout(900); ok((await toast(d)).includes('Not saved'), m('failed change')); await shot(d, m('state-fail'));
  await d.context().close();
}

/** How the drawer moves, with motion wanted and with less of it. */
async function motion() {
  for (const [name, w, h, hash, touch] of [['phone', 375, 812, 't=light&team=git', true], ['desk', 1280, 800, 'm=desk&t=dark&team=git', false]]) {
    for (const less of ['no-preference', 'reduce']) {
      const p = await open(w, h, hash, touch, less);
      if (name === 'desk') ok(await p.evaluate(() => getComputedStyle(document.querySelector('.ui')).backgroundColor) === 'rgb(0, 0, 0)', 'dark ground is black');
      const moves = () => p.evaluate(() => document.querySelector('.task').getAnimations().map((a) => ({ ms: a.effect.getTiming().duration, ease: a.effect.getTiming().easing, keys: [...new Set(a.effect.getKeyframes().flatMap((k) => Object.keys(k)).filter((k) => !['offset', 'computedOffset', 'easing', 'composite'].includes(k)))].join() })));
      const card = p.locator('.app [data-card] .open', { hasText: 'A’zolik' }).first();
      if (name === 'desk') await p.locator('.cols').evaluate((e) => { e.scrollLeft = 700; });
      await card.click();
      const [coming] = await moves();
      await rest(p);
      await p.keyboard.press('Escape');
      const [going] = await moves();
      if (less === 'reduce') ok(coming?.keys === 'opacity' && going?.keys === 'opacity', `${name}: less motion only fades, ${coming?.keys}/${going?.keys}`);
      else {
        ok(coming?.keys === 'transform' && coming.ms >= 200 && coming.ms <= 280 && coming.ease === 'cubic-bezier(0.2, 0.8, 0.2, 1)', `${name}: comes in 200 to 280 ms on the app curve, ${JSON.stringify(coming)}`);
        ok(going?.keys === 'transform' && going.ms < coming?.ms, `${name}: leaves faster, ${going?.ms} after ${coming?.ms}`);
      }
      await rest(p);
      await p.context().close();
    }
  }
  const live = await open(1280, 800, 'm=desk&t=dark&team=git&view=board', false, 'no-preference');
  const l = await live.locator('.card', { hasText: 'Welcome letter for Aachen' }).boundingBox();
  await live.mouse.move(l.x + 80, l.y + 20); await live.mouse.down(); await live.mouse.move(l.x + 120, l.y + 90, { steps: 5 }); await live.keyboard.press('Escape'); await live.mouse.up(); await live.waitForTimeout(400);
  ok(await live.locator('.ghost').count() === 0, 'ghost goes home and is gone');
  await live.context().close();
}

/** The three sizes of the drawer, dark over light. */
async function overview() {
  const page = await browser.newPage({ viewport: { width: 2105, height: 1660 } });
  const src = (s) => `data:image/png;base64,${fs.readFileSync(path.join(dir, 'shots', s + '.png')).toString('base64')}`;
  await page.setContent(`<body style="margin:0;padding:12px;background:#6d6f76;display:grid;gap:12px">${['dark', 'light'].map((t) => `<div style="display:flex;gap:12px"><img src="${src(`phone-${t}-two-thirds`)}" height="812"><img src="${src(`phone-${t}-full`)}" height="812"><img src="${src(`desk-1280-${t}-task`)}" height="812"></div>`).join('')}</body>`);
  await page.screenshot({ path: path.join(dir, 'shots', 'overview-3.png'), fullPage: true });
  await page.close();
}

(async () => {
  const started = Date.now();
  browser = await chromium.launch({ executablePath: path.join(os.homedir(), 'Library/Caches/ms-playwright/chromium_headless_shell-1259/chrome-headless-shell-mac-arm64/chrome-headless-shell') });
  const jobs = [['motion', motion], ['handover', handover]];
  for (const theme of ['light', 'dark']) {
    jobs.push([`phone ${theme}`, () => phone(theme)]);
    for (const [w, h] of [[1000, 760], [1280, 800], [1600, 950]]) jobs.push([`desk ${w} ${theme}`, () => desk(theme, w, h)]);
  }
  await Promise.all(jobs.map(([name, run]) => run().catch((e) => problems.push(`STOPPED ${name}: ${e.message.slice(0, 300)} ${e.stack.split('\n').filter((x) => x.includes('shots.js')).slice(0, 1)}`))));
  if (!only) await overview();
  await browser.close();
  const bad = [...new Set(problems)];
  console.log(`${passed} checks passed, ${bad.length} problems, ${Math.round((Date.now() - started) / 1000)} s`);
  console.log(bad.slice(0, Number(process.env.SHOW) || 40).join('\n'));
  process.exitCode = bad.length ? 1 : 0;
})();
