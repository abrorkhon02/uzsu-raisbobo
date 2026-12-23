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

/** Telegram will not do this later either: the message or the chat is gone or closed to Rais. */
export const isRefused = (error: unknown): error is GrammyError => error instanceof GrammyError && (error.error_code === 400 || error.error_code === 403);
