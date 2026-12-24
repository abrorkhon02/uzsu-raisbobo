import type { Api } from 'grammy';
import type { Clock } from '../clock';
import type { Logger } from '../logger';
import type { Store } from '../store/types';
import { FeedbackBoards } from './boards';
import { FeedbackChat } from './chat';
import { groupsOf, liveCircles, type FeedbackConfig } from './circles';
import { feedbackCopy } from './copy';
import { DailyLimit } from './dailyLimit';
import { FeedbackDelivery } from './delivery';
import { FeedbackDesk } from './desk';
import { membersFrom } from './members';
import { named, registeredIds } from './people';
import { FeedbackReaders } from './readers';
import { FeedbackReminders } from './reminders';
import type { Circles } from './routes';
import { FeedbackSenders } from './senders';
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

/** Everything of feedback that runs in the bot. `tick` runs each minute: the cards of the readers, the boards of their groups and the reminders, then the news to the senders. It never rejects. */
export function feedbackService({ config, openStore, api, selfId, store, clock, logger, operatorId, served, background }: FeedbackServiceOptions): { chat: FeedbackChat; desk: FeedbackDesk; tick: () => Promise<void> } {
  const circles = liveCircles({ config, membersOf: membersFrom({ api, selfId, config, registered: () => registeredIds(store) }), clock, logger });
  const cases = openStore(circles);
  const telegramName = async (id: number): Promise<string | null> => {
    const chat = await api.getChat(id).catch(() => null);
    return chat === null ? null : [chat.first_name, chat.last_name].filter(Boolean).join(' ') || null;
  };
  const names = async (ids: readonly number[]): Promise<string[]> => (await named(store, ids, telegramName)).map(({ name }) => name ?? feedbackCopy.unnamedReader);
  const leaders = async () => {
    const [global, aboutGlobal] = await Promise.all([config.global, [...new Set(Object.values(config.aboutGlobal).flat())]].map((ids) => named(store, ids, telegramName)));
    return { global: global!, aboutGlobal: aboutGlobal! };
  };
  const boards = new FeedbackBoards({ api, cases, store, places: groupsOf(config), clock, logger });
  const delivery = new FeedbackDelivery({ api, cases, names, clock, logger, operatorId, onChange: () => boards.changed() });
  const reminders = new FeedbackReminders({ api, cases, clock, logger });
  const readers = new FeedbackReaders({ api, selfId, cases, register: store, delivery, logger, background });
  const desk = new FeedbackDesk({ cases, circles, register: store, names, leaders, served, limit: new DailyLimit(clock), delivery, logger, background });
  const senders = new FeedbackSenders({ api, cases, desk, clock, logger });
  const chat = new FeedbackChat({ api, cases, desk, readers, senders, clock, logger });
  const tick = async (): Promise<void> => {
    await delivery.tick();
    await boards.tick();
    await reminders.tick();
    await senders.tick();
  };
  return { chat, desk, tick };
}
