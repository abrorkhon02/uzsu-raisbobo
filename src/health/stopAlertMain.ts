// Run by the raisbobo user's crontab every 5 minutes, outside the bot process:
//   node --env-file=.env dist/health/stopAlertMain.js
// `--test` sends one test message and exits non-zero when it is not delivered.
// Tells the owner on Telegram once when the bot stops and once when it is back.
// The bot token is used only to call Telegram and is never printed; the script
// refuses to start with Node diagnostics enabled, which can print request URLs.
import { execFile } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { promisify } from 'node:util';
import { ACCESS_PATH } from '../accessRegister';
import { alertRecipient, heartbeatPath, probePm2Online, readStateFile, runStopCheck, statePath, writeStateFile, type ExecFileFn } from './stopAlert';

const run = promisify(execFile) as unknown as ExecFileFn;

/** Exit code and fixed message when Node diagnostics could print the token. */
export const DIAGNOSTICS_EXIT_CODE = 2;
export const DIAGNOSTICS_MESSAGE = 'health-alert: refusing to run with Node diagnostics enabled (NODE_DEBUG or --trace in NODE_OPTIONS)\n';

export function diagnosticsEnabled(env: Record<string, string | undefined>): boolean {
  const debug = env.NODE_DEBUG;
  return (debug !== undefined && debug.trim() !== '') || (env.NODE_OPTIONS ?? '').includes('--trace');
}

export type SendFn = (text: string) => Promise<void>;

export interface MainIo {
  env: Record<string, string | undefined>;
  argv: string[];
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Builds the Telegram sender; replaced in tests. */
  makeSender?: (token: string, chatId: number) => SendFn;
}

function ownerFromRegister(): number | null {
  try {
    const owner = (JSON.parse(readFileSync(ACCESS_PATH, 'utf8')) as { owner?: unknown }).owner;
    return typeof owner === 'number' && Number.isSafeInteger(owner) ? owner : null;
  } catch {
    return null;
  }
}

function heartbeatMtime(file: string): number | null {
  try {
    return statSync(file).mtimeMs;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function telegramSender(token: string, chatId: number): SendFn {
  return async (text) => {
    // Errors carry the status only: the request URL holds the token.
    let response: Response;
    try {
      response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text }),
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new Error('telegram request failed');
    }
    if (!response.ok) throw new Error(`telegram answered ${response.status}`);
  };
}

/** The whole command; returns the exit code. */
export async function runMain(io: MainIo): Promise<number> {
  const { env } = io;
  if (diagnosticsEnabled(env)) {
    io.stderr(DIAGNOSTICS_MESSAGE);
    return DIAGNOSTICS_EXIT_CODE;
  }
  try {
    const token = env.BOT_TOKEN;
    const configured = env.ALERT_TELEGRAM_ID?.trim();
    const chatId = alertRecipient(env, configured === undefined || configured === '' ? (ownerFromRegister() ?? undefined) : undefined);
    if (token === undefined || token === '') throw new Error('BOT_TOKEN is not set');
    if (chatId === null) throw new Error('no alert chat: set ALERT_TELEGRAM_ID or an owner in config/access.json');
    const beat = heartbeatPath(env);
    const state = statePath(env);
    const send = (io.makeSender ?? telegramSender)(token, chatId);

    if (io.argv.includes('--test')) {
      await send('Rais stop alert test: delivery works.');
      io.stdout('health-alert: test message sent\n');
      return 0;
    }

    const log = (message: string): void => io.stderr(`health-alert: ${message}\n`);
    const action = await runStopCheck({
      now: () => Date.now(),
      pm2Online: () => probePm2Online(run, env),
      heartbeatMtime: () => heartbeatMtime(beat),
      readState: () => readStateFile(state, log),
      writeState: (next) => writeStateFile(state, next),
      send,
      log,
    });
    io.stdout(`health-alert: ${action}\n`);
    return action === 'unrecorded' ? 1 : 0;
  } catch (error) {
    io.stderr(`health-alert failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
    return 1;
  }
}

if (typeof module !== 'undefined' && typeof require !== 'undefined' && require.main === module) {
  void runMain({
    env: process.env,
    argv: process.argv,
    stdout: (text) => void process.stdout.write(text),
    stderr: (text) => void process.stderr.write(text),
  }).then((code) => {
    process.exitCode = code;
  });
}
