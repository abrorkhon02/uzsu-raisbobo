import type { Api } from 'grammy';
import { chatNotFound } from './access';
import { feedbackCopy } from './feedback/copy';
import { logError, type Logger } from './logger';
import { syncMenu, type Menu } from './reminders/profile';

/** The menu of a private chat with anyone: /start, /skills and /whatsnew. */
export const memberMenu: Menu = [
  { command: 'start', description: 'Meet RaisBobo' },
  { command: 'skills', description: 'Everything Rais can do' },
  { command: 'whatsnew', description: 'What is new in Rais' },
];

const feedbackEntries: Menu = [
  { command: 'feedback', description: feedbackCopy.command },
  { command: 'my_feedback', description: 'Your feedback' },
];
const calendarEntry = { command: 'calendar', description: 'Rais Google account' };
const ideasEntry = { command: 'ideas', description: 'Ideas sent to the developer' };
const devEntry = { command: 'dev', description: 'Send to the development session' };

/** The menu of every group Rais is in: /whatsnew, the one command for everyone there. */
export const groupMenu: Menu = [{ command: 'whatsnew', description: 'What is new in Rais' }];

/** The menu of a private chat with an exec; /brief is listed for the brief recipients only, /tasks only when reminders are configured. */
export function execMenu(withBrief: boolean, withTasks: boolean, withCalendar = false, withIdeas = false, withFeedback = false): Menu {
  return [
    { command: 'start', description: 'Meet RaisBobo' },
    { command: 'deep', description: 'Think harder, slower' },
    ...(withBrief ? [{ command: 'brief', description: 'Morning brief now' }] : []),
    ...(withTasks ? [{ command: 'tasks', description: 'Your open tasks' }] : []),
    ...(withCalendar ? [calendarEntry] : []),
    ...(withIdeas ? [ideasEntry, devEntry] : []),
    ...(withFeedback ? feedbackEntries : []),
    { command: 'skills', description: 'Everything Rais can do' },
    { command: 'whatsnew', description: 'What is new in Rais' },
    { command: 'help', description: 'What I can do' },
  ];
}

/**
 * Sets the command menus: every private chat gets the member menu, every
 * group gets the group menu, and each exec's own chat (its id is the person's
 * id) gets the exec menu. An exec who never opened the chat has none to set;
 * that is logged and does not stop the rest. Returns true when any menu was
 * written.
 */
export async function syncPrivateMenus(
  api: Pick<Api, 'getMyCommands' | 'setMyCommands'>,
  logger: Logger,
  people: { exec: readonly number[]; brief: readonly number[]; reminders: boolean; calendarAdmin?: number; ideasOwner?: number; feedback?: boolean; former?: readonly number[] },
): Promise<boolean> {
  let written = false;
  const everyone = people.feedback === true ? [...memberMenu, ...feedbackEntries] : memberMenu;
  try {
    written = await syncMenu(api, { type: 'all_private_chats' }, everyone);
  } catch (error) {
    logError(logger, error, 'command_menu_failed');
  }
  try {
    if (await syncMenu(api, { type: 'all_group_chats' }, groupMenu)) written = true;
  } catch (error) {
    logError(logger, error, 'command_menu_failed');
  }
  for (const id of people.exec) {
    try {
      if (await syncMenu(api, { type: 'chat', chat_id: id }, execMenu(people.brief.includes(id), people.reminders, people.calendarAdmin === id, people.ideasOwner === id, people.feedback))) written = true;
    } catch (error) {
      // An exec who never opened a private chat with the bot has no chat yet: expected, not a failure.
      if (chatNotFound(error)) logger.info({ event: 'command_menu_skipped', reason: 'no_private_chat' }, 'command menu skipped');
      else logError(logger, error, 'command_menu_failed');
    }
  }
  // Whoever was an exec gets the menu of everybody again.
  for (const id of people.former ?? []) {
    if (id === people.calendarAdmin) continue;
    try {
      if (await syncMenu(api, { type: 'chat', chat_id: id }, everyone)) written = true;
    } catch (error) {
      if (!chatNotFound(error)) logError(logger, error, 'command_menu_failed');
    }
  }
  // A calendar admin who is not an exec gets the member menu plus /calendar.
  const admin = people.calendarAdmin;
  if (admin !== undefined && !people.exec.includes(admin)) {
    try {
      if (await syncMenu(api, { type: 'chat', chat_id: admin }, [...everyone, calendarEntry])) written = true;
    } catch (error) {
      if (chatNotFound(error)) logger.info({ event: 'command_menu_skipped', reason: 'no_private_chat' }, 'command menu skipped');
      else logError(logger, error, 'command_menu_failed');
    }
  }
  return written;
}
