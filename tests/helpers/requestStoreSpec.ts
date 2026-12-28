import { inspect } from 'node:util';
import { beforeEach, describe, expect, it } from 'vitest';
import type { PositionDesk } from '../../src/positions/desk';
import type { PositionRequest, PositionRequestStore } from '../../src/positions/requests';
import type { Store } from '../../src/store/types';
import { claimed, deskOn, EXEC_IT, LEADER_DE, MALIKA, NOW, OWNER, place } from './positionStoreSpec';

const LATER = new Date('2026-12-28T10:05:00.000Z');
const DE_OFFICER = place('DE', 'officer');
const TYPED = { email: ' Malika@Example.ORG ', username: 'malika' };
const EMAIL = 'malika@example.org';

/** What the requests and notices keep; the same for both stores. */
export function describeRequestStore(openStore: () => Promise<Store>): void {
  describe('position requests', () => {
    let store: Store;
    let requests: PositionRequestStore;
    let desk: PositionDesk;
    let id: string;
    beforeEach(async () => {
      store = await openStore();
      requests = store.positionRequests;
      desk = deskOn(store.positions);
      id = await claimed(desk, MALIKA, DE_OFFICER);
    });

    const request = (over: Partial<PositionRequest> = {}): PositionRequest => ({
      claimId: id,
      version: 1,
      email: EMAIL,
      username: 'malika',
      deciderUsername: null,
      remindedAt: null,
      ownerToldAt: null,
      link: null,
      linkNext: null,
      linkUntil: null,
      ...over,
    });

    it('reads a request and its notices back as written', async () => {
      expect(await requests.add(id, TYPED)).toBe(true);
      await requests.claimNotice(id, OWNER);
      await requests.claimNotice(id, LEADER_DE);
      await requests.claimNotice(id, EXEC_IT);
      await requests.noticeSent(id, LEADER_DE, 41, 1);
      await requests.noticeFailed(id, EXEC_IT);

      expect(await requests.find(id)).toEqual(request());
      expect(await requests.notices(id)).toEqual([
        { claimId: id, recipient: OWNER, messageId: null, state: 'sending', drawn: null },
        { claimId: id, recipient: LEADER_DE, messageId: 41, state: 'sent', drawn: 1 },
        { claimId: id, recipient: EXEC_IT, messageId: null, state: 'failed', drawn: null },
      ]);
    });

    it('keeps the first request of a claim as it is', async () => {
      await requests.add(id, TYPED);

      expect(await requests.add(id, { email: 'other@example.org', username: null })).toBe(false);
      expect(await requests.find(id)).toEqual(request());
    });

    it('gives the send to one person to the first caller alone, also after it failed', async () => {
      await requests.add(id, TYPED);

      expect((await Promise.all([requests.claimNotice(id, LEADER_DE), requests.claimNotice(id, LEADER_DE)])).sort()).toEqual([false, true]);
      await requests.noticeFailed(id, LEADER_DE);
      expect(await requests.claimNotice(id, LEADER_DE)).toBe(false);
      expect(await requests.claimNotice(id, OWNER)).toBe(true);
    });

    it('gives the reminder and the word to the owner to one caller each', async () => {
      await requests.add(id, TYPED);

      expect([await requests.claimReminder(id, NOW), await requests.claimReminder(id, LATER)]).toEqual([true, false]);
      expect([await requests.claimOwnerTold(id, LATER), await requests.claimOwnerTold(id, NOW)]).toEqual([true, false]);
      expect(await requests.find(id)).toEqual(request({ remindedAt: NOW, ownerToldAt: LATER }));
    });

    it('raises the version with a new address while the claim is open, and takes none once it is decided', async () => {
      await requests.add(id, TYPED);

      expect(await requests.revise(id, { email: 'New@Example.org', username: null })).toBe(2);
      expect(await requests.find(id)).toEqual(request({ version: 2, email: 'new@example.org', username: null }));

      await desk.decline(LEADER_DE, id);
      expect(await requests.revise(id, TYPED)).toBeNull();
      expect(await requests.find(id)).toEqual(request({ version: 2, email: 'new@example.org', username: null }));
    });

    it('empties the address once the claim is decided and the link settled, and changes nothing after', async () => {
      await requests.add(id, TYPED);

      expect(await requests.setLink(id, 'skipped', null)).toBe(false);
      expect(await requests.find(id)).toEqual(request());

      await desk.confirm(OWNER, id);
      await requests.noteDecider(id, 'boss');
      expect(await requests.setLink(id, 'pending', LATER)).toBe(true);
      expect(await requests.find(id)).toEqual(request({ deciderUsername: 'boss', link: 'pending', linkNext: LATER }));
      expect(await requests.unsettled()).toEqual([request({ deciderUsername: 'boss', link: 'pending', linkNext: LATER })]);

      expect(await requests.setLink(id, 'linked', null)).toBe(true);
      expect(await requests.find(id)).toEqual(request({ deciderUsername: 'boss', email: null, link: 'linked' }));
      expect(await requests.unsettled()).toEqual([]);
      expect(await requests.setLink(id, 'none', LATER)).toBe(false);
      expect(await requests.find(id)).toEqual(request({ deciderUsername: 'boss', email: null, link: 'linked' }));
    });

    it('keeps the address out of the error of a write the database refuses', async () => {
      await requests.add(id, TYPED);
      await desk.confirm(OWNER, id);

      const error: unknown = await requests.setLink(id, 'linked', LATER).then(
        () => null,
        (reason: unknown) => reason,
      );

      expect(error).toEqual(new Error('position request not written: position_requests_next_check'));
      expect(inspect(error, { depth: 5 })).not.toContain(EMAIL);
    });

    it('names the sent messages that do not show their claim as it stands', async () => {
      await requests.add(id, TYPED);
      await requests.claimNotice(id, LEADER_DE);
      await requests.noticeSent(id, LEADER_DE, 41, 1);
      await requests.claimNotice(id, OWNER);
      const shown = (drawn: number | null) => ({ claimId: id, recipient: LEADER_DE, messageId: 41, state: 'sent', drawn });
      expect(await requests.staleNotices()).toEqual([]);

      await requests.revise(id, TYPED);
      expect(await requests.staleNotices()).toEqual([shown(1)]);
      await requests.drew(id, LEADER_DE, 2);
      expect(await requests.staleNotices()).toEqual([]);

      await desk.decline(LEADER_DE, id);
      expect(await requests.staleNotices()).toEqual([shown(2)]);
      await requests.drew(id, LEADER_DE, 0);
      expect(await requests.staleNotices()).toEqual([]);
      await requests.drew(id, LEADER_DE, null);
      expect(await requests.staleNotices()).toEqual([shown(null)]);
    });

    it('asks somebody with a stored form and no position for one once, and leaves the form as typed', async () => {
      const form = { telegramId: EXEC_IT, fullName: 'Timur Karimov', email: 'timur@example.org', position: 'Helper' };
      expect(await requests.claimPositionAsk(EXEC_IT, NOW)).toBe(false);
      await store.saveMemberDetails({ ...form, now: NOW });

      expect((await Promise.all([requests.claimPositionAsk(EXEC_IT, NOW), requests.claimPositionAsk(EXEC_IT, LATER)])).sort()).toEqual([false, true]);
      await store.saveMemberDetails({ ...form, now: LATER });
      expect(await requests.claimPositionAsk(EXEC_IT, LATER)).toBe(false);
      expect(await store.getMemberDetails(EXEC_IT)).toEqual({ ...form, createdAt: NOW, updatedAt: LATER });
      expect(await store.listMemberDetails()).toEqual([{ ...form, createdAt: NOW, updatedAt: LATER }]);
    });

    it('asks nobody for a position who has one in any state', async () => {
      await store.saveMemberDetails({ telegramId: MALIKA, fullName: 'Malika Yusupova', email: EMAIL, position: 'Helper', now: NOW });
      await desk.decline(LEADER_DE, id);

      expect(await requests.claimPositionAsk(MALIKA, NOW)).toBe(false);
    });
  });
}
