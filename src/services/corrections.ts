import type { ListedCard, PendingKind } from '../store/types';
import { invitePlaces, stepPayload, type ActionPayload } from '../tools/actions';
import type { ReplyMeans } from '../tools/definitions';
import { isPeopleCardKind } from '../tools/peopleSchemas';

// Which waiting card a new card corrects. Decided here from the two payloads and the asker's own words: a card takes the
// place of an earlier one when it writes everything the earlier one would on the same existing thing, when the asker's
// words correct it for certain, when the asker changes that card and the new one is its new version, or when the asker
// replies to it and the model that writes the new one says it is that card corrected, which the code guards. When in
// doubt both cards stay: an extra card costs a press, a lost one costs the request.

/** One thing a card writes: what it is about, and which parts of it the card sets. */
interface Write {
  target: string;
  parts: readonly string[];
}

/** A posted card that may still be corrected. */
export interface PostedCard {
  id: string;
  messageId: number;
  payload: ActionPayload;
  /** The message the card answers: cards of one turn never replace each other. Null for a card this process did not post. */
  questionId: number | null;
  postedAt: Date;
  /** What its row is bound to, as `ListedCard.origins`. */
  origins: ListedCard['origins'];
}

/** Two names or titles that differ only in case, spacing or punctuation are the same. */
const plain = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const present = (fields: Record<string, unknown>): string[] => Object.entries(fields).flatMap(([name, value]) => (value === undefined ? [] : [name]));

