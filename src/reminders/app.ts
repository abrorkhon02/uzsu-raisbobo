import type { Api } from 'grammy';
import { Composer } from 'grammy';
import type { AccessStatus } from '../access';
import type { AccessRegister } from '../accessRegister';
import type { BotContext } from '../bot/context';
import type { Clock } from '../clock';
import { ConfigError, type Env } from '../config';
import type { LinearClient } from '../linear/types';
import type { DetailsService } from '../details/service';
import { logError, type Logger } from '../logger';
import type { People } from '../people';
import type { Store } from '../store/types';
import { actionsComposer } from './actions';
import { BoardService } from './boards';
import type { DepartmentsConfig } from './departments';
import { LinearUsers } from './dueReads';
import { groupCommands } from './groupCommands';
import { HonkService } from './honks';
import { createMemberCommands } from './memberCommands';
import type { ExecGate } from './members';
import { NewTaskService } from './newTasks';
import { privateComposer } from './private';
import { syncCommands } from './profile';
import { ReminderService, type ReminderMode } from './reminders';

export interface RemindersOptions {
  mode: ReminderMode;
  /** The register's owner; the only person served in owner mode. */
  owner?: number;
  /** The department topics (config/departments.json): boards, group commands and the way back for people without a private chat. Used in `all` mode only. */
  departments: DepartmentsConfig | null;
  /** One client per Linear workspace. */
  workspaces: readonly LinearClient[];
  doneStateName: string;
  reminderHour: number;
  /** The Berlin hour of the morning brief; the reminder waits for it. The start of the day when left out. */
  briefHour?: number;
}

/** The reminder settings of the environment, or null with REMINDERS_MODE off. */
export function reminderOptions(
  env: Pick<Env, 'REMINDERS_MODE' | 'DONE_STATE_NAME' | 'REMINDER_HOUR' | 'BRIEF_HOUR'>,
  owner: AccessRegister['owner'],
  departments: DepartmentsConfig | null,
  workspaces: readonly LinearClient[],
): RemindersOptions | null {
  const mode = env.REMINDERS_MODE;
  if (mode === 'off') return null;
  if (mode === 'owner' && owner === undefined) throw new ConfigError('invalid environment: REMINDERS_MODE: owner mode needs an owner in config/access.json');
  return { mode, ...(owner === undefined ? {} : { owner }), departments, workspaces, doneStateName: env.DONE_STATE_NAME, reminderHour: env.REMINDER_HOUR, briefHour: env.BRIEF_HOUR };
}

export interface RemindersDeps extends RemindersOptions {
  store: Store;
  linear: LinearClient;
  /** The Superheroes group. */
  groupChatId: number;
  /** The people who get the morning brief. */
  briefRecipients: readonly number[];
  mayUse: (telegramId: number) => Promise<AccessStatus>;
  botUsername: () => string | undefined;
  people: People;
  logger: Logger;
  clock: Clock;
  api: Api;
  /** Decides whether a person fills in the details form before /tasks answers. */
  details: DetailsService;
  /**
   * The exec rule of the access register; present only with config/access.json.
   * It then gates /tasks, /help and /board, the roster of the new-task
   * notices and every post in the group; the buttons, /pause and /resume ask
   * `mayUse`. A denial counts as withheld and a
   * failed lookup as a failure, which is tried again.
   */
  execGate?: ExecGate;
}

/** The Goose takeover: reminder run, new-task notices, boards, honks, buttons and commands. */
export interface Reminders {
  mode: ReminderMode;
  /** Button presses and commands; installed before RaisBobo's own handlers, which it leaves every other update to. */
  composer: Composer<BotContext>;
  service: ReminderService;
  boards: BoardService;
  newTasks: NewTaskService;
  /** Removes the group messages that are handled, replaced or closed. */
  honks: HonkService;
  /** One poll: the department boards, then the new-task messages, and the honk sweep. Joins a queue, so polls never overlap. */
  poll: () => Promise<void>;
  /** Sets the command menus where they differ from copy.ts. Returns whether one was written. */
  syncCommands: () => Promise<boolean>;
  /** Startup: the command menu sync; a failure is logged and never stops the start. */
  syncProfile: () => Promise<void>;
  /** Waits for the reminder run and the poll in progress. The timers must be stopped first. */
  idle: () => Promise<void>;
}

