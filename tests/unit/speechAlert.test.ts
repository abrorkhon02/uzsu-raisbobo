import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { voiceOutageAlert, VOICE_OUTAGE_TEXT } from '../../src/speech/alert';
import { MemoryStore } from '../helpers/memoryStore';

describe('the alert about voice', () => {
  it('reaches the operator once a day at most, and again after a send that failed', async () => {
    let now = new Date('2026-11-12T08:00:00Z');
    let refused = true;
    const sent: string[] = [];
    const alert = voiceOutageAlert({
      store: new MemoryStore(),
      clock: () => now,
      logger: pino({ level: 'silent' }),
      send: (html) => (refused ? Promise.reject(new Error('down')) : Promise.resolve(void sent.push(html))),
    });
    await alert();
    refused = false;
    await alert();
    await alert();
    expect(sent).toEqual([VOICE_OUTAGE_TEXT]);
    now = new Date('2026-11-13T08:00:00Z');
    await alert();
    expect(sent).toHaveLength(2);
  });
});
