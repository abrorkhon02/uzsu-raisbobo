import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { toolList } from '../../src/tools/definitions';

// Every column of the tables of positions, invites, leaving, pictures, task reminders and stickers is either something a tool takes or answers with, or is
// left out for a written reason. A new column fails here until it has one or the other.

/** The column, and where the chat has it: `tool.parameter` for one a tool takes, `list_positions answer` for one it says. */
const COVERED: Record<string, string> = {
  'Position.telegramId': 'list_positions.name',
  'Position.country': 'list_positions.country',
  'Position.team': 'list_positions.team',
  'Position.rank': 'list_positions.rank',
  'Position.title': 'invite_person.title',
  'Position.state': 'list_positions.vacant',
  'Position.since': 'list_positions answer',
  'PositionInvite.firstName': 'change_invite.first_name',
  'PositionInvite.country': 'change_invite.country',
  'PositionInvite.team': 'change_invite.team',
  'PositionInvite.rank': 'invite_person.position',
  'PositionInvite.title': 'invite_person.title',
  'PositionInvite.email': 'invite_person.email',
  'PositionInvite.state': 'change_invite.action',
  'PositionInvite.createdAt': 'list_positions answer',
  'PositionInvite.endsAt': 'list_positions answer',
  'Departure.telegramId': 'person_left.name',
  'Departure.country': 'who_left.country',
  'Departure.createdAt': 'who_left.since',
  'TaskNudge.id': 'cancel_reminder.reminder',
  'TaskNudge.userId': 'remind_about_task.people',
  'TaskNudge.issueId': 'remind_about_task.task',
  'TaskNudge.identifier': 'list_reminders answer',
  'TaskNudge.title': 'list_reminders answer',
  'TaskNudge.name': 'list_reminders answer',
  'TaskNudge.dueAt': 'remind_about_task.when',
  'TaskNudge.state': 'cancel_reminder.reminder',
  'StickerOff.userId': 'sticker_switch.on',
};

const ID = 'an internal id, which no page or answer shows';
const WHO = 'who did it, which the People page does not show';
const WHEN = 'the history of a decision, which the People page does not show';
const CARD = 'the delivery of the claim card: claims are decided on that card or in the app, never by a tool';
const CONTACT = 'an address or username kept for the linking of accounts, which no answer shows';
const GROUP = 'the way into a Telegram group for the joiner alone, which no tool may show';
const PROGRESS = 'how far a leaving has come, which its card shows to whoever pressed it; who_left names nobody who was taken back';
const LEFT_GROUP = 'the one question to whoever is above, answered on its buttons and the card behind them';
const PICTURE = 'a picture or avatar, chosen and looked at in the app alone';
const SENT = 'bookkeeping of when a sticker may go, which no answer shows';

