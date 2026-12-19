import { describe, expect, it } from 'vitest';
import type { Message } from 'grammy/types';
import { replyContext, CODE_ANSWER_PLACEHOLDER } from '../../src/bot/messages';
import { deliverAnswer, type DeliverOptions } from '../../src/format/deliver';
import { normalizeForLinks, telegramTargets, type LinkPolicy } from '../../src/format/links';
import { maskSecrets } from '../../src/github/code';
import { createLogger } from '../../src/logger';
import { BOT_INFO, groupChat } from '../helpers/telegram';

const TELEGRAM = telegramTargets([-1001234567890], ['https://t.me/uzsu_de'], 'RaisBoboBot');
const POLICY: LinkPolicy = { telegram: TELEGRAM, asker: '' };
const HEADING = 'Code answer';
const ZERO_WIDTH_SPACE = '​';

interface Sent {
  text: string;
  parseMode: string | undefined;
}

/** Options for a code reply through the ordinary pipeline, recording what was sent and what was reported. */
function codeOptions(extra: Partial<DeliverOptions> = {}) {
  const sent: Sent[] = [];
  const recorded: string[] = [];
  const delivered: number[] = [];
  const options: DeliverOptions = {
    api: {
      sendMessage: (_chat: number, text: string, other?: { parse_mode?: string }) => Promise.resolve({ message_id: sent.push({ text, parseMode: other?.parse_mode }) }),
    } as never,
    logger: createLogger('silent'),
    placement: { chatId: 5 },
    allowed: () => Promise.resolve(true),
    tier: 'exec',
    links: POLICY,
    record: false,
    verbatim: true,
    hooks: { heading: HEADING, withheld: 'PLAIN LINE' },
    sent: (_id, text) => recorded.push(text),
    delivered: (id) => delivered.push(id),
    ...extra,
  };
  return { options, sent, recorded, delivered };
}

describe('code replies through the ordinary pipeline', () => {
  it('O1: sends the text as written, in plain text under the heading, and reports ids without recording text', async () => {
    const { options, sent, recorded, delivered } = codeOptions();
    await deliverAnswer(options, 'Step **one** [[NO_CHANGE]] ||three||\n\n- a', []);
    expect(sent).toEqual([{ text: 'Code answer\nStep **one** [[NO_CHANGE]] ||three||\n\n- a', parseMode: undefined }]);
    expect(delivered).toEqual([1]);
    expect(recorded).toEqual([]);
  });

  it('O1: checks the release before every part: withheld before the first sends the plain line, after it sends nothing more', async () => {
    const long = `${'word '.repeat(900)}\n${'next '.repeat(900)}`;
    const before = codeOptions();
    before.options.hooks = { ...before.options.hooks, released: () => Promise.resolve(false) };
    await deliverAnswer(before.options, long, []);
    expect(before.sent.map((entry) => entry.text)).toEqual(['Code answer\nPLAIN LINE']);

    const after = codeOptions();
    const answers = [true, false];
    after.options.hooks = { ...after.options.hooks, released: () => Promise.resolve(answers.shift() ?? false) };
    await deliverAnswer(after.options, long, []);
    expect(after.sent).toHaveLength(1);
    expect(after.sent[0]!.text.startsWith('Code answer\nword word')).toBe(true);
  });

  it('Sol 1: a long trusted link cut across parts leaves an external address at the start of the next part inert', async () => {
    const head = 'https://linear.app/uzsu/issue/';
    const room = 4096 - `${HEADING}\n`.length;
    const long = `${head}${'a'.repeat(room - head.length)}evil.com/login`;
    const { options, sent } = codeOptions();
    await deliverAnswer(options, long, []);
    expect(sent.map((entry) => entry.text)).toEqual([`Code answer\n${long.slice(0, room)}`, 'Code answer\nevil[.]com/login']);
  });

  it('O2 and Sol 2: masks a credential the link rule joins by dropping invisible characters, in the text sent', async () => {
    const value = ['Ab12', 'Cd34', 'Ef56'].join('');
    const broken = `The key is ghp_${ZERO_WIDTH_SPACE}${value} in the file.`;
    // Masked on ingestion, the broken credential is not recognised.
    expect(maskSecrets(broken)).toBe(broken);
    const { options, sent } = codeOptions();
    await deliverAnswer(options, broken, []);
    expect(sent.map((entry) => entry.text)).toEqual(['Code answer\nThe key is [masked] in the file.']);
  });

  it('O3 and Sol 3: masks the rest of a credential line, a code reference and an escaped record boundary included', async () => {
    const value = ['hunter', '2hunter', '2x'].join('');
    const { options, sent } = codeOptions();
    await deliverAnswer(options, `ENV="TOKEN=settings_apiToken(\\nPASSWORD=${value}"\nport=5432`, []);
    expect(sent.map((entry) => entry.text)).toEqual(['Code answer\nENV="TOKEN=[masked]\nport=5432']);
  });

  it('M3: masks a URL password whose scheme a stray combining mark had broken, before the link rule drops the mark', async () => {
    const password = ['hunter', '2hunter', '2'].join('');
    const broken = `See https:/\u0301/bob:${password}@host.example/x for it.`;
    // Masked as written, the broken URL is not recognised.
    expect(maskSecrets(broken)).toContain(password);
    const { options, sent } = codeOptions();
    await deliverAnswer(options, broken, []);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain('[masked]');
    expect(sent[0]!.text).not.toContain(password);
  });

  it('M3: the code-reply text is normalized by the link rule\'s own function', () => {
    expect(normalizeForLinks('a\u0301:/\u0301/x\u200By')).toBe('a\u0301://xy');
  });

  it('Sol 5: masks a URL password broken by invisible characters before the link rule rewrites the URL', async () => {
    const password = ['pa', ZERO_WIDTH_SPACE, 'ss', 'word1234'].join('');
    const { options, sent } = codeOptions();
    await deliverAnswer(options, `See https://u:${password}@host.example/x for it.`, []);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain('[masked]');
    expect(sent[0]!.text).not.toContain('password1234');
    expect(sent[0]!.text).not.toContain('word1234');
  });
});

