import { Composer, type InlineKeyboard } from 'grammy';
import type { AccessStatus } from '../access';
import type { BotContext } from '../bot/context';
import type { Clock } from '../clock';
import type { DetailsService } from '../details/service';
import { tasksAfterDetails } from './tasksGate';
import type { LinearClient } from '../linear/types';
import type { Logger } from '../logger';
import type { People } from '../people';
import type { Store } from '../store/types';
import * as copy from './copy';
import type { DepartmentsConfig } from './departments';
import { personByTelegramId } from './directory';
import type { LinearUsers } from './dueReads';
import { HTML_OPTIONS } from './html';
import { identify, type ExecGate } from './members';
import { createMemberCommands } from './memberCommands';

export interface PrivateOptions {
  store: Store;
  linear: LinearClient;
  users: Pick<LinearUsers, 'read'>;
  people: People;
  logger: Logger;
  clock: Clock;
  doneStateName: string;
  reminderHour: number;
  /** Where the pause and resume posts go. */
  departments: DepartmentsConfig;
  /** /tasks waits for the details form; the other commands do not. */
  details: DetailsService;
  /** With the access register: only an exec right now uses /tasks and /help; anyone else goes on to the question path. */
  execGate?: ExecGate;
  /** With the access register: whoever may use the bot right now may pause and resume. */
  mayUse: (telegramId: number) => Promise<AccessStatus>;
}

/** The commands of everybody who gets reminders, and those of execs only. */
const REMINDER_COMMANDS = ['pause', 'resume'];
const EXEC_COMMANDS = ['help', 'tasks'];

/**
 * /tasks, /pause, /resume and /help in a private chat. /start and every
 * other message stay with RaisBobo's question path. A person nobody knows
 * gets the one polite line for these four commands. With the access register,
 * /pause and /resume serve everybody of the register who may use the bot, and /tasks and
 * /help execs; a sender without that right now (a failed lookup included) is
 * passed on instead, untouched: a member reaches the member tier, anyone else
 * silence.
 */
export function privateComposer(options: PrivateOptions): Composer<BotContext> {
  const { store, people, doneStateName, reminderHour, details, execGate, mayUse } = options;
  const composer = new Composer<BotContext>();
  const priv = composer.chatType('private');

  const commandsFor = createMemberCommands(options);
  const say = (ctx: BotContext, text: string, keyboard?: InlineKeyboard): Promise<unknown> =>
    ctx.reply(text, { ...HTML_OPTIONS, ...(keyboard === undefined ? {} : { reply_markup: keyboard }) });

  priv.command('pause', async (ctx) => {
    const connected = await commandsFor.connect(ctx);
    if (!connected.ok) {
      await say(ctx, connected.text);
      return;
    }
    await say(ctx, (await commandsFor.pause(ctx, connected.member, ctx.match)).answer);
  });

  priv.command('resume', async (ctx) => {
    const connected = await commandsFor.connect(ctx);
    if (!connected.ok) {
      await say(ctx, connected.text);
      return;
    }
    await say(ctx, (await commandsFor.resume(ctx, connected.member)).answer);
  });

  priv.command('help', async (ctx) => {
    if (!(await identify(ctx, store, people))) {
      await say(ctx, copy.notForYou);
      return;
    }
    await say(ctx, copy.help(reminderHour, doneStateName));
  });

  priv.command('tasks', async (ctx) => {
    const member = await identify(ctx, store, people);
    if (!member) {
      await say(ctx, copy.notForYou);
      return;
    }
    await tasksAfterDetails({ details, execGate }, { audience: { kind: 'private', userId: ctx.from.id, rank: 'exec' }, placement: {} }, async () => {
      const reply = await commandsFor.tasks(member);
      await say(ctx, reply.text, reply.keyboard);
    });
  });

  if (!execGate) return composer;
  const gated = new Composer<BotContext>();
  gated
    .chatType('private')
    .command(REMINDER_COMMANDS)
    .filter(async (ctx) => (await mayUse(ctx.from.id)) === 'allowed' && (await personByTelegramId({ store, people }, ctx.from.id)) !== null, composer);
  gated
    .chatType('private')
    .command(EXEC_COMMANDS)
    .filter(async (ctx) => (await execGate(ctx.from.id, ctx.chat.id)) === 'allowed', composer);
  return gated;
}
