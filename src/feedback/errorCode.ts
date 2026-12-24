import { Prisma } from '@prisma/client';
import { GrammyError } from 'grammy';
import { errorSummary } from '../logger';

/** The code of an error, never its message: an error of Telegram or of the database can quote the text of a case and its sender. */
export function codeOf(error: unknown): string {
  if (error instanceof GrammyError) return `telegram_${error.error_code}`;
  const { name, code } = errorSummary(error);
  const postgres = error instanceof Prisma.PrismaClientUnknownRequestError ? /code: "([0-9A-Z]{5})"/.exec(error.message)?.[1] : undefined;
  return postgres ?? String(code ?? name);
}

/**
 * What an error of a request to Telegram means. `unchanged`: the message already looks like that. `refused`: the message or
 * the chat is gone or closed to Rais, so a later try ends the same. `later`: nothing was done, and a later try may work.
 * `unknown`: nobody can tell whether it was done.
 */
export function meaningOf(error: unknown): 'unchanged' | 'refused' | 'later' | 'unknown' {
  if (!(error instanceof GrammyError) || error.error_code >= 500) return 'unknown';
  if (error.error_code !== 400 && error.error_code !== 403) return 'later';
  return /message is not modified/i.test(error.description) ? 'unchanged' : 'refused';
}
