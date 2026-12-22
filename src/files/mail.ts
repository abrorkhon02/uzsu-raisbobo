import { simpleParser, type AddressObject } from 'mailparser';
import { singleLine } from '../text';
import { readHtml } from './html';
import { TextOutput } from './output';

// A saved e-mail: who, when, what about and the text. Attachments are named, never opened.

function addresses(value: AddressObject | AddressObject[] | undefined): string {
  if (value === undefined) return '';
  return (Array.isArray(value) ? value : [value]).map((entry) => singleLine(entry.text)).join(', ');
}

/** What mailparser puts between the HTML of two parts, a plain part beside HTML counting as one. */
const BETWEEN_PARTS = '<br/>\n';

/** Writes the e-mail. Returns whether it held a subject, a text or an attachment. */
export async function readMail(bytes: Uint8Array, out: TextOutput): Promise<boolean> {
  const source = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const mail = await simpleParser(source, { skipHtmlToText: true, skipTextToHtml: true, skipTextLinks: true, skipImageLinks: true, keepCidLinks: true });
  const files = mail.attachments.map((attachment) => singleLine(attachment.filename ?? '') || 'unnamed');
  const subject = singleLine(mail.subject ?? '');
  const text = (mail.text ?? '').trim();
  const html = typeof mail.html === 'string' ? mail.html : '';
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
  // HTML in one part beside plain text is the same message twice, so the plain one is enough.
  const page = new TextOutput();
  if (text === '' || html.includes(BETWEEN_PARTS)) readHtml(html, page);
  const hasPage = page.text() !== '';
  if (hasPage) {
    out.add('');
    out.addAll(page);
  }
  return subject !== '' || text !== '' || hasPage || files.length > 0;
}
