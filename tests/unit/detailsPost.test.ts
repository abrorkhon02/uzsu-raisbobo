import { describe, expect, it } from 'vitest';
import type { AccessGroup } from '../../src/accessRegister';
import { postDetailsRequest, type DetailsPostOptions } from '../../src/cli/detailsPost';

const GROUP = -1001000000700;
const groups: AccessGroup[] = [{ key: 'superheroes', chatId: GROUP, country: 'DE', kind: 'exec' }];
const env = { BOT_TOKEN: '123456:abcdefghijklmnopqrstuvwxyz012345678', RAIS_PAGES_ORIGIN: 'https://rais.example.org', RAIS_WEBAPP_SHORTNAME: 'rais_app' };
const URL = 'https://t.me/invented_bot/rais_app?startapp=details';

function telegram(): { api: DetailsPostOptions['api']; sent: unknown[] } {
  const sent: unknown[] = [];
  const api = {
    getMe: () => Promise.resolve({ username: 'invented_bot' }),
    sendMessage: (chatId: number, text: string, other: { reply_markup: { inline_keyboard: unknown } }) => {
      sent.push({ chatId, text, buttons: other.reply_markup.inline_keyboard });
      return Promise.resolve({ message_id: 1 });
    },
  } as unknown as DetailsPostOptions['api'];
  return { api, sent };
}

const printed = (first: string): string =>
  `${first}\ngroup: superheroes (exec, ${GROUP})\ntext: Add your details so meeting invites reach you.\nbutton: Add your details -> ${URL}\n`;

describe('the post for existing members', () => {
  it('only prints what it would send and to which group', async () => {
    const { api, sent } = telegram();

    const output = await postDetailsRequest({ chatId: GROUP, send: false, env, api, groups });

    expect(output).toBe(printed('dry run (nothing sent; pass --send to send)'));
    expect(sent).toEqual([]);
  });

  it('sends one message with the button to that group when told to', async () => {
    const { api, sent } = telegram();

    const output = await postDetailsRequest({ chatId: GROUP, send: true, env, api, groups });

    expect(output).toBe(printed('sent'));
    expect(sent).toEqual([{ chatId: GROUP, text: 'Add your details so meeting invites reach you.', buttons: [[{ text: 'Add your details', url: URL }]] }]);
  });

  it.each([
    ['a chat the register does not list', GROUP - 1, env, 'is not a group of the access register'],
    ['without the public host', GROUP, { ...env, RAIS_PAGES_ORIGIN: '' }, 'nobody could open the form'],
    ['without the Mini App short name', GROUP, { ...env, RAIS_WEBAPP_SHORTNAME: '' }, 'nobody could open the form'],
  ])('sends nothing for %s', async (_name, chatId, environment, message) => {
    const { api, sent } = telegram();

    await expect(postDetailsRequest({ chatId, send: true, env: environment, api, groups })).rejects.toThrow(message);

    expect(sent).toEqual([]);
  });
});
