import { expandableQuote } from './format/html';
import { splitHtml } from './format/split';
import { formatNoteDate, noteByVersion, PATCH_NOTES, type PatchNote } from './patchNotes';
import { ROUTINES_KEPT_MAX, ROUTINES_MAX } from './skills/types';
import type { ToolName } from './tools/definitions';
import type { PlaceReason } from './tools/peopleCards';
import type { LeftOut } from './questions/types';
import { priorityLabel } from './linear/types';
import { escapeHtml, TELEGRAM_MAX_TEXT, truncate, visibleLength, type Pick } from './text';
import { MAX_IMAGE_BYTES, MAX_PDF_BYTES, MAX_TEXT_FILE_BYTES } from './model/files';
import { MAX_VIDEO_BYTES, MAX_VOICE_BYTES } from './model/transcribe';

// Every fixed word the bot says, in one place. The start lines, the card
// states and the brief are Telegram HTML (written here, so nothing in them
// comes from outside); every other fixed line is plain text. A line with
// several variants is an array; the caller picks one through the injected
// `Pick`. Jokes land on situations and on RaisBobo himself, never on a person.

/** On a card that waits again after a press that could not make all of it. */
export const TRY_AGAIN_BUTTON = 'Try again';
export const DO_IT_BUTTON = '✅ Do it';
/** The confirm button of a list of new tasks, and of a list that also changes or comments: the number of steps the press runs. */
export const createButton = (steps: number): string => `✅ Create ${steps}`;
export const doButton = (steps: number): string => `✅ Do ${steps}`;
export const CANCEL_BUTTON = 'Cancel';
/** The yes of a card that deletes tasks, and the button under its result that takes them back. */
export const DELETE_BUTTON = 'Delete';
export const UNDO_BUTTON = 'Undo';
export const SAVE_BUTTON = 'Save';
export const EDIT_BUTTON = 'Edit';
export const SAVE_FOR_EXECS_BUTTON = 'Leadership only';
export const SAVE_FOR_MEMBERS_BUTTON = 'Members too';
/** The last line of a save card while it waits: nothing is saved until one of the two save buttons is pressed. */
export const SAVE_QUESTION = 'Confidential for leadership, or shareable with members?';
/** First line inside the collapsed details of an answer. */
export const DETAILS_TITLE = 'Details:';
/** The button under a summary whose full answer is on a page. */
export const OPEN_FULL_ANSWER_BUTTON = 'Open full answer';
/** The buttons under an answer for a task or a page the app may show: both ways in a row that stands alone, else beside its name. */
export const OPEN_IN_RAIS_BUTTON = 'Open in Rais';
export const OPEN_IN_BROWSER_BUTTON = 'Open in browser';
export const BROWSER_BUTTON = 'Browser';
export const OPEN_IN_ADMIN = 'Open in admin';

/** The private line to the owner when a registered group got a new Telegram id. */
export const groupIdChanged = (name: string, key: string, oldId: number, newId: number): string =>
  `The Telegram id of the group "${name}" (${key}) changed from ${oldId} to ${newId}. Replace the old id everywhere in config/access.json and .env, the excluded chats included, then restart me. After a restart without it I leave the new group.`;

/** The log comment left in Linear after an issue change: what the asker requested, and that it is done. */
export const actionLog = (name: string, clauses: readonly string[]): string => {
  const sentence = `Log: ${name} asked to ${joinClauses(clauses)}`;
  return `${sentence}${sentence.endsWith('.') ? ' Done.' : '. Done.'}`;
};

/** The log comment left in Linear on a newly created issue. */
export const createIssueLog = (name: string): string => `Log: ${name} asked to create this issue. Done.`;

function joinClauses(clauses: readonly string[]): string {
  if (clauses.length <= 1) return clauses.join('');
  return `${clauses.slice(0, -1).join(', ')} and ${clauses[clauses.length - 1]!}`;
}

/** The wording of each change clause in an action log, with the value before the change when Linear gave it. */
export const actionLogClauses = {
  deadline: (before: string | null | undefined, after: string | null): string => {
    if (after === null) return before == null ? 'remove the deadline' : `remove the deadline ${before}`;
    return before == null || before === after ? `set the deadline to ${after}` : `update deadline from ${before} to ${after}`;
  },
  status: (before: string | null | undefined, after: string | undefined): string => {
    if (after === undefined || after === '') return 'change the status';
    return before == null || before === after ? `move the status to ${after}` : `move the status from ${before} to ${after}`;
  },
  assignee: (before: string | null | undefined, afterId: string | null, afterName: string | null | undefined): string => {
    if (afterId === null) return before == null ? 'remove the assignee' : `remove the assignee ${before}`;
    if (afterName == null) return 'change the assignee';
    return before == null || before === afterName ? `assign ${afterName}` : `reassign from ${before} to ${afterName}`;
  },
  title: (before: string | undefined, after: string): string => (before === undefined || before === after ? `rename the issue to "${after}"` : `rename the issue from "${before}" to "${after}"`),
  labelsAdded: (names: readonly string[]): string => `add ${names.length === 1 ? 'the label' : 'the labels'} ${names.join(', ')}`,
  labelsRemoved: (names: readonly string[]): string => `remove ${names.length === 1 ? 'the label' : 'the labels'} ${names.join(', ')}`,
  priority: (before: number | undefined, after: number): string => {
    const next = priorityLabel(after) ?? 'none';
    const previous = before === undefined ? null : priorityLabel(before);
    return previous === null || previous === next ? `change the priority to ${next}` : `change the priority from ${previous} to ${next}`;
  },
};

/** What a person Rais does not know reads in private (`src/bot/strangers.ts`). */
export const stranger = {
  text: "Hey! I don't think we know each other yet.\n\nAlready in UzSU? Ask your team to add you to their group, and we'll get properly acquainted.\n\nNot a member yet? You're welcome to join us.",
  button: { text: 'Join UzSU', url: 'https://studentsunion.uz/join' },
};

