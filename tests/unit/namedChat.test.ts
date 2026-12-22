import { describe, expect, it } from 'vitest';
import { resolveNamedChat, type NamedChatContext } from '../../src/membership/namedChat';
import { MemoryStore } from '../helpers/memoryStore';

const ASKER = 501;
const AT = new Date('2026-12-21T12:00:00.000Z');
const CONTEXT: NamedChatContext = { askerTelegramId: ASKER, chatId: ASKER, privateChat: true, memberNow: () => Promise.resolve('allowed') };

/** A store where the asker is a member of the given groups, by title. */
async function storeWith(groups: Record<number, string>): Promise<MemoryStore> {
  const store = new MemoryStore();
  for (const [id, title] of Object.entries(groups)) {
    const chatId = Number(id);
    await store.recordChatMessage({ chatId, conversationId: null, messageId: 1, threadId: null, senderId: ASKER, senderName: 'Asker', chatTitle: title, date: AT, text: 'hello' });
    await store.recordGroupMembership({ chatId, telegramId: ASKER, status: 'member', source: 'import', at: AT, allowNewPerson: false });
  }
  return store;
}

describe('naming a chat', () => {
  it('finds a title without its filler words', async () => {
    const store = await storeWith({ [-1]: 'Superheroes of UzSU', [-2]: 'The Star Chamber' });
    expect(await resolveNamedChat('Superheroes', CONTEXT, store)).toEqual({ ok: true, chatId: -1, title: 'Superheroes of UzSU' });
  });

  it('takes a part of a title only when partial names are allowed', async () => {
    const store = await storeWith({ [-1]: 'UzSU DE InfoCom', [-2]: 'The Star Chamber' });
    expect(await resolveNamedChat('InfoCom', CONTEXT, store)).toEqual({ ok: false, reason: 'not-in-chat' });
    expect(await resolveNamedChat('InfoCom', CONTEXT, store, { partial: true })).toEqual({ ok: true, chatId: -1, title: 'UzSU DE InfoCom' });
  });

  it('refuses a part that several titles hold', async () => {
    const store = await storeWith({ [-1]: 'UzSU DE InfoCom', [-2]: 'UzSU UK InfoCom' });
    expect(await resolveNamedChat('InfoCom', CONTEXT, store, { partial: true })).toEqual({ ok: false, reason: 'several' });
  });

  it('prefers the exact title over a longer one', async () => {
    const store = await storeWith({ [-1]: 'InfoCom', [-2]: 'UzSU UK InfoCom' });
    expect(await resolveNamedChat('InfoCom', CONTEXT, store, { partial: true })).toEqual({ ok: true, chatId: -1, title: 'InfoCom' });
  });

  it('refuses a name made of filler words alone', async () => {
    const store = await storeWith({ [-1]: 'The UzSU' });
    expect(await resolveNamedChat('UzSU', CONTEXT, store, { partial: true })).toEqual({ ok: false, reason: 'not-in-chat' });
  });

  it('refuses another chat when the live check fails', async () => {
    const store = await storeWith({ [-2]: 'The Star Chamber' });
    expect(await resolveNamedChat('Star Chamber', { ...CONTEXT, memberNow: () => Promise.resolve('unknown') }, store)).toEqual({ ok: false, reason: 'unchecked' });
  });
});
