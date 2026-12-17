import { z } from 'zod';
import { batchTally, cardStatus, commentPrefix, forgetStatus, notionStatus, personStatus, pollStatus, reminderStatus, SAVE_QUESTION, saveStatus } from '../copy';
import { REGISTER_FIELDS, type RegisterField } from '../register/fields';
import { berlinDateTime } from '../clock';
import { priorityLabel, type LinearClient } from '../linear/types';
import { WRITABLE_PROPERTY_TYPES } from '../notion/types';
import { MAX_POLL_OPTION_CHARS, MAX_POLL_OPTIONS, MAX_POLL_QUESTION_CHARS, MAX_REMINDER_TEXT_CHARS, MIN_POLL_OPTIONS, REMINDER_REPEATS } from './definitions';
import { formatDayMonth } from '../reminders/dates';
import { safeUrl } from '../reminders/html';
import { htmlToPlain } from '../format/html';
import { escapeHtml, singleLine, textBlock, truncate } from '../text';

// A pending action holds the validated input of a write tool together with
// the Linear ids it resolved to. The card text is built here from that
// payload alone, never from model text, and execution reads only the ids.

/** An existing issue's title only identifies it on a card, so it may be shortened. */
const MAX_TITLE_ON_CARD = 120;
const MAX_NAME_ON_CARD = 80;

const issueRef = {
  issueId: z.string().min(1),
  identifier: z.string().min(1),
  title: z.string(),
  /** The issue page; absent on a card stored before links were shown. */
  url: z.string().optional(),
};

/** The indexed Notion page a write is about (the parent, for a new page), with the workspace whose token writes. */
const notionTarget = {
  workspace: z.enum(['DE', 'UK']),
  targetId: z.string().min(1),
  targetTitle: z.string(),
  targetUrl: z.string(),
};

/** Where a poll or pin goes: its forum topic and the message the asker answered. The chat is the card's own. */
const chatTarget = {
  threadId: z.number().int().optional(),
  replyTo: z.number().int().optional(),
};