export const lines = {
  start: [
    '<b>Assalomu alaykum.</b> Ask me about UzSU or your Linear tasks. I propose, you confirm.',
  ],
  memberStart: [
    "<b>Assalomu alaykum.</b> I'm Rais, the elder of UzSU. Ask me about UzSU, short questions get short answers.",
  ],
  emptyMention: [
    'You called? Rais is listening. Ask me something.',
    'Yes? I came all this way. Ask me something.',
    "I heard my name and nothing else. Ask me something, I'll wait. I'm good at waiting.",
  ],
  tooLong: [
    'That is longer than my memoirs. Please keep it under 4000 characters.',
    'Too long for one sitting, even for me. Under 4000 characters, please.',
  ],
  rateLimited: [
    '⏳ 30 questions this hour. Rais needs his tea, back soon.',
  ],
  memberBudgetReached: [
    '🧾 Rais is doing his taxes. Come back later, and bring a calculator.',
    '🧾 Rais is buried in receipts doing his taxes. Ask me again later.',
    '🧾 Doing my taxes. Every answer this month is already declared. Come back later.',
  ],
  budgetReached: [
    "💤 This month's budget is spent. Back when the month turns.",
  ],
  budgetHeld: [
    '🫖 Too many questions at once. Try again in a minute.',
  ],
  busy: [
    '🫖 Too many questions at once. Try again in a minute.',
  ],
  failed: [
    '⚠️ That did not work, and it is my fault. Try again in a bit.',
  ],
  refusal: [
    "That one I won't answer. Ask me something else.",
    'Rais passes on that one. Ask me something else.',
  ],
  imageTooBig: [
    `🖼 That image is over ${MAX_IMAGE_BYTES / (1024 * 1024)} MB. Send a smaller one.`,
  ],
  pdfTooBig: [
    `📄 That PDF is over ${MAX_PDF_BYTES / (1024 * 1024)} MB. Send a smaller one.`,
  ],
  filesTooBig: [
    '📎 Those files are too big together. Send fewer or smaller ones.',
  ],
  pdfPagesUnknown: [
    '📄 I could not count the pages of that PDF, so I cannot read it. Send a plainer one.',
  ],
  fileUnsupported: [
    'I read photos, images (JPEG, PNG, GIF, WebP, HEIC), PDFs, spreadsheets, documents, slides and text files. That file is none of these.',
  ],
  fileTooBig: [
    `📄 That file is over ${MAX_TEXT_FILE_BYTES / (1024 * 1024)} MB. Send a smaller one.`,
  ],
  fileOldOffice: [
    '📄 That file is in an old Office format or has a password. Save it as XLSX, DOCX or PPTX without a password, or as a PDF.',
  ],
  fileApple: [
    '📄 I cannot read Pages, Numbers or Keynote files. Export it as a PDF.',
  ],
  fileMacros: [
    '📄 I do not open files with macros. Save it as XLSX, DOCX or PPTX, or as a PDF.',
  ],
  fileSecret: [
    '🔑 That looks like a file with keys or passwords, and I never read those. Better delete the message.',
  ],
  fileBroken: [
    '📄 That file is damaged, so I cannot read it. Save it again or send it as a PDF.',
  ],
  fileUnpacksTooBig: [
    '📄 That file is too big once it is unpacked. Send a smaller one.',
  ],
  fileBusy: [
    '⏳ I could not read that file just now. Try again in a minute.',
  ],
  fileEmpty: [
    '📄 There is no text in that file.',
  ],
  fileFailed: [
    '⚠️ I could not get that file from Telegram. Send it again.',
  ],
  chatFileNoAccess: [
    '🔒 I cannot open that for you.',
  ],
  chatFileGone: [
    '📎 That message was deleted, so I cannot get its file.',
  ],
  chatFileProtected: [
    '📎 That chat does not allow forwarding, so I cannot get the file. Send it to me here.',
  ],
  chatFileUnreachable: [
    '📎 I am no longer in that chat, so I cannot get the file. Send it to me here.',
  ],
  chatFileNone: [
    '📎 That message has no file I can read.',
  ],
  chatFileAgain: [
    '📎 I no longer have that file at hand. Ask me to find it again.',
  ],
  voiceOff: [
    "Rais can't listen to voice messages yet, his ears are at the repair shop. Type it out for me.",
  ],
  voiceTooLong: [
    '🎙 That voice message is over 5 minutes. Send a shorter one.',
  ],
  voiceTooBig: [
    `🎙 That voice message is over ${MAX_VOICE_BYTES / (1024 * 1024)} MB. Send a smaller one.`,
  ],
  videoTooLong: [
    '🎬 That video is over 5 minutes. Send a shorter one.',
  ],
  videoTooBig: [
    `🎬 That video is over ${MAX_VIDEO_BYTES / (1024 * 1024)} MB. Send a shorter one.`,
  ],
  voiceCapped: [
    "🎙 That's your 10 voice messages for today. Type it, or send more tomorrow.",
  ],
  voiceUnavailable: [
    '🎙 Voice is not available right now. Type it for me, please.',
  ],
  voiceOtherLanguage: [
    '🎙 I cannot listen to that language just now. Type it for me, please.',
  ],
  voiceFailed: [
    '⚠️ I could not listen to that voice message. Send it again, or type it.',
  ],
  voiceEmpty: [
    '🎙 I heard nothing in that voice message. Send it again, or type it.',
  ],
  fileRejected: [
    '⚠️ I could not read that file. Try another one.',
  ],
  cutOff: [
    '✂️ I ran out of room. Ask a narrower question.',
  ],
  tooManySteps: [
    'I went around in circles on that one. Try asking it more simply.',
    'Too many steps for one question, even for a wise man. Ask it more simply.',
  ],
  noAnswer: [
    'I have nothing useful to say to that. Try asking differently.',
    'Rais is speechless, which is rare. Try asking differently.',
  ],
  briefGreeting: [
    "Morning. RaisBobo was up early so you don't have to be. Sit, read, breathe.",
    'Good morning. The lists are in, and none of it is my fault. Mostly.',
    'Your morning brief, straight from Rais. Strong tea recommended.',
    'I got up at dawn so you could sleep.',
  ],
} as const;

/** Fixed headings and one-line states of the morning brief (Telegram HTML). */
export const briefText = {
  headings: {
    linear: 'Linear',
    mail: 'Mail',
    github: 'GitHub',
    health: 'Health',
    overdue: 'Overdue',
    dueToday: 'Due today',
    stuck: 'Stuck',
  },
  countries: { DE: 'Germany', UK: 'UK' },
  quiet: 'all quiet',
  unreadable: 'could not be read',
  openLinear: 'Open Linear',
  /** The brief as the app shows it. */
  card: {
    today: 'Today',
    late: 'Late',
    soon: (days: number): string => `Next ${days} days`,
    review: 'To review',
    also: 'Also',
    nothing: 'Nothing is waiting for you today.',
    meetingsOpen: 'Not every meeting could be checked',
    unmatched: 'Some Linear tasks are missing, your account was not found there',
    unreached: (names: string): string => `Reminders did not reach ${names}`,
  },
} as const;

export const toast = {
  notYours: 'Only the person who asked can press this.',
  expired: 'Too late, this card expired.',
  handled: 'Already handled.',
  stale: 'This button no longer works.',
  /** Telegram or the source message could not be looked up, so the card still waits. Also sent as a message, when the press was answered before that was known. */
  unchecked: 'I could not check the message just now. Press again in a moment.',
  noteGone: 'This note has changed since, or it is gone.',
  undoLate: 'The minute to undo has passed.',
  notesFull: 'Memory is full. Delete a note first.',
} as const;

/** The lines under an answer that changed the notes about its asker, and what an undo turns each into. */
export const noteLine = {
  sign: '🔖',
  done: { remembered: 'Remembered', updated: 'Updated memory', forgot: 'Forgot' },
  undone: { remembered: 'Not remembered', updated: 'Kept', forgot: 'Kept' },
  many: (count: number): string => `${count} ${count === 1 ? 'note' : 'notes'}`,
  /** The undo button: the arrow alone, never a word for it. */
  undo: '↩',
} as const;

