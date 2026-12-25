/** Every command of the bot, in a private chat or a group: none of them can name a skill, and Telegram answers each itself. */
export const BOT_COMMANDS: ReadonlySet<string> = new Set([
  'start', 'help', 'skills', 'cases', 'my_feedback', 'access', 'brief', 'deep', 'tasks', 'calendar', 'ideas', 'dev', 'feedback', 'whatsnew', 'pause', 'resume', 'board', 'pending',
]);

/** The commands of the built-in skills, in the order they are listed. */
export const BUILT_IN_NAMES = [
  'brief', 'tasks', 'summary', 'search', 'meeting', 'meetings', 'mail', 'remind', 'reminders', 'find', 'issue', 'projects', 'idea', 'details', 'new',
] as const;
export type BuiltInName = (typeof BUILT_IN_NAMES)[number];

/** The commands the Mini App answers itself by opening a page or its list (`PAGE_COMMANDS` in `site/chat/assets/mention.js`), other spellings included. */
export const CASES_NAMES: ReadonlySet<string> = new Set(['cases', 'my-cases', 'my_feedback', 'my-feedback', 'mycases', 'my_cases']);
export const LIST_NAMES: ReadonlySet<string> = new Set(['skills', 'my-skills', 'my_skills', 'commands']);
const PAGE_NAMES = [...CASES_NAMES, ...LIST_NAMES, 'memory', 'my-memory', 'chat', 'new-chat', 'routines', 'my-routines', 'settings'];

const TAKEN: ReadonlySet<string> = new Set([...BUILT_IN_NAMES, ...BOT_COMMANDS, ...PAGE_NAMES]);

/** Whatever else follows `/feedback` is read as the words of a report, so such a name would never run. */
const FEEDBACK_WORDS = /^feedback(?!\w)/;

export const SKILL_NAME_MAX = 24;
const NAME = /^[\p{L}\p{M}\p{N}_-]+$/u;
const COMMAND = /^\/(\S+)(?:\s+|$)/u;

/** A name as it is kept and looked up, or null for what can name nothing. */
function nameOf(typed: string): string | null {
  const name = typed.normalize('NFC').toLowerCase();
  return NAME.test(name) && [...name].length <= SKILL_NAME_MAX ? name : null;
}

/** The name a person gives a skill of their own: as it is kept, `taken` by a command or a built-in skill, or null when it is none. */
export function skillName(typed: string): { name: string } | 'taken' | null {
  const name = nameOf(typed.trim());
  if (name === null) return null;
  return TAKEN.has(name) || FEEDBACK_WORDS.test(name) ? 'taken' : { name };
}

/** The name and the words behind it of a text that starts with "/name"; null for any other text. */
export function readCommand(text: string): { name: string; rest: string } | null {
  const match = COMMAND.exec(text);
  const name = match === null ? null : nameOf(match[1]!);
  return name === null ? null : { name, rest: text.slice(match![0].length).trim() };
}
