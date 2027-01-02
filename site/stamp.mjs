// Version-stamps the Mini App files. A file that imports or links another file carries
// `?v=<first 12 hex of the target's sha256>`; a target is hashed after its own stamps are written.
// Run `node site/stamp.mjs` after editing anything under site/chat or site/answer-page.
// `--check` writes nothing and exits 1 when a stamp is stale.

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const read = (name) => readFileSync(path.join(root, name), 'utf8');
const hash = (data) => createHash('sha256').update(data).digest('hex').slice(0, 12);

/** Every stamp in the js, html and css under chat/ and answer-page/ that is not the hash of the file it names. */
function wrongStamps() {
  const files = ['chat', 'answer-page'].flatMap((dir) => readdirSync(path.join(root, dir), { recursive: true }).map((name) => path.join(dir, name)));
  const byName = new Map(files.map((name) => [path.basename(name), name]));
  return files
    .filter((name) => /\.(js|html|css)$/.test(name))
    .flatMap((name) =>
      [...read(name).matchAll(/([\w-]+\.\w+)\?v=(?!\$\{)([\w-]*)/g)]
        .filter(([, target, version]) => !byName.has(target) || hash(readFileSync(path.join(root, byName.get(target)))) !== version)
        .map(([, target]) => `${name.split(path.sep).join('/')} -> ${target}`),
    );
}

/** The text with every `<target>?v=<12 hex>` rewritten to the given versions. */
function stamped(text, versions) {
  let result = text;
  for (const [target, version] of Object.entries(versions)) {
    result = result.replaceAll(new RegExp(`${target.replaceAll('.', '\\.')}\\?v=[0-9a-f]{12}`, 'g'), `${target}?v=${version}`);
  }
  return result;
}

const MARKDOWN = 'chat/assets/markdown.js';
const MEMORY_JS = 'chat/assets/memory.js';
const NOTES_JS = 'chat/assets/notes.js';
const ROUTINES_JS = 'chat/assets/routines.js';
const SETTINGS_JS = 'chat/assets/settings.js';
const TASK_JS = 'chat/assets/task.js';
const TASKS_JS = 'chat/assets/tasks.js';
const PET_MOSH_JS = 'chat/assets/petMosh.js';
const TASK_FILTER_JS = 'chat/assets/taskFilter.js';
const TASK_PARTS_JS = 'chat/assets/taskParts.js';
const TASK_CHANGES_JS = 'chat/assets/taskChanges.js';
const TASK_SURFACE_JS = 'chat/assets/taskSurface.js';
const TASK_MOTION_JS = 'chat/assets/taskMotion.js';
const TASK_FORMS_JS = 'chat/assets/taskForms.js';
const TASK_ACTIONS_JS = 'chat/assets/taskActions.js';
const BOARD_JS = 'chat/assets/board.js';
const BOARD_CSS = 'chat/assets/board.css';
const BOARD_DATA_JS = 'chat/assets/boardData.js';
const BOARD_VIEW_JS = 'chat/assets/boardView.js';
const BOARD_MENU_JS = 'chat/assets/boardMenu.js';
const BOARD_DRAG_JS = 'chat/assets/boardDrag.js';
const BOARD_NEW_JS = 'chat/assets/boardNew.js';
const BOARD_KEYS_JS = 'chat/assets/boardKeys.js';
const TASK_DRAWER_JS = 'chat/assets/taskDrawer.js';
const PAGES_JS = 'chat/assets/pages.js';
const NOTION_PAGE_JS = 'chat/assets/notionPage.js';
const SKILLS_JS = 'chat/assets/skills.js';
const BRIEF_JS = 'chat/assets/brief.js';
const FEEDBACK_SHARED_JS = 'chat/assets/feedbackShared.js';
const FEEDBACK_FORM_JS = 'chat/assets/feedbackForm.js';
const FEEDBACK_CASES_JS = 'chat/assets/feedbackCases.js';
const LINKS = 'chat/assets/links.js';
const LINK_QUESTION_JS = 'chat/assets/linkQuestion.js';
const LINK_QUESTION_CSS = 'chat/assets/linkQuestion.css';
const LINK_CHOICE_JS = 'chat/assets/linkChoice.js';
const HANDOFF = 'chat/assets/handoff.js';
const AVATAR = 'chat/assets/rais-avatar.png';
const CHAT_JS = 'chat/assets/chat.js';
const FILES_JS = 'chat/assets/files.js';
const ATTACH_JS = 'chat/assets/attach.js';
const VIEWER_JS = 'chat/assets/viewer.js';
const VOICE_JS = 'chat/assets/voice.js';
const MIC_ACCESS_JS = 'chat/assets/micAccess.js';
const SYNC_JS = 'chat/assets/sync.js';
const FOLD_JS = 'chat/assets/fold.js';
const CONVERSATIONS_JS = 'chat/assets/conversations.js';
const MENU_JS = 'chat/assets/menu.js';
const LIST_JS = 'chat/assets/list.js';
const MOTION_JS = 'chat/assets/motion.js';
const SHEET_JS = 'chat/assets/sheet.js';
const LAYERS_JS = 'chat/assets/layers.js';
const QUOTE_JS = 'chat/assets/quote.js';
const PAGE_ASK_JS = 'chat/assets/pageAsk.js';
const PLACE_JS = 'chat/assets/place.js';
const LAUNCH_PLACE_JS = 'chat/assets/launchPlace.js';
const WRITE_ACCESS_JS = 'chat/assets/writeAccess.js';
const THREAD_JS = 'chat/assets/thread.js';
const WAITING_JS = 'chat/assets/waiting.js';
const SOURCES_JS = 'chat/assets/sources.js';
const SOURCES_CSS = 'chat/assets/sources.css';
const CHAT_CSS = 'chat/assets/chat.css';
const PRESS_JS = 'chat/assets/press.js';
const PRESS_CSS = 'chat/assets/press.css';
const COMMON = 'chat/assets/common.js';
const MENTION_JS = 'chat/assets/mention.js';
const SKILL_SHEET_JS = 'chat/assets/skillSheet.js';
const FORM_SHEET_JS = 'chat/assets/formSheet.js';
const ROUTINE_SHEET_JS = 'chat/assets/routineSheet.js';
const DETAILS_JS = 'chat/assets/details.js';
const DETAILS_CSS = 'chat/assets/details.css';
const DETAILS_VIEW_JS = 'chat/assets/detailsView.js';
const PAGE_JS = 'answer-page/page.js';
const PAGE_CSS = 'answer-page/page.css';
const SHELL = 'chat/index.html';
const DETAILS_SHELL = 'chat/details.html';
const WORK_JS = 'chat/assets/work.js';
const FACE_JS = 'chat/assets/face.js';
const DRAW_JS = 'chat/assets/draw.js';
const STEPS_JS = 'chat/assets/steps.js';
const ITEMS_JS = 'chat/assets/items.js';
const DECKS_JS = 'chat/assets/decks.js';
const CARDS_JS = 'chat/assets/cards.js';
const PAGE_SHELL = 'answer-page/page.html';
const QUESTION_FILES_JS = 'chat/assets/questionFiles.js';
const QUESTION_CARD_JS = 'chat/assets/questionCard.js';
const QUESTIONS_JS = 'chat/assets/questions.js';
const PEOPLE_JS = 'chat/assets/people.js';
const PEOPLE_CSS = 'chat/assets/people.css';
const PICTURE_SHEET_JS = 'chat/assets/pictureSheet.js';
const POSITION_CARD_JS = 'chat/assets/positionCard.js';
const PEOPLE_DATA_JS = 'chat/assets/peopleData.js';
const PEOPLE_TILES_JS = 'chat/assets/peopleTiles.js';
const PEOPLE_MAP_JS = 'chat/assets/peopleMap.js';
const LEAVING_CARD_JS = 'chat/assets/leavingCard.js';
const LEAVING_SHEET_JS = 'chat/assets/leavingSheet.js';
const FORM_RULES_JS = 'chat/assets/formRules.js';
const PICK_LIST_JS = 'chat/assets/pickList.js';
const INVITE_SHEET_JS = 'chat/assets/inviteSheet.js';
const INVITE_PAGE_JS = 'chat/assets/invitePage.js';

const motion = hash(read(MOTION_JS));
const sheetJs = stamped(read(SHEET_JS), { 'motion.js': motion, 'common.js': hash(read(COMMON)) });
const linkQuestionJs = stamped(read(LINK_QUESTION_JS), { 'common.js': hash(read(COMMON)), 'motion.js': motion, 'sheet.js': hash(sheetJs) });
const linksJs = stamped(read(LINKS), { 'linkQuestion.js': hash(linkQuestionJs) });
const links = hash(linksJs);
const markdownJs = stamped(read(MARKDOWN), { 'links.js': links });
const drawJs = stamped(read(DRAW_JS), { 'motion.js': motion });
const draw = hash(drawJs);
const workJs = stamped(read(WORK_JS), { 'motion.js': motion, 'draw.js': draw });
const mentionJs = stamped(read(MENTION_JS), { 'common.js': hash(read(COMMON)), 'links.js': links, 'markdown.js': hash(markdownJs), 'motion.js': motion });
const memoryJs = stamped(read(MEMORY_JS), { 'common.js': hash(read(COMMON)) });
const syncJs = stamped(read(SYNC_JS), { 'memory.js': hash(memoryJs) });
const leaves = {
  'links.js': links,
  'markdown.js': hash(markdownJs),
  'handoff.js': hash(readFileSync(path.join(root, HANDOFF))),
  'rais-avatar.png': hash(readFileSync(path.join(root, AVATAR))),
  'common.js': hash(read(COMMON)),
  'memory.js': hash(memoryJs),
  'sync.js': hash(syncJs),
  'mention.js': hash(mentionJs),
  'layers.js': hash(read(LAYERS_JS)),
  'list.js': hash(read(LIST_JS)),
  'motion.js': motion,
  'draw.js': draw,
  'work.js': hash(workJs),
  'press.js': hash(read(PRESS_JS)),
  'place.js': hash(read(PLACE_JS)),
  'launchPlace.js': hash(read(LAUNCH_PLACE_JS)),
  'writeAccess.js': hash(read(WRITE_ACCESS_JS)),
  'steps.js': hash(read(STEPS_JS)),
};
const pickListJs = stamped(read(PICK_LIST_JS), leaves);
const feedbackSharedJs = stamped(read(FEEDBACK_SHARED_JS), leaves);
const feedbackPages = { ...leaves, 'feedbackShared.js': hash(feedbackSharedJs) };
const notesJs = stamped(read(NOTES_JS), feedbackPages);
const routinesJs = stamped(read(ROUTINES_JS), feedbackPages);
const briefJs = stamped(read(BRIEF_JS), leaves);
const feedbackFormJs = stamped(read(FEEDBACK_FORM_JS), feedbackPages);
const feedbackCasesJs = stamped(read(FEEDBACK_CASES_JS), feedbackPages);
const quoteJs = stamped(read(QUOTE_JS), leaves);
const pageAskJs = stamped(read(PAGE_ASK_JS), { ...leaves, 'quote.js': hash(quoteJs) });
const sheets = { ...leaves, 'sheet.js': hash(sheetJs) };
const sourcesJs = stamped(read(SOURCES_JS), sheets);
const quoted = { ...sheets, 'quote.js': hash(quoteJs) };
const answering = { ...quoted, 'sources.js': hash(sourcesJs) };
const filesJs = stamped(read(FILES_JS), leaves);
const attachJs = stamped(read(ATTACH_JS), { 'files.js': hash(filesJs) });
const viewerJs = stamped(read(VIEWER_JS), leaves);
const voiceJs = stamped(read(VOICE_JS), leaves);
const micAccessJs = read(MIC_ACCESS_JS);
const waitingJs = stamped(read(WAITING_JS), { ...leaves, 'voice.js': hash(voiceJs) });
const foldJs = stamped(read(FOLD_JS), leaves);
const itemsJs = stamped(read(ITEMS_JS), leaves);
const decksJs = stamped(read(DECKS_JS), { ...leaves, 'items.js': hash(itemsJs) });
const cardsJs = stamped(read(CARDS_JS), { ...leaves, 'items.js': hash(itemsJs), 'decks.js': hash(decksJs), 'routines.js': hash(routinesJs) });
const conversationsJs = stamped(read(CONVERSATIONS_JS), { ...leaves, 'files.js': hash(filesJs), 'voice.js': hash(voiceJs) });
const menuJs = stamped(read(MENU_JS), { ...leaves, 'conversations.js': hash(conversationsJs) });
const threadJs = stamped(read(THREAD_JS), { ...answering, 'conversations.js': hash(conversationsJs) });
const formSheetJs = stamped(read(FORM_SHEET_JS), { ...leaves, 'sheet.js': hash(sheetJs), 'voice.js': hash(voiceJs) });
const formPages = { ...leaves, 'formSheet.js': hash(formSheetJs) };
const taskPartsJs = stamped(read(TASK_PARTS_JS), leaves);
// skills.js takes the day rules of the task pages, so it is stamped after them.
const skillsJs = stamped(read(SKILLS_JS), { ...feedbackPages, 'taskParts.js': hash(taskPartsJs) });
const linkChoiceJs = stamped(read(LINK_CHOICE_JS), { ...leaves, 'taskParts.js': hash(taskPartsJs) });
const taskChangesJs = read(TASK_CHANGES_JS);
const taskBase = { ...feedbackPages, 'formSheet.js': hash(formSheetJs), 'taskParts.js': hash(taskPartsJs), 'taskChanges.js': hash(taskChangesJs) };
const taskFilterJs = stamped(read(TASK_FILTER_JS), taskBase);
const taskMotionJs = read(TASK_MOTION_JS);
const taskSurfaceJs = stamped(read(TASK_SURFACE_JS), { ...taskBase, 'taskFilter.js': hash(taskFilterJs), 'taskMotion.js': hash(taskMotionJs) });
const taskFormsJs = stamped(read(TASK_FORMS_JS), { ...taskBase, 'taskSurface.js': hash(taskSurfaceJs) });
const taskActionsJs = stamped(read(TASK_ACTIONS_JS), { ...taskBase, 'links.js': links });
const taskJs = stamped(read(TASK_JS), { ...taskBase, 'taskSurface.js': hash(taskSurfaceJs) });
const boardBase = { ...taskBase, 'motion.js': motion };
const boardDataJs = stamped(read(BOARD_DATA_JS), { ...boardBase, 'taskFilter.js': hash(taskFilterJs) });
const boardViewJs = stamped(read(BOARD_VIEW_JS), { ...boardBase, 'boardData.js': hash(boardDataJs) });
const boardMenuJs = stamped(read(BOARD_MENU_JS), boardBase);
const boardDragJs = stamped(read(BOARD_DRAG_JS), { ...boardBase, 'boardView.js': hash(boardViewJs) });
const boardNewJs = stamped(read(BOARD_NEW_JS), { ...boardBase, 'boardView.js': hash(boardViewJs) });
const boardKeysJs = stamped(read(BOARD_KEYS_JS), { ...boardBase, 'boardData.js': hash(boardDataJs), 'boardView.js': hash(boardViewJs), 'task.js': hash(taskJs) });
const taskDrawerJs = stamped(read(TASK_DRAWER_JS), boardBase);
const boardJs = stamped(read(BOARD_JS), { ...boardBase, 'boardData.js': hash(boardDataJs), 'boardView.js': hash(boardViewJs), 'boardDrag.js': hash(boardDragJs), 'boardNew.js': hash(boardNewJs), 'boardKeys.js': hash(boardKeysJs), 'taskDrawer.js': hash(taskDrawerJs), 'taskSurface.js': hash(taskSurfaceJs) });
// Mosh's pictures and their places, each under the hash of its own bytes.
const petFiles = ['pet-mosh.json', 'pet-mosh-sleep.webp', 'pet-mosh-wake.webp', 'pet-mosh-lean.webp', 'pet-mosh-enough.webp'];
const petMoshJs = stamped(read(PET_MOSH_JS), Object.fromEntries(petFiles.map((name) => [name, hash(readFileSync(path.join(root, 'chat/assets', name)))])));
const tasksJs = stamped(read(TASKS_JS), { ...taskBase, 'petMosh.js': hash(petMoshJs), 'task.js': hash(taskJs), 'taskFilter.js': hash(taskFilterJs), 'taskSurface.js': hash(taskSurfaceJs), 'taskForms.js': hash(taskFormsJs), 'taskActions.js': hash(taskActionsJs), 'board.js': hash(boardJs), 'boardData.js': hash(boardDataJs), 'boardMenu.js': hash(boardMenuJs) });
const notionPageJs = stamped(read(NOTION_PAGE_JS), { ...feedbackPages, 'taskParts.js': hash(taskPartsJs) });
const pagesJs = stamped(read(PAGES_JS), { ...feedbackPages, 'notionPage.js': hash(notionPageJs), 'pageAsk.js': hash(pageAskJs) });
const questionFilesJs = stamped(read(QUESTION_FILES_JS), { ...leaves, 'files.js': hash(filesJs) });
const questionBase = { ...taskBase, 'files.js': hash(filesJs), 'attach.js': hash(attachJs), 'questionFiles.js': hash(questionFilesJs), 'taskSurface.js': hash(taskSurfaceJs) };
const questionCardJs = stamped(read(QUESTION_CARD_JS), questionBase);
const questionsJs = stamped(read(QUESTIONS_JS), questionBase);
// One version for all the avatars, whose addresses are put together while the page runs.
const faces = readdirSync(path.join(root, 'chat/assets'))
  .filter((name) => /^face-[a-z0-9-]+\.webp$/.test(name))
  .sort()
  .map((name) => `${name}:${hash(readFileSync(path.join(root, 'chat/assets', name)))}`);
const pictureSheetJs = stamped(read(PICTURE_SHEET_JS), { ...formPages, 'motion.js': motion }).replace(/const FACES = '[0-9a-f]{12}'/, `const FACES = '${hash(faces.join(' '))}'`);
const settingsJs = stamped(read(SETTINGS_JS), { ...feedbackPages, 'routines.js': hash(routinesJs), 'formSheet.js': hash(formSheetJs), 'pictureSheet.js': hash(pictureSheetJs) });
const inviteBase = { ...feedbackPages, 'formSheet.js': hash(formSheetJs), 'taskParts.js': hash(taskPartsJs), 'formRules.js': hash(read(FORM_RULES_JS)) };
const inviteSheetJs = stamped(read(INVITE_SHEET_JS), { ...inviteBase, 'pickList.js': hash(pickListJs) });
const invitePageJs = stamped(read(INVITE_PAGE_JS), { ...inviteBase, 'inviteSheet.js': hash(inviteSheetJs) });
// The painted emblems of the branches, each under the hash of its own bytes.
const emblems = ['emblem-global.webp', 'emblem-germany.webp', 'emblem-uk.webp'];
const emblemStamps = Object.fromEntries(emblems.map((name) => [name, hash(readFileSync(path.join(root, 'chat/assets', name)))]));
// The objects of the teams, each under the hash of its own bytes.
const objects = ['leadership', 'operations', 'infocom', 'finance-coop', 'it', 'strategy'].map((slot) => `team-${slot}.webp`);
const objectStamps = Object.fromEntries(objects.map((name) => [name, hash(readFileSync(path.join(root, 'chat/assets', name)))]));
const peopleDataJs = stamped(read(PEOPLE_DATA_JS), { ...inviteBase, ...emblemStamps, ...objectStamps });
const peopleTilesJs = stamped(read(PEOPLE_TILES_JS), { ...inviteBase, 'peopleData.js': hash(peopleDataJs) });
const peopleMapJs = stamped(read(PEOPLE_MAP_JS), { ...inviteBase, 'peopleData.js': hash(peopleDataJs), 'peopleTiles.js': hash(peopleTilesJs) });
const peopleJs = stamped(read(PEOPLE_JS), { ...inviteBase, 'peopleMap.js': hash(peopleMapJs), 'pictureSheet.js': hash(pictureSheetJs), 'peopleData.js': hash(peopleDataJs), 'peopleTiles.js': hash(peopleTilesJs), 'inviteSheet.js': hash(inviteSheetJs), 'invitePage.js': hash(invitePageJs) });
const skillSheetJs = stamped(read(SKILL_SHEET_JS), formPages);
const routineSheetJs = stamped(read(ROUTINE_SHEET_JS), formPages);
const positionCardJs = stamped(read(POSITION_CARD_JS), { ...taskBase, 'formRules.js': hash(read(FORM_RULES_JS)) });
const leavingCardJs = stamped(read(LEAVING_CARD_JS), { ...formPages, 'taskParts.js': hash(taskPartsJs) });
const leavingSheetJs = stamped(read(LEAVING_SHEET_JS), { ...taskBase, 'pickList.js': hash(pickListJs), 'leavingCard.js': hash(leavingCardJs) });
const detailsJs = stamped(read(DETAILS_JS), { ...leaves, 'formRules.js': hash(read(FORM_RULES_JS)), 'peopleData.js': hash(peopleDataJs) });
const detailsViewJs = stamped(read(DETAILS_VIEW_JS), { ...leaves, 'details.js': hash(detailsJs), 'feedbackShared.js': hash(feedbackSharedJs), 'pictureSheet.js': hash(pictureSheetJs) });
const chatJs = stamped(read(CHAT_JS), { ...answering, 'micAccess.js': hash(micAccessJs), 'skillSheet.js': hash(skillSheetJs), 'formSheet.js': hash(formSheetJs), 'routineSheet.js': hash(routineSheetJs), 'notes.js': hash(notesJs), 'routines.js': hash(routinesJs), 'settings.js': hash(settingsJs), 'detailsView.js': hash(detailsViewJs), 'tasks.js': hash(tasksJs), 'pages.js': hash(pagesJs), 'skills.js': hash(skillsJs), 'brief.js': hash(briefJs), 'feedbackForm.js': hash(feedbackFormJs), 'feedbackCases.js': hash(feedbackCasesJs), 'files.js': hash(filesJs), 'attach.js': hash(attachJs), 'viewer.js': hash(viewerJs), 'voice.js': hash(voiceJs), 'fold.js': hash(foldJs), 'decks.js': hash(decksJs), 'cards.js': hash(cardsJs), 'conversations.js': hash(conversationsJs), 'menu.js': hash(menuJs), 'thread.js': hash(threadJs), 'waiting.js': hash(waitingJs), 'linkChoice.js': hash(linkChoiceJs), 'face.js': hash(read(FACE_JS)), 'questionCard.js': hash(questionCardJs), 'questions.js': hash(questionsJs), 'people.js': hash(peopleJs), 'positionCard.js': hash(positionCardJs), 'leavingCard.js': hash(leavingCardJs), 'leavingSheet.js': hash(leavingSheetJs), 'inviteSheet.js': hash(inviteSheetJs) });
const pageJs = stamped(read(PAGE_JS), { ...answering, 'rais.png': hash(readFileSync(path.join(root, 'answer-page/rais.png'))) });
// His pictures at the top of the chat, each under the hash of its own bytes.
const facePictures = Object.fromEntries(['rest-312.webp', 'rest-still-312.webp', 'look-312.webp', 'look-still-312.webp'].map((name) => [name, hash(readFileSync(path.join(root, 'chat/assets', name)))]));
// The objects of the places, which the stylesheet names, and Rais's face as What's new shows it.
const places = ['people', 'tasks', 'pages', 'questions', 'skills', 'feedback', 'news'].flatMap((place) => [`tile-${place}.webp`, `tile-${place}-s.webp`]);
const profile = ['details', 'routines', 'reminders', 'memory'].map((name) => `tile-${name}.webp`);
const tileStamps = Object.fromEntries([...places, ...profile, 'tile-mosh.webp', 'rest-still-312.webp'].map((name) => [name, hash(readFileSync(path.join(root, 'chat/assets', name)))]));
const chatCss = stamped(read(CHAT_CSS), tileStamps);
const shell = stamped(read(SHELL), { ...facePictures, 'chat.js': hash(chatJs), 'chat.css': hash(chatCss), 'sources.css': hash(read(SOURCES_CSS)), 'linkQuestion.css': hash(read(LINK_QUESTION_CSS)), 'press.css': hash(read(PRESS_CSS)), 'people.css': hash(read(PEOPLE_CSS)), 'board.css': hash(read(BOARD_CSS)), 'details.css': hash(read(DETAILS_CSS)), 'rais-avatar.png': leaves['rais-avatar.png'] });

const pageShell = stamped(read(PAGE_SHELL), { 'page.js': hash(pageJs), 'page.css': hash(read(PAGE_CSS)), 'sources.css': hash(read(SOURCES_CSS)), 'linkQuestion.css': hash(read(LINK_QUESTION_CSS)), 'press.css': hash(read(PRESS_CSS)) });

const detailsShell = stamped(read(DETAILS_SHELL), {
  'details.js': hash(detailsJs),
  'details.css': hash(read(DETAILS_CSS)),
  'people.css': hash(read(PEOPLE_CSS)),
  'chat.css': hash(chatCss),
  'press.css': hash(read(PRESS_CSS)),
  'rais-avatar.png': leaves['rais-avatar.png'],
});

const next = new Map([[BOARD_JS, boardJs], [BOARD_DATA_JS, boardDataJs], [BOARD_VIEW_JS, boardViewJs], [BOARD_MENU_JS, boardMenuJs], [BOARD_DRAG_JS, boardDragJs], [BOARD_NEW_JS, boardNewJs], [BOARD_KEYS_JS, boardKeysJs], [TASK_DRAWER_JS, taskDrawerJs], [PICK_LIST_JS, pickListJs], [INVITE_SHEET_JS, inviteSheetJs], [INVITE_PAGE_JS, invitePageJs], [QUESTION_FILES_JS, questionFilesJs], [QUESTION_CARD_JS, questionCardJs], [QUESTIONS_JS, questionsJs], [PICTURE_SHEET_JS, pictureSheetJs], [PEOPLE_DATA_JS, peopleDataJs], [PEOPLE_TILES_JS, peopleTilesJs], [PEOPLE_MAP_JS, peopleMapJs], [PEOPLE_JS, peopleJs], [POSITION_CARD_JS, positionCardJs], [LEAVING_CARD_JS, leavingCardJs], [LEAVING_SHEET_JS, leavingSheetJs], [MIC_ACCESS_JS, micAccessJs], [LINK_QUESTION_JS, linkQuestionJs], [LINKS, linksJs], [MARKDOWN, markdownJs], [MEMORY_JS, memoryJs], [NOTES_JS, notesJs], [ROUTINES_JS, routinesJs], [SETTINGS_JS, settingsJs], [TASK_JS, taskJs], [TASKS_JS, tasksJs], [PET_MOSH_JS, petMoshJs], [TASK_FILTER_JS, taskFilterJs], [TASK_PARTS_JS, taskPartsJs], [TASK_SURFACE_JS, taskSurfaceJs], [TASK_MOTION_JS, taskMotionJs], [TASK_FORMS_JS, taskFormsJs], [TASK_ACTIONS_JS, taskActionsJs], [NOTION_PAGE_JS, notionPageJs], [PAGES_JS, pagesJs], [SKILLS_JS, skillsJs], [BRIEF_JS, briefJs], [FEEDBACK_SHARED_JS, feedbackSharedJs], [FEEDBACK_FORM_JS, feedbackFormJs], [FEEDBACK_CASES_JS, feedbackCasesJs], [SYNC_JS, syncJs], [QUOTE_JS, quoteJs], [PAGE_ASK_JS, pageAskJs], [SHEET_JS, sheetJs], [SOURCES_JS, sourcesJs], [FILES_JS, filesJs], [ATTACH_JS, attachJs], [VIEWER_JS, viewerJs], [VOICE_JS, voiceJs], [FOLD_JS, foldJs], [DRAW_JS, drawJs], [WORK_JS, workJs], [ITEMS_JS, itemsJs], [DECKS_JS, decksJs], [CARDS_JS, cardsJs], [CONVERSATIONS_JS, conversationsJs], [MENU_JS, menuJs], [THREAD_JS, threadJs], [WAITING_JS, waitingJs], [CHAT_JS, chatJs], [LINK_CHOICE_JS, linkChoiceJs], [MENTION_JS, mentionJs], [SKILL_SHEET_JS, skillSheetJs], [FORM_SHEET_JS, formSheetJs], [ROUTINE_SHEET_JS, routineSheetJs], [DETAILS_JS, detailsJs], [DETAILS_VIEW_JS, detailsViewJs], [PAGE_JS, pageJs], [CHAT_CSS, chatCss], [SHELL, shell], [DETAILS_SHELL, detailsShell], [PAGE_SHELL, pageShell]]);
const stale = [...next].filter(([name, text]) => read(name) !== text).map(([name]) => name);

if (process.argv.includes('--check')) {
  if (stale.length > 0) {
    process.stderr.write(`Stale version stamps in ${stale.join(', ')}. Run node site/stamp.mjs.\n`);
    process.exitCode = 1;
  }
} else {
  for (const name of stale) writeFileSync(path.join(root, name), next.get(name));
}

const wrong = wrongStamps();
if (wrong.length > 0) {
  process.stderr.write(`Wrong version stamps: ${wrong.join(', ')}. Each needs the hash of its file, set in site/stamp.mjs.\n`);
  process.exitCode = 1;
}
