import pino, { type DestinationStream, type Logger } from 'pino';

export type { Logger };

// Logging rules: no update objects, user ids, chat ids, usernames, names,
// message text, tool payloads or API keys are ever passed to the logger. The redaction list below is a
// second line of defence for a field that slips through by mistake.
export const REDACT_PATHS = [
  'update',
  'ctx',
  'message',
  'msg_text',
  'text',
  'from',
  'chat',
  'user',
  'userId',
  'chatId',
  'telegramUserId',
  'username',
  'displayName',
  'fullName',
  'city',
  'firstName',
  'first_name',
  'last_name',
  'payload',
  'description',
  'BOT_TOKEN',
  'ANTHROPIC_API_KEY',
  'ELEVENLABS_API_KEY',
  'LINEAR_API_KEY',
  'GITHUB_TOKEN',
  'NOTION_TOKEN',
  'CALENDAR_TOKEN_KEY',
  'client_secret',
  'clientSecret',
  'refreshToken',
  'accessToken',
  'refresh_token',
  'access_token',
  'id_token',
  'apiKey',
  'password',
  'pass',
  'input',
  'content',
  'messages',
  'system',
  'authorization',
  'headers',
  'err.message',
  'err.stack',
  'err.description',
  'err.payload',
  'error.message',
  'error.stack',
  '*.update',
  '*.message',
  '*.text',
  '*.from',
  '*.chat',
  '*.user',
  '*.userId',
  '*.chatId',
  '*.telegramUserId',
  '*.username',
  '*.displayName',
  '*.fullName',
  '*.city',
  '*.firstName',
  '*.first_name',
  '*.last_name',
  '*.payload',
  '*.description',
  '*.refreshToken',
  '*.accessToken',
  '*.refresh_token',
  '*.access_token',
  '*.id_token',
  '*.apiKey',
  '*.password',
  '*.pass',
  '*.input',
  '*.content',
  '*.messages',
  '*.authorization',
  '*.headers',
];

export function createLogger(level: string, destination?: DestinationStream): Logger {
  const options = {
    level,
    base: undefined,
    redact: { paths: REDACT_PATHS, censor: '[redacted]' },
    serializers: { err: errorSummary, error: errorSummary },
  };
  return destination ? pino(options, destination) : pino(options);
}

export interface ErrorSummary {
  name: string;
  code?: string | number;
  /** HTTP status of an API error. */
  status?: number;
}

const SAFE_NAME = /^[A-Za-z0-9_.]{1,64}$/;

/** The most specific class name: SDK errors often keep the generic `name` "Error". */
function className(record: Record<string, unknown>): string {
  const own = typeof record.name === 'string' && SAFE_NAME.test(record.name) ? record.name : 'Error';
  if (own !== 'Error') return own;
  const ctor = (record as { constructor?: { name?: unknown } }).constructor?.name;
  // A plain object is a summary that is summed up again by the `err` serializer: its constructor names nothing.
  return typeof ctor === 'string' && ctor !== 'Object' && SAFE_NAME.test(ctor) ? ctor : own;
}

/**
 * Class, code and HTTP status of an error, and nothing else. Error messages
 * are dropped because Telegram, Linear and database errors can quote ids or values.
 */
export function errorSummary(error: unknown): ErrorSummary {
  if (!error || typeof error !== 'object') return { name: typeof error };
  const record = error as Record<string, unknown>;
  const name = className(record);
  const rawCode = record.error_code ?? record.code;
  const summary: ErrorSummary = { name };
  if (typeof record.status === 'number' && Number.isInteger(record.status)) summary.status = record.status;
  if (typeof rawCode === 'number') summary.code = rawCode;
  else if (typeof rawCode === 'string' && /^[A-Za-z0-9_.-]{1,32}$/.test(rawCode)) {
    summary.code = rawCode;
  }
  return summary;
}

/** Logs an error by class, code and status only; `fields` holds names and codes, never a message or a value. */
export function logError(logger: Logger, error: unknown, event: string, fields: { tool?: string; reason?: string } = {}): void {
  logger.error({ err: errorSummary(error), ...fields }, event);
}