export const payloadSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('set_due_date'), askerName: z.string(), ...issueRef, dueDate: z.string().nullable() }),
  z.object({ kind: z.literal('set_state'), askerName: z.string(), ...issueRef, stateId: z.string().min(1), stateName: z.string() }),
  z.object({
    kind: z.literal('assign'),
    askerName: z.string(),
    ...issueRef,
    assigneeId: z.string().nullable(),
    assigneeName: z.string().nullable(),
  }),
  z.object({
    kind: z.literal('update_issue'),
    askerName: z.string(),
    ...issueRef,
    /** Each change is present only when asked for; null clears a due date or the assignee. */
    stateId: z.string().min(1).optional(),
    stateName: z.string().optional(),
    dueDate: z.string().nullable().optional(),
    assigneeId: z.string().nullable().optional(),
    assigneeName: z.string().nullable().optional(),
    /** Linear priority number, 0 to 4, and the one the issue had when the card was proposed. */
    priority: z.number().int().min(0).max(4).optional(),
    priorityBefore: z.number().int().min(0).max(4).optional(),
  }),
  z.object({ kind: z.literal('add_comment'), askerName: z.string(), ...issueRef, body: z.string().min(1) }),
  z.object({
    kind: z.literal('create_issue'),
    askerName: z.string(),
    teamId: z.string().min(1),
    teamName: z.string(),
    /** The workspace label, shown on the card only when several are configured. */
    teamWorkspace: z.string().nullable().optional(),
    title: z.string().min(1),
    description: z.string().nullable(),
    assigneeId: z.string().nullable(),
    assigneeName: z.string().nullable(),
    dueDate: z.string().nullable(),
    /** Linear priority number, 0 to 4; absent or 0 means none. */
    priority: z.number().int().min(0).max(4).optional(),
  }),
  z.object({
    kind: z.literal('save_fact'),
    askerName: z.string(),
    /** The exact text the card shows and a press saves. */
    text: z.string().min(1),
    sourceChatId: z.number().int(),
    sourceChatTitle: z.string().nullable(),
    sourceMessageId: z.number().int(),
    /** The stored revision of the source message the card showed; 0 when it was not stored yet. */
    sourceRevision: z.number().int().min(0),
    /** When the source message was sent, as an ISO instant. */
    sourceDate: z.string().min(1),
    /** Set by the press, never by the model: who reads the saved fact. */
    visibility: z.enum(['exec', 'members']).optional(),
  }),
  z.object({
    kind: z.literal('forget_message'),
    askerName: z.string(),
    /** The stored message to forget; its text is never part of the payload or the card. */
    chatId: z.number().int(),
    messageId: z.number().int(),
    chatTitle: z.string().nullable(),
    senderName: z.string(),
    /** When the message was sent, as an ISO instant. */
    sentAt: z.string().min(1),
  }),
  z.object({
    kind: z.literal('update_person'),
    askerName: z.string(),
    /** The register entry to change; null adds a new one. */
    personId: z.string().min(1).nullable(),
    /** The entry's name as the card shows it: its current name, or the new person's name. */
    personName: z.string().min(1),
    /** Each field the card changes, with the value the card showed before and the value a press writes. */
    changes: z.array(z.object({ field: z.enum(REGISTER_FIELDS), before: z.string().nullable(), after: z.string().nullable() })).min(1),
  }),
  z.object({
    kind: z.literal('notion_create_page'),
    askerName: z.string(),
    ...notionTarget,
    /** The new page's title and its body text, exactly as the card shows them. */
    title: z.string().min(1),
    text: z.string(),
  }),
  z.object({ kind: z.literal('notion_append'), askerName: z.string(), ...notionTarget, text: z.string().min(1) }),
  z.object({
    kind: z.literal('notion_update_property'),
    askerName: z.string(),
    ...notionTarget,
    property: z.string().min(1),
    propertyType: z.enum(WRITABLE_PROPERTY_TYPES),
    /** The value a press writes, and the current and new values as the card shows them. */
    value: z.union([z.string(), z.number(), z.boolean()]),
    before: z.string().nullable(),
    after: z.string(),
  }),
  z.object({
    kind: z.literal('create_poll'),
    askerName: z.string(),
    ...chatTarget,
    question: z.string().min(1).max(MAX_POLL_QUESTION_CHARS),
    options: z.array(z.string().min(1).max(MAX_POLL_OPTION_CHARS)).min(MIN_POLL_OPTIONS).max(MAX_POLL_OPTIONS),
    anonymous: z.boolean(),
    multiple: z.boolean(),
    allowAddingOptions: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('close_poll'),
    askerName: z.string(),
    ...chatTarget,
    /** The stored poll, and its question as the card shows it. */
    pollId: z.string().min(1),
    question: z.string(),
  }),
  z.object({
    kind: z.literal('pin_message'),
    askerName: z.string(),
    ...chatTarget,
    messageId: z.number().int(),
    /** The question when the message is one of Rais's polls; null for a message the asker replied to. */
    pollQuestion: z.string().nullable(),
  }),
  z.object({
    kind: z.literal('unpin_message'),
    askerName: z.string(),
    ...chatTarget,
    messageId: z.number().int(),
    pollQuestion: z.string().nullable(),
  }),
  z.object({
    kind: z.literal('chat_reminder'),
    askerName: z.string(),
    ...chatTarget,
    /** The chat's title as the card shows it; absent in a chat without one. */
    chatTitle: z.string().nullable().optional(),
    text: z.string().min(1).max(MAX_REMINDER_TEXT_CHARS),
    /** The due instant as an ISO UTC string. */
    dueAt: z.string().min(1),
    repeat: z.enum(REMINDER_REPEATS),
  }),
]);

export type ActionPayload = z.infer<typeof payloadSchema>;

/** A poll or pin: an action done in the chat of its card. */
export type ChatActionPayload = Extract<ActionPayload, { kind: 'create_poll' | 'close_poll' | 'pin_message' | 'unpin_message' }>;

export function isChatAction(payload: ActionPayload): payload is ChatActionPayload {
  return payload.kind === 'create_poll' || payload.kind === 'close_poll' || payload.kind === 'pin_message' || payload.kind === 'unpin_message';
}

