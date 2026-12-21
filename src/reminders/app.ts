import type { Api } from 'grammy';
import { Composer } from 'grammy';
import type { BotContext } from '../bot/context';
import type { Clock } from '../clock';
import type { LinearClient } from '../linear/types';
import type { DetailsService } from '../details/service';
import { logError, type Logger } from '../logger';
import type { People } from '../people';
import type { Store } from '../store/types';
import { actionsComposer } from './actions';
import { BoardService } from './boards';
import type { DepartmentsConfig } from './departments';
import { groupCommands } from './groupCommands';
import { HonkService } from './honks';
import { createMemberCommands } from './memberCommands';
import type { ExecGate } from './members';
import { NewTaskService } from './newTasks';
import { PingCleanup } from './pings';
import { privateComposer } from './private';
import { syncCommands } from './profile';
import { ReminderService } from './reminders';

export interface RemindersOptions {
  /** The department topics of the Superheroes group (config/departments.json). */
  departments: DepartmentsConfig;
  doneStateName: string;
  reminderHour: number;
}

export interface RemindersDeps extends RemindersOptions {
  store: Store;
  linear: LinearClient;
  people: People;
  logger: Logger;
  clock: Clock;
  api: Api;
  /** Decides whether a person fills in the details form before /tasks answers. */
  details: DetailsService;
  /**
   * The exec rule of the access register; present only with config/access.json.
   * It then gates the commands, the buttons, the private pings and the rosters
   * of the daily reminder run and the new-task notices, so nobody it does not
   * allow in the reminders group is read or posted. On the rosters a denial
   * counts as withheld and a failed lookup as a failure, so the day's reminder
   * run is tried again.
   */
  execGate?: ExecGate;
}

/** The Goose takeover: reminder run, new-task notices, boards, honks, pings, buttons and commands. */
export interface Reminders {
  /** Button presses and commands; installed before RaisBobo's own handlers, which it leaves every other update to. */
  composer: Composer<BotContext>;
  service: ReminderService;
  boards: BoardService;
  newTasks: NewTaskService;
  /** Deletes the private pings left at the end of their day. */
  pings: PingCleanup;
  /** Removes the group messages that are handled, replaced or closed. */
  honks: HonkService;
  /** One poll: the department boards, then the new-task messages, the honk sweep and the ping cleanup. Joins a queue, so polls never overlap. */
  poll: () => Promise<void>;
  /** Sets the command menus where they differ from copy.ts. Returns whether one was written. */
  syncCommands: () => Promise<boolean>;
  /** Startup: the command menu sync; a failure is logged and never stops the start. */
  syncProfile: () => Promise<void>;
  /** Waits for the reminder run and the poll in progress. The timers must be stopped first. */
  idle: () => Promise<void>;
}

export function createReminders(deps: RemindersDeps): Reminders {
  const { store, linear, people, logger, clock, api, departments, doneStateName, reminderHour, details, execGate } = deps;
  const shared = { store, linear, people, logger, doneStateName };
  const gate = execGate ? { execGate } : {};

  const boards = new BoardService({ store, linear, api, config: departments, people, doneStateName, logger, clock });
  const members = createMemberCommands({ ...shared, clock, reminderHour, departments });

  const composer = new Composer<BotContext>();
  composer.use(actionsComposer({ ...shared, clock, departments, ...gate }));
  composer.use(groupCommands({ config: departments, boards, members, logger, details, ...gate }));
  composer.use(privateComposer({ ...shared, clock, reminderHour, departments, details, ...gate }));

  const honks = new HonkService({ store, linear, api, logger, clock, doneStateName });
  const service = new ReminderService({ ...shared, honks, api, clock, reminderHour, departments, ...gate });
  const newTasks = new NewTaskService({ ...shared, honks, api, clock, departments, ...gate });
  const pings = new PingCleanup({ store, api, logger, clock });

  let polling: Promise<unknown> = Promise.resolve();
  const poll = (): Promise<void> => {
    const run = async (): Promise<void> => {
      await boards.refreshAll().catch((error: unknown) => logError(logger, error, 'board_poll_failed'));
      await newTasks.run().catch((error: unknown) => logError(logger, error, 'new_task_poll_failed'));
      await honks.sweep().catch((error: unknown) => logError(logger, error, 'honk_sweep_failed'));
      await pings.run().catch((error: unknown) => logError(logger, error, 'ping_cleanup_failed'));
    };
    const result = polling.then(run);
    polling = result.catch(() => undefined);
    return result;
  };

  return {
    composer,
    service,
    boards,
    newTasks,
    pings,
    honks,
    poll,
    syncCommands: () => syncCommands(api, departments.chatId),
    syncProfile: async () => {
      await syncCommands(api, departments.chatId).catch((error: unknown) => logError(logger, error, 'command_sync_failed'));
    },
    idle: async () => {
      await Promise.all([service.idle(), polling]);
    },
  };
}
