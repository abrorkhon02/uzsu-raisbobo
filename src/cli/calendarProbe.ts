import { PrismaClient } from '@prisma/client';
import { loadCalendarConfig } from '../calendar/config';
import { GoogleClient } from '../calendar/google';
import { probeExitCode, runProbe } from '../calendar/probe';
import { systemClock } from '../clock';
import { ConfigError, parseEnv } from '../config';
import { createLogger } from '../logger';
import { PrismaStore } from '../store/prismaStore';

// Live check that the connected Rais account can set a Meet call to OPEN:
//
//   npm run calendar:probe
//
// Creates a throwaway event on the primary calendar, sets its Meet call to
// OPEN access and deletes the event. Exits 0 only when Google reports OPEN and the event is deleted.
// Prints steps, statuses and Google's error status; never a token, link, code or email.

async function main(): Promise<number> {
  const env = parseEnv(process.env);
  const config = loadCalendarConfig(env);
  if (!config.on) {
    process.stderr.write(`calendar is off: ${config.reason}\n`);
    return 1;
  }
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (databaseUrl === undefined || databaseUrl === '') throw new ConfigError('DATABASE_URL: is required');
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } }, log: [], errorFormat: 'minimal' });
  try {
    await prisma.$connect();
    const google = new GoogleClient({
      client: config.settings.client,
      fetch: (input, init) => fetch(input, init),
      store: new PrismaStore(prisma),
      key: config.settings.key,
      accountEmail: config.settings.accountEmail,
      clock: systemClock,
      logger: createLogger('silent'),
      // The probe tells nobody in Telegram; the dropped account shows as step=... not_connected.
      onAccountDropped: () => Promise.resolve(),
    });
    const result = await runProbe({ google, out: (line) => process.stdout.write(`${line}\n`) });
    return probeExitCode(result);
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (error: unknown) => {
      if (error instanceof ConfigError) process.stderr.write(`${error.message}\n`);
      else process.stderr.write(`probe failed: ${error instanceof Error ? error.name : typeof error}\n`);
      process.exit(1);
    },
  );
}