/** A Notion write. */
export type NotionActionPayload = Extract<ActionPayload, { kind: 'notion_create_page' | 'notion_append' | 'notion_update_property' }>;

export function isNotionAction(payload: ActionPayload): payload is NotionActionPayload {
  return payload.kind === 'notion_create_page' || payload.kind === 'notion_append' || payload.kind === 'notion_update_property';
}

export function parsePayload(value: unknown): ActionPayload | null {
  const result = payloadSchema.safeParse(value);
  return result.success ? result.data : null;
}

/** The Linear identifier an action is about; null for a new issue, a saved fact, a forgotten message and a register change. */
export function payloadIdentifier(payload: ActionPayload): string | null {
  switch (payload.kind) {
    case 'create_issue':
    case 'save_fact':
    case 'forget_message':
    case 'update_person':
    case 'notion_create_page':
    case 'notion_append':
    case 'notion_update_property':
    case 'create_poll':
    case 'close_poll':
    case 'pin_message':
    case 'unpin_message':
    case 'chat_reminder':
      return null;
    default:
      return payload.identifier;
  }
}

/** Where a saved fact comes from, as a card or a search result shows it: the chat and the Berlin date and time. */
export function factSource(chatId: number, chatTitle: string | null, date: Date): string {
  const chat = chatTitle === null ? (chatId > 0 ? 'a private chat' : 'a group') : shown(chatTitle);
  return `${chat}, ${Number.isNaN(date.getTime()) ? 'unknown date' : berlinDateTime(date)}`;
}

export function commentBody(askerName: string, text: string): string {
  return `${commentPrefix(askerName)}\n\n${text}`;
}

/** A name or title from Linear or the config, as one card row may show it. */
function shown(text: string, max: number = MAX_NAME_ON_CARD): string {
  return truncate(singleLine(text), max);
}

/** A date as "18 Dec", with the year ("18 Dec 2027") when it is not `today`'s year; the text itself when it is not a calendar date. */
function dayLabel(date: string, today?: string): string {
  try {
    const label = formatDayMonth(date);
    return today !== undefined && date.slice(0, 4) !== today.slice(0, 4) ? `${label} ${date.slice(0, 4)}` : label;
  } catch {
    return singleLine(date);
  }
}

/** The title of an existing issue as a link when its page is known, with its identifier in code. */
function issueLine(ref: { identifier: string; title: string; url?: string | undefined }): string {
  const title = escapeHtml(shown(ref.title, MAX_TITLE_ON_CARD));
  const url = ref.url === undefined ? null : safeUrl(ref.url);
  const label = url === null ? title : `<a href="${escapeHtml(url)}">${title}</a>`;
  return `${label} <code>${escapeHtml(shown(ref.identifier, 32))}</code>`;
}

/** A Notion page as a link to its url, or its bare title when the url is not safe. */
function notionLine(target: { targetTitle: string; targetUrl: string }): string {
  const title = escapeHtml(shown(target.targetTitle, MAX_TITLE_ON_CARD));
  const url = safeUrl(target.targetUrl);
  return url === null ? title : `<a href="${escapeHtml(url)}">${title}</a>`;
}

/** A card: the change in a line, the issue it is about, and the person's own text, which is always shown last. */
interface CardParts {
  header: string;
  /** The issue line, escaped HTML. */
  issue: string;
  /** Extra one-line facts under a new issue's title, escaped HTML. */
  detail: string | null;
  block: string | null;
}

function quote(text: string): string {
  return `<blockquote>${escapeHtml(textBlock(text))}</blockquote>`;
}

const FIELD_LABELS: Record<RegisterField, string> = { name: 'Name', telegramUsername: 'Telegram', email: 'Email', country: 'Country', team: 'Team', role: 'Role' };

/** A register value as a card row shows it. */
function personValue(field: RegisterField, value: string | null): string {
  if (value === null) return '(empty)';
  if (field === 'telegramUsername') return `@${shown(value, 40)}`;
  return shown(value, 120);
}