/** What a card writes, with `named` true for a new thing, which only its title identifies. Null when nothing identifies it. */
function writesOf(payload: ActionPayload): { writes: Write[]; named: boolean } | null {
  const one = (target: string, parts: readonly string[] = [], named = false): { writes: Write[]; named: boolean } => ({ writes: [{ target, parts }], named });
  switch (payload.kind) {
    case 'set_due_date':
      return one(`issue:${payload.issueId}`, ['dueDate']);
    case 'set_state':
      return one(`issue:${payload.issueId}`, ['state']);
    case 'assign':
      return one(`issue:${payload.issueId}`, ['assignee']);
    case 'update_issue': {
      const { newTitle, stateId, dueDate, assigneeId, priority, addedLabelIds = [], removedLabelIds = [] } = payload;
      const labels = [...addedLabelIds.map((id) => `+${id}`), ...removedLabelIds.map((id) => `-${id}`)];
      return one(`issue:${payload.issueId}`, [...present({ title: newTitle, state: stateId, dueDate, assignee: assigneeId, priority }), ...labels]);
    }
    case 'linear_batch': {
      const steps = payload.steps.map((step) => writesOf(stepPayload(payload.askerName, step)));
      if (steps.some((step) => step === null)) return null;
      return { writes: steps.flatMap((step) => step!.writes), named: steps.some((step) => step!.named) };
    }
    case 'create_issue':
      return one(`new-issue:${plain(payload.title)}`, [], true);
    case 'linear_invite':
      // Two teams of one person are two invites, so the place is part of what is written.
      return one(`invite:${payload.email.toLowerCase()}`, invitePlaces(payload).flatMap(({ teamId, projectId }) => [`team:${teamId}`, `project:${projectId}`]));
    // Every place is part of what is written, so a card replaces an earlier one only when it holds all of its places.
    case 'linear_remove':
    case 'linear_suspend':
    case 'linear_reactivate':
    case 'linear_cancel_invite':
      return one(`access:${payload.kind}:${payload.email.toLowerCase()}`, payload.places.map((place) => (place.do === 'cancel_invite' ? place.inviteId : place.do === 'remove' ? place.membershipId : place.accountId)));
    case 'save_fact':
      return one(`fact:${payload.sourceChatId}:${payload.sourceMessageId}`);
    case 'forget_message':
      return one(`forget:${payload.chatId}:${payload.messageId}`);
    // Every task is part of what is written, so a card replaces an earlier one only when it holds all of its tasks.
    case 'delete_tasks':
      return one('delete', payload.tasks.map((task) => task.issueId));
    case 'update_person':
      return one(`person:${payload.personId ?? `new:${plain(payload.personName)}`}`, payload.changes.map((change) => change.field));
    case 'notion_create_page':
      return one(`new-page:${plain(payload.title)}`, [], true);
    case 'notion_update_property':
      return one(`property:${payload.targetId}:${payload.property}`);
    // The blocks are parts of one write, so a removal replaces an earlier one only when it takes all of its lines.
    case 'notion_remove_text':
      return one(`remove-from:${payload.targetId}`, payload.blocks.map((block) => block.id));
    case 'notion_change_text':
      return one(`change:${payload.block.id}:${plain(payload.old)}`);
    case 'create_poll':
      return one(`new-poll:${plain(payload.question)}`, [], true);
    case 'close_poll':
      return one(`close:${payload.pollId}`);
    case 'pin_message':
      return one(`pin:${payload.messageId}`);
    case 'unpin_message':
      return one(`unpin:${payload.messageId}`);
    case 'chat_reminder':
      return one(`new-reminder:${plain(payload.text)}`, [], true);
    case 'save_routine':
      if (payload.of === 'brief') return one('brief');
      if (payload.skill !== null) return one(`routine-of:${payload.skill.id}`);
      return payload.routineId === null ? one(`new-routine:${plain(payload.title)}`, [], true) : one(`routine:${payload.routineId}`);
    // Each person is a part, so a card for somebody else never takes the place of one by itself.
    case 'ask_people':
      return one(`new-question:${plain(payload.text)}`, payload.people.map(({ userId }) => String(userId)), true);
    case 'withdraw_question':
      return one(`withdraw-question:${payload.questionId}`);
    case 'remind_task':
      return one(`remind:${payload.issueId}`, payload.userIds.map(String), true);
    case 'status_round':
      return one('status-round', payload.issues.map(({ identifier }) => identifier), true);
    case 'invite_person':
      return one(`new-position-invite:${plain(payload.firstName)}`, [], true);
    case 'person_left':
      return one(`person-left:${payload.userId}:${payload.country}`);
    case 'change_invite':
      return one(`position-invite:${payload.inviteId}`, [payload.action]);
    case 'send_idea':
      return one(`new-idea:${plain(payload.title)}`, [], true);
    case 'meeting_create':
      return one(`new-meeting:${plain(payload.title)}`, [], true);
    case 'meeting_update': {
      const { newTitle, newStartAt, newDurationMin, addInvitees, removeInvitees } = payload;
      return one(`meeting:${payload.meetingId}`, [
        ...present({ title: newTitle, start: newStartAt, length: newDurationMin }),
        ...addInvitees.map((email) => `+${email.toLowerCase()}`),
        ...removeInvitees.map((email) => `-${email.toLowerCase()}`),
      ]);
    }
    case 'meeting_cancel':
      return one(`cancel:${payload.meetingId}`);
    // Two comments, or two texts for one page, are two writes: only the asker's words tell a correction.
    case 'add_comment':
    case 'notion_append':
      return null;
  }
}

/** The changes of one issue share a family, whichever tool wrote the card, and so do a removal from teams and a suspension: leaving the last team is one. */
function familyOf(kind: PendingKind): string {
  if (kind === 'linear_remove') return 'linear_suspend';
  return kind === 'set_due_date' || kind === 'set_state' || kind === 'assign' ? 'update_issue' : kind;
}

