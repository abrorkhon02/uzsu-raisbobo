import { briefOf, builtInNamed, commandQuestion, type BriefOptions } from '../mentions/skills';
import type { Reader } from '../mentions/mentions';
import type { BriefProvider } from '../brief/types';
import type { Assistant } from '../assistant';
import { typedBy, typedPart } from '../notes/said';
import type { ChatContextRow, Store } from '../store/types';
import { BOT_COMMANDS, readCommand } from './names';

export interface SkillDeps extends BriefOptions {
  store: Pick<Store, 'skills'>;
  assistant: Pick<Assistant, 'toolNames'>;
}

/** A skill as the page names it: an own one by its row, a built-in one by its id in the "/" list. */
export interface SkillRef {
  id: string;
  name: string;
}

/** What a sent "/name" runs. */
export interface ResolvedSkill {
  skill: SkillRef;
  /** What the model is asked: the saved sentence, then the extra words. */
  asked: string;
  /** Asked of DEFAULT_MODEL, whatever this person's normal model is. */
  onDefaultModel: boolean;
  /** Set for /brief, which no model answers. */
  brief?: BriefProvider;
}

/**
 * The skill of this person that a sent text runs, or undefined for any other text, an unknown "/word" included. In
 * Telegram a command of the bot stays that command.
 */
export async function resolveSkill(deps: SkillDeps, reader: Reader, text: string, from: 'web' | 'telegram'): Promise<ResolvedSkill | undefined> {
  const command = readCommand(text);
  if (command === null || (from === 'telegram' && BOT_COMMANDS.has(command.name))) return undefined;
  const { name, rest } = command;
  const builtIn = builtInNamed(name);
  if (builtIn === undefined) {
    const own = await deps.store.skills.byName(reader.userId, name);
    return own === null ? undefined : { skill: { id: own.id, name }, asked: rest === '' ? own.text : `${own.text} ${rest}`, onDefaultModel: true };
  }
  const skill = { id: builtIn.skill.id, name };
  if (builtIn.tool === null) {
    const brief = briefOf(deps, reader);
    return brief === undefined ? undefined : { skill, asked: text, onDefaultModel: true, brief };
  }
  if (!(await deps.assistant.toolNames(reader)).has(builtIn.tool)) return undefined;
  return { skill, asked: commandQuestion(builtIn.skill, rest), onDefaultModel: builtIn.normalModel !== true };
}

/** The skill each question of these rows names, by message id, judged by the person's skills of now. */
export async function skillsOfRows(deps: SkillDeps, reader: Reader, rows: readonly ChatContextRow[]): Promise<Map<number, SkillRef>> {
  const named = rows.flatMap((row) => {
    const command = typedBy(row, reader.userId) ? readCommand(typedPart(row.text)) : null;
    return command === null ? [] : [{ messageId: row.messageId, name: command.name }];
  });
  if (named.length === 0) return new Map();
  const own = await deps.store.skills.list(reader.userId);
  const byName = new Map<string, SkillRef>(own.map(({ id, name }) => [name, { id, name }]));
  const builtIns = [...new Set(named.map(({ name }) => name))].flatMap((name) => builtInNamed(name) ?? []);
  if (builtIns.length > 0) {
    const offered = await deps.assistant.toolNames(reader);
    for (const { tool, skill } of builtIns) {
      if (tool === null ? briefOf(deps, reader) !== undefined : offered.has(tool)) byName.set(skill.name, { id: skill.id, name: skill.name });
    }
  }
  return new Map(named.flatMap(({ messageId, name }) => (byName.has(name) ? [[messageId, byName.get(name)!] as const] : [])));
}