/** The priority row of an update card: before and after when the old one is known. */
function priorityRow(before: number | undefined, after: number): string {
  const next = priorityLabel(after) ?? String(after);
  const previous = before === undefined ? null : priorityLabel(before);
  return previous === null ? `Priority: ${next}` : `Priority: ${previous} → ${next}`;
}

function cardParts(payload: ActionPayload, today?: string): CardParts {
  switch (payload.kind) {
    case 'set_due_date':
      return {
        header: payload.dueDate === null ? 'Remove due date' : `Move due date to ${dayLabel(payload.dueDate, today)}`,
        issue: issueLine(payload),
        detail: null,
        block: null,
      };
    case 'set_state':
      return { header: `Move to ${shown(payload.stateName)}`, issue: issueLine(payload), detail: null, block: null };
    case 'assign':
      return {
        header: payload.assigneeName === null ? 'Remove assignee' : `Assign to ${shown(payload.assigneeName)}`,
        issue: issueLine(payload),
        detail: null,
        block: null,
      };
    case 'update_issue': {
      const lines: string[] = [];
      if (payload.stateName !== undefined) lines.push(`Move to ${shown(payload.stateName)}`);
      if (payload.dueDate !== undefined) lines.push(payload.dueDate === null ? 'Remove due date' : `Move due date to ${dayLabel(payload.dueDate, today)}`);
      if (payload.assigneeId !== undefined) lines.push(payload.assigneeName == null ? 'Remove assignee' : `Assign to ${shown(payload.assigneeName)}`);
      if (payload.priority !== undefined) lines.push(priorityRow(payload.priorityBefore, payload.priority));
      return { header: lines.join('\n'), issue: issueLine(payload), detail: null, block: null };
    }
    case 'add_comment': {
      const prefix = `${commentPrefix(payload.askerName)}\n\n`;
      return {
        header: 'Comment',
        issue: issueLine(payload),
        detail: null,
        block: quote(payload.body.startsWith(prefix) ? payload.body.slice(prefix.length) : payload.body),
      };
    }
    case 'save_fact':
      return {
        header: 'Save to the knowledge base',
        issue: escapeHtml(`From ${factSource(payload.sourceChatId, payload.sourceChatTitle, new Date(payload.sourceDate))}`),
        detail: null,
        block: quote(payload.text),
      };
    case 'forget_message':
      return {
        header: 'Forget a stored message',
        issue: escapeHtml(`From ${factSource(payload.chatId, payload.chatTitle, new Date(payload.sentAt))}`),
        detail: escapeHtml(`Sent by ${shown(payload.senderName)}`),
        block: null,
      };
    case 'update_person': {
      const lines = payload.changes.map((change) =>
        payload.personId === null ? `${FIELD_LABELS[change.field]}: ${personValue(change.field, change.after)}` : `${FIELD_LABELS[change.field]}: ${personValue(change.field, change.before)} → ${personValue(change.field, change.after)}`,
      );
      return {
        header: payload.personId === null ? 'Add to the people register' : 'Change in the people register',
        issue: escapeHtml(shown(payload.personName)),
        detail: escapeHtml(lines.join('\n')),
        block: null,
      };
    }
    case 'notion_create_page':
      return {
        header: 'Create a Notion page',
        issue: escapeHtml(singleLine(payload.title)),
        detail: `In ${notionLine(payload)} · ${payload.workspace}`,
        block: payload.text === '' ? null : quote(payload.text),
      };
    case 'notion_append':
      return { header: 'Add to a Notion page', issue: notionLine(payload), detail: escapeHtml(payload.workspace), block: quote(payload.text) };
    case 'notion_update_property':
      return {
        header: 'Change a Notion page property',
        issue: notionLine(payload),
        detail: `${escapeHtml(payload.workspace)}\n${escapeHtml(`${singleLine(payload.property)}: ${payload.before === null ? '(empty)' : JSON.stringify(payload.before)} → ${JSON.stringify(payload.after)}`)}`,
        block: null,
      };
    case 'create_poll':
      return {
        header: payload.anonymous ? 'Post an anonymous poll' : 'Post a poll',
        issue: escapeHtml(singleLine(payload.question)),
        detail: escapeHtml([...payload.options.map((option, index) => `${index + 1}. ${singleLine(option)}`), ...(payload.multiple ? ['Several answers allowed'] : []), ...(payload.allowAddingOptions ? ['Members can add options'] : [])].join('\n')),
        block: null,
      };
    case 'close_poll':
      return { header: 'Close a poll', issue: escapeHtml(singleLine(payload.question)), detail: null, block: null };
    case 'pin_message':
    case 'unpin_message':
      return {
        header: payload.kind === 'pin_message' ? 'Pin a message' : 'Unpin a message',
        issue: escapeHtml(payload.pollQuestion === null ? 'The message you replied to' : `Poll: ${singleLine(payload.pollQuestion)}`),
        detail: payload.kind === 'pin_message' ? 'Without a notification' : null,
        block: null,
      };
    case 'chat_reminder': {
      const due = new Date(payload.dueAt);
      const when = Number.isNaN(due.getTime()) ? 'unknown time' : `${berlinDateTime(due)} Berlin time`;
      const title = (payload.chatTitle === null || payload.chatTitle === undefined ? '' : shown(payload.chatTitle)) || 'this chat';
      return {
        header: 'Set a reminder',
        issue: escapeHtml(singleLine(payload.text)),
        detail: escapeHtml([when, ...(payload.repeat === 'none' ? [] : [`Repeats ${payload.repeat}`]), `In ${title}`].join('\n')),
        block: null,
      };
    }
    case 'create_issue': {
      const facts = [payload.assigneeName === null ? null : shown(payload.assigneeName), payload.dueDate === null ? null : `due ${dayLabel(payload.dueDate, today)}`].filter(
        (fact): fact is string => fact !== null,
      );
      const priority = payload.priority ? priorityLabel(payload.priority) : null;
      return {
        header: `Create issue in ${payload.teamWorkspace ? `${shown(payload.teamWorkspace, 32)}: ` : ''}${shown(payload.teamName)}`,
        issue: escapeHtml(singleLine(payload.title)),
        detail: facts.length === 0 && !priority ? null : escapeHtml([facts.join(' · '), priority ? `Priority: ${priority}` : ''].filter((row) => row !== '').join('\n')),
        block: payload.description ? quote(payload.description) : null,
      };
    }
  }
}

