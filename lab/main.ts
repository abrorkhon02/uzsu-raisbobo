import { errorSummary, logError } from '../src/logger';
import { startLab } from './lab';
import { labLogger } from './log';
import { LabRefused, type LabSettings } from './settings';

/** Starts the lab and keeps it running until Ctrl+C. lab/start.cjs calls it with settings it has already checked. */
export function runLab(settings: LabSettings): void {
  const logger = labLogger();
  process.on('unhandledRejection', (error) => logError(logger, error, 'unhandled_rejection'));
  process.on('uncaughtException', (error) => {
    logError(logger, error, 'uncaught_exception');
    process.exit(1);
  });
  startLab(settings, logger).then(
    (lab) => {
      const stop = (): void => {
        process.stdout.write('lab stopping\n');
        lab.stop().then(
          () => process.exit(0),
          (error: unknown) => {
            logError(logger, error, 'lab_stop_failed');
            process.exit(1);
          },
        );
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      process.stdout.write(`lab ready: ${lab.address}\n`);
    },
    (error: unknown) => {
      // A LabRefused names settings only; any other message could quote an address.
      const { name, code } = errorSummary(error);
      process.stderr.write(`lab not started: ${error instanceof LabRefused ? error.message : [name, code].filter(Boolean).join(' ')}\n`);
      process.exit(1);
    },
  );
}
