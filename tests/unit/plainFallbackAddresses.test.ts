import { describe, expect, it } from 'vitest';
import { GrammyError } from 'grammy';
import { editHtmlMessage, sendHtmlPart } from '../../src/format/deliver';
import { sendAnswer } from '../helpers/sendAnswer';
import { createLogger } from '../../src/logger';
import { summaryMessage } from '../../src/mail/summarise';

const NO_TARGETS = { chatIds: [], usernames: [], invites: [] };
const refused = (method: string): GrammyError =>
  new GrammyError('x', { ok: false, error_code: 400, description: "Bad Request: can't parse entities" }, method, {});

/** A Telegram stub that refuses every HTML message and records what it is sent. */
function refusingApi(): { calls: { text: string; html: boolean }[]; api: never } {
  const calls: { text: string; html: boolean }[] = [];
  const answer = (method: string) => (_chat: number, ...rest: unknown[]) => {
    const text = rest.find((value) => typeof value === 'string') as string;
    const options = rest.find((value) => typeof value === 'object' && value !== null && 'link_preview_options' in value) as { parse_mode?: string };
    const html = options.parse_mode === 'HTML';
    calls.push({ text, html });
    return html ? Promise.reject(refused(method)) : Promise.resolve(method === 'sendMessage' ? { message_id: calls.length } : true);
  };
  return { calls, api: { sendMessage: answer('sendMessage'), editMessageText: answer('editMessageText') } as never };
}

describe('the plain fallback of a refused HTML message', () => {
  const html = summaryMessage('IT', 1, 0, 'From **Malika** (malika@example.com): mail evil.com@gmail.com back.', NO_TARGETS);

  it('starts from HTML that shows each address in a code span', () => {
    expect(html).toBe('<b>IT inbox</b> · 1 new\n\nFrom <b>Malika</b> (<code>malika@example.com</code>): mail <code>evil.com@gmail.com</code> back.');
  });

  it('keeps every address as written when a part goes out as plain text', async () => {
    const { calls, api } = refusingApi();
    await sendHtmlPart(api, createLogger('silent'), 1, html, {});
    expect(calls.map((call) => call.html)).toEqual([true, false]);
    expect(calls[1]!.text).toBe('IT inbox · 1 new\n\nFrom Malika (malika@example.com): mail evil.com@gmail.com back.');
  });

  it('keeps every address as written when an edit goes out as plain text', async () => {
    const { calls, api } = refusingApi();
    const shown = await editHtmlMessage(api, createLogger('silent'), 1, 2, html);
    expect(shown).toBe('IT inbox · 1 new\n\nFrom Malika (malika@example.com): mail evil.com@gmail.com back.');
    expect(calls.at(-1)).toEqual({ text: shown, html: false });
  });

  it('keeps an address as written in a plain text the caller passed', async () => {
    const { calls, api } = refusingApi();
    await sendHtmlPart(api, createLogger('silent'), 1, '<code>a@b.com</code>', {}, 'a@b.com');
    expect(calls.at(-1)!.text).toBe('a@b.com');
  });

  it('writes every address normally in a model answer, one copied in the older form too, and in its plain text', async () => {
    const { calls, api } = refusingApi();
    await sendAnswer(api, { tier: 'exec', links: { telegram: NO_TARGETS, asker: '' } }, 'Write to **a@b.com** or c[@]d[.]org.');
    expect(calls.map((call) => call.text)).toEqual(['Write to <code>a@b.com</code> or <code>c@d.org</code>.', 'Write to a@b.com or c@d.org.']);
  });
});
