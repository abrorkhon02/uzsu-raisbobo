import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The implementation module is read as text: the guard is about what the
// code can call at all, not about which branch a test reaches.

const SOURCE = readFileSync(resolve(process.cwd(), 'src/mail/client.ts'), 'utf8');

const FORBIDDEN = [
  'messageFlagsAdd',
  'messageFlagsSet',
  'messageMove',
  'messageCopy',
  'messageDelete',
  'append',
  'expunge',
  'mailboxDelete',
] as const;

describe('the IMAP client is read-only', () => {
  it.each(FORBIDDEN)('never mentions %s', (call) => {
    expect(SOURCE).not.toContain(call);
  });

  it('opens the mailbox read-only and connects with TLS', () => {
    expect(SOURCE).toContain('readOnly: true');
    expect(SOURCE).toContain('secure: true');
    expect(SOURCE).toContain("getMailboxLock(MAILBOX_INBOX");
  });
});

it('the whole mail module avoids every write call', () => {
  for (const file of ['src/mail/client.ts', 'src/mail/mime.ts', 'src/mail/watch.ts', 'src/mail/summarise.ts', 'src/mail/cursor.ts']) {
    const source = readFileSync(resolve(process.cwd(), file), 'utf8');
    for (const call of FORBIDDEN) expect(source, `${file} mentions ${call}`).not.toContain(call);
  }
});
