// Run by the raisbobo user's crontab every 5 minutes, outside the bot process:
//   node --env-file=.env dist/health/stopAlertMain.js
// Tells the owner on Telegram once when the bot stops and once when it is back.
// The bot token is used only to call Telegram and is never printed.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { ACCESS_PATH } from '../accessRegister';
import { heartbeatPath, parsePm2Online, runStopCheck, statePath, type StopState } from './stopAlert';

const run = promisify(execFile);

function ownerFromRegister(): number | null {
  try {
    const owner = (JSON.parse(readFileSync(ACCESS_PATH, 'utf8')) as { owner?: unknown }).owner;
    return typeof owner === 'number' && Number.isSafeInteger(owner) ? owner : null;
  } catch {
    return null;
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

  const action = await runStopCheck({
    now: () => Date.now(),
    pm2Online: async () => {
      try {
        const { stdout } = await run(process.env.PM2_BIN ?? 'pm2', ['jlist'], { timeout: 20000, maxBuffer: 8 * 1024 * 1024 });
        return parsePm2Online(stdout);
      } catch {
        return null;
      }
    },
    heartbeatMtime: () => (existsSync(beat) ? statSync(beat).mtimeMs : null),
    readState: (): StopState => {
      try {
        return readFileSync(state, 'utf8').trim() === 'down' ? 'down' : 'ok';
      } catch {
        return 'ok';
      }
    },
    writeState: (next) => writeFileSync(state, `${next}\n`, { mode: 0o600 }),
    send: async (text) => {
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
    },
  });
  process.stdout.write(`health-alert: ${action}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`health-alert failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
  process.exit(1);
});