export type CardState = Exclude<keyof typeof cardStatus, 'created'>;

/** The page and key of an issue a card created. */
export interface CreatedIssue {
  url: string;
  identifier: string;
}

/**
 * The whole card as Telegram HTML for a state: the change as a bold header,
 * the issue, the person's own text in a quote, and the status when the card
 * has ended. Every value is escaped; `created` turns a new issue's title into
 * a link to its page. `today` is the current date in the bot's time zone; a
 * due date in another year shows its year.
 */
export function cardText(payload: ActionPayload, state: CardState, created?: CreatedIssue, today?: string, note?: CardNote): string {
  const { header, body, status } = cardSections(payload, state, created, today, note);
  return [header, body, ...(status === null ? [] : [status])].join('\n\n');
}

/**
 * The card for a message Telegram refused as HTML. The status line comes
 * before the body, and a quote keeps its `> ` prefix, so the person's own text
 * can never read as the card's status.
 */
export function cardPlain(payload: ActionPayload, state: CardState, created?: CreatedIssue, today?: string, note?: CardNote): string {
  const { header, body, status } = cardSections(payload, state, created, today, note);
  return [header, ...(status === null ? [] : [status]), body].map(htmlToPlain).join('\n\n');
}

/** One action on a card of several, and how far it got. */
export interface BatchItem {
  payload: ActionPayload;
  state: CardState;
  created?: CreatedIssue;
  note?: CardNote;
}

/**
 * A card of several actions as Telegram HTML: each action's own header, body
 * and status line as one block, in order. While it waits the blocks carry no
 * status (a save card's question comes once, last); cancelled or expired as a
 * whole it ends with that one line; once run, each block shows its own outcome
 * and the last line counts what was done.
 */
export function batchCardText(items: readonly BatchItem[], today?: string): string {
  const blocks = batchBlocks(items, today).map(({ header, body, status }) => [header, body, ...(status === null ? [] : [status])].join('\n'));
  const last = batchLastLine(items);
  return [...blocks, ...(last === null ? [] : [last])].join('\n\n');
}

