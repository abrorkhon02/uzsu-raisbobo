import { z } from 'zod';
import { inviteCard, questionCopy, questionStatus, withdrawCard, statusRoundCard, actionLog, actionLogClauses, cardStatus, createIssueLog, forgetStatus, ideaStatus, inviteStatus, linearStatus, MAY_BE_DONE, meetingDone, meetingStatus, notionRemoved, notionRemovedInPart, notionStatus, ONLY_WHEN_IT_MATTERS, peopleStatus, personStatus, pollStatus, reminderStatus, routineStatus, SAVE_QUESTION, saveStatus, updateIssuesStatus, questionLeftOut } from '../copy';
import { normalMeetLink, OUTSIDE_GUEST } from '../calendar/meetings';
import { REGISTER_FIELDS, type RegisterField } from '../register/fields';
import { berlinDate, cardDateTime, weekdayDateTime } from '../clock';
import { factText, leavingCopy, type LeftNote } from '../positions/leavingWords';
import { placeWords } from '../positions/words';
import { commentText, shownName } from '../linear/comments';
import { withShownLabels } from '../linear/identifier';
import { LinearError, priorityLabel, type IssueUpdate, type FoundAfter, type LinearClient, type LinearIssue } from '../linear/types';
import { WRITABLE_PROPERTY_TYPES } from '../notion/types';
import { MAX_LABEL_NAME_CHARS, MAX_MEETING_DESCRIPTION_CHARS, MAX_MEETING_INVITEES, MAX_MEETING_TITLE_CHARS, MAX_MEETING_MINUTES, MIN_MEETING_MINUTES, MAX_LABELS, MAX_NOTION_REMOVED_LINES, MAX_POLL_OPTION_CHARS, MAX_POLL_OPTIONS, MAX_POLL_QUESTION_CHARS, MAX_REMINDER_TEXT_CHARS, MAX_BATCH_CARD_STEPS, MAX_DELETE_TASKS, IDEA_SORTS, MAX_IDEA_SUMMARY_CHARS, MAX_IDEA_TITLE_CHARS, MAX_NOT_INCLUDED_CHARS, MAX_TITLE_CHARS, MIN_POLL_OPTIONS, NOTION_WRITE_TOOLS, REMINDER_REPEATS, type ToolName } from './definitions';
import { PEOPLE_HEADERS, peopleCardLines, peoplePlaceFacts, peopleResultLines, reasonShown, workspaceShown, type PeoplePlaceResult } from './peopleCards';
import { inviteCardSchemas, personLeftSchema, type InviteCardPayload } from './positionSchemas';
import { isPeopleAction, peopleCardSchemas, placedSchema, type CardPerson, type PeoplePayload, type PeoplePlaceStep } from './peopleSchemas';
import { replacesWholeLine } from '../notion/lines';
import { lineAddresses, redactEmails } from '../notion/write';
import { clockTime, shortTimes } from '../skills/due';
import { ROUTINE_TEXT_MAX, ROUTINE_TITLE_MAX } from '../skills/types';
import { safeUrl } from '../reminders/html';
import { nudgeCopy } from '../nudges/words';
import { displayIdentifier } from '../statusRound';
import { MAX_STATUS_ROUND_ISSUES } from '../statusRoundRules';
import { MAX_QUESTION_CHARS, MAX_QUESTION_FILE_BYTES, MAX_QUESTION_FILES, MAX_QUESTION_PEOPLE } from '../questions/rules';
import { addressName } from '../reminders/issues';
import type { People } from '../people';
import type { InviteShare } from '../positions/inviteService';
import { fileKey } from '../questions/telegram';
import type { QuestionFile } from '../questions/types';
import { expandableQuote, htmlToPlain } from '../format/html';
import { escapeHtml, singleLine, joinedTextBlock, textBlock } from '../text';
import {
  dayLabel,
  issueDoneLines,
  MAX_TITLE_ON_CARD,
  sentence,
  shown,
  batchResultLinks,
  batchResultText,
  commentFoundLine,
  issueFoundLine,
  notIncludedLines,
  stepSentence,
  stepUrl,
  type IssueChangeFields,
} from '../services/updateIssues';
import type { BatchPage } from '../services/batchPages';
import type { CardEnd, CardResult } from '../services/cardEnd';

// A pending action holds the validated input of a write tool together with
// the Linear ids it resolved to. The card text is built here from that
// payload alone, never from model text, and execution reads only the ids.

const issueRef = {
  issueId: z.string().min(1),
  identifier: z.string().min(1),
  title: z.string(),
  /** The issue page; absent on a card stored before links were shown. */
  url: z.string().optional(),
  /** Who the task is assigned to when the card is posted, set only when that is somebody other than the asker. */
  owner: z.string().optional(),
};

/** The id a new issue or comment is sent to Linear with, made when the card is proposed; absent on a card stored before ids were made. */
const writeId = z.uuid().optional();

const labelIdList = z.array(z.string().min(1)).min(1).max(MAX_LABELS);
const labelNameList = z.array(z.string().min(1).max(MAX_LABEL_NAME_CHARS)).min(1).max(MAX_LABELS);

/** Label ids and the names the card shows are written together: both present with the same length, or both absent. */
function pairedLabels(ids: readonly string[] | undefined, names: readonly string[] | undefined): boolean {
  return (ids === undefined) === (names === undefined) && (ids === undefined || names === undefined || ids.length === names.length);
}

/** Each change of an issue update is present only when asked for; null clears a due date or the assignee. */
const issueChangeFields = {
  /** What the issue had when the card was proposed; absent when it had none, and on a card stored before old values were kept. */
  stateNameBefore: z.string().optional(),
  dueDateBefore: z.string().optional(),
  assigneeNameBefore: z.string().optional(),
  /** The new title; `title` of the reference stays the current one. */
  newTitle: z.string().min(1).max(MAX_TITLE_CHARS).optional(),
  /** The label ids to add and to remove, and their names as the card shows them; the rest of the issue's labels stay as they are. */
  addedLabelIds: labelIdList.optional(),
  removedLabelIds: labelIdList.optional(),
  addedLabelNames: labelNameList.optional(),
  removedLabelNames: labelNameList.optional(),
  stateId: z.string().min(1).optional(),
  stateName: z.string().optional(),
  dueDate: z.string().nullable().optional(),
  assigneeId: z.string().nullable().optional(),
  assigneeName: z.string().nullable().optional(),
  /** Linear priority number, 0 to 4, and the one the issue had when the card was proposed. */
  priority: z.number().int().min(0).max(4).optional(),
  priorityBefore: z.number().int().min(0).max(4).optional(),
  /** Set on the main task of a task for several people when the change goes to its open parts. */
  toParts: z.literal(true).optional(),
};

/** Checks that the label ids and names of a change, or of a new issue, are paired. */
function checkLabels(
  value: { addedLabelIds?: string[] | undefined; addedLabelNames?: string[] | undefined; removedLabelIds?: string[] | undefined; removedLabelNames?: string[] | undefined; labelIds?: string[] | undefined; labelNames?: string[] | undefined },
  context: z.RefinementCtx,
): void {
  if (!pairedLabels(value.addedLabelIds, value.addedLabelNames)) context.addIssue({ code: 'custom', message: 'added label ids and names must come together with equal lengths' });
  if (!pairedLabels(value.removedLabelIds, value.removedLabelNames)) context.addIssue({ code: 'custom', message: 'removed label ids and names must come together with equal lengths' });
  if (!pairedLabels(value.labelIds, value.labelNames)) context.addIssue({ code: 'custom', message: 'label ids and names must come together with equal lengths' });
}

/** A meeting card's invitee labels, when present, hold one label per email. */
function checkInviteeLabels(
  value: { invitees?: string[]; inviteeLabels?: string[] | undefined; addInvitees?: string[]; addLabels?: string[] | undefined; removeInvitees?: string[]; removeLabels?: string[] | undefined },
  context: z.RefinementCtx,
): void {
  const pairs: [string, string[] | undefined, string[] | undefined][] = [
    ['invitee', value.invitees, value.inviteeLabels],
    ['added invitee', value.addInvitees, value.addLabels],
    ['removed invitee', value.removeInvitees, value.removeLabels],
  ];
  for (const [what, emails, labels] of pairs) {
    if (labels !== undefined && labels.length !== (emails?.length ?? 0)) context.addIssue({ code: 'custom', message: `${what} labels must match the ${what} emails in length` });
  }
}

/** The indexed Notion page a write is about (the parent, for a new page), with the workspace whose token writes. */
const notionTarget = {
  workspace: z.enum(['DE', 'UK']),
  targetId: z.string().min(1),
  targetTitle: z.string(),
  targetUrl: z.string(),
};

/** One block of a Notion page as it read when the card was made. */
const notionLineBlock = z.object({ id: z.string().min(1), type: z.string().min(1), text: z.string(), parent: z.string().nullable(), below: z.boolean(), equal: z.number().int().optional() });

const meetingMinutes = z.number().int().min(MIN_MEETING_MINUTES).max(MAX_MEETING_MINUTES);

/** Where a poll or pin goes: its forum topic and the message the asker answered. The chat is the card's own. */
const chatTarget = {
  threadId: z.number().int().optional(),
  replyTo: z.number().int().optional(),
};

/** The fields of a new issue as a create_issue card and a create step of a linear_batch card hold them. */
const createIssueFields = {
  teamId: z.string().min(1),
  teamName: z.string(),
  /** The workspace label, shown on the card only when several are configured. */
  teamWorkspace: z.string().nullable().optional(),
  /** Another workspace has a team of the same name, so a list card names the workspace too. */
  teamNameShared: z.boolean().optional(),
  title: z.string().min(1),
  description: z.string().nullable(),
  /** Link to the Telegram message the issue was made from, built by code; written to the issue description, not shown on the card. */
  sourceUrl: z.string().optional(),
  assigneeId: z.string().nullable(),
  assigneeName: z.string().nullable(),
  dueDate: z.string().nullable(),
  /** Linear priority number, 0 to 4; absent or 0 means none. */
  priority: z.number().int().min(0).max(4).optional(),
  labelIds: labelIdList.optional(),
  labelNames: labelNameList.optional(),
  /** The column the press creates it in; absent on a card posted before cards carried one. */
  stateId: z.string().min(1).optional(),
  stateName: z.string().optional(),
  writeId,
};

/** An issue a press made, kept on a card that waits again for the rest. */
const madeIssue = z.object({ identifier: z.string(), url: z.string() });

const routineTimes = {
  /** ISO weekdays, 1 Monday to 7 Sunday, in order. */
  days: z.array(z.number().int().min(1).max(7)).min(1).max(7),
  /** Minutes after midnight on the Berlin wall clock. */
  minuteOfDay: z.number().int().min(0).max(24 * 60 - 1),
  quiet: z.boolean(),
};

/**
 * What every routine card holds. By what it is `of` it has, besides, `routineId`, the routine it changes, null for a new
 * one and for the morning brief, which each person has once; `text`, what Rais is asked each time in the person's words,
 * their own or the sentence of the skill; and `before`, what it changes as that was when the card was posted.
 */
const routineFields = {
  kind: z.literal('save_routine'),
  askerName: z.string(),
  title: z.string().min(1).max(ROUTINE_TITLE_MAX),
  ...routineTimes,
  /** The next run as an ISO UTC string, known once the card is saved. */
  nextAt: z.string().optional(),
};
const routineText = z.string().min(1).max(ROUTINE_TEXT_MAX);

/** One step of a linear_batch card: a new issue, a change to an existing issue, or a comment on one. */
const batchStepSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), ...createIssueFields, made: madeIssue.optional() }).superRefine(checkLabels),
  z.object({ action: z.literal('update'), ...issueRef, ...issueChangeFields }).superRefine(checkLabels),
  z.object({ action: z.literal('comment'), ...issueRef, body: z.string().min(1), writeId }),
]);

/** Most places one invite card names. */
export const MAX_INVITE_PLACES = 8;

/** Where an invite card adds or invites its person, and as what. */
const invitePlaceFields = {
  /** The person's Linear user id (as the client names it) when they already have an account; null for a new invite. */
  userId: z.string().min(1).nullable(),
  /** The workspace label, shown when one is known. */
  workspace: z.string().nullable(),
  teamId: z.string().min(1).nullable(),
  teamName: z.string().nullable(),
  projectId: z.string().min(1).nullable(),
  projectName: z.string().nullable(),
  role: z.enum(['member', 'guest', 'admin']),
};

