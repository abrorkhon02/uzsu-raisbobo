import { createHash, randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { WorkspaceLinearClient } from '../../src/linear/workspaces';
import { LinearError } from '../../src/linear/types';
import { createLogger } from '../../src/logger';
import { linkClaim, type LinkDeps } from '../../src/positions/link';
import { People } from '../../src/people';
import { PositionDesk, type PositionFacts } from '../../src/positions/desk';
import { InviteDesk, type InviteWish } from '../../src/positions/inviteDesk';
import type { InviteForm, InviteWrites } from '../../src/positions/invites';
import type { FileRanks } from '../../src/positions/rules';
import { PositionService } from '../../src/positions/service';
import type { PositionCountry, TitledPlace } from '../../src/positions/types';
import type { RegisterPerson, Store } from '../../src/store/types';
import { FakeLinear } from './fakeLinear';
import { EXEC_IT, given, LEADER_DE, LEADER_UK, MALIKA, OWNER, place } from './positionStoreSpec';

export const UMID = 6_000_000_011;
export const STRANGER = 6_000_000_012;
const START = Date.parse('2026-12-28T10:00:00.000Z');
const SECOND = 1000;
const DAY = 24 * 60 * 60 * SECOND;
const HOUR = 60 * 60 * SECOND;
export const EMAIL = 'umid@example.org';
export const DE_OFFICER = place('DE', 'officer', 'it');
export const FORM: InviteForm = { fullName: 'Umid Example', email: EMAIL, position: 'IT officer, Germany', username: 'umid' };
export const wish = (over: Partial<InviteWish> = {}): InviteWish => ({ firstName: 'Umid', place: DE_OFFICER, email: null, ...over });

const files = new Map<number, FileRanks>([
  [OWNER, { owner: true, exec: true, leads: [], holds: [] }],
  [LEADER_DE, { owner: false, exec: true, leads: ['DE'], holds: [] }],
  [LEADER_UK, { owner: false, exec: true, leads: ['UK'], holds: [] }],
]);
const byFiles = (userId: number): FileRanks => files.get(userId) ?? { owner: false, exec: false, leads: [], holds: [] };

/** The real desks and the real position service on one store. Telegram and Linear are the only stand-ins. */
export class InviteWorld {
  time = START;
  /** How far the clock runs on with every reading. */
  step = 0;
  /** The exec groups somebody is in now; both for everybody not named. */
  readonly groups = new Map<number, PositionCountry[]>();
  readonly linear = { DE_IT: linearOf('DE_IT', EMAIL), UK_OPS: linearOf('UK_OPS', 'umid.uk@example.org') };
  linearDown = false;
  readonly logs: string[] = [];
  readonly desk: PositionDesk;
  readonly invites: InviteDesk;
  readonly service: PositionService;
  readonly linkNow: (claimId: string) => ReturnType<typeof linkClaim>;

  constructor(readonly store: Store) {
    const clock = () => {
      const now = new Date(this.time);
      this.time += this.step;
      return now;
    };
    const facts: PositionFacts = { byFiles, execNow: (userId) => Promise.resolve(this.groups.get(userId) ?? ['DE', 'UK']) };
    const logger = createLogger('trace', { write: (line: string) => void this.logs.push(line) });
    this.desk = new PositionDesk(store.positions, facts, clock);
    this.invites = new InviteDesk({ positions: store.positions, store, desk: this.desk, facts, clock, logger });
    const workspaces = new WorkspaceLinearClient(Object.entries(this.linear).map(([label, client]) => ({ label, client })));
    const linear: LinkDeps['linear'] = {
      accountByEmail: (email, label) => (this.linearDown ? Promise.reject(new LinearError('down', 'UNAVAILABLE')) : workspaces.accountByEmail(email, label)),
      workspaceLabels: () => workspaces.workspaceLabels(),
      workspacePeople: (label) => workspaces.workspacePeople(label),
    };
    this.linkNow = (claimId) => linkClaim({ linear, people: new People([]), access: { owner: OWNER }, store, clock, logger }, claimId);
    this.service = new PositionService({
      store,
      linear,
      people: new People([]),
      api: { sendMessage: () => Promise.resolve({ message_id: 1 }), editMessageText: () => Promise.resolve(true) } as never,
      access: { freshTier: () => Promise.resolve({ kind: 'none' }), probeMember: () => Promise.resolve('denied') } as never,
      register: { owner: OWNER, exec: [OWNER], groups: [] } as unknown as AccessRegister,
      desk: this.desk,
      groups: { standing: () => Promise.resolve('closed') },
      byFiles,
      nameOf: () => Promise.resolve('Lena Example'),
      button: () => null,
      formUrl: null,
      background: () => undefined,
      clock,
      logger,
    });
  }

  async made(userId = LEADER_DE, over: Partial<InviteWish> = {}): Promise<{ id: string; code: string }> {
    const made = await this.invites.make(userId, wish(over));
    if (made.outcome !== 'made') throw new Error(`not made: ${made.outcome}`);
    return { id: made.invite.id, code: made.code };
  }

  /** An invite of the leader of Germany that Umid took unchanged. */
  async joined(over: Partial<InviteWish> = {}, form: Partial<InviteForm> = {}): Promise<{ id: string; code: string; positionId: string }> {
    const invite = await this.made(LEADER_DE, over);
    const taken = await this.invites.take(UMID, invite.code, { ...FORM, ...form }, over.place ?? DE_OFFICER);
    if (taken.outcome !== 'joined') throw new Error(`not joined: ${taken.outcome}`);
    return { ...invite, positionId: taken.position.id };
  }

  async standing(userId: number): Promise<string[]> {
    return (await this.store.positions.of(userId)).map(({ country, team, rank, state, endedWhy }) => [country, team, rank, state, endedWhy].filter((part) => part !== null).join(' ')).sort();
  }

  register(): Promise<RegisterPerson[]> {
    return this.store.findRegisterPeople({ limit: 10 });
  }
}

function linearOf(label: string, email: string): FakeLinear {
  const linear = new FakeLinear({ teams: [], users: [{ id: 'rais', name: 'Rais', email: 'rais@example.org' }, { id: `u-${label}`, name: 'Umid Example', email }], members: {}, inactive: [] });
  linear.viewerId = 'rais';
  return linear;
}

/** The rules of invites, with the desk and the rights as they are; the same for both stores. */
export function describeInvites(openStore: () => Promise<Store>): void {
  let world: InviteWorld;
  let store: Store;
  beforeEach(async () => {
    store = await openStore();
    world = new InviteWorld(store);
  });

  describe('making an invite', () => {
    it('stores the hash of its code and nowhere the code, with name, place, address and seven days', async () => {
      const { id, code } = await world.made(LEADER_DE, { firstName: ' Umid ', place: { ...DE_OFFICER, title: 'Developer' }, email: ' Umid@Example.org ' });

      const row = await store.positionInvites.find(id);
      expect(row).toEqual({
        id,
        codeHash: createHash('sha256').update(code).digest('hex'),
        inviter: LEADER_DE,
        firstName: 'Umid',
        country: 'DE',
        team: 'it',
        rank: 'officer',
        title: 'Developer',
        email: EMAIL,
        createdAt: new Date('2026-12-28T10:00:00.000Z'),
        endsAt: new Date('2027-01-04T10:00:00.000Z'),
        state: 'open',
        takenBy: null,
        takenAt: null,
        claimId: null,
        disownedAt: null,
        linkMade: false,
        group: null,
      });
      expect(JSON.stringify(row)).not.toContain(code);
    });

    it('makes another code every time, of 256 bits in the letters a start parameter may have', async () => {
      const [a, b] = [await world.made(), await world.made()];

      expect(a.code).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(b.code).not.toBe(a.code);
    });

    it('writes no code and no address into the log', async () => {
      const { code } = await world.joined({ email: EMAIL });
      await world.service.tick();

      expect(world.logs.join('')).toContain('position_link');
      expect(world.logs.join('')).not.toContain(code);
      expect(world.logs.join('')).not.toContain(EMAIL);
    });

    it.each<[string, number, TitledPlace, string]>([
      ['the leadership of a branch an executive in it', LEADER_DE, place('DE', 'executive'), 'made'],
      ['the leadership of a branch nobody of its own rank', LEADER_DE, place('DE', 'leadership', null), 'refused'],
      ['the leadership of a branch nobody elsewhere', LEADER_DE, place('UK', 'member'), 'refused'],
      ['an executive an officer of the own team', EXEC_IT, DE_OFFICER, 'made'],
      ['an executive nobody of the own rank', EXEC_IT, place('DE', 'executive'), 'refused'],
      ['an executive nobody of another team', EXEC_IT, place('DE', 'member', 'operations'), 'refused'],
      ['somebody without a place nobody', MALIKA, place('DE', 'member'), 'refused'],
      ['the owner the Global chairperson', OWNER, place('Global', 'leadership', null), 'made'],
    ])('lets %s', async (_who, inviter, offered, outcome) => {
      await given(world.desk, EXEC_IT, place('DE', 'executive'));

      expect(await world.invites.make(inviter, wish({ place: offered }))).toMatchObject({ outcome });
      expect(await world.invites.list(OWNER)).toHaveLength(outcome === 'made' ? 1 : 0);
    });

    it('refuses somebody who is in no exec group at this moment', async () => {
      world.groups.set(LEADER_DE, []);

      expect(await world.invites.make(LEADER_DE, wish())).toEqual({ outcome: 'refused' });
      expect(await world.invites.places(LEADER_DE)).toEqual([]);
    });

    it('offers an executive the places below them in the own team', async () => {
      await given(world.desk, EXEC_IT, place('DE', 'executive'));

      expect(await world.invites.places(EXEC_IT)).toEqual([
        { country: 'DE', team: 'it', rank: 'officer' },
        { country: 'DE', team: 'it', rank: 'member' },
      ]);
    });

    it.each<[string, Partial<InviteWish>, string]>([
      ['an empty name', { firstName: '  ' }, 'name'],
      ['a name of 65 letters', { firstName: 'a'.repeat(65) }, 'name'],
      ['an address as the name', { firstName: EMAIL }, 'name'],
      ['no real address', { email: 'umid' }, 'email'],
      ['an officer without a team', { place: place('DE', 'officer', null) }, 'place'],
    ])('takes %s for none', async (_what, over, outcome) => {
      expect(await world.invites.make(LEADER_DE, wish(over))).toEqual({ outcome });
    });

    it('keeps twenty open invites a person at most, and counts neither those of others nor the ones that are over', async () => {
      const made: string[] = [];
      for (let n = 0; n < 20; n += 1) made.push((await world.made()).id);

      expect(await world.invites.make(LEADER_DE, wish())).toEqual({ outcome: 'full' });
      expect(await world.invites.make(OWNER, wish())).toMatchObject({ outcome: 'made' });
      await world.invites.withdraw(LEADER_DE, made[0]!);
      expect(await world.invites.make(LEADER_DE, wish())).toMatchObject({ outcome: 'made' });
      expect(await world.invites.make(LEADER_DE, wish())).toEqual({ outcome: 'full' });
      world.time += 7 * DAY;
      expect(await world.invites.make(LEADER_DE, wish())).toMatchObject({ outcome: 'made' });
    });
  });

  describe('an open invite', () => {
    it('gets a new code and seven new days when it is shared again, and the old code ends', async () => {
      const old = await world.made(LEADER_DE, { email: EMAIL });
      world.time += DAY;

      const shared = await world.invites.share(LEADER_DE, old.id);
      if (shared.outcome !== 'made') throw new Error(shared.outcome);
      expect(shared.invite).toMatchObject({ firstName: 'Umid', email: EMAIL, place: DE_OFFICER, endsAt: new Date('2027-01-05T10:00:00.000Z') });
      expect(await world.invites.open(UMID, old.code)).toEqual({ outcome: 'bad', inviter: LEADER_DE });
      expect(await world.invites.open(UMID, shared.code)).toMatchObject({ outcome: 'good', firstName: 'Umid' });
      expect(await store.positionInvites.find(old.id)).toMatchObject({ state: 'replaced', firstName: null, email: null });
      expect(await world.invites.list(LEADER_DE)).toHaveLength(1);
    });

    it('is not shared again once its inviter may not give the place any more', async () => {
      const { id } = await world.made();
      world.groups.set(LEADER_DE, []);

      expect(await world.invites.share(LEADER_DE, id)).toEqual({ outcome: 'refused' });
      // The owner shares in the name of the inviter, so their right is the one that counts.
      expect(await world.invites.share(OWNER, id)).toEqual({ outcome: 'refused' });
      expect(await store.positionInvites.find(id)).toMatchObject({ state: 'open' });
    });

    it('is not shared again once its seven days are over', async () => {
      const { id } = await world.made();
      world.time += 7 * DAY;

      expect(await world.invites.share(LEADER_DE, id)).toEqual({ outcome: 'gone' });
      expect(await store.positionInvites.open(new Date(world.time))).toEqual([]);
    });

    it('is given to one taker, ended once and disowned once by the store itself', async () => {
      const [first, second] = [await world.made(), await world.made()];
      const claims = [await given(world.desk, STRANGER, place('UK', 'member')), await given(world.desk, MALIKA, place('UK', 'member'))];
      const write = <T>(work: (invites: InviteWrites) => Promise<T>): Promise<T> => store.positions.locked([LEADER_DE], ({ invites }) => work(invites));
      const taking = (id: string, claimId: string, takenAt = new Date(world.time)) => write((invites) => invites.take(id, { takenBy: UMID, takenAt, claimId }));

      // Not at the very end of its time.
      expect(await taking(first.id, claims[0]!, new Date(START + 7 * DAY))).toBe(false);
      const disown = (now: number, takenAfter = START - 1) => write((invites) => invites.disown(first.id, new Date(now), new Date(takenAfter)));
      expect(await disown(world.time)).toBe(false);
      expect(await taking(first.id, claims[0]!)).toBe(true);
      expect(await taking(first.id, claims[1]!)).toBe(false);
      expect(await write((invites) => invites.end(first.id, 'withdrawn'))).toBe(false);
      expect(await disown(world.time, START)).toBe(false);
      expect(await store.positionInvites.disowned(UMID)).toEqual([]);
      expect(await disown(world.time)).toBe(true);
      expect([await store.positionInvites.disowned(UMID), await store.positionInvites.disowned(STRANGER)]).toMatchObject([[{ id: first.id }], []]);
      expect(await disown(world.time + SECOND)).toBe(false);
      expect(await write((invites) => invites.end(second.id, 'withdrawn'))).toBe(true);
      expect(await write((invites) => invites.end(second.id, 'replaced'))).toBe(false);
      expect(await taking(second.id, claims[1]!)).toBe(false);
      expect(await store.positionInvites.find(first.id)).toMatchObject({ claimId: claims[0], disownedAt: new Date(START) });
    });

    it('is found by the claim it became, and no other claim finds it', async () => {
      // An open invite beside it, which has no claim at all.
      await world.made();
      const { id, positionId } = await world.joined();
      const other = await given(world.desk, STRANGER, place('UK', 'member'));

      expect(await store.positionInvites.byClaim(positionId)).toMatchObject({ id, takenBy: UMID });
      expect(await store.positionInvites.byClaim(other)).toBeNull();
    });

    it('keeps the link into a group from the taking until it is emptied, and none before', async () => {
      const [open, taken] = [await world.made(), await world.joined()];
      const group = { chatId: -1001000000401, url: 'https://t.me/+one', until: new Date(START + DAY) };
      const held = async () => (await store.positionInvites.grouped()).map((invite) => [invite.id, invite.group]);

      await store.positionInvites.holdGroup(open.id, group);
      expect([await held(), (await store.positionInvites.find(open.id))?.group]).toEqual([[], null]);
      await store.positionInvites.holdGroup(taken.id, group);
      expect([await held(), (await store.positionInvites.find(taken.id))?.group]).toEqual([[[taken.id, group]], group]);
      await store.positionInvites.holdGroup(taken.id, null);
      expect([await held(), (await store.positionInvites.find(taken.id))?.group]).toEqual([[], null]);
    });

    it('waits to be settled from the very time of its taking until it is emptied', async () => {
      await world.made();
      const { id } = await world.joined();
      const ids = async (takenBefore: number): Promise<string[]> => (await store.positionInvites.settling(new Date(takenBefore))).map((invite) => invite.id);

      expect(await ids(START - 1)).toEqual([]);
      expect(await ids(START)).toEqual([id]);
      world.time += 7 * DAY;
      await world.invites.tidy();
      expect(await ids(world.time)).toEqual([]);
    });

    it('ends when it is withdrawn, and loses name and address', async () => {
      const { id, code } = await world.made(LEADER_DE, { email: EMAIL });

      expect(await world.invites.withdraw(LEADER_DE, id)).toEqual({ outcome: 'withdrawn' });
      expect(await world.invites.withdraw(LEADER_DE, id)).toEqual({ outcome: 'gone' });
      expect(await store.positionInvites.find(id)).toMatchObject({ state: 'withdrawn', firstName: null, email: null });
      expect(await world.invites.take(UMID, code, FORM, DE_OFFICER)).toEqual({ outcome: 'bad', inviter: LEADER_DE });
    });

    it('is seen, shared and withdrawn by its inviter and the owner, and is not there for anybody else', async () => {
      const { id } = await world.made();

      expect(await world.invites.list(LEADER_UK)).toEqual([]);
      expect(await world.invites.share(LEADER_UK, id)).toEqual({ outcome: 'gone' });
      expect(await world.invites.withdraw(LEADER_UK, id)).toEqual({ outcome: 'gone' });
      expect((await world.invites.list(LEADER_DE)).map((invite) => invite.id)).toEqual([id]);
      const shared = await world.invites.share(OWNER, id);
      expect(shared).toMatchObject({ outcome: 'made', invite: { inviter: LEADER_DE } });
      const [listed] = await world.invites.list(OWNER);
      expect(await world.invites.withdraw(OWNER, listed!.id)).toEqual({ outcome: 'withdrawn' });
    });

    it('loses name and address when its seven days are over', async () => {
      const { id } = await world.made(LEADER_DE, { email: EMAIL });

      world.time += 7 * DAY - 1;
      await world.invites.tidy();
      expect(await store.positionInvites.find(id)).toMatchObject({ firstName: 'Umid', email: EMAIL });
      world.time += 1;
      await world.invites.tidy();
      expect(await store.positionInvites.find(id)).toMatchObject({ firstName: null, email: null });
    });
  });

  describe('opening a link', () => {
    it('says first name, place and inviter, as often as it is opened, and reserves nothing', async () => {
      const { id, code } = await world.made();
      const good = { outcome: 'good', inviteId: id, inviter: LEADER_DE, firstName: 'Umid', place: DE_OFFICER };

      expect(await world.invites.open(STRANGER, code)).toEqual(good);
      expect(await world.invites.open(UMID, code)).toEqual(good);
      expect(await world.invites.take(UMID, code, FORM, DE_OFFICER)).toMatchObject({ outcome: 'joined' });
    });

    it('works for seven days to the millisecond', async () => {
      const { code } = await world.made();

      world.time += 7 * DAY - 1;
      expect(await world.invites.open(UMID, code)).toMatchObject({ outcome: 'good' });
      world.time += 1;
      expect(await world.invites.open(UMID, code)).toEqual({ outcome: 'bad', inviter: LEADER_DE });
      expect(await world.invites.take(UMID, code, FORM, DE_OFFICER)).toEqual({ outcome: 'bad', inviter: LEADER_DE });
      expect(await store.positions.of(UMID)).toEqual([]);
    });

    it('takes in the very last millisecond while the clock runs on', async () => {
      const { code } = await world.made();
      world.time += 7 * DAY - 1;
      world.step = 1;

      expect(await world.invites.take(UMID, code, FORM, DE_OFFICER)).toMatchObject({ outcome: 'joined' });
    });

    it('answers a code nobody made, one of another shape and one somebody else took alike', async () => {
      const { code } = await world.joined();

      expect(await world.invites.open(STRANGER, 'A'.repeat(43))).toEqual({ outcome: 'bad', inviter: null });
      expect(await world.invites.open(STRANGER, `${code}A`)).toEqual({ outcome: 'bad', inviter: null });
      expect(await world.invites.open(STRANGER, code)).toEqual({ outcome: 'bad', inviter: LEADER_DE });
      expect(await world.invites.take(STRANGER, code, FORM, DE_OFFICER)).toEqual({ outcome: 'bad', inviter: LEADER_DE });
      expect(await store.positions.of(STRANGER)).toEqual([]);
    });

    it('gives its inviter the bad answer and stays open for the person', async () => {
      const { code } = await world.made();

      expect(await world.invites.open(LEADER_DE, code)).toEqual({ outcome: 'bad', inviter: LEADER_DE });
      expect(await world.invites.take(LEADER_DE, code, FORM, DE_OFFICER)).toEqual({ outcome: 'bad', inviter: LEADER_DE });
      expect(await world.invites.open(UMID, code)).toMatchObject({ outcome: 'good' });
    });
  });

  describe('taking an invite', () => {
    it('confirms the position in the name of the inviter and stores the form with it', async () => {
      const { id, code } = await world.made();
      world.time += DAY;

      expect(await world.invites.take(UMID, code, FORM, DE_OFFICER)).toMatchObject({ outcome: 'joined', inviteId: id, inviter: LEADER_DE });
      const at = new Date('2026-12-29T10:00:00.000Z');
      const [position] = await store.positions.of(UMID);
      expect(position).toMatchObject({ ...DE_OFFICER, state: 'confirmed', claimedBy: UMID, decidedBy: LEADER_DE, decidedAt: at, since: '2026-12-29' });
      expect(await store.positionInvites.find(id)).toMatchObject({ state: 'taken', takenBy: UMID, takenAt: at, claimId: position!.id });
      expect(await store.getMemberDetails(UMID)).toMatchObject({ fullName: 'Umid Example', email: EMAIL });
    });

    it('does nothing twice for the person who took it', async () => {
      const { id, code } = await world.joined();

      expect(await world.invites.take(UMID, code, FORM, DE_OFFICER)).toMatchObject({ outcome: 'yours', inviteId: id });
      expect(await world.invites.open(UMID, code)).toMatchObject({ outcome: 'yours', position: { state: 'confirmed' } });
      expect(await world.standing(UMID)).toEqual(['DE it officer confirmed']);
    });

    it.each<[string, TitledPlace, string]>([
      ['another rank', place('DE', 'executive'), 'DE it executive claimed'],
      ['another country', place('UK', 'officer'), 'UK it officer claimed'],
      ['other words for it', { ...DE_OFFICER, title: 'Head of everything' }, 'DE it officer claimed'],
    ])('makes %s an ordinary claim that nobody has confirmed', async (_what, changed, claim) => {
      const { code } = await world.made(LEADER_DE, { email: EMAIL });

      const taken = await world.invites.take(UMID, code, FORM, changed);
      expect(taken).toMatchObject({ outcome: 'claimed', inviter: LEADER_DE, position: { decidedBy: null } });
      expect(await world.standing(UMID)).toEqual([claim]);
      // Beside it is what every claim has, so its card goes to whoever is above.
      const [position] = await store.positions.of(UMID);
      expect(await store.positionRequests.find(position!.id)).toMatchObject({ email: EMAIL, username: 'umid', link: null, linkUntil: null });
    });

    it('is an ordinary claim when the inviter lost their own place meanwhile', async () => {
      const executive = await given(world.desk, EXEC_IT, place('DE', 'executive'));
      const { code } = await world.made(EXEC_IT);
      expect(await world.desk.end(LEADER_DE, executive)).toEqual({ outcome: 'ended' });

      expect(await world.invites.take(UMID, code, FORM, DE_OFFICER)).toMatchObject({ outcome: 'claimed' });
      expect(await world.standing(UMID)).toEqual(['DE it officer claimed']);
    });

    it('is an ordinary claim when the inviter is in no exec group at that moment', async () => {
      const { code } = await world.made();
      world.groups.set(LEADER_DE, []);

      expect(await world.invites.take(UMID, code, FORM, DE_OFFICER)).toMatchObject({ outcome: 'claimed' });
      expect(await world.standing(UMID)).toEqual(['DE it officer claimed']);
    });

    it.each<[string, TitledPlace]>([
      ['the place', DE_OFFICER],
      ['a higher one in the team', place('DE', 'executive')],
      ['the leadership above it', place('DE', 'leadership', null)],
    ])('leaves somebody who has %s as they are, and the invite open for its person', async (_what, held) => {
      await given(world.desk, MALIKA, held);
      const before = await store.positions.of(MALIKA);
      const { code } = await world.made();

      expect(await world.invites.take(MALIKA, code, FORM, DE_OFFICER)).toEqual({ outcome: 'held' });
      expect(await store.positions.of(MALIKA)).toEqual(before);
      expect(await store.getMemberDetails(MALIKA)).toBeNull();
      expect(await world.invites.take(UMID, code, FORM, DE_OFFICER)).toMatchObject({ outcome: 'joined' });
    });

    it('leaves somebody who changes the place to one they have, and the invite open', async () => {
      await given(world.desk, MALIKA, place('UK', 'officer'));
      const { code } = await world.made();

      expect(await world.invites.take(MALIKA, code, FORM, place('UK', 'member'))).toEqual({ outcome: 'held' });
      expect(await world.standing(MALIKA)).toEqual(['UK it officer confirmed']);
      expect(await world.invites.take(UMID, code, FORM, DE_OFFICER)).toMatchObject({ outcome: 'joined' });
    });

    it('is not used up by the owner or by a leader the files name', async () => {
      const { code } = await world.made(LEADER_DE);
      const second = await world.made(OWNER);

      expect(await world.invites.take(OWNER, code, FORM, DE_OFFICER)).toEqual({ outcome: 'held' });
      expect(await world.invites.take(LEADER_DE, second.code, FORM, DE_OFFICER)).toEqual({ outcome: 'held' });
      expect(await world.invites.list(OWNER)).toHaveLength(2);
    });

    it('ends the open claim of the person, and a lower position in the team', async () => {
      await given(world.desk, UMID, place('DE', 'member'));
      await world.desk.claim(UMID, place('UK', 'member'));
      const { code } = await world.made();

      expect(await world.invites.take(UMID, code, FORM, DE_OFFICER)).toMatchObject({ outcome: 'joined' });
      expect(await world.standing(UMID)).toEqual(['DE it member ended promoted', 'DE it officer confirmed', 'UK it member ended replaced']);
    });

    it('is a claim for a removed person whom the inviter could not confirm, and a confirmation for one they could', async () => {
      await given(world.desk, EXEC_IT, place('DE', 'executive'));
      for (const userId of [UMID, STRANGER]) await world.desk.end(LEADER_DE, await given(world.desk, userId, DE_OFFICER));
      // Still an executive elsewhere, so not below the inviter.
      await given(world.desk, UMID, place('UK', 'executive'));
      const [first, second] = [await world.made(EXEC_IT), await world.made(EXEC_IT)];

      expect(await world.invites.take(UMID, first.code, FORM, DE_OFFICER)).toMatchObject({ outcome: 'claimed' });
      expect(await world.invites.take(STRANGER, second.code, { ...FORM, email: 'other@example.org' }, DE_OFFICER)).toMatchObject({ outcome: 'joined' });
    });

    it('works for somebody with three claims this week and a "Not right" for this very place', async () => {
      for (const claim of [place('UK', 'member'), place('UK', 'officer')]) await world.desk.ask(UMID, claim);
      const asked = await world.desk.ask(UMID, DE_OFFICER);
      if (asked.outcome !== 'claimed') throw new Error(asked.outcome);
      await world.desk.decline(LEADER_DE, asked.position.id);
      expect(await world.desk.ask(UMID, DE_OFFICER)).toMatchObject({ outcome: 'declined' });
      expect(await world.desk.ask(UMID, place('DE', 'member'))).toEqual({ outcome: 'often' });
      const { code } = await world.made();

      expect(await world.invites.take(UMID, code, FORM, DE_OFFICER)).toMatchObject({ outcome: 'joined' });
    });
  });

  describe('Linear after an invite', () => {
    const request = async (positionId: string) => store.positionRequests.find(positionId);

    it('is linked by the next tick for the very address the inviter typed, and the address goes', async () => {
      const { positionId } = await world.joined({ email: 'Umid@example.org' });
      await world.service.tick();

      expect(await world.register()).toMatchObject([{ telegramId: UMID, email: EMAIL, linearId: 'DE_IT:u-DE_IT' }]);
      expect(await request(positionId)).toMatchObject({ link: 'linked', email: null });
    });

    it.each<[string, string | null]>([
      ['another address', 'umid.other@example.org'],
      ['no address', null],
    ])('waits for the inviter who typed %s, whatever the tick does, and is linked once they say so', async (_what, email) => {
      const { id, positionId } = await world.joined({ email });
      for (const wait of [0, DAY, 5 * DAY]) {
        world.time += wait;
        await world.service.tick();
      }
      expect(await world.register()).toEqual([]);
      expect(await request(positionId)).toMatchObject({ link: 'waiting', email: EMAIL });

      expect(await world.invites.linkLinear(LEADER_DE, id)).toEqual({ outcome: 'started' });
      expect(await world.invites.linkLinear(LEADER_DE, id)).toEqual({ outcome: 'gone' });
      await world.service.tick();
      expect(await world.register()).toMatchObject([{ telegramId: UMID, linearId: 'DE_IT:u-DE_IT' }]);
      expect(await request(positionId)).toMatchObject({ link: 'linked', email: null });
    });

    it('is not linked by the link itself while it waits', async () => {
      const { positionId } = await world.joined();

      expect(await world.linkNow(positionId)).toBe('waiting');
      expect(await world.register()).toEqual([]);
    });

    it('is started by the store only while it waits and its seven days are not over', async () => {
      const { positionId } = await world.joined();
      const start = (at: number) => store.positions.locked([LEADER_DE], ({ invites }) => invites.startLink(positionId, new Date(at)));

      expect(await start(START + 7 * DAY)).toBe(false);
      expect(await start(START + 7 * DAY - 1)).toBe(true);
      expect(await start(START + 7 * DAY - 1)).toBe(false);
    });

    it('passes the checks of every link: no account of another country by the word of a branch', async () => {
      const { id, positionId } = await world.joined({}, { email: 'umid.uk@example.org' });
      await world.invites.linkLinear(LEADER_DE, id);
      await world.service.tick();

      expect(await request(positionId)).toMatchObject({ link: 'country', email: null });
      expect(await world.register()).toEqual([]);
    });

    it('is started by the inviter alone, and only while they may give the place', async () => {
      const { id, positionId } = await world.joined();

      expect(await world.invites.linkLinear(LEADER_UK, id)).toEqual({ outcome: 'gone' });
      expect(await world.invites.linkLinear(OWNER, id)).toEqual({ outcome: 'gone' });
      world.groups.set(LEADER_DE, []);
      expect(await world.invites.linkLinear(LEADER_DE, id)).toEqual({ outcome: 'refused' });
      expect(await request(positionId)).toMatchObject({ link: 'waiting' });
    });

    it('is off after seven days without a word, and the address goes', async () => {
      const { id, positionId } = await world.joined();

      world.time += 7 * DAY - 1;
      await world.service.tick();
      expect(await request(positionId)).toMatchObject({ link: 'waiting', email: EMAIL });
      world.time += 1;
      expect(await world.invites.linkLinear(LEADER_DE, id)).toEqual({ outcome: 'gone' });
      await world.service.tick();
      expect(await request(positionId)).toMatchObject({ link: 'skipped', email: null });
      expect(await world.register()).toEqual([]);
    });

    it.each<[string, string, string]>([
      ['nobody has the address', 'none', 'nobody@example.org'],
      ['Linear does not answer', 'failed', EMAIL],
    ])('keeps the address no longer than seven days where %s', async (_why, link, email) => {
      world.linearDown = link === 'failed';
      const { positionId } = await world.joined({ email }, { email });
      // A tick is never on the minute of the taking.
      world.time += 60 * SECOND;

      for (let hour = 0; hour < 7 * 24; hour += 1) {
        await world.service.tick();
        world.time += DAY / 24;
      }
      world.time = START + 7 * DAY - 1;
      await world.service.tick();
      // The last try is planned for the very end, never after it.
      expect(await request(positionId)).toMatchObject({ email, linkNext: new Date(START + 7 * DAY) });
      world.time += 1;
      await world.service.tick();
      expect(await request(positionId)).toMatchObject({ link, email: null });
    });
  });

  describe('"Not them"', () => {
    /** An edit of the entry by a confirmed card. */
    async function edit(personId: string, team: string, now: Date): Promise<void> {
      const actionId = randomUUID();
      await store.createPending({ id: actionId, telegramUserId: OWNER, chatId: OWNER, kind: 'update_person', payload: {}, createdAt: now, expiresAt: new Date(now.getTime() + DAY) });
      await store.claimPending(actionId, now);
      expect(await store.applyRegisterChange({ actionId, personId, before: {}, after: { team }, updatedBy: OWNER, now })).toBe('done');
    }

    it('ends the position and what waits for Linear, once, for the inviter alone', async () => {
      const { id, code, positionId } = await world.joined();
      await world.service.tick();
      const drawn = async () => (await store.positionRequests.notices(positionId)).map((notice) => [notice.recipient, notice.drawn]);

      expect(await world.invites.notThem(LEADER_UK, id)).toEqual({ outcome: 'gone' });
      expect(await world.standing(UMID)).toEqual(['DE it officer confirmed']);
      expect(await drawn()).toEqual([[LEADER_DE, 0], [UMID, 0]].sort(([a], [b]) => a! - b!));
      expect(await world.invites.notThem(LEADER_DE, id)).toEqual({ outcome: 'ended', link: 'none' });
      // Due by the very write that ends it, so that a stop right after it leaves no address and no buttons.
      expect(await drawn()).toEqual([[LEADER_DE, null], [UMID, 0]].sort(([a], [b]) => a! - b!));
      expect(await store.positions.of(UMID)).toMatchObject([{ state: 'ended', endedBy: LEADER_DE, endedWhy: 'removed' }]);
      expect(await world.invites.notThem(LEADER_DE, id)).toEqual({ outcome: 'gone' });
      expect(await world.invites.linkLinear(LEADER_DE, id)).toEqual({ outcome: 'gone' });
      expect(await world.invites.open(UMID, code)).toEqual({ outcome: 'bad', inviter: LEADER_DE });
      await world.service.tick();
      expect(await store.positionRequests.find(positionId)).toMatchObject({ link: 'skipped', email: null });
    });

    it('needs the right at that moment', async () => {
      const { id } = await world.joined();
      world.groups.set(LEADER_DE, []);

      expect(await world.invites.notThem(LEADER_DE, id)).toEqual({ outcome: 'refused' });
      expect(await world.standing(UMID)).toEqual(['DE it officer confirmed']);
    });

    it('needs the place the inviter gave it from, as the link to Linear does', async () => {
      const executive = await given(world.desk, EXEC_IT, place('DE', 'executive'));
      const { id, code } = await world.made(EXEC_IT);
      expect(await world.invites.take(UMID, code, FORM, DE_OFFICER)).toMatchObject({ outcome: 'joined' });
      expect(await world.desk.end(LEADER_DE, executive)).toEqual({ outcome: 'ended' });

      expect(await world.invites.linkLinear(EXEC_IT, id)).toEqual({ outcome: 'refused' });
      expect(await world.invites.notThem(EXEC_IT, id)).toEqual({ outcome: 'refused' });
      expect(await world.standing(UMID)).toEqual(['DE it officer confirmed']);
    });

    it('is possible for seven days after the taking', async () => {
      const [first, second] = [await world.joined(), await world.made()];
      await world.invites.take(STRANGER, second.code, { ...FORM, email: 'other@example.org' }, DE_OFFICER);

      world.time += 7 * DAY - 1;
      expect(await world.invites.notThem(LEADER_DE, first.id)).toMatchObject({ outcome: 'ended' });
      world.time += 1;
      expect(await world.invites.notThem(LEADER_DE, second.id)).toEqual({ outcome: 'gone' });
      expect(await world.standing(STRANGER)).toEqual(['DE it officer confirmed']);
    });

    it('comes too late where the seven days end while the rights are asked, and changes nothing', async () => {
      const { id } = await world.joined();
      world.time += 7 * DAY - 1;
      vi.spyOn(world.groups, 'get').mockImplementation(() => {
        world.time += 1;
        return ['DE'];
      });

      expect(await world.invites.notThem(LEADER_DE, id)).toEqual({ outcome: 'gone' });
      expect(await world.standing(UMID)).toEqual(['DE it officer confirmed']);
      expect(await store.positionInvites.find(id)).toMatchObject({ disownedAt: null });
    });

    it('starts no link either where the seven days end while the rights are asked', async () => {
      const { id, positionId } = await world.joined();
      world.time += 7 * DAY - 1;
      vi.spyOn(world.groups, 'get').mockImplementation(() => {
        world.time += 1;
        return ['DE'];
      });

      expect(await world.invites.linkLinear(LEADER_DE, id)).toEqual({ outcome: 'gone' });
      expect(await store.positionRequests.find(positionId)).toMatchObject({ link: 'waiting' });
    });

    it('deletes the form of the taking, so that the right account is linked with the address', async () => {
      const wrong = await world.joined({ email: EMAIL });
      await world.service.tick();
      expect(await world.invites.notThem(LEADER_DE, wrong.id)).toEqual({ outcome: 'ended', link: 'undone' });
      expect(await store.getMemberDetails(UMID)).toBeNull();

      const { code } = await world.made(LEADER_DE, { email: EMAIL });
      expect(await world.invites.take(STRANGER, code, FORM, DE_OFFICER)).toMatchObject({ outcome: 'joined' });
      await world.service.tick();
      expect(await world.register()).toMatchObject([{ telegramId: STRANGER, email: EMAIL }]);
    });

    const EARLIER = { telegramId: UMID, fullName: 'Umid Early', email: 'umid.early@example.org', position: 'Volunteer' };
    const formNow = async () => {
      const form = await store.getMemberDetails(UMID);
      return form === null ? null : [form.fullName, form.email, form.position, form.createdAt.getTime() - START, form.updatedAt.getTime() - START];
    };

    it('gives back the form its person had before the taking, as it was', async () => {
      await store.saveMemberDetails({ ...EARLIER, now: new Date(START - DAY) });
      const { id } = await world.joined();
      expect(await formNow()).toEqual(['Umid Example', EMAIL, 'IT officer, Germany', -DAY, 0]);
      const kept = JSON.stringify(await store.positionInvites.find(id));

      expect(await world.invites.notThem(LEADER_DE, id)).toMatchObject({ outcome: 'ended' });
      expect(await formNow()).toEqual(['Umid Early', 'umid.early@example.org', 'Volunteer', -DAY, -DAY]);
      expect(`${kept} ${world.logs.join('')}`).not.toContain('umid.early');
    });

    it.each<[string, boolean, ('first' | 'second')[], string | null]>([
      ['the earlier taking and then the later one', true, ['first', 'second'], 'umid.early@example.org'],
      ['the later taking and then the earlier one', true, ['second', 'first'], 'umid.early@example.org'],
      ['the later taking alone', true, ['second'], EMAIL],
      ['the earlier taking and then the later one, without a form before both', false, ['first', 'second'], null],
    ])('gives back no form of a taking that is not theirs: %s', async (_case, had, order, email) => {
      if (had) await store.saveMemberDetails({ ...EARLIER, now: new Date(START - DAY) });
      const first = await world.joined();
      world.time += SECOND;
      const strategy = { ...DE_OFFICER, team: 'strategy' as const };
      const second = await world.made(LEADER_DE, { place: strategy });
      expect(await world.invites.take(UMID, second.code, { ...FORM, email: 'other@example.org' }, strategy)).toMatchObject({ outcome: 'joined' });

      for (const which of order) expect(await world.invites.notThem(LEADER_DE, { first, second }[which].id)).toMatchObject({ outcome: 'ended' });
      expect((await store.getMemberDetails(UMID))?.email ?? null).toBe(email);
    });

    it('has no earlier form left an hour after the seven days, and has it until then', async () => {
      await store.saveMemberDetails({ ...EARLIER, now: new Date(START - DAY) });
      const { id } = await world.joined();
      const second = await world.made(LEADER_DE);
      await store.saveMemberDetails({ ...EARLIER, telegramId: STRANGER, email: 'stranger@example.org', now: new Date(START - DAY) });
      expect(await world.invites.take(STRANGER, second.code, { ...FORM, email: 'other@example.org' }, DE_OFFICER)).toMatchObject({ outcome: 'joined' });
      // A press that was under way at the end, as the store sees it.
      const disown = (inviteId: string) => store.positions.locked([LEADER_DE], ({ invites }) => invites.disown(inviteId, new Date(world.time), new Date(START - 1)));

      world.time += 7 * DAY + HOUR - 1;
      await world.invites.tidy();
      await disown(id);
      expect((await store.getMemberDetails(UMID))?.email).toBe('umid.early@example.org');
      world.time += 1;
      await world.invites.tidy();
      await disown(second.id);
      expect(await store.getMemberDetails(STRANGER)).toBeNull();
    });

    it('leaves a form its person changed since', async () => {
      await store.saveMemberDetails({ ...EARLIER, now: new Date(START - DAY) });
      const { id } = await world.joined();
      await store.saveMemberDetails({ telegramId: UMID, fullName: 'Umid Karimov', email: 'umid.karimov@example.org', position: 'Helper', now: new Date(START + 1) });

      expect(await world.invites.notThem(LEADER_DE, id)).toMatchObject({ outcome: 'ended' });
      expect(await store.getMemberDetails(UMID)).toMatchObject({ fullName: 'Umid Karimov', email: 'umid.karimov@example.org' });
    });

    it('takes away the register entry the link made', async () => {
      const { id } = await world.joined({ email: EMAIL });
      await world.service.tick();
      expect(await world.register()).toHaveLength(1);
      // The store takes nothing back before the word.
      expect(await store.unlinkRegisterLinear(id, new Date(world.time))).toBe('none');
      expect(await world.register()).toHaveLength(1);

      expect(await world.invites.notThem(LEADER_DE, id)).toEqual({ outcome: 'ended', link: 'undone' });
      expect(await world.register()).toEqual([]);
      expect(await store.positionInvites.find(id)).toMatchObject({ linkMade: false });
    });

    it('gives the entry of the account and the profile back as they were before the link merged them', async () => {
      const at = new Date('2026-12-01T10:00:00.000Z');
      await store.insertRegisterPerson({ name: 'Umid Account', email: EMAIL, linearId: 'DE_IT:u-DE_IT', role: 'Officer', source: 'linear', now: at });
      await store.insertRegisterPerson({ name: 'umid', telegramId: UMID, telegramUsername: 'umid', country: 'DE', team: 'IT', source: 'telegram', now: at });
      const plain = async () => (await world.register()).map(({ updatedAt: _at, ...entry }) => entry).sort((a, b) => a.name.localeCompare(b.name));
      const before = await plain();
      const { id } = await world.joined({ email: EMAIL });
      await world.service.tick();
      expect(await world.register()).toMatchObject([{ name: 'Umid Account', telegramId: UMID, country: 'DE' }]);

      expect(await world.invites.notThem(LEADER_DE, id)).toEqual({ outcome: 'ended', link: 'undone' });
      expect(await plain()).toEqual(before);
    });

    it('takes address and account off an entry the person had, and leaves the entry', async () => {
      await store.insertRegisterPerson({ name: 'umid', telegramId: UMID, telegramUsername: 'umid', role: 'Helper', source: 'telegram', now: new Date(START) });
      const { id } = await world.joined({ email: EMAIL });
      await world.service.tick();
      // Tried again after a stop: what was there before the first time is what counts.
      const [position] = await store.positions.of(UMID);
      await store.linkRegisterLinear({ telegramId: UMID, positionId: position!.id, email: EMAIL, linearIds: ['DE_IT:u-DE_IT'], name: 'Umid', now: new Date(world.time) });
      expect(await world.register()).toMatchObject([{ email: EMAIL, linearId: 'DE_IT:u-DE_IT' }]);

      await world.invites.notThem(LEADER_DE, id);
      expect(await world.register()).toMatchObject([{ name: 'umid', telegramId: UMID, role: 'Helper', email: null, emailBy: null, linearId: null }]);
    });

    it('takes the link back from an entry somebody edited before it was made', async () => {
      const entry = (await store.insertRegisterPerson({ name: 'umid', telegramId: UMID, source: 'card', now: new Date(START) }))!;
      await edit(entry.id, 'Media', new Date(START));
      world.time += DAY;
      const { id } = await world.joined({ email: EMAIL });
      await world.service.tick();

      expect(await world.invites.notThem(LEADER_DE, id)).toEqual({ outcome: 'ended', link: 'undone' });
      expect(await world.register()).toMatchObject([{ telegramId: UMID, team: 'Media', email: null, linearId: null }]);
    });

    it('leaves a link the person had before the invite', async () => {
      await store.insertRegisterPerson({ name: 'umid', telegramId: UMID, email: EMAIL, linearId: 'DE_IT:u-DE_IT', source: 'telegram', now: new Date(START) });
      const { id } = await world.joined({ email: EMAIL });
      await world.service.tick();

      expect(await world.invites.notThem(LEADER_DE, id)).toEqual({ outcome: 'ended', link: 'none' });
      expect(await world.register()).toMatchObject([{ telegramId: UMID, email: EMAIL, linearId: 'DE_IT:u-DE_IT' }]);
    });

    it('leaves the link where another position stands on it, and names the invite until the owner is told', async () => {
      await given(world.desk, UMID, place('UK', 'member'));
      const { id } = await world.joined({ email: EMAIL });
      await world.service.tick();

      expect(await world.invites.notThem(LEADER_DE, id)).toEqual({ outcome: 'ended', link: 'kept' });
      expect(await world.register()).toMatchObject([{ telegramId: UMID, linearId: 'DE_IT:u-DE_IT' }]);
      world.time += 8 * DAY;
      expect((await world.invites.tidy()).map((invite) => invite.id)).toEqual([id]);
      expect((await world.invites.tidy()).map((invite) => invite.id)).toEqual([id]);
      await world.invites.ownerTold(id);
      expect(await world.invites.tidy()).toEqual([]);
    });

    it('leaves an entry somebody edited since the link', async () => {
      const { id } = await world.joined({ email: EMAIL });
      await world.service.tick();
      const [entry] = await world.register();
      await edit(entry!.id, 'Media', new Date(world.time + SECOND));

      expect(await world.invites.notThem(LEADER_DE, id)).toEqual({ outcome: 'ended', link: 'kept' });
      expect(await world.register()).toMatchObject([{ telegramId: UMID, team: 'Media', linearId: 'DE_IT:u-DE_IT' }]);
    });

    it('leaves the merged entry where the profile cannot be given back under its name', async () => {
      await store.insertRegisterPerson({ name: 'Umid Account', email: EMAIL, linearId: 'DE_IT:u-DE_IT', source: 'linear', now: new Date(START) });
      await store.insertRegisterPerson({ name: 'umid', telegramId: UMID, source: 'telegram', now: new Date(START) });
      const { id } = await world.joined({ email: EMAIL });
      await world.service.tick();
      // Somebody else got the name of the profile meanwhile.
      await store.insertRegisterPerson({ name: 'umid', source: 'card', now: new Date(world.time) });
      const before = await world.register();

      expect(await world.invites.notThem(LEADER_DE, id)).toEqual({ outcome: 'ended', link: 'kept' });
      expect(await world.register()).toEqual(before);
      expect((await world.invites.tidy()).map((invite) => invite.id)).toEqual([id]);
    });

    it('is finished by the next tidying where the register could not be written', async () => {
      const { id } = await world.joined({ email: EMAIL });
      await world.service.tick();
      const down = new InviteDesk({ positions: store.positions, store: { positionInvites: store.positionInvites, unlinkRegisterLinear: () => Promise.reject(new Error('down')) }, desk: world.desk, facts: { byFiles, execNow: () => Promise.resolve(['DE']) }, clock: () => new Date(world.time), logger: createLogger('silent') });

      expect(await down.notThem(LEADER_DE, id)).toEqual({ outcome: 'ended', link: 'later' });
      expect(await world.register()).toHaveLength(1);
      expect(await world.invites.tidy()).toEqual([]);
      expect(await world.register()).toEqual([]);
    });

    it('cannot be said any more after seven days, when the name goes, and the record once no press can be under way', async () => {
      const { id } = await world.joined({ email: EMAIL });
      await world.service.tick();
      expect(await store.positionInvites.find(id)).toMatchObject({ firstName: 'Umid', email: null, linkMade: true });

      world.time += 7 * DAY;
      await world.invites.tidy();
      expect(await store.positionInvites.find(id)).toMatchObject({ firstName: null, linkMade: true });
      world.time += HOUR - 1;
      await world.invites.tidy();
      expect(await store.positionInvites.find(id)).toMatchObject({ linkMade: true });
      world.time += 1;
      await world.invites.tidy();
      expect(await store.positionInvites.find(id)).toMatchObject({ linkMade: false });
      expect(await world.register()).toHaveLength(1);
    });
  });
}
