import { rankReaches, type Access, type Tier } from '../access';
import { wordsOfStored } from '../conversationTitle';
import { recapCopy } from '../copy';
import { toPlainText } from '../format/html';
import { filterLinks, readableEmails, type LinkPolicy } from '../format/links';
import { rowOrigins, type ChatMemory } from '../memory/chatMemory';
import { SENTENCE_END, type ContextBrief } from '../memory/contextBrief';
import { drawnFromChats, newDecision, originsJudge, type OriginsJudge } from '../pages/pageAccess';
import type { ChatContextRow } from '../store/types';
import { isSummaryLine } from '../summaries/summaryPage';
import { escapeHtml, singleLine, truncate } from '../text';
import type { Exchange, PrismaRecapStore, Sitting } from './recapStore';

export const MAX_CHATS = 3;
/** The most characters of questions and answers one recap is written from; the newest count. */
export const MATERIAL_CHARS = 20_000;
/** The most characters of one question or one answer among them. */
const SIDE_CHARS = 2000;
/** The longest question that stands for an answer. */
const ASKED_CHARS = 120;
/** The longest summary of one chat, well above what the model is asked for, so that none ends in the middle. */
const LINE_CHARS = 500;

export interface RecapTextDeps {
  store: Pick<PrismaRecapStore, 'exchanges'>;
  access: Access;
  memory: Pick<ChatMemory, 'dmForSummary' | 'readsOn'>;
  brief: Pick<ContextBrief, 'recap'>;
  /** The link rule of a private text nobody asked for. */
  links: () => LinkPolicy;
}

type Reader = Exclude<Tier['kind'], 'none'>;

interface Words {
  at: number;
  question: string;
  /** Null for a question an action card answered: nothing of a card is told. */
  answer: string | null;
}

/** One chat of a sitting. `words` is empty when it may be named by its title only. */
interface Chat {
  title: string;
  words: Words[];
  /** When its last answer came. */
  usedAt: number;
  /** The rows its title and words come from. */
  rowIds: number[];
}

interface Told {
  reader: Reader;
  chats: Chat[];
}

/** The words of a recap as Telegram HTML and the rows of chat_messages they tell. */
export interface RecapWords {
  html: string;
  rowIds: number[];
}

/**
 * The words of a recap; null when there is nothing to say, and then none is sent. What the person may
 * read is asked anew after a model call, so what was deleted or closed meanwhile is in no recap.
 */
export async function recapText(deps: RecapTextDeps, sitting: Sitting): Promise<RecapWords | null> {
  const told = await read(deps, sitting);
  if (told === null) return null;
  const chats = namedOf(told.chats);
  const answered = chats.filter(hasAnswer);
  if (answered.length === 0) return compose(deps, told, shortQuestion);

  const lines = linesOf(await deps.brief.recap(material(answered), { pool: told.reader === 'exec' ? 'exec' : 'member', userId: sitting.userId }), answered.length);
  const now = await read(deps, sitting);
  if (now === null) return null;
  if (lines === null || JSON.stringify(now.chats) !== JSON.stringify(told.chats)) return compose(deps, now, shortQuestion);
  let next = 0;
  return compose(deps, now, (chat, titled) => (hasAnswer(chat) ? lines[next++]! : shortQuestion(chat, titled)));
}

/** The chats a recap names, those used last, in the order they come in. */
function namedOf(chats: readonly Chat[]): Chat[] {
  // Of two used at the same time the later one counts as used last.
  const last = new Set([...chats].reverse().sort((a, b) => b.usedAt - a.usedAt).slice(0, MAX_CHATS));
  return chats.filter((chat) => last.has(chat));
}

/** Whether there is an answer to tell; a chat of nothing but action cards is told by its newest question. */
const hasAnswer = ({ words }: Chat): boolean => words.some(({ answer }) => answer !== null);

/** What of the sitting its person may be told now, judged on one decision; null when that is nothing. */
async function read({ store, access, memory }: RecapTextDeps, sitting: Sitting): Promise<Told | null> {
  const { userId } = sitting;
  const { kind: reader } = await access.tier(userId, { fresh: true });
  if (reader === 'none') return null;
  const exchanges = await store.exchanges(sitting);
  const judge = originsJudge(() => newDecision({ access, memory }), userId);
  const byChat = new Map<string | null, Exchange[]>();
  for (const exchange of exchanges) {
    const id = exchange.conversation?.id ?? null;
    byChat.set(id, [...(byChat.get(id) ?? []), exchange]);
  }
  const chats: Chat[] = [];
  for (const [id, asked] of byChat) {
    const rows = new Map((await memory.dmForSummary(userId, id, reader, asked[0]!.askedAt)).map((row) => [row.messageId, row]));
    const open = (await Promise.all(asked.map(async (exchange) => ({ exchange, words: await wordsOf(exchange, rows, reader, judge) })))).filter(({ words }) => words !== 'closed');
    if (open.length === 0) continue;
    const { title, titleFrom } = asked[0]!.conversation ?? { title: recapCopy.mainChat, titleFrom: null };
    const rowIds = open.flatMap(({ exchange }) => [exchange.questionId, ...exchange.answerIds, ...exchange.cards.map(({ messageId }) => messageId)]);
    chats.push({ title, words: open.flatMap(({ words }) => (typeof words === 'string' ? [] : [words])), usedAt: Math.max(...open.map(({ exchange }) => exchange.answeredAt.getTime())), rowIds: [...new Set([...(titleFrom === null ? [] : [titleFrom]), ...rowIds])] });
  }
  return chats.length === 0 ? null : { reader, chats };
}

