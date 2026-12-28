import { randomBytes } from 'node:crypto';
import type { Api } from 'grammy';
import type { AnswerTurnDeps } from '../bot/answerTurn';
import { questionUpload, type FileFetcher } from '../bot/attachments';
import { questionCopy, questionLeftOut } from '../copy';
import { logError } from '../logger';
import { imageTypeOf } from '../model/files';
import type { People } from '../people';
import { checkAsked } from '../questions/checks';
import { questionRole } from '../questions/roles';
import { dailyQuestions, MAX_ANSWER_CHARS, MAX_QUESTION_FILE_BYTES, MAX_QUESTION_FILES, MAX_QUESTION_PEOPLE, mayAsk, takesAnother } from '../questions/rules';
import type { QuestionSender } from '../questions/sender';
import { fileKey, sendToOwnChat } from '../questions/telegram';
import type { QuestionFile, QuestionPerson, QuestionView, TurnQuestionFile } from '../questions/types';
import type { ActionService } from '../services/actions';
import type { ChatOutcome } from './chat';
import type { HeldFiles, WaitingFiles } from './files';
import { admitted, isId } from './noteCalls';

/** What the calls of the questions need beside the turn's deps. */
export interface QuestionDesk {
  sender: Pick<QuestionSender, 'withdraw' | 'nameOf'>;
  /** Sends what waits and tells an asker an end, soon and not within the call. */
  changed: () => void;
  api: Pick<Api, 'sendDocument' | 'getFile' | 'sendChatAction'>;
  fetchFile: FileFetcher;
  people: Pick<People, 'all'>;
  cards: Pick<ActionService, 'waitingQuestion' | 'rewriteQuestion'>;
}

export type QuestionAction =
  | 'questions'
  | 'question'
  | 'question_answer'
  | 'question_close'
  | 'question_again'
  | 'question_withdraw'
  | 'question_people'
  | 'question_card'
  | 'question_file'
  | 'question_link';

export const QUESTION_ACTIONS: readonly QuestionAction[] = ['questions', 'question', 'question_answer', 'question_close', 'question_again', 'question_withdraw', 'question_people', 'question_card', 'question_file', 'question_link'];
export const isQuestionAction = (action: string): action is QuestionAction => (QUESTION_ACTIONS as readonly string[]).includes(action);

/** A file read back from Telegram, with the headers it goes out under. */
export interface Download {
  bytes: Uint8Array;
  type: string;
  disposition: string;
}

/** How long the address that opens a file outside the app works, once. */
export const FILE_LINK_MS = 60_000;
/** The newest of an asker's questions the list holds. */
const LISTED = 100;
/** Names a list to choose from holds at most. */
const LISTED_PEOPLE = 500;
const CHECKED_AT_ONCE = 8;
const REFUSED: ChatOutcome = { kind: 'refused' };
const BAD: ChatOutcome = { kind: 'bad_request' };
const ok = (body: unknown, count?: number): ChatOutcome => ({ kind: 'ok', body, ...(count === undefined ? {} : { count }) });

export interface QuestionCallDeps {
  answer: Pick<AnswerTurnDeps, 'store' | 'access' | 'logger' | 'clock' | 'questionDesk'>;
  waiting: WaitingFiles;
  now: () => Date;
  /** Counts one change by this person; false over the limit. */
  mayChange: (userId: number) => boolean;
  /** Counts one file read from Telegram for this person; false over the limit. */
  mayRead: (userId: number) => boolean;
}

export interface QuestionCalls {
  calls: Record<QuestionAction, (userId: number, body: Record<string, unknown>) => Promise<ChatOutcome>>;
  /** The file behind a one-time address. */
  openLink: (key: string) => Promise<ChatOutcome>;
}

const shownFile = ({ fileId, name, kind, size }: QuestionFile): Record<string, unknown> => ({ key: fileKey(fileId), name, kind, size });

/** Every file the reader of this view may read: the question's, and those of the answers the view holds. */
const readable = (view: QuestionView): QuestionFile[] => [...view.files, ...view.people.flatMap((row) => row.answerFiles)];

/** A list of at most `most` different texts; null for anything else. */
function texts(value: unknown, most: number): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > most || !value.every((one) => typeof one === 'string' && one.length > 0 && one.length <= 64)) return null;
  return new Set(value).size === value.length ? (value as string[]) : null;
}

