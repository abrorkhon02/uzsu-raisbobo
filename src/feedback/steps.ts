import type { CaseStatus, ReaderAction, ReaderStatus } from './types';

/** Where a reader can still take a case: forward only, steps may be skipped. A status that leads nowhere is closed. */
export const FORWARD: Record<CaseStatus, readonly ReaderStatus[]> = {
  RECEIVED: ['SEEN', 'IN_PROGRESS', 'IMPLEMENTED', 'DECLINED'],
  SEEN: ['IN_PROGRESS', 'IMPLEMENTED', 'DECLINED'],
  IN_PROGRESS: ['IMPLEMENTED', 'DECLINED'],
  IMPLEMENTED: [],
  DECLINED: [],
  WITHDRAWN: [],
};

export const isClosed = (status: CaseStatus): boolean => FORWARD[status].length === 0;

/** What a reader can still do with a case. */
export const actionsOf = (status: CaseStatus): readonly ReaderAction[] => (status === 'WITHDRAWN' ? [] : [...FORWARD[status], 'REPLY', 'NOTE']);
