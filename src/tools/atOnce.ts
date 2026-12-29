// The one rule for an action that runs without a card, in a turn that holds words of other people.

interface TurnWords {
  othersText?: boolean;
  readOthers?: boolean;
  askerText?: string;
  askedBefore?: string;
}

/**
 * Whether such an action may run: once words of others are in the turn, a list of tasks or projects among them, only when
 * `asks` finds it in the person's own words. Without such a check it does not run.
 */
export function actsAtOnce(turn: TurnWords | undefined, asks?: (words: string) => boolean): boolean {
  if (turn?.othersText !== true && turn?.readOthers !== true) return true;
  return asks !== undefined && [turn.askerText, turn.askedBefore].some((words) => asks(words ?? ''));
}
