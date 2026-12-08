import type { HealthChecker, HealthLine } from '../../src/health/checks';

/** Fixed health lines; `fail` makes the whole section unreadable. */
export class FakeHealth implements HealthChecker {
  readonly calls: Date[] = [];
  fail = false;

  constructor(readonly lines: HealthLine[] = []) {}

  run(now: Date): Promise<HealthLine[]> {
    this.calls.push(now);
    if (this.fail) return Promise.reject(new Error('health failed'));
    return Promise.resolve(this.lines.map((line) => ({ ...line })));
  }
}
