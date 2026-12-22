import { simpleParser, type AddressObject } from 'mailparser';
import { singleLine } from '../text';
import { readHtml } from './html';
import { TextOutput } from './output';

// A saved e-mail: who, when, what about and the text. Attachments are named, never opened.

function addresses(value: AddressObject | AddressObject[] | undefined): string {
  if (value === undefined) return '';
  return (Array.isArray(value) ? value : [value]).map((entry) => singleLine(entry.text)).join(', ');
}

/** Writes the e-mail. Returns whether it held a subject, a text or an attachment. */
export async function readMail(bytes: Uint8Array, out: TextOutput): Promise<boolean> {
  const source = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const mail = await simpleParser(source, { skipHtmlToText: true, skipTextLinks: true, skipImageLinks: true, keepCidLinks: true });
  const files = mail.attachments.map((attachment) => singleLine(attachment.filename ?? '') || 'unnamed');
  const subject = singleLine(mail.subject ?? '');
  const date = mail.date !== undefined && Number.isFinite(mail.date.getTime()) ? mail.date.toISOString() : '';
  const header: [string, string][] = [
    ['From', addresses(mail.from)],
    ['To', addresses(mail.to)],
    ['Date', date],
    ['Subject', subject],
    ['Attachments, not opened', files.join(', ')],
  ];
  for (const [name, value] of header) if (value !== '') out.add(`${name}: ${value}`);
  // With any HTML part, mail.html holds the whole message once and in order, its plain parts included.
  const body = new TextOutput();
  if (typeof mail.html === 'string') readHtml(mail.html, body);
  else body.add((mail.text ?? '').trim());
  const hasBody = body.text() !== '';
  if (hasBody) {
    out.add('');
    out.addAll(body);
  }
  return subject !== '' || hasBody || files.length > 0;
}