/**
 * What a recap may use of one question and its answer. `closed`: the answer is gone, above the reader's rank or not proven
 * open to them. `title_only`: it is a chat summary, drawn from one, or bound to a group; the question goes with it, since
 * its words may tell what the answer was about. An action card is judged like an answer, and its question alone is told.
 */
async function wordsOf({ questionId, answerIds, cards, askedAt }: Exchange, rows: ReadonlyMap<number, ChatContextRow>, reader: Reader, judge: OriginsJudge): Promise<Words | 'closed' | 'title_only'> {
  const question = rows.get(questionId);
  const answers = answerIds.flatMap((id) => rows.get(id) ?? []);
  if (question === undefined || answers.length < answerIds.length || cards.some(({ rank }) => !rankReaches(reader, rank))) return 'closed';
  const verdicts = await Promise.all([...answers.map(rowOrigins), ...cards].map(judge));
  if (verdicts.some((verdict) => verdict !== 'open')) return 'closed';
  if (answers.some((row) => row.groupBound === true || drawnFromChats(row) || isSummaryLine(row.text)) || cards.some(drawnFromChats)) return 'title_only';
  const answer = cards.length > 0 ? null : answers.map(({ text }) => text).join('\n\n');
  const asked = wordsOfStored(question.text);
  return {
    at: askedAt.getTime(),
    question: truncate(asked, SIDE_CHARS),
    answer: answer === null ? null : truncate(answer, SIDE_CHARS),
  };
}

/** The questions and answers of these chats as JSON, in which no text can pass for another chat or another speaker. */
function material(chats: readonly Chat[]): string {
  let size = 0;
  const kept = new Set<Words>();
  const newest = chats.flatMap(({ words }) => words.at(-1)!);
  // The newest exchange of each chat always goes in: every chat gets a line.
  for (const words of [...newest, ...chats.flatMap(({ words }) => words).sort((a, b) => b.at - a.at)]) {
    if (kept.has(words)) continue;
    size += words.question.length + (words.answer?.length ?? 0);
    if (size > MATERIAL_CHARS) break;
    kept.add(words);
  }
  return JSON.stringify(chats.map(({ words }, index) => ({ chat: index + 1, exchanges: words.filter((each) => kept.has(each)).map(({ question, answer }) => (answer === null ? { question } : { question, answer })) })));
}

/** The lines the model wrote, one for each of `count` chats; null for anything but exactly those in their order. */
function linesOf(written: string | null, count: number): string[] | null {
  const lines = (written ?? '').split('\n').filter((line) => line.trim() !== '');
  if (lines.length !== count) return null;
  const words = lines.map((line, index) => {
    const [, number, recap = ''] = /^\s*(\d+): (.+)$/.exec(line) ?? [];
    return Number(number) === index + 1 ? shownLine(recap) : '';
  });
  return words.includes('') ? null : words;
}

const shownLine = (markdown: string): string => wholeSentences(singleLine(toPlainText(readableEmails(markdown))).replace(/\s*\u2014\s*/g, ', '));

/** A text over the limit ends with its last whole sentence within it, or without one with its last whole word. */
function wholeSentences(text: string): string {
  if (text.length <= LINE_CHARS) return text;
  const end = [...text.matchAll(SENTENCE_END)].map(({ index, 0: words }) => index + words.length).filter((at) => at <= LINE_CHARS).at(-1);
  return end === undefined ? wholeWords(text, LINE_CHARS) : text.slice(0, end);
}

/** A text over `max` characters ends with its last whole word within them. */
function wholeWords(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return space > 0 ? `${cut.slice(0, space).trimEnd()}…` : truncate(text, max);
}

/** The newest question of a chat, shortened; null when the title of the chat already is that question. */
function shortQuestion({ title, words }: Chat, titled: boolean): string | null {
  const question = words.at(-1)?.question;
  if (question === undefined) return null;
  const line = wholeWords(singleLine(question), ASKED_CHARS);
  return line === '' || (titled && line.startsWith(title)) ? null : recapCopy.asked(line);
}

/**
 * The message: a heading, then what `lineOf` says of the chat. Several chats stand apart, each under its title; one that
 * may be told by its title only is that title. The button opens the chat, so one told alone is not named.
 */
function compose({ links }: RecapTextDeps, { chats }: Told, lineOf: (chat: Chat, titled: boolean) => string | null): RecapWords {
  const named = namedOf(chats);
  const parts = named.map((chat) => {
    const line = chat.words.length === 0 ? null : lineOf(chat, named.length > 1);
    const title = escapeHtml(chat.title);
    if (named.length === 1) return line === null ? title : escapeHtml(line);
    return line === null ? `<b>${title}</b>` : `<b>${title}</b>\n${escapeHtml(line)}`;
  });
  if (chats.length > MAX_CHATS) parts.push(recapCopy.moreChats(chats.length - MAX_CHATS));
  const html = [`<b>${recapCopy.heading}</b>`, ...parts].join(named.length === 1 ? '\n' : '\n\n');
  return { html: filterLinks(html, links()), rowIds: named.flatMap(({ rowIds }) => rowIds) };
}