const word = (alternatives: string): string => `(?<![\\p{L}])(?:${alternatives})(?![\\p{L}])`;
/** "no, ...", "sorry, ...", "i meant ...": the message starts by taking the last thing back. A bare "no" or "not" before more words does not count. */
const OPENS_CORRECTION = new RegExp(
  `^[^\\p{L}\\p{N}]*(?!${word('no[,.!]? (?:problem|worries|rush|thanks|thank you)')})` +
    `(?:${word("no|nope|sorry|oops|correction|wrong|nein|falsch|нет|не|yo[ʻʼ'‘’`]?q|йўқ|xato")}\\s*(?:[^\\p{L}\\s]|$)|` +
    `(?:${word("no|sorry|oops|wait|actually|nein|нет|yo[ʻʼ'‘’`]?q|йўқ")}[^\\p{L}]+)?${word('i meant?|ich meinte?|я имела? в виду')})`,
  'iu',
);
/**
 * The mark of a correction in chats: the only asterisk of the message, right after its last word ("Sardor Jiyanov*") or
 * right before its first ("*Sardor"). Two are bold, italics or a footnote with its mark, and one beside a space starts a
 * list line or a footnote or stands for something else ("5 *").
 */
const starred = (words: string): boolean => {
  const text = words.trim();
  return text.split('*').length === 2 && (/^\*[\p{L}\p{N}]/u.test(text) || /[\p{L}\p{N}.!?)"'’”]\*$/u.test(text));
};
const opensCorrection = (words: string): boolean => OPENS_CORRECTION.test(words) || starred(words);
/** Wording that may point back at a card, or belong to a request of its own ("new task: order badges, put it in UK OPS"). */
const POINTS_BACK = new RegExp(
  word("instead|(?:make|change|move|set|put|push|switch|rename|call|assign) (?:it|that|this|them)|not|wait|no|actually|stattdessen|lieber|nicht|вместо|лучше|не|emas"),
  'iu',
);
const ADDS = new RegExp(word("also|another|too|as well|one more|second one|auch|noch|zusätzlich|yana|ham|тоже|ещё|еще|также"), 'iu');
/** Wording of a request of its own, whatever the message opens with: "sorry, forgot: create a task ...", "no, that one is fine. now create ...". */
const ASKS_ANEW = new RegExp(
  word("create|new|forgot|forgotten|erstell\\p{L}*|neue?[rsn]?|vergessen|созда\\p{L}*|нов\\p{L}*|забыл\\p{L}*|yarat\\p{L}*|yangi|unut\\p{L}*"),
  'iu',
);
/** Wording that asks for one more thing beside what is there: "add the drinks". */
const ASKS_TO_ADD = new RegExp(word("add|adding|hinzu\\p{L}*|füg\\p{L}*|ergänz\\p{L}*|добав\\p{L}*|qo[ʻʼ'‘’`]?sh\\p{L}*|қўш\\p{L}*"), 'iu');
/** Words that only join: "and drinks please" asks for one more thing, "make it Friday and give it to Bek" does not. */
const JOINING = word('and|plus|und|и|va|ва|hamda|ҳамда');
const JOINS = new RegExp(JOINING, 'iu');
const OPENS_JOINING = new RegExp(`^[^\\p{L}\\p{N}]*${JOINING}`, 'iu');
/** Wording that takes something out of a list: "remove Oyatullo", "without the badges". The Uzbek ending "siz" is "without" after a name, and "you" after a verb ("qilasiz"). */
const TAKES_OUT = new RegExp(
  word("remove|delete|drop|without|except|exclude|leave out|take out|(?:leave|take) \\p{L}+ out|entfern\\p{L}*|streich\\p{L}*|lösch\\p{L}*|ohne|außer|убер\\p{L}*|удал\\p{L}*|без|кроме|olib tashla\\p{L}*|o[ʻʼ'‘’`]?chir\\p{L}*|[\\p{L}ʻʼ'‘’`]+(?<![ay]|yap|[iu]b|[gkq]an)siz|олиб ташла\\p{L}*|ўчир\\p{L}*|\\p{L}+(?<![аяй]|яп|[иу]б|[гкқ]ан)сиз"),
  'iu',
);
/** "Madinasiz", without Madina: after a or y the ending alone could be a verb's, so the name has to be one on the card. */
const saysWithout = (words: string, name: string | null | undefined): boolean => {
  const said = plain(words).split(' ');
  return plain(name ?? '').split(' ').some((part) => part !== '' && (said.includes(`${part}siz`) || said.includes(`${part}сиз`)));
};
/** Shortest title word that tells what a message is about. */
const SUBJECT_LETTERS = 3;
/** Two words that start with this many equal letters are one word in another form ("flyer", "flyers"). */
const SAME_STEM_LETTERS = 4;

/** What a card for a new thing is called, or the text it adds: the subject a message has when it asks for that thing. */
function subjectsOf(payload: ActionPayload): string[] {
  switch (payload.kind) {
    case 'linear_batch':
      return payload.steps.flatMap((step) => subjectsOf(stepPayload(payload.askerName, step)));
    case 'create_issue':
    case 'notion_create_page':
    case 'send_idea':
    case 'save_routine':
    case 'meeting_create':
      return [payload.title];
    case 'invite_person':
      return [payload.firstName];
    case 'person_left':
      return [payload.name];
    case 'create_poll':
      return [payload.question];
    case 'add_comment':
      return [payload.body];
    case 'chat_reminder':
    case 'notion_append':
    case 'ask_people':
    case 'withdraw_question':
      return [payload.text];
    case 'remind_task':
      return [payload.title];
    case 'notion_remove_text':
      return payload.blocks.map((block) => block.text);
    case 'notion_change_text':
      return [payload.after];
    default:
      return [];
  }
}

const sameWord = (a: string, b: string): boolean =>
  a === b || (a.length >= SAME_STEM_LETTERS && b.length >= SAME_STEM_LETTERS && a.slice(0, SAME_STEM_LETTERS) === b.slice(0, SAME_STEM_LETTERS));

/** Whether the message itself names the thing the card is for, so it reads as a request of its own. */
function namesSubject(words: string, payload: ActionPayload): boolean {
  const said = plain(words).split(' ');
  return subjectsOf(payload).some((subject) => plain(subject).split(' ').some((part) => part.length >= SUBJECT_LETTERS && said.some((heard) => sameWord(heard, part))));
}

/** Whether the message may take an earlier request back: then the asker's newest card is named to the model with it. */
export const takesBack = (words: string): boolean => TAKES_OUT.test(words) || (!ADDS.test(words) && (opensCorrection(words) || POINTS_BACK.test(words)));

/** Whether the asker's words take an earlier request back; `certain` when the message opens that way or carries the asterisk. */
function correction(words: string, next: ActionPayload): 'certain' | 'pointing' | null {
  if (ADDS.test(words)) return null;
  if (opensCorrection(words)) return 'certain';
  return POINTS_BACK.test(words) && !namesSubject(words, next) ? 'pointing' : null;
}

/** Whether `next` writes everything `old` would, on the same targets, so `old` pressed later could only undo it. */
function covers(next: ActionPayload, old: ActionPayload): { named: boolean } | null {
  const before = writesOf(old);
  const after = writesOf(next);
  if (before === null || after === null) {
    // Two texts for one place are two writes; words that point back make the second one a new version of the first.
    const samePlace =
      (old.kind === 'add_comment' && next.kind === 'add_comment' && old.issueId === next.issueId) ||
      (old.kind === 'notion_append' && next.kind === 'notion_append' && old.targetId === next.targetId);
    return samePlace ? { named: true } : null;
  }
  const all = before.writes.every((write) => after.writes.some((other) => other.target === write.target && write.parts.every((part) => other.parts.includes(part))));
  return all ? { named: before.named } : null;
}

/**
 * Whether `next` is the list of new tasks `old` with some of them left out: each of its tasks is there, for the same person on the same board. Words that
 * ask for one more thing mean the same list only when the day and the text are the same too: else it is a second one.
 */
function leavesOut(next: ActionPayload, old: ActionPayload, words: string): boolean {
  const whole = ADDS.test(words);
  const tasks = (payload: ActionPayload): string[] | null => {
    const steps = stepsOf(payload);
    return steps.every((step) => step.kind === 'create_issue') ? steps.map((step) => JSON.stringify([plain(step.title), step.teamId, step.assigneeId, ...(whole ? [step.dueDate, step.description] : [])])) : null;
  };
  const left = tasks(old);
  const kept = tasks(next);
  if (left === null || kept === null || kept.length >= left.length) return false;
  const out = [...stepsOf(old)];
  const shorter = kept.every((task) => {
    const at = left.indexOf(task);
    if (at >= 0) [left, out].forEach((list) => list.splice(at, 1));
    return at >= 0;
  });
  return shorter && (TAKES_OUT.test(words) || out.some((step) => step.kind === 'create_issue' && saysWithout(words, step.assigneeName)));
}

/** Whether both cards set one and the same part, on whatever target; cards without parts always do. A new state for one task does not correct a due date of another. */
function sharesPart(next: ActionPayload, old: ActionPayload): boolean {
  const partsOf = (payload: ActionPayload): string[] => writesOf(payload)?.writes.flatMap((write) => write.parts) ?? [];
  const before = partsOf(old);
  const after = partsOf(next);
  return before.length === 0 || after.length === 0 || after.some((part) => before.includes(part));
}

/**
 * The card of the asker that their message means: the one it changes, as the Mini App names it, the one it replies to,
 * or the newest one, which the turn told the model the words mean.
 */
export type MeantCard =
  /** `titles`: what each of its actions is about, in order, as the asker was shown it. */
  | { by: 'change'; cardId: string; titles: readonly string[] }
  /** `payload`: the card as it stood when the turn began, since a press clears its row. */
  | { by: 'reply'; cardId: string; payload: ActionPayload }
  /** A reply to a card that is not there to be replaced: an ended one, or one that is not the asker's here. */
  | { by: 'reply'; cardId: null }
  | { by: 'words'; cardId: string };

/** A card not posted yet. */
export interface NextCard {
  payload: ActionPayload;
  /** What each of its actions is about, as the asker is shown it. */
  titles: readonly string[];
  /** Unset outside a reply to a card of the asker, and when the model did not say it readably. */
  means?: ReplyMeans | undefined;
}

type Step = Exclude<ActionPayload, { kind: 'linear_batch' }>;
const stepsOf = (payload: ActionPayload): Step[] => (payload.kind === 'linear_batch' ? payload.steps.map((step) => stepPayload(payload.askerName, step)) : [payload]);

const LEAVE_OUT = 'Leave out: ';

/**
 * A change of a list as the page sends it, read against the titles of the list: the asker's own words, without the title
 * of the changed step before them and without the lines that name the steps left out, and how often each title is named so.
 */
function readChange(words: string, titles: readonly string[]): { own: string; out: Map<string, number> } {
  const out = new Map<string, number>();
  const own = words.split('\n').filter((line) => {
    const title = line.startsWith(LEAVE_OUT) ? line.slice(LEAVE_OUT.length).trim() : null;
    if (title === null || !titles.some((name) => name.trim() === title)) return true;
    out.set(title, (out.get(title) ?? 0) + 1);
    return false;
  });
  const text = own.join('\n');
  const heads = titles.map((title) => `${title.trim()}: `).filter((head) => text.startsWith(head));
  return { own: text.slice(Math.max(0, ...heads.map((head) => head.length))).trim(), out };
}

/** What one step writes; a text is one with its place and its words. `once`: each such write is one of its own, so two of them need two. */
function writeOf(step: Step): Write & { once: boolean } {
  if (step.kind === 'add_comment') return { target: `comment:${step.issueId}:${plain(step.body)}`, parts: [], once: true };
  if (step.kind === 'notion_append') return { target: `text:${step.targetId}:${plain(step.text)}`, parts: [], once: true };
  const { writes, named } = writesOf(step)!;
  return { ...writes[0]!, once: named };
}

/** Whether `next` writes everything these steps do. With `sameTeam`, a new task of one title in another team is another task. */
function writesAll(next: readonly Step[], steps: readonly Step[], sameTeam: boolean): boolean {
  const placed = (step: Step): Write & { once: boolean } => {
    const write = writeOf(step);
    return sameTeam && step.kind === 'create_issue' ? { ...write, target: `${write.target}:${step.teamId}` } : write;
  };
  const free = next.map(placed);
  return steps.map(placed).every((write) => {
    const at = free.findIndex((other) => other.target === write.target && write.parts.every((part) => other.parts.includes(part)));
    if (at >= 0 && write.once) free.splice(at, 1);
    return at >= 0;
  });
}

/** The existing thing a step acts on, whichever part of it the step sets. Null for a step that makes a new thing. */
function thingOf(step: Step): string | null {
  switch (step.kind) {
    case 'set_due_date':
    case 'set_state':
    case 'assign':
    case 'update_issue':
    case 'add_comment':
      return `issue:${step.issueId}`;
    case 'notion_append':
    case 'notion_remove_text':
    case 'notion_change_text':
    case 'notion_update_property':
      return `page:${step.targetId}`;
    case 'meeting_update':
    case 'meeting_cancel':
      return `meeting:${step.meetingId}`;
    case 'update_person':
      return step.personId === null ? null : `person:${step.personId}`;
    case 'close_poll':
      return `poll:${step.pollId}`;
    case 'pin_message':
    case 'unpin_message':
      return `message:${step.messageId}`;
    case 'forget_message':
      return `message:${step.chatId}:${step.messageId}`;
    case 'linear_remove':
    case 'linear_suspend':
    case 'linear_reactivate':
    case 'linear_cancel_invite':
      return `access:${step.email.toLowerCase()}`;
    // An invite and a saved fact are made by the press, like a task.
    case 'linear_invite':
    case 'save_fact':
    case 'create_issue':
    case 'notion_create_page':
    case 'create_poll':
    case 'chat_reminder':
    case 'ask_people':
    case 'remind_task':
    case 'withdraw_question':
    case 'status_round':
    case 'send_idea':
    case 'meeting_create':
    case 'invite_person':
    case 'delete_tasks':
      return null;
    case 'change_invite':
      return `position-invite:${step.inviteId}`;
    case 'person_left':
      return `person-left:${step.userId}:${step.country}`;
    case 'save_routine':
      return step.of === 'own' && step.routineId === null ? null : writesOf(step)!.writes[0]!.target;
  }
}

/** Whether an invite among `steps` is for the same address, or for the same place, as one of `next`; without one there is nothing to tell apart. */
function sameInvite(next: readonly Step[], steps: readonly Step[]): boolean {
  const invites = (of: readonly Step[]): Extract<Step, { kind: 'linear_invite' }>[] => of.flatMap((step) => (step.kind === 'linear_invite' ? [step] : []));
  return invites(steps).every((old) => invites(next).some((step) => step.email.toLowerCase() === old.email.toLowerCase() || invitePlaces(step).some((place) => invitePlaces(old).some((other) => place.teamId === other.teamId && place.projectId === other.projectId))));
}

/** Whether `steps` act on existing things only and `next` on none of them: then `next` is a request of its own. */
function onOtherThings(next: readonly Step[], steps: readonly Step[]): boolean {
  const things = steps.map(thingOf);
  return !things.includes(null) && !next.some((step) => things.includes(thingOf(step)));
}

/**
 * Whether `next` acts on a thing `old` acts on, or both make a new one, which has no target to compare: there the
 * wording decides, and for an invite its address or place.
 */
function sharesThing(next: ActionPayload, old: ActionPayload): boolean {
  const things = stepsOf(old).map(thingOf);
  return stepsOf(next).some((step) => things.includes(thingOf(step))) && sameInvite(stepsOf(next), stepsOf(old));
}

/** Whether every title of `old` is among those of `next`, each as often. */
function holdsTitles(next: readonly string[], old: readonly string[]): boolean {
  const free = next.map(plain);
  return old.map(plain).every((title) => {
    const at = free.indexOf(title);
    if (at >= 0) free.splice(at, 1);
    return at >= 0;
  });
}

/** A card about one person's place in Linear: an invite, or a change of their access. */
const isAboutPerson = ({ kind }: ActionPayload): boolean => kind === 'linear_invite' || isPeopleCardKind(kind);
const personOf = (payload: ActionPayload): string | null => ('email' in payload && typeof payload.email === 'string' ? payload.email.toLowerCase() : null);

/**
 * Whether `next` is the new version of the card the asker changes. Between two cards about a person it is, for another
 * person too, unless the words ask for one more: the card for the wrong one must not stay to be pressed. Else it is when
 * it writes everything that card would, whatever the words are, but for words that ask for one more and a task of the same title in another team. Else it is
 * when the words ask for nothing more or new, both hold a kind of action in common, `next` holds no fewer of them, a
 * card that only changes existing things shares one of them with `next`, and an invite is still for that person or that
 * place. A word that only joins asks for more when it opens the message, or when `next` lost a title of that card. The
 * steps the message leaves out do not count.
 */
function newVersion(next: ActionPayload, nextTitles: readonly string[], old: ActionPayload, titles: readonly string[], words: string): boolean {
  const { own, out } = readChange(words, titles);
  const named = (title: string): number => titles.filter((other) => other.trim() === title.trim()).length;
  // Of two steps with one title the message does not tell which is left out: then both are looked for, and only their number counts less.
  const stays = (_: unknown, index: number): boolean => (out.get(titles[index]?.trim() ?? '') ?? 0) < named(titles[index] ?? '');
  const kept = stepsOf(old).filter(stays);
  const leftOut = [...out].reduce((sum, [title, times]) => sum + Math.min(times, named(title)), 0);
  const steps = stepsOf(next);
  if (kept.length === 0) return false;
  // A routine card holds one thing, and its change is the answer to what should change: "also on Friday" asks for no second one.
  if (old.kind === 'save_routine' && next.kind === 'save_routine') return !onOtherThings(steps, kept);
  const adds = ADDS.test(own);
  if (isAboutPerson(old) && isAboutPerson(next) && !adds && !ASKS_TO_ADD.test(own) && (personOf(old) === personOf(next) || !OPENS_JOINING.test(own))) return true;
  if (writesAll(steps, kept, adds)) return true;
  if (leavesOut(next, old, own)) return true;
  const joins = OPENS_JOINING.test(own) || (JOINS.test(own) && !holdsTitles(nextTitles, titles.filter(stays)));
  if (own === '' || adds || joins || ASKS_TO_ADD.test(own) || ASKS_ANEW.test(own) || onOtherThings(steps, kept) || !sameInvite(steps, kept)) return false;
  const families = new Set(kept.map((step) => familyOf(step.kind)));
  return steps.some((step) => families.has(familyOf(step.kind))) && steps.length >= stepsOf(old).length - leftOut;
}

/**
 * Whether `next` is the card `old` the asker replied to, put right. The model that wrote `next` says so; without its word
 * only a certain correction does. Either way `next` holds each kind of action of `old` as often, unless the words take one
 * out, and then none of another kind.
 */
function correctsReplied({ payload: next, means }: NextCard, old: ActionPayload, words: string): boolean {
  const certain = correction(words, next) === 'certain' && !ASKS_ANEW.test(words);
  if (means === 'own_request' || (means === undefined && !certain)) return false;
  const kinds = (payload: ActionPayload): string[] => stepsOf(payload).map((step) => familyOf(step.kind));
  const before = kinds(old);
  const after = kinds(next);
  if (TAKES_OUT.test(words) || stepsOf(old).some((step) => step.kind === 'create_issue' && saysWithout(words, step.assigneeName))) return after.every((kind) => before.includes(kind));
  return before.every((kind) => {
    const at = after.indexOf(kind);
    if (at >= 0) after.splice(at, 1);
    return at >= 0;
  });
}

/** Whether `next` takes the place of the card `old` the asker replied to: it is that card put right, or writes all of it on the same existing thing. */
export function takesReplied(next: NextCard, old: ActionPayload, words: string): boolean {
  return covers(next.payload, old)?.named === false || correctsReplied(next, old, words);
}

/**
 * The waiting cards, oldest first, that a new card of the turn `questionId` takes the place of. When the message changes
 * a card or replies to one, `meant`, the words are about that one, so they correct no other: beside it only a card the new
 * one writes all of goes. The card under change goes when the new one is its new version (`newVersion`), the card replied
 * to by `takesReplied`.
 * Words alone correct only a card posted after `wordsSince` and the card the turn told the model they mean; one the new
 * card writes all of goes however long it waits. The named one, once older, goes by words that open as a correction only
 * when the new card is for the same thing: by then "no, ..." may start another request.
 */
export function correctedCards(waiting: readonly PostedCard[], posting: NextCard, questionId: number, words: string, wordsSince: Date, meant?: MeantCard): PostedCard[] {
  const { payload: next, titles } = posting;
  const earlier = waiting.filter((card) => card.questionId !== questionId);
  const same = earlier.flatMap((card) => {
    const covered = covers(next, card.payload);
    return covered === null ? [] : [{ card, named: covered.named }];
  });
  const covered = same.filter(({ named }) => !named).map(({ card }) => card);
  if (meant !== undefined && meant.by !== 'words') {
    return earlier.filter((card) => {
      if (card.id !== meant.cardId) return covered.includes(card);
      return meant.by === 'change' ? newVersion(next, titles, card.payload, meant.titles, words) : takesReplied(posting, card.payload, words);
    });
  }
  if (covered.length > 0) return covered;
  const named = meant?.cardId;
  const meantByWords = (card: PostedCard): boolean => card.postedAt > wordsSince || card.id === named;
  // The older cards beside the named one stay, but count when the words leave open which card of that turn is meant.
  const namedTurn = earlier.find((card) => card.id === named)?.questionId ?? null;
  const recent = earlier.filter((card) => meantByWords(card) || (namedTurn !== null && card.questionId === namedTurn));
  const longer = recent.findLast((card) => meantByWords(card) && leavesOut(next, card.payload, words));
  if (longer !== undefined) return [longer];
  const wording = correction(words, next);
  if (wording === null) return [];
  // A title alone does not make two cards one request, so only the last turn that left such a card is meant, and only
  // when it left one. Without a card of that title, words that open as a correction mean the last card of this kind.
  const lastOnly = (cards: readonly PostedCard[], turn: number | null | undefined): PostedCard[] => {
    const meant = cards.filter((card) => card.questionId === turn);
    return meant.length === 1 ? meant.filter(meantByWords) : [];
  };
  const titled = same.map(({ card }) => card).filter((card) => recent.includes(card));
  if (titled.length > 0) return lastOnly(titled, titled.at(-1)!.questionId);
  if (wording !== 'certain' || ASKS_ANEW.test(words)) return [];
  const alike = (card: PostedCard): boolean => familyOf(card.payload.kind) === familyOf(next.kind) && sharesPart(next, card.payload);
  return lastOnly(recent.filter(alike), recent.at(-1)?.questionId).filter((card) => card.postedAt > wordsSince || sharesThing(next, card.payload));
}
