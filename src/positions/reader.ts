import type { Api } from 'grammy';
import type { Access, LookupLog } from '../access';
import type { AccessGroup } from '../accessRegister';
import type { Clock } from '../clock';
import type { Logger } from '../logger';
import type { AnswerRank, Store } from '../store/types';
import { telegramUser, type TelegramUser } from '../telegramUser';
import { cachedNames, firstPlace, listedPositions, namesOf, peopleDirectory, personKey, structurePage, type DirectorySources, type PeopleDirectory } from './directory';
import type { LivePositions } from './live';
import { mayDecide, standing, wasRemoved, type PositionHolder } from './rules';
import type { Position } from './types';
import { COUNTRY_NAMES } from './words';
import type { Face } from '../pictures/types';
import type { PeoplePageAnswer } from './structurePlaces';

export interface PeopleReaderDeps extends Pick<DirectorySources, 'people' | 'departments' | 'botToken'> {
  store: DirectorySources['store'] & Pick<Store, 'pictures' | 'listMembershipsOf'>;
  positions: Pick<LivePositions, 'confirmed' | 'byFiles' | 'of' | 'all' | 'locked'>;
  groups: readonly AccessGroup[];
  owner: number | null | undefined;
  access: Pick<Access, 'execGroupCountries'>;
  api: Pick<Api, 'getChatMember' | 'getChat'>;
  clock: Clock;
  logger: Logger;
}

/** Who may read the People page, who is on it, and whose picture somebody may remove. */
export class PeopleReader {
  private readonly telegramName: DirectorySources['telegramName'];

  constructor(private readonly deps: PeopleReaderDeps) {
    this.telegramName = cachedNames(async (userId) => (await this.telegram(userId))?.name ?? null, deps.clock);
  }

  /**
   * What a person may do on the page, by the rank Telegram proved a moment ago. `reads`: they hold a confirmed position,
   * or are in an exec group with none taken from them; the owner always. `holds`: they may have a picture of their own.
   */
  async standing(userId: number, rank: AnswerRank): Promise<{ reads: boolean; holds: boolean }> {
    const own = await this.deps.positions.of(userId);
    const holds = standing(this.holder(userId, own)).length > 0;
    return { reads: holds || userId === this.deps.owner || (rank !== 'member' && !own.some(wasRemoved)), holds };
  }

  /**
   * What somebody who may have a picture is shown of themselves: their key on the People page, their first place there in
   * words and their picture. Null for anybody else.
   */
  async own(userId: number): Promise<{ key: string; role: string; face: Face | null } | null> {
    const held = standing(this.holder(userId, await this.deps.positions.of(userId)));
    const place = held.length === 0 ? undefined : await firstPlace({ ...this.deps, telegramName: this.telegramName }, userId, held);
    if (place === undefined) return null;
    const faces = await this.deps.store.pictures.faces();
    return { key: this.keyOf(userId), role: `${place.title}, ${COUNTRY_NAMES[place.country]}`, face: faces.get(userId) ?? null };
  }

  /** The People page as this person reads it, for the app and the chat alike. */
  async page(viewer: number): Promise<PeoplePageAnswer> {
    const directory = await this.directory(viewer);
    return structurePage({ ...this.deps, telegramName: this.telegramName }, directory, await this.listed());
  }

  private async directory(viewer: number): Promise<PeopleDirectory> {
    const { positions, access, store, owner } = this.deps;
    const rows = new Map<number, Position[]>();
    for (const position of await positions.all()) rows.set(position.userId, [...(rows.get(position.userId) ?? []), position]);
    const holder = (userId: number): PositionHolder => this.holder(userId, rows.get(userId) ?? []);
    // The right shown is only for the page: `mayRemove` asks again when somebody uses it.
    const decider = { ...holder(viewer), inExecGroupsOf: await access.execGroupCountries(viewer, { fresh: false }) };
    const mayRemove = (userId: number): boolean => {
      const person = holder(userId);
      const places = standing(person);
      return userId !== viewer && (viewer === owner || (places.length > 0 && mayDecide(decider, person, places)));
    };
    return peopleDirectory({ ...this.deps, telegramName: this.telegramName }, { viewer, faces: await store.pictures.faces(), mayRemove });
  }

  /** What each of these people is called, as the page calls them. */
  async names(ids: readonly number[]): Promise<ReadonlyMap<number, string>> {
    const { nameOf } = await namesOf({ ...this.deps, telegramName: this.telegramName }, ids);
    return new Map(await Promise.all(ids.map(async (userId) => [userId, await nameOf(userId)] as const)));
  }

  /** The accounts behind the keys of everybody on the page now. A key of nobody there is like one that never was. */
  async listed(): Promise<ReadonlyMap<string, number>> {
    const held = await listedPositions(this.deps);
    return new Map([...held.keys()].map((userId) => [this.keyOf(userId), userId]));
  }

  keyOf(userId: number): string {
    return personKey(this.deps.botToken, userId);
  }

  /** The username of this moment: a stored one could belong to somebody else by now. */
  async usernameOf(userId: number): Promise<string | null> {
    return (await this.telegram(userId))?.username ?? null;
  }

  /** Whether somebody may remove the picture of another person now; null when Telegram did not say. */
  async mayRemove(viewer: number, userId: number): Promise<boolean | null> {
    const { positions, access, owner } = this.deps;
    if (viewer === owner) return true;
    const log: LookupLog = { failed: false };
    const inExecGroupsOf = await access.execGroupCountries(viewer, { log });
    const [own, theirs] = await Promise.all([positions.of(viewer), positions.of(userId)]);
    const person = this.holder(userId, theirs);
    const places = standing(person);
    if (places.length > 0 && mayDecide({ ...this.holder(viewer, own), inExecGroupsOf }, person, places)) return true;
    return log.failed ? null : false;
  }

  /**
   * Deletes the picture of everybody whose last position has ended. Only rows that were read say so: a read that fails
   * ends the run, and somebody without any row keeps theirs. Each picture goes under the lock of its person, where the
   * rows are asked again: who was confirmed meanwhile keeps theirs, also one stored since.
   */
  async deleteEndedPictures(): Promise<void> {
    const { store, positions, logger } = this.deps;
    const pictured = [...(await store.pictures.faces()).keys()];
    if (pictured.length === 0) return;
    const ended = (rows: readonly Position[]): boolean => rows.some(({ state }) => state === 'ended') && !rows.some(({ state }) => state === 'confirmed');
    const rows = await positions.all();
    let count = 0;
    for (const userId of pictured.filter((id) => ended(rows.filter((position) => position.userId === id)))) {
      await positions.locked([userId], async (writes) => {
        if (!ended(await writes.of(userId))) return;
        await store.pictures.remove(userId);
        count += 1;
      });
    }
    if (count > 0) logger.info({ event: 'pictures_deleted', count }, 'pictures deleted after the last position ended');
  }

  private holder(userId: number, positions: readonly Position[]): PositionHolder {
    return { userId, files: this.deps.positions.byFiles(userId), positions };
  }

  /** Asks only the groups this person was last seen in: the others do not know them. */
  private async telegram(userId: number): Promise<TelegramUser | null> {
    const { api, store } = this.deps;
    const seen = await store.listMembershipsOf(userId);
    return telegramUser(api, seen.filter(({ status }) => status === 'member').map(({ chatId }) => chatId), userId);
  }
}
