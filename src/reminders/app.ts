import type { Api } from 'grammy';
import { Composer } from 'grammy';
import type { Access, AccessStatus } from '../access';
import type { AccessRegister } from '../accessRegister';
import type { BotContext } from '../bot/context';
import type { Clock } from '../clock';
import { ConfigError, type Env } from '../config';
import type { LinearClient, LinearIssue } from '../linear/types';
import type { DetailsService } from '../details/service';
import type { TeamAccess } from '../linear/teamAccess';
import { Nudges } from '../nudges/service';
import { logError, type Logger } from '../logger';
import type { People } from '../people';
import type { Store } from '../store/types';
import { actionsComposer } from './actions';
import { BoardService } from './boards';
import { NO_GROUPS, taskChats, type DepartmentsConfig } from './departments';
import { LinearUsers } from './dueReads';
import { groupCommands } from './groupCommands';
import { HonkService } from './honks';
import { createMemberCommands } from './memberCommands';
import type { ExecGate } from './members';
import { NewTaskService } from './newTasks';
import { SharedTasks } from './sharedTasks';
import { TaskPosts } from './posts';
import type { Stickers } from '../stickers/service';
import { privateComposer } from './private';
import { syncCommands } from './profile';
import { ReminderService, type ReminderMode } from './reminders';

export interface RemindersOptions {
  mode: ReminderMode;
  /** The register's owner; the only person served in owner mode. */
  owner?: number;
  /** The groups that show tasks (config/departments.json): posts, boards and commands. Used in `all` mode only. */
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
  /** Whether a person is in a chat right now, asked of Telegram past the cache. */
  inChat: (telegramId: number, chatId: number) => Promise<AccessStatus>;
  /** Where "Open in Rais App" under a group post leads: the app at the task, else the app; once the bot knows its own name. */
  raisUrl: (taskUrl: string) => string | undefined;
  /** The address that opens the app at a task from a private message; undefined while the app is not set up. */
  inApp: (taskUrl: string) => string | undefined;
  people: People;
  logger: Logger;
  clock: Clock;
  api: Api;
  /** The groups with everybody placed by their position; the member lists alone when left out. */
  placed?: (departments: DepartmentsConfig) => DepartmentsConfig;
  /** Decides whether a person fills in the details form before /tasks answers. */
  details: DetailsService;
  /**
   * The exec rule of the access register; present only with config/access.json.
   * It then gates /tasks, /help and /board, the roster of the new-task
   * notices and every post in the group; the buttons, /pause and /resume ask
   * `mayUse`. A denial counts as withheld, as does a lookup that Telegram
   * refuses for the person or the chat; any other failed lookup is a
   * failure, which is tried again.
   */
  execGate?: ExecGate;
  /** Who may remind whom; absent, nobody asks Rais for a reminder of a task. */
  access?: Access;
  /** Whose tasks somebody reaches: for the reminders they ask for, and for the names of others on a shared task. */
  teamAccess: TeamAccess;
  /** The stickers Rais sends on his own; a Done press may earn one. */
  stickers?: Stickers;
}

/** The Goose takeover: reminder run, new-task notices, boards, honks, buttons and commands. */
export interface Reminders {
  mode: ReminderMode;
  /** Button presses and commands; installed before RaisBobo's own handlers, which it leaves every other update to. */
  composer: Composer<BotContext>;
  service: ReminderService;
  boards: BoardService;
  newTasks: NewTaskService;
  /** The reminders of tasks people ask for; null outside `all` mode. */
  nudges: Nudges | null;
  /** Removes the group messages that are handled, replaced or closed. */
  honks: HonkService;
  /** The tasks for several people, told of a change made through the bot so that their parts and post follow at once. */
  shared: SharedTasks;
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
  const { store, linear, people, logger, clock, api, mode, owner, groupChatId, doneStateName, reminderHour, details, execGate, raisUrl, inApp, mayUse, stickers } = deps;
  // Without topics nothing is ever posted in the group, which is what owner mode promises.
  const labels = deps.workspaces.flatMap((workspace) => workspace.workspaceLabels?.() ?? []);
  const configured = mode === 'all' ? (deps.departments ?? NO_GROUPS) : NO_GROUPS;
  const known = configured.groups.filter(({ boards }) => boards.length > 0 && boards.every(({ workspace }) => labels.includes(workspace)));
  for (const { boards } of configured.groups.filter((group) => !known.includes(group))) {
    logger.warn({ event: 'group_posts_off', reason: boards.length === 0 ? 'no_workspace' : 'unknown_workspace' }, 'nothing is posted in a group: config/departments.json names no known Linear workspace for it');
  }
  const listed = known.length > 0 ? { ...configured, groups: known } : NO_GROUPS;
  // Which chats and topics there are is the file's to say; only who stands in them follows the positions.
  const chats = taskChats(listed);
  const departments = deps.placed?.(listed) ?? listed;
  const inGroup = chats.length > 0;
  const shared = { store, linear, people, logger, doneStateName };
  const gate = execGate ? { execGate } : {};

