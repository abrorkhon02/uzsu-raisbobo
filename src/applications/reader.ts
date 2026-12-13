import { PrismaClient } from '@prisma/client';

// Read-only access to the Verify application table. Only the columns below
// are ever selected: no contact detail, no motivation text, no portfolio and
// no CV column. The database role holds a column-level grant for exactly
// these columns (docs/DEPLOY.md).

export interface ApplicationRow {
  id: string;
  reference: string;
  branch: string;
  team: string;
  position: string;
  city: string;
  fullName: string;
  hoursPerWeek: string;
  createdAt: Date;
}

export interface ApplicationPosition {
  createdAt: Date;
  id: string;
}

export interface ApplicationReader {
  /** The newest application, or null when the table is empty. */
  newest(): Promise<ApplicationRow | null>;
  /** Applications after the position, oldest first, at most `limit`. */
  after(position: ApplicationPosition, limit: number): Promise<ApplicationRow[]>;
  /** The applications with these ids; an id that no longer exists is simply absent. */
  byIds(ids: readonly string[]): Promise<ApplicationRow[]>;
}

const COLUMNS = 'id, reference, branch, team, position, city, "fullName", "hoursPerWeek", "createdAt"';

export const NEWEST_SQL = `SELECT ${COLUMNS} FROM "ApplicationSubmission" ORDER BY "createdAt" DESC, id DESC LIMIT 1`;
export const AFTER_SQL =
  `SELECT ${COLUMNS} FROM "ApplicationSubmission" ` +
  `WHERE ("createdAt", id) > (($1::timestamptz AT TIME ZONE 'UTC'), $2) ORDER BY "createdAt" ASC, id ASC LIMIT $3`;

export const BY_IDS_SQL = `SELECT ${COLUMNS} FROM "ApplicationSubmission" WHERE id::text = ANY($1::text[])`;

type Query = <T>(query: string, ...values: unknown[]) => Promise<T>;

/** Reads through a second Prisma client on the Verify database; never writes. */
export class PrismaApplicationReader implements ApplicationReader {
  private readonly query: Query;

  constructor(
    private readonly client: Pick<PrismaClient, '$queryRawUnsafe' | '$disconnect'>,
  ) {
    this.query = (query, ...values) => client.$queryRawUnsafe(query, ...values);
  }

  static connect(url: string): PrismaApplicationReader {
    return new PrismaApplicationReader(new PrismaClient({ datasourceUrl: url, log: [], errorFormat: 'minimal' }));
  }

  async newest(): Promise<ApplicationRow | null> {
    const rows = await this.query<ApplicationRow[]>(NEWEST_SQL);
    return rows[0] ?? null;
  }

  async after(position: ApplicationPosition, limit: number): Promise<ApplicationRow[]> {
    return this.query<ApplicationRow[]>(AFTER_SQL, position.createdAt, position.id, limit);
  }

  async byIds(ids: readonly string[]): Promise<ApplicationRow[]> {
    if (ids.length === 0) return [];
    return this.query<ApplicationRow[]>(BY_IDS_SQL, [...ids]);
  }

  disconnect(): Promise<void> {
    return this.client.$disconnect();
  }
}