/** The status line of a card that has ended; a card still waiting has none. */
export const cardStatus = {
  pending: null,
  done: '✅ Done',
  created: '✅ Created',
  failed: '⚠️ Linear did not confirm. Check the issue before retrying.',
  cancelled: 'Cancelled.',
  /** The asker corrected the request, and a newer card holds the corrected one. */
  replaced: 'Replaced by the card below.',
  expired: '⏳ Not confirmed in time, nothing changed.',
  interrupted: '⚠️ Interrupted, nothing confirmed. Check Linear before asking again.',
  /** The change was sent and Linear's answer was lost. */
  unconfirmed: '⚠️ Not confirmed, it may already be in Linear. Check before asking again.',
} as const;

/** Why a single action is not done when it was possibly made, whatever its kind. */
export const MAY_BE_DONE = '⚠️ Not confirmed, it may be done already. Check before asking again.';

/** Why nothing of Linear is open to somebody at a press, whatever they asked for, and the way back. */
export const NO_LINEAR_ACCOUNT = 'no Linear account is linked to you now. Leadership can connect it in the people register.';

/** The status line of a Linear card refused at the press, before any change. */
export const linearStatus = {
  /** A repeated new issue or comment that was found in Linear instead of made again. */
  found: {
    /** Linear refused the repeat: an earlier request of the same person, whose answer was lost, had made it. */
    already: 'Already in Linear from your earlier request.',
    /** The answer to the repeat was lost too, so either request may have made it. */
    in_linear: 'In Linear.',
  },
  rejected: {
    team: '⚠️ Not changed: that issue or team is not one of your Linear teams now.',
    group: '⚠️ Not changed: that issue or team is not one of your Linear teams that this chat may see now.',
    assignee: "⚠️ Not changed: the new assignee is not a member of the issue's team.",
    unlinked: `⚠️ Not changed: ${NO_LINEAR_ACCOUNT}`,
    account_gone: '⚠️ Not changed: your account is no longer linked to Linear.',
    unchecked: '⚠️ Not changed: your Linear teams could not be checked. Try again later.',
  },
} as const;

/** The status lines of a Linear invite card that ended without the change it showed. */
export const inviteStatus = {
  failed: '⚠️ Linear did not confirm. Check the team or project before retrying.',
  /** Linear itself said no, for the key, the plan or the role; it does not say which in words that can be shown. */
  refused: (workspace: string | null): string => `⚠️ Linear refused this${workspace === null ? '' : ` in ${workspace}`}. Nothing changed.`,
  /** A new address that already has an open invite: no second one was sent. */
  pending: (person: string | null): string => `${person === null ? 'Already' : `${person} already`} has a pending Linear invite. Nothing changed.`,
  /** A new address that already belongs to a Linear user: no invite was sent. */
  existing: (person: string | null): string => `${person === null ? 'Already' : `${person} already`} has a Linear account. Nothing changed.`,
} as const;

/** The cards that take somebody's Linear access away or give it back. */
export const peopleStatus = {
  failed: '⚠️ Linear did not confirm. Check the workspaces before asking again.',
  unconfirmed: 'Linear did not answer, so this may be done. Check there before asking again.',
  /** A place of a card that Linear itself refused. */
  refused: '⚠️ Linear refused this. Nothing changed.',
  undoSuspend: 'Letting them back in undoes the suspension.',
  undoReactivate: 'Suspending undoes this.',
} as const;

/** The people who may do what an exec may not, for a workspace of this country. */
export const topLeadership = (country: 'DE' | 'UK' | null): string => (country === null ? 'the owner of Rais' : `the top leadership of ${country === 'DE' ? 'Germany' : 'the UK'}`);

/** Why a change of somebody's Linear access is not made, as the rest of a sentence; a null person is the one already named above it. */
export function peopleReason(reason: PlaceReason, person: string | null, country: 'DE' | 'UK' | null): string {
  const them = person ?? 'them';
  const they = person === null ? 'they are' : `${person} is`;
  const haveNot = person === null ? 'they have not' : `${person} has not`;
  switch (reason) {
    case 'not_allowed':
    case 'other_country':
      return `only ${topLeadership(country)} can do this`;
    case 'own_account':
      return `you cannot add your own account, only ${topLeadership(country)} can do this`;
    case 'foreign_team':
      return `that team is not yours, only ${topLeadership(country)} can do this`;
    case 'not_all_own_teams':
      return `${person === null ? 'not all their teams there are' : `not every team of ${person} there is`} yours, only ${topLeadership(country)} can do this`;
    case 'hidden_teams':
      return `${person ?? 'they'} may be in teams I cannot see, only ${topLeadership(country)} can do this`;
    case 'unknown_rank':
      return `I cannot tell what role ${person === null ? 'they have' : `${person} has`}, so only the owner of Rais can do this`;
    case 'same_rank':
    case 'higher_rank':
      return `only the owner of Rais can do this for ${them}`;
    case 'owner':
      return 'nobody can do this to the owner of Rais';
    case 'self':
      return 'nobody can do this to their own account';
    case 'rais':
      return 'this is my own account';
    case 'application':
      return 'this is an application and not a person';
    case 'last_team':
      return `it is now ${person === null ? 'their last team' : `the last team of ${person}`} there, ask me to suspend instead`;
    case 'other_team':
      return `${they} in another team there by now, ask me again`;
    case 'not_joined':
      return `${haveNot} accepted the invite yet`;
    case 'cancel_invite_instead':
      return `${haveNot} accepted the invite yet, ask me to cancel the invite instead`;
    case 'last_active':
      return `${they} the last active person there`;
    case 'already_suspended':
      return `${they} already suspended`;
    case 'already_active':
      return `${person === null ? 'they already have' : `${person} already has`} access`;
    case 'not_reached':
      return 'the run was interrupted before this';
    case 'gone':
    case 'changed':
      return 'this is no longer as the card showed it, ask me again';
    case 'lapsed':
      return 'you may no longer do this';
    case 'by_linear':
    case 'unchecked':
      return 'Linear could not be asked, try again later';
  }
}

