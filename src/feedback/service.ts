import type { Api } from 'grammy';
import type { Clock } from '../clock';
import type { Logger } from '../logger';
import type { Store } from '../store/types';
import { FeedbackChat } from './chat';
import { liveCircles, type FeedbackConfig } from './circles';
import { DailyLimit } from './dailyLimit';
import { FeedbackDelivery } from './delivery';
import { membersFrom } from './members';
import { namesOf, registeredIds } from './people';
import type { Circles } from './routes';
import type { CaseStore } from './types';

export interface FeedbackOptions {
  config: FeedbackConfig;
  openStore: (circles: () => Promise<Circles>) => CaseStore;
}

export interface FeedbackServiceOptions extends FeedbackOptions {
  api: Api;
  selfId: () => number;
  store: Store;
  clock: Clock;
  logger: Logger;
  operatorId: number | null;
  served: (userId: number) => Promise<boolean>;
  background: (work: () => Promise<void>) => void;
}

/** Everything of feedback that runs in the bot. */
export function feedbackService({ config, openStore, api, selfId, store, clock, logger, operatorId, served, background }: FeedbackServiceOptions): { chat: FeedbackChat; delivery: FeedbackDelivery } {
  const circles = liveCircles({ config, membersOf: membersFrom({ api, selfId, config, registered: () => registeredIds(store) }), clock, logger });
  const cases = openStore(circles);
  const telegramName = async (id: number): Promise<string | null> => {
    const chat = await api.getChat(id).catch(() => null);
    return chat === null ? null : [chat.first_name, chat.last_name].filter(Boolean).join(' ') || null;
  };
  const names = (ids: readonly number[]): Promise<string[]> => namesOf(store, ids, telegramName);
  const delivery = new FeedbackDelivery({ api, cases, names, logger, operatorId });
  const chat = new FeedbackChat({ api, cases, circles, register: store, names, served, limit: new DailyLimit(clock), delivery, clock, logger, background });
  return { chat, delivery };
}