export function createReminders(deps: RemindersDeps): Reminders {
  const { store, linear, people, logger, clock, api, mode, owner, groupChatId, doneStateName, reminderHour, details, execGate, botUsername, mayUse } = deps;
  // Without topics nothing is ever posted in the group, which is what owner mode promises.
  const labels = deps.workspaces.flatMap((workspace) => workspace.workspaceLabels?.() ?? []);
  const label = deps.departments?.workspace;
  const knownWorkspace = label !== undefined && labels.includes(label);
  if (mode === 'all' && deps.departments !== null && !knownWorkspace) {
    logger.warn({ event: 'group_posts_off', reason: label === undefined ? 'no_workspace' : 'unknown_workspace' }, 'nothing is posted in the group: config/departments.json names no known Linear workspace');
  }
  const inGroup = mode === 'all' && knownWorkspace;
  const departments = inGroup && deps.departments !== null ? deps.departments : { chatId: groupChatId, departments: [] };
  const shared = { store, linear, people, logger, doneStateName };
  const gate = execGate ? { execGate } : {};

  const boards = new BoardService({ store, linear, api, config: departments, people, doneStateName, logger, clock });
  const members = createMemberCommands({ ...shared, clock, reminderHour, departments });

  const users = new LinearUsers(deps.workspaces, clock);
  const composer = new Composer<BotContext>();
  // In owner mode nobody else is served; without an owner that is nobody at all, since no Telegram id is 0.
  const only = mode === 'owner' ? (owner ?? 0) : undefined;
  const served = only === undefined ? composer : composer.filter((ctx) => ctx.from?.id === only);
  served.use(actionsComposer({ ...shared, clock, departments, users, ...(execGate ? { mayUse } : {}) }));
  if (inGroup) served.use(groupCommands({ config: departments, boards, members, logger, details, mayUse, ...gate }));
  served.use(privateComposer({ ...shared, clock, reminderHour, departments, details, mayUse, ...gate }));

  const honks = new HonkService({ store, linear, api, logger, clock, doneStateName });
  const service = new ReminderService({
    ...shared, honks, api, clock, reminderHour, departments, mode, botUsername, ...gate,
    ...(owner === undefined ? {} : { owner }),
    workspaces: deps.workspaces,
    briefRecipients: deps.briefRecipients,
    briefHour: deps.briefHour ?? 0,
    mayUse,
  });
  const newTasks = new NewTaskService({
    ...shared, honks, api, clock, departments, botUsername, ...gate,
    users,
    ...(only === undefined ? {} : { only }),
  });

  let polling: Promise<unknown> = Promise.resolve();
  const poll = (): Promise<void> => {
    const run = async (): Promise<void> => {
      if (inGroup) await boards.refreshAll().catch((error: unknown) => logError(logger, error, 'board_poll_failed'));
      await newTasks.run().catch((error: unknown) => logError(logger, error, 'new_task_poll_failed'));
      if (inGroup) await honks.sweep().catch((error: unknown) => logError(logger, error, 'honk_sweep_failed'));
    };
    const result = polling.then(run);
    polling = result.catch(() => undefined);
    return result;
  };

  return {
    mode,
    composer,
    service,
    boards,
    newTasks,
    honks,
    poll,
    syncCommands: () => syncCommands(api, inGroup ? departments.chatId : undefined),
    syncProfile: async () => {
      await syncCommands(api, inGroup ? departments.chatId : undefined).catch((error: unknown) => logError(logger, error, 'command_sync_failed'));
    },
    idle: async () => {
      await Promise.all([service.idle(), polling]);
    },
  };
}