/** The result line of an interrupted linear_batch card, followed by the issues it named. */
export const updateIssuesStatus = {
  interrupted: 'Interrupted: some of these changes may already be in Linear, check them:',
  /** The whole text of a list nobody confirmed in time; `onlyNew` when every step makes a new task. */
  expired: (count: number, onlyNew: boolean): string => {
    const what = onlyNew ? (count === 1 ? 'task was not created' : 'tasks were not created') : count === 1 ? 'change was not made' : 'changes were not made';
    return `⏳ Not confirmed in time. ${count} ${what}. Ask me again for a new card.`;
  },
  /** Ends the names of a broken-off run when it was to make `count` more changes. */
  more: (count: number): string => `and ${count} more`,
  notChanged: 'Not changed:',
  /** `notChanged` for one step told apart from the others. */
  notRun: 'Not changed.',
  /** Leads the names of the steps the asker left out at the press. */
  leftOut: 'Left out:',
  /** Leads what was asked for and is not on a card of several changes. */
  notIncluded: 'Not included:',
  /** The first line of one page of a resolved linear_batch card that has several. */
  page: (page: number, pages: number): string => `Page ${page} of ${pages}`,
  /** The line of a long card while its steps run. */
  running: (done: number, total: number): string => `Running: ${done} of ${total}`,
  /** The header of a long card while its steps run (`total` is the number of steps, in HTML). */
  progressHeader: (total: number): string => `<b>${total} Linear changes</b>`,
  /** The header suffix of one page of a long card that has not run yet. */
  cardPage: (page: number, pages: number): string => ` · page ${page} of ${pages}`,
  /** The line of a step that was sent and whose answer was lost: `target` is its title or issue, already escaped. */
  unknown: (target: string): string => `${target}: not confirmed, it may already be in Linear. Check before asking again.`,
  /** The line on the first page of a long result when `count` more steps did not succeed than fit on it. */
  moreNotDone: (count: number): string => `${count} more ${count === 1 ? 'step' : 'steps'} did not succeed.`,
  /** The button that shows the page before or after the one shown. */
  previous: '‹ Previous',
  next: 'Next ›',
} as const;

/** Why a confirmed Notion card was not run, in the words of what it would have done. */
const notionRefusals = (done: 'written' | 'removed') => ({
  changed: `⚠️ Not ${done}: the page changed meanwhile. Nothing changed. Ask again.`,
  page: `⚠️ Not ${done}: the page is no longer in the knowledge index for that workspace. Nothing changed.`,
  field: `⚠️ Not ${done}: the field changed since this card was posted. Ask again.`,
  unread: `⚠️ Not ${done}: Notion could not be read. Nothing changed. Ask again.`,
});

/** The status line of a Notion card that has ended with a write, a failure or no outcome. */
export const notionStatus = {
  done: 'Written to Notion.',
  failed: '⚠️ Notion did not confirm. Check the page before retrying.',
  interrupted: '⚠️ Interrupted, nothing confirmed. Check the Notion page before asking again.',
  partial: '⚠️ Partly written to Notion: a later part failed. Check the page before retrying.',
  rejected: notionRefusals('written'),
  notRemoved: notionRefusals('removed'),
} as const;

/** What a removal card says when only some of its lines went: which are gone, which one Notion did not confirm, which were not removed. */
export const notionRemovedInPart = (gone: readonly string[], unconfirmed: string | null, stayed: readonly string[]): string =>
  [
    '⚠️ Only part was removed. Check the page before asking again.',
    'Gone from the page:',
    ...gone,
    ...(unconfirmed === null ? [] : ['Notion did not confirm:', unconfirmed]),
    ...(stayed.length === 0 ? [] : ['Not removed:', ...stayed]),
  ].join('\n');

/** What a removal card says once its lines are gone. */
export const notionRemoved = (lines: number): string => `Removed. Notion keeps ${lines === 1 ? 'it' : 'them'} in the page history.`;

/** The status line of a save card that has ended with a save, failed to save, or stopped without an outcome. */
export const saveStatus = {
  exec: 'Saved for leadership.',
  members: 'Saved for leadership and members.',
  failed: '⚠️ Not saved. Ask again.',
  interrupted: '⚠️ Interrupted, save not confirmed. Check before saving again.',
} as const;

/** The status line of a people register card that has ended. */
export const personStatus = {
  done: 'Saved in the register.',
  failed: '⚠️ Not saved. Ask again.',
  interrupted: '⚠️ Interrupted, save not confirmed. Check the register before asking again.',
  rejected: {
    conflict: '⚠️ Not saved: that name, email or Telegram username already belongs to someone else.',
    stale: '⚠️ Not saved: the entry changed after this card was posted. Ask again.',
    missing: '⚠️ Not saved: the person is no longer in the register.',
    own_country: '⚠️ Not saved: you cannot change the country of your own entry. Somebody else from leadership can do it.',
  },
} as const;

/** The status line of a poll or pin card that has ended. */
export const pollStatus = {
  done: {
    create_poll: 'Poll posted.',
    close_poll: 'Poll closed.',
    pin_message: 'Message pinned.',
    unpin_message: 'Message unpinned.',
  },
  failed: '⚠️ Not confirmed. Check the chat before asking again.',
  interrupted: '⚠️ Interrupted, nothing confirmed. Check the chat before asking again.',
  rejected: {
    rights: '⚠️ Not done: I have no right to pin messages here. Make me an admin who can pin, then ask again.',
    closed: '⚠️ Not done: that poll is already closed.',
  },
} as const;

/** The status line of a reminder card that has ended. */
export const reminderStatus = {
  /** A reminder card is posted only in a group, and the reminder comes in the topic it was set in. */
  done: (when: string): string => `✅ Rais posts it here on ${when}.`,
  failed: '⚠️ Not confirmed. Ask again.',
  interrupted: '⚠️ Interrupted, nothing confirmed. Ask for the list of reminders before asking again.',
  rejected: {
    past: '⚠️ Not set: that time has already passed. Ask again with a later time.',
    full: '⚠️ Not set: this chat already has too many active reminders. Cancel one first.',
    excluded: '⚠️ Not set: this chat is excluded from memory, and a reminder keeps its text.',
  },
} as const;

/** What a card says of a routine that stays silent when there is nothing to tell. */
export const ONLY_WHEN_IT_MATTERS = 'Only when it matters';

/** The status line of a routine card that has ended, and the result that takes its place. */
export const routineStatus = {
  done: (title: string, times: string, next: string): string => `✅ ${title}: ${times}. Next on ${next}.`,
  saved: (next: string): string => `✅ Saved. Next on ${next}.`,
  failed: '⚠️ Not saved. Ask again.',
  interrupted: '⚠️ Interrupted, nothing confirmed. Ask for the list of routines before asking again.',
  rejected: {
    routines_full: `⚠️ Not saved: ${ROUTINES_MAX} routines are on already. Stop one first.`,
    routines_kept: `⚠️ Not saved: ${ROUTINES_KEPT_MAX} routines are kept already. Delete one in the app first.`,
    routine_changed: '⚠️ Not saved: it was changed after this card was made. Ask again.',
    routine_gone: '⚠️ Not saved: this routine is gone.',
    routine_key: '⚠️ Not saved: a routine holds no access key of any feedback.',
    no_brief: '⚠️ Not saved: the morning brief does not come to you.',
  },
} as const;

/** What Edit on a routine card asks in Telegram; the reply makes the card anew. */
export const EDIT_QUESTION = 'What should change?';

/** What was sent to the developer, as the first word of what says it. */
export const IDEA_NAMES = { idea: 'Idea', fault: 'Fault', report: 'Report' } as const;

