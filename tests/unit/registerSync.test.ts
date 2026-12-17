import { describe, expect, it } from 'vitest';
import { planRegisterSync, type RegisterSyncPerson } from '../../src/register/sync';

const person = (over: Partial<RegisterSyncPerson> & { id: string }): RegisterSyncPerson => ({
  name: 'Curated Name',
  telegramId: null,
  telegramUsername: null,
  source: 'card',
  ...over,
});

describe('planRegisterSync', () => {
  it('attaches a Telegram id to a curated entry holding the username and keeps its fields', () => {
    const holder = person({ id: 'card-1', name: 'Curated Name', telegramUsername: 'curated_handle', source: 'card' });

    const action = planRegisterSync({
      telegramId: 5001,
      profile: { firstName: 'Other', lastName: 'Display', username: 'Curated_Handle' },
      allowNewPerson: true,
      existing: null,
      usernameHolder: holder,
      nameTaken: false,
    });

    expect(action).toEqual({ action: 'attach', targetId: 'card-1', name: null });
  });

  it('attaches even an exact display name match, without changing the curated name', () => {
    const holder = person({ id: 'linear-1', name: 'Curated Name', telegramUsername: 'curated_handle', source: 'linear' });

    const action = planRegisterSync({
      telegramId: 5001,
      profile: { firstName: 'Curated', lastName: 'Name', username: 'curated_handle' },
      allowNewPerson: false,
      existing: null,
      usernameHolder: holder,
      nameTaken: false,
    });

    expect(action).toEqual({ action: 'attach', targetId: 'linear-1', name: null });
  });

  it('refreshes the name of a telegram-source holder it attaches to when the name is free', () => {
    const holder = person({ id: 'tg-1', name: 'Old Name', telegramUsername: 'tg_handle', source: 'telegram' });

    const action = planRegisterSync({
      telegramId: 5001,
      profile: { firstName: 'New', lastName: 'Name', username: 'tg_handle' },
      allowNewPerson: true,
      existing: null,
      usernameHolder: holder,
      nameTaken: false,
    });

    expect(action).toEqual({ action: 'attach', targetId: 'tg-1', name: 'New Name' });
  });

  it('clears a username from another entry only when it has a different non-null Telegram id', () => {
    const holder = person({ id: 'other-1', name: 'Old Holder', telegramId: 4001, telegramUsername: 'moving_handle', source: 'card' });

    const action = planRegisterSync({
      telegramId: 5001,
      profile: { firstName: 'New', lastName: 'Holder', username: 'moving_handle' },
      allowNewPerson: true,
      existing: null,
      usernameHolder: holder,
      nameTaken: false,
    });

    expect(action).toEqual({ action: 'create', name: 'New Holder', username: 'moving_handle', clearUsernameId: 'other-1' });
  });

  it('creates a person when no username holder exists, allowed and name free', () => {
    const action = planRegisterSync({
      telegramId: 5001,
      profile: { firstName: 'Fresh', lastName: 'Person', username: 'fresh_handle' },
      allowNewPerson: true,
      existing: null,
      usernameHolder: null,
      nameTaken: false,
    });

    expect(action).toEqual({ action: 'create', name: 'Fresh Person', username: 'fresh_handle', clearUsernameId: null });
  });

  it('creates and clears a username held by a different Telegram id, and refuses without allowNewPerson', () => {
    const holder = person({ id: 'other-1', name: 'Other', telegramId: 4002, telegramUsername: 'fresh_handle', source: 'telegram' });
    const input = {
      telegramId: 5001,
      profile: { firstName: 'Fresh', lastName: 'Person', username: 'fresh_handle' },
      allowNewPerson: false,
      existing: null,
      usernameHolder: holder,
      nameTaken: false,
    } as const;

    expect(planRegisterSync(input)).toEqual({ action: 'none' });
    expect(planRegisterSync({ ...input, allowNewPerson: true })).toEqual({
      action: 'create',
      name: 'Fresh Person',
      username: 'fresh_handle',
      clearUsernameId: 'other-1',
    });
  });

  it('never creates when the name is taken or invalid', () => {
    const base = {
      telegramId: 5001,
      profile: { firstName: 'Fresh', lastName: 'Person' },
      allowNewPerson: true,
      existing: null,
      usernameHolder: null,
      nameTaken: false,
    };
    expect(planRegisterSync({ ...base, nameTaken: true })).toEqual({ action: 'none' });
    expect(planRegisterSync({ ...base, profile: { firstName: 'a@b.example' } })).toEqual({ action: 'none' });
  });

  it('updates an existing entry: name only for telegram source, username cleared from another holder', () => {
    const existing = person({ id: 'mine-1', name: 'Mine', telegramId: 5001, telegramUsername: 'old_handle', source: 'telegram' });
    const holder = person({ id: 'other-1', name: 'Other', telegramId: 4001, telegramUsername: 'new_handle', source: 'card' });

    const action = planRegisterSync({
      telegramId: 5001,
      profile: { firstName: 'Renamed', lastName: 'Mine', username: 'new_handle' },
      allowNewPerson: false,
      existing,
      usernameHolder: holder,
      nameTaken: false,
    });

    expect(action).toEqual({ action: 'update', targetId: 'mine-1', name: 'Renamed Mine', username: 'new_handle', clearUsernameId: 'other-1' });
  });

  it('does not rename an existing entry whose source is not telegram', () => {
    const existing = person({ id: 'mine-1', name: 'Mine', telegramId: 5001, source: 'card' });

    const action = planRegisterSync({
      telegramId: 5001,
      profile: { firstName: 'Renamed', lastName: 'Mine', username: 'new_handle' },
      allowNewPerson: false,
      existing,
      usernameHolder: null,
      nameTaken: false,
    });

    expect(action).toEqual({ action: 'update', targetId: 'mine-1', name: null, username: 'new_handle', clearUsernameId: null });
  });

  it('does not move a username held by a curated entry with no Telegram id when the Telegram person differs', () => {
    const existing = person({ id: 'mine-1', name: 'Mine', telegramId: 5001, source: 'telegram' });
    const holder = person({ id: 'card-1', name: 'Curated', telegramUsername: 'curated_handle', source: 'card' });

    const action = planRegisterSync({
      telegramId: 5001,
      profile: { firstName: 'Renamed', lastName: 'Mine', username: 'curated_handle' },
      allowNewPerson: true,
      existing,
      usernameHolder: holder,
      nameTaken: false,
    });

    expect(action).toEqual({ action: 'update', targetId: 'mine-1', name: 'Renamed Mine', username: null, clearUsernameId: null });
  });

  it('returns none when an existing entry has nothing to change', () => {
    const existing = person({ id: 'mine-1', name: 'Mine', telegramId: 5001, telegramUsername: 'mine_handle', source: 'telegram' });

    const action = planRegisterSync({
      telegramId: 5001,
      profile: { firstName: 'Mine', username: 'mine_handle' },
      allowNewPerson: false,
      existing,
      usernameHolder: existing,
      nameTaken: false,
    });

    expect(action).toEqual({ action: 'none' });
  });
});
