import { simpleParser, type AddressObject } from 'mailparser';
import { singleLine } from '../text';
import type { TextOutput } from './output';

// A saved e-mail: who, when, what about and the text. Attachments are named, never opened.

function addresses(value: AddressObject | AddressObject[] | undefined): string {
  if (value === undefined) return '';
  return (Array.isArray(value) ? value : [value]).map((entry) => singleLine(entry.text)).join(', ');
}

/** Writes the e-mail. Returns whether it held a subject, a text or an attachment. */
export async function readMail(bytes: Uint8Array, out: TextOutput): Promise<boolean> {
  const source = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const mail = await simpleParser(source, { skipTextToHtml: true, skipTextLinks: true, skipImageLinks: true });
  const files = mail.attachments.map((attachment) => singleLine(attachment.filename ?? '') || 'unnamed');
  const subject = singleLine(mail.subject ?? '');
  const text = (mail.text ?? '').trim();
  const date = mail.date !== undefined && Number.isFinite(mail.date.getTime()) ? mail.date.toISOString() : '';
  const header: [string, string][] = [
    ['From', addresses(mail.from)],
    ['To', addresses(mail.to)],
    ['Date', date],
    ['Subject', subject],
    ['Attachments, not opened', files.join(', ')],
  ];
  for (const [name, value] of header) if (value !== '') out.add(`${name}: ${value}`);
  if (text !== '') out.add(`\n${text}`);
  return subject !== '' || text !== '' || files.length > 0;
}
