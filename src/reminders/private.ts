import { Composer, type InlineKeyboard } from 'grammy';
import type { BotContext } from '../bot/context';
import type { Clock } from '../clock';
import type { DetailsService } from '../details/service';
import type { LinearClient } from '../linear/types';
import type { Logger } from '../logger';
import type { People } from '../people';
import type { Store } from '../store/types';
import * as copy from './copy';
import type { DepartmentsConfig } from './departments';
import { HTML_OPTIONS } from './html';
import { identify, type ExecGate } from './members';
import { createMemberCommands } from './memberCommands';

export interface PrivateOptions {
  store: Store;
  linear: LinearClient;
  people: People;
  logger: Logger;
  clock: Clock;
  doneStateName: string;
  reminderHour: number;
  /** Where the pause and resume posts go. */
  departments: DepartmentsConfig;
  /** /tasks waits for the details form; the other commands do not. */
  details: DetailsService;
  /** With the access register: only an exec right now uses these commands; anyone else goes on to the question path. */
  execGate?: ExecGate;
}

/** The commands this composer answers in a private chat. */
const PRIVATE_COMMANDS = ['pause', 'resume', 'help', 'tasks'];

/**
 * /tasks, /pause, /resume and /help in a private chat. /start and every
 * other message stay with RaisBobo's question path. A person who is not in
 * config/people.json gets the one polite line for these four commands.
 * With the access register, a sender who is not an exec right now (a failed
 * lookup included) is passed on instead, untouched: a member reaches the
 * member tier, anyone else silence.
 */
export function privateComposer(options: PrivateOptions): Composer<BotContext> {
  const { store, people, doneStateName, reminderHour, details, execGate } = options;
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

  priv.command('tasks', async function answerTasks(ctx): Promise<void> {
    const member = await identify(ctx, store, people);
    if (!member) {
      await say(ctx, copy.notForYou);
      return;
    }
    const userId = ctx.from.id;
    // A held /tasks may run hours later, so the exec rule is asked again past the cache.
    const resume = async (): Promise<void> => {
      if (execGate && (await execGate(userId, ctx.chat.id, { fresh: true })) !== 'allowed') return;
      await answerTasks(ctx);
    };
    if (!(await details.admit({ audience: { kind: 'private', userId, rank: 'exec' }, placement: {}, resume }))) return;
    const reply = await commandsFor.tasks(member);
    await say(ctx, reply.text, reply.keyboard);
  });

  if (!execGate) return composer;
  const gated = new Composer<BotContext>();
  gated
    .chatType('private')
    .command(PRIVATE_COMMANDS)
    .filter(async (ctx) => (await execGate(ctx.from.id, ctx.chat.id)) === 'allowed', composer);
  return gated;
}
