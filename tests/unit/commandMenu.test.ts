import { GrammyError } from 'grammy';
import { describe, expect, it, vi } from 'vitest';
import { syncPrivateMenus } from '../../src/commandMenu';
import type { Logger } from '../../src/logger';

function fakeLogger() {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { logger: logger as unknown as Logger, logger$: logger };
}

const telegramError = (description: string) => new GrammyError(`Call to 'setMyCommands' failed! (400: ${description})`, { ok: false, error_code: 400, description }, 'setMyCommands', {});

function apiFailingFor(failing: number, error: Error) {
  return {
    getMyCommands: vi.fn(() => Promise.resolve([])),
    setMyCommands: vi.fn((_commands: unknown, options?: { scope?: { type: string; chat_id?: number } }) => {
      if (options?.scope?.chat_id === failing) return Promise.reject(error);
      return Promise.resolve(true);
    }),
  };
}

describe('syncPrivateMenus', () => {
  it('logs an exec without a private chat as skipped, not as a failure, and still sets the other menus', async () => {
    const { logger, logger$ } = fakeLogger();
    const api = apiFailingFor(111, telegramError('Bad Request: chat not found'));

    const written = await syncPrivateMenus(api as never, logger, { exec: [111, 222], brief: [], reminders: false });

    expect(written).toBe(true);
    expect(logger$.error).not.toHaveBeenCalled();
    expect(logger$.info).toHaveBeenCalledWith({ event: 'command_menu_skipped', reason: 'no_private_chat' }, 'command menu skipped');
    expect(api.setMyCommands).toHaveBeenCalledWith(expect.anything(), { scope: { type: 'chat', chat_id: 222 } });
  });

  it('still logs any other error as command_menu_failed', async () => {
    const { logger, logger$ } = fakeLogger();
    const api = apiFailingFor(111, telegramError('Bad Request: BOT_COMMAND_INVALID'));

    await syncPrivateMenus(api as never, logger, { exec: [111], brief: [], reminders: false });

    expect(logger$.error).toHaveBeenCalledTimes(1);
    expect(logger$.error.mock.calls[0]![1]).toBe('command_menu_failed');
  });

  it('lists /ideas in the idea owner\'s private menu and in no other exec\'s', async () => {
    const { logger } = fakeLogger();
    const api = apiFailingFor(0, telegramError('unused'));

    await syncPrivateMenus(api as never, logger, { exec: [111, 222], brief: [], reminders: false, ideasOwner: 111 });

    const commandsFor = (chatId: number): string[] => {
      const call = api.setMyCommands.mock.calls.find((args) => (args[1] as { scope?: { chat_id?: number } } | undefined)?.scope?.chat_id === chatId);
      return (call![0] as { command: string }[]).map((entry) => entry.command);
    };
    expect(commandsFor(111)).toContain('ideas');
    expect(commandsFor(222)).not.toContain('ideas');
  });

  it('lists /dev in the idea owner\'s private menu and in no other exec\'s', async () => {
    const { logger } = fakeLogger();
    const api = apiFailingFor(0, telegramError('unused'));

    await syncPrivateMenus(api as never, logger, { exec: [111, 222], brief: [], reminders: false, ideasOwner: 111 });

    const commandsFor = (chatId: number): string[] => {
      const call = api.setMyCommands.mock.calls.find((args) => (args[1] as { scope?: { chat_id?: number } } | undefined)?.scope?.chat_id === chatId);
      return (call![0] as { command: string }[]).map((entry) => entry.command);
    };
    expect(commandsFor(111)).toContain('dev');
    expect(commandsFor(222)).not.toContain('dev');
  });
});
