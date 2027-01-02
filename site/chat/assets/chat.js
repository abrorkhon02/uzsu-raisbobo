// The chat screen of the Telegram Mini App. Three parts: a controller (state and the four API calls), a pure view
// that turns the state into plain node trees, and the browser glue. Answer and history text is only ever put on the
// page through the shared Markdown module's mount (createElement and textContent), never through an HTML parser.

import './press.js?v=9c4bf0f99266';
import { applyTheme, centered, el, icon, keepsOpen, reloadButton, reloading } from './common.js?v=7b3fe16f990a';
import { cut, TEXT_MAX } from './formSheet.js?v=8c4e6ea50aeb';
import { skillSheet } from './skillSheet.js?v=2168b2e9ec02';
import { linkOf, linkQuestion, openLink } from './links.js?v=639101a03f4e';
import { linkChoice } from './linkChoice.js?v=7a31ddafa816';
import { cardsOf, copyBlock, drawNumbered, isSource, keyLinks, mount as mountTree, parseInline, readBlocks, takeSources, textOf, withCopy } from './markdown.js?v=3520b6c98633';
import { keepsVertical, sheetOff, sheetPull } from './sheet.js?v=35121cd8a32a';
import { sourceLayers, sourceRow } from './sources.js?v=96b20ef590cf';
import { answerText, placeOf, quoteAt, quotedIn, quoteOf, quoting, replyBar, replying, selectionPop } from './quote.js?v=cf67e54a6386';
import { CAME_KEY, DRAFT_KEY, keyShaped, MAX_MESSAGE_ID, MAX_QUOTE_CHARS, MAX_TEXT_CHARS, MIN_MESSAGE_ID, PAGE_ID, markFromChat, sessionStore, STARTED_KEY, takeCame, takeFollowUp } from './handoff.js?v=837359d504e4';
import { bubbleFiles, fileRecord, goesAlong, HEIC, paintProgress, refusalLine, refusalOf, splitStored, uploadLine, uploadRequest, uuid } from './files.js?v=a281a60b0344';
import { keyedList } from './list.js?v=ba275a713360';
import { afterDraw, appear, CALM_MS, CURVE, ENTER, enterSheet, farewell, listMotion, rowSlot, wayOut, spendTap } from './motion.js?v=3b9f05f6c709';
import { longTexts } from './fold.js?v=9c6e6cbc60b4';
import { messageJump, startAddress, startHandOver, startQuestion, takePlace, startPosition, takeTarget } from './launchPlace.js?v=3c11991c77a6';
import { positionCards, positionSlot } from './positionCard.js?v=bdb4fde2f720';
import { askToWrite } from './writeAccess.js?v=c4fdb91ce0c9';
import { readingPlace } from './place.js?v=cd97092d4cff';
import { attachMenu, trayDrawing } from './attach.js?v=fed0443350c0';
import { pictureViewer } from './viewer.js?v=6b0b4c3813e5';
import { lineKey, lineUndone, linesCome, memoryLines, memoryOf, NOTE_CHANGED, NOTE_FULL, NOTE_UNDO_FAILED } from './memory.js?v=7418b04f45f1';
import { memoryPage } from './notes.js?v=2be42b8d1885';
import { detailsView } from './detailsView.js?v=1228f0ba430f';
import { settingsPage } from './settings.js?v=90ac7bd35c98';
import { pagesPage } from './pages.js?v=e57dae8f0195';
import { tasksPage } from './tasks.js?v=cddfcbcc173e';
import { remindersPage, routinesPage } from './routines.js?v=1007c7a761d7';
import { newsPage, skillsPage } from './skills.js?v=80dceea1dace';
import { FULL as ROUTINES_FULL, GONE as ALREADY_DELETED, NEW_ROUTINE, routineSheet } from './routineSheet.js?v=2a5771e1f36a';
import { briefBlocks, isBrief } from './brief.js?v=cb0b145cefbb';
import { feedbackForm } from './feedbackForm.js?v=93ba244b5eed';
import { feedbackCases } from './feedbackCases.js?v=733eb17ba912';
import { questionCards } from './questionCard.js?v=a16c71f83d14';
import { questionsPage } from './questions.js?v=2ba5489961e2';
import { peoplePage } from './people.js?v=f4e559a21bf9';
import { chatCalls, conversationStore } from './conversations.js?v=62a1aad456b4';
import { threadViews } from './thread.js?v=68cf0a2e2ae5';
import { answeredPicks, droppedLine, feedbackWords, joinPicks, MAX_PICKS, mentionBox, pickBody, pickRow, PICKS_FULL, readPicks, roomFor, commandStart, skillStarting, suggestedName, wordsOf as typedWords } from './mention.js?v=e44764096039';
import { announcer, backSteps, pageHold } from './layers.js?v=18e5f0c1c4dc';
import { DELETE_FAILED, navigation } from './menu.js?v=d617f1181b3a';
import { asksElsewhere, byAge, mergeRows, placeUnsent, printed, watchChanges } from './sync.js?v=c0f52b3beb01';
import { FINAL_REFUSALS, hearAndSend, storedVoice, transcriptLine, voiceComposer, voicePlayer, voiceRefusalLine, voiceRow } from './voice.js?v=4a66dd4788a6';
import { micAccess } from './micAccess.js?v=78b92dc1e101';
import { cardsView } from './cards.js?v=00712d47a898';
import { passOn as sendInvite } from './inviteSheet.js?v=3ec654aafbf5';
import { actAnswered, changeLeaving, leavingSlot, leavingsBusy, leavingView, nextLeavings, pressAnswered, readLeavings } from './leavingCard.js?v=538d4ae5ca03';
import { leavingSheet } from './leavingSheet.js?v=11a06cb40302';
import { answeredCards, cardsBusy, changeCards, deckSpots, heirsOf, newestOf, nextDecks, pressable, readCards, seenCards, underChange, undoneCards } from './decks.js?v=f1325bc62fa7';
import { chooseStep, fixed, leaveCard, wantStep } from './steps.js?v=e169a2903f80';
import { faceView } from './face.js?v=ed029d984c52';
import { keepRead, markOf, nextRun, planOf, QUIET_MS, showsRun, workView } from './work.js?v=694190c5c649';
import { joinWaiting, keepWaiting, keptWaiting, unsentStore, waitingRow } from './waiting.js?v=bd4a1bdf1f36';

export { DRAFT_KEY, FOLLOWUP_KEY, FROM_CHAT_KEY, MAX_QUOTE_CHARS, STARTED_KEY, markFromChat, takeFollowUp } from './handoff.js?v=837359d504e4';
export { icon } from './common.js?v=7b3fe16f990a';
export { quoteOf } from './quote.js?v=cf67e54a6386';

export const AVATAR_SRC = '/app/assets/rais-avatar.png?v=670f9e33f46a';
/** Where the details form stands on its own, and the start parameter that asks for it at the launch. */
const DETAILS_PATH = '/app/details';
const DETAILS_PARAM = 'details';
const MEMORY_PARAM = 'memory';
const CASES_PARAM = 'cases';
const FOLLOW_UP = 'Ask a follow-up';
const RETRY_MS = 4000;
const MAX_RETRY_MS = 60000;
const PAGE_SIZE = 50;
/** Where the ids of a delete that can still be undone stand, so that it is made at the next opening if the app closes first. */
const DELETE_KEY = 'rais.delete';
/** How long Telegram's sign-in serves the checks of an open chat: the 24 hours the server accepts, less room for a phone clock that is off. */
const SIGN_IN_MS = (24 * 60 - 5) * 60 * 1000;
/** How close together the events of one return to the page arrive. */
const ONE_RETURN_MS = 1000;
const SUGGESTIONS = ['Remind me about Friday at 9', 'What can you help me with?', 'Draft the weekly report'];
const GAP_MS = 6 * 60 * 60 * 1000;

const LIMIT_NOTE = 'You’ve reached today’s question limit.';
const POST_GROUPS_NOTE = 'Only groups we share, where you may post.';
const POST_LIMIT_NOTE = 'Too many posts. Try again in a few minutes.';
const POST_REFUSED_NOTE = 'You can’t post this answer there.';
const POST_FAILED_NOTE = 'Couldn’t post. Try again.';
const POST_PARTIAL_NOTE = 'Posted in part.';
const ANSWERED = 'Rais answered';
const NEXT_WAITS = 'Next message waiting';
const NEXT_NOT_SENT = 'Next message not sent';
const LOADING = 'Loading chat';
const SEND_FAILED = 'Couldn’t send. Try again.';
const CARD_NOTE = 'Rais sent the answer to your Telegram chat.';
/** How long the page offers to take a delete back; the server holds it for a minute. */
const UNDO_HELD_MS = 55_000;
/** The answer of a turn that did not work, as the server words it, and the sentence of its card. */
const FAILED_ANSWER = '⚠️ That did not work, and it is my fault. Try again in a bit.';
const FAILED_SENTENCE = 'That did not work, and it is my fault.';
/** Sent as a reply to a card that did not go through. */
const ASK_AGAIN = 'Try that again.';
const FILES_GONE_NOTE = 'Add your files again.';
const THREAD_FILES_NOTE = 'Files go in a chat, not in a thread.';
/** What a chat summary shows once its page no longer opens for the reader; an answer page says the same. */
const SUMMARY_CLOSED = 'This answer isn’t available to you.';
const REACT_FAILED_NOTE = 'Couldn’t react. Try again.';
const REACT_LIMIT_NOTE = 'Too many reactions. Try again in a few minutes.';
/** The emojis a reaction may be, as the server lists them, with their spoken names; the first six are the quick row. */
const REACTIONS = new Map([
  ['👍', 'thumbs up'], ['❤️', 'heart'], ['😂', 'laughing'], ['🎉', 'party'], ['🤔', 'thinking'], ['🙏', 'folded hands'],
  ['🔥', 'fire'], ['👏', 'clapping hands'], ['😍', 'heart eyes'], ['😮', 'surprise'], ['😢', 'sad'], ['👎', 'thumbs down'],
  ['👀', 'eyes'], ['💯', 'hundred'], ['✅', 'check mark'], ['🤝', 'handshake'],
]);
const QUICK_REACTIONS = 6;
/** The picker's columns: the quick row and its plus button. */
const PICKER_COLUMNS = QUICK_REACTIONS + 1;
/** The live answer reveal: all words fade in over at most this long, however long the answer. */
const REVEAL_CAP_MS = 1200;
const REVEAL_WORD_MS = 200;
const REVEAL_BLOCK_MS = 220;
const REVEAL_STAGGER_MS = 22;
/** Room kept under the newest revealed word while the list walks down a long answer. */
const FOLLOW_ROOM_PX = 24;
/** The files of a paste or of what a keyboard put in; some browsers list them only as items. */
function pastedFiles(transfer) {
  const files = [...(transfer?.files ?? [])];
  if (files.length > 0) return files;
  return [...(transfer?.items ?? [])].flatMap((item) => (item.kind === 'file' ? [item.getAsFile()] : [])).filter((file) => file !== null);
}

/** The text beside a copied picture that is its address: Telegram for Android puts one there. */
const ADDRESS = /^(?:(?:https?|content|file):\/\/|data:|blob:)\S+$/i;

/**
 * Whether a paste is meant as its files. Text copied with a picture of itself, as office programs do, stays text; a
 * copied file brings only its name or its address along.
 */
const goesAsFile = (copied, files) => copied === '' || ADDRESS.test(copied) || files.some((file) => file.name !== '' && copied.includes(file.name));

/** Keys that scroll a list. */
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

// Controller

function isRow(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    Number.isSafeInteger(value.id) &&
    (value.role === 'rais' || value.role === 'user') &&
    typeof value.at === 'string' &&
    typeof value.markdown === 'string'
  );
}

/** The line about waiting questions a send's answer may bring, for under that answer; null for none. */
function mentionOf(value) {
  if (typeof value?.text !== 'string' || typeof value.label !== 'string' || startQuestion(value.target) === null) return null;
  // The sign of Telegram gives way to the app's own.
  return { text: value.text.replace(/^💬\s*/u, ''), label: value.label, target: value.target };
}

/** It stands for this visit only, as the day's one mention was taken with it. */
const mentionLine = ({ mention }) =>
  mention === undefined
    ? []
    : [el('div', { class: 'qmention' }, icon('chat', 18, '2'), el('p', null, mention.text), el('button', { class: 'mb sec', type: 'button', 'data-action': 'q-mention', 'data-id': mention.target }, mention.label))];

function rowFrom(value) {
  const row = { id: value.id, role: value.role, at: value.at, markdown: value.markdown };
  if (typeof value.pageId === 'string' && PAGE_ID.test(value.pageId)) row.pageId = value.pageId;
  if (Array.isArray(value.sources)) {
    const sources = value.sources.filter(isSource);
    if (sources.length > 0) row.sources = sources.map((source) => ({ title: source.title, url: source.url, ...(source.ours === true ? { ours: true } : {}) }));
    // The marks count the sources as they came.
    if (sources.length > 0 && sources.length === value.sources.length && Array.isArray(value.marks)) row.marks = value.marks;
  }
  if (REACTIONS.has(value.reaction)) row.reaction = value.reaction;
  const memory = value.role === 'rais' ? memoryOf(value.memory) : [];
  if (memory.length > 0) row.memory = memory;
  if (value.role === 'rais' && value.card === true) row.card = true;
  // An answer the server holds no row of: only its text can be used.
  if (value.role === 'rais' && value.unsaved === true) row.unsaved = true;
  if (value.role === 'rais' && value.summary === true) {
    // The history row of a summary holds a neutral line; its text comes beside it, and only while its page opens.
    row.summary = true;
    if (typeof value.firstPart === 'string') row.markdown = value.firstPart;
    // The marks belong to the text of the history row.
    if (row.markdown !== value.markdown) delete row.marks;
    if (value.closed === true) {
      row.closed = true;
      row.markdown = SUMMARY_CLOSED;
      delete row.marks;
      delete row.pageId;
    }
  }
  // An answer shown whole comes with the text of its page beside the first part.
  if (value.role === 'rais' && row.closed !== true && typeof value.whole === 'string') Object.assign(row, { markdown: value.whole, whole: true });
  // A long answer without a page comes whole beside its first part, for the thread opened from it. The part is the start of
  // the whole, so the marks count in both; those past its end are not drawn.
  if (value.role === 'rais' && row.summary !== true && typeof value.firstPart === 'string') Object.assign(row, { full: row.markdown, markdown: value.firstPart });
  if (value.role === 'rais' && row.closed !== true && (value.thread === 'button' || value.thread === 'offer')) row.thread = value.thread;
  // Whether its page opens could not be told just now: what the page shows of it already stays.
  if (value.role === 'rais' && value.unproven === true) row.unproven = true;
  if (value.role === 'user') {
    // A stored question names its files on lines of their own; they are drawn as tiles, never as brackets. What is left
    // may be a recording.
    const { files, text } = splitStored(value.markdown);
    if (files.length > 0) Object.assign(row, { files, markdown: text });
    const spoken = storedVoice(files.length > 0 ? text : value.markdown);
    if (spoken !== null) Object.assign(row, { voice: { caption: spoken.caption }, markdown: spoken.words });
  }
  const picks = value.role === 'user' ? readPicks(value.mentions) : [];
  if (picks.length > 0) row.mentions = picks;
  // Words quoted from a page are stored with its pick, not as the reply of the row.
  const paged = picks.find((pick) => pick.quote !== undefined);
  if (paged !== undefined) row.reply = { page: paged.id, quote: paged.quote };
  // The server says which message started a skill.
  if (value.role === 'user' && typeof value.skill?.id === 'string' && typeof value.skill.name === 'string') row.skill = { id: value.skill.id, name: value.skill.name };
  if (value.role === 'user' && value.reply !== null && typeof value.reply === 'object') {
    const { messageId, quote } = value.reply;
    const quoteOk = typeof quote === 'string' && quote !== '' && quote === quote.trim() && quote.length <= MAX_QUOTE_CHARS;
    const idOk = typeof messageId === 'number' && Number.isInteger(messageId) && messageId >= MIN_MESSAGE_ID && messageId <= MAX_MESSAGE_ID;
    if (idOk && quote === undefined) row.reply = { messageId };
    else if (idOk && quoteOk) row.reply = { messageId, quote };
    // Without a message it quotes the answer its thread follows.
    else if (messageId === undefined && quoteOk) row.reply = { quote };
  }
  return row;
}

