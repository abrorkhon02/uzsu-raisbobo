import type { Clock } from '../clock';
import type { Logger } from '../logger';
import { idWorkspacePrefix } from './identifier';
import type { LinearClient, LinearTeam } from './types';

/** How long the names of the teams are trusted without asking Linear again. */
const NAMES_TTL_MS = 10 * 60 * 1000;

/**
 * The teams somebody means by a KEY, a name or WORKSPACE:KEY. Only a configured workspace label followed by a key-shaped
 * rest names a workspace, even for a workspace that lists no teams; any other string is the whole key or name. An exact
 * key wins over names.
 */
export function teamsCalled(teams: readonly LinearTeam[], name: string, workspaces: readonly string[]): LinearTeam[] {
  const wanted = name.trim().toLowerCase();
  const colon = wanted.indexOf(':');
  const key = wanted.slice(colon + 1);
  if (colon > 0 && workspaces.some((label) => label.toLowerCase() === wanted.slice(0, colon)) && /^[a-z][a-z0-9]{0,9}$/.test(key)) {
    return teams.filter((team) => (idWorkspacePrefix(team.id) ?? '').toLowerCase() === wanted.slice(0, colon) && team.key.toLowerCase() === key).slice(0, 1);
  }
  const byKey = teams.filter((team) => team.key.toLowerCase() === wanted);
  return byKey.length > 0 ? byKey : teams.filter((team) => team.name.toLowerCase() === wanted);
}

export interface GroupTeamsOptions {
  /** The Linear teams, by key or name, that the access register lists for a group chat; null for none. */
  listed: (chatId: number) => readonly string[] | null;
  linear: Pick<LinearClient, 'listTeams' | 'workspaceLabels'>;
  clock: Clock;
  logger: Logger;
}

/** The Linear teams a group chat may be shown. A read of Linear that fails rejects, so the caller refuses. */
export class GroupTeams {
  private names: { at: number; teams: LinearTeam[] } | null = null;

  constructor(private readonly options: GroupTeamsOptions) {}

  /** Their ids; none for a group that lists none, without a look at Linear. An entry that names no team, or two, is skipped. */
  async of(chatId: number): Promise<ReadonlySet<string>> {
    const { listed, linear, logger } = this.options;
    const entries = listed(chatId) ?? [];
    if (entries.length === 0) return new Set();
    const teams = await this.teams();
    const labels = linear.workspaceLabels?.() ?? [...new Set(teams.flatMap(({ id }) => idWorkspacePrefix(id) ?? []))];
    return new Set(
      entries.flatMap((entry) => {
        const [team, ...more] = teamsCalled(teams, entry, labels);
        if (team !== undefined && more.length === 0) return [team.id];
        logger.warn({ event: 'group_linear_team_unknown', chatId }, 'a Linear team listed for a group was not found');
        return [];
      }),
    );
  }

  private async teams(): Promise<LinearTeam[]> {
    const now = this.options.clock().getTime();
    if (this.names === null || now - this.names.at >= NAMES_TTL_MS) this.names = { at: now, teams: await this.options.linear.listTeams() };
    return this.names.teams;
  }
}
