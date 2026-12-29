import { Prisma, type PositionInvite as InviteRow, type PrismaClient } from '@prisma/client';
import { normalizeEmail } from '../register/fields';
import type { GroupLink, InviteReads, InviteWrites, PositionInvite, PositionInviteStore } from './invites';
import { typed, withoutAddress } from './prismaRequestStore';
import type { PositionCountry, PositionTeam } from './types';

type Db = PrismaClient | Prisma.TransactionClient;

const toInvite = ({ inviter, takenBy, country, team, linkMade, formBefore: _private, groupChat, groupLink, groupUntil, ...row }: InviteRow): PositionInvite => ({
  ...row,
  inviter: Number(inviter),
  takenBy: takenBy === null ? null : Number(takenBy),
  // The migration's checks hold both lists.
  country: country as PositionCountry,
  team: team as PositionTeam | null,
  linkMade: linkMade !== null,
  // Set and emptied together, by a check of the migration.
  group: groupChat === null || groupLink === null || groupUntil === null ? null : { chatId: Number(groupChat), url: groupLink, until: groupUntil },
});

const readsOf = (db: Db): InviteReads => ({
  async find(id) {
    const row = await db.positionInvite.findUnique({ where: { id } });
    return row === null ? null : toInvite(row);
  },
  async byCode(codeHash) {
    const row = await db.positionInvite.findUnique({ where: { codeHash } });
    return row === null ? null : toInvite(row);
  },
  async open(now) {
    return (await db.positionInvite.findMany({ where: { state: 'open', endsAt: { gt: now } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).map(toInvite);
  },
});

/** The form of the taker before the taking, as it is kept with the invite. */
interface FormBefore extends Prisma.InputJsonObject {
  fullName: string;
  email: string;
  position: string;
  updatedAt: string;
}

const NAMELESS = { firstName: null, email: null };

export const inviteWritesOf = (tx: Prisma.TransactionClient): InviteWrites => {
  const changed = async (where: Prisma.PositionInviteWhereInput, data: Prisma.PositionInviteUncheckedUpdateManyInput): Promise<boolean> =>
    (await withoutAddress(() => tx.positionInvite.updateMany({ where, data }))).count === 1;
  return {
    ...readsOf(tx),
    async add({ inviter, takenBy, linkMade: _none, group: _noGroup, ...invite }) {
      await withoutAddress(() => tx.positionInvite.create({ data: { ...invite, inviter: BigInt(inviter), takenBy: takenBy === null ? null : BigInt(takenBy) } }));
    },
    end: (id, state) => changed({ id, state: 'open' }, { state, ...NAMELESS }),
    take: (id, { takenBy, takenAt, claimId }) => changed({ id, state: 'open', endsAt: { gt: takenAt } }, { state: 'taken', takenBy: BigInt(takenBy), takenAt, claimId, email: null }),
    async form(userId, claimId, { fullName, position, ...claimant }, { link, next, until }, now) {
      const before = await tx.memberDetails.findUnique({ where: { telegramId: BigInt(userId) }, select: { fullName: true, email: true, position: true, updatedAt: true } });
      if (before !== null) {
        const formBefore: FormBefore = { ...before, updatedAt: before.updatedAt.toISOString() };
        await withoutAddress(() => tx.positionInvite.updateMany({ where: { claimId }, data: { formBefore } }));
      }
      await withoutAddress(() => tx.memberDetails.upsert(detailsWrite({ telegramId: userId, fullName, position, email: claimant.email, now })));
      await withoutAddress(() => tx.positionRequest.create({ data: { claimId, ...typed(claimant), link, linkNext: next, linkUntil: until } }));
    },
    async startLink(claimId, now) {
      const { count } = await withoutAddress(() => tx.positionRequest.updateMany({ where: { claimId, link: 'waiting', linkUntil: { gt: now } }, data: { link: 'pending', linkNext: now } }));
      if (count !== 1) return false;
      const { inviter } = await tx.positionInvite.findUniqueOrThrow({ where: { claimId }, select: { inviter: true } });
      await tx.positionNotice.updateMany({ where: { claimId, recipient: inviter, state: 'sent' }, data: { drawn: null } });
      return true;
    },
    async disown(id, now, takenAfter) {
      const row = await tx.positionInvite.findUnique({ where: { id } });
      if (row === null || !(await changed({ id, state: 'taken', disownedAt: null, takenAt: { gt: takenAfter } }, { disownedAt: now, formBefore: Prisma.DbNull }))) return false;
      const { inviter, takenBy, takenAt, claimId } = row;
      await tx.positionNotice.updateMany({ where: { claimId: claimId!, recipient: inviter, state: 'sent' }, data: { drawn: null } });
      const before = row.formBefore as FormBefore | null;
      const written = { telegramId: takenBy!, updatedAt: takenAt! };
      await withoutAddress(async () => {
        if (before === null) await tx.memberDetails.deleteMany({ where: written });
        else await tx.memberDetails.updateMany({ where: written, data: { ...before, updatedAt: new Date(before.updatedAt) } });
        // A later taking kept the form of this one, which must not come back by it.
        await tx.positionInvite.updateMany({
          where: { takenBy: takenBy!, formBefore: { path: ['updatedAt'], equals: takenAt!.toISOString() } },
          data: { formBefore: before ?? Prisma.DbNull },
        });
      });
      return true;
    },
  };
};

/** The form of a person as it is stored, whether it is the first one or not. */
export function detailsWrite({ telegramId: id, fullName, email, position, now }: { telegramId: number; fullName: string; email: string; position: string; now: Date }): Prisma.MemberDetailsUpsertArgs {
  const telegramId = BigInt(id);
  const words = { fullName, email: normalizeEmail(email), position, updatedAt: now };
  return { where: { telegramId }, create: { telegramId, ...words, createdAt: now }, update: words };
}

export class PrismaPositionInviteStore implements PositionInviteStore {
  private readonly reads: InviteReads;

  constructor(private readonly prisma: PrismaClient) {
    this.reads = readsOf(prisma);
  }

  find(id: string): Promise<PositionInvite | null> {
    return this.reads.find(id);
  }

  byCode(codeHash: string): Promise<PositionInvite | null> {
    return this.reads.byCode(codeHash);
  }

  open(now: Date): Promise<PositionInvite[]> {
    return this.reads.open(now);
  }

  async byClaim(claimId: string): Promise<PositionInvite | null> {
    const row = await this.prisma.positionInvite.findUnique({ where: { claimId } });
    return row === null ? null : toInvite(row);
  }

  async settling(takenBefore: Date): Promise<PositionInvite[]> {
    return (await this.prisma.positionInvite.findMany({ where: { takenAt: { lte: takenBefore }, firstName: { not: null } }, orderBy: { takenAt: 'asc' } })).map(toInvite);
  }

  async tidy(now: Date, takenBefore: Date, undoBefore: Date): Promise<void> {
    await this.prisma.positionInvite.updateMany({ where: { state: 'open', endsAt: { lte: now }, firstName: { not: null } }, data: NAMELESS });
    await this.prisma.positionInvite.updateMany({ where: { takenAt: { lte: takenBefore }, firstName: { not: null } }, data: { firstName: null } });
    await this.prisma.positionInvite.updateMany({ where: { takenAt: { lte: undoBefore }, disownedAt: null, linkMade: { not: Prisma.DbNull } }, data: { linkMade: Prisma.DbNull } });
    await this.prisma.positionInvite.updateMany({ where: { takenAt: { lte: undoBefore }, formBefore: { not: Prisma.DbNull } }, data: { formBefore: Prisma.DbNull } });
  }

  async owing(): Promise<PositionInvite[]> {
    return (await this.prisma.positionInvite.findMany({ where: { disownedAt: { not: null }, linkMade: { not: Prisma.DbNull } }, orderBy: { disownedAt: 'asc' } })).map(toInvite);
  }

  async settled(id: string): Promise<void> {
    await this.prisma.positionInvite.updateMany({ where: { id, disownedAt: { not: null } }, data: { linkMade: Prisma.DbNull } });
  }

  async holdGroup(id: string, group: GroupLink | null): Promise<void> {
    const data = { groupChat: group === null ? null : BigInt(group.chatId), groupLink: group?.url ?? null, groupUntil: group?.until ?? null };
    await withoutAddress(() => this.prisma.positionInvite.updateMany({ where: { id, state: 'taken' }, data }));
  }

  async disowned(takenBy: number): Promise<PositionInvite[]> {
    return (await this.prisma.positionInvite.findMany({ where: { takenBy: BigInt(takenBy), disownedAt: { not: null } }, orderBy: { disownedAt: 'asc' } })).map(toInvite);
  }

  async grouped(): Promise<PositionInvite[]> {
    return (await this.prisma.positionInvite.findMany({ where: { groupLink: { not: null } }, orderBy: { takenAt: 'asc' } })).map(toInvite);
  }
}
