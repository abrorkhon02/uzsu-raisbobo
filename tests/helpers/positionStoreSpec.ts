import { beforeEach, describe, expect, it } from 'vitest';
import { PositionDesk, type PositionFacts } from '../../src/positions/desk';
import type { FileRanks } from '../../src/positions/rules';
import type { Position, PositionCountry, PositionRank, PositionStore, PositionTeam, TitledPlace } from '../../src/positions/types';

export const NOW = new Date('2026-12-28T10:00:00.000Z');
export const OWNER = 5_000_000_001;
export const LEADER_DE = 5_000_000_002;
export const LEADER_UK = 5_000_000_003;
export const EXEC_IT = 5_000_000_004;
export const MALIKA = 6_000_000_001;

const NOBODY: FileRanks = { owner: false, exec: false, leads: [], holds: [] };
export const place = (country: PositionCountry, rank: PositionRank, team: PositionTeam | null = 'it', title: string | null = null): TitledPlace => ({ country, rank, team, title });
const DE_OFFICER = place('DE', 'officer', 'it', 'Backend developer');

/** A desk on this store: the owner and one leader a country by the files; `execNow` is what Telegram says, both exec groups unless named. */
export function deskOn(store: PositionStore, execNow: PositionFacts['execNow'] = () => Promise.resolve(['DE', 'UK']), clock: () => Date = () => NOW): PositionDesk {
  const files = new Map<number, FileRanks>([
    [OWNER, { owner: true, exec: true, leads: [], holds: [] }],
    [LEADER_DE, { owner: false, exec: true, leads: ['DE'], holds: [] }],
    [LEADER_UK, { owner: false, exec: true, leads: ['UK'], holds: [] }],
  ]);
  return new PositionDesk(store, { byFiles: (userId) => files.get(userId) ?? NOBODY, execNow }, clock);
}

/** Claims the place and returns the id of the claim. */
export async function claimed(desk: PositionDesk, userId: number, wish: TitledPlace): Promise<string> {
  const claim = await desk.claim(userId, wish);
  if (claim.outcome !== 'claimed') throw new Error(`not claimed: ${claim.outcome}`);
  return claim.position.id;
}

/** Gives somebody the place, by the owner, and returns the id of the position. */
export async function given(desk: PositionDesk, userId: number, wish: TitledPlace): Promise<string> {
  const id = await claimed(desk, userId, wish);
  expect(await desk.confirm(OWNER, id)).toMatchObject({ outcome: 'confirmed' });
  return id;
}