export const payloadSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('set_due_date'), askerName: z.string(), ...issueRef, dueDate: z.string().nullable(), dueDateBefore: z.string().optional(), toParts: z.literal(true).optional() }),
  z.object({ kind: z.literal('set_state'), askerName: z.string(), ...issueRef, stateId: z.string().min(1), stateName: z.string(), stateNameBefore: z.string().optional(), toParts: z.literal(true).optional() }),
  z.object({
    kind: z.literal('assign'),
    askerName: z.string(),
    ...issueRef,
    assigneeId: z.string().nullable(),
    assigneeName: z.string().nullable(),
    assigneeNameBefore: z.string().optional(),
  }),
  z
    .object({
      kind: z.literal('update_issue'),
      askerName: z.string(),
      ...issueRef,
      ...issueChangeFields,
    })
    .superRefine(checkLabels),
  z.object({
    kind: z.literal('linear_batch'),
    askerName: z.string(),
    steps: z.array(batchStepSchema).min(1).max(MAX_BATCH_CARD_STEPS),
    /**
     * Set when the steps are one task for several people: the press makes a main task without an assignee first, and
     * each step's task as a part of it. Absent on a card of separate changes, and on one posted before there were parts.
     * `tried` once a press could not make all of it, so the card waits again; `made` is the main task, once it exists.
     */
    main: z.object({ writeId, tried: z.literal(true).optional(), made: madeIssue.extend({ id: z.string().min(1) }).optional() }).optional(),
    /** The step numbers, counted from 1, the asker left out at the press; stored in the write of the claim, absent on a card that waits. */
    leftOut: z.array(z.number().int().min(1).max(MAX_BATCH_CARD_STEPS)).optional(),
    /** What was asked for and is not on the card, with the reason, in the words of the model: read it through `notIncludedNote`. */
    notIncluded: z.string().min(1).max(MAX_NOT_INCLUDED_CHARS).optional(),
  }),
  z.object({ kind: z.literal('add_comment'), askerName: z.string(), ...issueRef, body: z.string().min(1), writeId }),
  z.object({ kind: z.literal('create_issue'), askerName: z.string(), ...createIssueFields, parentId: z.string().optional() }).superRefine(checkLabels),
  z.object({
    kind: z.literal('linear_invite'),
    askerName: z.string(),
    /** The address a press invites; it never appears on a card. */
    email: z.string().min(3),
    /** The person as the card shows them: a name, or an address masked outside a private chat. */
    personLabel: z.string().min(1),
    ...invitePlaceFields,
    /** The other places of a card for several; absent for one place. */
    further: z.array(z.object(invitePlaceFields)).min(1).max(MAX_INVITE_PLACES - 1).optional(),
    /** The places asked for that are not on the card, each a whole line with the reason. */
    notes: z.array(z.string()).max(MAX_INVITE_PLACES).optional(),
    placed: placedSchema<InvitePlaceResult>(),
  }),
  ...peopleCardSchemas,
  ...inviteCardSchemas,
  personLeftSchema,
  z.object({
    kind: z.literal('save_fact'),
    askerName: z.string(),
    /** The exact text the card shows and a press saves. */
    text: z.string().min(1),
    sourceChatId: z.number().int(),
    sourceChatTitle: z.string().nullable(),
    /** The conversation the source message is in; a card posted before conversations carries none, which is the main chat. */
    sourceConversationId: z.uuid().nullable().default(null),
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
    /** The conversation the message is in; a card posted before conversations carries none, which is the main chat. */
    conversationId: z.uuid().nullable().default(null),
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
    kind: z.literal('notion_remove_text'),
    askerName: z.string(),
    ...notionTarget,
    blocks: z.array(notionLineBlock).min(1).max(MAX_NOTION_REMOVED_LINES),
    /** Set once a press removed only some of them: how many are gone, from the first, and whether Notion left the next one unconfirmed. */
    partly: z.object({ gone: z.number().int(), unclear: z.boolean() }).optional(),
  }),
  z.object({
    kind: z.literal('notion_change_text'),
    askerName: z.string(),
    ...notionTarget,
    block: notionLineBlock,
    /** The words replaced, what takes their place, and the whole line afterwards. */
    old: z.string().min(1),
    new: z.string().min(1),
    after: z.string(),
  }),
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
  z.discriminatedUnion('of', [
    z.object({ of: z.literal('own'), ...routineFields, routineId: z.uuid().nullable(), skill: z.null(), text: routineText, before: z.object({ ...routineTimes, title: z.string(), text: z.string() }).optional() }),
    z.object({ of: z.literal('skill'), ...routineFields, routineId: z.uuid().nullable(), skill: z.object({ id: z.uuid(), name: z.string().min(1) }), text: routineText, before: z.object(routineTimes).optional() }),
    z.object({ of: z.literal('brief'), ...routineFields, routineId: z.null(), skill: z.null(), text: z.null(), before: z.object(routineTimes).optional() }),
  ]),
  z.object({
    kind: z.literal('ask_people'),
    askerName: z.string(),
    text: z.string().min(1).max(MAX_QUESTION_CHARS),
    people: z.array(z.object({ userId: z.number().int().positive(), name: z.string().min(1) })).min(1).max(MAX_QUESTION_PEOPLE),
    /** Files Telegram holds: an id, a name, a kind and a size, never a byte. */
    files: z.array(z.object({ fileId: z.string().min(1), name: z.string().min(1), kind: z.enum(['image', 'pdf', 'text']), size: z.number().int().min(0).max(MAX_QUESTION_FILE_BYTES) })).max(MAX_QUESTION_FILES),
    /** Each person or file the card leaves out, and why. */
    leftOut: z
      .array(
        z.discriminatedUnion('why', [
          z.object({ why: z.literal('self') }),
          z.object({ why: z.enum(['file_too_big', 'file_refused']), name: z.string() }),
          z.object({ why: z.enum(['not_allowed', 'unreachable']), userId: z.number().int().positive().nullable(), name: z.string() }),
          z.object({ why: z.literal('full'), userId: z.number().int().positive(), name: z.string(), open: z.number().int() }),
        ]),
      )
      .optional(),
  }),
  z.object({
    kind: z.literal('remind_task'),
    askerName: z.string(),
    issueId: z.string().min(1),
    identifier: z.string(),
    title: z.string(),
    url: z.string(),
    userIds: z.array(z.number().int().positive()).min(1).max(100),
    /** The asked time; null is now. */
    at: z.string().nullable(),
    /** That time in words. */
    when: z.string(),
    line: z.string().min(1),
    notes: z.array(z.string()).optional(),
  }),
  /** Moves tasks of the asker to Linear's trash, each counted alone. */
  z.object({
    kind: z.literal('delete_tasks'),
    askerName: z.string(),
    tasks: z
      .array(
        z.object({
          issueId: z.string().min(1),
          identifier: z.string().min(1),
          title: z.string(),
          url: z.string().optional(),
          /** The sub-tasks that go with it, as the card says; another number deletes nothing. */
          subTasks: z.number().int().min(0),
          /** Of the main task of a task for several people: whose parts go along. */
          parts: z.array(z.string()).optional(),
        }),
      )
      .min(1)
      .max(MAX_DELETE_TASKS),
    /** Set by the press: what became of each task, in order. */
    outcomes: z
      .array(z.object({ state: z.enum(['done', 'parts', 'gone', 'changed', 'limit', 'refused', 'hidden', 'failed', 'unsure', 'restored', 'restored_parts', 'kept']), failed: z.array(z.string()).optional() }))
      .optional(),
  }),
  /** Deletes a question of the asker with its answers; `text` is what was asked, to know it by. */
  z.object({ kind: z.literal('withdraw_question'), askerName: z.string(), questionId: z.uuid(), text: z.string().min(1).max(MAX_QUESTION_CHARS) }),
  /** Asks the assignees of these issues for a status in the chat of the card, from the topic `threadId`. */
  z.object({ kind: z.literal('status_round'), askerName: z.string(), threadId: z.number().int(), issues: z.array(z.object({ identifier: z.string(), title: z.string() })).min(1).max(MAX_STATUS_ROUND_ISSUES), truncated: z.number().int().optional(), notAsked: z.array(z.string()).optional() }),
  z.object({
    kind: z.literal('send_idea'),
    /** What is sent; a card of an earlier release says nothing and is an idea. */
    about: z.enum(IDEA_SORTS).default('idea'),
    title: z.string().min(1).max(MAX_IDEA_TITLE_CHARS),
    summary: z.string().min(1).max(MAX_IDEA_SUMMARY_CHARS),
    tier: z.enum(['exec', 'officer', 'member']),
  }),
  z.object({
    kind: z.literal('meeting_create'),
    askerName: z.string(),
    ...chatTarget,
    /** Set when the asker, the chat or someone invited is of the UK: the card shows the UK time beside the Berlin one. */
    ukTime: z.literal(true).optional(),
    title: z.string().min(1).max(MAX_MEETING_TITLE_CHARS),
    description: z.string().max(MAX_MEETING_DESCRIPTION_CHARS).nullable(),
    /** The start as an ISO UTC string. */
    startAt: z.string().min(1),
    durationMin: meetingMinutes,
    invitees: z.array(z.string().min(1)).max(MAX_MEETING_INVITEES),
    /** What the card shows for each invitee, in the same order: a register name, or "Name (email)" for leadership in a private chat. Absent on cards of addresses alone, and on cards posted before names; the press reads only the emails. */
    inviteeLabels: z.array(z.string().min(1)).max(MAX_MEETING_INVITEES).optional(),
    /** Who each leadership group named among the invitees stands for, as the card says it. */
    groupNotes: z.array(z.string().min(1)).max(2).optional(),
    /** A Meet room that already exists, as `normalMeetLink` writes it. Absent when Rais creates one. */
    meetLink: z.string().refine((link) => normalMeetLink(link) === link).optional(),
  }).superRefine(checkInviteeLabels),
  z.object({
    kind: z.literal('meeting_update'),
    askerName: z.string(),
    ...chatTarget,
    /** Set when the asker, the chat or someone invited is of the UK: the card shows the UK time beside the Berlin one. */
    ukTime: z.literal(true).optional(),
    /** The stored meeting; the press reads it again and takes the event id and the creator from the row, never from here. */
    meetingId: z.string().min(1),
    title: z.string(),
    /** The start and length the card was posted with, shown on the card. */
    startAt: z.string().min(1),
    durationMin: z.number().int().min(1),
    /** The row's revision when the card was posted: a press finds the meeting changed when the row moved on. */
    revision: z.number().int().min(0),
    /** The Google version of the event the card shows; the press sends it as If-Match. A card without one is refused. */
    etag: z.string().min(1).optional(),
    newTitle: z.string().min(1).max(MAX_MEETING_TITLE_CHARS).optional(),
    newStartAt: z.string().min(1).optional(),
    newDurationMin: meetingMinutes.optional(),
    addInvitees: z.array(z.string().min(1)).max(MAX_MEETING_INVITEES),
    removeInvitees: z.array(z.string().min(1)).max(MAX_MEETING_INVITEES),
    /** What the card shows for each email to add or remove, as `inviteeLabels` of a new meeting. */
    addLabels: z.array(z.string().min(1)).max(MAX_MEETING_INVITEES).optional(),
    removeLabels: z.array(z.string().min(1)).max(MAX_MEETING_INVITEES).optional(),
    /** As `groupNotes` of a new meeting, for the groups added or removed. */
    groupNotes: z.array(z.string().min(1)).max(4).optional(),
  }).superRefine(checkInviteeLabels),
  z.object({
    kind: z.literal('meeting_cancel'),
    askerName: z.string(),
    ...chatTarget,
    /** Set when the asker, the chat or someone invited is of the UK: the card shows the UK time beside the Berlin one. */
    ukTime: z.literal(true).optional(),
    meetingId: z.string().min(1),
    title: z.string(),
    startAt: z.string().min(1),
    durationMin: z.number().int().min(1),
    revision: z.number().int().min(0),
    /** The Google version of the event the card shows; the press sends it as If-Match. A card without one is refused. */
    etag: z.string().min(1).optional(),
    /** The invitees Google held when the card was posted. */
    invitees: z.array(z.string()).max(MAX_MEETING_INVITEES * 2),
    /** What the card shows for each invitee, in the same order, as `inviteeLabels` of a new meeting. Absent on cards posted before names. */
    inviteeLabels: z.array(z.string()).max(MAX_MEETING_INVITEES * 2).optional(),
    /** Set when the card is posted outside the meeting's own chat and the asker's private chat: it shows a count only. */
    hideInvitees: z.literal(true).optional(),
    /** Set when Google did not return the whole guest list: the card then names no one and says everyone invited is told. */
    partialInvitees: z.literal(true).optional(),
  }).superRefine(checkInviteeLabels),
]);

export type ActionPayload = z.infer<typeof payloadSchema>;

export type DeletePayload = Extract<ActionPayload, { kind: 'delete_tasks' }>;
export type DeleteTarget = DeletePayload['tasks'][number];
export type DeletionOutcome = NonNullable<DeletePayload['outcomes']>[number];

/** What goes with a deleted task, in the words of the app's question: the parts by their people, then any other sub-task. */
function goesWith({ subTasks, parts = [] }: DeleteTarget): string {
  const others = (count: number): string => (count === 0 ? '' : count === 1 ? 'Its sub-task goes too.' : `Its ${count} sub-tasks go too.`);
  if (parts.length === 0) return others(subTasks);
  return [`${parts.length} ${parts.length === 1 ? 'part' : 'parts'}: ${parts.map((name) => shown(name)).join(', ')}.`, others(Math.max(0, subTasks - parts.length))].filter(Boolean).join(' ');
}

const deleteQuestion = ({ tasks }: DeletePayload): string => (tasks.length === 1 ? `Delete "${shown(tasks[0]!.title, MAX_TITLE_ON_CARD)}"?` : `Delete ${tasks.length} tasks?`);

/** Why a task of a delete card is not as asked, for its line. */
const DELETE_WORDS: Readonly<Record<DeletionOutcome['state'], string>> = {
  done: 'Deleted',
  parts: 'Deleted, but not every part',
  gone: 'Already deleted',
  changed: 'Changed meanwhile, left as it is',
  limit: 'Daily limit of 10 deletions reached',
  refused: 'You cannot delete this task, ask your executive',
  hidden: 'This task has parts you cannot see, so it cannot be deleted here',
  failed: 'Linear did not answer, not deleted',
  unsure: 'Couldn’t confirm, it may be deleted',
  restored: 'Restored',
  restored_parts: 'Restored, but not every part',
  kept: 'Couldn’t restore it',
};

const deletionWords = ({ state, failed }: DeletionOutcome): string =>
  failed === undefined || failed.length === 0 ? DELETE_WORDS[state] : `${DELETE_WORDS[state]} (${failed.map((name) => shown(name)).join(', ')})`;

/** A linear_batch card. */
export type BatchPayload = Extract<ActionPayload, { kind: 'linear_batch' }>;

/** One step of a linear_batch card, as the card and the press show it. */
export type BatchStep = BatchPayload['steps'][number];

/** Whether a list gives some of its new tasks to people: one without a person then says so, since the asker may have named one. */
const givesOwners = ({ steps }: BatchPayload): boolean => steps.some((step) => step.action === 'create' && step.assigneeName !== null);

/** The single-change payload one batch step runs as at the press: the same checks and the same Linear call as its own card. */
export function stepPayload(askerName: string, step: BatchStep): Extract<ActionPayload, { kind: 'create_issue' | 'update_issue' | 'add_comment' }> {
  switch (step.action) {
    case 'create': {
      const { action: _action, made: _made, ...fields } = step;
      return { kind: 'create_issue', askerName, ...fields };
    }
    case 'update': {
      const { action: _action, ...fields } = step;
      return { kind: 'update_issue', askerName, ...fields };
    }
    case 'comment': {
      const { action: _action, ...fields } = step;
      return { kind: 'add_comment', askerName, ...fields };
    }
  }
}

/** Whether a press of this card makes a main task with parts: one left to make alone, by leaving the others out, is a plain task. */
export function hasMainTask(payload: BatchPayload): boolean {
  return payload.main !== undefined && (payload.main.made !== undefined || stepsToRun(payload).length > 1);
}

/** The names of the people whose part is not made yet, of the steps the press runs. */
export const missingNames = (payload: BatchPayload): string[] =>
  payload.steps.flatMap((step, index) => (step.action !== 'create' || step.made !== undefined || isLeftOut(payload, index) || step.assigneeName === null ? [] : [shown(step.assigneeName)]));

/** The main task of a card of one task for several people: what its steps share, for nobody. */
export function mainTaskPayload({ askerName, steps, main }: BatchPayload): Extract<ActionPayload, { kind: 'create_issue' }> {
  const { action: _action, made: _made, ...fields } = steps.find((step) => step.action === 'create')!;
  return { kind: 'create_issue', askerName, ...fields, assigneeId: null, assigneeName: null, writeId: main?.writeId };
}

/** One person's part of that task: the title, the day, the person and the labels, which say who may see it, below the main task, which holds the rest. */
export function partPayload(askerName: string, step: Extract<BatchStep, { action: 'create' }>, parentId: string | undefined): Extract<ActionPayload, { kind: 'create_issue' }> {
  const { action: _action, made: _made, description: _description, sourceUrl: _sourceUrl, priority: _priority, ...fields } = step;
  return { kind: 'create_issue', askerName, ...fields, description: null, ...(parentId === undefined ? {} : { parentId }) };
}

/** Whether the asker left out the step at this index (counted from 0) at the press. */
export function isLeftOut(payload: BatchPayload, index: number): boolean {
  return payload.leftOut?.includes(index + 1) === true;
}

/** The steps of a linear_batch card the press runs: all but those the asker left out. */
export function stepsToRun(payload: BatchPayload): BatchStep[] {
  return payload.steps.filter((_, index) => !isLeftOut(payload, index));
}

/** Whether these step numbers, counted from 1, name steps of this card, each once. */
export function namesSteps(payload: ActionPayload, numbers: readonly number[]): boolean {
  return payload.kind === 'linear_batch' && new Set(numbers).size === numbers.length && numbers.every((step) => Number.isInteger(step) && step >= 1 && step <= payload.steps.length);
}

/** What happened to one step of a linear_batch card when the press ran it. */
export interface IssuesItemResult {
  /**
   * `unknown`: the change was sent and Linear's answer was lost, so it may have landed; it is never sent again.
   * `not_run`: the run stopped before it. `left_out`: the asker chose at the press not to run it.
   */
  state: 'done' | 'failed' | 'unknown' | 'not_run' | 'left_out';
  /** Why an officer's step was refused at the press, when it was. */
  note?: LinearNote;
  /** The step repeated an earlier request, and its issue or comment was found in Linear instead of made again. */
  found?: FoundNote;
  /** The key and page of the issue a create step made. */
  identifier?: string;
  url?: string;
}

/** A poll or pin: an action done in the chat of its card. */
export type ChatActionPayload = Extract<ActionPayload, { kind: 'create_poll' | 'close_poll' | 'pin_message' | 'unpin_message' }>;

export function isChatAction(payload: ActionPayload): payload is ChatActionPayload {
  return payload.kind === 'create_poll' || payload.kind === 'close_poll' || payload.kind === 'pin_message' || payload.kind === 'unpin_message';
}

/** A Notion write. */
export type NotionActionPayload = Extract<ActionPayload, { kind: 'notion_create_page' | 'notion_append' | 'notion_remove_text' | 'notion_change_text' | 'notion_update_property' }>;

export function isNotionAction(payload: ActionPayload): payload is NotionActionPayload {
  return NOTION_WRITE_TOOLS.has(payload.kind as ToolName);
}

/** A meeting card: schedule, change or cancel. */
export type MeetingActionPayload = Extract<ActionPayload, { kind: 'meeting_create' | 'meeting_update' | 'meeting_cancel' }>;

export const MEETING_KINDS: readonly string[] = ['meeting_create', 'meeting_update', 'meeting_cancel'];

/** The card that sends an idea to the developer; any tier of Rais may press it. */
export const IDEA_KINDS: readonly string[] = ['send_idea'];

export function isMeetingAction(payload: ActionPayload): payload is MeetingActionPayload {
  return MEETING_KINDS.includes(payload.kind);
}

/** A card stored as update_issues before linear_batch replaced it, as the linear_batch card of the same update steps. */
function upgradeStored(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  const stored = value as { kind?: unknown; askerName?: unknown; items?: unknown };
  if (stored.kind !== 'update_issues' || !Array.isArray(stored.items)) return value;
  return {
    kind: 'linear_batch',
    askerName: stored.askerName,
    steps: stored.items.map((item: unknown) => (typeof item === 'object' && item !== null ? { action: 'update', ...item } : item)),
  };
}

export function parsePayload(value: unknown): ActionPayload | null {
  const result = payloadSchema.safeParse(upgradeStored(value));
  return result.success ? result.data : null;
}

/** The Linear identifier an action is about; null for a new issue, a saved fact, a forgotten message and a register change. */
export function payloadIdentifier(payload: ActionPayload): string | null {
  switch (payload.kind) {
    case 'create_issue':
    case 'linear_invite':
    case 'linear_remove':
    case 'linear_suspend':
    case 'linear_reactivate':
    case 'linear_cancel_invite':
    case 'save_fact':
    case 'forget_message':
    case 'update_person':
    case 'linear_batch':
    case 'notion_create_page':
    case 'notion_append':
    case 'notion_remove_text':
    case 'notion_change_text':
    case 'notion_update_property':
    case 'create_poll':
    case 'close_poll':
    case 'pin_message':
    case 'unpin_message':
    case 'chat_reminder':
    case 'save_routine':
    case 'ask_people':
    case 'withdraw_question':
    case 'status_round':
    case 'invite_person':
    case 'change_invite':
    case 'person_left':
    case 'send_idea':
    case 'meeting_create':
    case 'meeting_update':
    case 'meeting_cancel':
      return null;
    case 'delete_tasks':
      return payload.tasks.length === 1 ? payload.tasks[0]!.identifier : null;
    default:
      return payload.identifier;
  }
}

/** Where a saved fact comes from, as a card or a search result shows it: the chat and the date and time in Berlin. */
export function factSource(chatId: number, chatTitle: string | null, date: Date): string {
  const chat = chatTitle === null ? (chatId > 0 ? 'a private chat' : 'a group') : shown(chatTitle);
  return `${chat}, ${Number.isNaN(date.getTime()) ? 'unknown date' : cardDateTime(date)}`;
}

