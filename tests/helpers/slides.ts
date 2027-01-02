import { onTestFinished } from 'vitest';
import { FakeElement } from './fakeDom';
import { flush } from './miniApp';

/**
 * Movements that last until the test says so, where the fake page otherwise has none: every `animate` from now on runs
 * until `arrive()`, which ends all that still run.
 */
export function slides() {
  const running: Array<() => void> = [];
  Object.assign(FakeElement.prototype, {
    animate() {
      let finish = (): void => {};
      let stop = (): void => {};
      const finished = new Promise<void>((resolve, reject) => {
        finish = resolve;
        stop = () => reject(new Error('cancelled'));
      });
      // As in a browser, a cancelled run nobody waits for is no failure.
      finished.catch(() => {});
      const run = {
        playState: 'running',
        finished,
        onfinish: null as null | (() => void),
        cancel() {
          stop();
          run.playState = 'idle';
        },
      };
      running.push(() => {
        if (run.playState !== 'running') return;
        run.playState = 'finished';
        finish();
        run.onfinish?.();
      });
      return run;
    },
  });
  onTestFinished(() => {
    delete (FakeElement.prototype as unknown as { animate?: unknown }).animate;
  });
  return {
    async arrive(): Promise<void> {
      for (const end of running.splice(0)) end();
      await flush();
    },
  };
}