/** The status line of an idea card that has ended. */
export const ideaStatus = {
  done: (kind: keyof typeof IDEA_NAMES): string => `${IDEA_NAMES[kind]} sent to the developer.`,
  failed: '⚠️ Not sent. Ask again.',
  interrupted: '⚠️ Interrupted, nothing confirmed. Ask again.',
} as const;

/** The status line of a meeting card (schedule, change or cancel) that has ended, and the result lines of a done one. */
export const meetingStatus = {
  failed: '⚠️ Google did not confirm. Check the calendar before asking again.',
  interrupted: '⚠️ Interrupted, nothing confirmed. Ask for the list of meetings before asking again.',
  /** A scheduled meeting whose Meet link could not be switched to open access. */
  notOpen: '⚠️ The meeting is scheduled, but its Meet link is not open: people may have to ask to join. Open the call settings in Google Meet.',
  /** A change or cancel Google confirmed whose record in Rais could not be written: the list may lag behind. */
  late: '⚠️ Google Calendar has the change, but Rais could not record it yet: the list of meetings may show the old details for a while.',
  rejected: {
    not_connected: '⚠️ Not done: Google Calendar is not connected. Ask leadership to reconnect it with /calendar.',
    past: '⚠️ Not done: that time has already passed. Ask again with a later time.',
    far: '⚠️ Not done: that time is too far ahead. Ask again with an earlier time.',
    limit: '⚠️ Not done: the limit of meetings per day is reached. Try again tomorrow.',
    not_yours: '⚠️ Not done: only the person who asked for this meeting, or leadership, can change it.',
    gone: '⚠️ Not done: this meeting is already cancelled or gone from the calendar.',
    changed: '⚠️ Not done: this meeting changed since the card was posted. Ask again.',
    too_many: '⚠️ Not done: a meeting can have at most 20 invitees.',
    unavailable: '⚠️ Not done: Google did not answer clearly about this meeting. Ask again.',
    title: '⚠️ Not done: a meeting title cannot hold an email address or a link.',
  },
} as const;

/** The result line of a done meeting card; the title is already escaped. */
export const meetingDone = {
  create: (title: string): string => `Meeting scheduled: "${title}".`,
  update: (title: string): string => `Meeting changed: "${title}".`,
  cancel: (title: string): string => `Meeting cancelled: "${title}".`,
} as const;

/** The status line of a forget card that has ended with a delete, or could not confirm one. */
export const forgetStatus = {
  done: 'Message forgotten.',
  failed: '⚠️ Not confirmed. Ask again.',
} as const;

/** The private /help of an exec: what the assistant does and its commands (Telegram HTML). */
export function assistantHelp(withBrief: boolean, withCalendar = false): string {
  return [
    '<b>What I can do</b>',
    'Ask me about UzSU or your Linear tasks, here or with @ in a group. I propose, you confirm.',
    '',
    '/deep: think harder, slower',
    ...(withBrief ? ['/brief: the morning brief now'] : []),
    '/tasks: your open tasks',
    ...(withCalendar ? ['/calendar: connect or check the Rais Google account'] : []),
    '/skills: everything you can send',
    '/whatsnew: what is new in Rais (or a version such as 0.1)',
    '/help: this message',
  ].join('\n');
}

/** What /skills shows in the private chat (Telegram HTML): the person's own skills, the built-in ones and the bot's own commands. */
export function allSkills(own: readonly { name: string; text: string }[], builtIn: readonly { name: string; line: string }[], withFeedback: boolean): string {
  const rows = (list: readonly { name: string; line: string }[]): string => list.map(({ name, line }) => `/${escapeHtml(name)}: ${escapeHtml(truncate(line, 80))}`).join('\n');
  const commands = [
    ...builtIn,
    ...(withFeedback ? [{ name: 'feedback', line: 'Give feedback' }, { name: 'my_feedback', line: 'My feedback' }] : []),
  ];
  return [...(own.length === 0 ? [] : [`<b>Yours</b>\n${rows(own.map(({ name, text }) => ({ name, line: text })))}`]), `<b>Built in</b>\n${rows(commands)}`].join('\n\n');
}

/** Where /cases leads in the private chat (Telegram HTML): a link that opens them, or the way there without one. */
export const casesHint = (url: string | undefined, inApp: boolean): string =>
  url === undefined || !inApp ? 'Your feedback is in the app: open My profile, then Feedback.' : `<a href="${url}?startapp=cases">Open your feedback</a>`;

/** The first words of the live status while Rais starts working; one is picked. */
export const statusIntro = [
  'Rais is putting his glasses on.',
  'One moment. Rais is thinking, and it is a dignified process.',
  'Rais is stirring his tea and his thoughts.',
  'Rais knows the answer is here somewhere. Looking.',
  'Rais is rolling up his sleeves. Slowly.',
] as const;

/** Rotating status verbs while Rais works and no tool is running. */
export const statusVerbs = [
  'Raisonating...',
  'Combobulating...',
  'Consulting the elders...',
  'Stroking the beard...',
  'Brewing chai...',
  'Polishing the glasses...',
  'Overthinking it, wisely...',
  'Pondering gravely...',
  'Adjusting the cushions...',
  'Clearing the throat...',
  'Recalling the old days...',
  'Sipping tea thoughtfully...',
  'Smoothing the robe...',
  'Humming a wise tune...',
  'Bamboozling the bureaucracy...',
  'Dusting off wisdom...',
  'Squinting meaningfully...',
  'Nodding slowly...',
  'Wisdomizing...',
  'Unfolding the map...',
  'Plov-thinking...',
  'Flipping through memories...',
  'Warming up the brain...',
  'Fact-marinating...',
  'Pacing the corridor...',
  'Discombobulating, then recombobulating...',
  'Rehearsing the answer...',
  'Elder-brewing...',
  'Consulting a very old notebook...',
  'Overcomplicating, gracefully...',
  'Untangling the thoughts...',
  'Summoning the committee in my head...',
  'Dunking a biscuit...',
  'Cracking the knuckles...',
  'Rolling the thoughts around...',
  'Pretending this was easy...',
  'Ruminating like a professor...',
  'Negotiating with the Wi-Fi...',
  'Cooking up wisdom...',
  'Marinating the idea...',
] as const;

const knowledgeVerbs = [
  'Dusting off the archives...',
  'Flipping through the handbook...',
  'Consulting the scrolls...',
  'Rummaging in the library...',
] as const;
const linearVerbs = [
  'Looking up the tasks...',
  'Going through the list...',
  'Checking who does what...',
  'Reading the task...',
] as const;
const chatVerbs = [
  'Scrolling back through the chat...',
  'Eavesdropping on the past...',
  'Digging through old messages...',
  'Rewinding the conversation...',
] as const;
const mailVerbs = [
  'Opening the mailbag...',
  'Sniffing the inbox...',
  'Reading between the lines...',
  'Sorting the letters...',
] as const;
const peopleVerbs = [
  'Flipping the address book...',
  'Asking around the office...',
  'Tracking someone down...',
  'Checking the guest list...',
] as const;
const notionVerbs = [
  'Rummaging through Notion...',
  'Untangling Notion...',
  'Exploring the Notion maze...',
  'Opening yet another page...',
] as const;