/** The card of several actions for a message Telegram refused as HTML; each status line comes before its body, as on a single card. */
export function batchCardPlain(items: readonly BatchItem[], today?: string): string {
  const blocks = batchBlocks(items, today).map(({ header, body, status }) => [header, ...(status === null ? [] : [status]), body].map(htmlToPlain).join('\n'));
  const last = batchLastLine(items);
  return [...blocks, ...(last === null ? [] : [htmlToPlain(last)])].join('\n\n');
}

/** One action named in plain text by its card header and subject, for a reply that lists actions. */
export function actionLabel(payload: ActionPayload): string {
  const parts = cardParts(payload);
  return `${parts.header}: ${htmlToPlain(parts.issue)}`;
}

/** Whether every action of the card is in one state that ends or holds the card as a whole. */
function wholeCard(items: readonly BatchItem[]): 'pending' | 'cancelled' | 'expired' | null {
  for (const state of ['pending', 'cancelled', 'expired'] as const) if (items.every((item) => item.state === state)) return state;
  return null;
}

function batchBlocks(items: readonly BatchItem[], today: string | undefined): { header: string; body: string; status: string | null }[] {
  const whole = wholeCard(items);
  return items.map((item) => {
    const sections = cardSections(item.payload, item.state, item.created, today, item.note);
    return whole === null ? sections : { ...sections, status: null };
  });
}

function batchLastLine(items: readonly BatchItem[]): string | null {
  const whole = wholeCard(items);
  if (whole === 'pending') return items.some((item) => item.payload.kind === 'save_fact') ? SAVE_QUESTION : null;
  if (whole !== null) return cardStatus[whole];
  return batchTally(items.filter((item) => item.state === 'done').length, items.length);
}

function cardSections(payload: ActionPayload, state: CardState, created: CreatedIssue | undefined, today: string | undefined, note?: CardNote): { header: string; body: string; status: string | null } {
  const parts = cardParts(payload, today);
  const issue = payload.kind === 'create_issue' && created ? issueLine({ identifier: created.identifier, title: payload.title, url: created.url }) : parts.issue;
  const status = statusLine(payload, state, created, note);
  const body = [issue, ...(parts.detail === null ? [] : [parts.detail]), ...(parts.block === null ? [] : [parts.block])].join('\n');
  return { header: `<b>${escapeHtml(parts.header)}</b>`, body, status };
}

/** The status line under a card: each kind has its own wording. */
function statusLine(payload: ActionPayload, state: CardState, created: CreatedIssue | undefined, note: CardNote | undefined): string | null {
  switch (payload.kind) {
    case 'save_fact':
      return saveCardStatus(payload.visibility, state);
    case 'forget_message':
      return forgetCardStatus(state);
    case 'update_person':
      return personCardStatus(state, isPersonNote(note) ? note : undefined);
    case 'create_poll':
    case 'close_poll':
    case 'pin_message':
    case 'unpin_message':
      return pollCardStatus(payload.kind, state, isPollNote(note) ? note : undefined);
    case 'chat_reminder':
      return reminderCardStatus(state, isReminderNote(note) ? note : undefined);
    case 'notion_create_page':
    case 'notion_append':
    case 'notion_update_property':
      return notionCardStatus(state, isNotionNote(note) ? note : undefined, created);
    case 'create_issue':
      return state === 'done' ? cardStatus.created : cardStatus[state];
    default:
      return cardStatus[state];
  }
}

/** A save card asks its question while it waits, and says who reads the fact once saved. */
function saveCardStatus(visibility: 'exec' | 'members' | undefined, state: CardState): string | null {
  if (state === 'pending') return SAVE_QUESTION;
  if (state === 'done') return saveStatus[visibility ?? 'exec'];
  if (state === 'failed') return saveStatus.failed;
  if (state === 'interrupted') return saveStatus.interrupted;
  return cardStatus[state];
}

/** Why a register card ended without a change, when it is known. */
export type PersonNote = keyof typeof personStatus.rejected;

