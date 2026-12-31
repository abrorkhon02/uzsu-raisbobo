// The sizes of the chat memory: how long messages are kept, how far the
// short-term window reaches and how much of it each answer is given. Plain
// numbers only, so prompts, tool definitions and the guide can state them
// without importing the memory itself.

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long a chat message is kept and can be recalled. */
export const MEMORY_DAYS = 180;

/**
 * The marker of a photo, an image, a PDF or another readable document at the end of a stored text, as `memoryText` writes
 * it. Read the same way by JavaScript and by Postgres.
 */
export const FILE_MARKER_PATTERN = '(^|\\n)\\[(photo|(image|PDF|file): [^\\n]*)\\]$';
/** What the stored text of a forwarded message starts with; the name of who wrote it and a bracket follow. */
export const FORWARD_MARKER = '[forwarded from ';
/** What chat memory keeps of a recording before it is read: a marker, never the audio. */
export const VOICE_MARKER = '[voice message]';
/** Stands behind VOICE_MARKER when the recording is a file that was sent, an audio or a video: its words are not the sender's own. */
export const RECORDING_FILE_MARKER = '[recording file]';
export const MEMORY_MS = MEMORY_DAYS * DAY_MS;
/** How long a deleted conversation can be brought back; from then on the next sweep removes it for good. */
export const UNDO_MS = 10 * 60 * 1000;
/** How far back the short-term window reaches. */
export const WINDOW_DAYS = 30;
export const WINDOW_MS = WINDOW_DAYS * DAY_MS;
/** The newest messages of the window, handed to the answering model word for word. */
export const RECENT_MESSAGES = 100;
/** The messages right before the newest RECENT_MESSAGES: condensed by the brief model, never sent word for word. */
export const OLDER_MESSAGES = 100;
/** The most characters of the newest messages sent word for word: about 15k tokens at 4 characters a token. */
export const RECENT_MAX_CHARS = 60_000;
/** The most characters of the older part of the window (beyond RECENT_MESSAGES): about 25k tokens at 4 characters a token. */
export const WINDOW_MAX_CHARS = 100_000;

/** The most tokens of a private conversation sent word for word while its prompt cache is alive (`estimateTokens`). */
export const HISTORY_WARM_TOKENS = 50_000;
/** What stays word for word after a cut, and the most that is sent once the cache is gone. */
export const HISTORY_KEPT_TOKENS = 15_000;
/** The most rows of it; so few tokens a row that it only bounds the read. */
export const HISTORY_MAX_ROWS = 2000;
/** The life of the cached history: after this long without a message of the person it is written anew. */
export const HISTORY_QUIET_MS = 60 * 60 * 1000;
/** How long after its end a confirmation card of the history is still told beside the question. */
export const CARD_TOLD_MS = DAY_MS;

/** The most characters of messages one step of the running summary takes in: more than one move of the start leaves out. What is left waits for the next question. */
export const SUMMARY_STEP_CHARS = 160_000;
/** The most rows of one such step. */
export const SUMMARY_STEP_ROWS = 1000;
/** After this long the claim of a summary whose writer never came back, as in a restart, is free again. */
export const SUMMARY_CLAIM_MS = 60 * 1000;
/** How long a conversation is left alone after a step whose call was sent and gave no summary; the brief stands in. */
export const SUMMARY_RETRY_MS = 10 * 60 * 1000;

/** The sender name stored with the bot's own rows. */
export const BOT_NAME = 'RaisBobo';
/** How the bot's own rows are labelled in a transcript; a person's label never carries "(bot)". */
export const BOT_LABEL = `${BOT_NAME} (bot)`;