  const users = new LinearUsers(deps.workspaces, clock);
  const honks = new HonkService({ store, linear, api, logger, clock, doneStateName, config: departments, people, users });
  const posts = new TaskPosts({ store, api, logger, clock, config: departments, honks, inChat: deps.inChat, postStands: (mainId): Promise<boolean> => sharedTasks.postStands(mainId), raisUrl, inApp, ...gate });

  // In owner mode nobody else is served; without an owner that is nobody at all, since no Telegram id is 0.
  const only = mode === 'owner' ? (owner ?? 0) : undefined;
  const sharedTasks = new SharedTasks({
    store, linear, api, logger, clock, doneStateName, config: departments, people, users, posts, honks, raisUrl, mayUse, teamAccess: deps.teamAccess,
    ...(only === undefined ? {} : { only }),
  });

  const boards = new BoardService({ store, linear, api, config: departments, people, doneStateName, logger, clock, passOn: (watched) => sharedTasks.passOnAll(watched) });
  const members = createMemberCommands({ ...shared, users, clock, reminderHour, departments });

  const composer = new Composer<BotContext>();
  const served = only === undefined ? composer : composer.filter((ctx) => ctx.from?.id === only);
  served.use(actionsComposer({ ...shared, clock, departments, users, posts, shared: sharedTasks, ...(execGate ? { mayUse } : {}), ...(stickers ? { stickers } : {}) }));
  if (inGroup) served.use(groupCommands({ config: departments, boards, members, logger, details, mayUse, ...gate }));
  served.use(privateComposer({ ...shared, users, clock, reminderHour, departments, details, mayUse, ...gate }));

  const service = new ReminderService({
    ...shared, posts, api, clock, reminderHour, departments, mode,
    shared: sharedTasks,
    ...(owner === undefined ? {} : { owner }),
    workspaces: deps.workspaces,
    briefRecipients: deps.briefRecipients,
    briefHour: deps.briefHour ?? 0,
    mayUse,
  });
  const nudges =
    mode === 'all' && deps.access !== undefined
      ? new Nudges({
          ...shared, users, access: deps.access, teamAccess: deps.teamAccess, api, posts, clock, mayUse,
          exclusive: (work) => service.exclusive(work),
        })
      : null;
  if (nudges !== null) served.use(nudges.composer());
  const newTasks = new NewTaskService({
    ...shared, posts, api, clock, departments, groupChatId, ...gate,
    users,
    shared: sharedTasks,
    ...(only === undefined ? {} : { only }),
    ...(stickers ? { listed: (email: string, issues: readonly LinearIssue[]) => stickers.week.seen(email, issues, doneStateName) } : {}),
  });

  let polling: Promise<unknown> = Promise.resolve();
  const poll = (): Promise<void> => {
    const run = async (): Promise<void> => {
      // One read of every task for several people, shared by the boards and by their posts.
      const watched = await sharedTasks.watch().catch((error: unknown) => {
        logError(logger, error, 'shared_task_poll_failed');
        return undefined;
      });
      if (inGroup) await boards.refreshAll(watched).catch((error: unknown) => logError(logger, error, 'board_poll_failed'));
      await sharedTasks.sync(watched).catch((error: unknown) => logError(logger, error, 'shared_task_poll_failed'));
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
    nudges,
    newTasks,
    honks,
    shared: sharedTasks,
    poll,
    syncCommands: () => syncCommands(api, chats),
    syncProfile: async () => {
      await syncCommands(api, chats).catch((error: unknown) => logError(logger, error, 'command_sync_failed'));
    },
    idle: async () => {
      await Promise.all([service.idle(), polling]);
    },
  };
}