/** What a Notion card adds to its outcome: written in part, or refused at the press and why. */
export type NotionNote = 'partial' | keyof typeof notionStatus.rejected;
/** Why a poll or pin card ended without its change: the bot may not pin here, or the poll was already closed. */
export type PollNote = keyof typeof pollStatus.rejected;
/** Why a reminder card ended without a reminder: its time passed, or the chat is full. */
export type ReminderNote = keyof typeof reminderStatus.rejected;
export type CardNote = PersonNote | NotionNote | PollNote | ReminderNote;

const NOTION_NOTES: readonly string[] = ['partial', ...Object.keys(notionStatus.rejected)];
const isNotionNote = (note: CardNote | undefined): note is NotionNote => note !== undefined && NOTION_NOTES.includes(note);
const PERSON_NOTES: readonly string[] = Object.keys(personStatus.rejected);
const isPersonNote = (note: CardNote | undefined): note is PersonNote => note !== undefined && PERSON_NOTES.includes(note);
const POLL_NOTES: readonly string[] = Object.keys(pollStatus.rejected);
const isPollNote = (note: CardNote | undefined): note is PollNote => note !== undefined && POLL_NOTES.includes(note);

const REMINDER_NOTES: readonly string[] = Object.keys(reminderStatus.rejected);
const isReminderNote = (note: CardNote | undefined): note is ReminderNote => note !== undefined && REMINDER_NOTES.includes(note);

/** A reminder card says it is set, or in plain words why not. */
function reminderCardStatus(state: CardState, note: ReminderNote | undefined): string | null {
  if (state === 'done') return reminderStatus.done;
  if (state === 'failed') return note === undefined ? reminderStatus.failed : reminderStatus.rejected[note];
  if (state === 'interrupted') return reminderStatus.interrupted;
  return cardStatus[state];
}

/** A poll or pin card says what happened in the chat, or in plain words why nothing did. */
function pollCardStatus(kind: 'create_poll' | 'close_poll' | 'pin_message' | 'unpin_message', state: CardState, note: PollNote | undefined): string | null {
  if (state === 'done') return pollStatus.done[kind];
  if (state === 'failed') return note === undefined ? pollStatus.failed : pollStatus.rejected[note];
  if (state === 'interrupted') return pollStatus.interrupted;
  return cardStatus[state];
}

/** A register card says what was written, or in plain words why nothing was. */
function personCardStatus(state: CardState, note: PersonNote | undefined): string | null {
  if (state === 'done') return personStatus.done;
  if (state === 'failed') return note === undefined ? personStatus.failed : personStatus.rejected[note];
  if (state === 'interrupted') return personStatus.interrupted;
  return cardStatus[state];
}

/** A Notion card names Notion in its outcome, and never points at Linear. */
function notionCardStatus(state: CardState, note: NotionNote | undefined, created: CreatedIssue | undefined): string | null {
  if (state === 'done' && note === 'partial') {
    const url = created === undefined ? null : safeUrl(created.url);
    return url === null ? notionStatus.partial : `${notionStatus.partial}\n<a href="${escapeHtml(url)}">Open the page</a>`;
  }
  if (state === 'failed' && note !== undefined && note !== 'partial') return notionStatus.rejected[note];
  if (state === 'done' || state === 'failed' || state === 'interrupted') return notionStatus[state];
  return cardStatus[state];
}

/** A forget card says the message is gone, and never points at Linear. */
function forgetCardStatus(state: CardState): string | null {
  if (state === 'done') return forgetStatus.done;
  if (state === 'failed' || state === 'interrupted') return forgetStatus.failed;
  return cardStatus[state];
}

export interface ExecutionResult {
  identifier: string | null;
  /** Link to a created issue. */
  url?: string;
  /** A Notion write that landed in part: the page to check (the created page, or the target of an append). */
  partial?: { id: string; url: string };
}

