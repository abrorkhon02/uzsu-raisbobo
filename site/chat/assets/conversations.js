// The conversations of one person as the page knows them: the main chat, their own chats and the threads. Each entry
// keeps what its conversation holds while the page is open (its chat, the typed text, the place in the list), so that
// switching shows it again as it was left. Also the calls of the chat, each bound to its conversation. No DOM here, and
// nothing of it is written to the browser's storage.

import { caller } from './common.js?v=7b3fe16f990a';
import { uploadRequest } from './files.js?v=a281a60b0344';
import { voiceRequest } from './voice.js?v=4a66dd4788a6';

const UNLOAD_LIMIT_MS = 5000;
const CHECK_LIMIT_MS = 20000;
/** An answer or a question card with files waits for Telegram to take them. */
const FILES_LIMIT_MS = 120000;
const WITH_FILES = new Set(['question_answer', 'question_card']);
const TITLE_CUT = 40;
const DAY_MS = 24 * 60 * 60 * 1000;
/** How many of the newest conversations are looked through for a send whose reply was lost. */
const LOOKED_THROUGH = 3;

let serial = 0;

/**
 * A conversation as the page holds it. `id` stays null for the main chat and for a chat the server has not stored yet.
 * One nothing was sent in is unsent; from its first send on (`start`: the client id and what that send names) it is
 * `sending` until the page has the outcome, and may have its id already; then it is stored. `move` alone sets the id.
 */
function entryOf(fields) {
  serial += 1;
  return { key: `c${serial}`, id: null, main: false, kind: 'chat', title: '', at: '', unread: false, removed: false, chat: null, draft: '', scroll: null, restored: null, asked: null, waiting: null, answered: 0, ...fields };
}

/** Whether a call came to nothing for a reason that passes: no connection, or a server too busy or broken. */
const passes = (status) => status === 0 || status === 429 || status >= 500;

const isConversation = (value) => value !== null && typeof value === 'object' && typeof value.id === 'string' && value.id !== '' && (value.kind === 'chat' || value.kind === 'thread') && typeof value.title === 'string';

/** Whether the first send of this entry still waits here for its answer or a retry. */
function sending({ start, chat, removed, restoring }) {
  if (start === undefined || removed || restoring === true) return false;
  const { pending, failed = [] } = chat?.state ?? {};
  return pending?.clientId === start.clientId || failed.some((item) => item.clientId === start.clientId);
}

/**
 * Makes an entry the conversation `id`, or with null one not stored: its first send came to nothing, which leaves no
 * conversation. The start keeps the id it had, since a retry comes back to the same one.
 */
function move(entry, id) {
  if (id === null && entry.start !== undefined) entry.start.id = entry.id ?? entry.start.id;
  entry.id = id;
}

/** Takes what the server says about a conversation onto its entry. */
function learn(entry, told) {
  move(entry, told.id);
  entry.kind = told.kind;
  entry.title = told.title;
  if (typeof told.at === 'string') entry.at = told.at;
  // An answer told without sources, or without marks, has none for this reader now.
  if (told.origin !== undefined) Object.assign(entry, { sources: told.sources, marks: told.marks });
  for (const key of ['parent', 'pageId', 'messageId', 'origin', 'summary', 'messages']) if (told[key] !== undefined) entry[key] = told[key];
}

/** Whether a listed conversation is the one the first send of this entry started. */
const startedAs = ({ id, start }, told) => id === null && start !== undefined && (start.clientId === told.startedBy || start.id === told.id);

/** The first words of a question, cut at a word, which names a chat until the server has named it. */
export function cutTitle(text) {
  const line = text.replace(/\s+/g, ' ').trim();
  if (line.length <= TITLE_CUT) return line;
  const room = line.slice(0, TITLE_CUT + 1);
  const space = room.lastIndexOf(' ');
  return (space > 0 ? room.slice(0, space) : line.slice(0, TITLE_CUT)).trim();
}

/** The first message a chat holds or is sending, undefined while it has none. */
const firstAsked = (chat) => chat?.state.rows.find((row) => row.role === 'user');

/** Whether anything was said in the conversation: only then does a chat the server has not named show in the menu. */
export const isUsed = (entry) => entry.id !== null || entry.chat?.state.rows.length > 0 || entry.chat?.state.waiting != null;