/** The verbs of the live status while a tool runs, by what the tool does. */
export function statusToolVerbs(tool: string): readonly string[] {
  switch (tool) {
    case 'search_knowledge':
    case 'get_knowledge_page':
      return knowledgeVerbs;
    case 'list_issues':
    case 'get_issue':
      return linearVerbs;
    case 'search_chat_memory':
    case 'open_chat_file':
    case 'ask_chat_history':
    case 'summarize_chat':
    case 'status_round':
    case 'status_round_report':
      return chatVerbs;
    case 'search_mail':
    case 'get_mail':
      return mailVerbs;
    case 'find_people':
    case 'list_positions':
    case 'invite_person':
    case 'change_invite':
    case 'person_left':
    case 'who_left':
    case 'ask_people':
    case 'list_questions':
    case 'change_question':
    case 'remind_about_task':
      return peopleVerbs;
    default:
      return tool.startsWith('notion_') ? notionVerbs : statusVerbs;
  }
}

/** What a step of a running answer does, by its tool. Shown in every state of the step, so it reads as a plan and a record alike. */
const workSteps: Readonly<Record<ToolName | 'web_search', string>> = {
  list_issues: 'List Linear tasks',
  get_issue: 'Read a Linear task',
  list_teams: 'Look up Linear teams',
  list_people: 'Look up people in Linear',
  list_team_members: 'Look up the members of a Linear team',
  list_projects: 'List Linear projects',
  get_project: 'Read a Linear project',
  list_views: 'Look up Linear views',
  linear_invite: 'Prepare a Linear invite',
  linear_remove: 'Prepare a Linear removal',
  linear_suspend: 'Prepare a Linear suspension',
  linear_reactivate: 'Prepare letting somebody back into Linear',
  linear_cancel_invite: 'Prepare canceling a Linear invite',
  search_knowledge: 'Search the knowledge base',
  get_knowledge_page: 'Read a knowledge base page',
  search_mail: 'Search the mail',
  get_mail: 'Read an email',
  search_chat_memory: 'Search the chat history',
  open_chat_file: 'Open a file from a chat',
  ask_chat_history: 'Read through the chat history',
  summarize_chat: 'Summarize a chat',
  find_people: 'Look up people',
  list_positions: 'Look up positions',
  invite_person: 'Prepare an invite',
  change_invite: 'Prepare a change to an invite',
  person_left: 'Prepare the card of a leaving',
  who_left: 'Look up who left',
  update_person: 'Prepare a change to the people register',
  save_to_knowledge: 'Prepare a fact to save',
  forget_message: 'Prepare to forget a message',
  notion_create_page: 'Prepare a Notion page',
  notion_append: 'Prepare an addition to a Notion page',
  notion_remove_text: 'Prepare a removal from a Notion page',
  notion_change_text: 'Prepare a text change on a Notion page',
  notion_update_property: 'Prepare a change to a Notion page',
  create_poll: 'Prepare a poll',
  close_poll: 'Prepare to close a poll',
  poll_results: 'Read the results of a poll',
  poll_non_voters: 'Look up who has not voted',
  pin_message: 'Prepare to pin a message',
  unpin_message: 'Prepare to unpin a message',
  whats_new: 'Look up what is new in Rais',
  read_google_file: 'Read a Google file',
  ask_code: 'Look into the code',
  mention_people: 'Mention people',
  open_my_details: 'Open the details form',
  list_missing_details: 'Look up missing details',
  ask_people: 'Prepare a question',
  list_questions: 'Read the questions and their answers',
  change_question: 'Change a question',
  remind_about_task: 'Prepare a task reminder',
  propose_idea: 'Prepare a message for the developer',
  propose_feedback: 'Prepare the feedback card',
  set_reminder: 'Prepare a reminder',
  list_reminders: 'List reminders',
  cancel_reminder: 'Cancel a reminder',
  set_routine: 'Prepare a routine',
  list_routines: 'List routines',
  stop_routine: 'Stop a routine',
  sticker_switch: 'Use the sticker switch',
  remember: 'Update memory',
  forget_notes: 'Update memory',
  create_meeting: 'Prepare a meeting',
  list_meetings: 'List meetings',
  update_meeting: 'Prepare a change to a meeting',
  cancel_meeting: 'Prepare to cancel a meeting',
  set_due_date: 'Prepare a new due date',
  set_state: 'Prepare a new state for a task',
  assign: 'Prepare a new assignee',
  update_issue: 'Prepare changes to a Linear task',
  linear_batch: 'Prepare several Linear changes',
  add_comment: 'Prepare a Linear comment',
  delete_task: 'Prepare deleting a task',
  create_issue: 'Prepare a Linear task',
  status_round: 'Ask people for their status',
  status_round_report: 'Read the answers of a status round',
  web_search: 'Search the web',
};

/** The text of a step in the Mini App; a tool nobody knows is named by the model alone and never shown. */
export function workStep(tool: string): string {
  return Object.prototype.hasOwnProperty.call(workSteps, tool) ? workSteps[tool as keyof typeof workSteps] : 'Look something up';
}

/** What happened to a step that did not work, and what it means. */
export const workNotes = {
  failed: 'This did not work. The answer goes on without it.',
  not_run: 'Rais did not get to this. The answer goes on without it.',
} as const;

/** One fixed line, picked among its variants. */
export function line(name: keyof typeof lines, pick: Pick): string {
  return pick(lines[name]);
}

const REST_FAILED = '⚠️ The rest did not work, and it is my fault.';

/** The lines that ask for the same question again, each with what stands in its place once the turn changed something or posted a card: asking again would do that twice. */
const AFTER_CHANGE: Partial<Record<keyof typeof lines, string>> = {
  failed: REST_FAILED,
  busy: REST_FAILED,
  budgetHeld: REST_FAILED,
  memberBudgetReached: REST_FAILED,
  tooManySteps: REST_FAILED,
  cutOff: '✂️ I ran out of room for the rest.',
  fileRejected: '⚠️ I could not read that file.',
  fileBusy: '⏳ I could not read that file just now.',
  fileFailed: '⚠️ I could not get that file from Telegram.',
  // An empty answer leaves nothing known to have failed.
  noAnswer: '',
};

/** The words for after a change, given beside a line where the line is made; nothing for a line that may stand as it is. */
export function afterChange(name: keyof typeof lines): { after?: string } {
  const after = AFTER_CHANGE[name];
  return after === undefined ? {} : { after };
}

/** The line for a PDF with more pages than the tier reads. */
export function pdfTooLongLine(maxPages: number): string {
  return `📄 That PDF has more than ${maxPages} pages. I read up to ${maxPages}.`;
}