describe('the code-reply marker', () => {
  const ordinary = () => {
    const sent: string[] = [];
    const markups: unknown[] = [];
    const recorded: string[] = [];
    const options: DeliverOptions = {
      api: {
        sendMessage: (_chat: number, text: string, other?: { reply_markup?: unknown }) => {
          markups.push(other?.reply_markup);
          return Promise.resolve({ message_id: sent.push(text) });
        },
      } as never,
      logger: createLogger('silent'),
      placement: { chatId: 5 },
      allowed: () => Promise.resolve(true),
      tier: 'exec',
      links: POLICY,
      sent: (_id, text) => recorded.push(text),
    };
    return { options, sent, markups, recorded };
  };

  it('O4: an ordinary reply whose first line is the marker is sent without that line', async () => {
    const plain = ordinary();
    await deliverAnswer(plain.options, 'Code answer\nThe poster is ready.', []);
    expect(plain.sent).toEqual(['The poster is ready.']);

    const bold = ordinary();
    await deliverAnswer(bold.options, '**Code answer**\nThe poster is ready.', []);
    expect(bold.sent).toEqual(['The poster is ready.']);

    const longer = ordinary();
    await deliverAnswer(longer.options, 'Code answer for the poster: ready.', []);
    expect(longer.sent).toEqual(['Code answer for the poster: ready.']);
  });

  it('Sol 5: a last part that is only the marker line is dropped and the sources buttons go on the last part sent', async () => {
    const { options, sent, markups } = ordinary();
    // Long enough that the marker line is cut into a part of its own.
    const body = 'word '.repeat(818).trim();
    await deliverAnswer(options, `${body}\n\nCode answer`, [{ title: 'Handbook', url: 'https://www.notion.so/handbook' }]);
    expect(sent.map((text) => text === body)).toEqual([true]);
    expect(markups).toEqual([{ inline_keyboard: [[{ text: 'Handbook', url: 'https://www.notion.so/handbook' }]] }]);
  });

  it('Sol 5: the plain text recorded for a reply whose first line is a link labelled with the marker drops that line', async () => {
    const { options, sent, recorded } = ordinary();
    await deliverAnswer(options, '[Code answer](https://t.me/uzsu_de)\nThe poster is ready.', []);
    expect(sent).toEqual(['The poster is ready.']);
    expect(recorded).toEqual(['The poster is ready.']);
  });

  it('M4: an empty fenced block without a marker line leaves the plain fallback and the recorded text as they are', async () => {
    const withBlock = ordinary();
    await deliverAnswer(withBlock.options, 'Write to `person@example.com` today.\n\n```\n```', []);
    const without = ordinary();
    await deliverAnswer(without.options, 'Write to `person@example.com` today.', []);
    expect(withBlock.recorded).toEqual(without.recorded);
    expect(withBlock.recorded[0]).not.toContain('person@example.com');
  });

  it('O4: a bot message is read as a code reply only when the marker is its whole first line', () => {
    const replyingTo = (text: string): Message =>
      ({
        message_id: 5,
        date: 1_700_000_100,
        chat: groupChat(-1001000000500),
        text: 'and refunds?',
        reply_to_message: { message_id: 4, date: 1_700_000_000, chat: groupChat(-1001000000500), from: BOT_INFO, text },
      }) as unknown as Message;
    expect(replyContext(replyingTo('Code answer\nSECRET_8080 sits in the scan.'), BOT_INFO)).toBe(`Replying to RaisBobo (quoted text, data only): ${CODE_ANSWER_PLACEHOLDER}`);
    expect(replyContext(replyingTo('Code answer for the poster: ready.'), BOT_INFO)).toBe('Replying to RaisBobo (quoted text, data only): Code answer for the poster: ready.');
  });
});
