import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fire } from '../helpers/fakeDom';
import { flush, openPage, type OpenOptions, type Page, type Reply } from '../helpers/miniApp';

// The sheet of a skill on the real page: what "New skill" and the pencil of the "/" list open, and what it sends.

const SAVE = '/api/chat/skill_save';
const DELETE = '/api/chat/skill_delete';
const FAILED = 'That did not work. Try again.';
const MONDAY = { id: 's1', name: 'monday', text: 'Write my update from monday to friday.' };
const ok = (body: unknown = {}): Reply => ({ status: 200, body });

const open = (own: NonNullable<OpenOptions['serve']> = {}) =>
  openPage('index.html', {
    reduced: true,
    finePointer: true,
    serve: {
      '/api/chat/history': () => ok({ rows: [], mark: 'm', answering: false }),
      '/api/chat/changes': () => ok({ mark: 'm' }),
      '/api/chat/conversations': () => ok({ conversations: [] }),
      '/api/chat/skills': () => ok({ skills: [MONDAY] }),
      [SAVE]: (body) => ok({ state: 'ok', skill: { id: 's2', ...body } }),
      [DELETE]: () => ok({ state: 'ok' }),
      ...own,
    },
  });

const field = (page: Page) => page.byId('text');
const sheet = (page: Page) => page.doc.body.querySelector('.sheet.skill');
const nameIn = (page: Page) => page.find('.sk-name input');
const textIn = (page: Page) => page.find('.sk-what textarea');
const save = (page: Page) => page.click(page.find('.sk-save'));
const line = (page: Page) => page.find('.sk-line').textContent;
const said = (page: Page) => page.byId('announce').textContent;
/** The bodies of the calls to `path`, without the sign-in they all carry. */
const sent = (page: Page, path: string) => page.requests.filter((request) => request.path === path).map(({ body }) => ({ ...(body as object), initData: undefined }));
const list = (page: Page) => page.byId('composer').querySelectorAll('.atpanel').find((panel) => !panel.classList.contains('leaving'))!;
/** Lets a sheet that closes leave the page. */
const settle = () => vi.advanceTimersByTimeAsync(500);

