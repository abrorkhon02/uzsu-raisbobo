// Run by the raisbobo user's crontab every 5 minutes, outside the bot process:
//   node --env-file=.env dist/health/stopAlertMain.js
// `--test` sends one test message and exits non-zero when it is not delivered.
// Tells the owner on Telegram once when the bot stops and once when it is back.
// The bot token is used only to call Telegram and is never printed.
import { execFile } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { promisify } from 'node:util';
import { ACCESS_PATH } from '../accessRegister';
import { heartbeatPath, probePm2Online, readStateFile, runStopCheck, statePath, writeStateFile, type ExecFileFn } from './stopAlert';

const run = promisify(execFile) as unknown as ExecFileFn;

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

async function main(): Promise<void> {
  const token = process.env.BOT_TOKEN;
  const configured = process.env.ALERT_TELEGRAM_ID?.trim();
  const chatId = configured !== undefined && configured !== '' ? Number(configured) : ownerFromRegister();
  if (token === undefined || token === '') throw new Error('BOT_TOKEN is not set');
  if (chatId === null || !Number.isSafeInteger(chatId)) throw new Error('no alert chat: set ALERT_TELEGRAM_ID or an owner in config/access.json');
  const beat = heartbeatPath(process.env);
  const state = statePath(process.env);

  const send = async (text: string): Promise<void> => {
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

  if (process.argv.includes('--test')) {
    await send('Rais stop alert test: delivery works.');
    process.stdout.write('health-alert: test message sent\n');
    return;
  }

  const action = await runStopCheck({
    now: () => Date.now(),
    pm2Online: () => probePm2Online(run, process.env),
    heartbeatMtime: () => heartbeatMtime(beat),
    readState: () => readStateFile(state, (reason) => process.stderr.write(`health-alert: ${reason}\n`)),
    writeState: (next) => writeStateFile(state, next),
    send,
  });
  process.stdout.write(`health-alert: ${action}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`health-alert failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
  process.exit(1);
});