/** The line for the files of one message past the most that are read. */
export function filesNotReadLine(limit: number, left: number): string {
  return `📎 ${left} ${left === 1 ? 'file was' : 'files were'} left out: one message takes at most ${limit}.`;
}

/** The daily cap line of a member, with the configured limit in it. */
export function memberCappedLine(limit: number, pick: Pick): string {
  return pick([
    `🍵 That's your ${limit} questions for today. Even my doctor asks fewer. Tomorrow, inshallah.`,
    `🍵 ${limit} questions. I admire the curiosity, and I'll admire it again tomorrow.`,
    `🍵 You've used all ${limit} for today. I'd answer more, but my tea went cold three questions ago. Tomorrow.`,
  ]);
}

/** The introduction posted when RaisBobo is added to a group. */
export const intro = {
  execLead: (notion: boolean): string =>
    `🕵️ Assalomu alaykum, leadership. I'm Rais Bobo, Rais for short. ${notion ? 'I read your Notion, ' : 'I '}keep an eye on your Linear, and touch nothing until you press the button. Everything I can do is below; it's a long list, I've lived a long time.`,
  memberLead:
    "🕵️ Assalomu alaykum. I'm Rais Bobo, Rais for short. Ask me anything about UzSU and I'll answer briefly, which at my age is a miracle. Everything I can do is below.",
  doorOnlyLead: "🕵️ Assalomu alaykum. I'm Rais Bobo, Rais for short. I mind the door here, and I'm watching.",
  howToAsk: "In here, mention me or reply to one of my messages, otherwise I assume you're talking to someone younger.",
};

/**
 * One patch note as Telegram HTML: the version, date and title heading, then
 * one bullet line per item inside an expandable quote.
 */
export function patchNoteBlock(note: PatchNote): string {
  const heading = `<b>Rais ${escapeHtml(note.version)}</b> · ${formatNoteDate(note.date)} · ${escapeHtml(note.title)}`;
  const items = note.items.map((item) => `• ${escapeHtml(item)}`).join('\n');
  return `${heading}\n${expandableQuote(items)}`;
}

const WHATS_NEW_HEADER = `<b>What's new in Rais</b>`;

/** The message sent to the owner after an update. */
export function patchNoteMessage(note: PatchNote): string {
  return [WHATS_NEW_HEADER, '', patchNoteBlock(note)].join('\n');
}

/** The reply of /whatsnew: the given notes, newest first. */
export function whatsNewMessage(notes: readonly PatchNote[]): string {
  return [WHATS_NEW_HEADER, ...notes.flatMap((note) => ['', patchNoteBlock(note)])].join('\n');
}

/** How many versions one /whatsnew page holds, unless the page would pass Telegram's message limit. */
export const WHATS_NEW_PAGE_SIZE = 5;
/** Prefix of the callback data of the /whatsnew page buttons: `wn:<page>`, one-based. */
export const WHATS_NEW_CALLBACK_PREFIX = 'wn:';
const WHATS_NEW_CALLBACK = /^wn:([1-9]\d{0,3})$/;

/** One inline button of a /whatsnew page. */
export interface WhatsNewButton {
  text: string;
  callback_data: string;
}

/** One page of /whatsnew: its HTML, its keyboard, and where it sits between the pages. */
export interface WhatsNewPage {
  html: string;
  /** Empty when everything fits on one page. */
  keyboard: WhatsNewButton[][];
  /** One-based page number. */
  page: number;
  pages: number;
}

/** The notes a /whatsnew argument selects, newest first: one exact version, or every version for plain, `all` or an unknown argument. */
function whatsNewNotes(argument: string, notes: readonly PatchNote[]): readonly PatchNote[] {
  const wanted = argument.trim();
  if (wanted !== '' && wanted.toLowerCase() !== 'all') {
    const found = noteByVersion(wanted, notes);
    if (found !== undefined) return [found];
  }
  return [...notes].reverse();
}

/**
 * Packs whole version blocks into page bodies of at most `WHATS_NEW_PAGE_SIZE`
 * versions and `limit` visible characters, with `labelReserve` characters kept
 * free in the header line for the page label. A version too large for a page
 * of its own is split by splitHtml into chunks, each on its own page.
 */
function packWhatsNewPages(blocks: readonly string[], limit: number, labelReserve: number): string[] {
  const headerLength = visibleLength(WHATS_NEW_HEADER) + labelReserve;
  const pages: string[] = [];
  let current: string[] = [];
  let used = headerLength;
  const flush = (): void => {
    if (current.length > 0) {
      pages.push(current.join('\n\n'));
      current = [];
      used = headerLength;
    }
  };
  for (const block of blocks) {
    if (current.length >= WHATS_NEW_PAGE_SIZE) flush();
    const addition = 2 + visibleLength(block);
    if (used + addition <= limit) {
      current.push(block);
      used += addition;
      continue;
    }
    if (current.length > 0) {
      flush();
      if (used + addition <= limit) {
        current.push(block);
        used += addition;
        continue;
      }
    }
    const room = limit - headerLength - 2;
    const chunks = splitHtml(block, Math.max(1, room));
    for (const [index, chunk] of chunks.entries()) {
      if (index === chunks.length - 1) {
        current.push(chunk);
        used = headerLength + 2 + visibleLength(chunk);
      } else {
        pages.push(chunk);
      }
    }
  }
  flush();
  return pages;
}

/** The page bodies with room for their own page label once the page count is known. */
function whatsNewPageBodies(blocks: readonly string[], limit: number): string[] {
  if (blocks.length === 0) return [];
  let bodies = packWhatsNewPages(blocks, limit, 0);
  for (let round = 0; bodies.length > 1 && round <= blocks.length + 8; round += 1) {
    const total = bodies.length;
    const next = packWhatsNewPages(blocks, limit, visibleLength(` · ${total}/${total}`));
    bodies = next;
    if (next.length === total) break;
  }
  // Re-pack once with the larger reserve of the final page count so no page can exceed the limit by its label width.
  if (bodies.length > 1) bodies = packWhatsNewPages(blocks, limit, visibleLength(` · ${bodies.length}/${bodies.length}`));
  return bodies;
}

/** The pages of a run of blocks, with their labels and their Newer and Older buttons. */
function whatsNewPages(blocks: readonly string[], limit: number): WhatsNewPage[] {
  const bodies = whatsNewPageBodies(blocks, limit);
  const pages = bodies.length;
  return bodies.map((body, index) => {
    const page = index + 1;
    const label = pages > 1 ? ` · ${page}/${pages}` : '';
    const buttons: WhatsNewButton[] = [];
    if (page > 1) buttons.push({ text: '‹ Newer', callback_data: `${WHATS_NEW_CALLBACK_PREFIX}${page - 1}` });
    if (page < pages) buttons.push({ text: 'Older ›', callback_data: `${WHATS_NEW_CALLBACK_PREFIX}${page + 1}` });
    return {
      html: `${WHATS_NEW_HEADER}${label}\n\n${body}`,
      keyboard: buttons.length > 0 ? [buttons] : [],
      page,
      pages,
    };
  });
}

