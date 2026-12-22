import { Composer, type InlineKeyboard } from 'grammy';
import type { AccessStatus } from '../access';
import type { BotContext } from '../bot/context';
import type { DetailsService } from '../details/service';
import { tasksAfterDetails } from './tasksGate';
import { logError, type Logger } from '../logger';
import type { BoardService } from './boards';
import * as copy from './copy';
import type { DepartmentsConfig } from './departments';
import { HTML_OPTIONS } from './html';
import type { ExecGate, Member } from './members';
import type { MemberCommands, Outcome } from './memberCommands';

/** How long a short answer stays in the group. */
export const ANSWER_LIFETIME_MS = 20 * 1000;
/** How long a task list or the help stays in the group. */
export const LIST_LIFETIME_MS = 60 * 1000;

export interface GroupCommandOptions {
  config: DepartmentsConfig;
  boards: BoardService;
  members: MemberCommands;
  logger: Logger;
  /** /tasks waits for the details form; the other commands do not. */
  details: DetailsService;
  /** With the access register: only an exec right now may use the commands other than /pause and /resume. */
  execGate?: ExecGate;
  /** Whether a person may use the bot right now; enough for /pause and /resume. */
  mayUse: (telegramId: number) => Promise<AccessStatus>;
}

/**
 * The commands of the department group: /pause, /resume, /tasks, /board and
 * /help, in any topic including General, each acting on the person who sent
 * it. With the access register /pause and /resume serve everybody who may use
 * the bot, the others only an exec right now; from anyone else, and from
 * people nobody knows, the command is ignored without an answer. The command message is deleted at
 * once. Answers are silent, in the topic of the command, and deleted by an
 * in-memory timer; a timer lost in a restart leaves its answer in the group.
 * The lasting ⏸ and ▶️ lines of /pause and /resume are posted in the topic of
 * the sender's department, not necessarily the topic of the command.
 */
export function groupCommands(options: GroupCommandOptions): Composer<BotContext> {
  const { config, boards, members, logger, details, execGate, mayUse } = options;
  const composer = new Composer<BotContext>();
  const group = composer.chatType(['group', 'supergroup']).filter((ctx) => ctx.chat?.id === config.chatId);

  /** Answers silently in the topic of the command and removes the answer after `lifetimeMs`. */
  async function answer(ctx: BotContext, text: string, lifetimeMs: number, replyMarkup?: InlineKeyboard): Promise<void> {
    const chatId = config.chatId;
    try {
      const sent = await ctx.api.sendMessage(chatId, text, {
        ...HTML_OPTIONS,
        disable_notification: true,
        ...(ctx.message?.message_thread_id === undefined ? {} : { message_thread_id: ctx.message.message_thread_id }),
        ...(replyMarkup === undefined ? {} : { reply_markup: replyMarkup }),
      });
      const timer = setTimeout(() => {
        ctx.api.deleteMessage(chatId, sent.message_id).catch(() => undefined);
      }, lifetimeMs);
      timer.unref();
    } catch (error) {
      logError(logger, error, 'group_answer_failed');
    }
  }

  /** The command message goes first, whoever sent it. Without the right to delete messages it stays. */
  async function removeCommand(ctx: BotContext): Promise<void> {
    if (!ctx.message) return;
    try {
      await ctx.api.deleteMessage(ctx.chat!.id, ctx.message.message_id);
    } catch {
      // Not allowed to delete: the command stays.
    }
  }

  const execOnly = async (userId: number): Promise<boolean> => execGate === undefined || (await execGate(userId, config.chatId)) === 'allowed';
  const anyUser = async (userId: number): Promise<boolean> => execGate === undefined || (await mayUse(userId)) === 'allowed';

  /** Runs `act` for a sender whom `allowed` lets through; strangers get no answer at all. */
  function command(name: string, act: (ctx: BotContext, member: Member) => Promise<void>, allowed = execOnly): void {
    group.command(name, async (ctx) => {
      await removeCommand(ctx);
      if (!ctx.from || !(await allowed(ctx.from.id))) return;
      const connected = await members.connect(ctx);
      if (!connected.ok) {
        // A stranger is ignored without any answer.
        return;
      }
      await act(ctx, connected.member);
    });
  }

  /**
   * The answer to /pause or /resume. When the ⏸ or ▶️ line went to the topic of the
   * command it says the same, so no answer is added; from another topic, or
   * when there was no line, the answer is kept.
   */
  async function answerPauseCommand(ctx: BotContext, outcome: Outcome): Promise<void> {
    if (outcome.lineTopic !== null && outcome.lineTopic === ctx.message?.message_thread_id) return;
    await answer(ctx, outcome.answer, ANSWER_LIFETIME_MS);
  }

  command('pause', async (ctx, member) =>
    answerPauseCommand(ctx, await members.pause(ctx, member, typeof ctx.match === 'string' ? ctx.match : '')),
    anyUser,
  );
  command('resume', async (ctx, member) => answerPauseCommand(ctx, await members.resume(ctx, member)), anyUser);
  command('tasks', async (ctx, member) => {
    const threadId = ctx.message?.message_thread_id;
    const target = { audience: { kind: 'origin', askerId: ctx.from!.id, chatId: config.chatId, rank: 'exec' }, placement: threadId === undefined ? {} : { threadId } } as const;
    await tasksAfterDetails({ details, execGate }, target, async () => {
      const reply = await members.tasks(member, 'group');
      await answer(ctx, reply.text, LIST_LIFETIME_MS, reply.keyboard);
    });
  });
  command('help', async (ctx) => answer(ctx, copy.groupHelp, LIST_LIFETIME_MS));
  command('board', async (ctx) => {
    const topicId = ctx.message?.message_thread_id;
    const department = config.departments.find((d) => d.topicId === topicId);
    if (!department) {
      await answer(ctx, copy.boardHint, ANSWER_LIFETIME_MS);
      return;
    }
    try {
      await boards.refreshDepartment(department.key);
    } catch (error) {
      logError(logger, error, 'board_command_failed');
    }
  });

  return composer;
}
