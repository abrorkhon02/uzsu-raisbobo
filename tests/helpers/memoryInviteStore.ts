import type { GroupLink, InviteForm, InviteLink, InviteWrites, PositionInvite, PositionInviteStore } from '../../src/positions/invites';
import type { MemberDetails, NewMemberDetails, RegisterPerson } from '../../src/store/types';
import type { MemoryPositionStore } from './memoryPositionStore';
import type { MemoryPositionRequestStore } from './memoryRequestStore';

/** The register before a link made through an invite. */
interface LinkMade {
  entryId: string;
  at: Date;
  target: RegisterPerson | null;
  own: RegisterPerson | null;
}

/** The invites in memory, with the same rules as the database. */
export class MemoryPositionInviteStore implements PositionInviteStore {
  private rows = new Map<string, PositionInvite>();
  readonly links = new Map<string, LinkMade>();
  /** The forms of the takers before the taking, by the invite. */
  private formsBefore = new Map<string, MemberDetails>();

  constructor(
    positions: MemoryPositionStore,
    private readonly requests: MemoryPositionRequestStore,
    private readonly saveForm: (details: NewMemberDetails) => Promise<void>,
    private readonly formOf: (userId: number) => MemberDetails | undefined,
    /** Gives the form of a person back as it was before, or deletes it, where it is still the one of this time. */
    private readonly undoForm: (userId: number, writtenAt: Date, before: MemberDetails | undefined) => void,
  ) {
    const writes: InviteWrites = {
      find: (id) => this.find(id),
      byCode: (codeHash) => this.byCode(codeHash),
      open: (now) => this.open(now),
      add: (invite) => this.add(invite),
      end: (id, state) => this.change(id, (row) => row.state === 'open', { state, firstName: null, email: null }),
      take: (id, taken) => this.change(id, (row) => row.state === 'open' && taken.takenAt < row.endsAt, { ...taken, state: 'taken', email: null }),
      form: (userId, claimId, form, link, now) => this.form(userId, claimId, form, link, now),
      startLink: async (claimId, now) => {
        const started = await this.requests.startLink(claimId, now);
        if (started) await this.requests.drew(claimId, (await this.byClaim(claimId))!.inviter, null);
        return started;
      },
      disown: async (id, now, takenAfter) => {
        const disowned = await this.change(id, (row) => row.state === 'taken' && row.disownedAt === null && row.takenAt! > takenAfter, { disownedAt: now });
        if (!disowned) return false;
        const { inviter, takenBy, takenAt, claimId } = this.rows.get(id)!;
        await this.requests.drew(claimId!, inviter, null);
        const before = this.formsBefore.get(id);
        this.undoForm(takenBy!, takenAt!, before);
        this.formsBefore.delete(id);
        for (const [other, form] of this.formsBefore) {
          if (form.telegramId !== takenBy || form.updatedAt.getTime() !== takenAt!.getTime()) continue;
          if (before === undefined) this.formsBefore.delete(other);
          else this.formsBefore.set(other, before);
        }
        return true;
      },
    };
    const kept = (): (() => void) => {
      const before = structuredClone({ rows: this.rows, forms: this.formsBefore });
      return () => void ([this.rows, this.formsBefore] = [before.rows, before.forms]);
    };
    positions.invites = { ...writes, kept };
  }

  find(id: string): Promise<PositionInvite | null> {
    return Promise.resolve(this.seen(this.rows.get(id)));
  }

  byCode(codeHash: string): Promise<PositionInvite | null> {
    return Promise.resolve(this.seen([...this.rows.values()].find((row) => row.codeHash === codeHash)));
  }

  open(now: Date): Promise<PositionInvite[]> {
    const open = [...this.rows.values()].filter((row) => row.state === 'open' && now < row.endsAt);
    return Promise.resolve(open.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id)).map((row) => this.seen(row)!));
  }

  byClaim(claimId: string): Promise<PositionInvite | null> {
    return Promise.resolve(this.seen([...this.rows.values()].find((row) => row.claimId === claimId)));
  }

  settling(takenBefore: Date): Promise<PositionInvite[]> {
    return Promise.resolve([...this.rows.values()].filter((row) => row.takenAt !== null && row.takenAt <= takenBefore && row.firstName !== null).map((row) => this.seen(row)!));
  }

  tidy(now: Date, takenBefore: Date, undoBefore: Date): Promise<void> {
    for (const row of this.rows.values()) {
      if (row.state === 'open' && row.endsAt <= now) Object.assign(row, { firstName: null, email: null });
      if (row.takenAt === null || row.takenAt > takenBefore) continue;
      row.firstName = null;
      if (row.takenAt > undoBefore) continue;
      if (row.disownedAt === null) this.links.delete(row.id);
      this.formsBefore.delete(row.id);
    }
    return Promise.resolve();
  }

  owing(): Promise<PositionInvite[]> {
    return Promise.resolve([...this.rows.values()].filter((row) => row.disownedAt !== null && this.links.has(row.id)).map((row) => this.seen(row)!));
  }

  settled(id: string): Promise<void> {
    if (this.rows.get(id)?.disownedAt != null) this.links.delete(id);
    return Promise.resolve();
  }

  holdGroup(id: string, group: GroupLink | null): Promise<void> {
    const row = this.rows.get(id);
    if (row?.state === 'taken') row.group = structuredClone(group);
    return Promise.resolve();
  }

  disowned(takenBy: number): Promise<PositionInvite[]> {
    return Promise.resolve([...this.rows.values()].filter((row) => row.takenBy === takenBy && row.disownedAt !== null).map((row) => this.seen(row)!));
  }

  grouped(): Promise<PositionInvite[]> {
    return Promise.resolve([...this.rows.values()].filter((row) => row.group !== null).map((row) => this.seen(row)!));
  }

  noteLink(claimId: string, made: LinkMade): void {
    const invite = [...this.rows.values()].find((row) => row.claimId === claimId);
    if (invite !== undefined && !this.links.has(invite.id)) this.links.set(invite.id, made);
  }

  private seen(row: PositionInvite | undefined): PositionInvite | null {
    return row === undefined ? null : { ...structuredClone(row), linkMade: this.links.has(row.id) };
  }

  private add(invite: PositionInvite): Promise<void> {
    if ([...this.rows.values()].some((row) => row.id === invite.id || row.codeHash === invite.codeHash)) return Promise.reject(new Error('position invite check failed: twice'));
    this.rows.set(invite.id, structuredClone(invite));
    return Promise.resolve();
  }

  private change(id: string, may: (row: PositionInvite) => boolean, change: Partial<PositionInvite>): Promise<boolean> {
    const row = this.rows.get(id);
    if (row === undefined || !may(row)) return Promise.resolve(false);
    this.rows.set(id, { ...row, ...change });
    return Promise.resolve(true);
  }

  private async form(userId: number, claimId: string, { fullName, position, ...claimant }: InviteForm, link: InviteLink, now: Date): Promise<void> {
    const before = this.formOf(userId);
    const invite = [...this.rows.values()].find((row) => row.claimId === claimId);
    if (before !== undefined && invite !== undefined) this.formsBefore.set(invite.id, structuredClone(before));
    await this.saveForm({ telegramId: userId, fullName, position, email: claimant.email, now });
    await this.requests.taken(claimId, claimant, link);
  }
}