/**
 * The first page of /whatsnew for an argument: the newest `WHATS_NEW_PAGE_SIZE`
 * versions on each page for an empty, `all` or unknown argument, one version
 * for an exact version such as `0.1`. Null when there are no notes.
 */
export function whatsNewPageFor(argument: string, notes: readonly PatchNote[] = PATCH_NOTES, limit = TELEGRAM_MAX_TEXT): WhatsNewPage | null {
  const blocks = whatsNewNotes(argument, notes).map(patchNoteBlock);
  return whatsNewPages(blocks, limit)[0] ?? null;
}

/** The page a `wn:<page>` callback asks for; null for malformed data or a page out of range. */
export function whatsNewPageFromCallback(data: string, notes: readonly PatchNote[] = PATCH_NOTES, limit = TELEGRAM_MAX_TEXT): WhatsNewPage | null {
  const match = WHATS_NEW_CALLBACK.exec(data);
  if (!match) return null;
  const blocks = [...notes].reverse().map(patchNoteBlock);
  return whatsNewPages(blocks, limit)[Number(match[1]) - 1] ?? null;
}

/** The buttons of a card that offers to send an idea to the developer. */
export const IDEA_SEND_BUTTON = 'Send';
export const IDEA_LATER_BUTTON = 'Not now';

/** The buttons of the card of a question to people. */
export const QUESTION_SEND_BUTTON = 'Send';
export const QUESTION_SKIP_BUTTON = 'Skip';

/** The status line of a question card that has ended. */
export const questionStatus = {
  done: (people: number): string => `Question sent to ${people} ${people === 1 ? 'person' : 'people'}.`,
  failed: '⚠️ Not sent. Ask again.',
  interrupted: '⚠️ Interrupted, it may have been sent. Check before asking again.',
  /** Why a press sent nothing. */
  rejected: {
    question_not_allowed: '⚠️ Not sent. You can no longer ask everyone on this card. Ask again.',
    question_unchecked: '⚠️ Not sent. Who you may ask could not be checked. Ask again.',
    question_daily: '⚠️ Not sent. You have sent all your questions for today.',
    question_full: '⚠️ Not sent. Somebody on this card has too many open questions. Ask again without them.',
    question_gone: '⚠️ Nothing to withdraw, the question is gone already.',
  },
  /** The card that withdraws a question. */
  withdraw: {
    done: 'Question withdrawn.',
    failed: '⚠️ Not withdrawn. Ask again.',
    interrupted: '⚠️ Interrupted, it may be withdrawn already. Check before asking again.',
  },
} as const;

/** The card that withdraws a question, and its buttons. */
export const withdrawCard = {
  header: 'Withdraw this question?',
  what: 'Withdraw a question',
  note: 'Its answers are deleted and the messages taken back.',
  yes: 'Withdraw',
  no: 'Keep',
} as const;

/** The card of a status round that waits for a yes, as after tasks of others were read. */
export const statusRoundCard = {
  header: 'Ask for a status?',
  what: 'Ask for a status',
  note: 'Each assignee is asked in the topic of their team.',
  done: '✅ Status asked.',
  failed: '⚠️ Nobody was asked.',
  notAsked: (skipped: readonly { identifier: string; assignee: string | null; reason: string }[]): string =>
    `Not asked: ${skipped.map(({ identifier, assignee, reason }) => `${identifier} (${assignee === null ? '' : `${assignee}, `}${reason})`).join(', ')}.`,
  unlinked: `Not asked: ${NO_LINEAR_ACCOUNT}`,
  truncated: (count: number, most: number): string => `${count} more issues matched and were not asked (at most ${most} per round).`,
  interrupted: '⚠️ Interrupted, some may have been asked. Check the chat before asking again.',
} as const;

/** The cards of invites by link, made in the chat. */
export const inviteCard = {
  header: 'Invite by link',
  again: 'New invite link',
  withdraw: 'Withdraw invite',
  create: 'Create link',
  withdrawYes: 'Withdraw',
  share: 'Share link',
  oldStops: 'The old link stops working.',
  stops: 'The link stops working.',
  ready: (until: string): string => `Share the link. It works once, until ${until}.`,
  withdrawn: 'Invite withdrawn.',
  failed: '⚠️ Not done. Ask again.',
  interrupted: '⚠️ Interrupted. Look at the open invites before asking again.',
  /** Why a press made nothing. */
  rejected: {
    link_refused: '⚠️ Not done. You can’t invite for this position.',
    link_full: '⚠️ Not done. 20 invites are open. Withdraw one first.',
    link_gone: '⚠️ Not done. This invite is not open any more.',
    link_unfit: '⚠️ Not done. Check the name, position and email, and ask again.',
  },
} as const;

/** A line for each person or file a question card leaves out. */
export function questionLeftOut(one: LeftOut): string {
  switch (one.why) {
    case 'self':
      return 'You cannot ask yourself';
    case 'unreachable':
      return `Not reachable: ${one.name}`;
    case 'not_allowed':
      return `You cannot ask ${one.name}`;
    case 'full':
      return `${one.name} has ${one.open} open questions`;
    case 'file_too_big':
      return `Larger than 20 MB: ${one.name}`;
    case 'file_refused':
      return `Telegram refused the file: ${one.name}`;
  }
}

/** The messages of a question in Telegram. */
export const questionCopy = {
  sign: '💬',
  label: 'Question',
  from: 'from',
  fromYou: 'from you',
  answer: 'Answer',
  open: 'Open',
  fileCaption: 'File for your question',
  answerFileCaption: 'File for your answer',
  withdrawn: 'Question withdrawn',
  /** What somebody who replied with an answer reads back. */
  answerSent: (asker: string): string => `Answer sent to ${asker}`,
  answerChanged: 'Answer changed',
  closed: 'This question is closed',
  notAnAnswer: 'That is not an answer. Reply with text, a photo, a document or a voice message.',
  notSaved: 'Not saved. Send it again.',
  filesLeftOut: (kept: number): string => `Only the first ${kept} files were taken.`,
  waiting: (count: number): string => `${count} questions wait for you`,
  someone: 'Somebody',
  noAnswer: (names: string): string => `No answer: ${names}`,
  notReached: (names: string): string => `Not reached: ${names}`,
  files: (count: number): string => `${count} ${count === 1 ? 'file' : 'files'}`,
} as const;

/** The message in the private chat about what was asked in the Mini App. */
export const recapCopy = {
  open: 'Open chat',
  heading: 'Summary of your conversation in the app',
  asked: (question: string): string => `You asked: ${question}`,
  mainChat: 'Main chat',
  deleted: 'Deleted in the app',
  moreChats: (count: number): string => `and ${count} more ${count === 1 ? 'chat' : 'chats'}`,
};
