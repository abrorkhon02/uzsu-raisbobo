import { createLogger, type Logger } from '../src/logger';

/** The app's own logger, written through process.stdout, where lab/output.ts cuts the keys out. */
export const labLogger = (): Logger => createLogger('info', { write: (line) => void process.stdout.write(line) });