/** The first line of an answer, shortened: the subtitle of the target sheet. */
export function titleOf(markdown) {
  const first = readBlocks(markdown).find((block) => block.opener !== undefined || ['p', 'h3', 'ul', 'ol', 'blockquote'].includes(block.node.tag));
  let nodes = [];
  if (first !== undefined) {
    if (first.opener !== undefined) nodes = parseInline(first.opener);
    else if (first.node.tag === 'ul' || first.node.tag === 'ol') nodes = first.node.children[0]?.children ?? [];
    else nodes = first.node.children ?? [];
  }
  const text = spacedText(nodes).replace(/\s+/g, ' ').trim();
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

/** Elements drawn apart from their neighbours: their words never run into each other. */
const APART = new Set(['br', 'p', 'h3', 'blockquote', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td']);

/** The text of a rendered tree, with a space around every element drawn apart. */
function spacedText(nodes) {
  return nodes
    .map((node) => {
      if (typeof node === 'string') return node;
      const text = spacedText(node.children ?? []);
      return APART.has(node.tag) ? ` ${text} ` : text;
    })
    .join('');
}

/** The plain text of an answer, collapsed to single spaces, for the reply bar and quote. */
export function plainTextOf(markdown) {
  const parts = readBlocks(markdown).map((block) => spacedText(block.opener === undefined ? [block.node] : parseInline(block.opener)));
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/** The reaction a row shows: what the reader set since the row was read, else what it was read with. */
function reactionIn(state, row) {
  const set = state.reactions[row.id];
  return set === undefined ? row.reaction : (set ?? undefined);
}

/** Every file the chat holds: those of the tray and those on a question's row. */
const allFiles = ({ tray, rows, waiting }) => [...tray, ...(waiting?.files ?? []), ...rows.flatMap((row) => row.files ?? [])];

/** The rows without the messages in `gone`, and without the quotes of them, as the server keeps them. */
const without = (rows, gone) => rows.filter((row) => !gone.has(row.id)).map((row) => (row.reply !== undefined && gone.has(row.reply.messageId) ? { ...row, reply: undefined } : row));

/** The state the page shows: its rows without the messages whose delete can still be undone. */
const shownState = (state) => (state.hidden === undefined || state.hidden.length === 0 ? state : { ...state, rows: without(state.rows, new Set(state.hidden)) });

/**
 * The chat's state and its server calls. `api` has history(before), news(from), changes(), send(text, clientId, pageId, reply, fileIds, change),
 * targets(), post(answerId, chatId), react(messageId, emoji) and unload(fileId), each resolving to { status, body }
 * (status 0 for a network failure), and upload(blob, fileId, name, onProgress), which gives { done, abort }. voice(blob,
 * clientId, type) and sendVoice(clientId, pageId, reply) serve a recording. `urls` makes and releases the object URLs of
 * chosen pictures and recordings. `fits(text)` tells whether the composer can take a text back next to what was typed
 * since, `blank()` whether its field is empty, `onScreen()` whether this chat is the one shown,
 * `arriving()` whether its newest answer is still coming into view there: the page calls `goOn` once that is over.
 */
export function createChat({ api, newId, now, urls = globalThis.URL, fits = () => true, blank = () => true, onScreen = () => true, arriving = () => false, held = () => false, sending = () => {}, gone = () => false, placed = () => Promise.resolve(null), fileKey, keyed = () => {}, commanded = () => {}, skillNamed = () => undefined }) {
  let state = {
    phase: 'loading',
    rows: [],
    hasMore: false,
    olderBusy: false,
    olderFailed: false,
    pending: null,
    waiting: null,
    failed: [],
    limit: false,
    draft: null,
    draftPage: null,
    copied: null,
    posted: {},
    sheet: null,
    note: null,
    anchor: 'end',
    answered: 0,
    reply: null,
    menu: null,
    highlight: null,
    highlightPart: null,
    // Words a send gives back are the draft of their conversation. `formAsked` is its one ask for the
    // details form, used up when the form opens.
    formAsked: false,
    unstored: false,
    reactions: {},
    picker: null,
    tray: [],
    details: false,
    sealing: false,
    answering: false,
    hidden: [],
    run: null,
    plans: [],
    decks: [],
    leavings: [],
  };
  /** The delete calls under way: a question goes out only after them, so Rais never reads a message taken out. */
  const removing = new Set();
  const listeners = new Set();
  const uploadListeners = new Set();
  const tell = (type, value) => {
    for (const listener of uploadListeners) listener(type, value);
  };
  /** The object URLs of chosen pictures and recordings, released once neither the tray nor a bubble shows them. */
  const pictures = new Set();
  /** What the reader removed and can still bring back: its files and recording stay until then. */
  const lifted = new Set();
  const releasePictures = () => {
    if (pictures.size === 0) return;
    const apart = [state.waiting, ...lifted].filter((item) => item !== null);
    const shown = new Set([...allFiles(state), ...apart.flatMap((item) => [...item.files, item.voice])].map((held) => held?.url).concat(state.rows.map((row) => row.voice?.url)));
    for (const url of pictures) {
      if (shown.has(url)) continue;
      pictures.delete(url);
      urls.revokeObjectURL(url);
    }
  };
  /** One entry per answer with a react call under way: what the server holds and what the reader wants, null for none. */
  const reacting = new Map();
  /** The reply bar each sent reply was taken from, for a send the details form hands back. */
  const bars = new WeakMap();
  /** The mark of the state the rows were last read in, as the history gave it; null has the next check read again. */
  let mark = null;
  /**
   * Set as a send is answered by a card alone, with the cards the page held as it went out: until the next check says
   * whether that card shows here. One that does not is said to be in Telegram.
   */
  let cardOwed = null;
  /** How often the reader has opened this chat or come back to it. */
  let visits = 0;
  /**
   * The reader opened the chat or came back to it: the next check reads the history whatever the mark says, since
   * losing access to a summary or its thread is no change of the conversation.
   */
  const reread = () => {
    visits += 1;
    mark = null;
  };
  /** The cards with a change typed in their own field. */
  const typing = new Set();
  /** The cards whose change was answered, until a read of the cards says whether it brought a new one. */
  const unread = new Set();
  /** The new version of each card that was replaced, and the message of each card the server told of, by id. */
  const heirs = new Map();
  const cardMessages = new Map();
  /** The bar of a message about a card, naming the newest version of that card. */
  const barNow = (bar) => {
    const id = bar?.card === undefined ? undefined : newestOf(heirs, bar.card);
    return id === bar?.card ? bar : { ...bar, card: id, messageId: cardMessages.get(id) ?? bar.messageId };
  };
  /** The card a question changes, undefined for any other. */
  const changeOf = (sent) => revised(bars.get(sent?.reply));
  const revised = (bar) => (bar?.revises === true ? barNow(bar).card : undefined);
  /**
   * The cards a change is on its way for: in the reply bar, the waiting message, a question under way or one not sent.
   * With `typing` the one place that says so; `pressable` and `fixed` read it off the card.
   */
  const changing = ({ reply, waiting, pending, failed }) => new Set([...[...unread].map((id) => newestOf(heirs, id)), revised(reply), revised(waiting?.bar), changeOf(pending), ...failed.map(changeOf)]);
  /** `told` is what the server said of the answer under way, undefined for a change of the page alone. */
  const set = (patch, anchor = 'keep', told) => {
    const { pending, failed, run: before } = state;
    const listed = told === undefined ? null : readCards(told);
    for (const { id, messageId } of listed ?? []) cardMessages.set(id, messageId);
    for (const [id, heir] of heirsOf(listed ?? [])) heirs.set(id, heir);
    const next = { ...state, ...patch, anchor };
    next.reply = barNow(next.reply);
    const waitsOn = barNow(next.waiting?.bar);
    if (waitsOn !== next.waiting?.bar) next.waiting = { ...next.waiting, bar: waitsOn };
    const run = nextRun(before, next, told, now().getTime());
    next.rows = keepRead(next.rows, state.rows, before, run);
    const asked = changeOf(pending);
    if (asked !== undefined && next.pending === null && !changing(next).has(asked)) unread.add(asked);
    // A check that ran beside the answer may have been asked before it.
    if (listed !== null && told.answering !== true) unread.clear();
    const decks = underChange(nextDecks(next.decks, listed, next.rows), typing, changing(next));
    const leavings = nextLeavings(next.leavings, told === undefined ? null : readLeavings(told));
    // News that changes neither the chat, the run nor a card is none.
    if (told !== undefined && run === before && decks === state.decks && leavings === state.leavings && Object.keys(patch).length === 0) return;
    const plan = before === null || run?.key === before.key || told?.steps === undefined ? null : planOf(before, next, told.steps);
    state = { ...next, run, decks, leavings, ...(plan === null ? {} : { plans: [...next.plans, plan] }) };
    // Whatever ends the question without its answer on the page leaves the waiting message to the reader.
    if (pending !== null && state.pending === null && state.waiting?.stage === 'waiting') state = { ...state, waiting: { ...state.waiting, stage: 'held', behind: pending.localId } };
    // Another question asked before it went: it waits for that answer as well.
    if (pending === null && state.pending !== null && state.waiting?.stage === 'due') state = { ...state, waiting: { ...state.waiting, stage: 'waiting' } };
    // What a read leaves out for the bubble of a send depends on how that send stands.
    if (state.pending !== pending || state.failed !== failed) mark = null;
    for (const listener of listeners) listener(state);
    releasePictures();
  };
  const rowOf = (id) => state.rows.find((row) => String(row.id) === String(id));
  const filesOn = (id) => rowOf(id)?.files ?? [];
  /** The files of the question that waits for its answer. */
  const sentFiles = () => (state.pending === null ? [] : filesOn(state.pending.localId));
  /** The text the history last gave for each row on the page; a row without one is known from the reply to a send alone. */
  let readAs = new Map();
  /** How each send the server holds came out, by its client id: 'answered' or 'unanswered'. */
  const ended = new Map();
  /** The messages a read of the history no longer had. One that only left the page to load again on the way up is not among them. */
  const lost = new Set();
  /** Notes which rows of the page the rows just read leave out; `cut` says that older ones than those may still stand. */
  const noteLost = (rows, cut) => {
    const ids = new Set(rows.map((row) => row.id));
    for (const row of state.rows) if (row.local !== true && !ids.has(row.id) && !(cut && (rows.length === 0 || byAge(row, rows[0]) < 0))) lost.add(row.id);
  };
  /** Whether the reader may still see the message a reply names, as far as the page knows. */
  const quotable = (id, { rows, hasMore } = state) => {
    // The answer a thread follows is read apart from its messages, and takes the thread with it.
    if (id === undefined) return true;
    const row = rows.find((item) => item.id === id);
    return row === undefined ? hasMore && !lost.has(id) : row.closed !== true;
  };
  /** The bar of a quoted reply, or null once its message is gone or closed: the quote goes with it. */
  const barOn = (bar, on) => {
    if (bar === null || bar === undefined) return null;
    // The list of a thread holds no card message, and what a card came to is the server's to say.
    return bar.card !== undefined || quotable(bar.messageId, on) ? bar : null;
  };

  /** The ids of the sends the server has a row of. */
  const storedSends = new Set();
  const noteStored = (rows) => {
    for (const row of rows) if (typeof row.clientId === 'string') storedSends.add(row.clientId);
  };
  /** Whether a question an earlier visit kept is in the history after all: it stands there, and is not asked again. */
  const keptAndStored = (item) => item.kept === true && storedSends.has(item.sentAs ?? item.clientId);

  /** The questions not sent that the rows just read show were sent after all: they are noted as answered and leave the list. */
  const settleBy = (read) => {
    const settled = state.failed.filter((item) => isAnswered(read, item.clientId) || keptAndStored(item));
    // Noted before the change is told: a listener that finds a send nowhere takes it for dropped.
    for (const item of settled) ended.set(item.clientId, 'answered');
    return { settled, failed: settled.length === 0 ? state.failed : state.failed.filter((item) => !settled.includes(item)) };
  };
  /** A row just read, under the id of the bubble that was one of the `settled`. */
  const rowRead = (settled) => (row) => {
    const sent = row.role === 'user' ? settled.find((item) => item.clientId === row.clientId) : undefined;
    return sent === undefined ? rowFrom(row) : { ...rowFrom(row), localId: sent.localId };
  };

  /**
   * Reads the newest rows and today's limit, when the chat opens or is reloaded. A chat on screen is kept current by
   * `sync`, which leaves today's limit alone: a reload unlocks a new day.
   */
  /** With `again` the failed screen stands, its button turning, until the answer. */
  const load = async ({ again = false } = {}) => {
    mark = null;
    if (!again) set({ phase: 'loading', answering: false, busy: false });
    const { status, body } = await api.history();
    // A refusal of the answer a thread follows stands, whatever its own history says.
    if (state.phase === 'removed' && state.access !== undefined) return;
    // A conversation being deleted refuses until it is restored, and is read again when it is next shown.
    if ((status === 403 || isRemoved(status, body)) && gone()) return set({ phase: 'failed', busy: false });
    if (status === 403) return set({ phase: 'blocked' });
    if (isRemoved(status, body)) return set({ phase: 'removed' });
    if (status !== 200 || body === null || !Array.isArray(body.rows)) return set({ phase: 'failed', busy: status === 503 });
    // A question that was not sent outlasts the read, unless its answer is in it.
    const read = body.rows.filter(isRow);
    noteStored(read);
    const { settled, failed } = settleBy(read);
    // Stored without an answer, it stands here once, as the bubble that can be sent again.
    const waits = (row) => row.role === 'user' && failed.some((item) => item.clientId === row.clientId && rowOf(item.localId) !== undefined);
    const stored = read.filter((row) => !waits(row)).map(rowRead(settled));
    const rows = placeUnsent(stored, state.rows, failed);
    const hasMore = body.rows.length >= PAGE_SIZE;
    mark = body.mark ?? null;
    readAs = new Map(stored.map((row) => [row.id, row.markdown]));
    noteLost(rows, hasMore);
    // The limit is set from every read, so a reload of a chat that was locked unlocks it once the day has a free request again.
    const limit = body.limit === true;
    const note = limit ? { kind: 'info', text: LIMIT_NOTE } : state.note !== null && state.note.text === LIMIT_NOTE ? null : state.note;
    const menu = state.menu !== null && rows.some((row) => row.id === state.menu) ? state.menu : null;
    set({ phase: 'ready', answering: body.answering === true && asksElsewhere(rows, state.pending), details: body.details === true, rows, failed, hasMore, limit, note, menu, highlight: null, reply: state.reply?.kept === true ? barOn(state.reply, { rows, hasMore }) : null, reactions: {}, picker: null }, 'end', body);
    goOn();
  };

  const loadOlder = async () => {
    if (state.phase !== 'ready' || !state.hasMore || state.olderBusy) return;
    const oldest = state.rows.find((row) => row.local !== true);
    if (oldest === undefined) return;
    set({ olderBusy: true });
    const { status, body } = await api.history({ at: oldest.at, id: oldest.id });
    if (status !== 200 || body === null || !Array.isArray(body.rows)) return set({ olderBusy: false, olderFailed: true });
    const read = body.rows.filter(isRow);
    noteStored(read);
    const { settled, failed } = settleBy(read);
    const older = read.map(rowRead(settled));
    const sentBubbles = new Set(settled.map((item) => item.localId));
    for (const row of older) readAs.set(row.id, row.markdown);
    if (older.some((row) => row.unproven === true)) mark = null;
    const page = { hasMore: body.rows.length >= PAGE_SIZE, rows: [...older, ...state.rows.filter((row) => row.local !== true || !sentBubbles.has(row.id))] };
    return set({ olderBusy: false, olderFailed: false, failed, ...page, reply: barOn(state.reply, page) }, 'top');
  };

  /** Takes a read of the history from the page's oldest row on into the chat on screen, and draws nothing when it says nothing new. */
  const merge = (body) => {
    const read = body.rows.filter(isRow);
    noteStored(read);
    const fresh = read.map(rowFrom);
    /** The client id of the send each row came from, where the server still knows it. */
    const origin = new Map(read.map((row) => [row.id, row.clientId]));
    /** The questions of this page without an answer: the one under way and those not sent. */
    const own = [...(state.pending === null ? [] : [state.pending]), ...state.failed].flatMap((sent) => {
      const bubble = state.rows.find((row) => row.local === true && row.id === sent.localId);
      const running = sent === state.pending;
      // A send that failed here but was answered there: its reply was lost on the way.
      const settled = !running && (isAnswered(read, sent.clientId) || keptAndStored(sent));
      return bubble === undefined ? [] : [{ bubble, clientId: sent.kept === true ? (sent.sentAs ?? sent.clientId) : sent.clientId, running, settled }];
    });
    const settled = new Set(own.filter((item) => item.settled).map((item) => item.bubble.id));
    for (const item of own) if (item.settled) ended.set(item.clientId, 'answered');
    const merged = mergeRows(state.rows, { fresh, origin }, { readAs, own });
    noteLost(merged.filter((row) => row.local !== true), body.more === true);
    const hasMore = body.more === true || state.hasMore;
    // A question not stored yet has its quote from the page alone; the history leaves it out of the stored ones itself.
    const rows = merged.map((row) => (row.local === true && row.reply !== undefined && !quotable(row.reply.messageId, { rows: merged, hasMore }) ? { ...row, reply: undefined } : row));
    readAs = new Map(fresh.map((row) => [row.id, row.markdown]));
    // What the history holds replaces a reaction set on this visit.
    const reactions = Object.fromEntries(Object.entries(state.reactions).filter(([id]) => !readAs.has(Number(id))));
    // A read cut short holds the newest rows only: the older ones leave the page and load again on the way up.
    const flags = { hasMore, details: body.details === true, answering: body.answering === true && asksElsewhere(rows, state.pending) };
    const same = printed(rows, (row) => reactionIn({ reactions }, row)) === printed(state.rows, (row) => reactionIn(state, row));
    if (!same || Object.keys(flags).some((key) => flags[key] !== state[key])) {
      const ids = new Set(rows.map((row) => row.id));
      const still = (id) => (ids.has(id) ? id : null);
      set({
        rows,
        failed: settled.size === 0 ? state.failed : state.failed.filter((item) => !settled.has(item.localId)),
        reactions,
        ...flags,
        answered: state.answered + (rows.some((row) => row.role === 'rais' && rowOf(row.id) === undefined) ? 1 : 0),
        menu: still(state.menu),
        picker: ids.has(state.picker?.id) ? state.picker : null,
        reply: barOn(state.reply, { rows, hasMore }),
      }, 'keep', body);
    } else set({}, 'keep', body);
    mark = body.mark ?? null;
  };

  /** Locks the chat on the server's refusal of a reader who lost access; says whether `status` was one. */
  const locks = ({ status, body }) => {
    const refused = status === 403 || isRemoved(status, body);
    if (refused && !gone()) set({ phase: status === 403 ? 'blocked' : 'removed', pending: null });
    return refused;
  };

  /** Whether merging now would disturb the reader of this chat, or a call under way whose result the rows still lack. */
  const busy = (offScreen) => state.olderBusy || reacting.size > 0 || (!offScreen && held());

  /**
   * Checks whether the chat changed elsewhere and, only then, reads the history and merges it in, also while the
   * reader's own question is under way. Returns false for a check that failed. A read is dropped, and repeated by the
   * next check, when the page changed while it ran. A chat that is not on screen is only read with `offScreen`.
   */
  const sync = async ({ offScreen = false } = {}) => {
    if (state.phase !== 'ready') return true;
    const sought = state.failed.filter((item) => item.seeking === true);
    const owed = cardOwed;
    const check = await api.changes(state.pending?.clientId);
    // The look for the conversation a lost first send may have started has ended: other questions may go out again.
    if (check.seeking !== true && state.failed.some((item) => sought.includes(item))) {
      set({ failed: state.failed.map((item) => (sought.includes(item) ? { ...item, seeking: undefined } : item)) });
      goOn();
    }
    if (state.phase !== 'ready' || locks(check)) return true;
    askRunning();
    // A chat that is not stored yet has no mark, only the work of the send that starts it.
    if (check.status === 200 && check.body?.unborn === true) {
      set({}, 'keep', check.body);
      return true;
    }
    if (check.status !== 200 || typeof check.body?.mark !== 'string') {
      // Without word from the server nothing says that a tool of his still runs.
      if (state.run?.tool === true) {
        state = { ...state, run: { ...state.run, tool: false } };
        for (const listener of listeners) listener(state);
      }
      return false;
    }
    // Only a check asked after the answer can tell whether its card is here.
    if (owed !== null && owed === cardOwed) {
      cardOwed = null;
      const shows = readCards(check.body)?.some((card) => card.bare !== true && !owed.has(card.id)) === true || readLeavings(check.body)?.some((card) => !owed.has(card.id)) === true;
      if (!shows) set({ note: { kind: 'info', text: CARD_NOTE } });
    }
    const unchanged = check.body.mark === mark;
    if (busy(offScreen)) {
      // Only a read may end a run whose rows have changed: a check that says it is over waits for that read.
      if (unchanged || check.body.answering === true || check.body.work) set({}, 'keep', check.body);
      return true;
    }
    if (unchanged) {
      const answering = check.body.answering === true && asksElsewhere(state.rows, state.pending);
      set(answering === state.answering ? {} : { answering }, 'keep', check.body);
      return true;
    }
    const { rows, reactions } = state;
    const { at, id } = rows.find((row) => row.local !== true) ?? { at: new Date(0).toISOString(), id: 0 };
    const asked = visits;
    const news = await api.news({ at, id });
    const { status, body } = news;
    if (state.phase !== 'ready' || locks(news)) return true;
    if (status !== 200 || !Array.isArray(body?.rows)) return false;
    if (state.rows === rows && state.reactions === reactions && !busy(offScreen)) merge(body);
    // A read asked before the reader came back does not count for that visit.
    if (asked !== visits) mark = null;
    // A page of a row could not be judged: read again, later each time.
    return typeof body.mark === 'string';
  };
  /** Reads this chat again for a thread on screen that shows one of its answers; false when no read of it landed. */
  const lookAgain = async () => {
    reread();
    const done = await sync({ offScreen: true });
    return state.phase === 'ready' ? done && mark !== null : state.phase === 'blocked' || state.phase === 'removed';
  };

  const cardById = (id) => state.decks.flatMap((deck) => deck.items).find((item) => item.id === id);
  const changeCard = (id, change) => set({ decks: changeCards(state.decks, [id], change) });
  /** When the Undo of each deleted card leaves the page. */
  const undoTimers = new Map();
  /** The Undo of a delete stands for a minute, and anew after a press that brought back only a part. */
  const holdUndo = (id) => {
    if (cardById(id)?.undo !== true) return;
    globalThis.clearTimeout(undoTimers.get(id));
    undoTimers.set(id, globalThis.setTimeout(() => changeCard(id, ({ undo: _, ...item }) => item), UNDO_HELD_MS));
  };
  /** One call for the cards of one press; what it brings back stands on them, and the next check reads the chat again. */
  const confirm = async (ids, how) => {
    // The steps of a list card that the person left out or skipped.
    const out = Object.fromEntries(ids.map(cardById).filter((item) => item?.out?.length > 0).map((item) => [item.id, item.out]));
    const without = Object.keys(out).length > 0 ? { without: out } : {};
    const reply = await api.confirm(how === 'own' ? { own: ids[0], ...without } : how === 'skip' ? { skip: ids } : { cards: ids, ...without });
    if (state.phase !== 'ready' || locks(reply)) return;
    mark = null;
    // Without an answer of the server itself, the press may have run.
    const lost = reply.status === 200 || reply.status === 0 || (reply.status >= 500 && reply.body?.state !== 'busy');
    set({ decks: answeredCards(state.decks, ids, reply.status === 200 ? reply.body?.cards : undefined, lost) });
    for (const id of ids) holdUndo(id);
  };
  /** Takes back what a card deleted; a second tap while the first is on its way does nothing. */
  const undoCard = async (id) => {
    const item = cardById(id);
    if (state.phase !== 'ready' || item?.undo !== true || item.undoing === true) return;
    changeCard(id, (card) => ({ ...card, undoing: true }));
    const reply = await api.confirm({ undo: id });
    if (state.phase !== 'ready' || locks(reply)) return;
    mark = null;
    const result = reply.status === 200 ? reply.body?.cards?.[0] : undefined;
    set({ decks: undoneCards(state.decks, id, result) });
    if (result?.restored === 'part') holdUndo(id);
  };
  /**
   * Do it on one card ('own') or on those of a list ('cards'), or Cancel ('skip'). A card under way is not pressed a
   * second time.
   */
  const press = async (ids, how) => {
    if (state.phase !== 'ready') return;
    const going = ids.filter((id) => {
      const item = cardById(id);
      return item !== undefined && (how === 'skip' ? item.pending === undefined && !fixed(item) && (item.state === 'waiting' || item.state === 'left') : pressable(item));
    });
    if (going.length === 0) return;
    set({ decks: changeCards(state.decks, going, ({ again: _, lost: __, notSkipped: ___, ...item }) => ({ ...item, state: item.state === 'failed' ? 'waiting' : item.state, pending: how === 'cards' ? 'do' : how })) });
    await confirm(going, how);
  };
  const changeLeft = (id, change) => set({ leavings: changeLeaving(state.leavings, id, change) });
  /** A button of the card of a leaving. A card under way is not pressed a second time. */
  const pressLeaving = async (id, which) => {
    const card = state.leavings.find((one) => one.id === id);
    if (state.phase !== 'ready' || card === undefined || card.pending !== undefined) return;
    changeLeft(id, ({ said: _, ...item }) => ({ ...item, pending: which, calling: true }));
    const own = which === 'remove' || which === 'cancel';
    const reply = own ? await api.confirm(which === 'remove' ? { own: id } : { skip: [id] }) : await api.leavingAct({ id, choice: which });
    if (state.phase !== 'ready' || (own && locks(reply))) return;
    mark = null;
    changeLeft(id, (item) => (own ? pressAnswered : actAnswered)(item, reply));
  };
  /** A card another press was still at work on is asked about again with the next check. */
  const askRunning = () => {
    const asked = state.decks.flatMap((deck) => deck.items).filter((item) => item.ask !== undefined && item.pending === undefined);
    if (asked.length === 0) return;
    set({ decks: changeCards(state.decks, asked.map((item) => item.id), ({ ask, ...item }) => ({ ...item, pending: ask })) });
    for (const how of ['own', 'do', 'skip']) {
      const ids = asked.filter((item) => item.ask === how).map((item) => item.id);
      if (how === 'own') for (const id of ids) void confirm([id], 'own');
      else if (ids.length > 0) void confirm(ids, how === 'do' ? 'cards' : 'skip');
    }
  };
  const pickStep = (id, step, choice) => changeCard(id, (item) => chooseStep(item, step, choice));
  const leave = (id, step) => changeCard(id, (item) => leaveCard(item, step));
  /** The form of a card was saved: the server ended the card with it. */
  const savedCard = (id) => changeCard(id, (item) => ({ ...item, state: 'done' }));
  const seeCard = (id) => changeCard(id, (item) => ({ ...item, seen: true }));
  /** The bar of a message about a card. `said` are its words, which mean nothing in another chat. */
  const cardBar = (item, said) => ({ ...replying(''), messageId: item.messageId, card: item.id, said });
  /**
   * A change in the person's own words, as a reply to the card. While Rais answers it waits, together with what waits
   * already. False when the chat takes no question or the two cannot be one message. `step` is the one the words are for.
   */
  const changeRequest = (id, text, step) => {
    const item = cardById(id);
    if (item === undefined || text.length > MAX_TEXT_CHARS) return false;
    const bar = { ...cardBar(item, text), revises: true };
    const wanted = () => changeCard(id, (card) => wantStep(card, step));
    if (canSend(state)) {
      wanted();
      void send(text, null, bar);
      return true;
    }
    if (!canWait(state)) return false;
    const change = { text, files: [], bar, pageId: null, stage: 'waiting' };
    const waiting = state.waiting === null ? change : joinWaiting(state.waiting, change, 'waiting');
    if (waiting === null) return false;
    wanted();
    set({ waiting: { ...waiting, clientId: waiting.clientId ?? newId() } });
    return true;
  };
  /** Notes whether words stand in the field of a card. */
  const typeOnCard = (id, has) => {
    if (typing.has(id) === has) return;
    if (has) typing.add(id);
    else typing.delete(id);
    set({});
  };
  /** Words typed on a card that is over return to the composer, but never into a change of another card that stands there. */
  const keepTyped = (text) => (revised(state.reply) === undefined && fits(text) ? set({ draft: { text } }) : addUnsent({ text, pageId: null }));
  const askAboutCard = (id) => {
    const item = cardById(id);
    if (item === undefined || !canSend(state)) return;
    changeCard(id, (card) => ({ ...card, asked: true }));
    void send(ASK_AGAIN, null, cardBar(item, ASK_AGAIN));
  };
  /** The question above a failed answer, asked once more. The message that was held behind it waits for it again. */
  const askAnswerAgain = async (answerId) => {
    const at = state.rows.findIndex((row) => String(row.id) === String(answerId));
    const question = state.rows.slice(0, Math.max(0, at)).findLast((row) => row.role === 'user');
    if (question === undefined || question.markdown === '' || !canSend(state)) return;
    const { reply } = question;
    // A reply to a card that is still open is a change of it, which keeps that card from Do it once more.
    const asked = [...cardMessages].find(([, messageId]) => messageId === reply?.messageId)?.[0];
    const card = state.decks.flatMap((deck) => deck.items).find((item) => item.id === newestOf(heirs, asked) && (item.state === 'waiting' || item.state === 'left'));
    let plain = null;
    if (reply?.page !== undefined) plain = { ...quoting(reply.quote), page: reply.page };
    else if (reply !== undefined) plain = { ...replying(reply.quote ?? ''), ...(reply.messageId === undefined ? {} : { messageId: reply.messageId }) };
    const quoted = card === undefined ? plain : { ...cardBar(card, question.markdown), revises: true };
    // Its files came back to the tray with the failed answer.
    await ask(question.markdown, { files: reply === undefined ? freeFiles() : [], pageId: null, quoted, mentions: question.mentions, waiting: releasedBy(question.id, question.localId) });
  };

  let serial = 0;
  /** Numbers the chips of chosen files; chats that share a page share the counter. */
  const nextSerial = fileKey ?? (() => (serial += 1));
  /** Settles once the uploads of an earlier visit are cleared, so that clearing can never end one of this visit. */
  let cleared = Promise.resolve();
  const freeRoom = () => {
    cleared = api.unload();
  };
  /** The ids given up whose room is not known to be free: the unload under way, or null after one that failed. */
  const givenUp = new Map();
  const giveUp = (fileId) => {
    const call = api.unload(fileId).then(({ status }) => {
      if (status === 200) givenUp.delete(fileId);
      else givenUp.set(fileId, null);
    });
    givenUp.set(fileId, call);
    return call;
  };
  /** Settles once the room of every file given up is free, as far as the server can be reached: a failed unload is tried once more. */
  const roomFreed = async () => {
    await Promise.all([cleared, ...givenUp.values()]);
    await Promise.all([...givenUp].map(([fileId, call]) => call ?? giveUp(fileId)));
  };
  /** Gives up a file the chat no longer wants. An aborted upload may have arrived whole, so it is unloaded as well. */
  const drop = (file) => {
    if (!goesAlong(file)) return;
    file.status = 'gone';
    if (file.call === undefined) return;
    file.call.abort();
    void giveUp(file.fileId);
  };
  const uploadRuns = () => allFiles(state).some((file) => file.status === 'up');

  /**
   * Takes a question that was not sent out of the thread: its text and quoted reply return to the composer, `back` to
   * the tray. It stays as a question not sent when the composer has no room for the text, or holds another quote than
   * the question's own; the files in the tray are then its own, and go with its retry alone. With `keep` it stays in
   * any case, under the id it has: a recording cannot be typed again.
   */
  const withdraw = ({ back = [], keep = false, ...patch } = {}) => {
    const { text, pageId, reply, localId, voice, mentions } = state.pending;
    const picked = picksOf(mentions);
    const tray = [...back, ...state.tray];
    const asks = text !== '' || back.some(goesAlong) || (voice !== undefined && patch.limit === true);
    if (keep || (asks && ((text !== '' && !fits(text)) || (patch.formAsked === undefined && reply !== undefined && state.reply !== null)))) {
      const rows = state.rows.map((row) => (row.id === localId ? { ...row, files: [] } : row));
      for (const file of back) file.waitsFor = localId;
      // A recording is heard again under a new id.
      if (voice !== undefined && !keep) voice.words = undefined;
      return set({ rows, pending: null, tray, failed: [...state.failed, notSent({ clientId: keep ? state.pending.clientId : newId(), text, localId, pageId, reply, ...picked })], ...patch }, 'end');
    }
    const bar = bars.get(reply);
    return set({
      rows: state.rows.filter((row) => row.id !== localId),
      pending: null,
      tray,
      draft: text === '' && mentions === undefined ? null : { text, ...picked },
      reply: state.reply ?? barOn(bar === undefined ? null : { ...bar, kept: true }),
      ...patch,
    }, 'end');
  };

  /** A question of its own in the thread, not sent: for a message that can neither wait nor return to the composer. */
  const asUnsent = (message, patch = {}) => {
    const { local, reply } = bubbleOf(message.clientId, message);
    const { rows = state.rows, ...rest } = patch;
    set({ rows: [...rows, local], failed: [...state.failed, notSent({ clientId: message.clientId, text: message.text, localId: local.id, pageId: message.pageId ?? undefined, reply, ...picksOf(message.mentions) })], ...rest }, 'end');
  };

  /** The questions an earlier visit could not send without a connection, not sent here either, each under the id it had. */
  const restoreUnsent = (items) => {
    const known = new Set(state.failed.map((item) => item.clientId));
    for (const { clientId, sentAs, text, bar, pageId, mentions } of items) {
      if (known.has(clientId) || storedSends.has(sentAs ?? clientId)) continue;
      const { local, reply } = bubbleOf(clientId, { text, files: [], bar: bar ?? null, mentions });
      set({ rows: [...state.rows, local], failed: [...state.failed, notSent({ clientId, text, localId: local.id, pageId: pageId ?? undefined, reply, ...picksOf(mentions), lost: true, kept: true, ...(sentAs === undefined ? {} : { sentAs }) })] }, 'end');
    }
  };
  /** What a question not sent goes on as after the app has closed: its words, quote and page. */
  const unsentWords = () =>
    state.failed
      .filter((item) => item.lost === true && item.broke !== true && item.text !== '' && rowOf(item.localId)?.voice === undefined)
      .map(({ clientId, sentAs, text, localId, pageId, reply, mentions }) => ({
        // Without its files it is another message, which the server takes under another id, made from the one it had.
        ...((rowOf(localId)?.files ?? []).length === 0 ? { clientId, ...(sentAs === undefined ? {} : { sentAs }) } : { clientId: `r-${clientId}`.slice(0, 64), sentAs: sentAs ?? clientId }),
        text,
        bar: reply === undefined ? null : (bars.get(reply) ?? null),
        pageId: pageId ?? null,
        ...picksOf(mentions),
      }));

  /** A question not sent, for words that come back to this chat and have no room in its field. */
  const addUnsent = ({ text, pageId, reply = null, mentions }) => asUnsent({ clientId: newId(), text, files: [], bar: reply, pageId, ...picksOf(mentions) });

  /** Empties a chat that is gone of every question it did not send, with the files of the one that waited; returns their words, without those said to a card. */
  const takeUnsent = () => {
    const { rows, waiting } = state;
    const own = rows.filter((row) => row.local === true);
    if (own.length === 0 && waiting === null && state.draft === null) return [];
    set({ rows: rows.filter((row) => row.local !== true), failed: [], pending: null, waiting: null, draft: null });
    waiting?.files.forEach(drop);
    return [...own.map((row) => apart(row.markdown, cardWords.get(row.id))), apart(waiting?.text ?? '', waiting?.bar?.said)];
  };

  /** The waiting message once the question of the bubble or row `ids` is asked again: one held behind it waits for it once more. */
  const releasedBy = (...ids) => (state.waiting?.stage === 'held' && state.waiting.behind !== undefined && ids.includes(state.waiting.behind) ? { ...state.waiting, stage: 'waiting' } : state.waiting);

  /** Lets a message wait again, ahead of one that waits since then. */
  const waitAgain = (message, stage, patch = {}) => {
    const waiting = state.waiting === null ? { ...message, stage } : joinWaiting(message, state.waiting, stage);
    if (waiting === null) return asUnsent(message, patch);
    if (state.waiting?.clientId !== undefined) joinedAs.set(state.waiting.clientId, waiting.clientId);
    return set({ waiting, ...patch }, 'end');
  };

  /** The waiting message without a file that came to nothing: it is not sent by itself then. Null when that was all of it. */
  const waitingWithout = (file) => {
    const { waiting } = state;
    if (waiting === null || !waiting.files.includes(file)) return waiting;
    const files = waiting.files.filter((item) => item !== file);
    return files.length === 0 && waiting.text === '' && waiting.voice === undefined ? null : { ...waiting, files, stage: 'held', behind: undefined };
  };

  /**
   * A recording that waits and loses a file stands as a message not sent, like one that lost it on its way, so that it
   * has Try again. `back` returns to the tray and goes along then.
   */
  const waitingUnsent = (back, patch = {}) => {
    const { waiting } = state;
    waiting.voice.lostFile = true;
    for (const file of back) file.waitsFor = `l-${waiting.clientId}`;
    asUnsent({ ...waiting, files: [], bar: barOn(waiting.bar) }, { waiting: null, tray: [...back, ...state.tray], ...patch });
  };

  /** A recording that loses its files here takes what is added to the tray afterwards along on its next try. */
  const lostFiles = () => {
    if (state.pending.voice !== undefined) state.pending.voice.lostFile = true;
  };

  const filesGone = () => {
    lostFiles();
    sentFiles().forEach(drop);
    withdraw({ keep: state.pending.voice !== undefined, note: { kind: 'info', text: FILES_GONE_NOTE } });
  };

  /** Takes what an upload came to. */
  const settle = (file, status, body) => {
    const waiting = sentFiles().includes(file);
    file.blob = null;
    if (status === 200 && body !== null && typeof body === 'object' && typeof body.fileId === 'string') {
      Object.assign(file, { status: 'ready', progress: 1 });
      if (body.kind === 'image' || body.kind === 'pdf' || body.kind === 'text') file.kind = body.kind;
      if (typeof body.format === 'string') file.format = body.format;
      if (Number.isInteger(body.pages) && body.pages > 0) file.pages = body.pages;
      set(waiting ? { rows: [...state.rows] } : { tray: [...state.tray] });
      if (!uploadRuns()) tell('done');
      return;
    }
    if (status === 403 && !gone()) {
      file.status = 'gone';
      return set({ phase: 'blocked', pending: null });
    }
    if (status === 409 && body !== null && typeof body === 'object' && body.state === 'details') {
      file.status = 'gone';
      const tray = state.tray.filter((item) => item !== file);
      // The form comes first: a waiting question goes with it, whichever file was refused, else the composer's text stays as typed.
      if (state.pending?.uploading === true) return withdraw({ details: true, formAsked: true, tray });
      return set({ tray, waiting: waitingWithout(file), details: true, formAsked: true });
    }
    // The person cleared their uploads, from here or from another view of the chat.
    if (status === 410) {
      file.status = 'gone';
      if (waiting) return filesGone();
      if (state.waiting?.voice !== undefined && state.waiting.files.includes(file)) {
        state.waiting.files.forEach(drop);
        return waitingUnsent([], { note: { kind: 'info', text: FILES_GONE_NOTE } });
      }
      if (state.waiting?.files.includes(file)) return set({ waiting: waitingWithout(file), note: { kind: 'info', text: FILES_GONE_NOTE } });
      return set({ tray: state.tray.filter((item) => item !== file) });
    }
    Object.assign(file, { status: 'error', error: uploadLine(status, body, file.size), url: undefined });
    if (waiting) {
      lostFiles();
      return withdraw({ back: sentFiles(), keep: state.pending.voice !== undefined });
    }
    if (state.waiting?.voice !== undefined && state.waiting.files.includes(file)) return waitingUnsent(state.waiting.files);
    if (state.waiting?.files.includes(file)) return set({ waiting: waitingWithout(file), tray: [file, ...state.tray] });
    return set({ tray: [...state.tray] });
  };

  const upload = async (file) => {
    await roomFreed();
    if (file.status !== 'up') return;
    file.call = api.upload(file.blob, file.fileId, file.sendName, (part) => {
      file.progress = part;
      tell('progress', file);
    });
    const { status, body } = await file.call.done;
    if (file.status !== 'up') return;
    // Without an answer to read, the file may still have arrived and hold its room.
    if (body === null) void giveUp(file.fileId);
    settle(file, status, body);
  };

  /** Shows a chosen picture. A HEIC photo stays a tile unless this browser turns out to draw it, which only Apple's do. */
  const preview = async (file, blob) => {
    const url = urls.createObjectURL(blob);
    if (file.format === HEIC) {
      try {
        const image = new globalThis.Image();
        image.src = url;
        await image.decode();
      } catch {
        return urls.revokeObjectURL(url);
      }
      // It may have been removed or refused meanwhile.
      if (!goesAlong(file) || !allFiles(state).includes(file)) return urls.revokeObjectURL(url);
    }
    file.url = url;
    pictures.add(url);
    if (file.format === HEIC) set({ tray: [...state.tray], rows: [...state.rows] });
  };

  /** The question whose files still go up, as the composer's message it was; null when none waits. */
  const unsent = () => (state.pending?.uploading === true ? { text: state.pending.text, mentions: pickBody(state.pending.mentions), reply: bars.get(state.pending.reply) ?? null, pageId: null } : null);

  /** Takes chosen, pasted or dropped files into the tray and starts their uploads; a refused one shows why. */
  const addFiles = (chosen, { pasted = false } = {}) => {
    // A follow-up to an answer page takes no files.
    if (state.phase !== 'ready' || state.limit || state.draftPage !== null || chosen.length === 0) return;
    const tray = [...state.tray];
    const started = [];
    for (const blob of chosen) {
      const file = fileRecord(blob, `f${nextSerial()}`, pasted);
      // The server counts every file of the person that still waits for an answer.
      const held = [...tray.filter(goesAlong), ...(state.waiting?.files ?? []), ...sentFiles(), ...state.failed.flatMap((item) => filesOn(item.localId))];
      const refusal = refusalOf(file, held);
      if (refusal === null) {
        if (file.kind === 'image') void preview(file, blob);
        started.push(file);
      } else Object.assign(file, { status: 'error', error: refusalLine(refusal, file.size), blob: null });
      tray.push(file);
    }
    // The start of the uploads is told first: a refusal among the same files is the line that stays.
    if (started.length > 0) tell('start', started);
    set({ tray, note: state.note?.text === FILES_GONE_NOTE ? null : state.note });
    for (const file of started) file.done = upload(file);
  };

  /** Takes a chip out of the tray: an upload is cancelled, a waiting file is unloaded. */
  const removeFile = (key) => {
    const file = state.tray.find((item) => item.key === key);
    if (file === undefined) return;
    drop(file);
    set({ tray: state.tray.filter((item) => item !== file) });
  };

  /** Cancels an upload, in the tray or on a bubble; the only file of a question without text takes the question with it. */
  const cancelFile = (key) => {
    const sent = sentFiles();
    const file = sent.find((item) => item.key === key);
    if (file === undefined) return removeFile(key);
    const files = sent.filter((item) => item !== file);
    drop(file);
    if (files.length === 0 && state.pending.text === '' && state.pending.voice === undefined) return withdraw();
    set({ rows: state.rows.map((row) => (row.id === state.pending.localId ? { ...row, files } : row)) });
  };

  /** Puts the words of a quote known by its place alone on the question that waits for them; its bar keeps the place. */
  const withWords = (reply, quote) => {
    const named = quote === '' ? undefined : { quote };
    if (named !== undefined) bars.set(named, bars.get(reply));
    const put = ({ reply: _place, ...rest }) => ({ ...rest, ...(named === undefined ? {} : { reply: named }) });
    set({ pending: put(state.pending), rows: state.rows.map((row) => (row.id === state.pending.localId ? put(row) : row)) }, 'end');
    return named;
  };

  /** `change` is the card the question changes. A retry of one that may be stored names what the first send named. */
  const dispatch = async (clientId, text, pageId, reply, localId = `l-${clientId}`, change = changeOf({ reply })) => {
    // `away` marks words that came from a page. Sent and come to nothing, they are held, never put in the composer.
    const { mentions, away } = state.pending;
    const picked = picksOf(mentions);
    // The one spot where a place becomes words: a bar, a draft and a handed over question hold the place alone.
    const at = bars.get(reply)?.at;
    if (at !== undefined && reply.quote === undefined) {
      const quote = await placed(at);
      if (state.pending?.clientId !== clientId) return;
      // The answer could not be read just now: the question waits with its quote and never goes without it.
      if (quote === null) return set({ pending: null, failed: [...state.failed, notSent({ clientId, text, localId, pageId, reply, ...picked })] }, 'end');
      reply = withWords(reply, quote);
    }
    if (removing.size > 0) {
      await Promise.all(removing);
      // Withdrawn while it waited.
      if (state.pending?.clientId !== clientId) return;
    }
    let files = sentFiles();
    if (state.pending?.uploading === true) {
      await Promise.all(files.map((file) => file.done));
      // Withdrawn while it waited: cancelled, refused or handed on to the details form.
      if (state.pending?.clientId !== clientId) return;
      files = sentFiles();
      set({ pending: { ...state.pending, uploading: false }, rows: [...state.rows] }, 'end');
    }
    const fileIds = files.map((file) => file.fileId);
    const voice = state.pending?.voice;
    /** Keeps the question in the thread as one to retry. */
    const fail = (patch = {}, why = {}) => set({ pending: null, failed: [...state.failed, notSent({ clientId, text, localId, pageId, reply, change, ...picked, ...why })], ...patch }, 'end');
    /** The question was deleted, or the chat went and gave up its words, while the call ran. */
    const over = () => deleted.has(clientId) || (state.pending === null && (state.phase === 'blocked' || state.phase === 'removed'));
    let status;
    let body;
    const cardsHad = new Set([...state.decks.flatMap((deck) => deck.items.map((item) => item.id)), ...state.leavings.map((card) => card.id)]);
    if (voice === undefined) ({ status, body } = await api.send(text, clientId, pageId, reply, ...(mentions !== undefined ? [fileIds.length > 0 ? fileIds : undefined, change, pickBody(mentions)] : change !== undefined ? [undefined, change] : fileIds.length > 0 ? [fileIds] : [])));
    else {
      const onHeard = () => set({ rows: state.rows.map((row) => (row.id === localId ? { ...row, markdown: voice.words } : row)) });
      const result = await hearAndSend(api, voice, { clientId, pageId, reply, files: fileIds.length > 0 ? fileIds : undefined, onHeard });
      if (over()) return;
      if ('refusal' in result) {
        const chip = voiceChip('Voice message', voiceRefusalLine(result.refusal));
        if (FINAL_REFUSALS.has(result.refusal)) return withdraw({ back: [...files, chip] });
        return fail({ tray: [chip, ...state.tray.filter((file) => file.voice !== true)] });
      }
      ({ status, body } = result);
    }
    if (over()) return;
    // A message that holds an access key is kept nowhere on the server, and nowhere here: it leaves the list, its files go
    // back to the tray, and the key is taken to where it opens its report.
    const taken = status === 200 && body !== null && typeof body === 'object' ? body.state : undefined;
    // The words of a recording are gone with it, and there is nothing to give back.
    if (taken === 'access_key' || taken === 'feedback') {
      // Nothing is left unsent, so what waits behind it goes on as after an answer.
      const on = state.waiting?.stage === 'waiting' ? { waiting: { ...state.waiting, stage: 'due' } } : {};
      // Held in the chat, and nowhere else: words with a key the server saw may not be stored.
      if (away) {
        const kept = { ...state.pending.waited, files };
        const left = { rows: state.rows.filter((row) => row.id !== localId), pending: null, ...(taken === 'access_key' ? { unstored: true } : {}) };
        if (on.waiting === undefined) return waitAgain(kept, 'held', left);
        asUnsent(kept, { ...left, ...on });
        return goOn();
      }
      const { key, rest } = taken === 'access_key' && voice === undefined ? cutKeys(text, body.keys) : { key: '', rest: '' };
      if (rest === '') set({ rows: state.rows.filter((row) => row.id !== localId), pending: null, tray: [...files, ...state.tray], ...on });
      else {
        // The bubble loses the key too, since it stays in the thread when the field has no room for the words.
        set({ rows: state.rows.map((row) => (row.id === localId ? { ...row, markdown: rest } : row)), pending: { ...state.pending, text: rest } });
        // The words may still hold a key where the server could not tell.
        withdraw({ back: files, draftPage: pageId ?? state.draftPage, ...on, unstored: true });
      }
      goOn();
      if (taken === 'access_key') return keyed(key);
      return commanded(feedbackWords(voice?.words ?? text) ?? '');
    }
    // Refused because the conversation is being deleted: the question stays, to be sent again once it is restored.
    if ((status === 403 || isRemoved(status, body)) && gone()) return fail();
    if (isRemoved(status, body)) return set({ phase: 'removed', pending: null });
    if (files.length > 0 && body !== null && typeof body === 'object') {
      if (status === 410 && body.state === 'files_gone') return filesGone();
      // Refused with all of them together: nothing was stored, and they still wait.
      if (status === 422 && body.state === 'file_refused') {
        const pdfs = files.filter((file) => file.kind === 'pdf');
        const why = { key: `f${nextSerial()}`, kind: 'pdf', name: pdfs.length === 1 ? pdfs[0].name : 'These PDFs', size: 0, status: 'error', error: refusalLine(body, 0) };
        return withdraw({ back: [...files, why], keep: voice !== undefined });
      }
    }
    // The details form comes first: nothing was kept, so the bubble goes and the message is handed on to the composer
    // the person finds after the form, with its quoted reply and answer page. A reply picked meanwhile wins.
    if (status === 409 && body !== null && typeof body === 'object' && body.state === 'details') {
      const owed = { rows: state.rows.filter((row) => row.id !== localId), pending: null, details: true };
      if (away) return waitAgain({ ...state.pending.waited, files }, 'held', owed);
      const bar = bars.get(reply);
      const kept = state.reply ?? barOn(bar === undefined ? null : { ...bar, kept: true });
      const words = voice?.words ?? text;
      // No room beside what was typed since: it stays in the thread.
      if (words !== '' && !fits(words)) return fail({ details: true, formAsked: true });
      const back = words === '' && mentions === undefined ? {} : { draft: { text: words, ...picked } };
      return set({ ...owed, ...back, formAsked: true, tray: [...files, ...state.tray], reply: kept, draftPage: pageId ?? null });
    }
    if (status === 403) {
      if (pageId === undefined) {
        const blocked = { phase: 'blocked', pending: null };
        // Held with its quote, which a later visit then gets back with the words.
        if (away) return waitAgain({ ...state.pending.waited, files }, 'held', { rows: state.rows.filter((row) => row.id !== localId), ...blocked });
        return set(blocked);
      }
      // A refused follow-up loses its page context and stays as a failed message the reader can retry as a plain
      // question; only a history that refuses too locks the whole chat.
      const check = await api.history();
      if (over()) return;
      if (check.status === 403) return set({ phase: 'blocked', pending: null });
      // A fresh client id: the server binds a retry to the page its first send named, and this retry names none.
      // A recording is heard again under that id.
      if (voice !== undefined) voice.words = undefined;
      return set({ pending: null, failed: [...state.failed, notSent({ clientId: newId(), text, localId, reply, ...picked })] }, 'end');
    }
    // Over today's limit nothing was kept: the bubble goes, the text returns to the field with its quote and the chat locks.
    if (status === 200 && body !== null && typeof body === 'object' && body.notice === 'limit' && (body.question === undefined || body.question === null)) {
      const locked = { limit: true, note: { kind: 'info', text: LIMIT_NOTE } };
      const { waited } = state.pending;
      // One that waited returns to an empty field on screen, else it goes on waiting.
      if (waited === undefined || (!away && voice === undefined && onScreen() && blank() && state.reply === null)) return withdraw({ back: files, ...locked });
      return waitAgain({ ...waited, files }, 'held', { rows: state.rows.filter((row) => row.id !== localId), pending: null, ...locked });
    }
    const ok = status === 200 && body !== null && typeof body === 'object' && body.question !== null && typeof body.question === 'object' && Number.isSafeInteger(body.question.id) && typeof body.question.at === 'string';
    // With no reply, or a server that broke while answering, the question may be stored all the same.
    if (!ok) {
      // Turned away before anything of it was stored: other questions of this person are still being answered.
      if (status === 503 && body?.reason === 'crowded') return fail({}, { crowded: true });
      // One that may have started this conversation is looked for before another question can start a second one.
      // 503 is a server too busy to take the question, so it only reads as not sent.
      return fail({}, status === 0 || status >= 500 ? { lost: true, ...(status >= 500 && status !== 503 ? { broke: true } : {}), ...(api.unborn?.() === true ? { seeking: true } : {}) } : {});
    }
    const reaction = REACTIONS.has(body.question.reaction) ? { reaction: body.question.reaction } : {};
    const answered = isRow({ ...body.answer, role: 'rais' });
    // What the turn did before its answer is a row of its own above it, as in the history.
    const replies = [body.told, body.answer].map((row) => ({ ...row, role: 'rais' })).filter(isRow);
    const mentioned = mentionOf(body.mention);
    const answerRow = (value) => (mentioned !== null && value.id === body.answer?.id ? { ...rowFrom(value), mention: mentioned } : rowFrom(value));
    // A check may have read this send already, after a lost reply or on a retry: its rows never show twice.
    const known = answered && state.rows.some((row) => row.id === body.answer.id);
    const stored = new Set([body.question.id, ...replies.map((row) => row.id)]);
    const drawn = state.rows.filter((row) => !stored.has(row.id)).flatMap((row) => (row.id === localId ? [answeredPicks({ id: body.question.id, localId, role: 'user', at: body.question.at, markdown: voice?.words ?? text, ...(voice === undefined ? {} : { voice }), ...(row.files?.length > 0 ? { files: row.files } : {}), ...(row.reply === undefined ? {} : { reply: row.reply }), ...(row.skill === undefined ? {} : { skill: row.skill }), ...reaction }, mentions, body.question.mentions, body.dropped), ...replies.map(answerRow)] : [row]));
    // A reload of the chat meanwhile may have taken the bubble; its answer shows all the same.
    if (rowOf(localId) === undefined) drawn.push(...replies.map(answerRow));
    // With no answer, what was noted is shown at the question.
    const noted = body.answer === null ? memoryOf(body.memory) : [];
    const held = noted.length === 0 ? drawn : drawn.map((row) => (row.id === body.question.id ? { ...row, noted } : row));
    // A question from elsewhere may have come in between: the rows stand in the history's order.
    const rows = placeUnsent(held.filter((row) => row.local !== true).sort(byAge), held, state.failed);
    // `answered` counts the sends whose result added a Rais row; the screen announces on each increase.
    // An answered send says that no details form is owed.
    // Taken out while the turn ran, with Undo still offered: its answers go with it.
    const out = state.hidden?.includes(body.question.id) ? replies.map((row) => row.id) : [];
    if (out.length > 0) cameAfter.set(body.question.id, out);
    const patch = { ...(out.length > 0 ? { hidden: [...state.hidden, ...out] } : {}), rows, pending: null, details: false, answering: false, answered: state.answered + (answered && !known ? 1 : 0) };
    if (body.notice === 'card_in_chat') cardOwed = cardsHad;
    // A fixed line in place of an answer: the files still wait, so they return to the tray to be sent again.
    if (body.filesKept === true) patch.tray = [...files, ...state.tray];
    // Likewise the words of a recording: they go to an empty field, to be sent as a typed question.
    if (body.wordsKept === true && voice?.words !== undefined && state.draftPage === null && blank()) patch.draft = { text: voice.words };
    // A card is an answer too, one a correction must reach. A fixed line in place of an answer is nothing to go on from.
    const goesOn = (answered || body.notice === 'card_in_chat') && body.unanswered !== true;
    ended.set(clientId, goesOn ? 'answered' : 'unanswered');
    // Held behind the stored question, whose id outlasts a reload of the chat.
    if (state.waiting?.stage === 'waiting') patch.waiting = { ...state.waiting, ...(goesOn ? { stage: 'due' } : { stage: 'held', behind: body.question.id }) };
    // The server put the question into a thread this page already had: what was said there before is read too.
    const joined = body.conversation?.joined === true;
    if (joined) patch.hasMore = true;
    // A message that waited went by itself, and may have left those words where they were.
    if (state.unstored && state.pending?.waited === undefined && spent({ ...state, ...patch })) patch.unstored = false;
    set(patch, 'end', { steps: body.steps });
    if (joined) await loadOlder();
    goOn();
  };

  /** The sends whose question was deleted while they ran, by client id: what comes back for one of them changes nothing. */
  const deleted = new Set();
  /** The answers that arrived for a question already taken out, by its id: Undo brings them back with it. */
  const cameAfter = new Map();
  /** What was said to a card, by the bubble of the question it is in. */
  const cardWords = new Map();
  /** A change of a card is words alone: with files, picks or as a recording the message is a plain reply to the card. */
  const barWith = (bar, files, voice, mentions = []) => {
    // Words selected on a page go only with the pick of that page, and never with a recording.
    if (bar?.page !== undefined && (voice !== undefined || !mentions.some((pick) => pick.id === bar.page && (pick.kind === 'page' || pick.kind === 'runbook')))) return null;
    if (bar?.revises !== true || (files.length === 0 && voice === undefined && mentions.length === 0)) return bar;
    const { revises: _, ...plain } = bar;
    return plain;
  };
  /** The quoted reply a question goes with under `bar`. */
  const replyUnder = (bar) => {
    if (bar === null) return undefined;
    const reply = { ...(bar.messageId === undefined ? {} : { messageId: bar.messageId }), ...(bar.page === undefined ? {} : { page: bar.page }), ...(bar.quote === '' ? {} : { quote: bar.quote }) };
    bars.set(reply, bar);
    return reply;
  };
  /** The bubble of a question, and the quoted reply it goes with. */
  const bubbleOf = (clientId, { text, files, voice, bar: before, mentions }) => {
    const bar = barWith(barNow(before), files, voice, mentions);
    const reply = replyUnder(bar);
    if (bar?.said !== undefined) cardWords.set(`l-${clientId}`, bar.said);
    // A skill the page knows shows as one at once; a stored row says so itself.
    const skill = skillNamed(voice === undefined ? text : (voice.caption ?? ''));
    const local = { ...(skill === undefined ? {} : { skill: { id: skill.id, name: skill.name } }), id: `l-${clientId}`, role: 'user', at: now().toISOString(), markdown: text, local: true, ...(voice === undefined ? {} : { voice }), ...picksOf(mentions), ...(files.length > 0 ? { files } : {}), ...(reply === undefined ? {} : { reply }) };
    return { local, reply };
  };

  /**
   * The tray once a question took `files` from it. A recording takes the line about the microphone with it. With `clears`
   * the refused files go too, but not for a recording without files, which leaves them to be read.
   */
  const trayWithout = (files, voice, clears = true) => {
    const refusals = clears && (voice === undefined || files.length > 0);
    return state.tray.filter((file) => !files.includes(file) && !(voice !== undefined && file.voice === true) && !(refusals && file.status === 'error'));
  };

  /**
   * Starts a turn for typed text, files or a recording, all in one change of state: the question's bubble and what the
   * composer gives up. A question that was not sent stays above it. `pageId` is named by an answer page (its id) or a
   * suggestion (null),
   * which take nothing the composer holds; `quoted` is the bar such a question comes with, `waiting` the waiting message
   * from then on, `waited` the message a question from a page is held as when it comes to nothing. Returns the answer page and quoted reply the question goes with.
   */
  const startTurn = (clientId, { text = '', files = [], voice, pageId, mentions, quoted = null, waiting = state.waiting, waited }) => {
    sending();
    // A question that brings its own reply or page leaves the composer as it is.
    const own = pageId !== undefined;
    const spoken = voice === undefined ? {} : { voice };
    const bar = own ? quoted : state.reply;
    const { local, reply } = bubbleOf(clientId, { text, files, voice, bar, mentions });
    const stay = trayWithout(files, voice, !own);
    const waits = files.length > 0 ? { uploading: files.some((file) => file.status === 'up') } : {};
    const followUp = (own ? pageId : state.draftPage) ?? undefined;
    set({
      rows: [...state.rows, local],
      pending: { clientId, localId: local.id, text, ...spoken, ...picksOf(mentions), ...(followUp === undefined ? {} : { pageId: followUp }), ...(reply === undefined ? {} : { reply }), ...(waited === undefined ? {} : { waited, away: true }), ...waits },
      waiting,
      // The person has gone on: what a card had to say has been read.
      decks: seenCards(state.decks),
      tray: stay,
      sealing: false,
      draft: voice === undefined && !own ? null : state.draft,
      sheet: null,
      note: null,
      reply: own ? state.reply : null,
      draftPage: own ? state.draftPage : null,
      menu: null,
      picker: null,
      highlight: null,
      highlightPart: null,
    }, 'end');
    return { followUp, reply };
  };

  /** The files that go with what the composer holds; a follow-up to an answer page takes none. */
  const freeFiles = () => (state.draftPage !== null ? [] : state.tray.filter(goesFree));
  /** The waiting message as it is once `text`, the picks and what else the composer holds has joined it; null when it cannot join. */
  const withComposer = (text, mentions) => {
    const files = freeFiles();
    const said = { text, files, bar: barWith(state.reply, files, undefined, mentions), pageId: state.draftPage, stage: 'waiting', ...picksOf(mentions) };
    return state.waiting === null ? said : joinWaiting(state.waiting, said, 'waiting');
  };
  /** Whether a text of the composer can leave its field now, to be sent or to wait. */
  const takes = (raw, mentions) => canSend(state) || (canWait(state) && withComposer(raw.trim(), mentions) !== null);

  /**
   * Sends the message that waits, under the id it has had since it started to. What the reader holds in the composer or
   * has open meanwhile stays as it is. `alone` when it goes by itself: the person may not have read what a card said.
   */
  const sendWaiting = async ({ alone = false } = {}) => {
    const waited = state.waiting;
    if (waited === null || !canSend(state)) return;
    sending();
    const { clientId, text, files, voice, mentions } = waited;
    const { local, reply } = bubbleOf(clientId, { ...waited, bar: barOn(waited.bar) });
    const pageId = waited.pageId ?? undefined;
    set({
      waiting: null,
      decks: alone ? state.decks : seenCards(state.decks),
      rows: [...state.rows, local],
      pending: { clientId, localId: local.id, text, waited, ...(alone && waited.away ? { away: true } : {}), ...picksOf(mentions), ...(voice === undefined ? {} : { voice }), ...(pageId === undefined ? {} : { pageId }), ...(reply === undefined ? {} : { reply }), ...(files.length > 0 ? { uploading: files.some((file) => file.status === 'up') } : {}) },
    }, waited.stage === 'due' ? 'keep' : 'end');
    await dispatch(clientId, text, pageId, reply);
  };

  /** The waiting message goes once the answer before it is on the page in full, unless its conversation is being deleted. */
  const goOn = () => {
    if (state.waiting?.stage !== 'due' || !canSend(state) || arriving()) return;
    if (gone()) set({ waiting: { ...state.waiting, stage: 'held' } });
    else void sendWaiting({ alone: true });
  };

  /** Takes the waiting message back into the composer, ahead of what is typed there. It stays when both hold a quote or the text has no room. */
  const editWaiting = () => {
    const { waiting } = state;
    if (waiting === null || waiting.voice !== undefined || (waiting.bar !== null && state.reply !== null) || (waiting.text !== '' && !fits(waiting.text))) return;
    const bar = barOn(waiting.bar);
    set({ waiting: null, tray: [...waiting.files, ...state.tray], draft: waiting.text === '' && waiting.mentions === undefined ? state.draft : { text: waiting.text, ...picksOf(waiting.mentions) }, reply: bar === null ? state.reply : { ...bar, kept: true }, draftPage: waiting.pageId ?? state.draftPage });
  };

  /** What was removed: `undo` brings it back, `commit` gives up its files. */
  const lift = (item, undo) => {
    lifted.add(item);
    return {
      undo: () => {
        undo();
        lifted.delete(item);
      },
      commit: () => {
        lifted.delete(item);
        item.files.forEach(drop);
        releasePictures();
      },
    };
  };

  /** Removes the waiting message; null when none waits. Brought back after the answer, it is the reader's to send. */
  const removeWaiting = () => {
    const { waiting } = state;
    if (waiting === null) return null;
    const removed = lift(waiting, () => {
      const files = waiting.files.filter(goesAlong);
      const tray = [...waiting.files.filter((file) => file.status === 'error'), ...state.tray];
      if (files.length === 0 && waiting.text === '' && waiting.voice === undefined) return set({ tray });
      const whole = files.length === waiting.files.length;
      return waitAgain({ ...waiting, files, behind: whole ? waiting.behind : undefined }, whole && state.pending !== null && waiting.stage === 'waiting' ? 'waiting' : 'held', { tray });
    });
    set({ waiting: null });
    return removed;
  };

  /** Removes the question of the bubble `localId`, which was not sent, with its files alone; null when there is none. */
  const removeUnsent = (localId) => {
    const item = state.failed.find((failure) => failure.localId === localId);
    const row = rowOf(localId);
    if (item === undefined || row === undefined) return null;
    const drawn = state.rows;
    const own = state.tray.filter((file) => file.waitsFor === localId);
    const removed = lift({ files: [...(row.files ?? []), ...own], voice: row.voice }, () => {
      const failed = [...state.failed, item];
      set({ failed, rows: placeUnsent(state.rows, drawn, [item]), tray: [...own, ...state.tray] });
    });
    set({ failed: state.failed.filter((failure) => failure !== item), rows: drawn.filter((other) => other !== row), tray: state.tray.filter((file) => !own.includes(file)) });
    goOn();
    return removed;
  };

  /** Starts the turn of a question the chat can take now, and sees it to its end. */
  const ask = async (text, how, clientId = newId()) => {
    const { followUp, reply } = startTurn(clientId, { text, ...how });
    await dispatch(clientId, text, followUp, reply);
  };

  const send = async (raw, pageId, quoted, mentions) => {
    const text = typeof raw === 'string' ? raw.trim() : '';
    // Only the composer (no pageId) takes what it holds; an answer page names its page and a suggestion passes null.
    const files = pageId !== undefined ? [] : freeFiles();
    if (text === '' && files.length === 0) return;
    if (pageId === undefined) {
      const waiting = withComposer(text, mentions);
      if (!canSend(state) && (!canWait(state) || waiting === null)) return;
      // Typed while he answers, it waits; typed after a message that was held, it goes together with that one.
      if (!canSend(state) || (state.waiting !== null && waiting !== null)) {
        set({ waiting: { ...waiting, clientId: waiting.clientId ?? newId() }, tray: trayWithout(files), reply: null, draftPage: null, draft: null });
        return void (canSend(state) && (await sendWaiting()));
      }
    } else if (!canSend(state)) return;
    await ask(text, { files, pageId, quoted, mentions });
  };

  /** Where the send under `clientId` stands: 'sent', 'unsent', 'unanswered' or 'answered'; null once the chat no longer has it. */
  const outcomeOf = (sentAs) => {
    // A chat that no longer opens shows nothing of what it holds.
    if (state.phase === 'blocked') return null;
    let clientId = sentAs;
    while (joinedAs.has(clientId) && joinedAs.get(clientId) !== clientId) clientId = joinedAs.get(clientId);
    if (state.waiting?.clientId === clientId) return state.waiting.stage === 'held' ? 'unsent' : 'sent';
    if (state.pending?.clientId === clientId) return 'sent';
    const failed = state.failed.find((item) => item.clientId === clientId);
    if (failed !== undefined) return failed.broke === true ? 'unanswered' : 'unsent';
    return ended.get(clientId) ?? null;
  };

  /** The id a send goes under, by the one it had before it joined another message. */
  const joinedAs = new Map();
  /**
   * Asks `text`, about the words of a page `quoted` holds, from outside the composer, which keeps all it holds. It goes or
   * waits as a typed message would. Returns the `clientId` it goes under, or `refused` with why it does not go: 'unready',
   * 'limit', 'details', 'waiting' or 'picks'. One that comes to nothing after that is held as a message not sent, and so
   * is one asked while the details form is owed.
   */
  const askFrom = (text, { mentions, quoted = null, clientId = newId() }) => {
    const under = joinedAs.get(clientId) ?? clientId;
    // A second press of one question sends nothing more.
    if (outcomeOf(under) !== null) return { clientId: under };
    if (state.limit) return { refused: 'limit' };
    if (!canSend(state) && !canWait(state)) return { refused: 'unready' };
    const { waiting } = state;
    const said = { clientId, text, files: [], bar: quoted, pageId: null, stage: 'waiting', away: true, ...picksOf(mentions) };
    if (state.details) {
      if (waiting !== null) return { refused: 'details' };
      set({ waiting: { ...said, stage: 'held' } }, 'end');
      return { clientId };
    }
    if (canSend(state) && waiting?.stage !== 'due') {
      void ask(text, { files: [], pageId: null, quoted, mentions, waited: said }, clientId);
      return { clientId };
    }
    if (waiting !== null && (waiting.stage === 'held' || waiting.pageId !== null)) return { refused: 'waiting' };
    const joined = waiting === null ? said : joinWaiting(waiting, said, 'waiting');
    if (joined === null) return { refused: joinPicks(waiting.mentions, mentions).length > MAX_PICKS ? 'picks' : 'waiting' };
    const goesAs = joined.clientId ?? clientId;
    if (goesAs !== clientId) joinedAs.set(clientId, goesAs);
    set({ waiting: { ...joined, clientId: goesAs, away: true } });
    if (canSend(state)) void sendWaiting({ alone: true });
    return { clientId: goesAs };
  };

  /** A short line about the microphone or a recording, where refusals of files stand; one at a time. */
  const voiceChip = (name, error) => {
    return { key: `f${nextSerial()}`, kind: 'other', name, format: '', size: 0, status: 'error', error, voice: true };
  };
  const voiceNote = (line, { allow = false } = {}) => set({ tray: [...state.tray.filter((file) => file.voice !== true), { ...voiceChip('Microphone', line), allow }] });
  const clearVoiceNote = () => state.tray.some((file) => file.voice === true) && set({ tray: state.tray.filter((file) => file.voice !== true) });

  /** Takes the place of the one send while a recording is being finished; sendVoice gives it back. */
  const holdSend = () => set({ sealing: true });

  /** Whether the details form comes before a recording; it then opens, as on a send that asks for it. */
  const detailsFirst = () => {
    if (state.details) set({ formAsked: true });
    return state.details;
  };

  /** Sends a recording, null when finishing it failed: its bubble shows at once, the words follow once Rais has heard it. */
  const sendVoice = async (recorded) => {
    // A recording that goes out or waits gives the send back in the change that shows it, so the page is drawn once.
    const free = { ...state, sealing: false };
    if (!canSend(free) && !canWait(free)) return set({ sealing: false });
    if (recorded === null || recorded.blob.size === 0) {
      set({ sealing: false });
      return voiceNote('Nothing recorded');
    }
    const { blob, type, seconds, bars: shape } = recorded;
    const clientId = newId();
    const voice = { key: `v-${clientId}`, url: urls.createObjectURL(blob), blob, type, seconds, bars: shape };
    pictures.add(voice.url);
    // What is in the tray goes with the recording, as with typed text.
    const files = freeFiles();
    if (!canSend(free)) {
      const spoken = { clientId, text: '', files, voice, bar: barWith(state.reply, files, voice), pageId: state.draftPage, stage: 'waiting' };
      const composer = { sealing: false, reply: null, draftPage: null, tray: trayWithout(files, voice) };
      // A message brought back meanwhile has the one place.
      if (state.waiting !== null) return asUnsent(spoken, composer);
      return set({ waiting: spoken, ...composer });
    }
    const { followUp, reply } = startTurn(clientId, { voice, files });
    await dispatch(clientId, '', followUp, reply);
  };

  /** Sends the question of the bubble `localId` again, once no other one is under way. */
  const retry = async (localId) => {
    const failed = state.failed.find((item) => item.localId === localId);
    if (failed === undefined || !canRetry(state, failed)) return;
    sending();
    // One that may be stored is asked in the words it had: the server follows the card it names to its new version.
    const bar = barNow(bars.get(failed.reply));
    const moved = failed.lost !== true && bar !== bars.get(failed.reply);
    const reply = moved ? replyUnder(bar) : failed.reply;
    const voice = rowOf(localId)?.voice;
    // Only a recording that lost a file takes what stands free in the tray, and none that may be stored as it was sent.
    const added = voice?.lostFile === true && (failed.lost !== true || voice.words === undefined) ? freeFiles() : [];
    if (added.length > 0) voice.lostFile = false;
    const files = [...filesOn(localId), ...state.tray.filter((file) => goesAlong(file) && file.waitsFor === localId), ...added];
    for (const file of files) file.waitsFor = undefined;
    const waits = files.length > 0 ? { uploading: files.some((file) => file.status === 'up') } : {};
    const others = state.failed.filter((item) => item !== failed);
    const drawn = state.rows.map((row) => (row.id === localId ? { ...row, ...(files.length > 0 ? { files } : {}), ...(moved ? { reply } : {}) } : row));
    // It is asked now, so it follows everything that was said meanwhile.
    const rows = placeUnsent([...drawn.filter((row) => row.local !== true), ...drawn.filter((row) => row.id === localId)], drawn, others);
    const spoken = voice === undefined ? {} : { voice };
    const waiting = releasedBy(localId);
    set({ decks: seenCards(state.decks), failed: others, rows, waiting, tray: state.tray.filter((file) => !files.includes(file) && !(voice !== undefined && file.voice === true) && !(file.waitsFor === localId && file.status === 'error')), pending: { ...spoken, localId: failed.localId, clientId: failed.clientId, ...picksOf(failed.mentions), text: failed.text, ...(failed.pageId === undefined ? {} : { pageId: failed.pageId }), ...(reply === undefined ? {} : { reply }), ...waits }, menu: null, picker: null }, 'end');
    await dispatch(failed.clientId, failed.text, failed.pageId, reply, failed.localId, failed.lost === true ? failed.change : undefined);
  };

  /**
   * Makes the question sent under `clientId` one to send as new, for a conversation the server deleted under it: a retry
   * under the same id would come back to the deleted one. Resolves once that send has ended, to false when no such
   * question waits here.
   */
  const renew = async (clientId) => {
    if (clientId === undefined) return false;
    if (state.pending?.clientId === clientId) {
      await new Promise((ended) => {
        const listener = (next) => {
          if (next.pending?.clientId === clientId) return;
          listeners.delete(listener);
          ended();
        };
        listeners.add(listener);
      });
    }
    if (!state.failed.some((item) => item.clientId === clientId)) return false;
    // A recording is heard again under the new id.
    for (const { localId } of state.failed) {
      const voice = rowOf(localId)?.voice;
      if (voice !== undefined) voice.words = undefined;
    }
    set({ failed: state.failed.map(({ change: _, ...item }) => ({ ...item, clientId: newId(), lost: undefined, seeking: undefined, kept: undefined, sentAs: undefined })) });
    return true;
  };

  /** Marks a reply that quotes a summary, so its quote stays out of the browser's storage. */
  const ofSummary = (row) => (row.summary === true ? { summary: true } : {});

  const startReply = (id, text) => {
    const row = rowOf(id);
    if (state.limit || row === undefined || row.role !== 'rais' || row.unsaved === true || row.local === true || typeof row.id !== 'number') return;
    const quote = quoteOf(text === undefined ? plainTextOf(row.markdown) : text);
    set({ reply: { messageId: row.id, ...replying(quote), ...ofSummary(row) }, menu: null, picker: null, highlight: null });
  };

  const startQuote = (id, text) => {
    const row = rowOf(id);
    if (state.limit || row === undefined || row.role !== 'rais' || row.unsaved === true || row.local === true || typeof row.id !== 'number') return;
    const quote = quoteOf(text);
    if (quote === '') return;
    set({ reply: { messageId: row.id, ...quoting(quote), ...ofSummary(row) }, menu: null, picker: null, highlight: null });
  };

  /** Puts a quote of the answer a thread follows into the bar: `bar.at` is its place in that answer, and its words stay out of the state. */
  const quoteAnswer = (bar) => !state.limit && set({ reply: { ...bar, quote: '' }, menu: null, picker: null, highlight: null });

  const cancelReply = () => state.reply !== null && set({ reply: null });

  /** Puts back the quoted reply and the answer page of a message kept while the details form was open. */
  const keep = ({ reply, pageId }) => set({ reply: reply === null ? null : { ...reply, kept: true }, draftPage: pageId });

  /** The answer page belongs to the kept text: an emptied field has no follow-up left. */
  const dropPage = () => state.draftPage !== null && set({ draftPage: null });

  /** Whether nothing of the words that came back from a refusal is left: not in the field, on its way, waiting or failed. */
  const spent = (next) => next.pending === null && next.waiting === null && next.failed.length === 0 && blank();
  /** The field was emptied, so the mark on those words may go. */
  const emptied = () => state.unstored && spent(state) && set({ unstored: false });

  const toggleMenu = (id) => {
    const row = rowOf(id);
    if (row === undefined || row.role !== 'rais') return;
    set({ menu: state.menu === row.id ? null : row.id, picker: null });
  };

  const closeMenu = () => state.menu !== null && set({ menu: null });

  /** Only an answer the server knows takes a reaction, and never a confirmation card. */
  const reactable = (row) => row !== undefined && row.role === 'rais' && isMessage(row);

  const togglePicker = (id) => {
    const row = rowOf(id);
    if (!reactable(row)) return;
    set({ picker: state.picker?.id === row.id ? null : { id: row.id, more: false }, menu: null });
  };

  const toggleMoreReactions = () => state.picker !== null && set({ picker: { ...state.picker, more: !state.picker.more } });

  const closePicker = () => state.picker !== null && set({ picker: null });

  /**
   * Sends what the reader wants on one answer, one call at a time, until the server holds it. A failure of the latest
   * choice puts back what the server holds. A failure other than a refusal may still have been written, so a later
   * choice is then sent even when it repeats what was held before.
   */
  const deliverReaction = async (id, job) => {
    let sure = true;
    while (!sure || job.wanted !== job.held) {
      const sent = job.wanted;
      const { status, body } = await api.react(id, sent);
      if (status === 200) {
        job.held = sent;
        sure = true;
        continue;
      }
      sure = sure && (status === 400 || status === 403 || status === 429);
      if (job.wanted !== sent) continue;
      const limited = status === 429 && body !== null && typeof body === 'object' && body.notice === 'limit';
      set({ reactions: { ...state.reactions, [id]: job.held }, note: { kind: 'info', text: limited ? REACT_LIMIT_NOTE : REACT_FAILED_NOTE, passing: true } });
      break;
    }
    reacting.delete(id);
  };

  const undoing = new Set();
  /** Changes the line named `key` wherever a message holds it. */
  const changeLine = (key, change) => {
    const over = (lines) => lines.map((line) => (lineKey(line) === key ? change(line) : line));
    set({ rows: state.rows.map((row) => (row.memory === undefined && row.noted === undefined ? row : { ...row, ...(row.memory === undefined ? {} : { memory: over(row.memory) }), ...(row.noted === undefined ? {} : { noted: over(row.noted) }) })) });
  };
  /** Takes back what one line says was noted; resolves to what to tell the reader when that did not happen. */
  const undoNote = async (key) => {
    const line = state.rows.flatMap((row) => row.memory ?? row.noted ?? []).find((item) => lineKey(item) === key);
    if (line === undefined || line.undone === true || line.gone === true || undoing.has(key)) return undefined;
    undoing.add(key);
    const { status, body } = await api.noteUndo(line.changes === undefined ? { change: line.change } : { changes: line.changes });
    undoing.delete(key);
    if (status === 200 && body?.state === 'full') return NOTE_FULL;
    if (status === 200 && body?.state === 'undone') {
      // The reply holds what is kept or gone, which for a changed note is its earlier text.
      changeLine(key, (item) => ({ ...item, undone: true, ...(typeof body.text === 'string' ? { text: body.text } : {}), ...(Number.isSafeInteger(body.count) ? { count: body.count } : {}) }));
      return undefined;
    }
    if (status !== 403) return NOTE_UNDO_FAILED;
    changeLine(key, (item) => ({ ...item, gone: true }));
    return NOTE_CHANGED;
  };

  /** Puts an emoji on an answer and shows it at once; the emoji already there takes it off. */
  const react = async (id, emoji) => {
    const row = rowOf(id);
    if (!reactable(row) || !REACTIONS.has(emoji)) return;
    const held = reactionIn(state, row) ?? null;
    const wanted = held === emoji ? null : emoji;
    const running = reacting.get(row.id);
    if (running !== undefined) running.wanted = wanted;
    set({ reactions: { ...state.reactions, [row.id]: wanted }, picker: null });
    if (running !== undefined) return;
    const job = { held, wanted };
    reacting.set(row.id, job);
    await deliverReaction(row.id, job);
  };

  /** Marks a message: as one, its card number `part`, or nothing of its own where the `'words'` in it are marked. */
  const jumpTo = (id, part = null) => {
    const row = rowOf(id);
    if (row === undefined) return;
    set({ highlight: row.id, highlightPart: part, menu: null });
  };

  const clearHighlight = () => state.highlight !== null && set({ highlight: null, highlightPart: null });

  const fetchTargets = async (answerId) => {
    const { status, body } = await api.targets();
    if (state.sheet === null || state.sheet.answerId !== answerId) return;
    const list = status === 200 && Array.isArray(body) ? body.filter((item) => item !== null && typeof item === 'object' && Number.isSafeInteger(item.chatId) && typeof item.title === 'string') : null;
    if (list === null) return set({ sheet: { ...state.sheet, stage: 'failed' } });
    const targets = list.map((item) => ({ chatId: item.chatId, title: item.title }));
    set({ sheet: { ...state.sheet, stage: targets.length === 0 ? 'empty' : 'ready', targets, chosen: targets.length === 1 ? targets[0].chatId : null } });
  };

  const openSheet = async (id) => {
    const row = rowOf(id);
    if (row === undefined || row.role !== 'rais' || row.summary === true || row.unsaved === true) return;
    set({ sheet: { answerId: row.id, subtitle: titleOf(row.markdown), stage: 'loading', targets: [], chosen: null, busy: false, error: false }, menu: null, picker: null });
    await fetchTargets(row.id);
  };

  const retryTargets = async () => {
    if (state.sheet === null) return;
    await fetchTargets(state.sheet.answerId);
  };

  const pick = (chatId) => {
    if (state.sheet === null || state.sheet.stage !== 'ready' || state.sheet.busy) return;
    const target = state.sheet.targets.find((item) => String(item.chatId) === String(chatId));
    if (target !== undefined) set({ sheet: { ...state.sheet, chosen: target.chatId, error: false } });
  };

  const post = async () => {
    const sheet = state.sheet;
    if (sheet === null || sheet.stage !== 'ready' || sheet.busy || sheet.chosen === null) return;
    const target = sheet.targets.find((item) => item.chatId === sheet.chosen);
    set({ sheet: { ...sheet, busy: true, error: false } });
    const { status, body } = await api.post(sheet.answerId, sheet.chosen);
    if (state.sheet === null || state.sheet.answerId !== sheet.answerId) return;
    if (status === 429 && body !== null && typeof body === 'object' && body.notice === 'limit') return set({ sheet: { ...state.sheet, busy: false, error: 'limit' } });
    if (status === 403) return set({ sheet: { ...state.sheet, busy: false, error: 'refused' } });
    if (status !== 200) return set({ sheet: { ...state.sheet, busy: false, error: true } });
    if (body !== null && typeof body === 'object' && body.state === 'partial') return set({ sheet: null, posted: { ...state.posted, [sheet.answerId]: target.title }, note: { kind: 'ok', text: POST_PARTIAL_NOTE } });
    set({ sheet: null, posted: { ...state.posted, [sheet.answerId]: target.title }, note: { kind: 'ok', text: `Posted to ${target.title}` } });
  };

  /**
   * Takes a message off the page, a question with the answers after it, and asks nothing of the server until `commit`,
   * which resolves to false when the server refused. `undo` shows all of it again. Returns null for anything else.
   */
  const takeOut = (id) => {
    const { rows } = shownState(state);
    const at = rows.findIndex((item) => String(item.id) === String(id));
    const row = rows[at];
    if (row === undefined || (!isMessage(row) && row.storedId === undefined)) return null;
    // A question whose turn still runs goes by both of its ids: its answer may replace the bubble while Undo is offered.
    const stored = row.storedId ?? row.id;
    const taken = [row];
    for (let next = at + 1; row.role === 'user' && next < rows.length && rows[next].role === 'rais'; next += 1) {
      // An answer without a row leaves the page with its question; the server has nothing to remove of it.
      if (isMessage(rows[next]) || rows[next].unsaved === true) taken.push(rows[next]);
    }
    const ids = [...new Set([...taken.map((item) => item.id), stored])];
    const pages = taken.flatMap((item) => (item.pageId === undefined ? [] : [item.pageId]));
    const bar = state.reply !== null && ids.includes(state.reply.messageId) ? state.reply : null;
    const shownAgain = () => state.hidden.filter((item) => !ids.includes(item) && !cameAfter.get(stored)?.includes(item));
    set({ hidden: [...state.hidden, ...ids], ...(bar === null ? {} : { reply: null }), menu: null, picker: null });
    return {
      ids,
      stored,
      pages,
      undo: () => set({ hidden: shownAgain(), reply: state.reply ?? barOn(bar) }),
      async commit(keepalive) {
        const call = api.removeMessage(stored, keepalive);
        removing.add(call);
        // A turn still under way is given up with its question: the server refuses it, which is no failed send.
        if (state.pending?.localId === row.id) {
          deleted.add(state.pending.clientId);
          const waiting = state.waiting?.stage === 'waiting' ? { waiting: { ...state.waiting, stage: 'due' } } : {};
          set({ pending: null, rows: state.rows.filter((item) => item.id !== row.id), ...waiting });
          // Read anew, so that a delete the server refuses shows the stored question again.
          mark = null;
          goOn();
        }
        const { status, body } = await call;
        removing.delete(call);
        if (status !== 200 || !Array.isArray(body?.removed)) return false;
        const gone = new Set([...body.removed, row.id, ...taken.filter((item) => item.unsaved === true).map((item) => item.id)]);
        set({ rows: without(state.rows, gone), hidden: shownAgain(), reply: state.reply !== null && gone.has(state.reply.messageId) ? null : state.reply });
        return true;
      },
    };
  };

  /** The place in the answer a thread follows that this quote stands for while its words are not known; else undefined. */
  const placeOf = (reply) => (reply?.quote === undefined ? bars.get(reply)?.at : undefined);

  return {
    takeOut,
    placeOf,
    get state() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load,
    sync,
    loadOlder,
    send,
    askFrom,
    outcomeOf,
    press,
    pressLeaving,
    /** Has the next check read again, as after something changed that its mark does not name. */
    stale: () => {
      mark = null;
    },
    undoCard,
    leaveCard: leave,
    savedCard,
    chooseStep: pickStep,
    seeCard,
    changeRequest,
    typeOnCard,
    keepTyped,
    askAboutCard,
    askAnswerAgain,
    /** A line above the composer that passes by itself. */
    notify: (text) => set({ note: { kind: 'info', text, passing: true } }),
    undoNote,
    /** The answer this thread follows is gone, or with 403 no longer open to the reader: the conversation closes. */
    refuse: (status) => set({ phase: 'removed', pending: null, access: status === 403 }),
    takes,
    sendWaiting,
    goOn,
    editWaiting,
    /**
     * The details were saved: nothing asks for them any more, and what waited for them goes back to the composer, unless
     * the draft still holds words its field has not taken (`untaken`).
     */
    detailsSaved: ({ untaken = false } = {}) => {
      const owed = state.details;
      set({ details: false, formAsked: false });
      if (owed && !untaken && state.waiting?.stage === 'held') editWaiting();
    },
    formOpened: () => {
      state.formAsked = false;
    },
    removeWaiting,
    removeUnsent,
    addUnsent,
    restoreUnsent,
    unsentWords,
    takeUnsent,
    sendVoice,
    holdSend,
    detailsFirst,
    reread,
    lookAgain,
    voiceNote,
    clearVoiceNote,
    retry,
    renew,
    freeRoom,
    addFiles,
    unsent,
    removeFile,
    cancelFile,
    onUpload(listener) {
      uploadListeners.add(listener);
      return () => uploadListeners.delete(listener);
    },
    startReply,
    startQuote,
    quoteAnswer,
    cancelReply,
    keep,
    dropPage,
    emptied,
    toggleMenu,
    closeMenu,
    togglePicker,
    toggleMoreReactions,
    closePicker,
    react,
    jumpTo,
    clearHighlight,
    openSheet,
    retryTargets,
    pick,
    post,
    closeSheet: () => state.sheet !== null && set({ sheet: null }),
    // A note that passes by itself also does so at the limit, and the limit note comes back.
    clearNote: () => {
      if (state.note === null || (state.limit && state.note.passing !== true)) return;
      set({ note: state.limit ? { kind: 'info', text: LIMIT_NOTE } : null });
    },
    markCopied: (id) => set({ copied: id }),
    clearCopied: () => state.copied !== null && set({ copied: null }),
  };
}

/** A thread whose answer no longer opens to the reader. */
const isRemoved = (status, body) => status === 410 && body !== null && typeof body === 'object' && body.state === 'removed';

/** Whether words can be quoted: with no field to ask in, or none that takes a question today, there is nothing to quote for. */
export const canQuote = (state) => state.phase === 'ready' && !state.limit;

/** Whether a new question has to wait: one is under way, or a lost one is looked for that may have started this conversation. */
const isTaken = (state) => state.pending !== null || state.sealing || state.failed.some((item) => item.seeking === true);

/** Whether the chat takes a question now: loaded, under the limit and not waiting for an answer. */
const canSend = (state) => state.phase === 'ready' && !state.limit && !isTaken(state);

/** Whether a new message may wait for the answer under way. */
const canWait = (state) => state.phase === 'ready' && !state.limit && state.pending !== null && !state.sealing;

/** Whether a recording can leave the composer now; it joins no other message, so none may wait before it. */
const takesVoice = (state) => canSend(state) || (canWait(state) && state.waiting === null);

/** Whether the arrow beside an empty field sends the message that waits. */
const sendsWaiting = (state) => state.waiting !== null && canSend(state);

/** Whether a question not sent can be tried again now. One that is looked for can: it goes out under its own id. */
const canRetry = (state, item) => !state.limit && (item.seeking === true ? state.pending === null && !state.sealing : !isTaken(state));

/** `text` without the line or lines `said` that joined it. */
const apart = (text, said) => (said === undefined ? text : `\n${text}\n`.replace(`\n${said}\n`, () => '\n').slice(1, -1));

/** The record of a question that was not sent; `why` holds what else is known of it. */
const notSent = ({ clientId, text, localId, pageId, reply, change, ...why }) => ({ clientId, text, localId, ...(pageId === undefined ? {} : { pageId }), ...(reply === undefined ? {} : { reply }), ...(change === undefined ? {} : { change }), ...why });

/** The picks of a message as its records hold them: no field without any. */
const picksOf = (mentions) => (mentions === undefined || mentions.length === 0 ? {} : { mentions });

/** Whether rows of the history hold the answer to the send under `clientId`: it then waits no longer, though its reply was lost. */
const isAnswered = (rows, clientId) => rows.some((row) => row.role === 'rais' && row.clientId === clientId);

/** Whether a file of the tray goes with the next question: not one that waits for the retry of its own. */
const goesFree = (file) => goesAlong(file) && file.waitsFor === undefined;

/** Whether the composer holds files that would go with a question, which then needs no text. */
const hasFiles = (state) => state.draftPage === null && state.tray?.some(goesFree) === true;

/**
 * Hands the text of a field to the chat when the chat takes it, to be sent or to wait for the answer under way, and
 * empties the field only then. At the limit, or when the text is too long or cannot join the message that waits, nothing
 * happens and the typed text stays. With nothing to hand over it sends the message that waits. Returns whether the
 * chat took anything.
 */
export function submitFrom(chat, field, mentions) {
  const value = field.value;
  if (value.trim() === '' && !hasFiles(chat.state)) {
    if (!sendsWaiting(chat.state)) return false;
    void chat.sendWaiting();
    return true;
  }
  if (value.trim().length > MAX_TEXT_CHARS || !chat.takes(value, mentions)) return false;
  field.value = '';
  if (mentions === undefined || mentions.length === 0) void chat.send(value);
  else void chat.send(value, undefined, undefined, mentions);
  return true;
}

/** What a field holds with `value` put ahead of anything typed in it, or null when that is more than the server takes. */
function joined(field, value) {
  const merged = field.value.trim() === '' ? value : `${value}\n${field.value}`;
  return merged.length > MAX_TEXT_CHARS ? null : merged;
}

/**
 * Puts a text the chat gave back into the field of the composer, ahead of anything typed since, so neither is lost,
 * as long as the field then holds no more than the server takes. Otherwise the field stays exactly as typed.
 * Returns whether the draft was put.
 */
export function restoreDraft(field, draft) {
  if (draft === null) return false;
  const merged = joined(field, draft.text);
  if (merged === null) return false;
  field.value = merged;
  return true;
}

/**
 * Gives messages that were not sent back to `chat`, in order: into its field ahead of what stands there, as far as they
 * fit whole, the others as questions not sent. Returns those in the field.
 */
function giveBack(chat, field, parts) {
  const placed = [];
  const wordsOf = (list) => list.map((part) => part.text).join('\n');
  for (const part of parts) {
    if (joined(field, wordsOf([...placed, part])) !== null) placed.push(part);
    // Drafts put together may be longer than one message.
    else for (let at = 0; at < part.text.length; at += MAX_TEXT_CHARS) chat.addUnsent({ ...part, ...(at === 0 ? {} : { mentions: undefined }), text: part.text.slice(at, at + MAX_TEXT_CHARS) });
  }
  if (placed.length > 0) restoreDraft(field, { text: wordsOf(placed) });
  return placed;
}

/**
 * Replaces the content of the sheet layer and keeps the scroll position of the group list, so a pick in a scrolled
 * list does not send it back to the top.
 */
export function swapSheet(layer, nodes) {
  const top = layer.querySelector('.rg')?.scrollTop ?? 0;
  layer.replaceChildren(...nodes);
  const list = layer.querySelector('.rg');
  if (list !== null && top > 0) list.scrollTop = top;
}

// View

/** One formatter for each time zone: making one costs far more than using it, and every draw asks for every row. */
const dayFormats = new Map();
function dayFormat(timeZone) {
  const parts = { year: 'numeric', month: '2-digit', day: '2-digit' };
  if (!dayFormats.has(timeZone)) {
    try {
      dayFormats.set(timeZone, new Intl.DateTimeFormat('en-CA', { timeZone, ...parts }));
    } catch {
      dayFormats.set(timeZone, new Intl.DateTimeFormat('en-CA', parts));
    }
  }
  return dayFormats.get(timeZone);
}

function dayKey(date, timeZone) {
  return Number.isNaN(date.getTime()) ? '' : dayFormat(timeZone).format(date);
}

/** The hour and minute of a message, of 24 hours in every language: one formatter for each time zone, for the same reason. */
const clockFormats = new Map();
function clockOf(iso, { timeZone }) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  if (!clockFormats.has(timeZone)) {
    const parts = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
    try {
      clockFormats.set(timeZone, new Intl.DateTimeFormat('en-GB', { ...parts, timeZone }));
    } catch {
      clockFormats.set(timeZone, new Intl.DateTimeFormat('en-GB', parts));
    }
  }
  return clockFormats.get(timeZone).format(date);
}

/** What a screen reader hears at the end of a bubble. */
const receiptName = (time, mark) => (mark === '' ? time : `${time}, ${mark}`);

/**
 * What a question's bubble holds, with its time and mark: the words end in room for them, and a bubble that ends in no
 * words has them on a line of their own. The time is drawn by the styles, so a copy or a selection never takes it along.
 */
function timed(children, words, row, mark, ctx) {
  const time = clockOf(row.at, ctx);
  if (time === '') return children;
  const last = words.at(-1)?.tag === 'p' ? words.at(-1) : null;
  const receipt = el(
    'span',
    { class: ['rcpt', ...(last === null ? ['below'] : []), ...(mark === '' ? [] : [mark])].join(' '), role: 'img', 'aria-label': receiptName(time, mark), 'data-time': time },
    el('svg', { width: '19', height: '11', viewBox: '0 0 19 11', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, el('use', { href: '#i-tick' }), el('use', { href: '#i-tick-two' })),
  );
  if (last === null) return [...children, receipt];
  const room = el('i', { class: 'rroom', 'aria-hidden': 'true', 'data-time': time });
  return [...children.map((child) => (child === last ? { ...last, children: [...last.children, room] } : child)), receipt];
}

/** "Today 09:12", "Yesterday 17:47", or the date; empty for an invalid time. */
export function formatStamp(iso, ctx) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const zone = ctx.timeZone === undefined ? {} : { timeZone: ctx.timeZone };
  const clock = (options) => {
    try {
      return new Intl.DateTimeFormat(ctx.locale, { ...options, ...zone }).format(date);
    } catch {
      return new Intl.DateTimeFormat(undefined, options).format(date);
    }
  };
  const hours = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  const time = clock(hours);
  const day = dayKey(date, ctx.timeZone);
  const today = new Date(ctx.now);
  if (day === dayKey(today, ctx.timeZone)) return `Today ${time}`;
  if (day === dayKey(new Date(today.getTime() - 24 * 60 * 60 * 1000), ctx.timeZone)) return `Yesterday ${time}`;
  const sameYear = day.slice(0, 4) === dayKey(today, ctx.timeZone).slice(0, 4);
  return clock({ ...(sameYear ? {} : { year: 'numeric' }), month: 'short', day: 'numeric', ...hours });
}

/** A stored message of the person or of Rais, which can be deleted and, as an answer, start a thread. */
const isMessage = (row) => typeof row.id === 'number' && row.local !== true && row.card !== true && row.unsaved !== true;

/** What More holds for an answer. `thread` says the list is a thread's; `started` that the answer already has one. */
function moreItems(row, state, { thread, started }) {
  const item = (action, iconName, label, attrs = {}) => el('button', { ...attrs, role: 'menuitem', type: 'button', 'data-action': action, 'data-id': String(row.id) }, icon(iconName, 18), el('span', null, label));
  const items = [];
  // A thread starts from an answer outside one; a summary is followed through its page.
  if (!thread && isMessage(row) && (row.summary !== true || row.pageId !== undefined)) items.push(item('thread-start', 'thread', started(row) ? 'Open thread' : 'Start thread'));
  // A summary stays with its asker.
  if (row.summary !== true && row.unsaved !== true) {
    items.push(
      row.id in state.posted
        ? el('button', { class: 'posted', role: 'menuitem', type: 'button', disabled: '', 'aria-disabled': 'true' }, icon('check', 18), el('span', null, 'Posted'))
        : item('post-open', 'post', 'Post to chat'),
    );
  }
  if (isMessage(row)) items.push(item('delete', 'trash', 'Delete', { class: 'del' }));
  return items;
}

/** The copy button icon: a copy glyph and a check stacked, so the two cross-fade in place. */
function copyIcon(copied) {
  return el('span', { class: copied ? 'icw on' : 'icw' }, icon('copy'), icon('check'));
}

function reactionButtons(row, state, from, to) {
  const current = reactionIn(state, row);
  return [...REACTIONS].slice(from, to).map(([emoji, name]) =>
    el(
      'button',
      { class: from === 0 ? 'emo-b' : 'emo-b xtra', type: 'button', 'aria-label': name, 'aria-pressed': String(current === emoji), 'data-action': 'react-pick', 'data-id': String(row.id) },
      el('span', { class: 'emo', 'aria-hidden': 'true' }, emoji),
    ),
  );
}

function reactPicker(row, state) {
  const more = state.picker.more;
  return el(
    'div',
    { class: 'rxp', role: 'dialog', 'aria-label': 'Reactions' },
    ...reactionButtons(row, state, 0, QUICK_REACTIONS),
    el('button', { class: 'emo-b plus', type: 'button', 'aria-label': 'More reactions', 'aria-expanded': String(more), 'data-action': 'react-more', 'data-id': String(row.id) }, icon('plus')),
    ...(more ? reactionButtons(row, state, QUICK_REACTIONS) : []),
  );
}

/** The reaction on the corner of a bubble: the reader's own on an answer, which a tap takes off, or Rais's on a question. */
function reactionMark(row, emoji) {
  const name = REACTIONS.get(emoji);
  const face = el('span', { class: 'emo', 'aria-hidden': 'true' }, emoji);
  if (row.role === 'user') return el('span', { class: 'rmk', role: 'img', 'aria-label': `Rais reacted with ${name}`, 'data-id': String(row.id) }, face);
  return el('button', { class: 'rmk', type: 'button', 'aria-label': `Reacted with ${name}, remove`, 'data-action': 'react-off', 'data-id': String(row.id) }, face);
}

/**
 * How far right an emoji has to move to stand in the middle of its circle on this device: emoji fonts do not paint in the
 * middle of the room they take, each in its own way. One is drawn on a canvas, which sets it as the page does, and the
 * columns it painted are read; 0 where none can be.
 */
function emojiShift() {
  const [scale, side, left] = [3, 64, 20];
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = side * scale;
  const pen = canvas.getContext?.('2d', { willReadFrequently: true });
  if (!pen) return 0;
  pen.scale(scale, scale);
  pen.font = '17px sans-serif';
  pen.textBaseline = 'middle';
  pen.fillText('❤️', left, side / 2);
  const { data } = pen.getImageData(0, 0, canvas.width, canvas.height);
  let [from, to] = [canvas.width, 0];
  for (let at = 3; at < data.length; at += 4) {
    if (data[at] < 20) continue;
    const column = ((at - 3) / 4) % canvas.width;
    [from, to] = [Math.min(from, column), Math.max(to, column + 1)];
  }
  return to === 0 ? 0 : left + pen.measureText('❤️').width / 2 - (from + to) / 2 / scale;
}

/** A bubble with its reaction, which an answer in cards carries on its first bubble or card. */
function marked(bubble, row, emoji) {
  if (emoji === undefined) return bubble;
  const mark = reactionMark(row, emoji);
  if (!bubble.attrs.class.split(' ').includes('deck')) return { ...bubble, children: [...bubble.children, mark] };
  const [first, ...rest] = bubble.children;
  return { ...bubble, children: [{ ...first, children: [...first.children, mark] }, ...rest] };
}

function answerTools(row, state, options) {
  // A closed summary has nothing to copy, react to or reply to.
  if (row.closed === true) return [];
  const copied = state.copied === row.id;
  const open = state.menu === row.id;
  const picking = state.picker?.id === row.id;
  const action = (label, name, iconName, extra = {}) =>
    el('button', { class: 'ab', type: 'button', 'aria-label': label, 'data-action': name, 'data-id': String(row.id), ...extra }, icon(iconName));
  const more = moreItems(row, state, options);
  return [
    el('button', { class: 'ab', type: 'button', 'aria-label': 'Copy', 'data-action': 'copy', 'data-id': String(row.id) }, copyIcon(copied)),
    ...(row.card === true || row.unsaved === true ? [] : [action('React', 'react', 'smile', { 'aria-expanded': String(picking) })]),
    ...(row.unsaved === true ? [] : [action('Reply', 'reply', 'reply')]),
    ...(more.length === 0 ? [] : [action('More', 'more', 'dots', { 'aria-expanded': String(open) })]),
    ...(open && more.length > 0 ? [el('div', { class: 'moremenu', role: 'menu', 'aria-label': 'More' }, ...more)] : []),
    ...(picking ? [reactPicker(row, state)] : []),
  ];
}

/**
 * The row under the person's own message: copy, save as skill and delete. A message on its way is not stored yet, so
 * the whole row holds its place, unseen, and appears in one piece without anything moving.
 */
function ownBar(row, state) {
  // On its way and not stored yet.
  const sending = row.local === true && row.storedId === undefined;
  const action = (label, name, content, extra = {}) =>
    el('button', { class: 'ab', type: 'button', 'aria-label': label, 'data-action': name, 'data-id': String(row.id), ...extra }, content);
  const later = sending ? { disabled: '' } : {};
  return el(
    'div',
    { class: 'acts mine', role: 'group', 'aria-label': 'Your message' },
    // Files alone have no words to copy.
    ...(row.markdown === '' ? [] : [action('Copy', 'copy', copyIcon(state.copied === row.id), later)]),
    ...(savesAsSkill(row) ? [action('Save as skill', 'save-skill', icon('bolt'), { title: 'Save as skill', ...later })] : []),
    ...(isMessage(row) || row.local === true ? [action('Delete', 'delete', icon('trash'), later)] : []),
  );
}

/** The button into the thread of an answer. */
const threadWay = (row) =>
  el('button', { class: row.thread === 'offer' ? 'open offer' : 'open', type: 'button', 'data-action': 'thread-start', 'data-id': String(row.id) }, icon('thread', 18), 'Continue in a thread', icon('chevron', 16, '2.25'));

/**
 * The row under an answer: the button into its thread first, where it has one, then the answer's actions. The menu and the
 * picker stand beside the actions, not in them, to be placed by the whole row. A closed summary keeps its button alone.
 */
function actsBar(row, state, options) {
  const tools = answerTools(row, state, options);
  const attrs = { class: 'acts', role: 'group', 'aria-label': 'Rais’s answer' };
  if (row.thread === undefined) return tools.length === 0 ? null : el('div', attrs, ...tools);
  if (tools.length === 0) return el('div', { class: 'foot' }, threadWay(row));
  const isButton = (node) => node.tag === 'button';
  return el('div', { ...attrs, class: 'foot acts' }, threadWay(row), el('div', { class: 'tools' }, ...tools.filter(isButton)), ...tools.filter((node) => !isButton(node)));
}

function jumpButton() {
  return el('button', { class: 'jump', type: 'button', 'aria-label': 'Scroll to latest', 'data-action': 'jump' }, icon('down'));
}

function userText(text) {
  const children = [];
  text.split('\n').forEach((line, at) => {
    if (at > 0) children.push({ tag: 'br' });
    if (line !== '') children.push(line);
  });
  return el('p', null, ...children);
}

/** The quote above a question: a button that jumps to the original while it is loaded, plain text otherwise. */
function quoteBlock(reply, state, mentions) {
  // Words of a page are of no message here: they are named by their page, and lead back to it.
  if (reply.page !== undefined) {
    const name = mentions?.find((pick) => pick.id === reply.page)?.name ?? 'Page';
    return el('button', { class: 'qblock', type: 'button', 'data-action': 'page-quote', 'data-id': reply.page, 'aria-label': `Show in ${name}: ${reply.quote}` }, el('span', { class: 'q-l' }, name), el('span', { class: 'q-t' }, reply.quote));
  }
  const loaded = state.rows.some((row) => row.id === reply.messageId);
  const label = el('span', { class: 'q-l' }, 'Rais');
  const quote = el('span', { class: 'q-t' }, reply.quote);
  if (reply.messageId === undefined) return el('button', { class: 'qblock', type: 'button', 'data-action': 'answer-jump' }, label, quote);
  if (!loaded) return el('div', { class: 'qblock' }, label, quote);
  return el('button', { class: 'qblock', type: 'button', 'data-action': 'quote-jump', 'data-id': String(reply.messageId) }, label, quote);
}

const voiceClasses = (row) => (row.voice === undefined ? [] : ['voice', ...(row.voice.url === undefined ? ['stored'] : [])]);

/** The words the person typed: of a recording those that came with it. */
const typedOf = (row) => (row.voice === undefined ? row.markdown : (row.voice.caption ?? ''));

/** The "/name" that started a skill: a chip for one of the person's own, pressed while it exists; bold for a built-in one. */
function skillChip(id, start, skills) {
  const own = skills?.find((skill) => skill.title === undefined && skill.id === id);
  // The ids of a person's skills are uuids; a built-in one is told apart before the list is read.
  if (own === undefined) return el('span', { class: id.includes('-') ? 'cmdtag' : 'cm0' }, start);
  return el('button', { class: 'cmdtag', type: 'button', 'aria-label': `Edit /${own.name}`, 'data-action': 'skill-edit', 'data-id': own.id }, start);
}

function saidText(row, words, skills) {
  const start = row.skill === undefined ? null : commandStart(words);
  if (start === null) return userText(words);
  const rest = userText(words.slice(start.length));
  return el('p', null, skillChip(row.skill.id, start, skills), ...rest.children);
}

/** What a question's bubble holds besides quote and files: its text, or its recording and the caption it came with. */
function ownWords(row, skills) {
  if (row.voice === undefined) return row.markdown === '' ? [] : [saidText(row, row.markdown, skills)];
  const caption = typedOf(row);
  return [voiceRow(row.voice), ...(caption === '' ? [] : [saidText(row, caption, skills)])];
}

/** Whether a message can be kept as a skill: typed words alone. What a quote, a file or a pick added to them would be missing. */
const savesAsSkill = (row) =>
  typedOf(row).trim() !== '' && row.skill === undefined && row.reply === undefined && row.mentions === undefined && (row.files ?? []).length === 0;

/** The words of a recording, under its bubble. */
const wordsUnder = (row) => {
  if (row.voice === undefined || row.markdown === '') return droppedLine(row);
  const line = transcriptLine(row.markdown);
  return [...droppedLine(row), { ...line, attrs: { ...line.attrs, 'data-id': String(row.id) } }];
};

function userBubble(row, next, state, ctx) {
  const quote = row.reply?.quote;
  const classes = ['me', ...voiceClasses(row)];
  if (quote !== undefined && quote !== '') classes.push('reply');
  if (state.highlight === row.id) classes.push('hl');
  const children = [];
  if (quote !== undefined && quote !== '' && row.reply !== undefined) children.push(quoteBlock(row.reply, state, row.mentions));
  if (row.files?.length > 0) {
    classes.push('media');
    children.push(...bubbleFiles(row.files));
  }
  const words = ownWords(row, ctx.skills);
  children.push(...pickRow(row), ...words);
  return el('div', { class: classes.join(' '), 'data-id': String(row.id) }, ...timed(children, words, row, markOf(row, next, state.run), ctx));
}

/** What the line under an answer lists: its stored sources, then the web sources taken from its text that are not among them, each address once. */
function lineSources(row, taken) {
  const stored = row.sources ?? [];
  const shown = new Set(stored.map((source) => new URL(source.url).href));
  const all = [...stored];
  for (const node of taken) {
    const address = new URL(node.attrs.href).href;
    if (!shown.has(address)) all.push({ title: textOf(node.children), url: node.attrs.href });
    shown.add(address);
  }
  return all;
}

/** A card of the chat takes the text styles a thread gives the whole answer. */
const richCard = (node) => (node.attrs.class === 'rais' ? node : { ...node, attrs: { class: `${node.attrs.class} rich` } });

const isTable = (node) => node.tag === 'div' && node.attrs?.class === 'tbl';
const namedTable = (node) => (isTable(node) ? { ...node, attrs: { ...node.attrs, role: 'region', 'aria-label': 'Table, scrolls sideways' } } : node);

function answerBubble(row, state, options) {
  let taken = [];
  // Two sections or more stand as cards, the text before them as a bubble.
  const deck = readBlocks(row.markdown).filter((block) => block.opener !== undefined).length > 1;
  const brief = isBrief(options.question, row);
  const blocks = drawNumbered(row.markdown, row, (text) => {
    taken = [];
    const drawn = brief ? briefBlocks(text) : deck ? cardsOf(text).map(richCard) : readBlocks(text).map((block) => (block.opener === undefined ? block.node : el('p', null, el('b', null, ...parseInline(block.opener)))));
    return takeSources(drawn, taken);
  });
  // The tables of a card are laid out as in a thread; those of a bubble scroll sideways.
  const wide = !deck && blocks.some(isTable);
  const lit = state.highlight === row.id;
  const sources = lineSources(row, taken);
  const keyed = keyLinks(blocks, sources);
  const children = withCopy(deck ? keyed.map((node) => (node.attrs.class === 'rais' ? { ...node, children: node.children.map(namedTable) } : node)) : keyed.map(namedTable));
  if (lit && typeof state.highlightPart === 'number') {
    const part = children.filter((node) => /\b(rais|card)\b/.test(node.attrs?.class ?? ''))[state.highlightPart];
    if (part !== undefined) children[children.indexOf(part)] = { ...part, attrs: { ...part.attrs, class: `${part.attrs.class} hl` } };
  }
  const line = sourceRow(sources);
  if (line !== null) children.push(line);
  const classes = ['ai'];
  if (deck) classes.push('deck');
  if (brief) classes.push('brief');
  if (wide) classes.push('wide');
  if (lit && state.highlightPart === null) classes.push('hl');
  return el('div', { class: classes.join(' '), 'data-id': String(row.id) }, ...children);
}

/** What is known of a question that was not sent, by its row; undefined for any other row. */
const failureOf = (state, row) => state.failed.find((item) => item.localId === row.id);

/** Under a question the server turned away because RUNNING_MAX others of this person still run. */
const CROWDED = 'Rais is still answering three other questions. Try again when one is done.';

/** The turn did not work: one sentence and a way to try again, full width. */
const errorCard = (attrs) =>
  el('div', { class: 'turn' }, el('div', { class: 'kard err' }, el('div', { class: 'errl' }, el('span', { class: 'slot' }, icon('alert')), el('p', null, FAILED_SENTENCE)), el('button', { class: 'yes', type: 'button', ...attrs }, 'Try again')));

const removeButton = (row) => el('button', { class: 'ib', type: 'button', 'aria-label': 'Remove unsent message', 'data-action': 'unsent-remove', 'data-id': String(row.id) }, icon('close'));

function failedBlock(row, state, ctx) {
  const failure = failureOf(state, row);
  const quote = row.reply?.quote;
  const quoted = quote !== undefined && quote !== '' && row.reply !== undefined ? [quoteBlock(row.reply, state, row.mentions)] : [];
  const files = row.files?.length > 0 ? bubbleFiles(row.files) : [];
  const classes = ['me', ...voiceClasses(row), ...(quoted.length > 0 ? ['reply'] : []), ...(files.length > 0 ? ['media'] : [])];
  const words = ownWords(row, ctx.skills);
  const parts = [...quoted, ...files, ...pickRow(row), ...words];
  // The server broke on the way: the question arrived, and the card says so.
  const inside = failure.broke === true ? timed(parts, words, row, markOf(row, undefined, state.run) || 'sent', ctx) : parts;
  const bubble = el('div', { class: classes.join(' '), 'data-id': String(row.id) }, ...inside);
  if (failure.broke === true) return el('div', { class: 'broke mw' }, bubble, ...wordsUnder(row), el('div', { class: 'again' }, removeButton(row)), errorCard({ 'data-action': 'retry', 'data-id': String(row.id), ...(canRetry(state, failure) ? {} : { disabled: '' }) }));
  return el(
    'div',
    { class: 'mw' },
    el('div', { class: 'fl' }, el('span', { class: 'fi', role: 'img', 'aria-label': 'Not sent. Try again' }, icon('alert')), bubble),
    ...wordsUnder(row),
    el(
      'div',
      { class: 'again' },
      el('button', { class: 'ib retry', type: 'button', 'aria-label': 'Not sent. Try again', 'data-action': 'retry', 'data-id': String(row.id), ...(canRetry(state, failure) ? {} : { disabled: '' }) }, icon('retry')),
      removeButton(row),
    ),
    ...(failure.crowded === true ? [el('p', { class: 'why' }, CROWDED)] : []),
  );
}

/** The row of the run; `workView` fills it. Its plan is the same row, so the card stays as it folds. */
const THINKING = (run) => el('div', { class: 'turn think', role: 'group', 'aria-label': 'Rais is thinking', ...(run ? { 'data-run': run.key } : {}) });
const PLAN = ({ key }) => el('div', { class: 'turn', 'data-run': key });

const thinks = (state) => (state.pending !== null ? state.pending.uploading !== true : Boolean(state.run));

/** Whether nothing but what is known of the answer under way differs between two states of a chat. */
const workOnly = (was, state) => (was.run !== state.run || was.answering !== state.answering) && Object.keys(state).every((key) => key === 'run' || key === 'answering' || key === 'anchor' || state[key] === was[key]);

function messageNodes(state, ctx, options) {
  const nodes = [];
  let lastUser = null;
  for (let at = state.rows.length - 1; at >= 0; at -= 1) {
    const row = state.rows[at];
    if (row.role === 'user' && failureOf(state, row) === undefined) {
      lastUser = row;
      break;
    }
  }
  const spots = deckSpots(state.decks ?? [], state.rows);
  const place = (keys = []) => nodes.push(...keys.map((key) => el('div', { class: 'turn deckrow', 'data-deck': key })));
  // Cards whose message this list does not hold stand above the question that is under way.
  let tail = spots.tail;
  // While its files go up the question is not with Rais yet.
  const thinking = thinks(state) ? [THINKING(state.run)] : [];
  let previous = null;
  let asked = null;
  // The card of a leaving stands where its message is.
  const left = new Map((state.leavings ?? []).map((card) => [card.messageId, card.id]));
  const newest = state.rows.findLast((row) => row.role === 'rais' && !spots.hidden.has(row.id) && !left.has(row.id));
  // A card about a position stands after the row it arrived behind, and at the end when that row is not listed.
  const known = new Set(state.rows.map((row) => row.id));
  const positions = options.positions ?? [];
  const positionsAt = (id) => positions.filter(({ after }) => after === id).map(({ key }) => positionSlot(key));
  let due = positionsAt(null);
  for (const [at, row] of state.rows.entries()) {
    nodes.push(...due);
    due = positionsAt(row.id);
    if (row.local === true && tail.length > 0) {
      place(tail);
      tail = [];
    }
    if (spots.hidden.has(row.id) || left.has(row.id)) {
      nodes.push(...memoryLines(row), ...(left.has(row.id) ? [leavingSlot(left.get(row.id))] : []));
      left.delete(row.id);
      place(spots.after.get(row.id));
      continue;
    }
    if (previous === null || new Date(row.at).getTime() - new Date(previous.at).getTime() >= GAP_MS || dayKey(new Date(row.at), ctx.timeZone) !== dayKey(new Date(previous.at), ctx.timeZone)) {
      const stamp = formatStamp(row.at, ctx);
      if (stamp !== '') nodes.push(el('p', { class: 'ts' }, stamp));
    }
    previous = row;
    if (failureOf(state, row) !== undefined) {
      nodes.push(failedBlock(row, state, ctx));
      place(spots.after.get(row.id));
      continue;
    }
    const reaction = reactionIn(state, row);
    if (row.role === 'user') {
      asked = row;
      const bubble = marked(userBubble(row, state.rows[at + 1], state, ctx), row, reaction);
      nodes.push(lastUser !== null && lastUser.id === row.id ? el('div', { class: 'mrow' }, jumpButton(), bubble) : bubble, ...wordsUnder(row), ...memoryLines(row), ownBar(row, state));
      place(spots.after.get(row.id));
      // Questions that were not sent may stand below the one Rais is answering.
      if (state.pending?.localId === row.id) nodes.push(...thinking.splice(0));
    } else if (row === newest && row.markdown === FAILED_ANSWER) {
      nodes.push(errorCard({ 'data-action': 'ask-again', 'data-id': String(row.id) }), ...memoryLines(row));
      place(spots.after.get(row.id));
    } else {
      const actions = actsBar(row, state, options);
      nodes.push(...(state.plans ?? []).filter((plan) => plan.before === row.id).map(PLAN), marked(answerBubble(row, state, { ...options, question: asked }), row, reaction), ...mentionLine(row), ...memoryLines(row), ...(actions === null ? [] : [actions]));
      place(spots.after.get(row.id));
    }
  }
  place(tail);
  // Those whose message this list does not hold, but none that stands further up than what is loaded.
  const first = state.rows.find((row) => row.local !== true)?.id ?? 0;
  for (const [messageId, id] of left) if (!state.hasMore || messageId > first) nodes.push(leavingSlot(id));
  const lost = positions.filter(({ after }) => after !== null && !known.has(after)).map(({ key }) => positionSlot(key));
  return [...nodes, ...due, ...lost, ...thinking];
}

/** The tile text of a group: the first letter or digit of its first two words, never punctuation or quotes; '#' when it has none. */
export function initials(title) {
  const words = title
    .split(/\s+/)
    .map((word) => Array.from(word).filter((char) => /[\p{L}\p{N}]/u.test(char)))
    .filter((chars) => chars.length > 0);
  if (words.length === 0) return '#';
  const letters = words.length > 1 ? `${words[0][0]}${words[1][0]}` : words[0].slice(0, 2).join('');
  return letters.toUpperCase();
}

const postError = (error) => (error === 'limit' ? POST_LIMIT_NOTE : error === 'refused' ? POST_REFUSED_NOTE : POST_FAILED_NOTE);

function sheetTree(sheet) {
  const body = [];
  const busy = sheet.busy;
  // The footer stays put: the list is the one scroller, the error has its own slot and the rows never move when it appears.
  const footer = el(
    'div',
    { class: 'sh-f' },
    sheet.error ? el('p', { class: 'sh-msg' }, icon('alert', 16), postError(sheet.error)) : el('p', { class: 'sh-msg' }),
    el(
      'button',
      { class: busy ? 'primary busy' : 'primary', type: 'button', 'data-action': 'post', ...(busy ? { disabled: '', 'aria-busy': 'true' } : sheet.chosen === null ? { disabled: '' } : {}) },
      ...(busy ? [el('span', { class: 'spin', 'aria-hidden': 'true' })] : []),
      el('span', null, 'Post'),
    ),
  );
  if (sheet.stage === 'loading') {
    const skeleton = () => el('div', { class: 'gr sk', 'aria-hidden': 'true' }, el('span', { class: 'tile g' }), el('span', { class: 'skl' }), el('span', { class: 'radio' }));
    body.push(el('div', { class: 'rg', 'aria-busy': 'true' }, skeleton(), skeleton()), footer);
  } else if (sheet.stage === 'empty') {
    body.push(el('p', { class: 'sh-line' }, 'No groups to post to.'));
  } else if (sheet.stage === 'failed') {
    body.push(el('div', { class: 'sh-failed' }, el('p', { class: 'sh-line err' }, icon('alert', 16), 'Couldn’t load your groups.'), reloadButton({ 'data-action': 'retry-targets' })));
  } else {
    body.push(
      el(
        'div',
        { class: 'rg', role: 'radiogroup', 'aria-labelledby': 'sh-t' },
        ...sheet.targets.map((target) =>
          el(
            'div',
            { class: sheet.chosen === target.chatId ? 'gr on' : 'gr', role: 'radio', 'aria-checked': String(sheet.chosen === target.chatId), tabindex: '0', 'data-action': 'pick', 'data-id': String(target.chatId) },
            el('span', { class: 'tile g', 'aria-hidden': 'true' }, initials(target.title)),
            el('span', { class: 'gn' }, target.title),
            el('span', { class: 'radio' }, ...(sheet.chosen === target.chatId ? [icon('check', 16)] : [])),
          ),
        ),
      ),
      el('p', { class: 'sh-line' }, POST_GROUPS_NOTE),
      footer,
    );
  }
  return [
    el('div', { class: 'scrim', 'data-action': 'close-sheet' }),
    el(
      'section',
      { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sh-t' },
      el('i', { class: 'grab' }),
      el('header', { class: 'sh-h' }, el('div', { class: 'sh-tt' }, el('h2', { id: 'sh-t' }, 'Post to chat'), ...(sheet.subtitle === '' ? [] : [el('p', null, sheet.subtitle)])), el('button', { class: 'sh-x', type: 'button', 'aria-label': 'Close', 'data-action': 'close-sheet' }, icon('close'))),
      ...body,
    ),
  ];
}

/**
 * What the screen shows for a state: the message list (class and nodes), the note line, the reply bar, the composer
 * flags, the gate flag (the chat is not available: no composer) and the target sheet. ctx is { now, locale, timeZone }.
 */
export function view(full, ctx, { thread = false, started = () => false, positions = [] } = {}) {
  const state = shownState(full);
  let className = 'msgs';
  let nodes = [];
  if (state.phase === 'blocked') {
    className = 'msgs center';
    nodes = centered(icon('lock', 28), 'This chat isn’t available to you.');
  } else if (state.phase === 'removed') {
    className = 'msgs center';
    nodes = centered(icon(state.access === true ? 'lock' : 'clock', 28), state.access === true ? 'This thread isn’t available to you' : 'This thread was removed');
  } else if (state.phase === 'failed') {
    className = 'msgs center';
    nodes = centered(icon('alert', 28), 'Couldn’t load the chat', [reloadButton({ 'data-action': 'reload' })]);
  } else if (state.phase === 'loading') {
    className = 'msgs load';
    nodes = [
      el('div', { class: 'skb u', 'aria-hidden': 'true' }),
      el('div', { class: 'skb a', 'aria-hidden': 'true' }),
      el('div', { class: 'skb u s', 'aria-hidden': 'true' }),
      el('span', { class: 'vh' }, LOADING),
    ];
  } else if (state.phase === 'ready' && state.rows.length === 0 && state.pending === null && !thread && positions.length === 0) {
    className = 'msgs empty';
    nodes = [
      el('div', { class: 'hello' }, el('h2', null, 'What can I help with?')),
      el('div', { class: 'sugs' }, ...SUGGESTIONS.map((text, at) => el('button', { class: 'sug', type: 'button', 'data-action': 'suggest', 'data-id': String(at) }, text))),
    ];
  } else if (state.phase === 'ready') {
    nodes = messageNodes(state, ctx, { thread, started, positions });
    // The limit note stays on the screen: the list keeps clear of it from the start, so the note never moves it.
    if (state.limit) className = 'msgs lim';
  }
  const note =
    state.note === null ? null : { kind: state.note.kind, nodes: [icon(state.note.kind === 'ok' ? 'check' : 'alert', 16), el('span', null, state.note.text)] };
  return {
    thinking: thinks(state),
    gate: state.phase === 'blocked' || state.phase === 'removed',
    msgs: { className, nodes, busy: state.phase === 'loading' },
    note,
    reply: state.reply === null ? null : replyBar(state.reply),
    composer: { locked: state.limit || state.phase !== 'ready', canSend: canSend(state) },
    sheet: state.sheet === null ? null : sheetTree(state.sheet),
  };
}

// Browser

/** Storage that outlasts the page; a webview may refuse it, and a delete then waits on the page alone. */
function lastingStore() {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/**
 * The deletes not answered by the server yet: ids only, never any text. `user` is the Telegram account that asked:
 * accounts on one device share the storage.
 */
function keptDeletes(storage) {
  try {
    const value = JSON.parse(storage?.getItem(DELETE_KEY) ?? 'null');
    return (Array.isArray(value) ? value : [value]).filter((item) => Number.isInteger(item?.message)).map(({ message, conversation = null, user }) => ({ message, conversation, user }));
  } catch {
    return [];
  }
}

/** One delete is kept as it is, several as a list: a later one never takes the place of one still unanswered. */
function writeDeletes(storage, items) {
  const records = items.map(({ message, conversation, user }) => ({ message, ...(conversation === null ? {} : { conversation }), ...(user === undefined ? {} : { user }) }));
  try {
    if (records.length === 0) storage?.removeItem(DELETE_KEY);
    else storage?.setItem(DELETE_KEY, JSON.stringify(records.length === 1 ? records[0] : records));
  } catch {
    // Full storage: the delete waits on the page alone, or is asked once more, which changes nothing.
  }
}

/** Lets go of a kept delete. */
function dropDelete(storage, { message, conversation, user }) {
  writeDeletes(storage, keptDeletes(storage).filter((item) => item.message !== message || item.conversation !== conversation || item.user !== user));
}

/** Keeps a delete not asked yet. Returns how to let go of it. */
function keepDelete(storage, message, conversation, user) {
  const kept = { message, conversation, user };
  dropDelete(storage, kept);
  writeDeletes(storage, [...keptDeletes(storage), kept]);
  return () => dropDelete(storage, kept);
}

/**
 * Where /app goes when a group's link opened it: the details form for the start_param that asks for it, or the answer
 * page the start_param names, keeping the hash that carries the launch data. Null for any other start_param, one that
 * names a task or a Notion page among them: that opens over the chat.
 */
export function startTarget(webApp, hash) {
  const param = webApp?.initDataUnsafe?.start_param;
  if (param === DETAILS_PARAM) return `${DETAILS_PATH}${hash}`;
  // A task's value may be as long as a page id.
  if (startAddress(param) !== null) return null;
  return typeof param === 'string' && PAGE_ID.test(param) ? `/a/${param}${hash}` : null;
}

/**
 * The launch redirect: the start_param page once per launch, never again after Back to /app within it. A new tap on
 * the link is a new launch with its own auth_date, also in a browser tab that keeps its storage. Null when there is
 * no page, this launch already started it, or storage is absent or refuses (so the reader cannot be sent in a loop).
 */
export function launchTarget(webApp, hash, storage) {
  const target = startTarget(webApp, hash);
  if (target === null || storage === undefined) return null;
  const { start_param: param, auth_date: at } = webApp.initDataUnsafe;
  const launch = `${param}@${at}`;
  try {
    if (storage.getItem(STARTED_KEY) === launch) return null;
    storage.setItem(STARTED_KEY, launch);
  } catch {
    return null;
  }
  return target;
}

/** Hides the chat's Back button now and again whenever the page returns from the bfcache. */
export function hideBackOnPageshow(webApp, target) {
  const hide = () => {
    try {
      webApp?.BackButton?.hide?.();
    } catch {
      // Older clients lack the call; the page has no Back button to hide then.
    }
  };
  hide();
  target?.addEventListener?.('pageshow', hide);
}

/**
 * Hands a follow-up kept from an answer page to the chat once it has loaded: sends it with its page, puts its text
 * into the composer field when today's limit is reached (without room there it stands as not sent), or returns it to keep while the chat is not ready so a
 * retry after a failed load can deliver it. Returns the entry still waiting, or null when it is delivered.
 */
export async function deliverFollowUp(chat, entry, field) {
  if (entry === null) return null;
  if (chat.state.phase !== 'ready') return entry;
  if (chat.state.limit) {
    const [placed] = giveBack(chat, field, [entry]);
    if (placed?.reply !== undefined) chat.keep({ reply: entry.reply, pageId: chat.state.draftPage });
    return null;
  }
  if (isTaken(chat.state)) return entry;
  await chat.send(entry.text, entry.pageId, entry.reply);
  return null;
}

/** Where the chat notes which conversation is on screen, by ids only and in sessionStorage only. */
const OPEN_KEY = 'rais.open';

/** A reply bar as it may be stored: without the words of a chat summary. */
const storedBar = (reply) => (reply?.summary === true ? { ...reply, quote: '' } : reply);

/**
 * A message the server refused for an access key, cut where it says the keys stand: the first key without the punctuation
 * of a transcript, and what else was written, empty when that is punctuation alone. Without places it stays whole.
 */
function cutKeys(text, places) {
  const words = text.trim();
  if (!Array.isArray(places) || places.length === 0) return { key: '', rest: words };
  let rest = '';
  let from = 0;
  for (const [start, end] of places) {
    rest += words.slice(from, start);
    from = end;
  }
  rest += words.slice(from);
  const key = words.slice(...places[0]).replace(/[,.;:]+/g, '');
  return { key, rest: /[\p{L}\p{N}]/u.test(rest) ? rest.replace(/[^\S\n]{2,}/g, ' ').trim() : '' };
}

/**
 * Whether words of the chat `held` may go into storage: never an access key, and nothing while the chat holds words
 * that came back from a refusal for a key.
 */
const mayStore = (held, words) => held?.state.unstored !== true && keyShaped(words) === null;

/**
 * Keeps a message that is not sent yet while the details form is open or its files go up: its text, quoted reply and
 * answer page. The words of a chat summary are never stored: a reply to one keeps only the message it names. The bar of
 * a quote of the answer a thread follows holds only its place in it.
 */
function keepDraft(storage, draft, held) {
  try {
    // What is written for the feedback form is never stored, and neither is an access key.
    // Without words nothing is restored, and the details form would take the entry for a message that waits.
    if (draft.text === '' || feedbackWords(draft.text) !== null || !mayStore(held, draft.text)) return void storage?.removeItem(DRAFT_KEY);
    storage?.setItem(DRAFT_KEY, JSON.stringify({ ...draft, reply: storedBar(draft.reply) }));
  } catch {
    // Storage refuses: the message stays in this page only.
  }
}

/** Reads and clears the kept message; null when there is none, it is not one, or storage refuses. */
function takeDraft(storage) {
  try {
    const raw = storage?.getItem(DRAFT_KEY) ?? null;
    storage?.removeItem(DRAFT_KEY);
    const draft = raw === null ? null : JSON.parse(raw);
    return typeof draft?.text === 'string' && draft.text !== '' ? draft : null;
  } catch {
    return null;
  }
}

/** The conversation that was open before a reload, by its ids; null when it was the main chat or the note is malformed. */
function openBefore(storage) {
  try {
    const { conversation, thread } = JSON.parse(storage?.getItem(OPEN_KEY) ?? 'null') ?? {};
    if (typeof conversation !== 'string' || (conversation === 'new' && !PAGE_ID.test(thread?.pageId))) return null;
    return { conversation, ...(thread === undefined ? {} : { thread: { pageId: thread.pageId, messageId: thread.messageId, parent: thread.parent } }) };
  } catch {
    return null;
  }
}

function newId() {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The easing function of a CSS `cubic-bezier(...)`, for the scroll-to-latest motion. */
function bezierEase(curve) {
  const [x1, y1, x2, y2] = curve.match(/[\d.]+/g).map(Number);
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (t) => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t) => ((ay * t + by) * t + cy) * t;
  const slopeX = (t) => (3 * ax * t + 2 * bx) * t + cx;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let at = 0; at < 8; at += 1) {
      const dx = sampleX(t) - x;
      if (Math.abs(dx) < 1e-4) return sampleY(t);
      const slope = slopeX(t);
      if (Math.abs(slope) < 1e-6) break;
      t -= dx / slope;
    }
    if (t < 0 || t > 1) {
      let lo = 0;
      let hi = 1;
      t = x;
      for (let at = 0; at < 20; at += 1) {
        const cur = sampleX(t);
        if (cur < x) lo = t;
        else hi = t;
        t = (lo + hi) / 2;
      }
    }
    return sampleY(t);
  };
}

/** Whether this launch asks for the page `param` names, once per launch as for an answer page. */
const launchedFor = (param, webApp, storage) => webApp?.initDataUnsafe?.start_param === param && firstOfLaunch(param, webApp, storage);

/** Notes that this launch has started `value`; false when it did already, or when storage cannot tell. */
function firstOfLaunch(value, webApp, storage) {
  if (storage === undefined) return false;
  const launch = `${value}@${webApp?.initDataUnsafe?.auth_date}`;
  try {
    if (storage.getItem(STARTED_KEY) === launch) return false;
    storage.setItem(STARTED_KEY, launch);
  } catch {
    return false;
  }
  return true;
}

/** The name and initials for the person's row in the menu; null when the launch names nobody. */
function personOf(webApp) {
  const user = webApp?.initDataUnsafe?.user;
  const parts = [user?.first_name, user?.last_name].filter((part) => typeof part === 'string' && part.trim() !== '').map((part) => part.trim());
  if (parts.length === 0) return null;
  return { name: parts.join(' '), initials: parts.map((part) => [...part][0]).join('').toUpperCase() };
}

function boot() {
  const storage = sessionStore();
  // A follow-up waiting from an answer page runs in the chat even when the launch link also names a page to open.
  const handed = takeFollowUp(storage);
  // Or the page sent the person on to the feedback form; what was written stays on that page, unstored.
  const toForm = handed?.feedback === true;
  let followUp = toForm ? null : handed;
  const named = takePlace(location, globalThis.history);
  const tapped = takeTarget(location, globalThis.history);
  const target = launchTarget(globalThis.Telegram?.WebApp ?? null, location.hash, storage);
  if (target !== null && handed === null) {
    location.replace(target);
    return;
  }
  // An answer page opened the app at a task or a page: Back leads there again while nothing else is done first.
  const came = takeCame(storage);
  let wayBack = came !== null && came.target !== null && came.target === tapped ? came : null;
  const root = document.getElementById('root');
  const msgs = document.getElementById('msgs');
  const stage = document.getElementById('stage');
  const composer = document.getElementById('composer');
  const pill = document.getElementById('pill');
  const note = document.getElementById('note');
  const replySlot = document.getElementById('reply');
  const waitSlot = document.getElementById('waiting');
  const text = document.getElementById('text');
  const go = document.getElementById('go');
  const layer = document.getElementById('layer');
  const announce = document.getElementById('announce');
  const add = document.getElementById('add');
  const attach = document.getElementById('attach');
  const trayslot = document.getElementById('trayslot');
  const tray = document.getElementById('tray');
  const mic = document.getElementById('mic');
  const recNodes = { pill, mic, field: text, rec: document.getElementById('rec'), time: document.getElementById('rtime'), wave: document.getElementById('rwave'), send: document.getElementById('rsend') };
  const pickers = { photo: document.getElementById('pick-photo'), file: document.getElementById('pick-file'), camera: document.getElementById('pick-camera') };
  if (root === null || msgs === null || stage === null || composer === null || pill === null || note === null || replySlot === null || waitSlot === null || text === null || go === null || layer === null || announce === null || add === null || attach === null || trayslot === null || tray === null || Object.values(recNodes).includes(null)) return;

  const webApp = globalThis.Telegram?.WebApp ?? null;
  if (webApp !== null) {
    webApp.ready();
    webApp.expand();
    hideBackOnPageshow(webApp, globalThis);
    webApp.onEvent?.('themeChanged', () => applyTheme(webApp));
  }
  applyTheme(webApp);

  const hidden = () => document.visibilityState === 'hidden' || webApp?.isActive === false;
  /** Text the reader has selected in the list: drawing the list again would drop it. */
  const selecting = () => {
    const selection = document.getSelection();
    return selection !== null && !selection.isCollapsed && msgs.contains(selection.anchorNode);
  };
  const calls = chatCalls(webApp?.initData ?? '', (item) => {
    store.sole(item);
    if (item === entry) noteOpen();
    writeWaiting();
  });
  const store = conversationStore(calls, (item) => {
    item.removed = true;
    handOver(item);
  });
  /** The conversation on screen, and the chat that holds it. */
  let entry = store.main;
  let chat = null;
  /** The way to the message the address named, until it is reached or the reader does something of their own. */
  let launchJump = null;
  /** Shows the task or page the app was started at, once the chat is open; null when there is none left to show. */
  let launchOpen = null;
  let positions = null;
  let positionsRead = false;
  let menu = null;
  let linksInApp = null;
  // Without an auth_date the comparison is never true. Past it the chat stays readable, and the reader's next action locks it.
  const signedUntil = Number(webApp?.initDataUnsafe?.auth_date) * 1000 + SIGN_IN_MS;
  /** Set while the page is being left, from `pagehide`. */
  let leaving = false;
  /** Set from an answer on screen until a check begun after it has ended: that check brings the cards the answer put up. */
  let cardsDue = null;
  const checkNow = async () => {
    const due = cardsDue;
    try {
      return await chat.sync();
    } finally {
      if (due !== null && cardsDue === due) {
        cardsDue = null;
        passOn();
      }
    }
  };
  const watch = watchChanges(checkNow, () => hidden() || Date.now() >= signedUntil, () => showsRun(chat.state.run, Date.now()) || cardsBusy(chat.state.decks ?? []) || leavingsBusy(chat.state.leavings ?? []));
  const paintLeavings = leavingView({
    say: (words) => say(words),
    press: (id, which) => {
      // The list of their tasks opens over the chat and sends nothing by itself.
      if (which === 'hand') return leavers.openTasks(id, () => msgs.querySelector(`.leaverow[data-id="leave-${id}"] [data-action="leave-hand"]`));
      void chat.pressLeaving(id, which);
      watch.hurry();
    },
  });
  const ctx = () => ({ now: new Date().toISOString(), locale: navigator.language, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, skills: mention.skillList() });
  /** The images a mounted tree may load: the avatar and the pictures the chat holds. */
  const sources = () => [AVATAR_SRC, ...(chat === null ? [] : allFiles(chat.state)).flatMap((file) => (file.url === undefined ? [] : [file.url]))];
  /** `more` are pictures another page holds, as the viewer is given them. */
  const build = (nodes, more = []) => {
    const allowed = [...sources(), ...more];
    return nodes.map((node) => mountTree(document, node, allowed));
  };
  const reduced = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  const list = keyedList({ msgs, build });
  const motion = listMotion({ msgs, stage, field: pill, reduced, shown: () => passOn() });
  /** The id a question sent here went out under, which it keeps in the list once the server has given it another. */
  const listId = (id) => String(chat.state.rows.find((row) => String(row.id) === id)?.localId ?? id);
  /** Whether this device's way of painting an emoji has been read; only a chat that shows a reaction needs it. */
  let centred = false;
  const centreMarks = () => {
    if (centred || msgs.querySelector('.rmk') === null) return;
    centred = true;
    root.style.setProperty('--emo-dx', `${emojiShift().toFixed(2)}px`);
  };
  /** Rows a reaction holds in place by a margin, until the next full draw. */
  const pins = new Set();
  /** The header height and the line where the top mask reaches full opacity. */
  const HEADER = 72;
  const CLEAR = HEADER + 12;
  const faces = faceView({ root, header: document.getElementById('chathdr'), face: document.getElementById('face'), msgs, webApp, still: AVATAR_SRC });
  /** What the header covers where the list is brought to a message: while he works, his face stays large over it. */
  const covered = () => Math.max(HEADER, root.classList.contains('thinking') ? faces.reach() : 0);

  const speak = announcer(announce);
  /** What the live region was last told during the draw under way. */
  let said = null;
  const say = (line) => {
    said = line;
    speak(line);
  };
  /** The chat whose loading has been told. */
  let toldLoading = null;
  /** Set once the layers and the menu are made; a draw before that has nothing to bring in line. */
  let syncBack = null;
  let holdPage = null;
  let noteTimer = 0;
  let noteLeaveTimer = 0;
  let noteLeaving = false;
  let noteKey = null;
  let copyTimer = 0;
  let hlTimer = 0;
  let hlScrolled = null;
  /** Whether the page is opening at a message: it stands there at once, since nobody has seen another place yet. */
  let landing = false;
  let opener = null;
  let announced = 0;
  let restored = null;
  let replyKey = null;
  let sheetOpen = false;
  let sheetEntering = false;
  let sheetEnteredAt = 0;
  let sheetEnterTimer = 0;
  let sheetLeaving = false;
  let sheetLeaveTimer = 0;
  let scrollAnim = 0;
  let seen = new Set();
  let baseline = true;
  let prevRows = [];
  let prevCopied = null;
  let drawn = null;
  let unread = false;
  let lastScrollTop = 0;
  let quietTimer = 0;
  let reveal = null;
  let follow = null;
  /** Where the list stood when the picker was placed: a scroll away from it closes the picker. */
  let pickerTop = 0;

  /** What the composer's field says outside a thread. */
  const asked = { placeholder: text.placeholder, label: text.getAttribute('aria-label') };
  /** Draws the chat on screen again, for news that is not in its state. */
  /** The quote of a question that waits is read from the answer whenever it is drawn, and kept nowhere. */
  const withQuotes = (state) => {
    if (state.phase !== 'ready' || !state.rows.some((row) => chat.placeOf(row.reply) !== undefined)) return state;
    const answer = threads.words();
    return { ...state, rows: state.rows.map((row) => (answer === undefined || chat.placeOf(row.reply) === undefined ? row : { ...row, reply: { quote: quoteAt(answer, chat.placeOf(row.reply)) } })) };
  };
  /** The bubble of a question from an answer page while the thread it goes to is still being read. */
  const heldBubble = ({ followUp }) => {
    const answer = followUp.reply === undefined ? undefined : threads.words();
    const reply = answer === undefined ? {} : { reply: { quote: quoteAt(answer, followUp.reply.at) } };
    const here = ctx();
    return build([userBubble({ id: 'held', local: true, at: here.now, markdown: followUp.text, ...reply }, undefined, chat.state, here)]);
  };
  const redraw = () => {
    drawn = null;
    render(chat.state);
    menu?.draw();
  };
  const threads = threadViews({ root, msgs, stage, composer, store, avatar: AVATAR_SRC, ctx, build, reduced, current: () => entry, show: (next, how) => show(next, how), redraw, heldBubble, height: () => motion.height(), shift: (node) => motion.shift(node), answer: calls.answer, say, stateOf: (item) => {
    if (item.chat === null) void chatFor(item).load();
    return item.chat.state;
  } });

  const [latest] = build([el('button', { class: 'latest', type: 'button', 'aria-label': 'Jump to latest', 'data-action': 'latest' }, icon('down'), el('span', { class: 'udot', 'aria-hidden': 'true' }))]);
  stage.appendChild(latest);

  const controlSelector = (key) => `[data-action="${key.action}"]${key.id === undefined ? '' : `[data-id="${key.id}"]`}`;
  const focusKey = () => {
    const active = document.activeElement;
    if (!(active instanceof globalThis.HTMLElement)) return null;
    const { action, id } = active.dataset;
    if (action === undefined) return msgs.contains(active) && active.classList.contains('ai') ? { bubble: id } : null;
    // Several quotes can point to one message, so the key also says which of the matching controls had focus.
    const scope = msgs.contains(active) ? msgs : layer;
    // A cancel button leaves with its upload and a question with its bubble, so the bubble is kept too.
    const home = active.closest('.me')?.dataset.id;
    return { action, id, at: [...scope.querySelectorAll(controlSelector({ action, id }))].indexOf(active), ...(home === undefined ? {} : { home }) };
  };
  const focusMatch = (root, key) => {
    if (key === null) return null;
    if (key.bubble !== undefined) return root.querySelector(`.ai[data-id="${key.bubble}"]`);
    const nodes = [...root.querySelectorAll(controlSelector(key))];
    const usable = (node) => node instanceof globalThis.HTMLElement && node.tabIndex >= 0 && !node.hasAttribute('disabled');
    return usable(nodes[key.at]) ? nodes[key.at] : (nodes.find(usable) ?? null);
  };
  /** Focuses the composer's field; while that is locked, the newest question, or else a file of the tray. */
  const focusField = () => (text.disabled ? (msgs.querySelector('.mrow')?.querySelector('.me') ?? tray.querySelector('button')) : text)?.focus({ preventScroll: true });
  /**
   * Where the focus rests once what it stood on is gone: the field on a computer, and on a phone the chat, which calls up
   * no keyboard. A focus that stands elsewhere on a phone, in the field with its keyboard up, stays there.
   */
  const restFocus = () => {
    if (globalThis.matchMedia?.('(hover:hover) and (pointer:fine)').matches === true) focusField();
    if (document.activeElement !== document.body) return;
    msgs.setAttribute('tabindex', '-1');
    msgs.focus({ preventScroll: true });
  };
  /** The control of a question's bubble that takes focus: Retry on one that failed, else the bubble; null once it is gone or cannot be tried again now. */
  const questionNode = (id) => {
    const row = chat.state.rows.find((item) => String(item.id) === id || item.localId === id);
    if (row === undefined) return null;
    const failure = failureOf(chat.state, row);
    if (failure !== undefined && !canRetry(chat.state, failure)) return null;
    return msgs.querySelector(failure !== undefined ? `[data-action="retry"][data-id="${row.id}"]` : `.me[data-id="${row.id}"]`);
  };
  const refocus = (key) => {
    if (key === null || document.activeElement !== document.body) return;
    const target = focusMatch(msgs, key) ?? (key.home === undefined ? null : questionNode(key.home));
    if (target !== null) target.focus({ preventScroll: true });
    else if (key.home !== undefined) focusField();
  };
  /** Gives focus back to the More button of an answer, or to the answer when the button is gone. */
  const focusTrigger = (id) => {
    const back = msgs.querySelector(`[data-action="more"][data-id="${id}"]`) ?? msgs.querySelector(`[data-id="${id}"]`);
    if (back instanceof globalThis.HTMLElement) back.focus({ preventScroll: true });
  };
  /** The More menu's items that take focus, in order. */
  const menuItems = () => [...msgs.querySelectorAll('.moremenu')].filter((menu) => !menu.inert).flatMap((menu) => [...menu.querySelectorAll('button')]).filter((node) => node instanceof globalThis.HTMLElement && !node.hasAttribute('disabled'));
  /** Notes the menu before a draw; what this returns lets one that it took away fade. */
  const closing = () => {
    const open = [...msgs.querySelectorAll('.moremenu')].filter((node) => !node.inert).map((node) => {
      const host = node.parentElement;
      return { node, host, go: farewell(node, { reduced }) };
    });
    return () => {
      for (const { node, host, go } of open) if (msgs.contains(host) && !host.contains(node)) go();
    };
  };
  /** The reaction picker that is open, not one on its way out. */
  const openPanel = () => [...msgs.querySelectorAll('.rxp')].find((node) => !node.classList.contains('leaving')) ?? null;
  const pickerOptions = () => [...(openPanel()?.querySelectorAll('.emo-b') ?? [])];
  /** Gives focus back to the React button of an answer, or to the answer when the button is gone. */
  const focusReact = (id) => {
    const back = msgs.querySelector(`[data-action="react"][data-id="${id}"]`) ?? msgs.querySelector(`.ai[data-id="${id}"]`);
    if (back instanceof globalThis.HTMLElement) back.focus({ preventScroll: true });
  };
  /** Opens the picker above its row, or below it near the top edge, and keeps it inside the list's sides. */
  const placePicker = (panel) => {
    panel.classList.remove('below');
    panel.style.left = '';
    const row = panel.parentElement.getBoundingClientRect();
    const box = msgs.getBoundingClientRect();
    if (row.top - box.top - 6 - panel.offsetHeight < Math.max(CLEAR, faces.reach())) panel.classList.add('below');
    const over = row.left + panel.offsetWidth - (box.right - 8);
    if (over > 0) panel.style.left = `${-over}px`;
    pickerTop = msgs.scrollTop;
  };
  const focusSheet = () => {
    const head = layer.querySelector('#sh-t');
    if (head === null) return;
    if (!head.hasAttribute('tabindex')) head.setAttribute('tabindex', '-1');
    head.focus({ preventScroll: true });
  };
  /** The field as last measured: its text, the height of that and its own, the height it has when empty, its width, and the height for what a skill's start lacks. */
  let sized = { value: '', content: 0, height: 0, least: 0, width: 0, lacks: 0 };
  /** Fits the field to its text. One read for each input; the height is written only when it changes. */
  const autosize = ({ instant = false } = {}) => {
    const { value } = text;
    const width = text.clientWidth;
    // Hidden behind a recording it has no size to read; it is measured once it is back.
    if (width === 0 && sized.width > 0) return;
    const lacks = mention.lacksHeight();
    let content = Math.max(text.scrollHeight, lacks);
    // Where it stands now, which on its way to a height is not yet that height.
    const stands = text.clientHeight || sized.height;
    // The field is never read lower than it stands, so after a cut, on its way down or at a new width it is measured at 0 px.
    const shorter = sized.height > sized.least && (!value.startsWith(sized.value) || width !== sized.width || lacks < sized.lacks);
    const falling = sized.height > 0 && stands > sized.height;
    const collapse = content <= Math.max(stands, sized.height) && (shorter || falling);
    if (collapse) {
      text.style.transition = 'none';
      text.style.height = '0px';
      content = Math.max(text.scrollHeight, lacks);
    }
    let { height } = sized;
    if (content !== sized.content) {
      const limit = Number.parseFloat(globalThis.getComputedStyle(text).maxHeight);
      height = Math.min(content, Number.isFinite(limit) ? limit : 144);
    }
    if (instant) text.style.transition = 'none';
    // Back to where it was, so the new height eases there.
    else if (collapse) text.style.height = `${stands}px`;
    if (instant && (collapse || height !== sized.height)) text.style.height = `${height}px`;
    if (instant || collapse) {
      void text.offsetHeight;
      text.style.transition = '';
    }
    if (!instant && (collapse || height !== sized.height)) text.style.height = `${height}px`;
    sized = { value, content, height, least: value === '' ? content : sized.least, width, lacks };
  };
  /** The message in the field: a search under a tag is none, and neither is the bare start of a skill with no quote or reply. */
  const typed = () => (mention.bare() && chat.state.reply === null ? '' : typedWords(text.value));
  const syncSend = () => {
    // The button always holds its place; `on` morphs it in, and without it CSS takes it out of reach.
    go.removeAttribute('hidden');
    const words = typed();
    go.classList.toggle('on', words.trim() !== '' || hasFiles(chat.state) ? chat.takes(words, mention.picks()) : sendsWaiting(chat.state));
    recorder.sync();
    // With files in the tray both stand: the microphone beside the send button.
    pill.classList.toggle('both', !recNodes.mic.hidden && go.classList.contains('on'));
  };

  const drawTray = trayDrawing({ tray, trayslot, add, build, reduced, focusField, say });
  const plusMenu = attachMenu({
    add,
    attach,
    reduced,
    opening: () => {
      chat.closeMenu();
      chat.closePicker();
      mention.menuOpens();
      offerTask();
    },
    changed: () => syncBack?.(),
  });
  const viewer = pictureViewer({
    root,
    build,
    webApp,
    changed: () => {
      holdPage?.();
      syncBack?.();
    },
  });
  /** Opens the picture of `node` with the others of its message or of the tray, in their order. */
  const openPictures = (node) => {
    const held = allFiles(chat.state);
    const nodes = [...(node.closest('.tray') ?? node.closest('.me')).querySelectorAll('[data-action="photo-open"]')];
    const pictures = nodes.map((item) => held.find((file) => file.key === item.dataset.id));
    const { id } = node.dataset;
    viewer.open(
      pictures.map((file) => ({ src: file.url, name: file.name })),
      nodes.indexOf(node),
      () => root.querySelector(`[data-action="photo-open"][data-id="${id}"]`),
    );
  };
  /** What the server last said of whether this person plans routines; null while it has not. */
  let mayPlan = null;
  const planned = (body) => {
    if (typeof body?.mayPlan === 'boolean') mayPlan = body.mayPlan;
  };
  const mention = mentionBox({
    root,
    composer,
    pill,
    text,
    attach,
    msgs,
    // The "/" list is drawn once it is also known whether it offers the Routines page.
    calls: {
      ...calls,
      skills: async () => {
        const [reply] = await Promise.all([calls.skills(), mayPlan === null ? calls.routine('routines', {}).then(({ body }) => planned(body)) : null]);
        return reply;
      },
    },
    say,
    webApp,
    closed: () => chat === null || chat.state.phase !== 'ready' || chat.state.limit || chat.state.pending?.uploading === true || recorder.active(),
    // A skill's message goes as it is and takes nothing the composer holds.
    run: (words) => {
      if (!canSend(chat.state)) return false;
      void chat.send(words, null);
      return true;
    },
    changed: () => {
      autosize();
      syncSend();
    },
    question: (id) => chat.state.rows.find((row) => String(row.id) === id),
    closeMenu: () => plusMenu.close(),
    layers: () => syncBack?.(),
    openSkill: (seed) => skill.open(seed),
    pages: () => pageNames(),
    openPage: (name) => openPage(name),
    // The commands in the sent messages and in the waiting one turn into buttons where the skill is the person's own.
    skillsRead: () => {
      if (chat?.state.phase !== 'ready') return;
      list.sync(viewOf(chat.state).msgs.nodes, listId);
      if (chat.state.waiting !== null) waitRow.put(build([nextRow(chat.state.waiting)])[0], { still: true });
    },
  });
  const nextRow = (waiting) => {
    const skills = mention.skillList();
    const said = skillStarting(skills, waiting.voice === undefined ? waiting.text : '');
    return waitingRow(waiting, said === undefined ? undefined : skillChip(said.id, commandStart(waiting.text), skills));
  };
  const skill = skillSheet({
    root,
    calls,
    say,
    toast: { offer: (offer, keyboard) => menu?.offer(offer, keyboard) },
    webApp,
    reduced,
    newId,
    changed: () => {
      holdPage?.();
      ownSkills.cover(skill.isOpen());
      syncBack?.();
    },
    // A new skill stands in the field; an edited one leaves it as it was.
    saved: (name) => {
      mention.skillsChanged();
      routines.reread();
      ownSkills.reread();
      if (name !== null) mention.stand(name);
    },
    focus: () => text.focus({ preventScroll: true }),
  });
  const routineForm = routineSheet({
    root,
    calls,
    say,
    toast: { offer: (offer, keyboard) => menu?.offer(offer, keyboard), tell: (words) => menu?.tell(words) },
    webApp,
    reduced,
    newId,
    uuid,
    changed: () => {
      holdPage?.();
      routines.cover(routineForm.isOpen());
      reminders.cover(routineForm.isOpen());
      syncBack?.();
    },
    saved: (id) => routines.reread(id),
  });
  /** The chat a recording was made in, which is where it goes. */
  let recordingFor = null;
  const player = voicePlayer({ root: msgs, voiceOf: (key) => chat.state.rows.find((row) => row.voice?.key === key)?.voice ?? null, blocked: () => recorder.running(), reduced });
  const micSwitch = micAccess(globalThis.Telegram?.WebView, () => chat.clearVoiceNote());
  const recorder = voiceComposer({
    nodes: recNodes,
    reduced,
    open: () => chat.state.phase === 'ready' && !chat.state.limit,
    empty: () => typed().trim() === '' && (hasFiles(chat.state) || !sendsWaiting(chat.state)),
    ready: () => takesVoice(chat.state),
    opening: () => {
      mention.hide();
      plusMenu.close();
      chat.closeMenu();
      chat.closePicker();
      chat.clearVoiceNote();
      player.stop();
    },
    started: () => player.stop(),
    refused: async (line, denied) => {
      const asked = chat;
      const allow = denied && (await micSwitch.refused().catch(() => false));
      // Another tap on the microphone is under way by now: the line would be about the one before.
      if (!recorder.active()) asked.voiceNote(line, { allow });
    },
    announce: say,
    // The field may hold the draft of another chat by now.
    closed: () => autosize({ instant: true }),
    // While a recording is held, closing the Mini App asks first.
    holding: (on) => keepsOpen(webApp, on, 'voice'),
    hold: () => {
      recordingFor = chat;
      chat.holdSend();
    },
    deliver: (recording) => void (recordingFor ?? chat).sendVoice(recording),
  });
  const folds = longTexts({
    msgs,
    build,
    rows: () => chat.state.rows,
    reduced,
    clear: CLEAR,
    closeToEnd: () => nearEnd() && toEnd(),
    resized: () => {
      if (stuck) toEnd();
      syncLatest();
    },
    settled: () => {
      syncEnd();
      fadeStamps();
    },
  });
  const paintAll = () => {
    for (const file of allFiles(chat.state)) if (file.status === 'up') paintProgress(root, file);
  };
  /** A new conversation whose first question is under way or unsent: what is added now would wait under the main chat. */
  const unnamed = () => !entry.main && entry.id === null && (chat.state.pending !== null || chat.state.failed.length > 0 || chat.state.sealing);
  /** Whether files may be added now: the plus is there, the field takes text and the conversation can hold them. */
  const takesFiles = () =>
    !threads.isThread(entry) &&
    chat.state.phase === 'ready' &&
    !chat.state.limit &&
    chat.state.draftPage === null &&
    chat.state.sheet === null &&
    !unnamed() &&
    // A page covers the chat: a file pasted or dropped there is not for it.
    !pageOpen() &&
    // A recording in a new conversation becomes its first question.
    !(!entry.main && entry.id === null && recorder.active());
  /**
   * The jump button shows once the newest message is more than a screen below, and takes over from the arrow beside the
   * question. With an answer kept in view it shows for anything below: the message that went by itself is there.
   * It never lies over a control of an action card: the rows of a long list run under its whole column, so it leaves.
   */
  const syncLatest = () => {
    const below = follow === null && motion.height() - msgs.scrollTop - msgs.clientHeight > (keptStart === null ? msgs.clientHeight : 2);
    const far = below && !overCard();
    latest.classList.toggle('on', far);
    latest.classList.toggle('unread', far && unread);
    msgs.classList.toggle('far', far);
  };
  const overCard = () => {
    const spot = latest.getBoundingClientRect();
    return [...msgs.querySelectorAll('.kard button, .kard input, .kard a')].some((node) => {
      const box = node.getBoundingClientRect();
      return box.top < spot.bottom && box.bottom > spot.top && box.left < spot.right && box.right > spot.left;
    });
  };
  /** The cards of each conversation, kept while the page shows another one. */
  const cards = new WeakMap();
  const cardsOf = () => {
    let view = cards.get(chat);
    if (view === undefined) {
      view = workView({
        doc: document,
        reduced,
        say,
        inPlace,
      });
      cards.set(chat, view);
    }
    return view;
  };
  /** An upload for a question belongs to no conversation. */
  const questionUpload = uploadRequest(webApp?.initData ?? '');
  /** What a waiting question card can be changed in. */
  const cardQuestions = questionCards({
    root,
    api: calls,
    upload: questionUpload,
    reduced,
    webApp,
    say,
    changed: () => watch.check(),
    moved: () => {
      holdPage?.();
      syncBack?.();
    },
  });
  /** The action cards of each conversation, kept the same way: a chat never shows those of another. */
  const actions = new WeakMap();
  const actionsOf = () => {
    let view = actions.get(chat);
    if (view === undefined) {
      const own = chat;
      view = cardsView({
        doc: document,
        reduced,
        say,
        inPlace,
        intoView: (node) => showRow(node),
        // An answered card gives way by a timer, also once another chat is on screen.
        moved: (change) => (own === chat ? rearrange(change) : change()),
        act: {
          questionBody: (card, off) => cardQuestions.node(card, off, own.typeOnCard),
          questionKind: () => cardQuestions.kind(),
          press: (ids, how) => {
            void own.press(ids, how);
            watch.hurry();
          },
          leave: own.leaveCard,
          choose: own.chooseStep,
          undo: (id) => {
            void own.undoCard(id);
            watch.hurry();
          },
          share: (invite) => void sendInvite(invite, { webApp: globalThis.Telegram?.WebApp ?? null, pressedAt: Date.now(), tell: say }),
          seen: own.seeCard,
          change: own.changeRequest,
          typing: own.typeOnCard,
          giveBack: own.keepTyped,
          askAgain: own.askAboutCard,
          editRoutine: (card) =>
            routineForm.open(card.routine, {
              card: card.id,
              back: () => view.refocus(card.id),
              done: () => {
                view.formSaved(card.id);
                own.savedCard(card.id);
                watch.hurry();
              },
            }),
        },
      });
      actions.set(chat, view);
    }
    return view;
  };
  /** Which error card is which, so a redraw of one already up does not bring it in a second time. */
  const errorKeys = () => [...msgs.querySelectorAll('.kard.err button')].map((node) => `${node.dataset.action} ${node.dataset.id ?? ''}`);
  /** An error card that just came up fades in, where the list has made room for it. */
  const showErrors = (before) => {
    const now = errorKeys();
    const come = [...msgs.querySelectorAll('.kard.err')].filter((_, at) => !before.includes(now[at]));
    appear(come, reduced() ? CALM_MS : 200);
  };
  /** The cards alone change. */
  const patchCards = (state) =>
    rearrange(() => {
      actionsOf().paint(msgs, state.decks ?? []);
      paintLeavings(msgs, state.leavings ?? []);
    });
  /** The mark of the question Rais is at, changed where it stands: news of the run alone draws no list. */
  const paintReceipt = ({ rows, run }) => {
    const at = run === null ? -1 : rows.findIndex((row) => row.id === run.question);
    const node = at < 0 ? null : msgs.querySelector(`.me[data-id="${run.question}"] .rcpt`);
    if (node === null) return;
    const mark = markOf(rows[at], rows[at + 1], run);
    if (mark === '') return;
    node.classList.toggle('sent', mark === 'sent');
    node.classList.toggle('read', mark === 'read');
    node.setAttribute('aria-label', receiptName(node.getAttribute('data-time'), mark));
  };
  /** Draws the run and the folded plans into the list, and takes the run away once it has been silent too long. */
  const paintWork = (state) => {
    const at = Date.now();
    cardsOf().paint(msgs, state, at);
    paintReceipt(state);
    const showing = showsRun(state.run, at);
    root.classList.toggle('thinking', showing);
    faces.draw({ key: entry.key, kind: threads.isThread(entry) ? 'thread' : entry.main ? 'main' : 'own', tool: showing && state.run.tool === true, ready: state.phase === 'ready' });
    window.clearTimeout(quietTimer);
    quietTimer = 0;
    if (!showing) return;
    watch.hurry();
    quietTimer = window.setTimeout(() => patchWork(chat.state), state.run.news + QUIET_MS - at);
  };
  /** The card alone changes. */
  const patchWork = (state) => rearrange(() => paintWork(state));

  // Live answer reveal. The whole answer is in the DOM from the first frame; CSS only fades words and lifts blocks.
  const isRevealSkip = (node) => {
    const tag = node.tagName.toLowerCase();
    // A reaction is no part of the words.
    return tag === 'img' || tag === 'svg' || tag === 'br' || node.classList.contains('rmk');
  };
  /** Shown in one piece: code with its copy button, a table, the sources, a number and any link, so its underline never shows ahead of its words. */
  const isRevealWhole = (node) => {
    const tag = node.tagName.toLowerCase();
    return tag === 'pre' || tag === 'code' || tag === 'a' || node.classList.contains('codebox') || node.classList.contains('cite') || node.classList.contains('tbl') || node.classList.contains('src');
  };
  /** Inline code, a number and a link in the text only fade: a transform does not apply to them. */
  const isInlineWhole = (node) => {
    const tag = node.tagName.toLowerCase();
    return tag === 'code' || tag === 'a' || node.classList.contains('cite');
  };
  // A card lifts in like a paragraph, so none stands empty ahead of its words.
  const isRevealText = (node) => ['p', 'h3', 'li'].includes(node.tagName.toLowerCase()) || node.classList.contains('card');
  /** Wraps each word of a text node in an inline span, so line breaks and link underlines stay as they were. */
  const wrapWords = (node, parent, units) => {
    for (const part of node.data.split(/(\s+)/)) {
      if (part === '') continue;
      if (/^\s+$/.test(part)) {
        parent.insertBefore(document.createTextNode(part), node);
        continue;
      }
      const span = document.createElement('span');
      span.textContent = part;
      parent.insertBefore(span, node);
      units.push({ el: span, lift: false });
    }
    parent.removeChild(node);
  };
  const collectReveal = (parent, units, blocks) => {
    for (const child of [...parent.childNodes]) {
      if (child.nodeType === 3) {
        if (child.data.trim() !== '') wrapWords(child, parent, units);
      } else if (child.nodeType !== 1 || isRevealSkip(child)) continue;
      else if (isRevealWhole(child)) units.push({ el: child, lift: !isInlineWhole(child) });
      else {
        if (isRevealText(child)) blocks.push({ el: child, first: units.length });
        collectReveal(child, units, blocks);
      }
    }
  };
  /** Whether the newest answer is still coming into view: its words, its cards, or the way down to its end. A hidden page shows no way. */
  const arriving = () => !hidden() && (reveal !== null || scrollAnim !== 0 || cardsDue !== null || motion.coming());
  /** Lets the waiting message of the chat on screen go if its answer is there; asked again wherever that may have ended. */
  const passOn = () => {
    const owner = chat;
    if (owner.state.waiting?.stage === 'due') globalThis.queueMicrotask(owner.goOn);
  };
  const stopFollow = () => {
    if (follow === null) return;
    window.cancelAnimationFrame(follow.frame);
    follow = null;
  };
  const finishReveal = () => {
    stopFollow();
    passOn();
    if (reveal === null) return;
    window.clearTimeout(reveal.timer);
    reveal.bubble.classList.remove('rv');
    if (reveal.react !== null) reveal.react.disabled = false;
    reveal = null;
  };
  const startReveal = (bubble) => {
    finishReveal();
    const units = [];
    const blocks = [];
    collectReveal(bubble, units, blocks);
    if (units.length === 0) return;
    const stagger = units.length > 1 ? Math.min(REVEAL_STAGGER_MS, (REVEAL_CAP_MS - REVEAL_BLOCK_MS) / (units.length - 1)) : 0;
    let lastEnd = 0;
    const play = (node, cls, delay, duration) => {
      node.classList.add(cls);
      node.style.setProperty('--rd', `${delay}ms`);
      lastEnd = Math.max(lastEnd, delay + duration);
    };
    units.forEach((unit, at) => {
      unit.delay = Math.round(at * stagger);
      play(unit.el, unit.lift ? 'rb' : 'w', unit.delay, unit.lift ? REVEAL_BLOCK_MS : REVEAL_WORD_MS);
    });
    // A paragraph, heading or list item lifts in with its first word.
    for (const block of blocks) if (block.first < units.length) play(block.el, 'rb', units[block.first].delay, REVEAL_BLOCK_MS);
    bubble.classList.add('rv');
    // No reaction until the whole answer shows. The button keeps its place, so nothing moves when it arrives.
    const react = msgs.querySelector(`[data-action="react"][data-id="${bubble.dataset.id}"]`);
    if (react !== null) react.disabled = true;
    reveal = { bubble, units, react, timer: 0 };
    reveal.timer = window.setTimeout(() => {
      const walking = follow !== null;
      finishReveal();
      if (walking) scrollToEnd();
      else syncEnd();
    }, Math.min(REVEAL_CAP_MS, lastEnd + 20));
  };
  /** Walks the list down with the newest revealed word, from where the answer starts to its end. */
  const startFollow = (units) => {
    let began = null;
    const step = (at) => {
      began ??= at;
      let front = units[0];
      for (const unit of units) if (unit.delay <= at - began) front = unit;
      const bottom = front.el.getBoundingClientRect().bottom - msgs.getBoundingClientRect().top + msgs.scrollTop;
      const target = Math.min(endTop(), bottom + FOLLOW_ROOM_PX - msgs.clientHeight);
      if (target > msgs.scrollTop) msgs.scrollTop += Math.max(1, (target - msgs.scrollTop) / 4);
      follow.frame = globalThis.requestAnimationFrame(step);
    };
    follow = { frame: globalThis.requestAnimationFrame(step) };
  };

  /** Sends the follow-up waiting on a thread, once its chat can take it. */
  const deliver = async (item) => {
    const waiting = item.followUp;
    const { state } = item.chat;
    if (waiting === undefined || state.phase !== 'ready' || isTaken(state)) return;
    delete item.followUp;
    const field = item === entry ? text : { value: item.draft };
    await deliverFollowUp(item.chat, waiting, field);
    if (field !== text) item.draft = field.value;
    else {
      autosize();
      syncSend();
    }
  };
  /** The words of a chat that its field holds or is still to take, without those said to a card; the field and the entry are empty then. */
  const takeTyped = (item) => {
    const onScreen = item === entry;
    const { draft = null, reply = null } = item.chat?.state ?? {};
    // A chat that is not on screen has not put into its field what came back since.
    const back = draft !== null && draft !== (onScreen ? restored : item.restored) ? draft.text : '';
    const typed = onScreen ? text.value : item.draft;
    item.draft = '';
    if (onScreen) text.value = '';
    // What was said to a card means nothing in another chat, also once the pencil has brought it back.
    return [back, typed].map((words) => apart(words, reply?.said));
  };
  /** What the messages a chat did not send and its field name with "@", as far as one message may. */
  const heldPicks = (item) => {
    const onScreen = item === entry;
    const { rows = [], waiting = null, draft = null } = item.chat?.state ?? {};
    const back = draft !== (onScreen ? restored : item.restored) ? draft : null;
    const lists = [...rows.filter((row) => row.local === true), waiting, item.kept, back].map((held) => held?.mentions);
    return joinPicks(...lists, onScreen ? mention.picks() : item.picks).slice(0, MAX_PICKS);
  };
  /**
   * A chat is gone without the reader's doing, closed here or deleted elsewhere: every word not sent in it goes to the
   * main chat, once. It is emptied first, so whatever tells of its end again finds nothing more.
   */
  const handOver = (item) => {
    const { followUp: asked, kept: before } = item;
    const picked = heldPicks(item);
    const owed = item.unsent ?? [];
    delete item.unsent;
    delete item.followUp;
    delete item.kept;
    const typed = takeTyped(item);
    delete item.picks;
    if (item === entry) mention.set([]);
    const asks = item.chat?.takeUnsent() ?? [];
    const waits = asks.pop();
    const parts = [...asks, ...owed.map(({ text: words }) => words), asked?.text, waits, apart(before?.text ?? '', before?.bar?.said), ...typed].filter((words = '') => words.trim() !== '').map((words) => ({ text: words }));
    const { main } = store;
    if (parts.length > 0) {
      const field = entry === main ? text : { value: main.draft };
      // What came back to the main chat while another was on screen takes its room first.
      const { draft = null } = main.chat.state;
      if (field !== text && draft !== null && draft !== main.restored) {
        main.restored = draft;
        giveBack(main.chat, field, [{ text: draft.text }]);
        main.picks = joinPicks(draft.mentions, main.picks).slice(0, MAX_PICKS);
      }
      giveBack(main.chat, field, parts);
      if (field !== text) {
        main.draft = field.value;
        main.picks = joinPicks(picked, main.picks).slice(0, MAX_PICKS);
      } else {
        mention.give(picked);
        autosize();
        syncSend();
      }
    }
    if (parts.length > 0 || before !== undefined) writeWaiting();
    writeUnsent();
  };
  /** Puts the messages an earlier visit could not send back into their chat, once it is open. */
  const restoreUnsent = (item) => {
    const { unsent } = item;
    if (unsent === undefined || item.chat.state.phase !== 'ready') return;
    delete item.unsent;
    item.chat.restoreUnsent(unsent);
    writeUnsent();
  };
  /** Sends the follow-up of a chat that opened; one that closed gives its words back, and the main chat keeps its own. */
  const settleFollowUp = (item, state) => {
    if (state.phase === 'blocked' || state.phase === 'removed') {
      if (item.main) writeWaiting();
      else handOver(item);
    } else if (state.phase === 'ready' && item.followUp !== undefined) globalThis.queueMicrotask(() => void deliver(item));
  };
  /**
   * The quote at a place in the answer a thread follows: of the text the thread shows, else of its page read now. Empty
   * when the place does not fit or the page is closed, null when the answer cannot be read.
   */
  const quoteIn = async (item, at) => {
    if (item.block !== undefined) return quoteAt(item.block.text, at);
    if (item.pageId === undefined) return null;
    const { status, body } = await calls.answer(item.pageId);
    if (status === 200 && typeof body?.markdown === 'string') return quoteAt(answerText(body.markdown), at);
    return status === 403 || status === 404 || status === 410 ? '' : null;
  };
  /** A follow-up from the page of a full answer goes to the thread of that page. */
  const followThread = async (waiting) => {
    // The list says whether the page has a thread already.
    await store.refresh((item) => item === entry);
    const row = store.main.chat.state.rows.find((item) => item.role === 'rais' && item.pageId === waiting.pageId) ?? { role: 'rais', pageId: waiting.pageId };
    // An answer the main chat does not show may be one of a separate chat: Back from its thread then leads there.
    const holder = row.id === undefined ? (await calls.answer(waiting.pageId)).body?.conversation : undefined;
    // A reader who went elsewhere while this waited stays there: the thread answers off screen and is marked as new.
    const thread = threads.openFrom(row, typeof holder === 'string' ? store.known(holder) : undefined, { onScreen: entry.main });
    thread.followUp = { pageId: waiting.pageId, text: waiting.text, ...(waiting.quote === undefined ? {} : { reply: { ...quoting(''), at: waiting.quote } }) };
    await deliver(thread);
  };
  const loadChat = async (options) => {
    await store.main.chat.load(options);
    watch.start();
    if (followUp === null || store.main.chat.state.phase !== 'ready') return;
    const waiting = followUp;
    followUp = null;
    await followThread(waiting);
  };

  /** The answer that a waiting message follows by itself; the list leaves its start in view until the reader moves. */
  let keptStart = null;
  /** How far down the list goes by itself: to the end, or only until the kept answer starts under the header. */
  const endTop = () => {
    const end = motion.height() - msgs.clientHeight;
    const node = keptStart === null ? null : msgs.querySelector(`.ai[data-id="${keptStart}"]`);
    // By the layout, so a move under way does not count.
    return node === null ? end : Math.min(end, Math.max(msgs.scrollTop, node.offsetTop - (covered() + 12)));
  };
  /** The only way to the end of the list; what a row still on its way from below stretches it to does not count. */
  const toEnd = () => {
    msgs.scrollTop = endTop();
  };
  /** With an answer kept, only the very end counts as the end: the button shows and nothing carries the list on. */
  const nearEnd = (within = keptStart === null ? 80 : 2) => motion.height() - msgs.scrollTop - msgs.clientHeight < within;
  /** A finger is on the list, and where a jump to a message is still on its way. */
  let touching = false;
  let jumpingTo = null;
  const reading = readingPlace({ list: msgs, covered: HEADER, shift: (node) => motion.shift(node), atEnd: () => nearEnd(4), toEnd, fit: () => folds.fit(), moving: () => touching || jumpingTo !== null || scrollAnim !== 0 || follow !== null });
  let stuck = true;
  /** Brings the arrows, the fade above the composer and the unread mark in line with where the list now stands. */
  const syncEnd = () => {
    stuck = nearEnd();
    if (stuck) unread = false;
    // On its way down the list counts as being there, so the arrow does not come up beside a new question.
    msgs.classList.toggle('up', !stuck && scrollAnim === 0);
    lastScrollTop = msgs.scrollTop;
    syncLatest();
  };
  /** Hands the list to the reader: the walk, the settle and the reveal end, and the list stays where it is. */
  const yieldToReader = () => {
    // Before the messages are there no place in them can be left; the tap on Try again is one of these too.
    if (chat.state.phase === 'ready') launchJump?.drop();
    keptStart = null;
    jumpingTo = null;
    if (reveal === null && scrollAnim === 0) return;
    window.cancelAnimationFrame(scrollAnim);
    scrollAnim = 0;
    finishReveal();
    syncEnd();
  };

  /** Hides a timestamp while it sits in the header band, fading it in across the 12 px below the header. */
  const fadeStamps = () => {
    const box = msgs.getBoundingClientRect();
    for (const node of msgs.querySelectorAll('.ts')) {
      const top = node.getBoundingClientRect().top - motion.shift(node) - box.top;
      const fade = Math.max(0, Math.min(1, (top - HEADER) / (CLEAR - HEADER)));
      node.style.opacity = fade < 1 ? String(fade) : '';
    }
  };

  const selPop = selectionPop({
    build,
    parting: (node) => farewell(node, { reduced }),
    hostOf: (element) => {
      const host = element?.closest('.ai, .ans') ?? null;
      return host === null || !msgs.contains(host) || host.classList.contains('think') ? null : host;
    },
    pick: (host, range, words) => {
      if (!canQuote(chat.state)) return null;
      if (host.classList.contains('ans')) {
        const answer = threads.textIn(host);
        const at = answer === undefined ? null : placeOf(host, range, answer);
        return at === null || quoteAt(answer, at) === '' ? null : { at };
      }
      const { id } = host.dataset;
      // Quote and Reply both name the stored message.
      return id === undefined || chat.state.rows.some((row) => String(row.id) === id && row.unsaved === true) ? null : { id, words };
    },
    opening: () => {
      chat.closeMenu();
      chat.closePicker();
    },
    clips: (host) => host.classList.contains('ans'),
    // Beside a menu the chat is only a part of the window, and what stands under the menu takes no tap.
    bounds: () => {
      const { left, right } = msgs.getBoundingClientRect();
      return { top: Math.max(HEADER, faces.reach()), bottom: composer.getBoundingClientRect().top || globalThis.innerHeight, left, right: right || globalThis.innerWidth };
    },
  });

  const stopSheetEnter = () => {
    sheetEntering = false;
    window.clearTimeout(sheetEnterTimer);
    sheetEnterTimer = 0;
    for (const node of layer.querySelectorAll('.scrim, .sheet')) {
      node.classList.remove('entering', 'held');
      node.style.animationDelay = '';
    }
  };
  /** Holds where the sheet and its scrim stand now, for the move that takes over from there. */
  const holdSheet = () => {
    const sheet = layer.querySelector('.sheet');
    const scrim = layer.querySelector('.scrim');
    if (sheet === null || scrim === null) return;
    const { transform } = globalThis.getComputedStyle(sheet);
    const { opacity } = globalThis.getComputedStyle(scrim);
    layer.style.setProperty('--sheet-from', transform);
    layer.style.setProperty('--sheet-seen', globalThis.getComputedStyle(sheet).opacity);
    layer.style.setProperty('--scrim-from', opacity);
  };
  const isSheetNode = (node) => node instanceof globalThis.HTMLElement && (node.classList.contains('scrim') || node.classList.contains('sheet'));
  const mountSheet = (screen) => {
    const nodes = build(screen.sheet);
    const nowMs = globalThis.performance?.now?.() ?? Date.now();
    if (sheetLeaving) {
      holdSheet();
      sheetLeaving = false;
      window.clearTimeout(sheetLeaveTimer);
      sheetLeaveTimer = 0;
      sheetOpen = false;
    } else if (!sheetOpen) for (const name of ['--sheet-from', '--sheet-seen', '--scrim-from']) layer.style.removeProperty(name);
    if (!sheetOpen) {
      sheetOpen = true;
      keepsVertical(webApp, true);
      sheetEntering = true;
      sheetEnteredAt = null;
      const entering = nodes.filter(isSheetNode);
      for (const node of entering) node.classList.add('entering', 'held');
      swapSheet(layer, nodes);
      enterSheet(...entering);
      window.clearTimeout(sheetEnterTimer);
      // Its time runs from when it sets out.
      afterDraw(() => {
        if (!sheetEntering || sheetEnteredAt !== null) return;
        sheetEnteredAt = globalThis.performance?.now?.() ?? Date.now();
        sheetEnterTimer = window.setTimeout(stopSheetEnter, ENTER.duration);
      });
      return;
    }
    if (sheetGrip.pulling()) return sheetGrip.keep(() => swapSheet(layer, nodes));
    const grown = sheetGrowth();
    swapSheet(layer, nodes);
    if (sheetEntering && sheetEnteredAt === null) enterSheet(...layer.querySelectorAll('.scrim, .sheet'));
    else if (sheetEntering) {
      const elapsed = nowMs - sheetEnteredAt;
      if (elapsed < ENTER.duration) {
        for (const node of layer.querySelectorAll('.scrim, .sheet')) {
          node.classList.add('entering');
          node.style.animationDelay = `-${Math.round(elapsed)}ms`;
        }
      } else stopSheetEnter();
    }
    grown();
  };
  const sheetWaits = (sheet) => sheet.querySelector('.rg')?.getAttribute('aria-busy') === 'true';
  /** Notes how high the open sheet stands; called after it was built anew, what this returns slides it by the difference. */
  const sheetGrowth = () => {
    const old = layer.querySelector('.sheet');
    if (old === null || typeof old.animate !== 'function') return () => {};
    const from = old.offsetHeight;
    const off = sheetOff(old);
    const waited = sheetWaits(old);
    return () => {
      const sheet = layer.querySelector('.sheet');
      const by = sheet.offsetHeight - from;
      if (waited && !sheetWaits(sheet)) appear([...sheet.querySelectorAll('.rg, .sh-line')], reduced() ? undefined : 160);
      if (reduced() || (by === 0 && !sheetGrip.sliding())) return;
      const y = by + off;
      const timing = { duration: 200, easing: CURVE };
      sheet.classList.remove('entering');
      // One that gets lower keeps the ground under it filled on its way down.
      const ground = y < 0 ? { boxShadow: `0 ${-y}px 0 var(--bg)` } : {};
      const slides = [sheet.animate([{ transform: `translateY(${y}px)`, ...ground }, { transform: 'none', ...ground }], timing)];
      // The button stays where it is while the list grows out from behind it.
      const foot = sheet.querySelector('.sh-f');
      if (y > 0 && off === 0 && foot !== null) slides.push(foot.animate([{ transform: `translateY(${-y}px)` }, { transform: 'none' }], timing));
      sheetGrip.slide(slides);
    };
  };

  /** How the sheet leaves after a finger has flicked it; null when it is closed in another way. */
  let sheetExit = null;
  const sheetGrip = sheetPull({
    root,
    head: '.grab, .sh-h',
    open: () => (!sheetOpen || sheetLeaving ? null : { sheet: layer.querySelector('.sheet'), scrim: layer.querySelector('.scrim') }),
    reduced,
    taken: stopSheetEnter,
    close: (exit) => {
      sheetExit = exit;
      chat.closeSheet();
    },
  });
  const closeSheetDom = () => {
    if (!sheetOpen || sheetLeaving) return;
    sheetLeaving = true;
    spendTap(root);
    sheetGrip.drop();
    keepsVertical(webApp, false);
    holdSheet();
    const { duration, easing } = sheetExit ?? wayOut();
    sheetExit = null;
    layer.style.setProperty('--sheet-ms', `${Math.round(duration)}ms`);
    layer.style.setProperty('--sheet-ease', easing);
    stopSheetEnter();
    sheetGrip.settle();
    for (const node of layer.querySelectorAll('.scrim, .sheet')) {
      node.classList.add('leaving');
      node.inert = true;
    }
    window.clearTimeout(sheetLeaveTimer);
    sheetLeaveTimer = window.setTimeout(() => {
      sheetLeaveTimer = 0;
      if (!sheetLeaving) return;
      swapSheet(layer, []);
      sheetOpen = false;
      sheetLeaving = false;
    }, reduced() ? CALM_MS : duration);
  };

  const hideNote = () => {
    note.hidden = true;
    note.className = 'note';
    note.replaceChildren();
    noteKey = null;
  };
  const syncNote = (state, screen) => {
    const key = state.note === null ? null : `${state.note.kind}\u0001${state.note.text}`;
    if (noteLeaving && key === noteKey) return;
    if (key === null) {
      window.clearTimeout(noteTimer);
      window.clearTimeout(noteLeaveTimer);
      noteTimer = 0;
      noteLeaveTimer = 0;
      noteLeaving = false;
      if (!note.hidden || note.childNodes.length > 0) hideNote();
      noteKey = null;
      return;
    }
    if (key === noteKey && !note.hidden) return;
    window.clearTimeout(noteTimer);
    window.clearTimeout(noteLeaveTimer);
    noteTimer = 0;
    noteLeaveTimer = 0;
    noteLeaving = false;
    noteKey = key;
    note.hidden = false;
    const kind = screen.note.kind;
    note.className = `note${kind === 'ok' ? ' ok' : ''}`;
    note.replaceChildren(...build(screen.note.nodes));
    say(state.note.text);
    note.style.animation = 'none';
    void note.offsetWidth;
    note.style.animation = '';
    if (!state.limit || state.note.passing === true) {
      noteTimer = window.setTimeout(() => {
        noteTimer = 0;
        if (noteKey !== key) return;
        if (reduced()) {
          chat.clearNote();
          return;
        }
        noteLeaving = true;
        note.className = `note${kind === 'ok' ? ' ok' : ''} leaving`;
        noteLeaveTimer = window.setTimeout(() => {
          noteLeaveTimer = 0;
          if (noteLeaving) chat.clearNote();
        }, 160);
      }, 2500);
    }
  };
  const syncReply = (was, state, screen) => {
    const draft = state.reply;
    const quote = draft === null ? '' : takeQuoted(state, draft);
    const key = draft === null ? null : `${draft.messageId}\u0001${draft.label}\u0001${quote}`;
    if (key === replyKey) return;
    replyKey = key;
    const bar = was === null || draft !== null ? null : replySlot.firstElementChild;
    const go = bar === null ? null : farewell(bar, { reduced, host: composer, to: 'translateY(6px)', foot: true });
    replySlot.replaceChildren(...(draft === null ? [] : build([draft.at === undefined ? screen.reply : replyBar({ ...draft, quote })])));
    go?.();
  };

  const waitRow = rowSlot({ slot: waitSlot, reduced });
  let waitingDrawn = null;
  let waitingOf = null;
  /** What the draw under way has to say about the waiting message. */
  let waitingNews = null;
  const syncWaiting = ({ waiting }) => {
    const same = waitingOf === chat;
    if (same && waiting === waitingDrawn) return;
    const was = same ? waitingDrawn : null;
    const held = waiting?.stage === 'held';
    const turned = held !== (was?.stage === 'held');
    // Said once as a message starts to wait and once as it is not sent, not for what another chat already held.
    if (same && waiting !== null && held && turned) waitingNews = NEXT_NOT_SENT;
    else if (same && waiting !== null && was === null) waitingNews = NEXT_WAITS;
    waitingDrawn = waiting;
    waitingOf = chat;
    const focused = waitSlot.contains(document.activeElement) ? document.activeElement.getAttribute('data-action') : null;
    waitRow.put(waiting === null ? null : build([nextRow(waiting)])[0], { still: !same, ms: turned ? 160 : 200 });
    if (focused === null) return;
    const control = waitSlot.querySelector(`[data-action="${focused}"]`);
    if (control === null) focusField();
    else control.focus({ preventScroll: true });
  };

  const settleScroll = () => {
    stuck = keptStart === null || nearEnd();
    if (stuck) unread = false;
    msgs.classList.toggle('up', !stuck);
    lastScrollTop = msgs.scrollTop;
    syncLatest();
    passOn();
  };
  /** Moves the list to where `aim` says, at once with reduced motion; the reader's own input stops it on the way. */
  const glide = (aim, done) => {
    jumpingTo = null;
    window.cancelAnimationFrame(scrollAnim);
    scrollAnim = 0;
    if (reduced()) {
      msgs.scrollTop = aim();
      done();
      return;
    }
    const start = msgs.scrollTop;
    const began = globalThis.performance?.now?.() ?? Date.now();
    const ease = bezierEase(CURVE);
    const step = (at) => {
      const t = Math.min(1, (at - began) / 280);
      // What came in on the way moves the end.
      msgs.scrollTop = start + (aim() - start) * ease(t);
      if (t < 1) scrollAnim = globalThis.requestAnimationFrame(step);
      else {
        scrollAnim = 0;
        done();
      }
    };
    scrollAnim = globalThis.requestAnimationFrame(step);
  };

  const scrollToEnd = () => {
    jumpingTo = null;
    if (endTop() > msgs.scrollTop) {
      glide(endTop, settleScroll);
      return;
    }
    window.cancelAnimationFrame(scrollAnim);
    scrollAnim = 0;
    settleScroll();
  };

  /**
   * Brings a row just opened in a card's list into view: what it opened stands above the card's pinned buttons, and of a
   * row taller than the view the title stands under the header. A row already in view is left where it is.
   */
  const showRow = (node) => {
    const box = msgs.getBoundingClientRect();
    const rect = node.getBoundingClientRect();
    const moved = motion.shift(node.closest('.deckrow'));
    const top = rect.top - moved - box.top;
    const bottom = rect.bottom - moved - box.top;
    const foot = node.closest('.kard').querySelector('.bfoot');
    const px = (value) => Number.parseFloat(value) || 0;
    const pinned = foot.children.length === 0 ? 0 : foot.offsetHeight + px(globalThis.getComputedStyle(foot).bottom) + px(globalThis.getComputedStyle(msgs).paddingBottom);
    const free = msgs.clientHeight - pinned;
    if (top >= covered() && bottom <= free) return;
    const by = top < covered() ? top - (covered() + 12) : Math.min(bottom - free, top - (covered() + 12));
    const to = Math.max(0, Math.min(msgs.scrollTop + by, motion.height() - msgs.clientHeight));
    // Opening a row is the reader's own move, as a touch of the list is: an answer no longer walks down under it.
    yieldToReader();
    glide(() => to, () => {
      syncEnd();
      passOn();
    });
  };

  /** Scrolls a message into the clear area below the header: tall ones align to the top, short ones centre there. */
  const jumpToRow = (target, rect = target.getBoundingClientRect()) => {
    const still = landing || reduced();
    const box = msgs.getBoundingClientRect();
    const top = rect.top - motion.shift(target) - box.top + msgs.scrollTop;
    const foot = 16;
    const clear = covered() + 12;
    const free = msgs.clientHeight - clear - foot;
    const dest = rect.height > free ? top - clear : top - clear - (free - rect.height) / 2;
    const end = Math.max(0, motion.height() - msgs.clientHeight);
    const to = Math.max(0, Math.min(dest, end));
    jumpingTo = still || Math.abs(to - msgs.scrollTop) <= 1 ? null : to;
    msgs.scrollTo({ top: to, behavior: still ? 'auto' : 'smooth' });
  };

  let wordsLit = 0;
  /** The boxes over quoted words, where the browser cannot highlight them. */
  let wordBoxes = null;
  const dimWords = () => {
    window.clearTimeout(wordsLit);
    for (const node of msgs.querySelectorAll('.words')) node.classList.remove('words');
    globalThis.CSS?.highlights?.delete('quoted');
    wordBoxes?.remove();
    wordBoxes = null;
  };
  /** Boxes over the lines of the range, outside the message, kept on the words as the list moves. */
  const boxWords = (host, range) => {
    const layer = document.createElement('div');
    layer.className = 'quotemarks';
    stage.appendChild(layer);
    wordBoxes = layer;
    let drawn = '';
    const draw = () => {
      if (wordBoxes !== layer) return;
      if (!host.isConnected) return dimWords();
      const base = layer.getBoundingClientRect();
      const rects = [...range.getClientRects()].map(({ left, top, width, height }) => [left - base.left, top - base.top, width, height]);
      if (JSON.stringify(rects) !== drawn) {
        drawn = JSON.stringify(rects);
        layer.replaceChildren(
          ...rects.map(([left, top, width, height]) => {
            const box = document.createElement('i');
            Object.assign(box.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
            return box;
          }),
        );
      }
      window.requestAnimationFrame(draw);
    };
    draw();
  };
  /** Marks the quoted words in a message, for as long as a message jumped to. */
  const lightWords = (host, range) => {
    dimWords();
    if (globalThis.CSS?.highlights === undefined) boxWords(host, range);
    else {
      // Read so that a second jump starts the mark over.
      void host.offsetWidth;
      host.classList.add('words');
      globalThis.CSS.highlights.set('quoted', new globalThis.Highlight(range));
    }
    wordsLit = window.setTimeout(dimWords, 1800);
  };

  let answerLit = 0;
  /** Shows what a question quotes of the answer the thread follows, marked for as long as a message jumped to. */
  const jumpToAnswer = (quote) => {
    const answer = msgs.querySelector('.ans');
    if (answer === null) return;
    const found = quotedIn(answer, quote, false);
    if (found?.range !== undefined) {
      jumpToRow(answer, found.range.getBoundingClientRect());
      lightWords(answer, found.range);
      return;
    }
    jumpToRow(answer);
    window.clearTimeout(answerLit);
    answer.classList.remove('hl');
    // Read so that a second jump starts the highlight over.
    void answer.offsetWidth;
    answer.classList.add('hl');
    answerLit = window.setTimeout(() => answer.classList.remove('hl'), 1800);
  };

  /** Shows what a question quotes of a message of this chat. */
  const jumpToQuote = (id, quote) => {
    const row = chat.state.rows.find((item) => String(item.id) === id);
    const host = [...msgs.querySelectorAll('.ai[data-id]')].find((node) => node.dataset.id === id);
    const found = row === undefined || host === undefined ? null : quotedIn(host, quote, quote === quoteOf(plainTextOf(row.markdown)));
    // A second jump to the same message changes nothing by itself, so the highlight starts over.
    chat.clearHighlight();
    chat.jumpTo(id, found === null ? null : (found.card ?? 'words'));
    if (found?.range === undefined) return;
    jumpToRow(host, found.range.getBoundingClientRect());
    lightWords(host, found.range);
  };

  /** Whether the field of this page has been drawn: what it starts with just shows. */
  let fielded = false;
  /** The plus, which is not there on a `bare` field, and the words of an empty one: each fades as it comes and goes. */
  const syncField = ({ bare, words }) => {
    const plus = add.hidden !== bare;
    const other = text.placeholder !== words;
    const seen = fielded && !composer.hidden && (plus || other);
    fielded = true;
    // The copy of the field stands after that of the plus, which is what gives it its room beside one.
    const gone = !seen ? [] : [...(plus && bare ? [add] : []), ...(text.value === '' ? [text] : [])].map((node) => farewell(node, { reduced, host: pill, to: 'none' }));
    add.hidden = bare;
    text.placeholder = words;
    for (const go of gone) go();
    if (seen) appear([...(plus && !bare ? [add] : []), ...(text.value === '' ? [text] : [])]);
  };

  /** Swaps the copy icons for the confirmation and back, and keeps the timer that takes it away. */
  const syncCopied = (state) => {
    const copied = state.copied ?? null;
    const paint = (id, on) => {
      for (const button of msgs.querySelectorAll(`[data-action="copy"][data-id="${String(id)}"]`)) {
        const pair = button.querySelector('.icw');
        if (pair === null) continue;
        pair.classList.toggle('on', on);
        pair.classList.toggle('swap', on);
        pair.classList.toggle('swapback', !on);
      }
    };
    if (copied !== prevCopied) {
      if (copied !== null) paint(copied, true);
      if (prevCopied !== null) paint(prevCopied, false);
      prevCopied = copied;
    }
    window.clearTimeout(copyTimer);
    if (copied !== null) copyTimer = window.setTimeout(chat.clearCopied, 1500);
  };

  /** Takes the open picker away with its short exit; it answers to nothing meanwhile. */
  const dismissPicker = () => {
    const panel = openPanel();
    if (panel === null) return;
    panel.parentElement.classList.remove('open');
    panel.classList.add('leaving');
    panel.inert = true;
    window.setTimeout(() => panel.remove(), reduced() ? CALM_MS : 100);
  };
  /** A More menu stands above its row, and below it where the header leaves no room for it there. */
  const placeMenus = () => {
    const top = msgs.getBoundingClientRect().top;
    for (const node of msgs.querySelectorAll('.moremenu')) {
      if (node.parentElement.getBoundingClientRect().top - top - 6 - node.offsetHeight < Math.max(CLEAR, faces.reach())) node.classList.add('below');
    }
  };
  /** The change of the open picker's height that is under way. */
  let picking = null;
  const syncPicker = (was, state) => {
    const picker = state.picker;
    let panel = openPanel();
    const same = panel !== null && picker !== null && panel.parentElement.querySelector(`[data-action="react"][data-id="${String(picker.id)}"]`) !== null;
    if (!same) dismissPicker();
    for (const trigger of msgs.querySelectorAll('[data-action="react"]')) trigger.setAttribute('aria-expanded', String(picker !== null && trigger.dataset.id === String(picker.id)));
    if (picker === null) return;
    let stood = null;
    const row = state.rows.find((item) => item.id === picker.id);
    if (!same) {
      const trigger = msgs.querySelector(`[data-action="react"][data-id="${String(picker.id)}"]`);
      if (row === undefined || trigger === null) return;
      [panel] = build([reactPicker(row, state)]);
      trigger.parentElement.appendChild(panel);
      // Its row was drawn anew under an open picker.
      if (was?.picker?.id === picker.id) panel.classList.add('still');
    } else {
      // The plus adds or takes the second rows in place, so it keeps its focus; a reaction only moves the pressed state.
      if (picker.more !== (panel.querySelector('.plus').getAttribute('aria-expanded') === 'true')) {
        stood = panel.offsetHeight;
        picking?.cancel();
        for (const node of panel.querySelectorAll('.xtra')) node.remove();
        if (picker.more) {
          const more = build(reactionButtons(row, state, QUICK_REACTIONS));
          for (const node of more) panel.appendChild(node);
          appear(more);
        }
        panel.querySelector('.plus').setAttribute('aria-expanded', String(picker.more));
      }
      const current = reactionIn(state, row);
      for (const node of panel.querySelectorAll('.emo-b')) {
        if (!node.classList.contains('plus')) node.setAttribute('aria-pressed', String(node.textContent === current));
      }
      panel.classList.add('still');
    }
    placePicker(panel);
    if (stood === null || reduced()) return;
    const frames = [stood, panel.offsetHeight].map((height) => ({ height: `${height}px`, overflow: 'hidden' }));
    picking = panel.animate?.(frames, { duration: 160, easing: CURVE }) ?? null;
  };
  /** The reaction that stands on a bubble, not one on its way out. */
  const markOn = (host) => [...host.children].find((node) => node.classList.contains('rmk') && !node.classList.contains('leaving'));
  /** Notes a reaction that is about to go; what this returns, called once it is gone, lets a copy of it leave. */
  const markGoes = (node) => farewell(node, { reduced, to: 'scale(.82)' });
  /** Draws the reaction of each answer whose reaction changed, without drawing the list again. */
  const syncMarks = (was, state) => {
    for (const row of state.rows) {
      const reaction = reactionIn(state, row);
      if (reaction === reactionIn(was, row)) continue;
      const bubble = msgs.querySelector(`.ai[data-id="${String(row.id)}"]`);
      if (bubble === null) continue;
      const host = bubble.classList.contains('deck') ? bubble.firstElementChild : bubble;
      // A reaction takes its room above its bubble, so the bubble and all below it stay where they are when the list is
      // scrolled by what its height changed. A short thread holds them by itself: its first child's margin gives or takes.
      const top = msgs.scrollTop;
      const height = motion.height();
      const old = markOn(host);
      const gone = reaction === undefined && old !== undefined ? markGoes(old) : null;
      list.mark(host, reaction === undefined ? null : reactionMark(row, reaction))?.classList.add('pop');
      gone?.();
      const want = top + (motion.height() - height);
      // With nothing left to scroll by, the first row holds the bubble from above until the next full draw.
      const first = msgs.firstElementChild;
      if (want < 0 && first !== null) {
        pins.add(first);
        first.style.marginTop = `${(Number.parseFloat(globalThis.getComputedStyle(first).marginTop) || 0) - want}px`;
      }
      msgs.scrollTop = want;
    }
  };

  /** Where each message stands in the list, from the top of its content. */
  const rowPlaces = () => {
    const origin = msgs.getBoundingClientRect().top - msgs.scrollTop;
    return [...msgs.querySelectorAll('.me[data-id], .ai[data-id]')].map((node) => {
      const { top, bottom } = node.getBoundingClientRect();
      const shift = motion.shift(node);
      // A question sent here has another id once it is stored.
      return { id: listId(node.dataset.id), top: top - origin - shift, bottom: bottom - origin - shift };
    });
  };

  /** How far the first of these places whose message is still listed has moved in the list since they were read. */
  const drift = (places) => {
    const now = new Map(rowPlaces().map(({ id, top }) => [id, top]));
    const stays = places.find(({ id }) => now.has(id));
    return stays === undefined ? 0 : now.get(stays.id) - stays.top;
  };

  /** The cards about positions stand in the main chat alone. */
  const positionsIn = (state) => (entry.main && state.phase === 'ready' ? positions.slots(state.rows.findLast((row) => row.local !== true)?.id ?? null) : []);
  /** The screen of the chat; the open picker is no part of the list, `syncPicker` puts it there. */
  const viewOf = (state) => view({ ...withQuotes(state), picker: null }, ctx(), { thread: threads.isThread(entry), started: (row) => threads.of(row) !== undefined, positions: positionsIn(state) });

  /** Where in the view the bubble of a question from an answer page stood before the last draw, which took it out to be sent. */
  let heldAt;

  const render = (state) => {
    said = null;
    draw(state);
    centreMarks();
    // Which chip is a button takes the skills, read once a chat shows one.
    if (state.rows.some((row) => row.skill !== undefined)) mention.needSkills();
    const news = waitingNews;
    waitingNews = null;
    // One live region: what else this draw said goes first, so that neither line is lost.
    if (news !== null) say(said === null ? news : `${said.replace(/\.$/, '')}. ${news}`);
    launchJump?.step();
    // Only once the chat is open: somebody without access is not asked.
    if (state.phase === 'ready') askToWrite(webApp, lastingStore());
    // Behind the question above, which stands first.
    if (state.phase === 'ready') launchOpen?.();
    // Read once the chat is open, so that the one request for a position is never used up on a locked chat.
    if (state.phase === 'ready' && !positionsRead) {
      positionsRead = true;
      void positions.read();
    }
  };
  const draw = (state) => {
    const was = drawn;
    if (was?.rows.at(-1)?.id !== state.rows.at(-1)?.id) watch.touch();
    // A copy confirmation only swaps icons: the list is not drawn again for it.
    const onlyCopied = drawn !== null && Object.keys(state).every((key) => key === 'copied' || key === 'anchor' || state[key] === drawn[key]);
    // Closing the More menu only takes the menu away: a redraw would drop the control that focus or a tap is heading to.
    const closedMenu = drawn?.phase === 'ready' && drawn.menu !== null && state.menu === null && Object.keys(state).every((key) => key === 'menu' || key === 'anchor' || state[key] === drawn[key]) ? drawn.menu : null;
    drawn = state;
    if (closedMenu !== null) {
      const closed = closing();
      list.sync(viewOf(state).msgs.nodes, listId);
      closed();
      return;
    }
    if (onlyCopied) {
      syncCopied(state);
      return;
    }
    // News of the cards alone changes them, where no message comes or goes with it.
    const placed = (item) => JSON.stringify([item.decks?.map((deck) => [deck.key, deck.under]), [...deckSpots(item.decks ?? [], item.rows).hidden], item.leavings?.map((card) => [card.id, card.messageId])]);
    if (was !== null && (was.decks !== state.decks || was.leavings !== state.leavings) && Object.keys(state).every((key) => key === 'decks' || key === 'leavings' || key === 'anchor' || state[key] === was[key]) && placed(was) === placed(state)) {
      patchCards(state);
      return;
    }
    // News of the run alone changes its card.
    if (was !== null && workOnly(was, state) && was.run?.key === state.run?.key) {
      patchWork(state);
      return;
    }
    // A picker or a reaction is patched in place: a redraw would end a running reveal.
    const changed = was === null ? [] : Object.keys(state).filter((key) => key !== 'anchor' && state[key] !== was[key]);
    // Holding the send for a recording changes what the composer's buttons take, and in the list only Try again.
    if (changed.length === 1 && changed[0] === 'sealing') {
      if (state.failed.length > 0) list.sync(viewOf(state).msgs.nodes, listId);
      syncSend();
      syncPlus(chat.state);
      mic.disabled = unnamed();
      return;
    }
    // Taken back while the answer still comes in, the message leaves nothing to hold its start for: the list goes on to the end.
    if (was?.waiting?.stage === 'due' && state.waiting === null && state.pending === null) keptStart = null;
    // The tray and the waiting message are their own: drawing the list again for them would end a running reveal.
    if ((changed.includes('tray') || changed.includes('waiting')) && changed.every((key) => ['tray', 'waiting', 'note'].includes(key))) {
      motion.begin();
      syncWaiting(state);
      drawTray(state.tray);
      syncNote(state, view(state, ctx()));
      syncSend();
      paintAll();
      // The row changes the height of the composer and with it the room of the list.
      const moves = changed.includes('waiting');
      if (moves && stuck) toEnd();
      motion.end({ moves });
      return;
    }
    if ((changed.includes('picker') || changed.includes('reactions')) && changed.every((key) => ['picker', 'reactions', 'note'].includes(key))) {
      // The reactions go first: the picker then records where the list stands, so their scroll does not close it.
      motion.begin();
      syncMarks(was, state);
      syncPicker(was, state);
      syncNote(state, view(state, ctx()));
      syncEnd();
      fadeStamps();
      motion.end({ moves: true });
      return;
    }
    // News from elsewhere draws the list again around the reader, so what was already open does not enter a second time.
    const background = ['rows', 'answering', 'run', 'decks', 'leavings'].some((key) => changed.includes(key)) && changed.every((key) => ['rows', 'failed', 'reactions', 'answered', 'answering', 'details', 'hasMore', 'run', 'decks', 'leavings'].includes(key));
    const inThread = threads.isThread(entry);
    const screen = viewOf(state);
    const key = focusKey();
    const hadModalFocus = layer.contains(document.activeElement);
    // A message the reader sends goes to the end; only the one that went by itself keeps an answer's start in view.
    const question = state.pending?.clientId;
    if (question !== undefined && question !== was?.pending?.clientId && !(state.anchor === 'keep' && question === was?.waiting?.clientId)) keptStart = null;
    // A list that is still walking down an answer counts as being at its end.
    const before = { top: msgs.scrollTop, height: motion.height(), atEnd: follow !== null || nearEnd() };
    // Older messages come in above the reader, in a thread under its answer: the first message in view keeps its place,
    // also with a part of the answer over it. With no message in view the lines of the answer do.
    const older = state.anchor === 'top';
    // A reaction that arrives on a row already on screen pops; one read with the history just shows. One that is taken
    // away leaves. Either changes the room above its bubble.
    const popping = new Set();
    const unmarked = new Set();
    if (was?.phase === 'ready' && state.phase === 'ready') {
      state.rows.forEach((row) => {
        const old = was.rows.find((item) => item.id === row.id) ?? was.rows.find((item) => item.local === true && item.id === row.localId);
        if (old === undefined || reactionIn(state, row) === reactionIn(was, old)) return;
        (reactionIn(state, row) === undefined ? unmarked : popping).add(String(row.id));
      });
    }
    // Rows above the reader may come or go with news from elsewhere, and a reaction moves what is above it: the first row
    // in view that stays keeps its place.
    const reacted = popping.size + unmarked.size > 0;
    const inView = older || ((background || reacted) && !before.atEnd) ? rowPlaces().filter(({ top, bottom }) => bottom > msgs.scrollTop && (!older || top < msgs.scrollTop + msgs.clientHeight)) : [];
    motion.begin();
    const from = heldAt;
    heldAt = msgs.querySelector('.me[data-id="held"]')?.offsetTop;
    if (heldAt !== undefined) heldAt -= msgs.scrollTop;
    root.classList.toggle('gate', screen.gate);
    root.classList.toggle('blocked', state.phase === 'blocked');
    composer.hidden = screen.gate;

    const animated = new Set();
    const liveAnswers = new Set();
    if (state.phase === 'loading') {
      baseline = true;
      prevRows = [];
      seen = new Set();
    } else if (state.phase === 'ready') {
      const rows = state.rows;
      if (baseline) {
        for (const row of rows) seen.add(String(row.id));
        baseline = false;
      } else {
        // An answer may come in above questions that were not sent.
        const last = prevRows.findLast((row) => failureOf(state, row) === undefined);
        const prevLast = last === undefined ? null : String(last.id);
        const lastIndex = prevLast === null ? -1 : rows.findIndex((row) => String(row.id) === prevLast);
        rows.forEach((row, at) => {
          const id = String(row.id);
          if (seen.has(id)) return;
          if (at <= lastIndex) {
            seen.add(id);
            return;
          }
          // The bubble of a question sent here is already on screen.
          if (row.localId !== undefined && seen.has(String(row.localId))) {
            seen.add(id);
            return;
          }
          seen.add(id);
          animated.add(id);
          if (row.role === 'rais') liveAnswers.add(id);
        });
      }
      prevRows = rows.slice();
    } else {
      prevRows = [];
    }

    // A card's message is no answer with a start of its own.
    const inDecks = new Set([...deckSpots(state.decks ?? [], state.rows).hidden, ...(state.leavings ?? []).map((card) => card.messageId)]);
    const came = state.rows.find((row) => liveAnswers.has(String(row.id)) && !inDecks.has(row.id));
    if (came !== undefined) keptStart = state.waiting?.stage === 'due' ? String(came.id) : null;
    // What the page itself puts at the end, as an upload that is done, leaves the reader by a kept answer.
    const anchor = keptStart !== null && state.anchor === 'end' ? 'keep' : state.anchor;
    // A draw shows a running reveal in full.
    finishReveal();
    if (anchor === 'end') {
      window.cancelAnimationFrame(scrollAnim);
      scrollAnim = 0;
    }
    // What the scroll place gives the list stays, so nothing that hangs on it blinks; a list that goes to its end leaves it.
    msgs.className = [screen.msgs.className, ...['up', 'far'].filter((name) => anchor !== 'end' && msgs.classList.contains(name))].join(' ');
    if (screen.msgs.busy) msgs.setAttribute('aria-busy', 'true');
    else msgs.removeAttribute('aria-busy');
    const errors = errorKeys();
    for (const node of pins) {
      node.style.marginBottom = '';
      if (!folds.holds(node)) node.style.marginTop = '';
    }
    pins.clear();
    const closed = was === null ? null : closing();
    const read = was === null ? null : motion.reading(threads.covering());
    // A card that is put elsewhere in the list keeps the focus it holds.
    const inCard = document.activeElement?.closest?.('.deckrow') != null ? document.activeElement : null;
    const marks = [...unmarked].map((id) => msgs.querySelector(`.rmk[data-id="${id}"]`)).filter((node) => node !== null).map(markGoes);
    list.sync(screen.msgs.nodes, listId);
    closed?.();
    for (const go of marks) go();
    const noted = was?.phase === 'ready' ? state.rows.filter((row) => row.noted !== undefined && was.rows.some((old) => old.noted === undefined && (old.id === row.id || old.id === row.localId))) : [];
    for (const id of [...liveAnswers, ...noted.map((row) => String(row.id))]) linesCome(msgs.querySelector(`.memo[data-id="${id}"]`), reduced());
    threads.paint(state);
    paintWork(state);
    actionsOf().paint(msgs, state.decks ?? [], inCard);
    paintLeavings(msgs, state.leavings ?? []);
    positions.paint(msgs);
    // An answer that just arrived may have put cards up: they are read at once.
    if (was?.pending != null && state.pending === null && state.failed.length <= was.failed.length) {
      if (!(Date.now() >= signedUntil)) cardsDue = {};
      watch.check();
    }
    read?.();
    // What is open on a row that was drawn anew does not enter a second time.
    if (background) for (const node of msgs.querySelectorAll('.moremenu')) node.classList.add('still');
    if (selPop.isOpen() && (!selecting() || !canQuote(state))) selPop.clear();
    player.paint();
    // Before anything reads a height or sets the scroll: a long message is never drawn in full first.
    folds.fit();
    // The mount allowlist has no aria-haspopup, so the More buttons get it here, after the tree is built.
    for (const more of msgs.querySelectorAll('[data-action="more"]')) more.setAttribute('aria-haspopup', 'menu');
    for (const react of msgs.querySelectorAll('[data-action="react"]')) react.setAttribute('aria-haspopup', 'dialog');
    for (const id of popping) msgs.querySelector(`.rmk[data-id="${id}"]`)?.classList.add('pop');
    placeMenus();
    // A message is no Tab stop, its row is; the jump to latest and a locked composer still focus it. The mount allows only tabindex 0.
    for (const node of msgs.querySelectorAll('.ai[data-id], .me[data-id]')) node.setAttribute('tabindex', '-1');
    if (animated.size > 0) {
      for (const node of msgs.querySelectorAll('.me[data-id], .ai[data-id]')) {
        const id = node.dataset.id ?? '';
        if (!animated.has(id)) continue;
        if (liveAnswers.has(id)) {
          if (reduced()) node.classList.add('rev');
          else {
            node.classList.add('enter');
            startReveal(node);
          }
        } else node.classList.add('enter');
        const anchor = node.parentElement !== null && node.parentElement.classList.contains('mrow') ? node.parentElement : node;
        const previous = anchor.previousElementSibling;
        if (previous !== null && previous.classList.contains('ts')) previous.classList.add('enter');
      }
    }
    syncCopied(state);

    if (screen.sheet !== null) mountSheet(screen);
    else if (sheetOpen) closeSheetDom();
    const modal = screen.sheet !== null;
    holdPage?.();

    syncNote(state, screen);
    syncReply(was, state, screen);
    const goes = waitingOf === chat && was?.waiting != null && state.waiting === null && state.pending?.clientId === was.waiting.clientId;
    const rise = goes ? waitSlot.getBoundingClientRect().top - msgs.getBoundingClientRect().top : undefined;
    syncWaiting(state);
    syncField({ bare: state.draftPage !== null || inThread, words: inThread ? FOLLOW_UP : asked.placeholder });
    text.setAttribute('aria-label', inThread ? FOLLOW_UP : asked.label);
    syncPlus(state);
    mic.disabled = unnamed();
    if (add.hidden || add.disabled || screen.gate) plusMenu.close();
    drawTray(state.tray);
    paintAll();

    if (inView.length > 0) before.top += drift(inView);
    else if (older && !inThread) before.top += motion.height() - before.height;

    // A live answer never pulls a reader who scrolled up, and a long one is walked down rather than jumped to.
    const holdForAnswer = liveAnswers.size > 0 && !before.atEnd;
    // An answer that needs no more than half the view is not walked: it comes up with the list in one move.
    const travel = motion.height() - msgs.clientHeight - before.top;
    const walk = reveal !== null && before.atEnd && travel > msgs.clientHeight / 2;
    if (holdForAnswer || walk) msgs.scrollTop = before.top;
    else if (anchor === 'end' || (anchor === 'keep' && before.atEnd)) toEnd();
    else msgs.scrollTop = before.top;
    threads.place(state);
    if (holdForAnswer) unread = true;
    if (walk) {
      startFollow(reveal.units);
      stuck = false;
      msgs.classList.remove('up');
      lastScrollTop = msgs.scrollTop;
      syncLatest();
    } else syncEnd();
    // A chat that is loading or has just been switched to shows its card as it stands.
    if (was?.phase === 'ready' && state.phase === 'ready') showErrors(errors);
    threads.head();
    fadeStamps();
    syncPicker(was, state);
    selPop.place();
    reading.note();
    // Not for older messages coming in above, nor for messages that come or go elsewhere while the reader is further up.
    const sameRows = was !== null && was.rows.length === state.rows.length && was.rows.every((row, at) => row.id === state.rows[at].id);
    motion.end({ moves: was?.phase === 'ready' && state.phase === 'ready' && !older && (before.atEnd || !background || sameRows), sent: (anchor === 'end' || before.atEnd) && state.rows.some((row) => row.local === true && animated.has(String(row.id))), from, rise });

    if (state.draft !== null && state.draft !== restored) {
      restored = state.draft;
      if (state.draft.text !== '') restoreDraft(text, state.draft);
      mention.give(state.draft.mentions);
      autosize();
      if (details.isOpen()) keepTyped();
    }
    text.disabled = screen.composer.locked;
    pill.classList.toggle('dis', state.limit);
    syncSend();
    mention.sync();
    if (state.formAsked) {
      mention.settle();
      syncBack?.();
    }
    // One line for one event: what happened, in the words for it.
    if (state.phase !== 'loading') toldLoading = null;
    else if (!inThread && toldLoading !== chat) {
      toldLoading = chat;
      say(LOADING);
    }
    // A failure that comes with a note is told by the note.
    if (was !== null && was.pending !== null && state.pending === null && state.failed.length > was.failed.length && state.note === null) say(SEND_FAILED);
    const postFailed = state.sheet?.error ?? false;
    if (postFailed !== false && postFailed !== (was?.sheet?.error ?? false)) say(postError(postFailed));
    if (state.answered > announced) say(ANSWERED);
    announced = state.answered;

    if (modal) {
      if (opener === null) {
        opener = String(state.sheet.answerId);
        focusSheet();
      } else {
        const restore = hadModalFocus ? focusMatch(layer, key) : null;
        if (restore !== null) restore.focus({ preventScroll: true });
        else if (!layer.contains(document.activeElement)) focusSheet();
      }
    } else if (opener !== null) {
      const id = opener;
      opener = null;
      focusTrigger(id);
    } else {
      refocus(key);
    }

    if (state.highlight !== null) {
      if (hlScrolled !== state.highlight) {
        hlScrolled = state.highlight;
        const targetEl = [...msgs.querySelectorAll('.me[data-id], .ai[data-id]')].find((node) => node.dataset.id === String(state.highlight));
        // Quoted words bring themselves into view.
        if (targetEl instanceof globalThis.HTMLElement && state.highlightPart !== 'words') {
          jumpToRow(targetEl, (targetEl.querySelector('.hl') ?? targetEl).getBoundingClientRect());
        }
      }
      if (hlTimer === 0) {
        hlTimer = window.setTimeout(() => {
          hlTimer = 0;
          chat.clearHighlight();
        }, 1800);
      }
    } else {
      hlScrolled = null;
      if (hlTimer !== 0) {
        window.clearTimeout(hlTimer);
        hlTimer = 0;
      }
    }

    if (state.phase === 'ready' && state.hasMore && !state.olderBusy && !state.olderFailed && msgs.scrollHeight <= msgs.clientHeight) void chat.loadOlder();
  };
  /** The text the bar shows. A quote known by its place gets it from the answer on screen, and none until that shows; one that does not fit it goes. */
  const takeQuoted = (state, draft) => {
    if (draft.at === undefined) return draft.quote;
    const answer = state.phase === 'ready' ? threads.textIn() : undefined;
    if (answer === undefined) return '';
    const quote = quoteAt(answer, draft.at);
    const own = chat;
    if (quote === '') globalThis.queueMicrotask(() => own.state.reply === draft && own.cancelReply());
    return quote;
  };
  /** The conversation whose waiting question the one kept draft belongs to. */
  let draftOwner = null;
  /** A thread keeps what it starts from, so it is a thread again after a reload, stored or not. */
  const whereOf = (item) => (item.main ? {} : { conversation: item.id ?? 'new', ...(item.kind === 'thread' ? { thread: { pageId: item.pageId, messageId: item.messageId, parent: item.parent } } : {}) });
  /** The same for words kept with it: a conversation the server has not named yet is known by the id of its first send. */
  const homeOf = (item) => {
    // A first send still at its uploads has not named the start yet; it will be under this id.
    const start = item.start?.clientId ?? item.chat?.state.pending?.clientId;
    return { ...whereOf(item), ...(item.main || item.id !== null || start === undefined ? {} : { start }) };
  };
  /** Whether a question at its uploads holds the one kept copy. */
  const uploadKept = () => draftOwner?.chat.state.pending?.uploading === true;
  /** Keeps what an open details form would lose, should the app be closed on it. */
  const keepTyped = () => {
    if (!uploadKept()) keepDraft(storage, { text: text.value, mentions: pickBody(mention.picks()), reply: chat.state.reply, pageId: chat.state.draftPage, ...homeOf(entry) }, chat);
  };
  /** Opens the details form, which uses up every ask for it. */
  const toDetails = () => {
    for (const item of store.all()) item.chat?.formOpened();
    keepTyped();
    details.open();
  };
  /** What a main chat that refuses its reader holds unsent, for a later visit: its field and its questions do not show. */
  const lockedIn = (item) => {
    const { main, kept: before = null, chat: held, draft } = item;
    if (!main || held?.state.phase !== 'blocked') return null;
    const { rows, waiting, reply, draftPage } = held.state;
    const words = [...rows.filter((row) => row.local === true).map((row) => row.markdown), waiting?.text ?? '', before?.text ?? '', entry.main ? text.value : draft];
    return { text: words.filter((part) => part.trim() !== '').join('\n'), bar: before?.bar ?? waiting?.bar ?? reply, pageId: before?.pageId ?? waiting?.pageId ?? draftPage, mentions: heldPicks(item) };
  };
  /** Keeps every message that waits, and those of an earlier visit whose conversation was not opened yet, for a reload. */
  const writeWaiting = () => {
    const items = store.all().filter((item) => !item.removed).flatMap((item) => {
      const waiting = lockedIn(item) ?? item.kept ?? item.chat?.state.waiting ?? null;
      // A message that may hold an access key waits in memory only.
      if (waiting === null || waiting.text === '' || !mayStore(item.chat, waiting.text)) return [];
      const { text: words, bar, pageId, mentions } = waiting;
      return [{ text: words, mentions: pickBody(mentions), reply: storedBar(bar), pageId, ...homeOf(item) }];
    });
    keepWaiting(storage, items);
  };
  const unsentKept = unsentStore(lastingStore(), webApp?.initDataUnsafe?.user?.id);
  /** Keeps the messages that failed without a connection where the app's closing leaves them. */
  const writeUnsent = () => {
    const items = store.all().filter((item) => !item.removed).flatMap((item) => {
      const held = [...(item.unsent ?? []), ...(item.chat?.unsentWords() ?? [])];
      // A message that may hold an access key, or one for the feedback form, waits in memory only.
      return held
        .filter(({ text: words }) => mayStore(item.chat, words) && feedbackWords(words) === null)
        .map(({ text: words, clientId, sentAs, bar, pageId, mentions }) => ({ text: words, clientId, sentAs, bar: storedBar(bar), pageId, mentions: pickBody(mentions), ...homeOf(item) }));
    });
    unsentKept.write(items);
  };
  /** Puts the message an earlier visit left waiting into the draft of its conversation, ahead of what stands there. */
  const bringBack = (item) => {
    const { kept } = item;
    if (kept === undefined || item.chat.state.phase === 'blocked') return;
    delete item.kept;
    const field = { value: item.draft };
    const [placed] = giveBack(item.chat, field, [{ text: kept.text, reply: kept.bar, pageId: kept.pageId, mentions: kept.mentions }]);
    item.draft = field.value;
    if (placed !== undefined) item.picks = joinPicks(kept.mentions, item.picks).slice(0, MAX_PICKS);
    const { reply, draftPage } = item.chat.state;
    if (placed !== undefined) item.chat.keep({ reply: reply ?? placed.reply, pageId: draftPage ?? placed.pageId });
    writeWaiting();
  };
  /** Notes the conversation on screen for a reload: its ids, never a word of it. The main chat and a chat not stored yet are not noted. */
  const noteOpen = () => {
    const stays = !entry.main && (entry.id !== null || entry.kind === 'thread');
    try {
      if (stays) storage?.setItem(OPEN_KEY, JSON.stringify(whereOf(entry)));
      else storage?.removeItem(OPEN_KEY);
    } catch {
      // Storage refuses: a reload opens the main chat.
    }
  };
  /** The entry of a conversation kept as `whereOf` tells it. */
  const kindOf = ({ conversation, thread, start }) => {
    const same = (item) => item.id === null && !item.main && ((start !== undefined && item.start?.clientId === start) || (thread !== undefined && item.kind === 'thread' && item.pageId === thread.pageId && item.messageId === thread.messageId && item.parent === thread.parent));
    const there = conversation === 'new' ? (store.all().find(same) ?? store.fresh(new Date().toISOString())) : store.known(conversation);
    if (thread !== undefined) Object.assign(there, { kind: 'thread' }, thread);
    // What that send names is read from the entry when it is tried again.
    if (typeof start === 'string' && there.id === null) there.start ??= { clientId: start };
    return there;
  };
  /** A question waiting for its files is kept, so a reload before it is sent does not lose its text. */
  const keepUploading = (item) => {
    const { pending } = item.chat.state;
    const waiting = pending?.uploading === true ? pending.clientId : null;
    if (waiting === (item.waiting ?? null)) return;
    item.waiting = waiting;
    if (waiting !== null) {
      draftOwner = item;
      keepDraft(storage, { ...item.chat.unsent(), ...homeOf(item) }, item.chat);
    } else if (draftOwner === item) {
      takeDraft(storage);
      if (details.isOpen()) keepTyped();
    }
  };
  /**
   * Runs `change`, by which something between the messages comes, goes or takes another height. A reader within `end` px
   * of the end, by default what counts as the end, stays there, any other one at the message in view, and with `still` the list stays under the finger.
   * What moves by it glides.
   */
  const rearrange = (change, { end, still = false } = {}) => {
    const { scrollTop } = msgs;
    const atEnd = !still && nearEnd(end);
    // What stands under the header is not in view.
    const inView = atEnd || still ? [] : rowPlaces().filter(({ top, bottom }) => bottom > scrollTop + HEADER && top < scrollTop + msgs.clientHeight);
    motion.begin();
    const result = change();
    if (follow === null) {
      const place = scrollTop + drift(inView);
      if (atEnd) toEnd();
      // The browser may have moved the list by a guess of its own.
      else if (msgs.scrollTop !== place) msgs.scrollTop = place;
      syncEnd();
      fadeStamps();
    }
    motion.end({ moves: true });
    return result;
  };
  const inPlace = (change) => rearrange(change, { still: true });
  /** Draws the list again where a card about a position came, went or changed; a reader at the end stays there. */
  const paintPositions = () => {
    const { state } = chat;
    if (!entry.main || state.phase !== 'ready') return;
    rearrange(() => {
      const screen = viewOf(state);
      msgs.classList.toggle('empty', screen.msgs.className.includes('empty'));
      list.sync(screen.msgs.nodes, listId);
      positions.paint(msgs);
    });
  };
  const redrawLines = () => rearrange(() => threads.lines(chat.state), { end: 2 });
  /**
   * A new conversation whose first reply was lost is looked for, so that it is not listed a second time. One found while
   * off screen takes its new mark from the list.
   */
  const seek = (item) => {
    if (item.main || item.id !== null || item.chat?.state.failed.some(({ lost }) => lost === true) !== true) return;
    void item.chat.sync().then(() => {
      if (item.id !== null && item !== entry) refreshList();
    });
  };
  /** The plus: shut with the field. */
  const syncPlus = (state) => {
    for (const node of attach.querySelectorAll('button')) if (node.dataset.action?.startsWith('attach-')) node.disabled = state.limit;
    add.disabled = state.phase !== 'ready' || state.limit || unnamed();
  };
  /**
   * Task stands in the plus for whoever has New task on My tasks: who has that page, and a team a task may be made in.
   * The teams are read where no answer about them came yet.
   */
  const offerTask = () => {
    const show = () => (attach.querySelector('[data-action="task-new"]').hidden = !(store.hasTasks() && myTasks.mayCreate()));
    show();
    if (store.hasTasks()) void myTasks.askTeams().then(show);
  };
  const refreshList = () =>
    void store.refresh((item) => item === entry).then(() => {
      offerTask();
      store.all().forEach(seek);
      noteOpen();
      menu?.draw();
      settings.draw();
      redrawLines();
      // For the number on the menu's row, where the menu stood before the list was known.
      if (store.hasTasks() && myTasks.answer() === null) void myTasks.read();
    });
  /** Notes when a conversation was last written to, and marks one answered while it is not on screen. */
  const stamp = (item, state) => {
    if (state.pending !== null && state.pending.clientId !== item.asked) {
      item.asked = state.pending.clientId;
      item.at = new Date().toISOString();
    }
    if (state.answered <= item.answered) return;
    item.answered = state.answered;
    item.at = new Date().toISOString();
    if (item === entry) {
      // The read of the history is what marks a conversation seen, so the answer on screen is read at once.
      if (!item.main) watch.check();
      return;
    }
    item.unread = true;
    refreshList();
  };
  /** Counts the messages of a thread for the line under its answer, and reads a thread again that a busy server refused. */
  const follows = (item, state) => {
    if (state.phase === 'ready') {
      const count = shownState(state).rows.filter((row) => row.local !== true).length;
      item.messages = state.hasMore ? Math.max(count, item.messages ?? 0) : count;
      item.tries = 0;
    } else if (state.phase === 'failed' && state.busy && item.retry === undefined) {
      item.retry = window.setTimeout(() => {
        item.retry = undefined;
        if (item === entry && item.chat.state.phase === 'failed') void item.chat.load();
      }, Math.min(RETRY_MS * 2 ** (item.tries ?? 0), MAX_RETRY_MS));
      item.tries = (item.tries ?? 0) + 1;
    }
  };
  let fileKeys = 0;
  /** The cards and leavings of a chat, each with where it stands. */
  const standsAt = (state) => [...(state.decks ?? []).flatMap((deck) => deck.items), ...(state.leavings ?? [])].map(({ id, state: at }) => [id, at]);
  /** Whether one that was on the page got done, or stopped being done: what it changed in Linear is to be read again. */
  const workDone = (before, after) => {
    const was = new Map(standsAt(before));
    return standsAt(after).some(([id, at]) => was.has(id) && was.get(id) !== at && (at === 'done' || was.get(id) === 'done'));
  };
  const chatFor = (item) => {
    // A chat that is not on screen has its typed text kept on its entry.
    const field = () => (item === entry ? text : { value: item.draft });
    const seed = () => ({ limit: store.main.chat.state.limit, details: store.main.chat.state.details });
    const made = createChat({ api: calls.forEntry(item, seed), newId, now: () => new Date(), fits: (value) => joined(field(), value) !== null, blank: () => field().value.trim() === '', onScreen: () => item === entry, arriving: () => item === entry && arriving(), held: () => item !== entry || hidden() || selecting(), sending: () => menu?.settle(), gone: () => item.removed || item.restoring === true, placed: (at) => quoteIn(item, at), fileKey: () => (fileKeys += 1), keyed: (words) => keyedIn(words), commanded: (words) => commandedIn(item, words), skillNamed: (words) => skillStarting(mention.skillList(), words) });
    item.chat = made;
    let last = made.state;
    made.subscribe((state) => {
      const quiet = workOnly(last, state);
      if (store.hasTasks() && workDone(last, state)) void myTasks.reread();
      last = state;
      if (item.kind === 'thread') follows(item, state);
      settleFollowUp(item, state);
      // It took the waiting message out of a closed chat, and that later state is drawn already.
      if (made.state !== state) return;
      keepUploading(item);
      if (state.waiting !== item.queued) {
        item.queued = state.waiting;
        writeWaiting();
      }
      stamp(item, state);
      if (state.failed !== item.failure) {
        item.failure = state.failed;
        writeUnsent();
        seek(item);
      }
      if (state.phase === 'ready' && item.unsent !== undefined) globalThis.queueMicrotask(() => restoreUnsent(item));
      if (item === entry) render(state);
      else if (!quiet && threads.awaits(item)) redraw();
      // Nothing outside the card shows the run.
      if (!quiet) menu?.draw();
      // The conversation a reload came back to is gone or closed by now: the main chat takes its place without a word.
      if (item.reopened === true && item === entry && (state.phase === 'blocked' || state.phase === 'removed')) {
        item.removed = true;
        store.forget(item);
        void show(store.main);
        return;
      }
      if (state.phase === 'ready' && item.id !== null) delete item.reopened;
      // A chat the server no longer opens, one deleted elsewhere, closes; the main chat shows its own refusal.
      if (state.phase === 'blocked' && !item.main && !item.removed && item === entry) {
        item.removed = true;
        store.forget(item);
        void show(store.main);
      }
    });
    made.onUpload((type, value) => {
      if (item !== entry) return;
      if (type === 'progress') paintProgress(root, value);
      else if (type === 'start') say(value.length === 1 ? `Uploading ${value[0].name}` : `Uploading ${value.length} files`);
      else say('Upload finished');
    });
    return made;
  };
  chat = chatFor(entry);

  /** A new chat nothing was ever said in. */
  const isBlank = (item) => !item.main && item.id === null && !(item.chat?.state.rows.length > 0) && item.chat?.state.sealing !== true && item.chat?.state.waiting == null;
  /** Reads the conversation on screen again, as it was just opened or come back to. */
  const readNewest = () => {
    delete entry.reopened;
    chat.reread();
    void threads.recheck();
    watch.check();
  };
  let cameBack = -Infinity;
  /** A way back to the page. One return raises several events, which read once; a page still hidden reads nothing. */
  const comeBack = () => {
    if (hidden() || Date.now() - cameBack < ONE_RETURN_MS) return watch.check();
    cameBack = Date.now();
    readNewest();
    if (positionsRead) void positions.read();
    // Tasks may have changed in Linear meanwhile, and a menu that is on screen shows how many are open.
    if (store.hasTasks() && document.getElementById('drawer')?.hidden === false) void myTasks.reread();
  };

  /** Puts away what belongs to the conversation on screen: what is open over it, its typed text and its place. */
  const leaveConversation = ({ exact = false } = {}) => {
    // What was deleted here is asked of the server before the reader goes elsewhere.
    menu?.settle();
    viewer.close();
    if (recorder.active()) recorder.cancel();
    player.stop();
    plusMenu.close();
    selPop.take();
    finishReveal();
    window.cancelAnimationFrame(scrollAnim);
    scrollAnim = 0;
    chat.closeSheet();
    chat.closeMenu();
    chat.closePicker();
    chat.clearHighlight();
    chat.clearNote();
    mention.settle();
    entry.draft = text.value;
    entry.picks = mention.picks();
    entry.stem = mention.stem();
    // The end is a place of its own: what comes in there while the reader is away is above it once they are back.
    entry.scroll = nearEnd(exact ? 2 : 80) ? null : msgs.scrollTop;
    entry.restored = restored;
    // A thread that said it was removed takes its menu row and the line under its answer with its screen.
    if (entry.kind === 'thread' && chat.state.phase === 'removed' && chat.state.access !== true) entry.removed = true;
    // An unused new chat leaves no trace, apart from typed text, picks and a quote, which the page holds until it closes.
    if (!isBlank(entry)) return;
    for (const file of chat.state.tray) chat.removeFile(file.key);
    if (entry.draft.trim() === '' && entry.picks.length === 0 && chat.state.reply === null) store.forget(entry);
  };

  const toMenuButton = () => document.getElementById('menubtn')?.focus({ preventScroll: true });
  // Built before the other pages, so that each of them lies on top of it.
  const settings = settingsPage({
    root,
    behind: [root.querySelector('.hdr'), stage, composer].filter((node) => node !== null),
    api: calls,
    reduced,
    feedback: () => store.feedback() === true,
    plans: () => mayPlan,
    failed: () => menu?.tell('That did not work. Try again.'),
    person: personOf(webApp),
    initData: webApp?.initData ?? '',
    webApp,
    tell: (words) => menu?.tell(words),
    // The menu shows the row People and the picture, My details the picture.
    learned: () => {
      menu?.draw();
      details.repaint();
    },
    pictured: (key, face, files) => people.pictured(key, face, files),
    go: (name, row) => {
      if (name === 'memory') return notes.open(row);
      if (name === 'details') return toDetails();
      if (name === 'skills') return ownSkills.open();
      if (name === 'feedback') return cases.open({ from: row });
      if (name === 'news') return news.open();
      return (name === 'reminders' ? reminders : routines).open();
    },
    opened: () => {
      closeSmall();
      clear(settings);
    },
    moved: () => {
      menu?.draw();
      holdPage?.();
      syncBack?.();
    },
    focusElse: toMenuButton,
  });
  /** What the other pages slide over: the chat, and My profile when it lies there. */
  const underPages = [root.querySelector('.hdr'), stage, composer, settings.node].filter((node) => node !== null);
  /** What a page's way back is named after. */
  const home = () => (wayBack !== null ? 'Answer' : settings.isOpen() ? 'My profile' : 'Chat');
  /** Where the focus goes when a page has nothing of its own to give it back to: the row of My profile, else `elsewhere`. */
  const elseTo = (elsewhere) => () => (settings.isOpen() ? settings.refocus() : elsewhere());
  /** Follows every change of what a page shows. */
  const pageMoved = () => {
    settings.cover(fullPages.some((page) => page !== settings && page.isOpen()));
    cases.cover(feedback.isOpen());
    holdPage?.();
    syncBack?.();
  };

  /** Ask Rais on a page: one chip for what is open there at the field of the main chat, whose words stay. */
  const askAbout = (pick) => {
    if (!roomFor((entry === store.main ? mention.picks() : store.main.picks) ?? [], pick)) return void menu?.tell(PICKS_FULL);
    clear(null);
    void show(store.main);
    mention.append(pick);
    text.focus({ preventScroll: true });
  };

  const myTasks = tasksPage({
    root,
    behind: underPages,
    home,
    api: calls,
    reduced,
    webApp,
    toast: {
      tell: (words, options) => menu?.tell(words, options),
      unsay: (lines) => menu?.unsay(lines),
      offer: (offer, keyboard) => menu?.offer(offer, keyboard),
      layer: { open: (byKey) => menu?.layers.offer.open(byKey) === true, close: (byKey) => menu?.layers.offer.close(byKey) },
      undo: () => menu?.undoNow() === true,
    },
    say,
    uuid,
    avatar: AVATAR_SRC,
    ask: ({ id, title, url }) => askAbout({ kind: 'task', id, name: title, url }),
    follow: (task) => openTarget({ kind: 'task', ...task }, document.getElementById('add')),
    // Words the app itself puts to Rais: sent at once where the chat can take them, else left at the field.
    tellRais: (words) => {
      clear(null);
      void show(store.main);
      if (store.main.chat.askFrom(words, {}).refused === undefined) return undefined;
      // Words that wait there stay, above these.
      const waits = text.value.trimEnd();
      if (!waits.endsWith(words)) text.value = waits === '' ? words : `${waits}\n${words}`;
      text.dispatchEvent?.(new globalThis.Event('input', { bubbles: true }));
      return undefined;
    },
    changed: () => {
      menu?.draw();
      linksInApp?.forget();
    },
    opened: () => {
      closeSmall();
      clear(myTasks);
    },
    // The row in the menu shows whether My tasks is open.
    moved: () => {
      menu?.draw();
      pageMoved();
    },
    focusElse: toMenuButton,
  });

  const questions = questionsPage({
    root,
    behind: underPages,
    home,
    initData: webApp?.initData ?? '',
    api: calls,
    upload: questionUpload,
    viewer,
    reduced,
    webApp,
    toast: { tell: (words, options) => menu?.tell(words, options) },
    say,
    opened: () => {
      closeSmall();
      clear(questions);
    },
    // The row in the menu shows whether Questions is open.
    moved: () => {
      menu?.draw();
      pageMoved();
    },
    focusElse: toMenuButton,
    // After an answer or an end the chat catches up, and the list gives the menu its number.
    changed: () => {
      watch.check();
      refreshList();
    },
    heard: (count) => {
      store.heardToAnswer(count);
      menu?.draw();
    },
  });

  /** The sheets of somebody who leaves, over whatever page or chat opened them. */
  const leavers = leavingSheet({
    root,
    api: calls,
    reduced,
    webApp,
    say: (words) => say(words),
    moved: () => {
      people.hold();
      pageMoved();
    },
    changed: () => {
      chat.stale();
      watch.check();
      void people.reread();
    },
  });

  const people = peoplePage({
    leaving: leavers,
    root,
    behind: underPages,
    ownPictured: settings.pictured,
    initData: webApp?.initData ?? '',
    api: calls,
    viewer,
    reduced,
    webApp,
    toast: { tell: (words) => menu?.tell(words) },
    opened: () => {
      closeSmall();
      clear(people);
    },
    // The row in the menu shows whether People is open.
    moved: () => {
      menu?.draw();
      pageMoved();
    },
    focusElse: toMenuButton,
  });

  /** Whether words came back to a chat off screen that its field has not taken yet. */
  const untaken = (item) => item !== entry && (item.chat?.state.draft ?? null) !== null && item.chat.state.draft !== item.restored;
  const details = detailsView({
    root,
    behind: underPages,
    home,
    initData: webApp?.initData ?? '',
    reduced,
    webApp,
    say,
    picture: {
      api: calls,
      tell: (words) => menu?.tell(words),
      me: settings.me,
      src: settings.src,
      preview: settings.preview,
      read: () => {
        if (personOf(webApp) !== null) settings.ahead();
      },
      saved: (key, face, files) => {
        settings.pictured(key, face, files);
        people.pictured(key, face, files);
      },
    },
    // A message not sent yet, in a chat that owes the form: written, with its files, waiting or on its way.
    draftWaiting: () =>
      store.all().some((item) => {
        const state = item.chat?.state;
        return state?.details === true && (state.waiting !== null || state.pending !== null || state.tray.some(goesAlong) || untaken(item) || (item === entry ? text.value : item.draft).trim() !== '');
      }),
    saved: () => {
      for (const item of store.all()) item.chat?.detailsSaved({ untaken: untaken(item) });
      chat.stale();
      watch.check();
      void positions.read();
    },
    openChat: () => {
      settings.close({ refocus: false });
      details.close();
    },
    opened: () => closeSmall(),
    moved: () => pageMoved(),
    refocus: (opener) => {
      // The Settings row: a tap leaves no focus on a button in every browser.
      if (settings.isOpen()) return settings.refocus();
      const fine = globalThis.matchMedia?.('(pointer:fine)').matches === true;
      // By touch the field is not taken up again: its keyboard would open by itself.
      const there = opener?.isConnected === true && opener !== document.body && !settings.node.contains(opener) && (fine || opener !== text);
      if (there) opener.focus({ preventScroll: true });
      else if (fine) text.focus({ preventScroll: true });
      else toMenuButton();
    },
    // The copy kept for a closed app is in the field again; a question still at its uploads keeps its own.
    left: () => {
      if (!uploadKept()) takeDraft(storage);
    },
  });

  positions = positionCards({
    root,
    behind: underPages,
    api: calls,
    reduced,
    webApp,
    toast: { tell: (words) => menu?.tell(words) },
    say,
    repaint: paintPositions,
    toForm: () => toDetails(),
    // Today needs no word beside the time.
    time: (at) => formatStamp(at, ctx()).replace(/^Today /, ''),
    avatar: AVATAR_SRC,
    opened: () => {
      closeSmall();
      clear(positions);
    },
    moved: () => {
      menu?.draw();
      pageMoved();
    },
    focusElse: toMenuButton,
  });

  /** `exact` keeps the place left to the pixel; `quiet` leaves the change to the motion of the thread view. */
  const notes = memoryPage({
    root,
    behind: underPages,
    home,
    api: calls,
    ctx,
    reduced,
    toast: { offer: (offer, keyboard) => menu?.offer(offer, keyboard), tell: (words) => menu?.tell(words), drop: (offer) => menu?.drop(offer) },
    source: (conversation) => void show(conversation === null ? store.main : store.known(conversation)),
    tell: () => remember(),
    // Lines and arrows of notes that changed here are stale in every chat read so far.
    changed: () => {
      for (const item of store.all()) item.chat?.reread();
      void chat.sync();
    },
    opened: () => {
      closeSmall();
      clear(notes);
    },
    moved: () => {
      menu?.draw();
      pageMoved();
    },
    focusElse: elseTo(toMenuButton),
  });
  /** A sentence, or its start, for the empty field; a draft that stands there stays as it is. */
  const writeInField = (words) => {
    // Settings may lie under the page, and the field under both.
    clear(null);
    text.focus({ preventScroll: true });
    if (text.value.trim() === '') mention.write(words);
  };
  /** "Remind me " ahead of what stands in the field, which stays, with the caret behind those words. */
  const remind = () => {
    clear(null);
    text.focus({ preventScroll: true });
    mention.lead('Remind me ');
  };
  /** The same with "Remember that " in the main chat, for the Memory page. Nothing is sent. */
  const remember = () => {
    clear(null);
    void show(store.main);
    text.focus({ preventScroll: true });
    mention.lead('Remember that ');
  };
  /** What the Routines page and the Reminders page are both given. */
  const listed = (page) => ({
    root,
    behind: underPages,
    home,
    api: calls,
    reduced,
    sheet: () => routineForm,
    gone: ALREADY_DELETED,
    toast: {
      tell: (words) => menu?.tell(words),
      // Without the menu there is nowhere to undo from.
      offer: (offer, keyboard) => (menu === null ? void offer.commit?.(false) : menu.offer(offer, keyboard)),
    },
    write: writeInField,
    opened: () => {
      closeSmall();
      clear(page());
    },
    moved: () => pageMoved(),
    // A phone would bring its keyboard up.
    focusElse: elseTo(() => {
      if (globalThis.matchMedia?.('(hover:hover) and (pointer:fine)').matches === true) text.focus({ preventScroll: true });
      else toMenuButton();
    }),
  });
  const routines = routinesPage({ ...listed(() => routines), fresh: NEW_ROUTINE, full: ROUTINES_FULL, planned });
  const reminders = remindersPage({ ...listed(() => reminders), write: remind });
  /** What the Skills page and What's new are both given. */
  const answered = (page) => ({
    root,
    behind: underPages,
    home,
    api: calls,
    reduced,
    opened: () => {
      closeSmall();
      clear(page());
    },
    moved: () => pageMoved(),
    focusElse: elseTo(toMenuButton),
  });
  const ownSkills = skillsPage({ ...answered(() => ownSkills), sheet: () => skill, write: writeInField });
  const news = newsPage(answered(() => news));
  /** What the form slides over: also the page Feedback, when it was opened from there. */
  const underForm = [...underPages];
  const feedback = feedbackForm({
    root,
    behind: underForm,
    home: () => (cases.isOpen() ? 'Feedback' : home()),
    api: calls,
    reduced,
    toast: (words, options) => menu?.tell(words, options),
    mine: () => cases.open({ from: document.getElementById('add') }),
    listed: () => cases.isOpen(),
    opened: (then) => {
      closeSmall();
      menu?.passed();
      return clear(feedback, then);
    },
    covered: () => cases.holds(),
    moved: () => pageMoved(),
    focusElse: elseTo(toMenuButton),
  });
  const cases = feedbackCases({
    root,
    behind: underPages,
    home,
    api: calls,
    reduced,
    toast: (words) => menu?.tell(words),
    opened: (then) => {
      closeSmall();
      return clear(cases, then);
    },
    moved: () => pageMoved(),
    focusElse: elseTo(toMenuButton),
    give: (from) => feedback.open({ from }),
  });
  underForm.push(cases.node);
  const notionPages = pagesPage({
    root,
    behind: underPages,
    home,
    api: calls,
    reduced,
    webApp,
    avatar: AVATAR_SRC,
    asking: {
      send: (words, how) => store.main.chat.askFrom(words, how),
      outcome: (clientId) => store.main.chat.outcomeOf(clientId),
      watch: (listener) => store.main.chat.subscribe(listener),
      open: (clientId) => openAsked(clientId),
      say,
      newId,
      lines: { limit: LIMIT_NOTE, picks: PICKS_FULL },
    },
    // The row in the menu shows whether Notion pages is open.
    moved: () => {
      menu?.draw();
      pageMoved();
    },
    focusElse: toMenuButton,
  });
  /**
   * The main chat at the question sent from a page under `clientId`. A message still waiting is no row of it, so the chat
   * shows its end.
   */
  const openAsked = (clientId) => {
    clear(null);
    void show(store.main);
    const row = clientId === null ? undefined : chat.state.rows.find((each) => each.id === `l-${clientId}` || each.localId === `l-${clientId}`);
    if (row === undefined) toEnd();
    else {
      // Asked for again, it is brought into view again.
      hlScrolled = null;
      chat.jumpTo(row.id);
    }
    if (globalThis.matchMedia?.('(pointer:fine)').matches === true) text.focus({ preventScroll: true });
  };
  /** The full pages over the chat, the upper first: Escape and Telegram's Back go through them in this order. */
  const fullPages = [details, feedback, cases, notes, routines, reminders, questions, positions, myTasks, ownSkills, news, notionPages, people, settings];
  const pageOpen = () => fullPages.some((page) => page.isOpen());
  /**
   * Opening one page closes the others, but for Settings, which stays underneath until the way leads out of it, and for
   * the page Feedback under its form. False when one of them asks first, and runs `then` once it has gone.
   */
  const stays = (page, keep) => page === keep || (keep !== null && (page === settings || (page === cases && keep === feedback)));
  const clear = (keep, then) => fullPages.filter((page) => !stays(page, keep)).every((page) => page.close({ refocus: false, then }) !== false);
  /** What a choice in the side menu opens and leaves: My profile, and the pages over it. */
  const pages = {
    hasPeople: settings.hasPeople,
    fill: settings.fill,
    isOpen: () => settings.isOpen(),
    open: (from) => {
      if (clear(settings, () => pages.open(from))) settings.open(from);
    },
    close: ({ then } = {}) => clear(null, then),
  };
  /** The People row of the side menu: its page takes the place of whatever lies over the chat. */
  const peopleList = {
    isOpen: () => people.isOpen(),
    open: () => {
      if (clear(null, () => peopleList.open())) people.open();
    },
  };
  /** The Notion pages row, in the same way. */
  const library = {
    isOpen: () => notionPages.isOpen(),
    open: () => {
      if (clear(null, () => library.open())) notionPages.open();
    },
  };
  /** The My tasks row, in the same way; its count is known once an answer listed the tasks. */
  const taskList = {
    isOpen: () => myTasks.isOpen(),
    open: () => {
      if (clear(null, () => taskList.open())) myTasks.open();
    },
    count: () => (myTasks.answer()?.state === 'ok' ? myTasks.answer().open : null),
  };
  /** The Questions row of the side menu, with the number that waits for this person once it is known. */
  const questionList = {
    count: () => store.toAnswer(),
    isOpen: () => questions.isOpen(),
    open: () => {
      if (clear(null, () => questionList.open())) questions.open();
    },
  };
  /** A question or the list, as a link of Telegram or the line under an answer names it; `from` gets the focus back. */
  const openQuestion = (target, from) => {
    if (!clear(null, () => openQuestion(target, from))) return;
    if (target.id === undefined) questions.open();
    else questions.openOne(target.id, from);
  };
  /** The page a question quoted, over the chat at those words. */
  const openQuoted = (from) => {
    if (!clear(null, () => openQuoted(from))) return;
    notionPages.openAt({ id: from.dataset.id, title: from.querySelector('.q-l').textContent }, from.querySelector('.q-t').textContent, from);
  };
  /** A task or a page a link leads to, over the chat. */
  const openTarget = (target, from) => {
    if (!clear(null, () => openTarget(target, from))) return;
    if (target.kind === 'task') myTasks.openOne(target, from);
    else notionPages.openAt({ id: target.id, title: target.title }, undefined, from);
  };
  const openMemory = (from) => {
    if (clear(notes, () => openMemory(from))) notes.open(from);
  };
  /** An access key typed or said in the chat opens its report, but never over a feedback page: then it is offered. */
  const keyedIn = (words) => {
    const open = () => cases.openKey(words, { from: text });
    if (!feedback.isOpen() && !cases.isOpen()) return open();
    menu?.tell('That was an access key', { act: { label: 'Open', run: open } });
  };
  /** Opens the form with the words of a command, unless a page is over the chat or the form holds others: then they go back. */
  const commandedIn = (item, words) => {
    const covered = pageOpen();
    if (words === '' || (!covered && feedback.free())) return feedback.open({ text: words, from: text });
    const field = item === entry ? text : null;
    const written = field === null ? (item.draft ?? '') : field.value;
    // The command stays in front, since behind other words it would be sent to the chat.
    const kept = `/feedback ${words}${written.trim() === '' ? '' : `\n${written}`}`;
    if (field === null) item.draft = kept;
    else {
      field.value = kept;
      field.dispatchEvent(new globalThis.Event('input', { bubbles: true }));
    }
    if (!covered) feedback.open({ from: text });
  };
  const show = (next, { exact = false, quiet = false } = {}) => {
    pages.close({ refocus: false });
    if (next === entry) return Promise.resolve();
    launchJump?.drop();
    jumpingTo = null;
    const fade = !quiet && reduced() && typeof stage.animate === 'function' ? threads.hold() : null;
    leaveConversation({ exact });
    entry = next;
    const made = next.chat === null;
    chat = made ? chatFor(next) : next.chat;
    next.unread = false;
    noteOpen();
    // Everything the last draw remembers belongs to the chat that left.
    drawn = null;
    baseline = true;
    seen = new Set();
    prevRows = [];
    prevCopied = null;
    list.clear();
    pins.clear();
    announced = chat.state.answered;
    restored = next.restored;
    replyKey = undefined;
    hlScrolled = null;
    opener = null;
    unread = false;
    keptStart = null;
    bringBack(next);
    text.value = next.draft;
    mention.set(next.picks ?? [], next.stem);
    const at = threads.isThread(next) ? next.place : undefined;
    // The composer stands at its height before the list is placed above it, so the list comes in by one move.
    trayslot.style.transition = 'none';
    render(chat.state);
    autosize({ instant: true });
    void trayslot.offsetHeight;
    trayslot.style.transition = '';
    syncSend();
    // The draw has placed a thread already, but over the composer of the view before.
    if (!threads.place(chat.state) && at !== 'top') msgs.scrollTop = (at === 'end' ? null : next.scroll) ?? msgs.scrollHeight;
    syncEnd();
    threads.head();
    fadeStamps();
    menu?.draw();
    if (fade !== null) fade();
    else if (!quiet) msgs.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: CURVE });
    if (made || chat.state.phase === 'failed') return chat.load();
    readNewest();
    return Promise.resolve();
  };
  /** An empty chat with its suggestions; the one already open is used again while nothing was said in it. */
  const fresh = () => {
    if (entry.kind === 'chat' && isBlank(entry)) return text.focus({ preventScroll: true });
    const left = store.all().find((item) => item.kind === 'chat' && !item.removed && isBlank(item));
    void show(left ?? store.fresh(new Date().toISOString())).then(() => text.focus({ preventScroll: true }));
  };
  const showThread = (item, { still = false } = {}) => threads.open(item, { from: undefined, at: 'end', still });
  /** The chat a thread leads back to is gone back to; any other one is switched to. */
  const visit = (next, { still = false } = {}) => (threads.isThread(entry) && next === threads.home(entry) ? threads.back({ still }) : show(next, { quiet: still }));
  /** The one button back of a thread. */
  const back = () => {
    if (chat.state.sheet !== null) return chat.closeSheet();
    void threads.back();
    refreshList();
  };
  /** A line above the composer that is told again when it was there already. */
  const notify = (line) => {
    chat.clearNote();
    chat.notify(line);
  };
  const zoomed = () => (globalThis.visualViewport?.scale ?? 1) > 1;
  globalThis.visualViewport?.addEventListener?.('resize', () => root.classList.toggle('zoomed', zoomed()));
  /** A finger at the left edge pulls the menu in, but in a thread, over a sheet, while recording, zoomed in or with text selected. */
  const edgeIsFree = () => !viewer.isOpen() && !pageOpen() && !zoomed() && !threads.isThread(entry) && chat.state.sheet === null && sourcesLayer.stops() === null && !recorder.active() && !selPop.isOpen() && (document.getSelection?.()?.isCollapsed ?? true);
  /** A pull of the menu closes what a tap on its button closes. */
  const closeSmall = () => {
    sourcesLayer.close(false);
    plusMenu.close();
    chat.closePicker();
    chat.closeMenu();
  };
  menu = navigation({ root, store, avatar: AVATAR_SRC, ctx, reduced, current: () => entry, show: visit, showThread, back, home: threads.home, fresh, notify, free: edgeIsFree, closeSmall, opened: (byPerson) => {
      // Also a pull from the edge, which presses nothing.
      if (byPerson) dropWayBack();
      refreshList();
      if (store.hasTasks()) void myTasks.read();
      // The person's row in the menu leads to My profile; a read that failed at the start is asked again.
      if (personOf(webApp) !== null) settings.ahead();
    }, reread: refreshList, listChanged: redrawLines, say, holdPage: () => holdPage?.(), syncBack: () => syncBack?.(), person: personOf(webApp), settings: pages, peopleList, library, taskList, questionList, keepingPlace: reading.across });

  linksInApp = linkChoice({ api: calls, webApp, open: openTarget });
  const sourcesLayer = sourceLayers({
    host: root,
    webApp,
    go: (link, address, leave) => void linksInApp.follow(link, address, leave),
    // A phone would bring its keyboard up.
    focusElse: () => {
      if (globalThis.matchMedia?.('(hover:hover) and (pointer:fine)').matches === true) focusField();
    },
    changed: () => {
      holdPage?.();
      syncBack?.();
    },
  });

  const holdBehind = pageHold({
    sheet: () => leavers.stops() ?? viewer.stops() ?? linkQuestion.stops() ?? sourcesLayer.stops() ?? cardQuestions.stops() ?? fullPages.reduce((stops, page) => stops ?? page.stops?.() ?? null, null) ?? skill.stops() ?? routineForm.stops() ?? (chat.state.sheet === null ? null : [...(layer.querySelector('.sheet')?.querySelectorAll('button, [tabindex="0"]') ?? [])].filter((node) => !node.disabled)),
    menu: () => menu?.stops() ?? null,
    page: pageOpen,
    behindBoth: [root.querySelector('.hdr'), stage, composer],
    // On a wide window the menu's two buttons stand outside the header.
    behindSheet: ['drawer', 'navpop', 'toastw', 'menubtn', 'newchat'].map((id) => document.getElementById(id)),
  });
  holdPage = () => {
    holdBehind();
    // His face does not move behind a page.
    faces.behind(pageOpen());
  };

  linkQuestion.watch(() => {
    holdPage();
    syncBack?.();
  });

  /** A message's More menu closes and gives the focus back to its button. */
  const closeMore = () => {
    const id = String(chat.state.menu);
    const active = document.activeElement;
    const inMenu = active instanceof Element && (active.closest('.moremenu') !== null || active.dataset?.action === 'more');
    chat.closeMenu();
    if (inMenu || document.activeElement === document.body) focusTrigger(id);
  };
  const closeReactions = () => {
    const id = String(chat.state.picker.id);
    const active = document.activeElement;
    const inPicker = active instanceof Element && (active.closest('.rxp') !== null || active.dataset?.action === 'react');
    chat.closePicker();
    if (inPicker || document.activeElement === document.body) focusReact(id);
  };
  // A recording is not left: its own buttons send or discard it.
  const recording = { quiet: true, open: () => recorder.active() };
  const inThread = { open: () => entry.kind === 'thread', close: back };
  /** Whether what the app was started at still stands as it came, with the answer page as its way back. */
  const fromAnswer = () => wayBack !== null && (myTasks.isOpen() || notionPages.isOpen());
  const returnToAnswer = (way = wayBack) => {
    const { page, y, chat: fromChat } = way;
    wayBack = null;
    const { start_param: param, auth_date: at } = webApp?.initDataUnsafe ?? {};
    try {
      // A launch by the answer's own link would otherwise send the chat to the answer once more.
      if (param != null) storage.setItem(STARTED_KEY, `${param}@${at}`);
      storage.setItem(CAME_KEY, JSON.stringify({ page, y }));
    } catch {
      // The page opens at its top.
    }
    // The page's own Back goes through history where it did before.
    if (fromChat) markFromChat(storage, page);
    location.replace(`${page}${location.hash}`);
  };
  /** Anything else done first: Back is the app's own again, and the labels say so. */
  const dropWayBack = () => {
    if (wayBack === null) return;
    wayBack = null;
    for (const label of root.querySelectorAll('.mback span')) if (label.textContent === 'Answer') label.textContent = home();
  };
  root.addEventListener(
    'click',
    (event) => {
      if (event.target.closest('.mback') !== null && fromAnswer()) {
        event.preventDefault();
        event.stopPropagation();
        return returnToAnswer();
      }
      if (event.target.closest('button, a, input, textarea, select, summary, label, [data-action], [role="button"]') !== null) dropWayBack();
    },
    true,
  );
  root.addEventListener('input', dropWayBack, true);
  /** Everything that can be open, the topmost first: Escape and Telegram's Back take one step each. */
  const layers = [
    { open: viewer.isOpen, close: viewer.close },
    { open: linkQuestion.isOpen, close: linkQuestion.close },
    { open: sourcesLayer.isOpen, close: () => sourcesLayer.close() },
    { open: skill.isOpen, close: skill.close },
    { open: routineForm.isOpen, close: routineForm.close },
    { open: cardQuestions.isOpen, close: () => cardQuestions.back() },
    ...leavers.layers,
    { open: mention.isOpen, close: mention.close },
    { open: plusMenu.isOpen, close: () => plusMenu.back() },
    ...(menu === null ? [] : [menu.layers.popover, menu.layers.rename, menu.layers.heldToast]),
    // What an answer page opened leads back there, once nothing lies over it.
    ...fullPages.flatMap((page) => page.layers).map((layer) => (layer.arrival ? { ...layer, close: (byKey) => (fromAnswer() ? returnToAnswer() : layer.close(byKey)) } : layer)),
    { open: () => chat.state.sheet !== null, close: () => chat.closeSheet() },
    { open: () => chat.state.menu !== null, close: closeMore },
    { open: () => chat.state.picker !== null, close: closeReactions },
    {
      quiet: true,
      open: selPop.isOpen,
      close: selPop.take,
    },
    ...(menu === null ? [] : [menu.layers.toast, menu.layers.drawer]),
    recording,
    inThread,
  ];
  // Part of the chat itself; everything else in the list lies over it.
  const ofChat = new Set([menu?.layers.heldToast, menu?.layers.toast, recording, inThread]);
  /**
   * The form comes by itself over the chat and only there: when the conversation on screen asks and nothing lies over
   * it. Asked at every change of what is open and of the conversation. A form that is open has answered the ask.
   */
  const formDue = () => {
    if (!chat.state.formAsked) return;
    if (details.isOpen()) return chat.formOpened();
    // Later, since one thing may close a moment before the next one opens.
    globalThis.queueMicrotask(() => {
      if (chat.state.formAsked && !layers.some((layer) => !ofChat.has(layer) && layer.open())) toDetails();
    });
  };
  syncBack = backSteps({ webApp, layers, changed: formDue });
  // The popover of selected words goes with its selection, which tells nothing else.
  document.addEventListener('selectionchange', formDue);
  menu?.draw();

  // Files arrive from the menu's pickers, a paste or a drop.
  composer.addEventListener('change', (event) => {
    const input = event.target;
    if (!Object.values(pickers).includes(input)) return;
    if (takesFiles()) chat.addFiles([...input.files]);
    input.value = '';
  });
  /** Takes the files a paste or a keyboard puts in; `transfer` is its DataTransfer. */
  const takePasted = (event, transfer) => {
    const files = pastedFiles(transfer);
    // A page has fields of its own; none of them takes a file.
    if (files.length === 0 || pageOpen() || (!threads.isThread(entry) && !takesFiles())) return;
    if (!goesAsFile(transfer.getData?.('text/plain').trim() ?? '', files)) return;
    event.preventDefault();
    if (threads.isThread(entry)) chat.notify(THREAD_FILES_NOTE);
    else chat.addFiles(files, { pasted: true });
  };
  document.addEventListener('paste', (event) => takePasted(event, event.clipboardData));
  // A keyboard may put a picture in without a paste, where the browser hands it over: before the input, or only with it
  // where that one cannot be stopped.
  text.addEventListener('beforeinput', (event) => event.cancelable !== false && takePasted(event, event.dataTransfer));
  text.addEventListener('input', (event) => takePasted(event, event.dataTransfer));
  const carriesFiles = (event) => [...(event.dataTransfer?.types ?? [])].includes('Files');
  // Without these the browser opens a dropped file in place of the chat.
  root.addEventListener('dragover', (event) => {
    if (carriesFiles(event)) event.preventDefault();
  });
  root.addEventListener('drop', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    // A menu that stands beside the chat is no part of where files are dropped.
    if (root.getAttribute('data-side') === 'open' && event.target.closest?.('.pane') == null) return;
    if (threads.isThread(entry)) chat.notify(THREAD_FILES_NOTE);
    else if (takesFiles()) chat.addFiles([...event.dataTransfer.files]);
  });

  /** Changes the field, the tray and the list as one, so what is seen moves once. `change` returns false when nothing changed. */
  const asOne = (change) => {
    motion.begin();
    trayslot.style.transition = 'none';
    try {
      if (!change()) return false;
      autosize({ instant: true });
      syncSend();
      if (stuck) toEnd();
      return true;
    } finally {
      motion.end();
      trayslot.style.transition = '';
    }
  };
  /** A change of the composer that may move the waiting row: the move takes over what the rest gave or took at once. */
  const levelled = (change) => {
    const height = composer.offsetHeight;
    if (!change()) return false;
    autosize({ instant: true });
    waitRow.give(composer.offsetHeight - height);
    return true;
  };
  // A pointer on the x leaves the focus where it is: a field that has it keeps it, and the phone keyboard with it.
  waitSlot.addEventListener('mousedown', (event) => {
    if (event.target.closest?.('[data-action="waiting-remove"]')) event.preventDefault();
  });
  /** The page commands that lead somewhere now: feedback where it is on, what a thread has no place for outside it. */
  const pageNames = () => [
    ...(store.feedback() === true ? ['feedback', 'my_feedback'] : []),
    'memory',
    'settings',
    ...(threads.isThread(entry) ? [] : ['chat', ...(mayPlan === false ? [] : ['routines']), 'reminders']),
    'skills',
  ];
  const openPage = (name) => {
    if (name === 'feedback') return feedback.open({ from: text });
    if (name === 'my_feedback') return cases.open({ from: text });
    if (name === 'memory') return openMemory(text);
    if (name === 'settings') return pages.open(text);
    if (name === 'routines') return routines.open();
    if (name === 'reminders') return reminders.open();
    return fresh();
  };
  const submit = () => {
    if (mention.command()) return;
    // The command opens the form with the words after it, and nothing of it is sent, queued or kept.
    const words = feedbackWords(text.value);
    if (words !== null && store.feedback() !== false) {
      // Words the form cannot take now stay in the field.
      if (words !== '' && !feedback.free()) return feedback.open({ from: text });
      text.value = '';
      text.dispatchEvent(new globalThis.Event('input', { bubbles: true }));
      feedback.open({ text: words, from: text });
      return;
    }
    // Nothing to send of the field's own: only the message that waits can go, and the field stays as it is.
    if (text.value.trim() !== '' && typed().trim() === '' && !hasFiles(chat.state)) {
      if (sendsWaiting(chat.state)) void chat.sendWaiting();
      return;
    }
    mention.settle();
    // The tag left open behind the start of a skill is no part of the message.
    if (mention.bare()) text.value = text.value.replace(/\s*@\s*$/, '');
    // Without words or files the message that waits goes, and the picks stay for the next one.
    const own = text.value.trim() !== '' || hasFiles(chat.state);
    const goes = () => {
      if (!submitFrom(chat, text, mention.picks())) return false;
      if (own) mention.clear();
      return true;
    };
    if (asOne(() => levelled(goes))) text.focus({ preventScroll: true });
  };
  composer.addEventListener('submit', (event) => {
    event.preventDefault();
    submit();
  });
  text.addEventListener('input', () => {
    launchJump?.drop();
    if (text.value.trim() === '') {
      chat.dropPage();
      chat.emptied();
    }
    autosize();
    syncSend();
  });
  text.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && globalThis.matchMedia?.('(hover:hover) and (pointer:fine)').matches === true) {
      event.preventDefault();
      submit();
    }
  });
  // An entry plays once: a node that is moved or styled anew later must not play it again.
  msgs.addEventListener('animationend', (event) => event.target.classList.remove('enter'));
  // WebKit shows a pressed control only on a page that listens for touches.
  document.addEventListener('touchstart', () => {}, { passive: true });
  msgs.addEventListener('scroll', () => {
    const top = msgs.scrollTop;
    // The reader going up ends the reveal. A clamp after a resize also lowers the position, but lands on the end.
    if (top < lastScrollTop - 2 && motion.height() - top - msgs.clientHeight > 2) finishReveal();
    lastScrollTop = top;
    if (jumpingTo !== null && Math.abs(top - jumpingTo) <= 1) jumpingTo = null;
    reading.note();
    fadeStamps();
    threads.head();
    if (chat.state.picker !== null && Math.abs(msgs.scrollTop - pickerTop) > 4) chat.closePicker();
    if (follow !== null) return;
    syncEnd();
    selPop.place();
    if (msgs.scrollTop < 160) void chat.loadOlder();
  });
  // Reader input that scrolls counts on the event itself, before another frame can move the list.
  msgs.addEventListener('wheel', yieldToReader, { passive: true });
  msgs.addEventListener('pointerdown', yieldToReader);
  msgs.addEventListener('touchstart', () => (touching = true), { passive: true });
  for (const type of ['touchend', 'touchcancel']) msgs.addEventListener(type, (event) => (touching = event.touches?.length > 0), { passive: true });
  globalThis.addEventListener?.('resize', reading.rewrapped);
  document.addEventListener('keydown', (event) => {
    // With nothing focused the keys still scroll the list; in the composer or the sheet they belong to that field.
    if (SCROLL_KEYS.has(event.key) && (event.target === document.body || msgs.contains(event.target))) yieldToReader();
  });
  if (typeof globalThis.ResizeObserver === 'function') {
    let box = { thread: false, size: '', width: 0 };
    new globalThis.ResizeObserver(() => {
      msgs.firstElementChild?.style.removeProperty('margin-top');
      // Into a thread and back only the room under the header changes, and the reader's place stays.
      const now = { thread: msgs.classList.contains('inthread'), size: `${msgs.clientWidth}x${msgs.clientHeight}`, width: msgs.clientWidth };
      const switched = now.thread !== box.thread && now.size === box.size;
      // What another width moved is the reading place's to put back; only a change of height follows the end here.
      const widened = box.width !== 0 && now.width !== box.width;
      box = now;
      // A turned phone breaks the text into other lines.
      if (sized.width > 0 && text.clientWidth > 0 && text.clientWidth !== sized.width) autosize({ instant: true });
      if (stuck && !switched && !widened) toEnd();
      syncLatest();
    }).observe(msgs);
  }

  /** Closes the More menu once focus is neither in it nor on its More button. */
  const closeMenuLeftBehind = () => {
    if (chat.state.menu === null) return;
    const active = document.activeElement;
    const onTrigger = active?.dataset?.action === 'more' && active.dataset.id === String(chat.state.menu);
    if (!onTrigger && !(active instanceof Element && active.closest('.moremenu') !== null)) chat.closeMenu();
  };

  /** Closes the picker once focus is neither in it nor on its React button. */
  const closePickerLeftBehind = () => {
    if (chat.state.picker === null) return;
    const active = document.activeElement;
    const onTrigger = active?.dataset?.action === 'react' && active.dataset.id === String(chat.state.picker.id);
    if (!onTrigger && !(active instanceof Element && active.closest('.rxp') !== null)) chat.closePicker();
  };

  /** Takes a message off the page with the threads under it, and offers Undo: the server is asked once that ends. */
  const deleteMessage = (id, keyboard) => {
    // One delete at a time can be undone, so the one before it is final now.
    menu?.settle();
    const owner = chat;
    const row = owner.state.rows.find((item) => String(item.id) === id);
    // The control goes with its message: left focused, the redraw would hand the focus to the field and call up the keyboard.
    if (document.activeElement instanceof globalThis.HTMLElement) document.activeElement.blur();
    const taken = owner.takeOut(id);
    if (row === undefined || taken === null) return restFocus();
    const threaded = owner.state.rows.some((item) => taken.ids.includes(item.id) && threads.of(item) !== undefined);
    const under = store
      .all()
      .filter((item) => item.kind === 'thread' && item !== entry && (taken.ids.includes(item.messageId) || taken.pages.includes(item.pageId)))
      .flatMap((thread) => [thread, ...store.under(thread)])
      .filter((item) => !item.removed);
    const mark = (removed) => {
      for (const item of under) item.removed = removed;
    };
    mark(true);
    const release = keepDelete(lastingStore(), taken.stored, entry.id, webApp?.initDataUnsafe?.user?.id);
    const restore = () => {
      mark(false);
      taken.undo();
    };
    const offer = {
      words: row.role === 'user' ? (threaded ? 'Message and thread deleted' : 'Message deleted') : threaded ? 'Answer and thread deleted' : 'Answer deleted',
      undo: (keyboard) => {
        release();
        restore();
        if (keyboard) focusTrigger(String(row.id));
        say('Restored');
      },
      left: restFocus,
      async commit(keepalive) {
        const done = await taken.commit(keepalive);
        // A closing page shows no line, so what it could not confirm stays kept for the next opening.
        if (done || !leaving) release();
        if (!done) {
          restore();
          notify(DELETE_FAILED);
          return;
        }
        for (const item of under) store.forget(item);
        menu?.draw();
        refreshList();
      },
    };
    if (menu === null) void offer.commit(false);
    else menu.offer(offer, keyboard);
    // With the keyboard the focus is on Undo by now.
    if (document.activeElement === document.body) restFocus();
  };

  /** Offers Undo for a message removed before it was sent; its files are given up once that ends. */
  const offerBack = (remove, keyboard, back) => {
    // Left on the control that goes, the redraw would hand the focus to the field and call up the keyboard.
    if (!keyboard && document.activeElement instanceof globalThis.HTMLElement && document.activeElement !== text) document.activeElement.blur();
    const removed = remove();
    if (removed === null) return;
    menu.offer({
      words: 'Message removed',
      undo: (byKey) => {
        removed.undo();
        if (byKey) (document.querySelector(back) ?? text).focus({ preventScroll: true });
        say('Restored');
      },
      left: restFocus,
      commit: removed.commit,
    }, keyboard);
    if (document.activeElement === document.body) restFocus();
  };

  /** Takes the keyboard into the thread being opened: to its way back, or to the field of one with nothing to read. */
  const followIn = async (opening, keyboard) => {
    if (!keyboard) return opening;
    const way = root.querySelector('.way');
    way?.focus({ preventScroll: true });
    await opening;
    const stayed = document.activeElement === way || document.activeElement === document.body;
    if (stayed && entry.kind === 'thread' && entry.id === null && entry.pageId === undefined) text.focus({ preventScroll: true });
  };

  /** The arrow of a line under an answer. */
  const undoLine = async (key, keyboard) => {
    const told = await chat.undoNote(key);
    if (told !== undefined) {
      if (menu?.tell(told) !== true) notify(told);
      return;
    }
    const done = msgs.querySelector(`.ml.done[data-id="${key}"]`);
    if (done === null) return;
    lineUndone(done, reduced());
    say(done.textContent);
    // The arrow is gone; the keyboard stays at its line.
    if (!keyboard) return;
    done.setAttribute('tabindex', '-1');
    done.focus({ preventScroll: true });
  };

  const act = async (target, keyboard = false) => {
    const { action, id } = target.dataset;
    if (action !== 'reload') launchJump?.drop();
    if (action === 'thread-open') {
      const row = chat.state.rows.find((item) => String(item.id) === id);
      const thread = row === undefined ? undefined : threads.of(row);
      if (thread !== undefined) await followIn(threads.open(thread, { from: entry, at: 'end' }), keyboard);
    } else if (action === 'thread-start') {
      const row = chat.state.rows.find((item) => String(item.id) === id);
      if (row !== undefined) await followIn(threads.openAnswer(row), keyboard);
    } else if (action === 'delete') deleteMessage(id, keyboard);
    else if (action === 'memory-undo') await undoLine(id, keyboard);
    else if (action === 'memory-open') notes.open(target);
    else if (action === 'task-new') {
      plusMenu.close();
      myTasks.create(document.getElementById('add'));
    } else if (action === 'remind-me') {
      plusMenu.close();
      remind();
    }
    else if (action === 'thread-retry') void reloading(target, () => threads.reread(entry), () => msgs.querySelector('[data-action="thread-retry"]')?.focus({ preventScroll: true }));
    else if (action === 'attach') {
      if (plusMenu.isOpen()) plusMenu.close();
      else plusMenu.open();
    } else if (action === 'attach-photo' || action === 'attach-file' || action === 'attach-camera') {
      plusMenu.back();
      pickers[action.slice('attach-'.length)].click();
    } else if (action === 'mic') {
      if (!chat.detailsFirst()) await recorder.start();
    } else if (action === 'voice-cancel') recorder.cancel();
    else if (action === 'voice-send') await recorder.send();
    else if (action === 'voice-play' || action === 'voice-seek') player.toggle(id);
    else if (action === 'fold' || action === 'fold-words') {
      yieldToReader();
      folds.toggle(target);
    }
    else if (action === 'photo-open') openPictures(target);
    else if (action === 'file-remove') chat.removeFile(id);
    else if (action === 'mic-allow') micSwitch.open();
    else if (action === 'file-cancel') chat.cancelFile(id);
    else if (action === 'skill-edit') {
      const own = mention.skillList()?.find((item) => item.title === undefined && item.id === id);
      if (own !== undefined) skill.open({ id: own.id, name: own.name, text: own.text });
    } else if (action === 'save-skill') {
      const row = chat.state.rows.find((item) => String(item.id) === id);
      if (row === undefined) return;
      // As much as the sheet takes, never half of a character.
      const words = cut(typedOf(row), TEXT_MAX);
      void mention.readSkills().then((skills) => skill.open({ name: suggestedName(words, skills ?? []), text: words }));
    }
    else if (action === 'pre-copy') await copyBlock(target);
    else if (action === 'copy') {
      const row = chat.state.rows.find((item) => String(item.id) === id);
      if (row === undefined) return;
      try {
        await navigator.clipboard.writeText(row.markdown);
        chat.markCopied(row.id);
      } catch {
        // The clipboard may be refused inside the webview; the button simply does not confirm.
      }
    } else if (action === 'more') {
      chat.toggleMenu(id);
      // An opened menu takes focus on its first item, as a menu button does; a menu with only a disabled item leaves it on More.
      if (chat.state.menu !== null) menuItems()[0]?.focus({ preventScroll: true });
    }
    else if (action === 'react') {
      selPop.take();
      chat.togglePicker(id);
      const options = pickerOptions();
      (options.find((node) => node.getAttribute('aria-pressed') === 'true') ?? options[0])?.focus({ preventScroll: true });
    } else if (action === 'react-pick') {
      const inPicker = document.activeElement?.closest?.('.rxp') != null;
      void chat.react(id, target.textContent);
      if (inPicker) focusReact(id);
    } else if (action === 'react-more') chat.toggleMoreReactions();
    else if (action === 'react-off') {
      const onMark = document.activeElement === target;
      const row = chat.state.rows.find((item) => String(item.id) === id);
      if (row === undefined) return;
      void chat.react(id, reactionIn(chat.state, row));
      if (onMark) focusReact(id);
    } else if (action === 'reply') {
      chat.startReply(id);
      text.focus();
    } else if (action === 'cancel-reply') {
      chat.cancelReply();
      text.focus();
    } else if (action === 'quote-jump') jumpToQuote(id, target.querySelector('.q-t').textContent);
    else if (action === 'page-quote') openQuoted(target);
    else if (action === 'answer-jump') jumpToAnswer(target.querySelector('.q-t').textContent);
    else if (action === 'quote-sel' || action === 'reply-sel') {
      const picked = selPop.take();
      if (picked === null) return;
      if (picked.at !== undefined) chat.quoteAnswer({ ...(action === 'quote-sel' ? quoting : replying)(''), at: picked.at });
      else if (action === 'quote-sel') chat.startQuote(picked.id, picked.words);
      else chat.startReply(picked.id, picked.words);
      text.focus();
    } else if (action === 'jump') {
      keptStart = null;
      scrollToEnd();
    } else if (action === 'latest') {
      keptStart = null;
      // The button goes away at the end of the list, so a focus on it moves to the newest answer first.
      if (document.activeElement === target) [...msgs.querySelectorAll('.ai[data-id]')].pop()?.focus({ preventScroll: true });
      scrollToEnd();
    }
    else if (action === 'post-open') void chat.openSheet(id);
    else if (action === 'close-sheet') chat.closeSheet();
    else if (action === 'pick') chat.pick(id);
    else if (action === 'post') void chat.post();
    else if (action === 'q-mention') openQuestion(startQuestion(target.dataset.id), target);
    else if (action === 'retry' || action === 'ask-again') {
      void (action === 'retry' ? chat.retry(id) : chat.askAnswerAgain(id));
      // The button is gone with the send.
      if (keyboard && document.activeElement === document.body) focusField();
    }
    else if (action === 'unsent-remove') offerBack(() => chat.removeUnsent(id), keyboard, `[data-action="unsent-remove"][data-id="${id}"]`);
    else if (action === 'waiting-remove') offerBack(() => chat.removeWaiting(), keyboard, '[data-action="waiting-remove"]');
    else if (action === 'waiting-edit') {
      // The words stand in the field at once, in part of the room the row is still giving up.
      asOne(() => levelled(() => {
        chat.editWaiting();
        return true;
      }));
      focusField();
      text.setSelectionRange?.(text.value.length, text.value.length);
    }
    // A list that failed again may be drawn anew: its new button takes the focus the old one had.
    else if (action === 'retry-targets') void reloading(target, () => chat.retryTargets(), () => root.querySelector('[data-action="retry-targets"], .sheet .gr, .sheet .sh-x')?.focus({ preventScroll: true }));
    else if (action === 'reload') {
      const load = () => (entry.main ? loadChat({ again: true }) : chat.load({ again: true }));
      void reloading(target, () => (left.length === 0 ? load() : finishDeletes().then(load)));
    }
    else if (action === 'suggest') void chat.send(SUGGESTIONS[Number(id)] ?? '', null);
  };
  root.addEventListener('click', (event) => {
    const origin = event.target instanceof Element ? event.target : null;
    if (origin === null) return;
    if (reveal?.bubble.contains(origin)) {
      finishReveal();
      syncEnd();
    }
    const anchor = origin.closest('a[href], a[data-url]');
    if (anchor instanceof globalThis.HTMLAnchorElement) {
      event.preventDefault();
      const address = linkOf(event);
      // A link of an answer may lead to a task or a page the app shows itself.
      if (address !== null && anchor.closest('.ai, .ans') !== null) void linksInApp.follow(anchor, address);
      else void openLink(webApp, address);
      return;
    }
    if (origin.closest('.acts, .moremenu, .popmenu') !== null && origin.closest('button') === null) return;
    const target = origin.closest('[data-action]');
    if (plusMenu.isOpen() && origin.closest('.popmenu') === null && target?.dataset.action !== 'attach') plusMenu.close();
    if (chat.state.picker !== null && origin.closest('.rxp') === null && target?.dataset.action !== 'react') chat.closePicker();
    if (chat.state.menu !== null && (target === null || (target.dataset.action !== 'more' && target.closest('.moremenu') === null))) chat.closeMenu();
    if (sourcesLayer.press(event)) return;
    if (target instanceof globalThis.HTMLElement && root.contains(target)) {
      // A click without a count of taps comes from the keyboard.
      void act(target, event.detail === 0);
    }
  });
  document.addEventListener('keydown', (event) => {
    const address = linkOf(event);
    if (address !== null) {
      event.preventDefault();
      void openLink(webApp, address);
      return;
    }
    if (sourcesLayer.press(event)) return;
    if (plusMenu.key(event)) return;
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && ['voice-play', 'voice-seek'].includes(event.target?.dataset?.action)) {
      event.preventDefault();
      player.seek(event.target.dataset.id, event.key === 'ArrowRight' ? 1 : -1);
      return;
    }
    // Tab moves focus after this event, so where it went is read once it has landed.
    if (event.key === 'Tab' && chat.state.menu !== null) window.setTimeout(closeMenuLeftBehind, 0);
    if (event.key === 'Tab' && chat.state.picker !== null) window.setTimeout(closePickerLeftBehind, 0);
    const target = event.target;
    // The picker moves with the arrow keys, Home and End, as a grid of its columns; an arrow on its React button enters it.
    if (chat.state.picker !== null && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key) && target instanceof globalThis.HTMLElement) {
      const options = pickerOptions();
      const at = options.indexOf(target);
      const onTrigger = target.dataset.action === 'react' && target.dataset.id === String(chat.state.picker.id);
      if (options.length > 0 && (at >= 0 || onTrigger)) {
        event.preventDefault();
        const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -PICKER_COLUMNS, ArrowDown: PICKER_COLUMNS };
        let next = 0;
        if (event.key === 'End') next = options.length - 1;
        else if (at >= 0 && event.key !== 'Home') {
          next = at + steps[event.key];
          // Sideways wraps around; up and down stop at the edge of the grid.
          if (Math.abs(steps[event.key]) === 1) next = (next + options.length) % options.length;
          else if (next < 0 || next >= options.length) next = at;
        }
        options[next].focus({ preventScroll: true });
        return;
      }
    }
    // The More menu moves with the arrow keys, Home and End; ArrowDown on an open menu's More button enters it.
    if (chat.state.menu !== null && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) && target instanceof globalThis.HTMLElement) {
      const items = menuItems();
      const at = items.indexOf(target);
      const onTrigger = target.dataset.action === 'more' && target.dataset.id === String(chat.state.menu);
      if (items.length > 0 && (at >= 0 || (onTrigger && event.key !== 'ArrowUp'))) {
        event.preventDefault();
        const next = event.key === 'Home' || (at < 0 && event.key === 'ArrowDown') ? 0 : event.key === 'End' ? items.length - 1 : (at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next].focus({ preventScroll: true });
        return;
      }
    }
    if ((event.key === 'Enter' || event.key === ' ') && target instanceof globalThis.HTMLElement && target.dataset.action !== undefined && target.tagName !== 'BUTTON' && target.tagName !== 'A') {
      event.preventDefault();
      void act(target, true);
    }
  });

  const kept = takeDraft(storage);
  const unsentBefore = keptWaiting(storage).map(({ text: words, reply, pageId, mentions, ...where }) => {
    const item = typeof where.conversation === 'string' ? kindOf(where) : store.main;
    item.kept = { text: words, bar: reply ?? null, pageId: pageId ?? null, mentions: readPicks(mentions) };
    return item;
  });
  writeWaiting();
  for (const { text: words, clientId, sentAs, bar, pageId, mentions, ...where } of unsentKept.read()) {
    const item = typeof where.conversation === 'string' ? kindOf(where) : store.main;
    item.unsent = [...(item.unsent ?? []), { text: words, clientId, sentAs, bar, pageId, mentions: readPicks(mentions) }];
    unsentBefore.push(item);
    // A chat made before this line has opened already and tells of nothing more.
    globalThis.queueMicrotask(() => item.chat !== null && restoreUnsent(item));
  }
  // What a start_param asks for and a question from an answer page go ahead of the place in the address, and that place
  // ahead of the conversation an earlier visit left open.
  const place = followUp === null && webApp?.initDataUnsafe?.start_param == null ? named : null;
  const wasOpen = place === null ? openBefore(storage) : null;
  // Deletes the last visit left waiting are asked before the chat is read, so the messages do not show again.
  // Another account's deletes stay for that account to ask.
  let left = keptDeletes(lastingStore()).filter((item) => item.user === undefined || item.user === webApp?.initDataUnsafe?.user?.id);
  const finishDeletes = async () => {
    for (const item of left) {
      const { status } = await calls.forEntry({ id: item.conversation, main: item.conversation === null }).removeMessage(item.message);
      // No network, or a server too busy or broken to say: the delete stays kept and is asked again.
      if (status === 0 || status === 429 || status >= 500) continue;
      dropDelete(lastingStore(), item);
      left = left.filter((other) => other !== item);
    }
  };
  const loaded = left.length === 0 ? loadChat() : finishDeletes().then(loadChat);
  if (kept !== null) {
    // The draft goes back to the conversation it was typed in; a follow-up from an answer page keeps the main chat.
    if (typeof kept.conversation === 'string' && followUp === null) {
      void show(kindOf(kept));
    } else {
      bringBack(entry);
      text.value = entry.draft;
      mention.set(entry.picks ?? []);
    }
    // The question asked first stands before the message that waited for its answer.
    text.value = [kept.text, text.value].filter((words) => words !== '').join('\n');
    mention.give(readPicks(kept.mentions));
    chat.keep({ reply: kept.reply ?? chat.state.reply, pageId: kept.pageId ?? chat.state.draftPage });
    autosize();
    syncSend();
  } else if (wasOpen !== null && followUp === null) {
    const there = kindOf(wasOpen);
    there.reopened = true;
    void show(there, { quiet: true });
  } else if (unsentBefore.length > 0) {
    // A chat the server had not named could not be noted as the open one, so its words bring the reader back to it.
    const unnamedBefore = unsentBefore.find((item) => item.id === null && item.kind === 'chat' && !item.main);
    if (store.main.kept === undefined && unnamedBefore !== undefined && followUp === null && place === null) void show(unnamedBefore);
    else {
      bringBack(entry);
      text.value = entry.draft;
      mention.set(entry.picks ?? []);
      autosize();
      syncSend();
    }
  }
  if (place !== null) {
    const there = place.conversation === null ? store.main : store.known(place.conversation);
    if (!there.main) there.reopened = true;
    void show(there, { quiet: true });
    // A thread shows its messages once the answer above them is read.
    if (place.message !== null) launchJump = messageJump(place.message, {
      chat,
      drawn: () => msgs.querySelector('.skb') === null,
      jump: (id) => {
        landing = true;
        chat.jumpTo(id);
        landing = false;
      },
    });
  }
  noteOpen();
  // A private chat's button names the task or page in the address, a group's link as the start_param.
  const wanted = tapped ?? webApp?.initDataUnsafe?.start_param;
  const address = startAddress(wanted);
  if (address !== null && firstOfLaunch(wanted, webApp, storage)) {
    const asked = entry;
    // Whatever stands over the chat makes the stage inert, but for the list of sources on a wide window.
    const stays = () => entry === asked && !recorder.active() && !sourcesLayer.isOpen() && !stage.inert;
    launchOpen = () => {
      launchOpen = null;
      // Not within the draw that calls it. Left again, the focus goes to the menu button, which brings up no keyboard.
      globalThis.queueMicrotask(() => void linksInApp.arrive(address, stays, document.getElementById('menubtn') ?? text, () => {
        const way = wayBack;
        return () => way !== null && returnToAnswer(way);
      }));
    };
  }
  // A question or the list opens over the chat the same way; it needs nothing of the chat.
  const question = startQuestion(wanted);
  if (question !== null && firstOfLaunch(wanted, webApp, storage)) {
    launchOpen = () => {
      launchOpen = null;
      globalThis.queueMicrotask(() => openQuestion(question, document.getElementById('menubtn') ?? text));
    };
  }
  if (toForm) feedback.open({ from: text });
  // The button under the card of a leaving in Telegram opens the list of their tasks; once, like the claim's.
  const handing = startHandOver(tapped);
  if (handing !== null) {
    launchOpen = () => {
      launchOpen = null;
      globalThis.queueMicrotask(() => leavers.openTasks(handing, () => document.getElementById('menubtn') ?? text));
    };
  }
  // The button of a claim's message opens the page that adjusts it; the address named it, so it opens once.
  const claim = startPosition(tapped);
  if (claim !== null) {
    launchOpen = () => {
      launchOpen = null;
      globalThis.queueMicrotask(() => {
        if (clear(positions)) positions.openAdjust(claim);
      });
    };
  }
  // A chat brought back by the browser's own history still holds its text, so the kept copy is spent.
  globalThis.addEventListener?.('pageshow', (event) => {
    if (event.persisted !== true) return;
    launchJump?.drop();
    leaving = false;
    takeDraft(storage);
    comeBack();
    // Telegram's Back was hidden for the restored page; a thread on screen asks for it again.
    menu?.draw();
  });

  // The page may have missed news while it was away: each way back catches up at once, and a hidden page asks nothing.
  document.addEventListener('visibilitychange', comeBack);
  // On a page nobody sees, an answer is not walked down.
  document.addEventListener('visibilitychange', passOn);
  webApp?.onEvent?.('deactivated', passOn);
  // A delete still waiting is asked as the page goes: a closing app may get no later chance.
  globalThis.addEventListener?.('pagehide', () => {
    leaving = true;
    menu?.settle(true);
  });
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && menu?.settle(true));
  globalThis.addEventListener?.('online', watch.check);
  globalThis.addEventListener?.('focus', comeBack);
  webApp?.onEvent?.('activated', comeBack);
  for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, watch.touch);

  // The list says which conversations have news, so it is read on the way in and on every way back.
  void loaded.then(() => {
    if (threads.isThread(entry)) redraw();
    refreshList();
    // For the row People and the own picture, so that the menu has them when it opens.
    if (personOf(webApp) !== null) settings.ahead();
  });
  document.addEventListener('visibilitychange', () => !hidden() && refreshList());
  webApp?.onEvent?.('activated', refreshList);
  store.main.chat.freeRoom();
  if (launchedFor(MEMORY_PARAM, webApp, storage)) notes.open(null);
  if (store.feedback() !== false && launchedFor(CASES_PARAM, webApp, storage)) cases.open({ from: null });
}

if (typeof document !== 'undefined' && document.getElementById('root') !== null) boot();