const EXEMPT: Record<string, string> = {
  'Position.id': ID,
  'Position.source': 'where the position came from, which the People page does not show',
  'Position.claimedBy': WHO,
  'Position.claimedAt': WHEN,
  'Position.decidedBy': WHO,
  'Position.decidedAt': WHEN,
  'Position.endedBy': WHO,
  'Position.endedAt': WHEN,
  'Position.endedWhy': WHEN,
  'Position.adjusts': ID,
  'PositionRequest.claimId': ID,
  'PositionRequest.version': CARD,
  'PositionRequest.email': CONTACT,
  'PositionRequest.username': CONTACT,
  'PositionRequest.deciderUsername': CONTACT,
  'PositionRequest.remindedAt': CARD,
  'PositionRequest.ownerToldAt': CARD,
  'PositionRequest.link': CONTACT,
  'PositionRequest.linkNext': CONTACT,
  'PositionRequest.linkUntil': CONTACT,
  'PositionNotice.claimId': ID,
  'PositionNotice.recipient': CARD,
  'PositionNotice.messageId': CARD,
  'PositionNotice.state': CARD,
  'PositionNotice.drawn': CARD,
  'PositionInvite.id': ID,
  'PositionInvite.codeHash': 'the secret of the link, which nothing a model reads may hold',
  'PositionInvite.inviter': 'whose invite it is: a tool works only with what the invites of the app give this person',
  'PositionInvite.takenBy': WHO,
  'PositionInvite.takenAt': WHEN,
  'PositionInvite.claimId': ID,
  'PositionInvite.disownedAt': '"Not them" is pressed on the notice, never by a tool',
  'PositionInvite.linkMade': CONTACT,
  'PositionInvite.formBefore': 'the earlier form of the joiner, kept only for "Not them" to put back, which no tool may show',
  'PositionInvite.groupChat': GROUP,
  'PositionInvite.groupLink': GROUP,
  'PositionInvite.groupUntil': GROUP,
  'Departure.id': ID,
  'Departure.startedBy': WHO,
  'Departure.actor': WHO,
  'Departure.state': PROGRESS,
  'Departure.stopped': PROGRESS,
  'Departure.steps': PROGRESS,
  'Departure.backSteps': PROGRESS,
  'Departure.changedAt': PROGRESS,
  'Departure.backBy': WHO,
  'Departure.backAt': PROGRESS,
  'Departure.avatar': PICTURE,
  'Departure.photo': PICTURE,
  'Departure.thumb': PICTURE,
  'Departure.pictureType': PICTURE,
  'GroupLeaving.id': ID,
  'GroupLeaving.telegramId': LEFT_GROUP,
  'GroupLeaving.country': LEFT_GROUP,
  'GroupLeaving.chatId': LEFT_GROUP,
  'GroupLeaving.leftAt': LEFT_GROUP,
  'GroupLeaving.state': LEFT_GROUP,
  'GroupLeaving.askedTo': LEFT_GROUP,
  'GroupLeaving.askedAt': LEFT_GROUP,
  'PersonPicture.telegramId': ID,
  'PersonPicture.avatar': PICTURE,
  'PersonPicture.photo': PICTURE,
  'PersonPicture.thumb': PICTURE,
  'PersonPicture.type': PICTURE,
  'PersonPicture.version': PICTURE,
  'PersonPicture.updatedAt': PICTURE,
  'TaskNudge.batch': ID,
  'TaskNudge.askerId': 'whose reminder it is: a tool lists and takes back only those of the person asking',
  'TaskNudge.url': 'the link of the task, which the reminder message carries',
  'TaskNudge.line': 'the line of the card as the asker read it',
  'TaskNudge.day': 'the Berlin date of dueAt, kept for the limits',
  'TaskNudge.createdAt': 'when it was asked, which no answer shows',
  'TaskNudge.reason': 'why it was not sent, which the asker is told in a message and on the card',
  'TaskNudge.cardMessageId': 'the card of the reminder, redrawn by the app',
  'StickerSend.day': SENT,
  'StickerSend.chatId': SENT,
  'StickerSend.userId': SENT,
  'StickerFinish.userId': SENT,
  'StickerFinish.day': SENT,
  'StickerFinish.issueId': SENT,
};

const TABLES = ['Position', 'PositionRequest', 'PositionNotice', 'PositionInvite', 'Departure', 'GroupLeaving', 'PersonPicture', 'TaskNudge', 'StickerOff', 'StickerSend', 'StickerFinish'];

describe('what the chat covers of positions, invites, leaving, pictures, task reminders and stickers', () => {
  it('covers or exempts with a reason every column of their tables, and names only parameters the tools have', () => {
    const columns = Prisma.dmmf.datamodel.models
      .filter(({ name }) => TABLES.includes(name))
      .flatMap(({ name, fields }) => fields.filter(({ kind }) => kind !== 'object').map((field) => `${name}.${field.name}`));
    const tools = new Map(toolList({ stickers: true }).map((tool) => [tool.name, Object.keys((tool.input_schema as { properties?: object }).properties ?? {})]));
    const missing = Object.values(COVERED).filter((place) => {
      const [tool, parameter] = place.split(/[. ]/) as [string, string];
      return !tools.has(tool) || (parameter !== 'answer' && !tools.get(tool)!.includes(parameter));
    });

    expect({
      neither: columns.filter((column) => !(column in COVERED) && !(column in EXEMPT)),
      gone: [...Object.keys(COVERED), ...Object.keys(EXEMPT)].filter((column) => !columns.includes(column)),
      both: Object.keys(COVERED).filter((column) => column in EXEMPT),
      missing,
    }).toEqual({ neither: [], gone: [], both: [], missing: [] });
  });
});