/** The title an entry shows: the server's, else the first words of what was asked, else what was recorded. */
export function titleFor(entry) {
  if (entry.title !== '') return entry.title;
  const asked = firstAsked(entry.chat);
  if (asked === undefined) return 'New chat';
  return cutTitle(asked.markdown) || asked.files?.[0]?.name || 'Voice message';
}

/** When a row was last written to: the time today, the weekday within a week, else the date. */
export function whenLabel(iso, ctx) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const zone = { timeZone: ctx.timeZone };
  const day = new Intl.DateTimeFormat('en-CA', { ...zone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const format = (options) => new Intl.DateTimeFormat(ctx.locale, { ...zone, ...options }).format(date);
  const here = day.format(date);
  const today = day.format(new Date(ctx.now));
  if (here === today) return format({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const days = Math.round((Date.parse(today) - Date.parse(here)) / DAY_MS);
  if (days > 0 && days < 7) return format({ weekday: 'short' });
  return format(here.slice(0, 4) === today.slice(0, 4) ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
}

/** The calls of the chat and of its conversations. `told` hears when a reply gave an entry its id or a new title. */
export function chatCalls(initData, told = () => {}) {
  const call = caller(initData);
  const upload = uploadRequest(initData);
  const voice = voiceRequest(initData);
  /** A call that counts as a network failure once it has taken `ms`. */
  const within = async (ms, path, body) => {
    const limit = new globalThis.AbortController();
    const timer = window.setTimeout(() => limit.abort(), ms);
    const reply = await call(path, body, limit.signal);
    window.clearTimeout(timer);
    return reply;
  };

  /** The calls of one conversation. The main chat names none; a chat not stored yet asks the server for nothing. */
  const forEntry = (entry, seed = () => ({})) => {
    const unborn = () => entry.id === null && !entry.main;
    const own = () => (entry.id === null ? {} : { conversation: entry.id });
    /** A thread not stored yet names what it starts from: the answer and the conversation that one is in. */
    const starts = () =>
      entry.kind !== 'thread'
        ? { new: 'chat' }
        : {
            new: 'thread',
            ...(entry.pageId === undefined ? {} : { pageId: entry.pageId }),
            ...(entry.messageId === undefined ? {} : { messageId: entry.messageId }),
            ...(entry.parent === undefined ? {} : { conversation: entry.parent }),
          };
    /** The answer page a question follows; a stored conversation takes none. */
    const page = (pageId) => (pageId === undefined || entry.id !== null ? {} : { pageId });
    /** Whether this is the send that started the conversation, which it names the same way however often it is repeated. */
    const opens = (clientId) => entry.start?.clientId === clientId;
    const first = (clientId, pageId) => {
      // A start kept from an earlier visit has its id alone.
      if (unborn() && (!opens(clientId) || entry.start.names === undefined)) entry.start = { ...(opens(clientId) ? entry.start : {}), clientId, names: { ...starts(), ...page(pageId) } };
      return opens(clientId) && entry.start.names !== undefined ? entry.start.names : { ...own(), ...page(pageId) };
    };
    /**
     * Takes from a reply where the conversation stands: named, it is stored. While the first send is under way, its own
     * reply without a conversation, and a refused read by id, say that it came to nothing; `unstored` then answers the read.
     */
    const hears = async (request, { opening = false, unstored } = {}) => {
      const reply = await request;
      const conversation = reply.body?.conversation;
      if (isConversation(conversation)) {
        // A rename made while this call ran is the newer title.
        if (!entry.main && (entry.id === null || entry.id === conversation.id)) {
          learn(entry, entry.renamed === true ? { ...conversation, title: entry.title } : conversation);
          told(entry);
        }
      } else if ((opening || (reply.status === 403 && entry.id !== null)) && sending(entry)) {
        move(entry, null);
        if (unstored !== undefined) return unstored();
      }
      return reply;
    };
    const sends = (clientId, pageId, fields) => {
      const names = first(clientId, pageId);
      return hears(call('/api/chat/send', { ...names, ...fields, clientId }), { opening: opens(clientId) });
    };
    const nothing = (body) => Promise.resolve({ status: 200, body });
    /** The conversations already looked through, each as it stood then. */
    const looked = new Set();
    /**
     * A first send whose reply was lost may have started the conversation: the listed one that holds it is this one.
     * Resolves to true when a call that failed in passing left that open, for the next check to look again.
     */
    const adopt = async () => {
      const lost = new Set((entry.chat?.state.failed ?? []).filter((item) => item.lost === true).map((item) => item.sentAs ?? item.clientId));
      if (!unborn() || lost.size === 0) return;
      const { status, body } = await within(CHECK_LIMIT_MS, '/api/chat/conversations', {});
      if (status !== 200 || !Array.isArray(body?.conversations)) return passes(status);
      let open = false;
      // The rows ahead of a place still to come are the newest ones, and a read of those marks nothing as seen.
      const before = { at: new Date(Date.now() + DAY_MS).toISOString(), id: Number.MAX_SAFE_INTEGER };
      for (const item of body.conversations.filter((item) => isConversation(item) && item.kind === entry.kind).slice(0, LOOKED_THROUGH)) {
        const stood = `${item.id} ${item.at}`;
        if (looked.has(stood)) continue;
        const read = await within(CHECK_LIMIT_MS, '/api/chat/history', { conversation: item.id, before });
        if (!unborn()) return;
        if (read.status !== 200 || !Array.isArray(read.body?.rows)) {
          open ||= passes(read.status);
          continue;
        }
        looked.add(stood);
        if (!read.body.rows.some((row) => lost.has(row.clientId))) continue;
        learn(entry, item);
        told(entry);
        return false;
      }
      return open;
    };
    const empty = () => nothing({ rows: [], mark: 'new', answering: false, ...seed() });
    return {
      /** Whether the server is not known to hold this conversation, so that any other send than its first would start one more. */
      unborn,
      history: (before) => (unborn() ? empty() : hears(call('/api/chat/history', { ...own(), ...(before === undefined ? {} : { before }) }), { unstored: empty })),
      news: (from) => (unborn() ? empty() : hears(within(CHECK_LIMIT_MS, '/api/chat/history', { ...own(), from }), { unstored: empty })),
      // A chat still without an id is known to the server by the send that starts it, which `clientId` names.
      changes: async (clientId) => {
        const seeking = await adopt();
        const unstored = () => nothing({ mark: 'new' });
        if (!unborn()) return hears(within(CHECK_LIMIT_MS, '/api/chat/changes', own()), { unstored });
        if (clientId === undefined) return { ...(await unstored()), seeking };
        const { status, body } = await hears(within(CHECK_LIMIT_MS, '/api/chat/changes', { clientId }));
        if (status !== 200 || body === null || typeof body !== 'object') return { status, body, seeking };
        // The reply names the chat once it is stored, which the next check then reads; of this one only the work is taken.
        return { status, body: { unborn: true, work: body.work }, seeking };
      },
      send: (text, clientId, pageId, reply, files, change, mentions) => sends(clientId, pageId, { text, ...(reply === undefined ? {} : { reply }), ...(files === undefined ? {} : { files }), ...(change === undefined ? {} : { change }), ...(mentions === undefined ? {} : { mentions }) }),
      sendVoice: (clientId, pageId, reply, files) => sends(clientId, pageId, { voice: true, ...(reply === undefined ? {} : { reply }), ...(files === undefined ? {} : { files }) }),
      // Uploads wait for an unload, so one that gets no answer ends as a network failure.
      unload: (fileId) => within(UNLOAD_LIMIT_MS, '/api/chat/unload', { ...own(), ...(fileId === undefined ? {} : { fileId }) }),
      upload: (blob, fileId, sendName, onProgress) => upload(blob, fileId, sendName, onProgress, entry.id),
      voice: (blob, clientId, type) => voice(blob, clientId, type, opens(clientId) ? null : entry.id),
      targets: () => call('/api/chat/targets', {}),
      // The press of a card's button, on the cards of the person's own chat.
      confirm: (body) => call('/api/chat/confirm', body),
      leavingAct: (body) => call('/api/chat/leaving_act', body),
      post: (answerId, targetChatId) => call('/api/chat/post', { ...own(), answerId, targetChatId }),
      react: (messageId, emoji) => call('/api/chat/react', { ...own(), messageId, emoji }),
      removeMessage: (message, keepalive) => call('/api/chat/remove', { ...own(), message }, undefined, keepalive),
      noteUndo: (body) => within(CHECK_LIMIT_MS, '/api/chat/noteundo', body),
    };
  };

  return {
    forEntry,
    answer: (pageId) => within(CHECK_LIMIT_MS, `/api/answers/${encodeURIComponent(pageId)}`, {}),
    list: () => within(CHECK_LIMIT_MS, '/api/chat/conversations', {}),
    mentions: (asked) => within(CHECK_LIMIT_MS, '/api/chat/mentions', asked),
    skills: () => within(CHECK_LIMIT_MS, '/api/chat/skills', {}),
    skillSave: ({ id, name, text, schedule }) => within(CHECK_LIMIT_MS, '/api/chat/skill_save', { id, name, text, schedule }),
    skillDelete: (id) => within(CHECK_LIMIT_MS, '/api/chat/skill_delete', { id }),
    /** The words of a recording, which is not sent. */
    voice: (blob, clientId, type) => voice(blob, clientId, type),
    /** One call of the Memory page, such as `notes` or `noteedit`. */
    note: (action, body) => within(CHECK_LIMIT_MS, `/api/chat/${action}`, body),
    /** One call of the Routines or Reminders page. With `keepalive` it also gets out of a page that is closing. */
    routine: (action, body, keepalive) => (keepalive === true ? call(`/api/chat/${action}`, body, undefined, true) : within(WITH_FILES.has(action) ? FILES_LIMIT_MS : CHECK_LIMIT_MS, `/api/chat/${action}`, body)),
    /** One call of the feedback pages; `op` names it. */
    feedback: (op, fields) => within(CHECK_LIMIT_MS, '/api/chat/feedback', { op, ...fields }),
    rename: (id, title) => call('/api/chat/rename', { conversation: id, title }),
    remove: (id) => call('/api/chat/delete', { conversation: id }),
    restore: (id) => call('/api/chat/restore', { conversation: id }),
  };
}

/**
 * The entries of the page: the main chat and, newest first, the chats and threads the server or this visit knows.
 * `dropped` is told each entry that goes because the server no longer has its conversation.
 */
export function conversationStore(calls, dropped = () => {}) {
  const main = entryOf({ main: true });
  let entries = [];
  /** The conversations a read of the list no longer had. */
  const lost = new Set();
  const byId = (id) => entries.find((entry) => entry.id === id);
  let feedback = null;
  let pages = false;
  let tasks = false;
  let questions = false;
  /** How many questions wait for this person's answer; null until the server or the Questions page said. */
  let toAnswer = null;
  /** Counts what the Questions page said, so that a list asked before it does not put the older number back. */
  let heard = 0;

  /** The threads under a conversation, and theirs. */
  const under = (entry) => (entry.id === null ? [] : entries.filter((item) => item.kind === 'thread' && item.parent === entry.id && !item.removed).flatMap((item) => [item, ...under(item)]));

  const listed = (kind, query = '') => {
    const wanted = query.trim().toLowerCase();
    return entries
      .filter((entry) => entry.kind === kind && !entry.removed && isUsed(entry) && titleFor(entry).toLowerCase().includes(wanted))
      .sort((one, two) => (one.at < two.at ? 1 : one.at > two.at ? -1 : 0));
  };

  /** Drops every other entry of the conversation `id`. */
  const sole = (entry, id = entry.id) => {
    entries = entries.filter((item) => item === entry || item.id !== id);
  };

  /** Reads the list. Entries the server no longer has go, unless `keep` says the page still shows or waits on one. */
  const refresh = async (keep = () => false) => {
    const before = new Set(entries.flatMap((entry) => (entry.id === null ? [] : [entry.id])));
    const asked = heard;
    const { status, body } = await calls.list();
    if (status !== 200 || !Array.isArray(body?.conversations)) return false;
    feedback = body.feedback === true;
    // Once said they stand, so a row never goes away under a hand.
    pages ||= body.pages === true;
    tasks ||= body.tasks === true;
    questions ||= body.questions === true;
    if (asked === heard && Number.isInteger(body.toAnswer)) toAnswer = body.toAnswer;
    const listedIds = new Set();
    for (const told of body.conversations.filter(isConversation)) {
      listedIds.add(told.id);
      lost.delete(told.id);
      // The chat whose first question started this one takes its id, before the reply to that question brings it.
      const starter = entries.find((item) => startedAs(item, told));
      let entry = starter ?? byId(told.id);
      if (entry === undefined) {
        entry = entryOf({});
        entries.push(entry);
      }
      if (starter !== undefined) sole(starter, told.id);
      if (entry.removed) continue;
      const { title, at } = entry;
      learn(entry, told);
      if (entry.renamed === true) entry.title = title;
      // A question sent here since the read began is newer than what was read.
      if (at > entry.at) entry.at = at;
      // Nothing is new to its reader where a question of theirs runs here.
      entry.unread = told.unread === true && entry.chat?.state.pending == null && !keep(entry);
    }
    for (const entry of entries) if (before.has(entry.id) && !listedIds.has(entry.id) && sending(entry)) move(entry, null);
    const stays = (entry) => entry.removed || entry.restoring === true || entry.id === null || listedIds.has(entry.id) || !before.has(entry.id) || keep(entry) || entry.chat?.state.pending != null;
    const gone = entries.filter((entry) => !stays(entry));
    entries = entries.filter((entry) => !gone.includes(entry));
    for (const entry of gone) lost.add(entry.id);
    gone.forEach(dropped);
    return true;
  };

  return {
    main,
    refresh,
    /** Whether feedback is on; null until the list has been read once. */
    feedback: () => feedback,
    hasPages: () => pages,
    hasTasks: () => tasks,
    hasQuestions: () => questions,
    toAnswer: () => toAnswer,
    /** The Questions page read its list: so many wait for an answer. */
    heardToAnswer: (count) => {
      heard += 1;
      toAnswer = count;
    },
    listed,
    count: () => listed('chat').length + listed('thread').length,
    find: (id) => byId(id),
    all: () => [main, ...entries],
    isLost: (id) => lost.has(id),
    under,
    unread: (except) => entries.some((entry) => entry !== except && entry.unread && !entry.removed && isUsed(entry)),
    /** A new chat. It joins the menu with its first message, and nowhere else is it kept. */
    fresh(at) {
      const entry = entryOf({ at });
      entries.push(entry);
      return entry;
    },
    /** The entry of a stored conversation the list has not been read for yet. */
    known(id) {
      let entry = byId(id);
      if (entry === undefined) {
        entry = entryOf({ id });
        entries.push(entry);
      }
      return entry;
    },
    forget(entry) {
      entries = entries.filter((item) => item !== entry);
    },
    /** Drops the second entry of a conversation, which a read of the list makes when the reply that named it was lost. */
    sole: (entry) => sole(entry),
    async rename(entry, raw) {
      const title = raw.replace(/\s+/g, ' ').trim().slice(0, 60);
      if (entry.id === null || title === '' || title === entry.title) return true;
      const old = entry.title;
      entry.title = title;
      entry.renamed = true;
      const { status, body } = await calls.rename(entry.id, title);
      if (status !== 200) {
        entry.title = old;
        entry.renamed = false;
        return false;
      }
      if (typeof body?.title === 'string') entry.title = body.title;
      return true;
    },
    /**
     * Takes a conversation and its threads out of the menu at once and asks the server to delete them. `done` resolves
     * to false when it did not, and they are then back. `undo` brings back all of it, resolving likewise: whatever a
     * lost reply left open, the list says whether the conversation stands.
     */
    remove(entry) {
      const taken = [entry, ...under(entry)];
      const mark = (removed) => {
        for (const item of taken) item.removed = removed;
      };
      mark(true);
      /** Whether the delete may have happened although the server did not say so. */
      let unsure = false;
      // A chat the server never named has nothing to delete there.
      const done =
        entry.id === null
          ? Promise.resolve(true)
          : calls.remove(entry.id).then(({ status }) => {
              unsure = status === 0 || status >= 500;
              if (status !== 200) mark(false);
              return status === 200;
            });
      return {
        taken,
        done,
        async undo() {
          // Back in the menu at once; the server still refuses them until it has restored them.
          const restoring = (on) => {
            for (const item of taken) item.restoring = on;
          };
          restoring(true);
          mark(false);
          const deleted = await done;
          const back = async () => {
            if (entry.id === null || (!deleted && !unsure)) return true;
            if ((await calls.restore(entry.id)).status === 200) return true;
            const { status, body } = await calls.list();
            if (status !== 200 || !Array.isArray(body?.conversations)) return !deleted;
            return body.conversations.some((item) => item.id === entry.id);
          };
          let kept = await back();
          // Deleted while its first question ran, a chat holds nothing to restore: the question here becomes that of a new one.
          if (!kept && (await entry.chat?.renew(entry.start?.clientId)) === true) {
            delete entry.start;
            move(entry, null);
            kept = true;
          }
          restoring(false);
          if (!kept) mark(true);
          return kept;
        },
      };
    },
  };
}
