import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { ConfigError, describeIssues } from '../config';
import type { People } from '../people';
import { BRANCH_KEYS, TEAM_KEYS } from './taxonomy';

// Who is alerted about a new team application, from
// config/application-routes.json. The file is server-only and gitignored; a
// missing file turns application alerts off.

export const APPLICATION_ROUTES_PATH = 'config/application-routes.json';
const BRANCH_RULE = `branch must be one of ${BRANCH_KEYS.join(', ')}`;
const TEAM_RULE = `team must be one of ${TEAM_KEYS.join(', ')}`;
const IDS_RULE = 'telegramIds must list at least one Telegram id';
const RECIPIENT_RULE = 'every telegramId must be a person in people.json';
const EXEC_RECIPIENT_RULE = 'every telegramId must be an exec in config/access.json';
const DUPLICATE_ID_RULE = 'telegramIds must not list the same person twice';
const DUPLICATE_ROUTE_RULE = 'branch and team are listed twice';

export interface ApplicationRoute {
  branch: string;
  team: string;
  telegramIds: readonly number[];
}

const routeSchema = z.object({
  branch: z.enum(BRANCH_KEYS, { error: BRANCH_RULE }),
  team: z.enum(TEAM_KEYS, { error: TEAM_RULE }),
  telegramIds: z.array(z.number({ error: IDS_RULE }).int(IDS_RULE).positive(IDS_RULE), { error: IDS_RULE }).min(1, IDS_RULE),
});

const routesSchema = z
  .array(routeSchema, { error: 'must be a JSON array of routes' })
  .min(1, 'must list at least one route')
  .superRefine((routes, ctx) => {
    const seen = new Set<string>();
    routes.forEach((route, index) => {
      const key = `${route.branch}/${route.team}`;
      if (seen.has(key)) ctx.addIssue({ code: 'custom', path: [index], message: DUPLICATE_ROUTE_RULE });
      seen.add(key);
      if (new Set(route.telegramIds).size !== route.telegramIds.length) {
        ctx.addIssue({ code: 'custom', path: [index, 'telegramIds'], message: DUPLICATE_ID_RULE });
      }
    });
  });

export interface ApplicationRoutesOptions {
  people: People;
  /** The register's exec ids, present only while config/access.json exists: every team lead must be one. */
  exec?: readonly number[];
}

/** Parses the contents of application-routes.json; errors name the rule and index, never a value. */
export function parseApplicationRoutes(json: string, options: ApplicationRoutesOptions): ApplicationRoute[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new ConfigError(`${APPLICATION_ROUTES_PATH}: is not valid JSON`);
  }
  const result = routesSchema.safeParse(raw);
  if (!result.success) throw new ConfigError(`${APPLICATION_ROUTES_PATH}: ${describeIssues(result.error)}`);
  result.data.forEach((route, index) => {
    if (!route.telegramIds.every((id) => options.people.byTelegramId(id) !== undefined)) {
      throw new ConfigError(`${APPLICATION_ROUTES_PATH}: ${index}.telegramIds: ${RECIPIENT_RULE}`);
    }
    const exec = options.exec;
    if (exec !== undefined && !route.telegramIds.every((id) => exec.includes(id))) {
      throw new ConfigError(`${APPLICATION_ROUTES_PATH}: ${index}.telegramIds: ${EXEC_RECIPIENT_RULE}`);
    }
  });
  return result.data.map((route) => ({ branch: route.branch, team: route.team, telegramIds: [...route.telegramIds] }));
}

/** The routes, or null when the file is missing (application alerts are off then). */
export function loadApplicationRoutes(options: ApplicationRoutesOptions, path = APPLICATION_ROUTES_PATH): ApplicationRoute[] | null {
  if (!existsSync(path)) return null;
  return parseApplicationRoutes(readFileSync(path, 'utf8'), options);
}

/** The recipients of one branch and team; empty when no route exists. */
export function recipientsFor(routes: readonly ApplicationRoute[], branch: string, team: string): readonly number[] {
  return routes.find((route) => route.branch === branch && route.team === team)?.telegramIds ?? [];
}
