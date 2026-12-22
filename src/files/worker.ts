import { parentPort, workerData } from 'node:worker_threads';
import { extract } from './extract';
import type { FileInput } from './types';

// Entry point of the worker thread: one file in, one answer out.

void extract(workerData as FileInput).then((result) => parentPort?.postMessage(result));