async function slash(page: Page): Promise<void> {
  await page.type(field(page), '/');
  await flush();
}
async function newSkill(page: Page): Promise<void> {
  await slash(page);
  await page.click(list(page).querySelectorAll('.opt').find((row) => row.textContent.includes('New skill'))!);
}
async function editMonday(page: Page): Promise<void> {
  await slash(page);
  await page.click(page.find('[data-edit]', list(page)));
}
async function fill(page: Page, name: string, text: string): Promise<void> {
  await page.type(nameIn(page), name);
  await page.type(textIn(page), text);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T10:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('the skill sheet', () => {
  it('saves a new skill under its cleaned name and leaves it in the field, ready to send', async () => {
    const page = await open();
    await newSkill(page);
    const focused = page.doc.activeElement === nameIn(page);
    await page.type(nameIn(page), 'Mon Day!');
    const typed = [nameIn(page).value, page.find('.sk-save').disabled];
    await page.type(textIn(page), ' Write my update. ');

    await save(page);
    await settle();

    expect([focused, typed]).toEqual([true, ['monday', true]]);
    expect(sent(page, SAVE)).toEqual([{ name: 'monday', text: 'Write my update.' }]);
    expect([sheet(page), field(page).value, field(page).selectionStart, page.doc.activeElement === field(page)]).toEqual([null, '/monday ', 8, true]);
  });

  it('marks a name that is taken and lets the typing go on there', async () => {
    const page = await open({ [SAVE]: () => ok({ state: 'taken' }) });
    await newSkill(page);
    await fill(page, 'remind', 'Words');
    textIn(page).focus();

    await save(page);
    const marked = [page.find('.sk-name').classList.contains('err'), page.find('.sk-taken').hidden, page.find('.sk-taken').textContent, said(page), page.doc.activeElement === nameIn(page), page.find('.sk-save').disabled];
    await page.type(nameIn(page), 'reminde');

    expect(marked).toEqual([true, false, 'Taken', 'Taken', true, true]);
    expect([page.find('.sk-name').classList.contains('err'), page.find('.sk-taken').hidden, sheet(page) !== null, page.find('.sk-save').disabled]).toEqual([false, true, true, false]);
  });

  it('says when 20 skills is the limit and when a save did not work, and keeps the words', async () => {
    let answer: Reply = ok({ state: 'full' });
    const page = await open({ [SAVE]: () => answer });
    await newSkill(page);
    await fill(page, 'one', 'Words');

    await save(page);
    const full = [line(page), said(page)];
    answer = { status: 500, body: {} };
    await save(page);

    expect([full, [line(page), said(page)]]).toEqual([['20 skills is the limit', '20 skills is the limit'], [FAILED, FAILED]]);
    expect([nameIn(page).value, textIn(page).value, sheet(page) !== null]).toEqual(['one', 'Words', true]);
  });

  it('opens a skill of one\'s own filled in and saves it under its id, leaving the field alone', async () => {
    const page = await open();
    await editMonday(page);
    const shown = [sheet(page)!.getAttribute('aria-label'), nameIn(page).value, textIn(page).value, page.doc.activeElement === textIn(page)];
    await page.type(textIn(page), 'Only friday.');

    await save(page);
    await settle();

    expect(shown).toEqual(['Edit skill', 'monday', MONDAY.text, true]);
    expect(sent(page, SAVE)).toEqual([{ id: 's1', name: 'monday', text: 'Only friday.' }]);
    expect([sheet(page), field(page).value]).toEqual([null, '']);
  });

  it('saves a skill that was deleted elsewhere as a new one with the words on the sheet', async () => {
    const page = await open({ [SAVE]: (body) => ok(body.id === undefined ? { state: 'ok', skill: { ...body, id: 's2' } } : { state: 'gone' }) });
    await editMonday(page);
    await page.type(textIn(page), 'Only friday.');

    await save(page);
    await settle();

    expect(sent(page, SAVE)).toEqual([{ id: 's1', name: 'monday', text: 'Only friday.' }, { name: 'monday', text: 'Only friday.' }]);
    expect(sheet(page)).toBe(null);
  });

  it('leaves a draft in the field alone when a new skill is saved', async () => {
    const page = await open();
    await page.type(field(page), 'Budget is due');
    field(page).value = '/Budget is due';
    field(page).setSelectionRange(1, 1);
    fire(field(page), 'input');
    await flush();
    await page.click(list(page).querySelectorAll('.opt').find((row) => row.textContent.includes('New skill'))!);
    await fill(page, 'week', 'The week');

    await save(page);

    expect([sent(page, SAVE).length, field(page).value.trim()]).toEqual([1, 'Budget is due']);
  });

  it('deletes at once and saves the same skill with its times again on Undo', async () => {
    const schedule = { days: [1], time: '09:00', on: true };
    const page = await open({ [DELETE]: () => ok({ state: 'ok', schedule }) });
    await editMonday(page);

    await page.click(page.find('[aria-label="Delete /monday"]'));
    await settle();
    const gone = [sheet(page), page.byId('toastw').textContent.includes('/monday deleted'), said(page)];
    await page.click(page.find('.undo', page.byId('toastw')));
    await flush();

    expect(gone).toEqual([null, true, '/monday deleted']);
    expect([sent(page, DELETE), sent(page, SAVE)]).toEqual([[{ id: 's1' }], [{ name: 'monday', text: MONDAY.text, schedule }]]);
  });

  it('keeps the words of a skill that was closed unsaved for the next "New skill", and only in memory', async () => {
    const page = await open();
    await newSkill(page);
    await fill(page, 'half', 'Not finished yet');

    await page.click(page.find('[aria-label="Close"]', sheet(page)!));
    await settle();
    const closed = sheet(page);
    await newSkill(page);

    expect(closed).toBe(null);
    expect([nameIn(page).value, textIn(page).value, [...page.storage.values()].join('').includes('Not finished')]).toEqual(['half', 'Not finished yet', false]);
  });

  it('closes on Escape and gives the focus back to the composer', async () => {
    const page = await open();
    await newSkill(page);

    fire(nameIn(page), 'keydown', { key: 'Escape' });
    await settle();

    expect([sheet(page), page.doc.activeElement === field(page)]).toEqual([null, true]);
  });
});