/** The title of an existing issue as a link when its page is known, with its identifier in code. */
function issueLine(ref: { identifier: string; title: string; url?: string | undefined; owner?: string | undefined }): string {
  const title = escapeHtml(shown(ref.title, MAX_TITLE_ON_CARD));
  const url = ref.url === undefined ? null : safeUrl(ref.url);
  const label = url === null ? title : `<a href="${escapeHtml(url)}">${title}</a>`;
  const owner = ref.owner === undefined ? '' : `\nAssigned to ${escapeHtml(shown(ref.owner))}`;
  return `${label} <code>${escapeHtml(shown(ref.identifier, 32))}</code>${owner}`;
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
  /** A Telegram list card: the header is a plain line the rest follows at once, not a bold one with a blank line. */
  list?: boolean;
}

export type RoutinePayload = Extract<ActionPayload, { kind: 'save_routine' }>;

/** What a routine card is about: "/monday" for a skill, else the title. */
const routineName = ({ skill, title }: RoutinePayload): string => (skill === null ? title : `/${skill.name}`);

/** The times of a routine card, each with what it was when the card changes it: "Daily 7:30 (was Daily 8:00)". */
function routineLines({ days, minuteOfDay, quiet, before }: RoutinePayload): string[] {
  const times = shortTimes(days, minuteOfDay);
  const old = before && shortTimes(before.days, before.minuteOfDay);
  return [`${times}${was(old === times ? undefined : old)}`, ...(quiet ? [ONLY_WHEN_IT_MATTERS] : before?.quiet === true ? ['Every time'] : [])];
}

/** A routine card as the form of the app takes it, in the shape of the `routines` call. */
export interface RoutineCard {
  /** The routine it changes, "brief" for the morning brief; null for a new one. */
  id: string | null;
  kind: 'own' | 'skill' | 'brief';
  title: string | null;
  text: string | null;
  skill: { id: string; name: string } | null;
  days: readonly number[];
  time: string;
  quiet: boolean;
}

export const routineCard = ({ of, routineId, skill, title, text, days, minuteOfDay, quiet }: RoutinePayload): RoutineCard => ({
  id: of === 'brief' ? 'brief' : routineId,
  kind: of,
  title: of === 'own' ? title : null,
  text: of === 'own' ? text : null,
  skill,
  days,
  time: clockTime(minuteOfDay),
  quiet,
});

/** Where a card is read. Only a list of Linear changes is worded differently in the two. */
type CardSurface = 'telegram' | 'app';

/** A meeting start as the card shows it, with the UK time beside it for a UK meeting, or a marker when the stored instant is unreadable. */
function meetingStart(iso: string, uk: boolean): string {
  const start = new Date(iso);
  return Number.isNaN(start.getTime()) ? 'unknown time' : cardDateTime(start, uk);
}

function meetingWhen(payload: { startAt: string; durationMin: number; ukTime?: true | undefined }): string {
  return `${meetingStart(payload.startAt, payload.ukTime === true)} · ${payload.durationMin} minutes`;
}

/** Invitee emails in full, or a plain none. */
function emailList(emails: readonly string[]): string {
  return emails.length === 0 ? 'none' : emails.join(', ');
}

/** The invitees as the card shows them: the labels when there is one per email, else the emails. Labels reading `OUTSIDE_GUEST` are counted together, after the names. */
function inviteeList(emails: readonly string[], labels: readonly string[] | undefined): string {
  if (labels === undefined || labels.length !== emails.length) return emailList(emails);
  const named = labels.filter((label) => label !== OUTSIDE_GUEST);
  const outside = labels.length - named.length;
  return emailList(outside === 0 ? named : [...named, outside === 1 ? OUTSIDE_GUEST : `${outside} guests outside the register`]);
}

/** How many people are invited, for a card that must not show their emails. */
function inviteeTally(count: number): string {
  return count === 0 ? 'none' : `${count} ${count === 1 ? 'person' : 'people'}`;
}

function quote(text: string): string {
  return `<blockquote>${escapeHtml(textBlock(text))}</blockquote>`;
}

/** A quote of lines of a page, whose emoji and words stay joined as they are there. */
const joinedQuote = (text: string): string => `<blockquote>${escapeHtml(joinedTextBlock(text))}</blockquote>`;

/** A line of a Notion page as a card or memory shows it: whole, an address in it masked. */
export const shownNotionLine = (text: string): string => lineAddresses(text).shown;

type RemovalPayload = Extract<ActionPayload, { kind: 'notion_remove_text' }>;

/** A line of a removal as the card names it; `short` cuts the words, never what is said about them. */
const removalLine = ({ text, equal }: RemovalPayload['blocks'][number], short = false): string =>
  `${short ? shown(shownNotionLine(text), 80) : shownNotionLine(text)}${equal === undefined ? '' : ` (the last of ${equal} equal lines)`}`;

export const removedLines = (blocks: RemovalPayload['blocks']): string => blocks.map((block) => removalLine(block)).join('\n');

/** Which lines of a removal that stopped half way are gone and which are not, as HTML. */
function partlyRemoved({ blocks, partly }: RemovalPayload): string {
  if (partly === undefined) return notionStatus.partial;
  const lines = blocks.map((block) => removalLine(block, true));
  const rest = lines.slice(partly.gone);
  const unconfirmed = partly.unclear ? (rest.shift() ?? null) : null;
  return escapeHtml(notionRemovedInPart(lines.slice(0, partly.gone), unconfirmed, rest));
}

/** What a Notion card that landed in part says of it. */
const partialLine = (payload: ActionPayload): string => (payload.kind === 'notion_remove_text' ? partlyRemoved(payload) : notionStatus.partial);

const changedLines = (payload: Extract<ActionPayload, { kind: 'notion_change_text' }>): string => `Before: ${shownNotionLine(payload.block.text)}\nAfter: ${shownNotionLine(payload.after)}`;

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

const labelWord = (names: readonly string[]): string => (names.length === 1 ? 'label' : 'labels');

/** The old value of a change, after the new one; nothing when none is known. */
const was = (before: string | undefined): string => (before === undefined ? '' : ` (was ${before})`);

const stateChange = ({ stateName = '', stateNameBefore }: IssueChangeFields): string => `Move to ${shown(stateName)}${was(stateNameBefore && shown(stateNameBefore))}`;

const dueChange = ({ dueDate = null, dueDateBefore }: IssueChangeFields, today: string | undefined): string =>
  `${dueDate === null ? 'Remove due date' : `Move due date to ${dayLabel(dueDate, today)}`}${was(dueDateBefore && dayLabel(dueDateBefore, today))}`;

const assigneeChange = ({ assigneeName, assigneeNameBefore }: IssueChangeFields): string =>
  `${assigneeName == null ? 'Remove assignee' : `Assign to ${shown(assigneeName)}`}${was(assigneeNameBefore && shown(assigneeNameBefore))}`;

/** On a change of the main task of a task for several people. */
const TO_PARTS = 'Goes to all open parts';
const withParts = (line: string, { toParts }: { toParts?: true | undefined }): string => (toParts ? `${line}\n${TO_PARTS}` : line);

/** The change rows of one issue update, in the order the card shows them. */
function updateChangeLines(change: IssueChangeFields, today?: string): string[] {
  const lines: string[] = [];
  if (change.newTitle !== undefined) lines.push(`Rename to ${shown(change.newTitle, MAX_TITLE_CHARS)}`);
  if (change.addedLabelNames && change.addedLabelNames.length > 0) lines.push(`Add ${labelWord(change.addedLabelNames)} ${change.addedLabelNames.map((name) => shown(name, MAX_LABEL_NAME_CHARS)).join(', ')}`);
  if (change.removedLabelNames && change.removedLabelNames.length > 0) lines.push(`Remove ${labelWord(change.removedLabelNames)} ${change.removedLabelNames.map((name) => shown(name, MAX_LABEL_NAME_CHARS)).join(', ')}`);
  if (change.stateName !== undefined) lines.push(stateChange(change));
  if (change.dueDate !== undefined) lines.push(dueChange(change, today));
  if (change.assigneeId !== undefined) lines.push(assigneeChange(change));
  if (change.priority !== undefined) lines.push(priorityRow(change.priorityBefore, change.priority));
  if (change.toParts) lines.push(TO_PARTS);
  return lines;
}

/** The identifier of an existing issue on a step line, as a link to its page when the link is safe, then the title it had at the proposal. */
function stepIssue(ref: { identifier: string; title: string; url?: string | undefined; owner?: string | undefined }, bold = false): string {
  const identifier = escapeHtml(shown(ref.identifier, 32));
  const url = ref.url === undefined ? null : safeUrl(ref.url);
  const owner = ref.owner === undefined ? '' : ` (assigned to ${escapeHtml(shown(ref.owner))})`;
  const title = escapeHtml(shown(redactEmails(ref.title), MAX_TITLE_ON_CARD));
  return `${url === null ? identifier : `<a href="${escapeHtml(url)}">${identifier}</a>`}${title === '' ? '' : ` ${bold ? `<b>${title}</b>` : title}`}${owner}`;
}

/**
 * One step of a linear_batch card in the app, escaped HTML: what it does, to which issue
 * or new title, for whom and by when, then everything else it writes. A
 * create step's description and a comment follow in full in a quote, as on
 * their single-change cards.
 */
function batchStepLine(askerName: string, step: BatchStep, today: string | undefined, owned: boolean): string {
  switch (step.action) {
    case 'create': {
      const facts = [
        shown(step.title, MAX_TITLE_ON_CARD),
        step.assigneeName === null ? (owned ? 'nobody assigned' : null) : shown(step.assigneeName),
        step.dueDate === null ? null : `due ${dayLabel(step.dueDate, today)}`,
        step.stateName ? `column ${shown(step.stateName)}` : null,
        step.priority ? `priority ${priorityLabel(step.priority) ?? String(step.priority)}` : null,
        step.labelNames && step.labelNames.length > 0 ? `${labelWord(step.labelNames)} ${step.labelNames.map((name) => shown(name, MAX_LABEL_NAME_CHARS)).join(', ')}` : null,
        step.sourceUrl ? 'from the replied message' : null,
      ].filter((fact): fact is string => fact !== null);
      const team = `${step.teamWorkspace ? `${workspaceShown(step.teamWorkspace)}: ` : ''}${shown(step.teamName)}`;
      const line = escapeHtml(`Create in ${team}: ${facts.join(', ')}`);
      return step.description ? `${line}\n${quote(step.description)}` : line;
    }
    case 'update': {
      const changes = updateChangeLines(step, today).map((line) => line.charAt(0).toLowerCase() + line.slice(1));
      return `${stepIssue(step)}: ${escapeHtml(changes.length === 0 ? 'no change' : changes.join(', '))}`;
    }
    case 'comment':
      return `Comment on ${stepIssue(step)}:\n${quote(commentText(askerName, step.body))}`;
  }
}

type CreateStep = Extract<BatchStep, { action: 'create' }>;

const isCreate = (step: BatchStep): step is CreateStep => step.action === 'create';

/** A task's due date as a Telegram list card says it, with its weekday: "Sun 27 Dec". */
function taskDay(date: string, today: string | undefined): string {
  const at = new Date(`${date}T00:00:00Z`);
  const label = dayLabel(date, today);
  return Number.isNaN(at.getTime()) ? label : `${at.toUTCString().slice(0, 3)} ${label}`;
}

/** What a new task writes beyond its title, team, owner and date. */
function extraFacts(step: CreateStep): string[] {
  return [
    step.stateName ? `column ${shown(step.stateName)}` : null,
    step.priority ? `priority ${priorityLabel(step.priority) ?? String(step.priority)}` : null,
    step.labelNames && step.labelNames.length > 0 ? `${labelWord(step.labelNames)} ${step.labelNames.map((name) => shown(name, MAX_LABEL_NAME_CHARS)).join(', ')}` : null,
    step.sourceUrl ? 'from the replied message' : null,
  ].filter((fact): fact is string => fact !== null);
}

/** The team of a new task, with its workspace only when another workspace has a team of the same name. */
const teamOf = ({ teamName, teamWorkspace, teamNameShared }: CreateStep): string =>
  teamNameShared && teamWorkspace ? `${workspaceShown(teamWorkspace)}: ${shown(teamName)}` : shown(teamName);

/** Everything two new tasks must share to read as one task for several people; the board, and with it the column, may differ. */
const taskKey = (step: CreateStep): string =>
  JSON.stringify([step.title, step.description, step.dueDate, step.priority ?? 0, [...(step.labelIds ?? [])].sort(), step.sourceUrl ?? null]);

const onOneBoard = (steps: readonly CreateStep[]): boolean => steps.every((step) => step.teamId === steps[0]!.teamId);

/** Whether these steps are made as one main task with a part for each person: one team, and every step a person's. */
export function isTaskWithParts(steps: readonly BatchStep[]): boolean {
  return isOneTaskForPeople(steps) && onOneBoard(steps) && steps.every((step) => step.assigneeId !== null);
}

/** Whether a list is the same new task for different people: all but the owner equal, somebody named and nobody twice. */
function isOneTaskForPeople(steps: readonly BatchStep[]): steps is CreateStep[] {
  if (steps.length < 2 || !steps.every(isCreate)) return false;
  const owners = steps.flatMap((step) => (step.assigneeId === null ? [] : [step.assigneeId]));
  const key = taskKey(steps[0]!);
  if (owners.length === 0 || new Set(owners).size !== owners.length || !steps.every((step) => taskKey(step) === key)) return false;
  // Two columns on one board are two different tasks.
  if (steps.some((step) => steps.some((other) => other.teamId === step.teamId && other.stateName !== step.stateName))) return false;
  // One person has an account of their own in each workspace, so across boards the names tell people apart.
  const names = steps.flatMap((step) => (step.assigneeName === null ? [] : [step.assigneeName]));
  return onOneBoard(steps) || new Set(names).size === names.length;
}

const folded = (text: string): string => expandableQuote(escapeHtml(textBlock(text)));

/**
 * One step of a Telegram list card, escaped HTML: its number and title in bold, a line of its facts, and its
 * description or comment folded. A step that is not a new task, or one among such steps, starts with its verb.
 */
function listStep(askerName: string, step: BatchStep, today: string | undefined, facts: (step: CreateStep) => string[], verb: boolean): string[] {
  switch (step.action) {
    case 'create':
      return [
        `${verb ? 'Create ' : ''}<b>${escapeHtml(shown(step.title, MAX_TITLE_ON_CARD))}</b>`,
        escapeHtml(facts(step).join(' · ')),
        ...(step.description ? [folded(step.description)] : []),
      ];
    case 'update': {
      const changes = updateChangeLines(step, today);
      return [`Change ${stepIssue(step, true)}`, escapeHtml(changes.length === 0 ? 'No change' : changes.join(' · '))];
    }
    case 'comment':
      return [`Comment on ${stepIssue(step, true)}`, folded(commentText(askerName, step.body))];
  }
}

/**
 * A list of Linear changes as Telegram shows it, saying once what all its steps share. The same new task for
 * several people is one title with their names; anything else is numbered. The layout and the counts come from
 * every step, so each page of a long card reads the same way.
 */
function listCardParts(payload: BatchPayload, today: string | undefined, page: BatchPage | undefined): CardParts {
  const { steps } = payload;
  const from = page?.from ?? 0;
  const card = (heading: string, lines: (string | null)[]): CardParts => ({
    header: `${heading}${page !== undefined && page.pages > 1 ? updateIssuesStatus.cardPage(page.index + 1, page.pages) : ''}`,
    issue: [...lines.filter((line): line is string => line !== null), ...notIncludedLines(payload)].join('\n'),
    detail: null,
    block: null,
    list: true,
  });

  if (payload.main?.tried === true && steps.every(isCreate)) {
    const task = steps[0]!;
    const made = payload.main.made;
    const due = task.dueDate === null ? 'no date' : `due ${taskDay(task.dueDate, today)}`;
    return card(made === undefined ? 'The task was not made' : `Not everyone has ${escapeHtml(shown(made.identifier, 32))}`, [
      `<b>${escapeHtml(shown(task.title, MAX_TITLE_ON_CARD))}</b>`,
      escapeHtml([teamOf(task), due].join(' · ')),
      `Missing: ${escapeHtml(missingNames(payload).join(', '))}`,
    ]);
  }

  if (isOneTaskForPeople(steps)) {
    const task = steps[0]!;
    const named = steps.filter((step) => step.assigneeName !== null).length;
    const nobody = steps.length - named;
    const namesOf = (of: readonly CreateStep[]): string => of.flatMap((step) => (step.assigneeName === null ? [] : [shown(step.assigneeName)])).join(', ');
    const onPage = steps.slice(from, page?.to);
    const together = onOneBoard(steps);
    const boards = [...new Set(onPage.map((step) => step.teamId))].map((board) => onPage.filter((step) => step.teamId === board));
    // Read from every step, so each page of a long card reads the same way.
    const oneColumn = steps.every((step) => step.stateName === task.stateName);
    const columnOf = ({ stateName }: CreateStep): string => (oneColumn || !stateName ? '' : ` · column ${escapeHtml(shown(stateName))}`);
    const people = together
      ? [namesOf(onPage)].filter((names) => names !== '').map(escapeHtml)
      : ['', ...boards.map((of) => `<b>${escapeHtml(teamOf(of[0]!))}:</b> ${escapeHtml(namesOf(of) || 'nobody assigned')}${columnOf(of[0]!)}`)];
    const due = task.dueDate === null ? 'no date' : `due ${taskDay(task.dueDate, today)}`;
    return card(`New task for ${named} ${named === 1 ? 'person' : 'people'}`, [
      `<b>${escapeHtml(shown(task.title, MAX_TITLE_ON_CARD))}</b>`,
      escapeHtml([...(together ? [teamOf(task)] : []), due, ...extraFacts(oneColumn ? task : { ...task, stateName: undefined })].join(' · ')),
      ...people,
      new Set(steps.map((step) => step.teamWorkspace ?? null)).size > 1 ? 'Different Linear workspaces, so each person gets a task of their own' : null,
      nobody === 0 ? null : `⚠️ ${nobody} ${nobody === 1 ? 'task has' : 'tasks have'} nobody assigned`,
      task.description ? folded(task.description) : null,
    ]);
  }

  const creates = steps.filter(isCreate);
  const onlyCreates = creates.length === steps.length;
  const sharedTeam = onlyCreates && creates.every((step) => step.teamId === creates[0]!.teamId) ? teamOf(creates[0]!) : null;
  const sharedExtras = onlyCreates ? extraFacts(creates[0]!).filter((fact) => creates.every((step) => extraFacts(step).includes(fact))) : [];
  const shared = [...(sharedTeam === null ? [] : [sharedTeam]), ...sharedExtras];
  const owned = givesOwners(payload);
  const facts = (step: CreateStep): string[] => [
    ...(step.assigneeName === null ? (owned ? ['nobody assigned'] : []) : [shown(step.assigneeName)]),
    step.dueDate === null ? 'no date' : taskDay(step.dueDate, today),
    ...(sharedTeam === null ? [teamOf(step)] : []),
    ...extraFacts(step).filter((fact) => !sharedExtras.includes(fact)),
  ];
  const noun = onlyCreates ? 'new task' : 'Linear change';
  return card(`${steps.length} ${noun}${steps.length === 1 ? '' : 's'}`, [
    shared.length === 0 ? null : escapeHtml(shared.join(' · ')),
    ...steps.slice(from, page?.to).flatMap((step, index) => {
      const [title, ...rest] = listStep(payload.askerName, step, today, facts, !onlyCreates);
      return [`${from + index + 1}. ${title}`, ...rest];
    }),
  ]);
}

