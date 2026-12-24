/** Every command of the bot, in a private chat or a group: none of them can name a skill, and Telegram answers each itself. */
export const BOT_COMMANDS: ReadonlySet<string> = new Set([
  'start', 'help', 'access', 'brief', 'deep', 'tasks', 'calendar', 'ideas', 'dev', 'feedback', 'whatsnew', 'pause', 'resume', 'board', 'pending',
]);

/** The commands of the built-in skills, in the order they are listed. */
export const BUILT_IN_NAMES = ['brief', 'tasks', 'summary', 'meeting', 'remind', 'find', 'issue', 'new'] as const;
export type BuiltInName = (typeof BUILT_IN_NAMES)[number];

const TAKEN: ReadonlySet<string> = new Set([...BUILT_IN_NAMES, ...BOT_COMMANDS]);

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
  return TAKEN.has(name) ? 'taken' : { name };
}

/** The name and the words behind it of a text that starts with "/name"; null for any other text. */
export function readCommand(text: string): { name: string; rest: string } | null {
  const match = COMMAND.exec(text);
  const name = match === null ? null : nameOf(match[1]!);
  return name === null ? null : { name, rest: text.slice(match![0].length).trim() };
}
