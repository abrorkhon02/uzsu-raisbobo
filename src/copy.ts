import type { Pick } from './text';

// Every fixed word the bot says, in one place. All of it is sent as plain
// text (no parse mode). A line with several variants is an array; the
// caller picks one through the injected `Pick`. Jokes land on situations
// and on RaisBobo himself, never on a person.

export const BOT_NAME = 'RaisBobo';

export const DO_IT_BUTTON = 'Do it';
export const CANCEL_BUTTON = 'Cancel';
export const DETAILS_BUTTON = 'Details';
export const MORE_BUTTON = 'More';

/** First line of every comment the bot writes in Linear. */
export const commentPrefix = (name: string): string => `RaisBobo, for ${name}:`;

export const lines = {
  start: [
    "Assalomu alaykum. RaisBobo here: ask me about UzSU or your Linear tasks, here or with @ in the Superheroes group. Changes only happen after you press Do it. I'm old, not reckless.",
    "Assalomu alaykum. I'm RaisBobo: questions about UzSU and Linear go here. I propose changes, you press Do it. Grandpa rules.",
  ],
  memberStart: [
    'Assalomu alaykum. RaisBobo here, the grandpa of UzSU. Ask me about UzSU, here or with @ in the group. Short questions get short answers.',
    "Assalomu alaykum. I'm RaisBobo: questions about UzSU come to me. Keep them short, grandpa's tea is getting cold.",
  ],
  memberCapped: [
    "That's all my questions for you today. Grandpa needs his rest; come back tomorrow.",
    'Enough wisdom for one day. My answers are rationed, like grandma rations the sweets. Tomorrow, inshallah.',
  ],
  emptyMention: [
    'You called? Grandpa is listening. Ask me something.',
    'Yes? I came all this way. Ask me something.',
    "I heard my name and nothing else. Ask me something, I'll wait. I'm good at waiting.",
  ],
  tooLong: [
    'That is longer than my memoirs. Please keep it under 4000 characters.',
    'Too long for one sitting, even for me. Under 4000 characters, please.',
  ],
  rateLimited: [
    "That's 30 questions this hour. Grandpa needs his tea. Try again a bit later.",
    'Thirty questions in an hour. Even wisdom has opening hours. Come back a bit later.',
    'My hourly quota of wisdom is used up. Back soon, after a nap.',
  ],
  memberBudgetReached: [
    "Grandpa's tea money for the members is spent this month. Come back next month, I'll be here.",
    'My answers for the group are used up until the month turns. Come back next month, inshallah.',
  ],
  budgetReached: [
    "This month's thinking budget is spent. I'm back when the month turns. Thrift is a virtue.",
    'The monthly budget is used up, so grandpa is resting until next month. Ask a human in the meantime.',
  ],
  budgetHeld: [
    'Grandpa is busy with other questions. Try again in a moment.',
    'Too many questions at once, even for me. Try again in a moment.',
  ],
  busy: [
    'The thinking machine is busy right now. Try again in a minute.',
    'Too many people want my wisdom at once. Try again in a minute.',
    'My brain is overloaded right now, which happens to the best of us. Try again shortly.',
  ],
  failed: [
    'Something went wrong on my side. Try again, and if it keeps happening, tell the IT team.',
    'That did not work, and it is my fault, not yours. Try again in a bit.',
  ],
  refusal: [
    "That one I won't answer. Ask me something else.",
    'Grandpa passes on that one. Ask me something else.',
  ],
  cutOff: [
    'My answer ran longer than I am allowed. Ask a narrower question.',
    'I started rambling and ran out of room. Try a narrower question.',
  ],
  tooManySteps: [
    'I went around in circles on that one. Try asking it more simply.',
    'Too many steps for one question, even for a wise man. Ask it more simply.',
  ],
  noAnswer: [
    'I have nothing useful to say to that. Try asking differently.',
    'Grandpa is speechless, which is rare. Try asking differently.',
  ],
  briefGreeting: [
    "Morning. RaisBobo walked the boards so you don't have to. Sit, read, breathe.",
    'Good morning. The lists are in, and none of it is my fault. Mostly.',
    'Your morning brief, straight from grandpa. Strong tea recommended.',
    'I read the boards at dawn so you could sleep. You are welcome.',
  ],
} as const;

/** Fixed headings and one-line states of the morning brief. */
export const briefText = {
  headings: {
    linear: 'LINEAR',
    mail: 'MAIL',
    overdue: '⚠️ Overdue',
    dueToday: '📅 Due today',
    stuck: '🧊 Stuck over 7 days',
    github: 'GITHUB',
    health: 'HEALTH',
  },
  empty: 'nothing',
  linearFailed: 'Linear: could not be read',
  githubNotConfigured: 'GitHub: not configured',
  githubFailed: (repo: string): string => `${repo}: could not be read`,
  healthFailed: 'Health: could not be read',
  mailFailed: (label: string): string => `${label}: could not be read`,
} as const;

export const toast = {
  notYours: 'Only the person who asked can press this.',
  expired: 'Too late, this card expired.',
  handled: 'Already handled.',
  stale: 'This button no longer works.',
  detailsNotYours: 'Only the asker or an exec can open these.',
  detailsExpired: 'These details expired, ask again.',
} as const;

export const cardFooter = {
  pending: 'Expires in 10 minutes.',
  done: 'Done.',
  failed: 'Failed: Linear did not confirm the change. Check the issue in Linear before trying again.',
  cancelled: 'Cancelled. Nothing was changed.',
  expired: 'Expired. Nothing was changed.',
  interrupted: 'Interrupted, nothing confirmed. Check Linear before asking again.',
} as const;

/** One fixed line, picked among its variants. */
export function line(name: keyof typeof lines, pick: Pick): string {
  return pick(lines[name]);
}