function cardParts(payload: ActionPayload, today?: string, page?: BatchPage, surface: CardSurface = 'telegram'): CardParts {
  switch (payload.kind) {
    case 'set_due_date':
      return {
        header: withParts(dueChange(payload, today), payload),
        issue: issueLine(payload),
        detail: null,
        block: null,
      };
    case 'set_state':
      return { header: withParts(stateChange(payload), payload), issue: issueLine(payload), detail: null, block: null };
    case 'assign':
      return {
        header: assigneeChange(payload),
        issue: issueLine(payload),
        detail: null,
        block: null,
      };
    case 'update_issue':
      return { header: updateChangeLines(payload, today).join('\n'), issue: issueLine(payload), detail: null, block: null };
    case 'linear_batch': {
      if (surface === 'telegram') return listCardParts(payload, today, page);
      const owned = givesOwners(payload);
      return {
        header: `${payload.steps.length} Linear ${payload.steps.length === 1 ? 'change' : 'changes'}`,
        issue: [...payload.steps.map((step, index) => `${index + 1}. ${batchStepLine(payload.askerName, step, today, owned)}`), ...notIncludedLines(payload)].join('\n'),
        detail: null,
        block: null,
      };
    }
    case 'add_comment':
      return { header: 'Comment', issue: issueLine(payload), detail: null, block: quote(commentText(payload.askerName, payload.body)) };
    case 'linear_remove':
    case 'linear_suspend':
    case 'linear_reactivate':
    case 'linear_cancel_invite':
      return { header: PEOPLE_HEADERS[payload.kind], issue: escapeHtml(shown(payload.personLabel, 120)), detail: escapeHtml(peopleCardLines(payload).join('\n')), block: null };
    case 'linear_invite': {
      if (payload.further !== undefined) {
        const places = invitePlaces(payload);
        return {
          header: places.every(({ userId }) => userId !== null) ? 'Add in Linear' : 'Invite to Linear',
          issue: escapeHtml(shown(payload.personLabel, 120)),
          detail: escapeHtml([...places.map((place) => `${inviteWorkspace(place)}: ${invitePlaceText(place)}`), ...(payload.notes ?? [])].join('\n')),
          block: null,
        };
      }
      const rows = [
        payload.workspace === null ? null : `Workspace: ${workspaceShown(payload.workspace)}`,
        payload.teamName === null ? null : `Team: ${shown(payload.teamName)}`,
        payload.projectName === null ? null : `Project: ${shown(payload.projectName)}`,
        payload.userId === null ? `Role: ${payload.role}` : null,
        ...(payload.notes ?? []),
      ].filter((row): row is string => row !== null);
      return {
        header: payload.userId === null ? 'Invite to Linear' : 'Add in Linear',
        issue: escapeHtml(shown(payload.personLabel, 120)),
        detail: rows.length === 0 ? null : escapeHtml(rows.join('\n')),
        block: null,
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
    case 'notion_remove_text':
      return { header: 'Remove from a Notion page', issue: notionLine(payload), detail: escapeHtml(payload.workspace), block: joinedQuote(removedLines(payload.blocks)) };
    case 'notion_change_text':
      return { header: 'Change text on a Notion page', issue: notionLine(payload), detail: escapeHtml(payload.workspace), block: joinedQuote(changedLines(payload)) };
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
      const when = Number.isNaN(due.getTime()) ? 'unknown time' : cardDateTime(due);
      const title = (payload.chatTitle === null || payload.chatTitle === undefined ? '' : shown(payload.chatTitle)) || 'this chat';
      return {
        header: 'Set a reminder',
        issue: escapeHtml(singleLine(payload.text)),
        detail: escapeHtml([when, ...(payload.repeat === 'none' ? [] : [`Repeats ${payload.repeat}`]), `In ${title}`].join('\n')),
        block: null,
      };
    }
    case 'save_routine': {
      const lines = routineLines(payload).join('\n');
      const text = payload.text === null ? null : textBlock(payload.text);
      return { header: singleLine(routineName(payload)), issue: escapeHtml(text ?? lines), detail: text === null ? null : `\n${escapeHtml(lines)}`, block: null };
    }
    case 'ask_people':
      return {
        header: questionCopy.label,
        issue: escapeHtml(textBlock(payload.text)),
        detail: escapeHtml(questionFacts(payload).map(({ label, value }) => (label === 'To' ? `To ${value}` : `${label}: ${value}`)).join('\n')),
        block: (payload.leftOut ?? []).length === 0 ? null : escapeHtml((payload.leftOut ?? []).map(questionLeftOut).join('\n')),
      };
    case 'remind_task':
      return { header: nudgeCopy.header, issue: escapeHtml(singleLine(payload.line)), detail: null, block: (payload.notes ?? []).length === 0 ? null : escapeHtml((payload.notes ?? []).join('\n')) };
    case 'withdraw_question':
      return { header: withdrawCard.header, issue: escapeHtml(textBlock(payload.text)), detail: escapeHtml(withdrawCard.note), block: null };
    case 'delete_tasks': {
      const [first] = payload.tasks;
      const goes = (task: DeleteTarget): string[] => (goesWith(task) === '' ? [] : [escapeHtml(goesWith(task))]);
      // The header names the one task, so its line is the number alone.
      if (payload.tasks.length === 1) return { header: deleteQuestion(payload), issue: `<code>${escapeHtml(shown(first!.identifier, 32))}</code>`, detail: goes(first!).join('') || null, block: null };
      return { header: deleteQuestion(payload), issue: payload.tasks.flatMap((task) => [issueLine(task), ...goes(task)]).join('\n'), detail: null, block: null };
    }
    case 'status_round':
      return { header: statusRoundCard.header, issue: escapeHtml(statusRoundLines(payload).join('\n')), detail: escapeHtml(statusRoundCard.note), block: null };
    case 'invite_person':
    case 'change_invite':
      return { header: inviteHeader(payload), issue: escapeHtml(singleLine(payload.firstName)), detail: escapeHtml(inviteLines(payload, today).join('\n')), block: null };
    case 'person_left':
      return { header: payload.title, issue: escapeHtml(singleLine(payload.name)), detail: escapeHtml([payload.place, ...payload.facts.map((row) => `${row.label}: ${factText(row)}`)].join('\n')), block: null };
    case 'send_idea':
      return {
        header: `Send this ${payload.about} to the developer?`,
        issue: escapeHtml(singleLine(payload.title)),
        detail: null,
        block: quote(payload.summary),
      };
    case 'meeting_create':
      return {
        header: 'Schedule a meeting',
        issue: escapeHtml(singleLine(payload.title)),
        detail: escapeHtml(
          [
            meetingWhen(payload),
            payload.invitees.length === 0 ? 'No one is invited.' : `Invitees: ${inviteeList(payload.invitees, payload.inviteeLabels)}`,
            ...(payload.groupNotes ?? []),
            ...(payload.meetLink === undefined ? [] : [`Meet link: ${payload.meetLink}`, "The room's host decides who gets in."]),
          ].join('\n'),
        ),
        block: payload.description === null || payload.description === '' ? null : quote(payload.description),
      };
    case 'meeting_update': {
      const rows: string[] = [];
      if (payload.newTitle !== undefined) rows.push(`Title: ${singleLine(payload.title)} → ${singleLine(payload.newTitle)}`);
      if (payload.newStartAt !== undefined) rows.push(`Start: ${meetingStart(payload.startAt, payload.ukTime === true)} → ${meetingStart(payload.newStartAt, payload.ukTime === true)}`);
      if (payload.newDurationMin !== undefined) rows.push(`Duration: ${payload.durationMin} → ${payload.newDurationMin} minutes`);
      if (payload.addInvitees.length > 0) rows.push(`Add: ${inviteeList(payload.addInvitees, payload.addLabels)}`);
      if (payload.removeInvitees.length > 0) rows.push(`Remove: ${inviteeList(payload.removeInvitees, payload.removeLabels)}`);
      rows.push(...(payload.groupNotes ?? []));
      return { header: 'Change a meeting', issue: escapeHtml(singleLine(payload.title)), detail: escapeHtml(rows.join('\n')), block: null };
    }
    case 'meeting_cancel':
      return {
        header: 'Cancel a meeting',
        issue: escapeHtml(singleLine(payload.title)),
        detail: escapeHtml(
          [meetingWhen(payload), payload.partialInvitees === true ? 'Everyone invited is told.' : `Invitees: ${payload.hideInvitees === true ? inviteeTally(payload.invitees.length) : inviteeList(payload.invitees, payload.inviteeLabels)}`].join('\n'),
        ),
        block: null,
      };
    case 'create_issue': {
      const facts = [payload.assigneeName === null ? null : shown(payload.assigneeName), payload.dueDate === null ? null : `due ${dayLabel(payload.dueDate, today)}`].filter(
        (fact): fact is string => fact !== null,
      );
      const priority = payload.priority ? priorityLabel(payload.priority) : null;
      const labels = payload.labelNames && payload.labelNames.length > 0 ? `Labels: ${payload.labelNames.map((name) => shown(name, MAX_LABEL_NAME_CHARS)).join(', ')}` : null;
      const fromReply = payload.sourceUrl ? 'From the replied message' : null;
      const column = payload.stateName ? `Column: ${shown(payload.stateName)}` : null;
      return {
        header: `Create issue in ${payload.teamWorkspace ? `${workspaceShown(payload.teamWorkspace)}: ` : ''}${shown(payload.teamName)}`,
        issue: escapeHtml(singleLine(payload.title)),
        detail:
          facts.length === 0 && column === null && !priority && labels === null && fromReply === null
            ? null
            : escapeHtml([facts.join(' · '), column ?? '', priority ? `Priority: ${priority}` : '', labels ?? '', fromReply ?? ''].filter((row) => row !== '').join('\n')),
        block: payload.description ? quote(payload.description) : null,
      };
    }
  }
}

const inviteHeader = (payload: InviteCardPayload): string => (payload.kind === 'invite_person' ? inviteCard.header : payload.action === 'share' ? inviteCard.again : inviteCard.withdraw);

/** Under the first name on the card of an invite: the place, the address or when it was sent, and what happens to a link there is. */
function inviteLines(payload: InviteCardPayload, today: string | undefined): string[] {
  if (payload.kind === 'invite_person') return [placeWords(payload), ...(payload.email === null ? [] : [payload.email])];
  return [placeWords(payload), `Sent ${dayLabel(berlinDate(new Date(payload.sentAt)), today)}`, payload.action === 'share' ? inviteCard.oldStops : inviteCard.stops];
}

/**
 * Whether a card may run together with others on one press. One that deletes something, writes to people or into a chat,
 * or asks a question its press answers keeps its own press.
 */
export function runsWithOthers(payload: ActionPayload): boolean {
  switch (payload.kind) {
    case 'set_due_date':
    case 'set_state':
    case 'assign':
    case 'update_issue':
    case 'create_issue':
    case 'update_person':
    case 'notion_create_page':
    case 'notion_append':
    case 'notion_update_property':
    case 'chat_reminder':
    case 'save_routine':
      return true;
    // A change that replaces a whole line takes it away, like a removal.
    case 'notion_change_text':
      return !replacesWholeLine(payload.block.text, payload.old);
    case 'linear_batch':
      return payload.steps.every((step) => step.action !== 'comment');
    case 'meeting_create':
      return payload.invitees.length === 0;
    case 'add_comment':
    case 'linear_invite':
    case 'linear_remove':
    case 'linear_suspend':
    case 'linear_reactivate':
    case 'linear_cancel_invite':
    case 'save_fact':
    case 'forget_message':
    case 'notion_remove_text':
    case 'create_poll':
    case 'close_poll':
    case 'pin_message':
    case 'unpin_message':
    case 'remind_task':
    case 'ask_people':
    case 'withdraw_question':
    case 'status_round':
    case 'invite_person':
    case 'change_invite':
    case 'person_left':
    case 'send_idea':
    case 'meeting_update':
    case 'meeting_cancel':
    case 'delete_tasks':
      return false;
  }
}

export type CardState = Exclude<keyof typeof cardStatus, 'created'>;

/** The page and key of an issue a card created. */
export interface CreatedIssue {
  url: string;
  identifier: string;
}

/**
 * The whole card as Telegram HTML for a state: the change as a bold header
 * (a plain one on a list of Linear changes), the issue, the person's own text in a quote, and the status when the card
 * has ended. Every value is escaped; `created` turns a new issue's title into
 * a link to its page. `today` is the current date in the bot's time zone; a
 * due date in another year shows its year.
 */
export function cardText(payload: ActionPayload, state: CardState, created?: CreatedIssue, today?: string, note?: CardNote, page?: BatchPage): string {
  const { header, body, status, gap } = cardSections(payload, state, created, today, note, page);
  return `${header}${gap}${body}${status === null ? '' : `\n\n${status}`}`;
}

/**
 * The card for a message Telegram refused as HTML. The status line comes
 * before the body, and a quote keeps its `> ` prefix, so the person's own text
 * can never read as the card's status.
 */
export function cardPlain(payload: ActionPayload, state: CardState, created?: CreatedIssue, today?: string, note?: CardNote, page?: BatchPage): string {
  const { header, body, status, gap } = cardSections(payload, state, created, today, note, page);
  return status === null ? `${htmlToPlain(header)}${gap}${htmlToPlain(body)}` : [header, status, body].map(htmlToPlain).join('\n\n');
}

/** Whether a card has more than one yes, as one that asks who may read a saved fact: only its buttons in Telegram offer the choice. */
export function asksWhichYes(payload: ActionPayload): boolean {
  return payload.kind === 'save_fact';
}

/**
 * A waiting card as lines of text for the Mini App, whole and without the addresses behind its links: its header first, a
 * quote with its `> ` prefix. What each action is about holds no e-mail address, except an invited address, as in `cardItems`;
 * the card in Telegram keeps the rest.
 */
export function cardLines(payload: ActionPayload, today: string): string[] {
  const { header, body } = cardSections(withoutAddresses(payload), 'pending', undefined, today, undefined, undefined, 'app');
  return htmlToPlain(`${header}\n${body}`.replace(/<\/?a\b[^>]*>/g, ''))
    .split('\n')
    .filter((line) => line.trim() !== '');
}

/** One thing a card shows about an action; `before` is the old value of a change, when it is known. */
export interface CardFact {
  label: string;
  value: string;
  before?: string;
  /** On the line of one place: what the card does there, so that the app reads it from no word of the line. */
  act?: PeoplePlaceStep['do'] | 'invite' | 'add';
}

/** One action of a card as data: what will happen, to what, and the facts that exist. Plain text. */
export interface CardItem {
  what: string;
  title: string;
  /** A description, comment or message, whole. */
  text?: string;
  facts: CardFact[];
  /** On an invite for one place: what it does there, which closes the card until its result is told. */
  act?: 'invite' | 'add';
  /** The asker left this step out at the press. */
  leftOut?: true;
}

/** A fact without a value is no fact. */
const fact = (label: string, value: string | null | undefined, before?: string | null): CardFact[] =>
  value == null || value === '' ? [] : [{ label, value, ...(before == null || before === '' ? {} : { before }) }];

const NO_VALUE = 'None';

/** A question card as the app draws and changes it: who it goes to, its files and what was left out. */
export interface QuestionCardData {
  people: { id: number; name: string }[];
  files: { key: string; name: string; kind: QuestionFile['kind']; size: number }[];
  leftOut?: string[];
}

export const questionCardData = ({ people, files, leftOut }: Extract<ActionPayload, { kind: 'ask_people' }>): QuestionCardData => ({
  people: people.map(({ userId, name }) => ({ id: userId, name: shown(name) })),
  // The app cuts a long name to the width it has; a cut here as well would end it in two marks.
  files: files.map(({ fileId, name, kind, size }) => ({ key: fileKey(fileId), name: singleLine(name), kind, size })),
  ...(leftOut === undefined ? {} : { leftOut: leftOut.map(questionLeftOut) }),
});

/** Whom a question card goes to and which files go along, by name. */
const questionFacts = ({ people, files }: Extract<ActionPayload, { kind: 'ask_people' }>): CardFact[] => [
  ...fact('To', people.map(({ name }) => shown(name)).join(', ')),
  ...fact('Files', files.map(({ name }) => shown(name, MAX_TITLE_ON_CARD)).join(', ')),
];

function labelsFact(label: string, names: readonly string[] | undefined): CardFact[] {
  return fact(label, names?.map((name) => shown(name, MAX_LABEL_NAME_CHARS)).join(', '));
}

const priorityName = (priority: number | undefined): string | undefined => (priority === undefined ? undefined : (priorityLabel(priority) ?? String(priority)));

/** A change to an issue: its title and key, then each value that changes with the one it has now. */
function issueChangeItem(ref: { identifier: string; title: string }, change: IssueChangeFields, today: string): CardItem {
  const { newTitle, stateName, stateNameBefore, dueDate, dueDateBefore, assigneeId, assigneeName, assigneeNameBefore, priority, priorityBefore } = change;
  return {
    what: 'Change a task in Linear',
    title: singleLine(ref.title),
    facts: [
      ...fact('Task', shown(ref.identifier, 32)),
      ...(newTitle === undefined ? [] : fact('Title', singleLine(newTitle), singleLine(ref.title))),
      ...labelsFact('Add labels', change.addedLabelNames),
      ...labelsFact('Remove labels', change.removedLabelNames),
      ...(stateName === undefined ? [] : fact('Status', shown(stateName), stateNameBefore && shown(stateNameBefore))),
      ...(dueDate === undefined ? [] : fact('Due', dueDate === null ? NO_VALUE : dayLabel(dueDate, today), dueDateBefore && dayLabel(dueDateBefore, today))),
      ...(assigneeId === undefined ? [] : fact('Assignee', assigneeName == null ? NO_VALUE : shown(assigneeName), assigneeNameBefore && shown(assigneeNameBefore))),
      ...fact('Priority', priorityName(priority), priorityName(priorityBefore)),
      ...fact('Parts', change.toParts ? TO_PARTS : null),
    ],
  };
}

const textOf = (text: string | null | undefined): { text?: string } => (text == null || text.trim() === '' ? {} : { text: textBlock(text) });
const joinedTextOf = (text: string): { text?: string } => (text.trim() === '' ? {} : { text: joinedTextBlock(text) });

const statusRoundLines = ({ issues }: Extract<ActionPayload, { kind: 'status_round' }>): string[] =>
  issues.map(({ identifier, title }) => `${displayIdentifier(identifier)} ${shown(redactEmails(title), MAX_TITLE_ON_CARD)}`);

/** The payload as the Mini App may show it: no e-mail address in what an action is about, whichever field of its kind names that; an invited address is shown to its asker in full. */
function withoutAddresses(payload: BatchPayload): BatchPayload;
function withoutAddresses(payload: Exclude<ActionPayload, BatchPayload>): Exclude<ActionPayload, BatchPayload>;
function withoutAddresses(payload: ActionPayload): ActionPayload;
function withoutAddresses(payload: ActionPayload): ActionPayload {
  const ruled = (title: string): string => redactEmails(singleLine(title));
  switch (payload.kind) {
    case 'linear_batch':
      return { ...payload, steps: payload.steps.map((step) => ({ ...step, title: ruled(step.title) })) };
    case 'linear_remove':
    case 'linear_suspend':
    case 'linear_reactivate':
    case 'linear_cancel_invite':
    case 'linear_invite':
      return payload;
    case 'delete_tasks':
      return { ...payload, tasks: payload.tasks.map((task) => ({ ...task, title: ruled(task.title) })) };
    case 'save_fact':
      return { ...payload, sourceChatTitle: payload.sourceChatTitle && ruled(payload.sourceChatTitle) };
    case 'forget_message':
      return { ...payload, chatTitle: payload.chatTitle && ruled(payload.chatTitle) };
    case 'update_person':
      return { ...payload, personName: ruled(payload.personName) };
    case 'notion_append':
    case 'notion_remove_text':
    case 'notion_change_text':
    case 'notion_update_property':
      return { ...payload, targetTitle: ruled(payload.targetTitle) };
    case 'create_poll':
    case 'close_poll':
      return { ...payload, question: ruled(payload.question) };
    case 'pin_message':
    case 'unpin_message':
      return { ...payload, pollQuestion: payload.pollQuestion && ruled(payload.pollQuestion) };
    case 'status_round':
      return { ...payload, issues: payload.issues.map((issue) => ({ ...issue, title: ruled(issue.title) })) };
    case 'chat_reminder':
      return { ...payload, text: ruled(payload.text) };
    // The person's own words, shown to them alone: they save what they read, or send it. An invite holds a first name,
    // which is no address, and for its asker the address they typed.
    case 'save_routine':
    case 'ask_people':
    case 'withdraw_question':
    case 'invite_person':
    case 'change_invite':
    case 'person_left':
      return payload;
    case 'remind_task':
      return { ...payload, title: ruled(payload.title), line: ruled(payload.line), ...(payload.notes === undefined ? {} : { notes: payload.notes.map(ruled) }) };
    default:
      return { ...payload, title: ruled(payload.title) };
  }
}

/** One card's action as data, with no e-mail address in a title. A list of Linear changes has one item per step, in the order of the step numbers. */
export function cardItems(payload: ActionPayload, today: string): CardItem[] {
  if (payload.kind !== 'linear_batch' || !hasMainTask(payload)) return stepItems(payload, today);
  const safe = withoutAddresses(payload);
  const task = safe.steps.find(isCreate)!;
  const named = safe.steps.flatMap((step, index) => (step.action !== 'create' || isLeftOut(safe, index) || step.assigneeName === null ? [] : [shown(step.assigneeName)]));
  return [
    {
      what: 'New task in Linear',
      title: singleLine(task.title),
      ...textOf(task.description),
      facts: [
        ...fact('Task', safe.main?.made?.identifier),
        ...(safe.main?.tried === true ? fact('Missing', missingNames(safe).join(', ')) : fact('People', named.join(', '))),
        ...fact('Due', task.dueDate === null ? null : taskDay(task.dueDate, today)),
        ...fact('Team', teamOf(task)),
        ...fact('Priority', task.priority ? priorityName(task.priority) : null),
        ...labelsFact('Labels', task.labelNames),
        ...fact('From', task.sourceUrl === undefined ? null : 'the replied message'),
      ],
    },
  ];
}

/** One item per action of a card, for a list one per step, in the order of the step numbers. */
function stepItems(payload: ActionPayload, today: string): CardItem[] {
  if (payload.kind !== 'linear_batch') return [cardItem(withoutAddresses(payload), today)];
  const owned = givesOwners(payload);
  return withoutAddresses(payload).steps.map((step, index) => ({ ...cardItem(stepPayload(payload.askerName, step), today, owned), ...(isLeftOut(payload, index) ? { leftOut: true as const } : {}) }));
}

function cardItem(payload: Exclude<ActionPayload, BatchPayload>, today: string, owned = false): CardItem {
  switch (payload.kind) {
    case 'set_due_date':
      return issueChangeItem(payload, { dueDate: payload.dueDate, dueDateBefore: payload.dueDateBefore, toParts: payload.toParts }, today);
    case 'set_state':
      return issueChangeItem(payload, { stateName: payload.stateName, stateNameBefore: payload.stateNameBefore, toParts: payload.toParts }, today);
    case 'assign':
      return issueChangeItem(payload, { assigneeId: payload.assigneeId, assigneeName: payload.assigneeName, assigneeNameBefore: payload.assigneeNameBefore }, today);
    case 'update_issue':
      return issueChangeItem(payload, payload, today);
    case 'delete_tasks': {
      const [first] = payload.tasks;
      const facts =
        payload.tasks.length === 1
          ? [...fact('Task', shown(first!.identifier, 32)), ...fact('With it', goesWith(first!) || null)]
          : payload.tasks.flatMap((task) => fact(shown(task.identifier, 32), [shown(task.title, MAX_TITLE_ON_CARD), goesWith(task)].filter(Boolean).join('. ')));
      return { what: 'Delete in Linear', title: deleteQuestion(payload), facts };
    }
    case 'add_comment':
      return { what: 'Comment in Linear', title: singleLine(payload.title), ...textOf(commentText(payload.askerName, payload.body)), facts: fact('Task', shown(payload.identifier, 32)) };
    case 'create_issue':
      return {
        what: 'New task in Linear',
        title: singleLine(payload.title),
        ...textOf(payload.description),
        facts: [
          ...fact('Team', `${payload.teamWorkspace ? `${workspaceShown(payload.teamWorkspace)}: ` : ''}${shown(payload.teamName)}`),
          ...fact('Assignee', payload.assigneeName === null ? (owned ? 'Nobody' : null) : shown(payload.assigneeName)),
          ...fact('Due', payload.dueDate === null ? null : dayLabel(payload.dueDate, today)),
          ...fact('Column', payload.stateName ? shown(payload.stateName) : null),
          ...fact('Priority', payload.priority ? priorityName(payload.priority) : null),
          ...labelsFact('Labels', payload.labelNames),
          ...fact('From', payload.sourceUrl === undefined ? null : 'the replied message'),
        ],
      };
    case 'linear_remove':
    case 'linear_suspend':
    case 'linear_reactivate':
    case 'linear_cancel_invite':
      return {
        what: PEOPLE_HEADERS[payload.kind],
        title: singleLine(payload.personLabel),
        facts: [...peoplePlaceFacts(payload), ...noteFacts(payload.notes)],
      };
    case 'linear_invite':
      if (payload.further !== undefined) {
        const places = invitePlaces(payload);
        return {
          what: places.every(({ userId }) => userId !== null) ? 'Add in Linear' : 'Invite to Linear',
          title: singleLine(payload.personLabel),
          facts: [...places.map((place) => ({ label: inviteWorkspace(place), value: invitePlaceText(place), act: place.userId === null ? ('invite' as const) : ('add' as const) })), ...noteFacts(payload.notes)],
        };
      }
      return {
        what: payload.userId === null ? 'Invite to Linear' : 'Add in Linear',
        title: singleLine(payload.personLabel),
        act: payload.userId === null ? 'invite' : 'add',
        facts: [
          ...fact('Workspace', payload.workspace === null ? null : workspaceShown(payload.workspace)),
          ...fact('Team', payload.teamName === null ? null : shown(payload.teamName)),
          ...fact('Project', payload.projectName === null ? null : shown(payload.projectName)),
          ...fact('Role', payload.userId === null ? payload.role : null),
          ...noteFacts(payload.notes),
        ],
      };
    case 'save_fact':
      return { what: 'Save to the knowledge base', title: `From ${factSource(payload.sourceChatId, payload.sourceChatTitle, new Date(payload.sourceDate))}`, ...textOf(payload.text), facts: [] };
    case 'forget_message':
      return { what: 'Forget a stored message', title: `From ${factSource(payload.chatId, payload.chatTitle, new Date(payload.sentAt))}`, facts: fact('Sent by', shown(payload.senderName)) };
    case 'update_person':
      return {
        what: payload.personId === null ? 'Add to the people register' : 'Change in the people register',
        title: shown(payload.personName),
        facts: payload.changes.flatMap(({ field, before, after }) => fact(FIELD_LABELS[field], personValue(field, after), payload.personId === null ? null : personValue(field, before))),
      };
    case 'notion_create_page':
      return { what: 'Create a Notion page', title: singleLine(payload.title), ...textOf(payload.text), facts: [...fact('In', singleLine(payload.targetTitle)), ...fact('Workspace', payload.workspace)] };
    case 'notion_append':
      return { what: 'Add to a Notion page', title: singleLine(payload.targetTitle), ...textOf(payload.text), facts: fact('Workspace', payload.workspace) };
    case 'notion_remove_text':
      return { what: 'Remove from a Notion page', title: singleLine(payload.targetTitle), ...joinedTextOf(removedLines(payload.blocks)), facts: fact('Workspace', payload.workspace) };
    case 'notion_change_text':
      return { what: 'Change text on a Notion page', title: singleLine(payload.targetTitle), ...joinedTextOf(changedLines(payload)), facts: fact('Workspace', payload.workspace) };
    case 'notion_update_property':
      return {
        what: 'Change a Notion page property',
        title: singleLine(payload.targetTitle),
        facts: [...fact('Workspace', payload.workspace), ...fact(singleLine(payload.property), singleLine(payload.after) || NO_VALUE, payload.before === null ? null : singleLine(payload.before))],
      };
    case 'create_poll':
      return {
        what: payload.anonymous ? 'Post an anonymous poll' : 'Post a poll',
        title: singleLine(payload.question),
        facts: [
          ...payload.options.flatMap((option, index) => fact(`Option ${index + 1}`, singleLine(option))),
          ...fact('Answers', payload.multiple ? 'Several allowed' : null),
          ...fact('New options', payload.allowAddingOptions ? 'Members can add them' : null),
        ],
      };
    case 'close_poll':
      return { what: 'Close a poll', title: singleLine(payload.question), facts: [] };
    case 'pin_message':
    case 'unpin_message':
      return {
        what: payload.kind === 'pin_message' ? 'Pin a message' : 'Unpin a message',
        title: payload.pollQuestion === null ? 'The message you replied to' : `Poll: ${singleLine(payload.pollQuestion)}`,
        facts: fact('Notification', payload.kind === 'pin_message' ? NO_VALUE : null),
      };
    case 'chat_reminder': {
      const due = new Date(payload.dueAt);
      return {
        what: 'Set a reminder',
        title: singleLine(payload.text),
        facts: [
          ...fact('When', Number.isNaN(due.getTime()) ? 'unknown time' : cardDateTime(due)),
          ...fact('Repeats', payload.repeat === 'none' ? null : payload.repeat),
          ...fact('In', (payload.chatTitle == null ? '' : shown(payload.chatTitle)) || 'this chat'),
        ],
      };
    }
    case 'save_routine': {
      const { before, quiet } = payload;
      return {
        what: before === undefined ? 'Save a routine' : 'Change a routine',
        title: singleLine(routineName(payload)),
        ...textOf(payload.text),
        facts: [
          ...fact('When', shortTimes(payload.days, payload.minuteOfDay), before && shortTimes(before.days, before.minuteOfDay)),
          ...(quiet || before?.quiet === true ? fact(ONLY_WHEN_IT_MATTERS, quiet ? 'Yes' : 'No', before && (before.quiet ? 'Yes' : 'No')) : []),
        ],
      };
    }
    case 'ask_people':
      return { what: questionCopy.label, title: singleLine(payload.text), facts: [...questionFacts(payload), ...(payload.leftOut ?? []).flatMap((one) => fact('Left out', questionLeftOut(one)))] };
    case 'remind_task':
      return { what: nudgeCopy.header, title: singleLine(payload.line), facts: (payload.notes ?? []).flatMap((note) => fact('Note', note)) };
    case 'withdraw_question':
      return { what: withdrawCard.what, title: singleLine(payload.text), facts: [] };
    case 'person_left':
      return { what: payload.title, title: singleLine(payload.name), facts: [...fact('Position', payload.place), ...payload.facts.flatMap((row) => fact(row.label, factText(row)))] };
    case 'status_round':
      return { what: statusRoundCard.what, title: statusRoundLines(payload).join(', '), facts: [] };
    case 'invite_person':
      return { what: inviteCard.header, title: singleLine(payload.firstName), facts: [...fact('Position', placeWords(payload)), ...fact('Email', payload.email)] };
    case 'change_invite':
      return {
        what: inviteHeader(payload),
        title: singleLine(payload.firstName),
        facts: [...fact('Position', placeWords(payload)), ...fact('Sent', dayLabel(berlinDate(new Date(payload.sentAt)), today)), ...fact('Link', payload.action === 'share' ? inviteCard.oldStops : inviteCard.stops)],
      };
    case 'send_idea':
      return { what: `Send this ${payload.about} to the developer`, title: singleLine(payload.title), ...textOf(payload.summary), facts: [] };
    case 'meeting_create':
      return {
        what: 'Schedule a meeting',
        title: singleLine(payload.title),
        ...textOf(payload.description),
        facts: [
          ...fact('When', meetingWhen(payload)),
          ...fact('Invitees', payload.invitees.length === 0 ? 'No one' : inviteeList(payload.invitees, payload.inviteeLabels)),
          ...(payload.groupNotes ?? []).flatMap((note) => fact('Group', note)),
          ...fact('Meet link', payload.meetLink),
        ],
      };
    case 'meeting_update': {
      const uk = payload.ukTime === true;
      return {
        what: 'Change a meeting',
        title: singleLine(payload.title),
        facts: [
          ...(payload.newTitle === undefined ? [] : fact('Title', singleLine(payload.newTitle), singleLine(payload.title))),
          ...(payload.newStartAt === undefined ? [] : fact('Start', meetingStart(payload.newStartAt, uk), meetingStart(payload.startAt, uk))),
          ...(payload.newDurationMin === undefined ? [] : fact('Duration', `${payload.newDurationMin} minutes`, `${payload.durationMin} minutes`)),
          ...fact('Add', payload.addInvitees.length === 0 ? null : inviteeList(payload.addInvitees, payload.addLabels)),
          ...fact('Remove', payload.removeInvitees.length === 0 ? null : inviteeList(payload.removeInvitees, payload.removeLabels)),
          ...(payload.groupNotes ?? []).flatMap((note) => fact('Group', note)),
        ],
      };
    }
    case 'meeting_cancel':
      return {
        what: 'Cancel a meeting',
        title: singleLine(payload.title),
        facts: [
          ...fact('When', meetingWhen(payload)),
          ...fact('Invitees', payload.partialInvitees === true ? 'Everyone invited is told.' : payload.hideInvitees === true ? inviteeTally(payload.invitees.length) : inviteeList(payload.invitees, payload.inviteeLabels)),
        ],
      };
  }
}

/** An address with all but its first letter hidden, for a card outside a private chat. */
export function maskEmail(email: string): string {
  const at = email.indexOf('@');
  return at <= 0 ? '***' : `${email[0]}***${email.slice(at)}`;
}

/** The past-tense line of each change of a done Linear action. */
function linearDoneLines(payload: ActionPayload, today: string | undefined): string[] {
  const id = 'identifier' in payload ? escapeHtml(payload.identifier) : '';
  const when = (date: string | null): string => (date === null ? 'removed' : `moved to ${escapeHtml(dayLabel(date, today))}`);
  switch (payload.kind) {
    case 'set_due_date':
      return [payload.dueDate === null ? `Due date of ${id} removed.` : `Due date of ${id} ${when(payload.dueDate)}.`];
    case 'set_state':
      return [`${id} moved to ${escapeHtml(shown(payload.stateName))}.`];
    case 'assign':
      return [payload.assigneeId === null ? `Assignee removed from ${id}.` : `${id} assigned to ${escapeHtml(shown(payload.assigneeName ?? 'someone'))}.`];
    case 'update_issue':
      return issueDoneLines(payload, today);
    case 'add_comment':
      return [`Comment added to ${id}.`];
    default:
      return [];
  }
}

/** What a resolved card's outcome is about: the issue, page, person, poll or reminder text. */
function resultTarget(payload: ActionPayload): string {
  switch (payload.kind) {
    case 'set_due_date':
    case 'set_state':
    case 'assign':
    case 'update_issue':
    case 'add_comment':
      return escapeHtml(shown(payload.identifier, 32));
    case 'linear_batch':
      return escapeHtml(shown(`${payload.steps.length} Linear ${payload.steps.length === 1 ? 'change' : 'changes'}`, 32));
    case 'create_issue':
      return escapeHtml(shown(payload.title, MAX_TITLE_ON_CARD));
    case 'linear_remove':
    case 'linear_suspend':
    case 'linear_reactivate':
    case 'linear_cancel_invite':
    case 'linear_invite':
      return escapeHtml(shown(payload.personLabel, MAX_TITLE_ON_CARD));
    case 'save_fact':
      return escapeHtml(shown(payload.text, MAX_TITLE_ON_CARD));
    case 'forget_message':
      return escapeHtml(shown(`Message from ${payload.senderName}`));
    case 'update_person':
      return escapeHtml(shown(payload.personName));
    case 'notion_create_page':
      return escapeHtml(shown(payload.title, MAX_TITLE_ON_CARD));
    case 'notion_append':
    case 'notion_remove_text':
    case 'notion_change_text':
    case 'notion_update_property':
      return escapeHtml(shown(payload.targetTitle, MAX_TITLE_ON_CARD));
    case 'create_poll':
    case 'close_poll':
      return escapeHtml(shown(payload.question, MAX_TITLE_ON_CARD));
    case 'pin_message':
    case 'unpin_message':
      return payload.pollQuestion === null ? 'Message' : escapeHtml(shown(`Poll: ${payload.pollQuestion}`, MAX_TITLE_ON_CARD));
    case 'chat_reminder':
      return escapeHtml(shown(payload.text, MAX_TITLE_ON_CARD));
    case 'save_routine':
      return escapeHtml(shown(routineName(payload), MAX_TITLE_ON_CARD));
    case 'ask_people':
    case 'withdraw_question':
      return escapeHtml(shown(payload.text, MAX_TITLE_ON_CARD));
    case 'remind_task':
      return escapeHtml(shown(payload.line, MAX_TITLE_ON_CARD));
    case 'delete_tasks':
      return escapeHtml(payload.tasks.map((task) => shown(task.identifier, 32)).join(', '));
    case 'status_round':
      return escapeHtml(payload.issues.map(({ identifier }) => displayIdentifier(identifier)).join(', '));
    case 'invite_person':
    case 'change_invite':
      return escapeHtml(shown(payload.firstName, MAX_TITLE_ON_CARD));
    case 'person_left':
      return escapeHtml(shown(payload.name, MAX_TITLE_ON_CARD));
    case 'send_idea':
      return escapeHtml(shown(payload.title, MAX_TITLE_ON_CARD));
    case 'meeting_create':
    case 'meeting_update':
    case 'meeting_cancel':
      return escapeHtml(shown(payload.title, MAX_TITLE_ON_CARD));
  }
}

/** The one- or few-line past-tense result a resolved card shows in place of the card. */
export function cardResultText(
  payload: ActionPayload,
  state: CardState,
  created?: CreatedIssue,
  today?: string,
  note?: CardNote,
  results?: readonly IssuesItemResult[],
  targets?: readonly TargetResult[],
  page?: BatchPage,
): string {
  if (state === 'replaced') return cardStatus.replaced;
  if (payload.kind === 'linear_batch') return batchResultText(payload, state, today, results, page);
  // Without the card's title the line, which is all the models read of the card, names nothing. A forget card stays
  // without it: a result would go on naming the message.
  if (state === 'cancelled' && payload.kind === 'forget_message') return cardStatus.cancelled;
  // A delete that ran says of each task what became of it.
  if (payload.kind === 'delete_tasks' && payload.outcomes !== undefined) {
    return payload.tasks.map((task, index) => `${escapeHtml(deletionWords(payload.outcomes![index]!))}: ${issueLine(task)}`).join('\n');
  }
  const placed = placeResults(targets);
  // The lines name nobody, so the message of the result is headed as the card was.
  if (placed.length > 0 && isPeopleAction(payload)) return [resultTarget(payload), ...peopleResultLines(payload, placed)].join('\n');
  if (placed.length > 0 && payload.kind === 'linear_invite') return [resultTarget(payload), ...inviteResultLines(payload, placed)].join('\n');
  if (state === 'failed' && payload.kind === 'linear_invite' && targets !== undefined && targets.length > 0) {
    const person = escapeHtml(shown(payload.personLabel, MAX_TITLE_ON_CARD));
    const lines = inviteTargets(targets).flatMap((target) => inviteTargetLines(person, target));
    // An add whose answer was lost may be in Linear: then this says no more than its own line does.
    if (note === 'refused' && targets.every((target) => target.outcome === 'failed')) lines.push(inviteStatus.refused(payload.workspace === null ? null : withShownLabels(payload.workspace)));
    return lines.join('\n');
  }
  if (state !== 'done') {
    const status = statusLine(payload, state, note) ?? cardStatus[state] ?? '';
    return status === '' ? '' : `${resultTarget(payload)}: ${status}`;
  }
  if (note === 'partial') return `${resultTarget(payload)}: ${partialLine(payload)}`;
  switch (payload.kind) {
    case 'set_due_date':
    case 'set_state':
    case 'assign':
    case 'update_issue':
    case 'add_comment': {
      if (isFoundNote(note)) return commentFoundLine(payload.identifier, note);
      const lines = linearDoneLines(payload, today);
      return lines.length === 0 ? sentence(`Updated ${escapeHtml(shown(payload.identifier, 32))}`) : lines.join('\n');
    }
    case 'create_issue':
      if (isFoundNote(note)) return created === undefined ? `${resultTarget(payload)}: ${linearStatus.found[note]}` : issueFoundLine(created.identifier, note);
      return created === undefined ? 'Issue created.' : `Created ${escapeHtml(shown(created.identifier, 32))}.`;
    case 'linear_remove':
    case 'linear_suspend':
    case 'linear_reactivate':
    case 'linear_cancel_invite':
      return `${resultTarget(payload)}: done.`;
    case 'linear_invite': {
      const person = escapeHtml(shown(payload.personLabel, MAX_TITLE_ON_CARD));
      const where = [payload.teamName === null ? null : `team ${shown(payload.teamName)}`, payload.projectName === null ? null : `project ${shown(payload.projectName)}`].filter((part): part is string => part !== null);
      const place = escapeHtml(where.length === 0 ? (payload.workspace === null ? 'Linear' : `${workspaceShown(payload.workspace)} in Linear`) : where.join(' and '));
      if (note === 'already') return `${sentence(`${person} is already in ${place}`)} Nothing changed.`;
      if (note === 'pending') return inviteStatus.pending(person);
      if (note === 'existing') return inviteStatus.existing(person);
      if (note === 'invited_as_member') return `Invited ${person} to ${place} as a member. The workspace is no longer on the free plan.`;
      if (targets !== undefined && targets.length > 0) return inviteTargets(targets).flatMap((target) => inviteTargetLines(person, target)).join('\n');
      return sentence(`${payload.userId === null ? 'Invited' : 'Added'} ${person} to ${place}`);
    }
    case 'save_fact':
      return saveCardStatus(payload.visibility, state) ?? saveStatus.exec;
    case 'forget_message':
      return forgetStatus.done;
    case 'update_person': {
      const name = escapeHtml(shown(payload.personName));
      if (payload.personId === null) return `Added ${name} to the register.`;
      const lines = payload.changes.map((change) => {
        const value = change.after === null ? 'cleared' : `set to ${escapeHtml(personValue(change.field, change.after))}`;
        return `${name}: ${FIELD_LABELS[change.field]} ${value}.`;
      });
      return lines.length === 0 ? sentence(`Updated ${name}`) : lines.join('\n');
    }
    case 'notion_create_page':
      return `Created Notion page "${escapeHtml(singleLine(payload.title))}".`;
    case 'notion_append':
      return `Added text to Notion page "${escapeHtml(singleLine(payload.targetTitle))}".`;
    case 'notion_remove_text':
      return notionRemoved(payload.blocks.length);
    case 'notion_change_text':
      return `Changed the text on Notion page "${escapeHtml(singleLine(payload.targetTitle))}".`;
    case 'notion_update_property':
      return `Changed ${escapeHtml(singleLine(payload.property))} on Notion page "${escapeHtml(singleLine(payload.targetTitle))}".`;
    case 'create_poll':
    case 'close_poll':
    case 'pin_message':
    case 'unpin_message':
      return pollStatus.done[payload.kind];
    case 'chat_reminder':
      return reminderStatus.done(weekdayDateTime(new Date(payload.dueAt)));
    case 'save_routine':
      return routineStatus.done(resultTarget(payload), shortTimes(payload.days, payload.minuteOfDay), routineNext(payload));
    case 'ask_people':
      return questionStatus.done(payload.people.length);
    case 'remind_task':
      return `${escapeHtml(singleLine(payload.line))}\n\n${note === 'nudge_sent' ? `✅ ${nudgeCopy.reminded}` : nudgeCopy.set(payload.when)}`;
    case 'withdraw_question':
      return questionStatus.withdraw.done;
    // The desk of leavings draws the card from here on.
    case 'person_left':
      return `<b>${resultTarget(payload)}</b>\n${escapeHtml(payload.place)}`;
    case 'status_round':
      return statusRoundCardStatus('done', payload.notAsked)!;
    case 'invite_person':
    case 'change_invite': {
      if (payload.kind === 'change_invite' && payload.action === 'withdraw') return `${resultTarget(payload)}: ${inviteCard.withdrawn}`;
      // The link itself is in the button under these words and nowhere else. The card outlives the invite, so an address is not on it.
      const until = payload.endsAt === undefined ? [] : ['', inviteCard.ready(dayLabel(berlinDate(new Date(payload.endsAt)), today))];
      return [`<b>${resultTarget(payload)}</b>`, escapeHtml(placeWords(payload)), ...until].join('\n');
    }
    case 'send_idea':
      return ideaStatus.done(payload.about);
    case 'meeting_create': {
      const link = created === undefined ? null : safeUrl(created.url);
      const done = meetingDone.create(escapeHtml(singleLine(payload.title)));
      return [done, ...(link === null ? [] : [`Meet link: ${escapeHtml(link)}`]), ...(note === 'not_open' ? [meetingStatus.notOpen] : [])].join('\n');
    }
    case 'meeting_update':
      return [meetingDone.update(escapeHtml(singleLine(payload.newTitle ?? payload.title))), ...(note === 'late' ? [meetingStatus.late] : [])].join('\n');
    case 'meeting_cancel':
      return [meetingDone.cancel(escapeHtml(singleLine(payload.title))), ...(note === 'late' ? [meetingStatus.late] : [])].join('\n');
    // A card that ran holds what became of each task and is worded above.
    case 'delete_tasks':
      return `${resultTarget(payload)}: ${DELETE_WORDS.done}`;
  }
}

/** The plain-text form of a resolved card's result. */
export function cardResultPlain(
  payload: ActionPayload,
  state: CardState,
  created?: CreatedIssue,
  today?: string,
  note?: CardNote,
  results?: readonly IssuesItemResult[],
  targets?: readonly TargetResult[],
  page?: BatchPage,
): string {
  return htmlToPlain(cardResultText(payload, state, created, today, note, results, targets, page));
}

/** A Linear member name as a result line shows it: a name shaped like an address keeps only its first letter and domain. */
function shownMemberName(name: string): string {
  const at = name.indexOf('@');
  if (at < 0) return name;
  return at === 0 ? '***' : `${name[0]}***${name.slice(at)}`;
}

/** The result lines of one invite target, `person` already escaped. */
function inviteTargetLines(person: string | null, target: InviteTargetResult): string[] {
  const place = escapeHtml(`${target.target} ${shown(target.name)}`);
  const who = person === null ? '' : ` ${person}`;
  const line =
    target.outcome === 'added'
      ? sentence(`Added${who} to ${place}`)
      : target.outcome === 'already'
        ? sentence(person === null ? `Already in ${place}` : `${person} is already in ${place}`)
        : target.outcome === 'unconfirmed'
          ? updateIssuesStatus.unknown(person === null ? sentence(`In ${place}`).slice(0, -1) : `${person} in ${place}`)
          : sentence(`Could not add${who} to ${place}`);
  if (target.dropped === undefined || target.dropped.length === 0) return [line];
  return [line, sentence(`Also no longer in ${place}: ${escapeHtml(target.dropped.map((name) => shownMemberName(shown(name))).join(', '))}`)];
}

/** The Open button for an existing issue when its page link is safe. */
function openIssueLink(ref: { identifier: string; url?: string | undefined }): { label: string; url: string } | null {
  const url = ref.url === undefined ? null : safeUrl(ref.url);
  return url === null ? null : { label: `Open ${shown(ref.identifier, 32)}`, url };
}

/** The one URL button a done card carries when it affected a Linear issue or a Notion page. */
export function cardResultLink(payload: ActionPayload, state: CardState, created?: CreatedIssue): { label: string; url: string } | null {
  if (state !== 'done') return null;
  switch (payload.kind) {
    case 'set_due_date':
    case 'set_state':
    case 'assign':
    case 'update_issue':
    case 'add_comment':
      return openIssueLink(payload);
    case 'create_issue':
      return created === undefined ? null : openIssueLink(created);
    case 'meeting_create': {
      const url = created === undefined ? null : safeUrl(created.url);
      return url === null ? null : { label: 'Open Meet', url };
    }
    case 'notion_create_page':
    case 'notion_append':
    case 'notion_remove_text':
    case 'notion_change_text':
    case 'notion_update_property': {
      const raw = payload.kind === 'notion_create_page' ? created?.url : payload.targetUrl;
      const url = raw === undefined ? null : safeUrl(raw);
      return url === null ? null : { label: 'Open page', url };
    }
    default:
      return null;
  }
}

/**
 * The Open button of a pending card: the issue page when the card concerns
 * exactly one existing issue (a single Linear change, or a one-item batch)
 * and its link is safe. Null for a new issue, several issues or any other kind.
 */
export function singleIssueLink(payload: ActionPayload): { label: string; url: string } | null {
  let ref: { identifier: string; url?: string | undefined } | null = null;
  switch (payload.kind) {
    case 'set_due_date':
    case 'set_state':
    case 'assign':
    case 'update_issue':
    case 'add_comment':
      ref = payload;
      break;
    case 'delete_tasks':
      if (payload.tasks.length === 1) ref = payload.tasks[0]!;
      break;
    case 'linear_batch': {
      const only = payload.steps.length === 1 ? payload.steps[0] : undefined;
      if (only !== undefined && only.action !== 'create') ref = only;
      break;
    }
    default:
      break;
  }
  if (ref === null) return null;
  return openIssueLink(ref);
}

/**
 * The URL buttons of a resolved card: one Open button per succeeded step of a
 * linear_batch card, at most five in all; otherwise the single link.
 */
export function cardResultLinks(
  payload: ActionPayload,
  state: CardState,
  created?: CreatedIssue,
  results?: readonly IssuesItemResult[],
  page?: BatchPage,
): { label: string; url: string }[] {
  if (payload.kind === 'linear_batch') return batchResultLinks(payload, state, results, page);
  const link = cardResultLink(payload, state, created);
  return link === null ? [] : [link];
}

function cardSections(
  payload: ActionPayload,
  state: CardState,
  created: CreatedIssue | undefined,
  today: string | undefined,
  note?: CardNote,
  page?: BatchPage,
  surface?: CardSurface,
): { header: string; body: string; status: string | null; gap: string } {
  const parts = cardParts(payload, today, page, surface);
  const issue = payload.kind === 'create_issue' && created ? issueLine({ identifier: created.identifier, title: payload.title, url: created.url }) : parts.issue;
  const status = statusLine(payload, state, note);
  const body = [issue, ...(parts.detail === null ? [] : [parts.detail]), ...(parts.block === null ? [] : [parts.block])].join('\n');
  const header = escapeHtml(parts.header);
  return parts.list ? { header, body, status, gap: '\n' } : { header: `<b>${header}</b>`, body, status, gap: '\n\n' };
}

/** What a run knows when its card has ended: the results of a list of Linear changes, or the outcome of a single action. */
export type CardRun =
  | { steps: readonly IssuesItemResult[] }
  | { end: CardEnd; outcome: 'done' | 'failed' | 'unconfirmed'; created?: CreatedIssue | undefined; note?: CardNote | undefined; targets?: readonly TargetResult[] | undefined };

/**
 * What became of each action of a card that ended, with `what` and `title` as `cardItems` has them, or null for a
 * forget card: a result would go on naming the message that is gone. A step that was left out is not in the list. The link is the one of the card's Open button, so only
 * a change that was made has one.
 */
export function cardResults(payload: ActionPayload, run: CardRun, today: string): CardResult[] | null {
  if (payload.kind === 'forget_message') return null;
  const items = stepItems(payload, today);
  if (payload.kind === 'delete_tasks' && payload.outcomes !== undefined) {
    return payload.tasks.map((task, index) => {
      const outcome = payload.outcomes![index]!;
      // A task that is back is not a failed one; its words say how much of it came back.
      const state = outcome.state === 'done' || outcome.state === 'restored' || outcome.state === 'restored_parts' ? 'done' : outcome.state === 'unsure' ? 'unconfirmed' : 'failed';
      return toldResult({ what: items[0]!.what, title: redactEmails(task.title), facts: [] }, state, task.identifier, null, outcome.state === 'done' ? null : deletionWords(outcome));
    });
  }
  if (payload.kind === 'linear_batch') {
    if (!('steps' in run)) return null;
    return payload.steps
      .flatMap((step, index) => {
        const result = run.steps[index];
        if (result === undefined || result.state === 'left_out') return [];
        const done = result.state === 'done';
        const identifier = step.action === 'create' ? result.identifier : step.identifier;
        const told = toldResult(items[index]!, result.state === 'unknown' ? 'unconfirmed' : result.state, identifier, done ? stepUrl(step, result) : null, done ? null : stepSentence(result));
        const person = hasMainTask(payload) && step.action === 'create' ? step.assigneeName : null;
        return [person === null ? told : { ...told, person: shown(person) }];
      })
      .slice(0, MAX_BATCH_CARD_STEPS);
  }
  if ('steps' in run) return null;
  const { end, outcome, created, note, targets } = run;
  // A change that was made in part is not done, and its sentence says what is missing.
  const state = end === 'done' || end === 'unconfirmed' ? end : 'failed';
  const identifier = payload.kind === 'create_issue' ? created?.identifier : 'identifier' in payload ? payload.identifier : undefined;
  // A card with a line per place says what became of each also when all of it was done.
  const placed = placeResults(targets).length > 0;
  const said =
    state !== 'done'
      ? actionSentence(payload, state, outcome, note, targets)
      : payload.kind === 'ask_people'
        ? questionStatus.done(payload.people.length)
        : payload.kind === 'remind_task'
        ? note === 'nudge_sent'
          ? nudgeCopy.reminded
          : nudgeCopy.set(payload.when)
        : placed
          ? placeSentence(payload, placeResults(targets))
          : null;
  const missed = payload.kind === 'status_round' ? (payload.notAsked ?? []).map(escapeHtml) : [];
  const sentence = missed.length === 0 ? said : [...(said === null ? [] : [said]), ...missed].join(' ');
  const result = toldResult(items[0]!, state, identifier, cardResultLink(payload, outcome, created)?.url ?? null, sentence);
  const did = payload.kind === 'linear_invite' ? inviteDid(payload, end, note, targets) : undefined;
  return [{ ...result, ...(state === 'done' && payload.kind === 'save_routine' && payload.nextAt !== undefined ? { next: payload.nextAt } : {}), ...(did === undefined ? {} : { did }) }];
}

/** What an invite card did, or that all of it was so already; undefined when it did not get that far. */
function inviteDid(payload: InvitePayload, end: CardEnd, note: CardNote | undefined, targets: readonly TargetResult[] | undefined): CardResult['did'] {
  const placed = placeResults(targets);
  if (placed.length === 0) {
    if (note === 'already' || note === 'pending' || note === 'existing') return 'nothing';
    if (end !== 'done') return undefined;
    return payload.userId === null ? 'invited' : 'added';
  }
  if (placed.every(({ outcome }) => outcome === 'already')) return 'nothing';
  const done = invitePlaces(payload).filter((_, index) => placed[index]?.outcome === 'done');
  if (done.length === 0) return undefined;
  return done.some(({ userId }) => userId === null) ? 'invited' : 'added';
}

function toldResult({ what, title }: CardItem, state: CardResult['state'], identifier: string | undefined, url: string | null, sentence: string | null): CardResult {
  return {
    what,
    title: shown(title, MAX_TITLE_ON_CARD),
    ...(identifier === undefined || identifier === '' ? {} : { identifier: shown(identifier, 32) }),
    ...(url === null ? {} : { url }),
    state,
    ...(sentence === null ? {} : { sentence: htmlToPlain(sentence).replace(/^⚠️\s*/u, '') }),
  };
}

/** Why a single action is not done, in the words of its result in the chat and without what it is about. */
function actionSentence(payload: ActionPayload, state: 'failed' | 'unconfirmed', outcome: 'done' | 'failed' | 'unconfirmed', note: CardNote | undefined, targets: readonly TargetResult[] | undefined): string {
  if (note === 'partial') return partialLine(payload);
  const placed = placeResults(targets);
  if (placed.length > 0 && (isPeopleAction(payload) || payload.kind === 'linear_invite')) return placeSentence(payload, placed)!;
  if (payload.kind === 'linear_invite') {
    const person = escapeHtml(shown(payload.personLabel, MAX_TITLE_ON_CARD));
    if (note === 'pending' || note === 'existing') return inviteStatus[note](person);
    const missed = inviteTargets(targets ?? []).filter((target) => target.outcome === 'failed' || target.outcome === 'unconfirmed');
    if (missed.length > 0 && note !== 'refused') return missed.map((target) => inviteTargetLines(person, target)[0]!).join(' ');
  }
  // The line of a failure may say to ask again, which would repeat a change that was made.
  if (state === 'unconfirmed' && outcome !== 'unconfirmed') return MAY_BE_DONE;
  return statusLine(payload, outcome, note) ?? cardStatus[outcome];
}

/** What became of the places of a card, a line each, which the app sets at their workspaces. */
function placeSentence(payload: ActionPayload, placed: readonly InvitePlaceResult[]): string | null {
  if (isPeopleAction(payload)) return peopleResultLines(payload, placed).join('\n');
  return payload.kind === 'linear_invite' ? inviteResultLines(payload, placed).join('\n') : null;
}

/** The status line under a card: each kind has its own wording. */
function statusLine(payload: ActionPayload, state: CardState, note: CardNote | undefined): string | null {
  switch (payload.kind) {
    case 'linear_batch':
      return state === 'failed' && isLinearNote(note) ? linearStatus.rejected[note] : cardStatus[state];
    case 'linear_remove':
    case 'linear_suspend':
    case 'linear_reactivate':
    case 'linear_cancel_invite':
      return state === 'failed' ? peopleStatus.failed : cardStatus[state];
    case 'linear_invite':
      if (state === 'failed') return note === 'refused' ? inviteStatus.refused(payload.workspace === null ? null : withShownLabels(payload.workspace)) : inviteStatus.failed;
      return cardStatus[state];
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
      return reminderCardStatus(payload.dueAt, state, isReminderNote(note) ? note : undefined);
    case 'save_routine':
      return routineCardStatus(payload, state, isRoutineNote(note) ? note : undefined);
    case 'ask_people':
      return questionCardStatus(payload.people.length, state, isQuestionNote(note) ? note : undefined);
    case 'remind_task':
      if (state === 'done') return `${escapeHtml(singleLine(payload.line))}\n\n${note === 'nudge_sent' ? `✅ ${nudgeCopy.reminded}` : nudgeCopy.set(payload.when)}`;
      return state === 'failed' ? `⚠️ ${nudgeCopy.notSet}` : cardStatus[state];
    case 'withdraw_question':
      return withdrawCardStatus(state, isQuestionNote(note) ? note : undefined);
    case 'status_round':
      return statusRoundCardStatus(state, payload.notAsked);
    case 'invite_person':
    case 'change_invite':
      if (state === 'failed') return isInviteLinkNote(note) ? inviteCard.rejected[note] : inviteCard.failed;
      return state === 'interrupted' ? inviteCard.interrupted : cardStatus[state];
    case 'person_left':
      return state === 'failed' ? `⚠️ ${isLeftNote(note) ? leavingCopy.rejected[note] : leavingCopy.failed}` : cardStatus[state];
    case 'send_idea':
      return ideaCardStatus(payload.about, state);
    case 'meeting_create':
    case 'meeting_update':
    case 'meeting_cancel':
      return meetingCardStatus(state, isMeetingNote(note) ? note : undefined);
    case 'notion_remove_text':
      if (state === 'done') return note === 'partial' ? partlyRemoved(payload) : notionRemoved(payload.blocks.length);
      if (state === 'failed' && isNotionNote(note) && note !== 'partial') return notionStatus.notRemoved[note];
      return notionCardStatus(state, undefined);
    case 'notion_create_page':
    case 'notion_append':
    case 'notion_change_text':
    case 'notion_update_property':
      return notionCardStatus(state, isNotionNote(note) ? note : undefined);
    case 'create_issue':
      if (state === 'failed' && isLinearNote(note)) return linearStatus.rejected[note];
      return state === 'done' ? cardStatus.created : cardStatus[state];
    default:
      if (state === 'failed' && isLinearNote(note)) return linearStatus.rejected[note];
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
/** Why a routine card ended without saving anything. */
export type RoutineNote = keyof typeof routineStatus.rejected;
/** Why an officer's Linear card ended without a change at the press. */
export type LinearNote = keyof typeof linearStatus.rejected;
/** Why a meeting card ended without its change, or that a scheduled meeting's Meet link is not open. */
export type MeetingNote = keyof typeof meetingStatus.rejected | 'not_open' | 'late';
/**
 * Why a Linear invite card ended: Linear refused it, the person was in already and nothing changed, a new address
 * already had an open invite or an account, so no invite was sent, or a member was invited where the card said admin.
 */
export type InviteNote = 'refused' | 'already' | 'pending' | 'existing' | 'invited_as_member';

/** What the card of a repeated new issue or comment says when it was found in Linear. */
export type FoundNote = keyof typeof linearStatus.found;

/** The outcome of one target (the team or the project) of an invite card for a person with an account. */
export interface InviteTargetResult {
  target: 'team' | 'project';
  name: string;
  /** `unconfirmed`: the add was sent and Linear's answer was lost, so it may have landed. */
  outcome: 'added' | 'already' | 'failed' | 'unconfirmed';
  /** Project members missing from the read-back after the write, by name. */
  dropped?: string[];
}
/** What became of one place of an invite card for several: its note and targets are those of a card for that place alone. */
export interface InvitePlaceResult extends PeoplePlaceResult {
  note?: InviteNote;
  targets?: InviteTargetResult[];
}
/** What became of one part of a card that has several: a place, or the team or project of an invite for one place. */
export type TargetResult = InviteTargetResult | InvitePlaceResult;
export const inviteTargets = (targets: readonly TargetResult[]): InviteTargetResult[] => targets.filter((target) => target.target !== 'place');
export const placeResults = (targets: readonly TargetResult[] | undefined): InvitePlaceResult[] => (targets ?? []).filter((target) => target.target === 'place');

export type InvitePayload = Extract<ActionPayload, { kind: 'linear_invite' }>;

/** Whom a card about somebody's Linear access or an invite is for. */
export function cardPerson(payload: PeoplePayload | InvitePayload): CardPerson {
  const { email } = payload;
  if (payload.kind !== 'linear_invite') return { email, name: payload.personName };
  const end = ` (${email})`;
  return { email, name: payload.personLabel.endsWith(end) ? payload.personLabel.slice(0, -end.length) : email };
}

/** An invite card as one invite per place, each as a card for that place alone would hold it. */
export function invitePlaces({ further = [], ...first }: InvitePayload): InvitePayload[] {
  return [first, ...further.map((place) => ({ ...first, ...place }))];
}

const noteFacts = (notes: readonly string[] = []): { label: string; value: string }[] => notes.map((note) => ({ label: 'Note', value: note }));

const inviteWorkspace = ({ workspace }: InvitePayload): string => (workspace === null ? 'Linear' : workspaceShown(workspace));

/** What one place of an invite card for several does there; plain text. */
function invitePlaceText({ userId, teamName, projectName, role }: InvitePayload): string {
  const where = [teamName === null ? null : `team ${shown(teamName)}`, projectName === null ? null : `project ${shown(projectName)}`].filter((part) => part !== null).join(' and ');
  return userId !== null ? `add to ${where}` : `invite${where === '' ? '' : ` to ${where}`} as ${role}`;
}

/** A line per place of an invite card for several, led by its workspace and naming nobody, as the card heads them; HTML. */
function inviteResultLines(payload: InvitePayload, placed: readonly InvitePlaceResult[]): string[] {
  return invitePlaces(payload).flatMap((place, index) => {
    const result = placed[index];
    return result === undefined ? [] : [`${escapeHtml(inviteWorkspace(place))}: ${invitePlaceResult(place, result)}`];
  });
}

function invitePlaceResult(place: InvitePayload, { outcome, reason, note, targets }: InvitePlaceResult): string {
  if (reason !== undefined) return sentence(`Not done, ${escapeHtml(reasonShown(reason, null, place.workspace ?? ''))}`);
  // Lines per target say all there is, whatever the place as a whole counts as.
  if (targets !== undefined) {
    const refused = note === 'refused' && targets.every((target) => target.outcome === 'failed') ? [peopleStatus.refused] : [];
    return [...targets.flatMap((target) => inviteTargetLines(null, target)), ...refused].join(' ');
  }
  if (outcome === 'failed') return note === 'refused' ? peopleStatus.refused : inviteStatus.failed;
  if (outcome === 'unconfirmed') return cardStatus.unconfirmed;
  if (note === 'pending' || note === 'existing') return inviteStatus[note](null);
  const where = [place.teamName === null ? null : `team ${shown(place.teamName)}`, place.projectName === null ? null : `project ${shown(place.projectName)}`].filter((part): part is string => part !== null);
  const to = where.length === 0 ? '' : escapeHtml(where.join(' and '));
  if (note === 'already') return `${sentence(`Already in ${to === '' ? 'this workspace' : to}`)} Nothing changed.`;
  if (note === 'invited_as_member') return `Invited${to === '' ? '' : ` to ${to}`} as a member. The workspace is no longer on the free plan.`;
  return sentence(`${place.userId === null ? 'Invited' : 'Added'}${to === '' ? '' : ` to ${to}`}`);
}

export type CardNote = InviteNote | FoundNote | PersonNote | NotionNote | PollNote | ReminderNote | RoutineNote | LinearNote | MeetingNote | QuestionNote | InviteLinkNote | LeftNote | NudgeNote;

/** Why a press on the card of an invite by link made nothing. */
export type InviteLinkNote = keyof typeof inviteCard.rejected;
const isInviteLinkNote = (note: CardNote | undefined): note is InviteLinkNote => note !== undefined && Object.hasOwn(inviteCard.rejected, note);

const isLeftNote = (note: CardNote | undefined): note is LeftNote => note !== undefined && Object.hasOwn(leavingCopy.rejected, note);
/** Whether an asked reminder went out at the press or waits for its time. */
export type NudgeNote = 'nudge_sent' | 'nudge_waiting';

/** Why a press on a question card sent nothing. */
export type QuestionNote = keyof typeof questionStatus.rejected;
const isQuestionNote = (note: CardNote | undefined): note is QuestionNote => note !== undefined && Object.hasOwn(questionStatus.rejected, note);

const isFoundNote = (note: CardNote | undefined): note is FoundNote => note === 'already' || note === 'in_linear';

const LINEAR_NOTES: readonly string[] = Object.keys(linearStatus.rejected);
const isLinearNote = (note: CardNote | undefined): note is LinearNote => note !== undefined && LINEAR_NOTES.includes(note);

const NOTION_NOTES: readonly string[] = ['partial', ...Object.keys(notionStatus.rejected)];
const isNotionNote = (note: CardNote | undefined): note is NotionNote => note !== undefined && NOTION_NOTES.includes(note);
const PERSON_NOTES: readonly string[] = Object.keys(personStatus.rejected);
const isPersonNote = (note: CardNote | undefined): note is PersonNote => note !== undefined && PERSON_NOTES.includes(note);
const POLL_NOTES: readonly string[] = Object.keys(pollStatus.rejected);
const isPollNote = (note: CardNote | undefined): note is PollNote => note !== undefined && POLL_NOTES.includes(note);

const REMINDER_NOTES: readonly string[] = Object.keys(reminderStatus.rejected);
const isReminderNote = (note: CardNote | undefined): note is ReminderNote => note !== undefined && REMINDER_NOTES.includes(note);

const ROUTINE_NOTES: readonly string[] = Object.keys(routineStatus.rejected);
const isRoutineNote = (note: CardNote | undefined): note is RoutineNote => note !== undefined && ROUTINE_NOTES.includes(note);

const MEETING_NOTES: readonly string[] = [...Object.keys(meetingStatus.rejected), 'not_open', 'late'];
const isMeetingNote = (note: CardNote | undefined): note is MeetingNote => note !== undefined && MEETING_NOTES.includes(note);

/** A meeting card says what happened in the calendar, or in plain words why nothing did. A pending card has no status line. */
function meetingCardStatus(state: CardState, note: MeetingNote | undefined): string | null {
  if (state === 'done') return note === 'not_open' ? meetingStatus.notOpen : note === 'late' ? meetingStatus.late : null;
  if (state === 'failed') return note === undefined || note === 'not_open' || note === 'late' ? meetingStatus.failed : meetingStatus.rejected[note];
  if (state === 'interrupted') return meetingStatus.interrupted;
  return cardStatus[state];
}

/** A reminder card says where and when the reminder comes, or in plain words why none is set. */
function reminderCardStatus(dueAt: string, state: CardState, note: ReminderNote | undefined): string | null {
  if (state === 'done') return reminderStatus.done(weekdayDateTime(new Date(dueAt)));
  if (state === 'failed') return note === undefined ? reminderStatus.failed : reminderStatus.rejected[note];
  if (state === 'interrupted') return reminderStatus.interrupted;
  return cardStatus[state];
}

const routineNext = ({ nextAt }: RoutinePayload): string => (nextAt === undefined ? '' : weekdayDateTime(new Date(nextAt)));

/** A routine card says when the routine runs next, or in plain words why nothing was saved. */
function routineCardStatus(payload: RoutinePayload, state: CardState, note: RoutineNote | undefined): string | null {
  if (state === 'done') return routineStatus.saved(routineNext(payload));
  if (state === 'failed') return note === undefined ? routineStatus.failed : routineStatus.rejected[note];
  if (state === 'interrupted') return routineStatus.interrupted;
  return cardStatus[state];
}

/** A question card says to how many it was sent, or in plain words why it was not. */
function questionCardStatus(people: number, state: CardState, note: QuestionNote | undefined): string | null {
  if (state === 'done') return questionStatus.done(people);
  if (state === 'failed') return note === undefined ? questionStatus.failed : questionStatus.rejected[note];
  if (state === 'interrupted') return questionStatus.interrupted;
  return cardStatus[state];
}

/** A card that withdraws a question says that it is gone, or in plain words why not. */
function withdrawCardStatus(state: CardState, note: QuestionNote | undefined): string | null {
  if (state === 'done') return questionStatus.withdraw.done;
  if (state === 'failed') return note === undefined ? questionStatus.withdraw.failed : questionStatus.rejected[note];
  if (state === 'interrupted') return questionStatus.withdraw.interrupted;
  return cardStatus[state];
}

function statusRoundCardStatus(state: CardState, notAsked: readonly string[] = []): string | null {
  if (state === 'done' || state === 'failed' || state === 'interrupted') return [statusRoundCard[state], ...notAsked.map(escapeHtml)].join('\n');
  return cardStatus[state];
}

/** An idea card says it was sent, or in plain words that it was not. */
function ideaCardStatus(about: (typeof IDEA_SORTS)[number], state: CardState): string | null {
  if (state === 'done') return ideaStatus.done(about);
  if (state === 'failed') return ideaStatus.failed;
  if (state === 'interrupted') return ideaStatus.interrupted;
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
function notionCardStatus(state: CardState, note: NotionNote | undefined): string | null {
  if (state === 'done' && note === 'partial') return notionStatus.partial;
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

/** Every target of an invite failed: the first Linear error, with the outcome of each target for the card and the audit. */
export class InviteTargetsFailed extends Error {
  constructor(
    readonly targets: TargetResult[],
    readonly first: unknown,
  ) {
    super('every invite target failed');
  }
}

export interface ExecutionResult {
  /** Of a reminder card: when a reminder that waits goes, in words, as the press found it. */
  when?: string;
  /** Of a status round card: the lines of who was not asked. */
  notAsked?: string[];
  identifier: string | null;
  /** Of a card of somebody who left: the departure the press began or went on with. */
  departure?: string;
  /** When a saved routine runs next. */
  nextAt?: Date;
  /** Link to a created issue. */
  url?: string;
  /** The id of a created issue, as the client takes it back. */
  issueId?: string;
  /** The issue above a changed one, as the read before the change said; left out when that read failed. */
  parentId?: string | null;
  /** A Notion write that landed in part: the page to check (the created page, or the page that was written to). */
  partial?: { id: string; url: string };
  /** How far a removal that landed in part got. */
  partly?: Extract<ActionPayload, { kind: 'notion_remove_text' }>['partly'];
  /** The new issue or comment was found in Linear under its id after its create failed, and how that failed. */
  found?: FoundAfter;
  /** What the done card adds to its outcome, when the action finished with a caveat. */
  note?: CardNote;
  /** The outcome of each part of a card that has several; each is reported and audited alone. */
  targets?: TargetResult[];
  /** What became of each task of a delete card, in order. */
  deletions?: DeletionOutcome[];
  /** When the link of an invite stops working. */
  endsAt?: Date;
  /** A new invite to send on. It holds the code: it goes into the button and the answer of the press, and is never stored or logged. */
  share?: InviteShare;
}

export type ChangePayload = Extract<ActionPayload, { kind: 'set_due_date' | 'set_state' | 'assign' | 'update_issue' }>;

/** A Linear person as a log comment names them: somebody without a display name is given by Linear as their address, which is never written. */
function loggedName<T extends string | null | undefined>(name: T, people: Pick<People, 'byEmail'> | undefined): T | string {
  if (name == null) return name;
  return shownName(name) ?? people?.byEmail(name)?.name ?? addressName(name);
}

/** The change clauses for the log comment, with each old value when the issue could be read. */
function changeClauses(payload: ChangePayload, before: LinearIssue | null, people: Pick<People, 'byEmail'> | undefined): string[] {
  const clauses: string[] = [];
  const former = loggedName(before?.assigneeName, people);
  switch (payload.kind) {
    case 'set_due_date':
      clauses.push(actionLogClauses.deadline(before?.dueDate, payload.dueDate));
      break;
    case 'set_state':
      clauses.push(actionLogClauses.status(before?.state.name, payload.stateName));
      break;
    case 'assign':
      clauses.push(actionLogClauses.assignee(former, payload.assigneeId, loggedName(payload.assigneeName, people)));
      break;
    case 'update_issue':
      if (payload.newTitle !== undefined) clauses.push(actionLogClauses.title(before?.title, payload.newTitle));
      if (payload.addedLabelNames && payload.addedLabelNames.length > 0) clauses.push(actionLogClauses.labelsAdded(payload.addedLabelNames));
      if (payload.removedLabelNames && payload.removedLabelNames.length > 0) clauses.push(actionLogClauses.labelsRemoved(payload.removedLabelNames));
      if (payload.stateId !== undefined) clauses.push(actionLogClauses.status(before?.state.name, payload.stateName));
      if (payload.dueDate !== undefined) clauses.push(actionLogClauses.deadline(before?.dueDate, payload.dueDate));
      if (payload.assigneeId !== undefined) clauses.push(actionLogClauses.assignee(former, payload.assigneeId, loggedName(payload.assigneeName, people)));
      if (payload.priority !== undefined) clauses.push(actionLogClauses.priority(before?.priority, payload.priority));
      break;
  }
  return clauses;
}

/** The issue before the change; a failed read is the same as none, so the log simply leaves out "from". */
async function readIssueBefore(linear: LinearClient, issueId: string): Promise<LinearIssue | null> {
  try {
    return await linear.getIssue(issueId);
  } catch {
    return null;
  }
}

/** The bot is the Linear author of every change, so every change leaves a log comment of what was asked and done. */
export async function logChange(linear: LinearClient, payload: ChangePayload, before: LinearIssue | null, authorize?: () => Promise<boolean>, people?: Pick<People, 'byEmail'>): Promise<void> {
  const clauses = changeClauses(payload, before, people);
  if (clauses.length === 0) return;
  try {
    await linear.addComment(payload.issueId, actionLog(payload.askerName, clauses), authorize);
  } catch {
    // The change is already applied, so a failed log must not turn the action into a failure.
  }
}

async function applyChange(linear: LinearClient, payload: ChangePayload, update: IssueUpdate, authorize?: () => Promise<boolean>, people?: Pick<People, 'byEmail'>): Promise<ExecutionResult> {
  const before = await readIssueBefore(linear, payload.issueId);
  await linear.updateIssue(payload.issueId, update, authorize);
  await logChange(linear, payload, before, authorize, people);
  return { identifier: payload.identifier, ...(before === null ? {} : { parentId: before.parentId ?? null }) };
}

/**
 * An invite: an existing user joins the team and/or project (each a no-op when they are in already), a new email gets
 * a workspace invite unless the address already has an open invite or an account. Each target is tried on its own, so
 * a failed project add still reports a team add that landed; only when every target failed does the card fail.
 * `authorize` is asked right before every write to Linear, invites and team and project adds alike.
 */
async function runInvite(linear: LinearClient, payload: Extract<ActionPayload, { kind: 'linear_invite' }>, authorize?: () => Promise<boolean>): Promise<ExecutionResult> {
  if (payload.userId === null) {
    if (payload.projectId !== null) throw new Error('a project takes only a user who has an account');
    const outcome = await linear.inviteToWorkspace({
      email: payload.email,
      role: payload.role,
      ...(payload.teamId === null ? {} : { teamId: payload.teamId }),
      ...(payload.workspace === null ? {} : { workspace: payload.workspace }),
      ...(authorize === undefined ? {} : { authorize }),
    });
    return outcome === 'invited' ? { identifier: null } : { identifier: null, note: outcome };
  }
  const userId = payload.userId;
  const attempts: { target: InviteTargetResult['target']; id: string; name: string; add: (id: string) => Promise<{ outcome: 'added' | 'already'; dropped: string[] }> }[] = [];
  if (payload.teamId !== null) {
    attempts.push({ target: 'team', id: payload.teamId, name: payload.teamName ?? payload.teamId, add: async (id) => ({ outcome: await linear.addTeamMember(id, userId, authorize), dropped: [] }) });
  }
  if (payload.projectId !== null) {
    attempts.push({ target: 'project', id: payload.projectId, name: payload.projectName ?? payload.projectId, add: (id) => linear.addProjectMember(id, userId, authorize) });
  }
  const targets: InviteTargetResult[] = [];
  let firstError: unknown = null;
  // An earlier target was added, or its mutation was sent and may have landed (LinearError.mayHaveWritten).
  let mayHaveWritten = false;
  for (const [index, attempt] of attempts.entries()) {
    try {
      const { outcome, dropped } = await attempt.add(attempt.id);
      if (outcome === 'added') mayHaveWritten = true;
      targets.push({ target: attempt.target, name: attempt.name, outcome, ...(dropped.length > 0 ? { dropped } : {}) });
    } catch (error) {
      if (error instanceof LinearError && error.code === 'ACCESS_LAPSED') {
        // Access ended before this write: with nothing written yet the card ends as lapsed; otherwise the card reports
        // every target and no later one is tried.
        if (!mayHaveWritten) throw error;
        targets.push(...attempts.slice(index).map((rest) => ({ target: rest.target, name: rest.name, outcome: 'failed' as const })));
        break;
      }
      // Only a failure the mutation path marked counts: a read before any send never wrote anything.
      const unconfirmed = error instanceof LinearError && error.mayHaveWritten;
      if (unconfirmed) mayHaveWritten = true;
      firstError ??= error;
      targets.push({ target: attempt.target, name: attempt.name, outcome: unconfirmed ? 'unconfirmed' : 'failed' });
    }
  }
  if (targets.length > 0 && targets.every((target) => target.outcome === 'failed' || target.outcome === 'unconfirmed')) throw new InviteTargetsFailed(targets, firstError);
  if (targets.length > 0 && targets.every((target) => target.outcome === 'already')) return { identifier: null, note: 'already', targets };
  return { identifier: null, targets };
}

/** What the description of a new issue holds: the text, where it was made from and who asked for it. */
export function newIssueDescription({ description, sourceUrl, askerName }: { description: string | null; sourceUrl?: string | null; askerName: string }): string {
  return [description, sourceUrl ? `Source: ${sourceUrl}` : null, `Requested by ${askerName} through RaisBobo.`].filter(Boolean).join('\n\n');
}

/** The text of a part of a task for several people: it has none of its own, at most the line on who asked, and then that of the main task counts. */
export const partText = (own: string | null, main: string | null): string => (own === null || own.trim() === '' || isRequestLineOnly(own) ? (main ?? '') : '');

/** Whether a description holds nothing but the line on who asked, as `newIssueDescription` leaves it on a new part. */
export const isRequestLineOnly = (description: string): boolean => /^Requested by [^\n]+ through RaisBobo\.$/.test(description.trim());

/**
 * Runs the change in Linear with the ids resolved at validation time. `authorize`, when given, is asked as the last
 * step before every write to Linear (issue changes, comments and creates, invites), so a lapse sends nothing.
 * `people` names, in the log comment, somebody Linear knows by their address only.
 */
export async function executeAction(linear: LinearClient, payload: ActionPayload, authorize?: () => Promise<boolean>, people?: Pick<People, 'byEmail'>): Promise<ExecutionResult> {
  switch (payload.kind) {
    case 'set_due_date':
      return applyChange(linear, payload, { dueDate: payload.dueDate }, authorize, people);
    case 'set_state':
      return applyChange(linear, payload, { stateId: payload.stateId }, authorize, people);
    case 'assign':
      return applyChange(linear, payload, { assigneeId: payload.assigneeId }, authorize, people);
    case 'update_issue':
      return applyChange(linear, payload, {
        ...(payload.newTitle === undefined ? {} : { title: payload.newTitle }),
        ...(payload.addedLabelIds === undefined ? {} : { addedLabelIds: payload.addedLabelIds }),
        ...(payload.removedLabelIds === undefined ? {} : { removedLabelIds: payload.removedLabelIds }),
        ...(payload.stateId === undefined ? {} : { stateId: payload.stateId }),
        ...(payload.dueDate === undefined ? {} : { dueDate: payload.dueDate }),
        ...(payload.assigneeId === undefined ? {} : { assigneeId: payload.assigneeId }),
        ...(payload.priority === undefined ? {} : { priority: payload.priority }),
      }, authorize, people);
    case 'add_comment': {
      const added = await linear.addComment(payload.issueId, payload.body, authorize, payload.writeId);
      return { identifier: payload.identifier, ...(added === 'added' ? {} : { found: added }) };
    }
    case 'create_issue': {
      const created = await linear.createIssue({
        ...(payload.writeId === undefined ? {} : { id: payload.writeId }),
        ...(payload.parentId === undefined ? {} : { parentId: payload.parentId }),
        teamId: payload.teamId,
        title: payload.title,
        ...(payload.labelIds && payload.labelIds.length > 0 ? { labelIds: payload.labelIds } : {}),
        description: newIssueDescription(payload),
        ...(payload.assigneeId ? { assigneeId: payload.assigneeId } : {}),
        ...(payload.dueDate ? { dueDate: payload.dueDate } : {}),
        ...(payload.priority ? { priority: payload.priority } : {}),
        ...(payload.stateId ? { stateId: payload.stateId } : {}),
      }, authorize);
      // A found issue may have been moved to another team since it was made, so nothing more is written to it.
      if (created.found) return { identifier: created.identifier, url: created.url, issueId: created.id, found: created.found };
      try {
        await linear.addComment(created.id, createIssueLog(payload.askerName), authorize);
      } catch {
        // The issue exists already, so a failed log must not turn creation into a failure.
      }
      return { identifier: created.identifier, url: created.url, issueId: created.id };
    }
    case 'linear_remove':
    case 'linear_suspend':
    case 'linear_reactivate':
    case 'linear_cancel_invite':
      throw new Error('access to Linear is changed by the action service, place by place');
    case 'linear_invite':
      return runInvite(linear, payload, authorize);
    case 'save_fact':
      throw new Error('a saved fact is written by the action service, never through Linear');
    case 'forget_message':
      throw new Error('a message is forgotten by the action service, never through Linear');
    case 'update_person':
      throw new Error('a register change is written by the action service, never through Linear');
    case 'notion_create_page':
    case 'notion_append':
    case 'notion_remove_text':
    case 'notion_change_text':
    case 'notion_update_property':
      throw new Error('a Notion write is run by the action service, never through Linear');
    case 'linear_batch':
      throw new Error('a multi-step card is run step by step by the action service, never through Linear');
    case 'create_poll':
    case 'close_poll':
    case 'pin_message':
    case 'unpin_message':
      throw new Error('a poll or pin is run by the action service, never through Linear');
    case 'chat_reminder':
      throw new Error('a reminder is stored by the action service, never through Linear');
    case 'save_routine':
      throw new Error('a routine is stored by the action service, never through Linear');
    case 'ask_people':
    case 'withdraw_question':
      throw new Error('a question is stored by the action service, never through Linear');
    case 'remind_task':
      throw new Error('a reminder of a task is stored by the action service, never through Linear');
    case 'status_round':
      throw new Error('a status round is sent by the action service, never through Linear');
    case 'send_idea':
      throw new Error('an idea is stored by the action service, never through Linear');
    case 'meeting_create':
    case 'meeting_update':
    case 'meeting_cancel':
      throw new Error('a meeting is changed by the action service, never through Linear');
    case 'invite_person':
    case 'change_invite':
      throw new Error('an invite is made by the action service, never through Linear');
    case 'person_left':
      throw new Error('a leaving is begun by the action service, never through Linear');
    case 'delete_tasks':
      throw new Error('tasks are deleted by the action service, under its limit and Undo');
  }
}
