import { Composer } from 'grammy';
import type { BotContext } from '../bot/context';
import type { Clock } from '../clock';
import type { LinearClient } from '../linear/types';
import type { Logger } from '../logger';
import type { People } from '../people';
import type { Store } from '../store/types';
import * as copy from './copy';
import type { DepartmentsConfig } from './departments';
import { HTML_OPTIONS } from './html';
import { identify } from './members';
import { createMemberCommands } from './memberCommands';

export interface PrivateOptions {
  store: Store;
  linear: LinearClient;
  people: People;
  logger: Logger;
  clock: Clock;
  doneStateName: string;
  reminderHour: number;
  /** Where the pause and resume posts go; without it nothing is posted. */
  departments: DepartmentsConfig | null;
}

/**
 * /tasks, /pause, /resume and /help in a private chat. /start and every
 * other message stay with RaisBobo's question path. A person who is not in
 * config/people.json gets the one polite line for these four commands.
 */
export function privateComposer(options: PrivateOptions): Composer<BotContext> {
  const { store, people, doneStateName, reminderHour } = options;
  const composer = new Composer<BotContext>();
  const priv = composer.chatType('private');

  const commandsFor = createMemberCommands(options);
  const say = (ctx: BotContext, text: string): Promise<unknown> => ctx.reply(text, HTML_OPTIONS);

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
    await say(ctx, member ? await commandsFor.tasks(member) : copy.notForYou);
  });

  return composer;
}