/** The rules of the desk and of the store below it; the same for both stores. */
export function describePositionStore(openStore: () => Promise<PositionStore>): void {
  describe('positions', () => {
    let store: PositionStore;
    let desk: PositionDesk;
    beforeEach(async () => {
      store = await openStore();
      desk = deskOn(store);
    });

    const openClaim = (id: string, over: Partial<Position> = {}): Position => ({
      ...DE_OFFICER,
      id,
      userId: MALIKA,
      state: 'claimed',
      source: 'claim',
      claimedBy: MALIKA,
      claimedAt: NOW,
      decidedBy: null,
      decidedAt: null,
      since: null,
      endedBy: null,
      endedAt: null,
      endedWhy: null,
      adjusts: null,
      ...over,
    });

    it('keeps a claim open until somebody decides, with its title on one line', async () => {
      const id = await claimed(desk, MALIKA, { ...DE_OFFICER, title: '  Backend\n developer ' });

      expect(await store.of(MALIKA)).toEqual([openClaim(id)]);
      expect(await store.of(EXEC_IT)).toEqual([]);
    });

    it('takes a title of 64 characters and none of 65, and an empty one as none', async () => {
      expect(await desk.claim(MALIKA, { ...DE_OFFICER, title: 'a'.repeat(65) })).toEqual({ outcome: 'title' });
      expect(await store.of(MALIKA)).toEqual([]);
      expect(await desk.claim(MALIKA, { ...DE_OFFICER, title: '😀'.repeat(64) })).toMatchObject({ outcome: 'claimed', position: { title: '😀'.repeat(64) } });
      expect(await desk.claim(MALIKA, { ...DE_OFFICER, title: '  ' })).toMatchObject({ outcome: 'claimed', position: { title: null } });
    });

    it('takes a team with every rank but the leadership, and none with that', async () => {
      expect(await desk.claim(MALIKA, place('DE', 'leadership', 'it'))).toEqual({ outcome: 'place' });
      expect(await desk.claim(MALIKA, place('DE', 'member', null))).toEqual({ outcome: 'place' });
      expect(await store.of(MALIKA)).toEqual([]);
      expect(await desk.claim(MALIKA, place('DE', 'leadership', null))).toMatchObject({ outcome: 'claimed' });
    });

    it('ends the open claim of somebody who changes it, and keeps it', async () => {
      const first = await claimed(desk, MALIKA, DE_OFFICER);

      const second = await desk.claim(MALIKA, place('UK', 'member'));

      expect(second).toMatchObject({ outcome: 'claimed', replaced: first, position: { country: 'UK', rank: 'member', state: 'claimed' } });
      expect(await store.find(first)).toEqual(openClaim(first, { state: 'ended', endedBy: MALIKA, endedAt: NOW, endedWhy: 'replaced' }));
      expect(await desk.confirm(OWNER, first)).toEqual({ outcome: 'gone' });
    });

    it('leaves the same claim made again as it is', async () => {
      const id = await claimed(desk, MALIKA, DE_OFFICER);

      expect(await desk.claim(MALIKA, DE_OFFICER)).toEqual({ outcome: 'waiting', position: openClaim(id) });
      expect(await store.of(MALIKA)).toEqual([openClaim(id)]);
    });

    it('gives nobody the same position twice, and somebody one in another country beside it', async () => {
      await given(desk, MALIKA, DE_OFFICER);

      expect(await desk.claim(MALIKA, { ...DE_OFFICER, title: 'Something else' })).toEqual({ outcome: 'held' });
      const id = await claimed(desk, MALIKA, place('Global', 'officer'));
      expect(await desk.adjust(OWNER, id, DE_OFFICER)).toEqual({ outcome: 'held' });
      expect(await store.find(id)).toMatchObject({ state: 'claimed' });
      expect(await desk.confirm(OWNER, id)).toMatchObject({ outcome: 'confirmed' });
      expect((await store.of(MALIKA)).map(({ country, state }) => `${country} ${state}`).sort()).toEqual(['DE confirmed', 'Global confirmed']);
    });

    const states = async (userId: number) => (await store.of(userId)).map(({ country, team, rank, state, endedWhy }) => `${country} ${team} ${rank} ${state} ${endedWhy}`).sort();

    it('ends the lower position in the same country and team as promoted when a higher one is confirmed, and no other', async () => {
      const lower = await given(desk, MALIKA, DE_OFFICER);
      await given(desk, MALIKA, place('DE', 'member', 'operations'));
      await given(desk, MALIKA, place('UK', 'officer'));

      await given(desk, MALIKA, place('DE', 'executive'));

      expect(await states(MALIKA)).toEqual(['DE it executive confirmed null', 'DE it officer ended promoted', 'DE operations member confirmed null', 'UK it officer confirmed null']);
      expect(await store.find(lower)).toMatchObject({ endedBy: OWNER, endedAt: NOW, since: '2026-12-28' });
    });

    it('answers held for a lower place while a higher one in the same country and team stands', async () => {
      const waiting = await claimed(desk, MALIKA, DE_OFFICER);
      await store.locked([MALIKA], (positions) =>
        positions.add(openClaim('00000000-0000-4000-8000-000000000001', { ...place('DE', 'executive'), state: 'confirmed', decidedBy: OWNER, decidedAt: NOW, since: '2026-12-28' })),
      );

      expect(await desk.confirm(OWNER, waiting)).toEqual({ outcome: 'held' });
      expect(await desk.claim(MALIKA, place('DE', 'member'))).toEqual({ outcome: 'held' });
      const elsewhere = await claimed(desk, MALIKA, place('UK', 'member'));
      expect(await desk.adjust(OWNER, elsewhere, place('DE', 'member'))).toEqual({ outcome: 'held' });
      expect(await states(MALIKA)).toEqual(['DE it executive confirmed null', 'DE it officer ended replaced', 'UK it member claimed null']);
    });

    it('takes a claim for a place of the files that no longer name its holder, and ends that one as unlisted', async () => {
      const old = '00000000-0000-4000-8000-000000000002';
      const fromFiles = openClaim(old, { ...place('DE', 'officer'), state: 'confirmed', source: 'files', claimedBy: null, claimedAt: null, decidedAt: NOW });
      await store.locked([MALIKA], (positions) => positions.add(fromFiles));

      await given(desk, MALIKA, place('DE', 'officer'));

      expect(await store.find(old)).toMatchObject({ state: 'ended', endedBy: null, endedAt: NOW, endedWhy: 'unlisted' });
      expect(await states(MALIKA)).toEqual(['DE it officer confirmed null', 'DE it officer ended unlisted']);
    });

    it('confirms a claim for the executive of its team, and changes nothing for one of another', async () => {
      await given(desk, EXEC_IT, place('DE', 'executive', 'it'));
      const other = 5_000_000_005;
      await given(desk, other, place('DE', 'executive', 'operations'));
      const id = await claimed(desk, MALIKA, DE_OFFICER);

      expect(await desk.confirm(other, id)).toEqual({ outcome: 'refused' });
      expect(await store.of(MALIKA)).toEqual([openClaim(id)]);

      const confirmed = openClaim(id, { state: 'confirmed', decidedBy: EXEC_IT, decidedAt: NOW, since: '2026-12-28' });
      expect(await desk.confirm(EXEC_IT, id)).toEqual({ outcome: 'confirmed', position: confirmed });
      expect(await store.of(MALIKA)).toEqual([confirmed]);
    });

    it('confirms an executive for the leader of the same country only, and Global for the owner only', async () => {
      const executive = await claimed(desk, MALIKA, place('UK', 'executive'));
      expect(await desk.confirm(LEADER_DE, executive)).toEqual({ outcome: 'refused' });
      expect(await desk.confirm(LEADER_UK, executive)).toMatchObject({ outcome: 'confirmed', position: { decidedBy: LEADER_UK } });

      const global = await claimed(desk, EXEC_IT, place('Global', 'member'));
      expect(await desk.confirm(LEADER_DE, global)).toEqual({ outcome: 'refused' });
      expect(await desk.confirm(OWNER, global)).toMatchObject({ outcome: 'confirmed', position: { decidedBy: OWNER } });
    });

    it('lets nobody decide an own claim, the owner included', async () => {
      for (const userId of [OWNER, LEADER_DE]) {
        const id = await claimed(desk, userId, place('DE', 'member'));

        expect(await desk.confirm(userId, id)).toEqual({ outcome: 'refused' });
        expect(await desk.adjust(userId, id, place('DE', 'officer'))).toEqual({ outcome: 'refused' });
        expect(await desk.decline(userId, id)).toEqual({ outcome: 'refused' });
        expect(await store.find(id)).toMatchObject({ state: 'claimed' });
      }
    });

    it('takes the first day from the decider, up to today in Berlin, and today without one', async () => {
      const late = deskOn(store, undefined, () => new Date('2026-12-28T23:30:00.000Z'));
      const id = await claimed(late, MALIKA, DE_OFFICER);

      for (const since of ['2026-12-30', '2026-02-30', '']) expect(await late.confirm(OWNER, id, since)).toEqual({ outcome: 'since' });
      expect(await store.find(id)).toMatchObject({ state: 'claimed', since: null });
      expect(await late.confirm(OWNER, id)).toMatchObject({ position: { since: '2026-12-29' } });
      const earlier = await claimed(late, EXEC_IT, DE_OFFICER);
      await late.confirm(OWNER, earlier, '2025-10-01');
      expect(await store.find(earlier)).toMatchObject({ state: 'confirmed', since: '2025-10-01' });
    });

    it('confirms an adjusted place beside the declined claim it stands for', async () => {
      const id = await claimed(desk, MALIKA, DE_OFFICER);

      const adjusted = await desk.adjust(LEADER_DE, id, place('DE', 'executive', 'operations', 'Operations Executive'), '2026-12-01');

      const decided = { decidedBy: LEADER_DE, decidedAt: NOW };
      if (adjusted.outcome !== 'confirmed') throw new Error(adjusted.outcome);
      expect(adjusted.position).toEqual(
        openClaim(adjusted.position.id, { ...decided, state: 'confirmed', rank: 'executive', team: 'operations', title: 'Operations Executive', since: '2026-12-01', adjusts: id }),
      );
      expect(await store.find(adjusted.position.id)).toEqual(adjusted.position);
      expect(await store.find(id)).toEqual(openClaim(id, { ...decided, state: 'declined' }));
    });

    it('confirms the claim itself when nothing was adjusted', async () => {
      const id = await claimed(desk, MALIKA, DE_OFFICER);

      expect(await desk.adjust(OWNER, id, DE_OFFICER)).toMatchObject({ outcome: 'confirmed', position: { id, adjusts: null } });
      expect(await store.of(MALIKA)).toHaveLength(1);
    });

    it('adjusts only between two places the decider may give', async () => {
      await given(desk, EXEC_IT, place('DE', 'executive', 'it'));
      const mine = await claimed(desk, MALIKA, DE_OFFICER);
      for (const beyond of [place('DE', 'executive', 'it'), place('DE', 'officer', 'operations'), place('UK', 'officer', 'it')]) {
        expect(await desk.adjust(EXEC_IT, mine, beyond)).toEqual({ outcome: 'refused' });
      }
      expect(await desk.adjust(EXEC_IT, mine, place('DE', 'member', null))).toEqual({ outcome: 'place' });
      expect(await store.of(MALIKA)).toEqual([openClaim(mine)]);

      const theirs = await claimed(desk, MALIKA, place('DE', 'member', 'operations'));
      expect(await desk.adjust(EXEC_IT, theirs, place('DE', 'member', 'it'))).toEqual({ outcome: 'refused' });
      expect(await store.find(theirs)).toMatchObject({ state: 'claimed' });
    });

    it('keeps a declined claim, and takes a new one after it', async () => {
      const id = await claimed(desk, MALIKA, DE_OFFICER);

      expect(await desk.decline(LEADER_UK, id)).toEqual({ outcome: 'refused' });
      expect(await desk.decline(LEADER_DE, id)).toEqual({ outcome: 'declined' });
      expect(await store.find(id)).toEqual(openClaim(id, { state: 'declined', decidedBy: LEADER_DE, decidedAt: NOW }));
      expect(await desk.claim(MALIKA, DE_OFFICER)).toMatchObject({ outcome: 'claimed', replaced: null });
    });

    it('lets the first of two decisions stand', async () => {
      const id = await claimed(desk, MALIKA, DE_OFFICER);
      await desk.decline(LEADER_DE, id);

      expect(await desk.confirm(OWNER, id)).toEqual({ outcome: 'gone' });
      expect(await desk.decline(OWNER, id)).toEqual({ outcome: 'gone' });
      expect(await store.find(id)).toMatchObject({ state: 'declined', decidedBy: LEADER_DE });
    });

    it('decides nothing for somebody who is no exec at this moment', async () => {
      const position = await given(desk, EXEC_IT, place('DE', 'executive', 'it'));
      const id = await claimed(desk, MALIKA, DE_OFFICER);
      const out = deskOn(store, (userId) => Promise.resolve(userId === MALIKA ? ['DE', 'UK'] : []));

      expect(await out.confirm(LEADER_DE, id)).toEqual({ outcome: 'refused' });
      expect(await out.decline(LEADER_DE, id)).toEqual({ outcome: 'refused' });
      expect(await out.end(LEADER_DE, position)).toEqual({ outcome: 'refused' });
      expect(await store.of(MALIKA)).toEqual([openClaim(id)]);
      expect(await store.find(position)).toMatchObject({ state: 'confirmed' });
    });

    it('refuses a decider whose position ended after they were looked up', async () => {
      const position = await given(desk, EXEC_IT, place('DE', 'executive', 'it'));
      const id = await claimed(desk, MALIKA, DE_OFFICER);
      const slow = deskOn(store, async () => {
        expect(await desk.end(LEADER_DE, position)).toEqual({ outcome: 'ended' });
        return ['DE'];
      });

      expect(await slow.confirm(EXEC_IT, id)).toEqual({ outcome: 'refused' });
      expect(await store.of(MALIKA)).toEqual([openClaim(id)]);
    });

    it('ends a confirmed position for somebody above alone, and keeps it', async () => {
      const id = await given(desk, EXEC_IT, place('DE', 'executive', 'it'));
      const peer = await given(desk, MALIKA, place('DE', 'executive', 'it'));

      for (const userId of [EXEC_IT, MALIKA, LEADER_UK]) expect(await desk.end(userId, id)).toEqual({ outcome: 'refused' });
      expect(await store.find(id)).toMatchObject({ state: 'confirmed', endedBy: null });
      expect(await desk.end(LEADER_DE, id)).toEqual({ outcome: 'ended' });
      expect(await store.find(id)).toMatchObject({ state: 'ended', since: '2026-12-28', decidedBy: OWNER, endedBy: LEADER_DE, endedAt: NOW, endedWhy: 'removed' });
      expect(await desk.end(LEADER_DE, id)).toEqual({ outcome: 'gone' });
      expect(await store.find(peer)).toMatchObject({ state: 'confirmed' });
    });

    it('does not end a claim nobody has decided', async () => {
      const id = await claimed(desk, MALIKA, DE_OFFICER);

      expect(await desk.end(OWNER, id)).toEqual({ outcome: 'gone' });
      expect(await store.find(id)).toEqual(openClaim(id));
    });

    it('undoes everything a transaction wrote when it fails', async () => {
      const id = await claimed(desk, MALIKA, DE_OFFICER);

      const failing = store.locked([MALIKA], async (positions) => {
        await positions.change(id, { state: 'declined', decidedBy: OWNER, decidedAt: NOW });
        throw new Error('the server stopped');
      });

      await expect(failing).rejects.toThrow('the server stopped');
      expect(await store.of(MALIKA)).toEqual([openClaim(id)]);
    });

    it('holds one open claim and one confirmed position a place, whoever writes', async () => {
      const uuid = (n: number): string => `00000000-0000-4000-8000-00000000000${n}`;
      const leader = openClaim(uuid(1), { ...place('DE', 'leadership', null), state: 'confirmed', decidedBy: OWNER, decidedAt: NOW, since: '2026-12-28' });
      const add = (position: Position) => store.locked([MALIKA], (positions) => positions.add(position));
      await add(leader);
      await add(openClaim(uuid(2)));

      await expect(add({ ...leader, id: uuid(3) })).rejects.toThrow();
      await expect(add(openClaim(uuid(4), { country: 'UK' }))).rejects.toThrow();
      expect(await store.of(MALIKA)).toHaveLength(2);
    });

    const DAY_MS = 24 * 60 * 60 * 1000;
    /** A desk whose time the test sets, in milliseconds after NOW. */
    const timed = () => {
      let after = 0;
      return { own: deskOn(store, undefined, () => new Date(NOW.getTime() + after)), at: (ms: number) => void (after = ms) };
    };
    const DE_MEMBER_OPERATIONS = place('DE', 'member', 'operations');
    const UK_MEMBER = place('UK', 'member');
    const UK_OFFICER = place('UK', 'officer');

    it('refuses a fourth claim of somebody within seven days, and takes it once the first is seven days old', async () => {
      const { own, at } = timed();
      expect(await own.ask(MALIKA, DE_OFFICER)).toMatchObject({ outcome: 'claimed' });
      at(DAY_MS);
      const second = await own.ask(MALIKA, UK_MEMBER);
      if (second.outcome !== 'claimed') throw new Error(second.outcome);
      await own.decline(OWNER, second.position.id);
      expect(await own.ask(MALIKA, DE_MEMBER_OPERATIONS)).toMatchObject({ outcome: 'claimed' });

      at(7 * DAY_MS - 1);
      expect(await own.ask(MALIKA, UK_OFFICER)).toEqual({ outcome: 'often' });
      expect(await states(MALIKA)).toEqual(['DE it officer ended replaced', 'DE operations member claimed null', 'UK it member declined null']);

      at(7 * DAY_MS);
      expect(await own.ask(MALIKA, UK_OFFICER)).toMatchObject({ outcome: 'claimed' });
    });

    it('leaves the same open claim as it is for somebody who has no claim left', async () => {
      for (const wish of [DE_OFFICER, UK_MEMBER, DE_MEMBER_OPERATIONS]) expect(await desk.ask(MALIKA, wish)).toMatchObject({ outcome: 'claimed' });
      const before = await store.of(MALIKA);

      expect(await desk.ask(MALIKA, DE_MEMBER_OPERATIONS)).toMatchObject({ outcome: 'waiting', position: { state: 'claimed' } });
      expect(await store.of(MALIKA)).toEqual(before);
    });

    it('counts a claim that was adjusted once', async () => {
      const id = await claimed(desk, MALIKA, DE_OFFICER);
      await desk.adjust(OWNER, id, place('DE', 'member'));

      expect(await desk.ask(MALIKA, UK_MEMBER)).toMatchObject({ outcome: 'claimed' });
      expect(await desk.ask(MALIKA, DE_MEMBER_OPERATIONS)).toMatchObject({ outcome: 'claimed' });
      expect(await desk.ask(MALIKA, UK_OFFICER)).toEqual({ outcome: 'often' });
    });

    it('takes only one of two claims made at once by somebody who has one left', async () => {
      for (const wish of [DE_OFFICER, UK_MEMBER]) await desk.ask(MALIKA, wish);

      const both = await Promise.all([desk.ask(MALIKA, DE_MEMBER_OPERATIONS), desk.ask(MALIKA, UK_OFFICER)]);

      expect(both.map(({ outcome }) => outcome).sort()).toEqual(['claimed', 'often']);
      expect(await store.of(MALIKA)).toHaveLength(3);
    });

    it('refuses the same place for seven days after "Not right", whatever the title, and no other place', async () => {
      const { own, at } = timed();
      const id = await claimed(own, MALIKA, DE_OFFICER);
      await own.decline(LEADER_DE, id);

      at(7 * DAY_MS - 1);
      expect(await own.ask(MALIKA, { ...DE_OFFICER, title: 'Something else' })).toEqual({ outcome: 'declined', by: LEADER_DE });
      expect(await store.of(MALIKA)).toHaveLength(1);
      expect(await own.ask(MALIKA, UK_OFFICER)).toMatchObject({ outcome: 'claimed' });

      at(7 * DAY_MS);
      expect(await own.ask(MALIKA, DE_OFFICER)).toMatchObject({ outcome: 'claimed' });
    });

    it('takes a place again that was adjusted to another and not answered "Not right"', async () => {
      const id = await claimed(desk, MALIKA, DE_OFFICER);
      await desk.adjust(OWNER, id, place('DE', 'member'));

      expect(await desk.ask(MALIKA, DE_OFFICER)).toMatchObject({ outcome: 'claimed' });
    });

    const held = (over: Partial<Position>): Promise<void> => {
      const confirmed = openClaim('00000000-0000-4000-8000-000000000009', { state: 'confirmed', decidedBy: OWNER, decidedAt: NOW, since: '2026-12-28', ...over });
      return store.locked([MALIKA], (positions) => positions.add(confirmed));
    };

    it('withdraws a claim whose place its person got meanwhile', async () => {
      const id = await claimed(desk, MALIKA, DE_OFFICER);
      await held({});
      expect(await desk.confirm(OWNER, id)).toEqual({ outcome: 'held' });

      expect(await desk.withdraw(id)).toEqual({ outcome: 'withdrawn' });
      expect(await store.find(id)).toEqual(openClaim(id, { state: 'ended', endedBy: MALIKA, endedAt: NOW, endedWhy: 'replaced' }));
      expect(await desk.withdraw(id)).toEqual({ outcome: 'gone' });
    });

    it('leaves a claim open on withdraw while its person holds only a lower place', async () => {
      const id = await claimed(desk, MALIKA, DE_OFFICER);
      await held({ rank: 'member' });

      expect(await desk.withdraw(id)).toEqual({ outcome: 'open' });
      expect(await store.find(id)).toEqual(openClaim(id));
    });
  });
}