/** `attachment` or `inline` with the name in both forms, so that no name can add to the header. */
function disposition(how: 'inline' | 'attachment', name: string): string {
  const plain = name.replace(/[^A-Za-z0-9 ._-]/g, '_').slice(-120) || 'File';
  const full = encodeURIComponent(name.slice(-200).toWellFormed()).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${how}; filename="${plain}"; filename*=UTF-8''${full}`;
}

/** What the bytes are decides how a file is shown, never its name: pictures and a PDF in place, all else saved. */
function asDownload(bytes: Uint8Array, name: string): Download {
  const image = imageTypeOf(bytes);
  const pdf = Buffer.from(bytes.subarray(0, 5)).toString('latin1') === '%PDF-';
  const type = image ?? (pdf ? 'application/pdf' : 'application/octet-stream');
  return { bytes, type, disposition: disposition(image !== null || pdf ? 'inline' : 'attachment', name) };
}

/**
 * The calls of the Questions pages and of a question card. Each asks for the person's access again, and answers a
 * question, a file or a card that is not theirs like one that does not exist, with the one refusal.
 */
export function questionCalls({ answer, waiting, now, mayChange, mayRead }: QuestionCallDeps): QuestionCalls {
  const { access, store, logger } = answer;
  /** The one-time addresses of files, by their key: in memory only, and a key is in no log. */
  const links = new Map<string, { userId: number; questionId: string; file: string; until: number }>();

  type Work = (userId: number, body: Record<string, unknown>, desk: QuestionDesk) => Promise<ChatOutcome>;
  const reading = (work: Work) => (userId: number, body: Record<string, unknown>): Promise<ChatOutcome> => {
    const desk = answer.questionDesk;
    return desk === undefined ? Promise.resolve(REFUSED) : admitted(access, userId, () => work(userId, body, desk));
  };
  const changing = (work: Work) => reading((userId, body, desk) => (mayChange(userId) ? work(userId, body, desk) : Promise.resolve({ kind: 'limited' })));

  const viewFor = async (userId: number, id: unknown): Promise<QuestionView | null> => (isId(id) ? store.questions.read(id, userId) : null);
  /** The question only for the one who asked it. */
  const ownView = async (userId: number, id: unknown): Promise<QuestionView | null> => {
    const view = await viewFor(userId, id);
    return view?.askerId === userId ? view : null;
  };

  /** Sends uploaded files to the person's own chat, one after the other; the name of the first Telegram refused. */
  const stored = async (desk: QuestionDesk, userId: number, held: HeldFiles, caption: string): Promise<{ files: QuestionFile[] } | { refused: string }> => {
    const files: QuestionFile[] = [];
    for (const upload of held.files) {
      const [file] = questionUpload(upload) as Extract<TurnQuestionFile, { bytes: Uint8Array }>[];
      const sent = file === undefined ? null : await sendToOwnChat(desk.api, logger, userId, file, caption);
      if (sent === null) return { refused: file?.name ?? upload.name };
      files.push(sent);
    }
    return { files };
  };

  const list: Work = async (userId, _body, desk) => {
    const [open, mine] = await Promise.all([store.questions.listOpenFor(userId), store.questions.listAsked(userId)]);
    const waitingForMe = await Promise.all(
      open.map(async (view) => ({ id: view.id, from: await desk.sender.nameOf(view.askerId), question: view.text, answered: view.people[0]?.answeredAt != null })),
    );
    return ok(
      {
        waiting: [...waitingForMe.filter((row) => !row.answered), ...waitingForMe.filter((row) => row.answered)],
        mine: mine.slice(0, LISTED).map((view) => ({
          id: view.id,
          question: view.text,
          answered: view.people.filter((row) => row.answeredAt !== null).length,
          total: view.people.length,
          closed: view.closedAt !== null,
        })),
      },
      waitingForMe.length + Math.min(mine.length, LISTED),
    );
  };

  const stateOf = (row: QuestionPerson): 'answered' | 'no_answer' | 'sending' | 'not_reached' =>
    row.answeredAt !== null ? 'answered' : row.state === 'sent' ? 'no_answer' : row.state === 'not_reached' ? 'not_reached' : 'sending';

  const one: Work = async (userId, { question }, desk) => {
    const view = await viewFor(userId, question);
    if (view === null) return REFUSED;
    const head = { id: view.id, question: view.text, closed: view.closedAt !== null, files: view.files.map(shownFile) };
    if (view.askerId !== userId) {
      const own = view.people[0];
      return ok({
        ...head,
        mine: false,
        from: await desk.sender.nameOf(view.askerId),
        answer: own === undefined || own.answeredAt === null ? null : { text: own.answer ?? '', files: own.answerFiles.map(shownFile) },
      });
    }
    const order = ['answered', 'no_answer', 'sending', 'not_reached'];
    const rows = [...view.people].sort((a, b) => order.indexOf(stateOf(a)) - order.indexOf(stateOf(b)) || (a.answeredAt?.getTime() ?? 0) - (b.answeredAt?.getTime() ?? 0) || a.userId - b.userId);
    return ok({
      ...head,
      mine: true,
      // Whether "Send again" is offered.
      again: takesAnother(view, answer.clock()) && view.people.some((row) => row.state === 'not_reached'),
      people: await Promise.all(
        rows.map(async (row) => ({ id: row.userId, name: await desk.sender.nameOf(row.userId), state: stateOf(row), answer: row.answer ?? '', files: row.answerFiles.map(shownFile) })),
      ),
    });
  };

  const give: Work = async (userId, body, desk) => {
    const text = typeof body.text === 'string' ? body.text.trim() : null;
    const ids = texts(body.files, MAX_QUESTION_FILES);
    if (text === null || text.length > MAX_ANSWER_CHARS || ids === null || (text === '' && ids.length === 0)) return BAD;
    const view = await viewFor(userId, body.question);
    if (view === null || view.askerId === userId) return REFUSED;
    if (view.closedAt !== null) return ok({ state: 'closed' });
    const held = waiting.hold(userId, null, ids);
    if (held === null) return { kind: 'files_gone' };
    let saved = false;
    try {
      const sent = await stored(desk, userId, held, questionCopy.answerFileCaption);
      if ('refused' in sent) return ok({ state: 'refused_file', name: sent.refused });
      const result = await store.questions.saveAnswer(view.id, userId, { text, files: sent.files }, answer.clock());
      if (result.outcome === 'not_asked') return REFUSED;
      if (result.outcome === 'closed') return ok({ state: 'closed' });
      saved = true;
      if (result.outcome === 'saved' && result.complete) desk.changed();
      logger.info({ event: 'question_answered', id: view.id }, 'question answered');
      return ok({ state: 'saved' });
    } finally {
      held.release(saved);
    }
  };

  const close: Work = async (userId, { question }, desk) => {
    const view = await ownView(userId, question);
    if (view === null) return REFUSED;
    if (await store.questions.close(view.id, { why: 'asker', askerId: userId }, answer.clock())) {
      desk.changed();
      logger.info({ event: 'question_closed', id: view.id, code: 'asker' }, 'question closed');
    }
    return ok({ state: 'closed' });
  };

  const again: Work = async (userId, { question, person }, desk) => {
    if (person !== undefined && !Number.isSafeInteger(person)) return BAD;
    const view = await ownView(userId, question);
    if (view === null) return REFUSED;
    const at = answer.clock();
    if (!takesAnother(view, at)) return ok({ state: 'closed' });
    let count = 0;
    for (const row of view.people) {
      if (row.state !== 'not_reached' || (person !== undefined && row.userId !== person)) continue;
      if (await store.questions.retrySend(view.id, userId, row.userId, at)) count += 1;
    }
    if (count > 0) desk.changed();
    return ok({ state: 'sending' }, count);
  };

  const withdraw: Work = async (userId, { question }, desk) =>
    isId(question) && (await desk.sender.withdraw(question, userId)) ? ok({ state: 'withdrawn' }) : REFUSED;

  /** Everybody Rais knows who could be an exec or an officer: the register's execs and the people of the exec groups. */
  const candidates = async (desk: QuestionDesk): Promise<number[]> => {
    const { register } = access;
    const ids = new Set<number>([...register.exec, ...(register.leaders ?? []).map((leader) => leader.telegramId), ...(register.owner === undefined ? [] : [register.owner]), ...desk.people.all.map((person) => person.telegramId)]);
    for (const group of register.groups) {
      if (group.kind !== 'exec') continue;
      for (const row of await store.listGroupMemberships(group.chatId)) if (row.status === 'member') ids.add(row.telegramId);
    }
    return [...ids];
  };

  const people: Work = async (userId, _body, desk) => {
    const asker = await questionRole(access, userId);
    if (asker === null) return { kind: 'busy' };
    if (dailyQuestions(asker.rank) === 0) return REFUSED;
    const named: { id: number; name: string }[] = [];
    const check = async (id: number): Promise<void> => {
      // A name to choose is checked again when it is chosen, so the minute's remembered answer serves here.
      const role = id === userId ? null : await questionRole(access, id, { fresh: false });
      if (role === null || !mayAsk(asker, role)) return;
      const name = await desk.sender.nameOf(id);
      if (name !== questionCopy.someone) named.push({ id, name });
    };
    const ids = await candidates(desk);
    // A few at once: one Telegram call a group each, within the time the request may take.
    for (let at = 0; at < ids.length; at += CHECKED_AT_ONCE) await Promise.all(ids.slice(at, at + CHECKED_AT_ONCE).map(check));
    named.sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
    return ok({ people: named.slice(0, LISTED_PEOPLE), most: MAX_QUESTION_PEOPLE }, named.length);
  };

  /** Changes who a waiting card asks or what files it takes along, with everything asked again as for a new card. */
  const change: Work = async (userId, body, desk) => {
    const chosen = body.people;
    if (!Array.isArray(chosen) || chosen.length === 0 || chosen.length > MAX_QUESTION_PEOPLE || !chosen.every((id) => Number.isSafeInteger(id) && id > 0) || new Set(chosen).size !== chosen.length) return BAD;
    const kept = texts(body.files, MAX_QUESTION_FILES);
    const uploads = texts(body.uploads, MAX_QUESTION_FILES);
    if (kept === null || uploads === null || kept.length + uploads.length > MAX_QUESTION_FILES || !isId(body.card)) return BAD;
    const card = await desk.cards.waitingQuestion(userId, body.card);
    if (card === null) return ok({ state: 'gone' });
    const { payload } = card;
    const asker = await questionRole(access, userId);
    if (asker === null) return { kind: 'busy' };
    if (dailyQuestions(asker.rank) === 0) return REFUSED;

    const wanted: { userId: number; name: string }[] = [];
    for (const id of chosen as number[]) wanted.push({ userId: id, name: payload.people.find((person) => person.userId === id)?.name ?? (await desk.sender.nameOf(id)) });
    const checked = await checkAsked({ store, api: desk.api, role: (id) => questionRole(access, id) }, asker, wanted);
    if (checked === null) return { kind: 'busy' };
    const { asked, refused } = checked;
    if (refused[0] !== undefined) return ok({ state: 'line', line: questionLeftOut(refused[0]) });

    const files = kept.map((key) => payload.files.find((file) => fileKey(file.fileId) === key));
    if (!files.every((file): file is QuestionFile => file !== undefined)) return ok({ state: 'gone' });
    const held = waiting.hold(userId, null, uploads);
    if (held === null) return { kind: 'files_gone' };
    let written = false;
    try {
      const sent = await stored(desk, userId, held, questionCopy.fileCaption);
      if ('refused' in sent) return ok({ state: 'line', line: questionLeftOut({ why: 'file_refused', name: sent.refused }) });
      // A person who is on the card again is no longer left out.
      const leftOut = (payload.leftOut ?? []).filter((one) => !('userId' in one) || !asked.some(({ userId }) => userId === one.userId));
      const { leftOut: _before, ...rest } = payload;
      written = await desk.cards.rewriteQuestion(userId, body.card, { ...rest, people: asked, files: [...files, ...sent.files], ...(leftOut.length === 0 ? {} : { leftOut }) });
      return ok({ state: written ? 'changed' : 'gone' });
    } finally {
      held.release(written);
    }
  };

  /** The file of this key, when the person may read it now. */
  const fileOf = async (userId: number, questionId: unknown, key: unknown): Promise<QuestionFile | null> => {
    const view = await viewFor(userId, questionId);
    return (view === null ? undefined : readable(view).find((file) => fileKey(file.fileId) === key)) ?? null;
  };

  const download = async (desk: QuestionDesk, file: QuestionFile): Promise<ChatOutcome> => {
    try {
      const { file_path: path } = await desk.api.getFile(file.fileId);
      if (path === undefined) return { kind: 'busy' };
      return { kind: 'download', download: asDownload(await desk.fetchFile(path, MAX_QUESTION_FILE_BYTES), file.name) };
    } catch (error) {
      logError(logger, error, 'question_file_read_failed');
      return { kind: 'busy' };
    }
  };

  const read: Work = async (userId, { question, file }, desk) => {
    const found = await fileOf(userId, question, file);
    if (found === null) return REFUSED;
    return mayRead(userId) ? download(desk, found) : { kind: 'limited' };
  };

  const link: Work = async (userId, { question, file }) => {
    const found = await fileOf(userId, question, file);
    if (found === null) return REFUSED;
    if (!mayRead(userId)) return { kind: 'limited' };
    const at = now().getTime();
    for (const [key, each] of links) if (each.until <= at) links.delete(key);
    const key = randomBytes(32).toString('base64url');
    links.set(key, { userId, questionId: question as string, file: file as string, until: at + FILE_LINK_MS });
    return ok({ path: `/app/file/${key}` });
  };

  const openLink = async (key: string): Promise<ChatOutcome> => {
    const found = links.get(key);
    // Gone with the first request, whatever becomes of it.
    links.delete(key);
    const desk = answer.questionDesk;
    if (found === undefined || found.until <= now().getTime() || desk === undefined) return REFUSED;
    return admitted(access, found.userId, async () => {
      const file = await fileOf(found.userId, found.questionId, found.file);
      return file === null ? REFUSED : download(desk, file);
    });
  };

  return {
    calls: {
      questions: reading(list),
      question: reading(one),
      question_answer: changing(give),
      question_close: changing(close),
      question_again: changing(again),
      question_withdraw: changing(withdraw),
      question_people: changing(people),
      question_card: changing(change),
      question_file: reading(read),
      question_link: reading(link),
    },
    openLink,
  };
}
