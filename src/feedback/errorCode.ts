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
