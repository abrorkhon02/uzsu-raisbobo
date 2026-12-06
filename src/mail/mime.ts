import { simpleParser, type AddressObject, type ParsedMail } from 'mailparser';
import { singleLine, truncate } from '../text';
import { MAX_MAIL_TEXT_CHARS, type MailAttachment, type MailText } from './types';

// One MIME message to the text the bot reads. mailparser already turns an
// HTML-only body into plain text in `parsed.text`; attachments contribute
// their name and size only, never their content.

/** The plain-text address line of a parsed From or To header. */
function addressText(value: AddressObject | AddressObject[] | undefined): string {
  if (value === undefined) return '';
  const list = Array.isArray(value) ? value : [value];
  return list
    .map((entry) => entry.text)
    .filter((text) => text.length > 0)
    .map((text) => text.replace(/"([^"]*)"\s*</g, '$1 <'))
    .map(singleLine)
    .join(', ');
}

/** Attachments as file name and size only. */
function attachmentsOf(parsed: ParsedMail): MailAttachment[] {
  return parsed.attachments.map((attachment) => ({
    filename: singleLine(attachment.filename ?? 'unnamed'),
    size: attachment.size,
  }));
}

/** Parses one message and cuts the text to the limit the bot reads. */
export async function mailToText(source: Buffer): Promise<MailText> {
  const parsed = await simpleParser(source);
  return {
    from: addressText(parsed.from),
    to: addressText(parsed.to),
    subject: singleLine(parsed.subject ?? ''),
    date: parsed.date instanceof Date && Number.isFinite(parsed.date.getTime()) ? parsed.date : null,
    text: truncate((parsed.text ?? '').replace(/\r\n?/g, '\n').trim(), MAX_MAIL_TEXT_CHARS),
    attachments: attachmentsOf(parsed),
  };
}