/** One line saying what a change did, for the comment that names who asked for it in Linear. */
export function changeSummary(payload: ActionPayload): string | null {
  const parts: string[] = [];
  const due = (value: string | null): string => (value === null ? 'due date removed' : `due date ${value}`);
  const assignee = (id: string | null, name: string | null | undefined): string =>
    id === null ? 'assignee removed' : name == null ? 'assignee changed' : `assigned to ${name}`;
  const moved = (name: string | undefined): string => (name === undefined || name === '' ? 'state changed' : `moved to ${name}`);
  switch (payload.kind) {
    case 'set_due_date':
      parts.push(due(payload.dueDate));
      break;
    case 'set_state':
      parts.push(moved(payload.stateName));
      break;
    case 'assign':
      parts.push(assignee(payload.assigneeId, payload.assigneeName));
      break;
    case 'update_issue':
      if (payload.stateId !== undefined) parts.push(moved(payload.stateName));
      if (payload.dueDate !== undefined) parts.push(due(payload.dueDate));
      if (payload.assigneeId !== undefined) parts.push(assignee(payload.assigneeId, payload.assigneeName));
      if (payload.priority !== undefined) parts.push(`priority ${priorityLabel(payload.priority) ?? 'none'}`);
      break;
    default:
      return null;
  }
  return parts.join(', ');
}

/** The bot is the Linear author of every change, so a change to an issue is followed by a comment naming the asker. */
async function attributeChange(linear: LinearClient, payload: ActionPayload): Promise<void> {
  const summary = changeSummary(payload);
  if (summary === null || !('issueId' in payload)) return;
  try {
    await linear.addComment(payload.issueId, `${commentPrefix(payload.askerName)} ${summary}.`);
  } catch {
    // The change is already applied, so a failed note must not turn the action into a failure.
  }
}

/** Runs the change in Linear with the ids resolved at validation time. */
export async function executeAction(linear: LinearClient, payload: ActionPayload): Promise<ExecutionResult> {
  switch (payload.kind) {
    case 'set_due_date':
      await linear.updateIssue(payload.issueId, { dueDate: payload.dueDate });
      await attributeChange(linear, payload);
      return { identifier: payload.identifier };
    case 'set_state':
      await linear.updateIssue(payload.issueId, { stateId: payload.stateId });
      await attributeChange(linear, payload);
      return { identifier: payload.identifier };
    case 'assign':
      await linear.updateIssue(payload.issueId, { assigneeId: payload.assigneeId });
      await attributeChange(linear, payload);
      return { identifier: payload.identifier };
    case 'update_issue':
      await linear.updateIssue(payload.issueId, {
        ...(payload.stateId === undefined ? {} : { stateId: payload.stateId }),
        ...(payload.dueDate === undefined ? {} : { dueDate: payload.dueDate }),
        ...(payload.assigneeId === undefined ? {} : { assigneeId: payload.assigneeId }),
        ...(payload.priority === undefined ? {} : { priority: payload.priority }),
      });
      await attributeChange(linear, payload);
      return { identifier: payload.identifier };
    case 'add_comment':
      await linear.addComment(payload.issueId, payload.body);
      return { identifier: payload.identifier };
    case 'create_issue': {
      const created = await linear.createIssue({
        teamId: payload.teamId,
        title: payload.title,
        description: [payload.description, `Requested by ${payload.askerName} through RaisBobo.`].filter(Boolean).join('\n\n'),
        ...(payload.assigneeId ? { assigneeId: payload.assigneeId } : {}),
        ...(payload.dueDate ? { dueDate: payload.dueDate } : {}),
        ...(payload.priority ? { priority: payload.priority } : {}),
      });
      return { identifier: created.identifier, url: created.url };
    }
    case 'save_fact':
      throw new Error('a saved fact is written by the action service, never through Linear');
    case 'forget_message':
      throw new Error('a message is forgotten by the action service, never through Linear');
    case 'update_person':
      throw new Error('a register change is written by the action service, never through Linear');
    case 'notion_create_page':
    case 'notion_append':
    case 'notion_update_property':
      throw new Error('a Notion write is run by the action service, never through Linear');
    case 'create_poll':
    case 'close_poll':
    case 'pin_message':
    case 'unpin_message':
      throw new Error('a poll or pin is run by the action service, never through Linear');
    case 'chat_reminder':
      throw new Error('a reminder is stored by the action service, never through Linear');
  }
}
