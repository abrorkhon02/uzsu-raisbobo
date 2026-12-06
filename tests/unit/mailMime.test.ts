import { describe, expect, it } from 'vitest';
import { mailToText } from '../../src/mail/mime';
import { MAX_MAIL_TEXT_CHARS } from '../../src/mail/types';

/** A multipart message: plain text, the same text as HTML, and one PDF attachment. */
const MESSAGE = [
  'From: Amina <amina@example.org>',
  'To: IT <it@studentsunion.uz>',
  'Subject: Hall booking',
  'Date: Sun, 8 Nov 2026 10:00:00 +0100',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="outer"',
  '',
  '--outer',
  'Content-Type: multipart/alternative; boundary="inner"',
  '',
  '--inner',
  'Content-Type: text/plain; charset=utf-8',
  '',
  'The hall is booked for Friday.',
  '',
  '--inner',
  'Content-Type: text/html; charset=utf-8',
  '',
  '<html><body><p>The hall is booked for <b>Friday</b>.</p></body></html>',
  '',
  '--inner--',
  '',
  '--outer',
  'Content-Type: application/pdf; name="plan.pdf"',
  'Content-Disposition: attachment; filename="plan.pdf"',
  'Content-Transfer-Encoding: base64',
  '',
  'JVBERi0xLjQK',
  '--outer--',
  '',
].join('\r\n');

describe('MIME to text', () => {
  it('reads the plain part, the headers and the attachment name and size only', async () => {
    const mail = await mailToText(Buffer.from(MESSAGE, 'utf8'));

    expect(mail.from).toBe('Amina <amina@example.org>');
    expect(mail.to).toBe('IT <it@studentsunion.uz>');
    expect(mail.subject).toBe('Hall booking');
    expect(mail.date?.toISOString()).toBe('2026-11-08T09:00:00.000Z');
    expect(mail.text).toBe('The hall is booked for Friday.');
    expect(mail.text).not.toContain('<');
    expect(mail.attachments).toEqual([{ filename: 'plan.pdf', size: 9 }]);
  });

  it('turns an HTML-only body into text and drops the markup', async () => {
    const html = [
      'From: Bek <bek@example.org>',
      'To: it@studentsunion.uz',
      'Subject: HTML only',
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<html><body><p>One <b>bold</b> line.</p></body></html>',
    ].join('\r\n');

    const mail = await mailToText(Buffer.from(html, 'utf8'));

    expect(mail.text).toContain('One');
    expect(mail.text).toContain('line.');
    expect(mail.text).not.toContain('<b>');
  });

  it('strips a direction override from the body', async () => {
    const rlo = String.fromCharCode(0x202e);
    const message = [
      'From: Bek <bek@example.org>',
      'To: it@studentsunion.uz',
      'Subject: Direction',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      `Booked${rlo} Friday.`,
    ].join('\r\n');

    const mail = await mailToText(Buffer.from(message, 'utf8'));

    expect(mail.text).toBe('Booked Friday.');
  });

  it('cuts very long text at the reading limit', async () => {
    const long = [
      'From: Bek <bek@example.org>',
      'To: it@studentsunion.uz',
      'Subject: Long',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'x'.repeat(MAX_MAIL_TEXT_CHARS + 500),
    ].join('\r\n');

    const mail = await mailToText(Buffer.from(long, 'utf8'));

    expect(mail.text).toHaveLength(MAX_MAIL_TEXT_CHARS);
  });
});
