import { recapCopy } from '../copy';
import type { Sitting } from './recapStore';

/** The words of a recap as plain text; null when there is nothing to say, and then none is sent. */
export function recapText(_sitting: Sitting): Promise<string | null> {
  return Promise.resolve(recapCopy.asked);
}
