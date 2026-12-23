import { describe, expect, it } from 'vitest';
import { planStep } from '../../src/memory/conversationSummary';
import type { ChatContextRow } from '../../src/store/types';

const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 15, 12, minute));
const answer = (messageId: number, rank: ChatContextRow['rank']): ChatContextRow => ({ messageId, date: at(messageId), senderId: null, senderName: 'RaisBobo', text: `answer ${messageId}`, bot: true, card: false, rank });

describe('one step of the running summary', () => {
  it('counts an answer stored without a rank as one of the reader it was read for', () => {
    const step = planStep(null, [answer(1, 'member'), answer(2, null)], { date: at(3), messageId: 3 }, 'officer');
    expect(step.rank).toBe('officer');
  });
});
