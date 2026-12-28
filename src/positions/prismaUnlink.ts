import { Prisma, type RegisterPerson as RegisterRow } from '@prisma/client';
import type { RegisterUnlinkOutcome } from '../store/types';

// A link to Linear made through an invite can be taken back for as long as its inviter may say "Not them". What the
// register held before is kept with the invite meanwhile, without the address.

type Row = Omit<RegisterRow, 'email'> & { emailThere: boolean };
interface LinkMade {
  entryId: string;
  at: Date;
  /** The entry as it was, null when the link made it. */
  target: Row | null;
  /** The bare profile of the person that was merged into it. */
  own: Row | null;
}

const kept = (row: RegisterRow | undefined): Row | null => {
  if (row === undefined) return null;
  const { email, ...rest } = row;
  return { ...rest, emailThere: email !== null };
};

const BIGINTS = new Set(['telegramId', 'updatedBy', 'emailBy']);
const DATES = new Set(['at', 'detailsNoteAt', 'createdAt', 'updatedAt']);
const written = (made: LinkMade): Prisma.InputJsonValue => JSON.parse(JSON.stringify(made, (_key, value: unknown) => (typeof value === 'bigint' ? String(value) : value))) as Prisma.InputJsonValue;
const read = (json: Prisma.JsonValue): LinkMade =>
  JSON.parse(JSON.stringify(json), (key, value: unknown) => (typeof value !== 'string' ? value : BIGINTS.has(key) ? BigInt(value) : DATES.has(key) ? new Date(value) : value)) as LinkMade;

/** Notes what a link changed, for a claim that came from an invite. Only the first time: a link tried again finds its own work. */
export async function noteLink(tx: Prisma.TransactionClient, claimId: string, entryId: string, before: { target?: RegisterRow; own?: RegisterRow }, at: Date): Promise<void> {
  const { target, own } = before;
  const whole = target !== undefined && own === undefined && target.telegramId !== null && !target.telegramIdByUsername && target.email !== null && target.linearId !== null;
  if (whole) return;
  await tx.positionInvite.updateMany({
    where: { claimId, state: 'taken', linkMade: { equals: Prisma.DbNull } },
    data: { linkMade: written({ entryId, at, target: kept(target), own: kept(own) }) },
  });
}

/** Under the lock of the register. */
export async function undoLink(tx: Prisma.TransactionClient, inviteId: string, now: Date): Promise<RegisterUnlinkOutcome> {
  const invite = await tx.positionInvite.findUnique({ where: { id: inviteId } });
  if (invite === null || invite.disownedAt === null || invite.takenBy === null || invite.linkMade === null) return 'none';
  const { entryId, at, target, own } = read(invite.linkMade);
  const entry = await tx.registerPerson.findUnique({ where: { id: entryId }, include: { structureRoles: { select: { id: true }, take: 1 } } });
  // Somebody took the person off the entry already.
  const stands = entry !== null && entry.telegramId === invite.takenBy;
  if (stands) {
    const placed = await tx.position.count({ where: { telegramId: invite.takenBy, state: 'confirmed' } });
    const edited = entry.emailBy !== invite.takenBy || (entry.updatedBy !== null && entry.updatedAt > at);
    if (placed > 0 || edited || (target === null && entry.structureRoles.length > 0)) return 'kept';
    if (target === null) await tx.registerPerson.delete({ where: { id: entryId } });
    else {
      const { id, name: _name, role: _role, source: _source, emailThere, ...before } = target;
      await tx.registerPerson.update({ where: { id }, data: { ...before, ...(emailThere ? {} : { email: null }), updatedAt: now } });
      if (own !== null) {
        const { emailThere: _bare, ...profile } = own;
        await tx.registerPerson.create({ data: { ...profile, updatedAt: now } });
      }
    }
  }
  await tx.positionInvite.update({ where: { id: inviteId }, data: { linkMade: Prisma.DbNull } });
  return 'undone';
}
