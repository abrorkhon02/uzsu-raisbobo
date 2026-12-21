import type { Api } from 'grammy';
import { Access } from '../../src/access';
import { AnswerDelivery, type AnswerPayload, type DeliveryResult } from '../../src/bot/answerDelivery';
import { People } from '../../src/people';
import { createLogger } from '../../src/logger';
import type { AnswerSource } from '../../src/format/answer';

const MEMBERS_CHAT = -1001000000900;

/** The part of an answer payload a rendering test chooses; the rest of the payload is the text and its sources. */
export type AnswerOptions = Omit<AnswerPayload, 'kind' | 'text' | 'sources'>;

/**
 * Delivers a model answer to a member in their private chat (chat id 5) through the real delivery authority, over an
 * API whose membership lookups say "member". For tests of what a message looks like; who may receive it is tested with
 * the bot.
 */
export async function sendAnswer(
  api: Pick<Api, 'sendMessage'>,
  options: AnswerOptions,
  text: string,
  sources: readonly AnswerSource[] = [],
): Promise<DeliveryResult> {
  const logger = createLogger('silent');
  const everyoneIsMember = { getChatMember: () => Promise.resolve({ status: 'member' }) };
  const clock = (): Date => new Date('2026-01-05T10:00:00Z');
  const access = new Access({
    api: everyoneIsMember as never,
    people: new People([]),
    register: { on: true, groups: [{ key: 'members', chatId: MEMBERS_CHAT, country: 'DE', kind: 'members' }], exec: [], brief: [], mail: new Map(), members: { dailyRequests: 5, maxAnswerTokens: 400 } },
    clock,
    logger,
  });
  const delivery = new AnswerDelivery({ api: api as never, access, store: {} as never, clock, logger, sleep: () => Promise.resolve() });
  return delivery.deliver({ audience: { kind: 'private', userId: 5, rank: 'member' }, payload: { kind: 'answer', text, sources, ...options } });
}
