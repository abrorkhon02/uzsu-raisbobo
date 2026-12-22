import { describe, expect, it } from 'vitest';
import { planRegisterSync, type RegisterSyncPerson } from '../../src/register/sync';

const person = (over: Partial<RegisterSyncPerson> & { id: string }): RegisterSyncPerson => ({
  name: 'Curated Name',
  telegramId: null,
  telegramUsername: null,
  linearId: null,
  email: null,
  role: null,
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
      nameHolderIds: [],
    });

    expect(action).toEqual({ action: 'attach', targetId: 'card-1' });
  });

  it('never attaches a username to an entry linked to Linear', () => {
    const holder = person({ id: 'linear-1', name: 'Curated Name', telegramUsername: 'curated_handle', linearId: 'lin-7', source: 'linear' });

    const action = planRegisterSync({
      telegramId: 5001,
      profile: { firstName: 'Curated', lastName: 'Name', username: 'curated_handle' },
      allowNewPerson: true,
      existing: null,
      usernameHolder: holder,
      nameHolderIds: [],
    });

    expect(action).toEqual({ action: 'none' });
  });

  it('never attaches from a member chat, the door or a leave', () => {
    const holder = person({ id: 'card-1', name: 'Curated Name', telegramUsername: 'curated_handle', source: 'card' });

    const action = planRegisterSync({
      telegramId: 5001,
      profile: { firstName: 'Curated', lastName: 'Name', username: 'curated_handle' },
      allowNewPerson: false,
      existing: null,
      usernameHolder: holder,
      nameHolderIds: [],
    });

    expect(action).toEqual({ action: 'none' });
  });

  it('clears a username from another entry only when it has a different non-null Telegram id', () => {
    const holder = person({ id: 'other-1', name: 'Old Holder', telegramId: 4001, telegramUsername: 'moving_handle', source: 'card' });

    const action = planRegisterSync({
      telegramId: 5001,
      profile: { firstName: 'New', lastName: 'Holder', username: 'moving_handle' },
      allowNewPerson: true,
      existing: null,
      usernameHolder: holder,
      nameHolderIds: [],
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
      nameHolderIds: [],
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
      nameHolderIds: [],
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
      nameHolderIds: [],
    };
    expect(planRegisterSync({ ...base, nameHolderIds: ['other-1'] })).toEqual({ action: 'none' });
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
      nameHolderIds: [],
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
      nameHolderIds: [],
    });

    expect(action).toEqual({ action: 'update', targetId: 'mine-1', name: null, username: 'new_handle', clearUsernameId: null });
  });

  it.each([
    ['an email', { email: 'mine@example.org' }],
    ['a role', { role: 'Event lead' }],
  ])('keeps the name of a Telegram entry that has %s and still follows its username', (_, given) => {
    const existing = person({ id: 'mine-1', name: 'Mine', telegramId: 5001, telegramUsername: 'old_handle', source: 'telegram', ...given });

    const action = planRegisterSync({
      telegramId: 5001,
      profile: { firstName: 'Someone', lastName: 'Else', username: 'new_handle' },
      allowNewPerson: true,
      existing,
      usernameHolder: null,
      nameHolderIds: [],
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
      nameHolderIds: [],
    });

    expect(action).toEqual({ action: 'update', targetId: 'mine-1', name: 'Renamed Mine', username: null, clearUsernameId: null });
  });

  it('clears the old username of a Telegram entry when a curated entry holds its new one', () => {
    const existing = person({ id: 'mine-1', name: 'Mine', telegramId: 5001, telegramUsername: 'old_handle', source: 'telegram' });
    const holder = person({ id: 'card-1', name: 'Curated', telegramUsername: 'curated_handle', source: 'card' });

    const action = planRegisterSync({
      telegramId: 5001,
      profile: { firstName: 'Mine', username: 'curated_handle' },
      allowNewPerson: true,
      existing,
      usernameHolder: holder,
      nameHolderIds: ['mine-1'],
    });

    expect(action).toEqual({ action: 'update', targetId: 'mine-1', name: null, username: null, clearUsernameId: null, clearOwnUsername: true });
  });

  it('chooses which name holder to exclude: the entry being updated, not other holders', () => {
    const existing = person({ id: 'mine-1', name: 'Mine', telegramId: 5001, source: 'telegram' });
    const input = {
      telegramId: 5001,
      profile: { firstName: 'Renamed', lastName: 'Mine' },
      allowNewPerson: true,
      existing,
      usernameHolder: null,
    };
    expect(planRegisterSync({ ...input, nameHolderIds: ['mine-1'] })).toEqual({
      action: 'update',
      targetId: 'mine-1',
      name: 'Renamed Mine',
      username: null,
      clearUsernameId: null,
    });
    expect(planRegisterSync({ ...input, nameHolderIds: ['mine-1', 'other-1'] })).toEqual({ action: 'none' });
  });

  it('returns none when an existing entry has nothing to change', () => {
    const existing = person({ id: 'mine-1', name: 'Mine', telegramId: 5001, telegramUsername: 'mine_handle', source: 'telegram' });

    const action = planRegisterSync({
      telegramId: 5001,
      profile: { firstName: 'Mine', username: 'mine_handle' },
      allowNewPerson: false,
      existing,
      usernameHolder: existing,
      nameHolderIds: [],
    });

    expect(action).toEqual({ action: 'none' });
  });
});
