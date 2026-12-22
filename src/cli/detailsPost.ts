import { Api, InlineKeyboard } from 'grammy';
import { ConfigError, describeIssues, envSchema } from '../config';
import { ADD_DETAILS_BUTTON, EXISTING_MEMBERS_POST } from '../details/copy';
import { groupFormUrl } from '../details/service';
import type { AccessGroup } from '../accessRegister';
import { loadRuntimeConfig } from '../runtimeConfig';

// The one post that asks the existing members of a group for their details, one group per run:
//
//   npm run details:post -- <group chat id> [--send]
//
// Without --send it only prints what would be sent and to which group.

export interface DetailsPostOptions {
  chatId: number;
  send: boolean;
  env: Record<string, string | undefined>;
  api: Pick<Api, 'getMe' | 'sendMessage'>;
  /** The groups of the access register. */
  groups: readonly AccessGroup[];
}

const formEnv = envSchema.pick({ BOT_TOKEN: true, RAIS_PAGES_ORIGIN: true, RAIS_WEBAPP_SHORTNAME: true });

/** Sends the post, or with `send` false only describes it; returns the lines to print. */
export async function postDetailsRequest({ chatId, send, env, api, groups }: DetailsPostOptions): Promise<string> {
  // A variable left empty (as in .env.example) counts as not set.
  const parsed = formEnv.safeParse(Object.fromEntries(Object.entries(env).filter(([, value]) => value !== '')));
  if (!parsed.success) throw new ConfigError(describeIssues(parsed.error));
  const { RAIS_PAGES_ORIGIN: origin, RAIS_WEBAPP_SHORTNAME: shortName } = parsed.data;
  if (origin === undefined || shortName === undefined) throw new ConfigError('RAIS_PAGES_ORIGIN and RAIS_WEBAPP_SHORTNAME are required: nobody could open the form');
  const group = groups.find((entry) => entry.chatId === chatId);
  if (group === undefined) throw new ConfigError(`${chatId} is not a group of the access register`);
  const url = groupFormUrl((await api.getMe()).username, shortName);
  if (send) await api.sendMessage(chatId, EXISTING_MEMBERS_POST, { reply_markup: new InlineKeyboard().url(ADD_DETAILS_BUTTON, url) });
  return [
    send ? 'sent' : 'dry run (nothing sent; pass --send to send)',
    `group: ${group.key} (${group.kind}, ${chatId})`,
    `text: ${EXISTING_MEMBERS_POST}`,
    `button: ${ADD_DETAILS_BUTTON} -> ${url}`,
    '',
  ].join('\n');
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const ids = args.filter((arg) => arg !== '--send');
  if (ids.length !== 1 || !/^-\d{5,}$/.test(ids[0]!)) {
    process.stderr.write('usage: npm run details:post -- <group chat id> [--send]\n');
    process.exit(1);
  }
  const api = new Api(process.env.BOT_TOKEN ?? '');
  const { register } = loadRuntimeConfig({ GROUP_CHAT_ID: Number(process.env.GROUP_CHAT_ID) }, process.env);
  process.stdout.write(await postDetailsRequest({ chatId: Number(ids[0]), send: args.includes('--send'), env: process.env, api, groups: register.groups }));
}

if (require.main === module) {
  main().catch((error: unknown) => {
    // A Telegram error can carry the request URL, which holds the token: only its name is printed.
    process.stderr.write(error instanceof ConfigError ? `${error.message}\n` : `details post failed: ${error instanceof Error ? error.name : typeof error}\n`);
    process.exit(1);
  });
}
