import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaStore } from '../../src/store/prismaStore';
import { testPrisma, truncateAll } from '../helpers/harness';
import { claimed, deskOn, LEADER_DE, MALIKA, place } from '../helpers/positionStoreSpec';
import { describeRequestStore } from '../helpers/requestStoreSpec';

const prisma = testPrisma();
const store = new PrismaStore(prisma);

beforeEach(async () => {
  await truncateAll(prisma);
});
afterAll(async () => {
  await prisma.$disconnect();
});

describeRequestStore(() => Promise.resolve(store));

describe('rows the database refuses', () => {
  async function written(): Promise<string> {
    const id = await claimed(deskOn(store.positions), MALIKA, place('DE', 'officer'));
    await store.positionRequests.add(id, { email: 'malika@example.org', username: 'malika' });
    await store.positionRequests.claimNotice(id, LEADER_DE);
    return id;
  }

  it.each<[string, string, string]>([
    ['a settled link with an address', `"link" = 'linked'`, 'position_requests_settled_check'],
    ['no address while nothing was tried', `"email" = NULL`, 'position_requests_settled_check'],
    ['an address in capitals', `"email" = 'Malika@example.org'`, 'position_requests_email_check'],
    ['a try again without a time', `"link" = 'pending', "email" = NULL`, 'position_requests_next_check'],
    ['a next try for a finished link', `"link" = 'linked', "link_next" = now()`, 'position_requests_next_check'],
    ['a next try for nothing tried', `"link_next" = now()`, 'position_requests_next_check'],
    ['a version below one', `"version" = 0`, 'position_requests_version_check'],
    ['an empty username', `"username" = ''`, 'position_requests_username_check'],
    ['an empty username of the decider', `"decider_username" = ''`, 'position_requests_decider_check'],
  ])('refuses %s', async (_what, set, rule) => {
    await written();

    await expect(prisma.$executeRawUnsafe(`UPDATE "position_requests" SET ${set}`)).rejects.toThrow(rule);
  });

  it.each<[string, string, string]>([
    ['a sent message without its id', `"state" = 'sent'`, 'position_notices_message_check'],
    ['a message id of a send that is not through', `"message_id" = 7`, 'position_notices_message_check'],
    ['something drawn on a message never sent', `"drawn" = 1`, 'position_notices_drawn_check'],
    ['a drawn version below zero', `"state" = 'sent', "message_id" = 7, "drawn" = -1`, 'position_notices_drawn_check'],
  ])('refuses %s', async (_what, set, rule) => {
    await written();

    await expect(prisma.$executeRawUnsafe(`UPDATE "position_notices" SET ${set}`)).rejects.toThrow(rule);
  });
});
