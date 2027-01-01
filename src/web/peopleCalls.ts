import type { AnswerTurnDeps } from '../bot/answerTurn';
import { logError } from '../logger';
import { UNNAMED_PERSON, type PeopleDirectory } from '../positions/directory';
import type { InviteSeen } from '../positions/inviteDesk';
import { withStructure } from '../positions/structurePlaces';
import { placeWords } from '../positions/words';
import type { ChatOutcome } from './chat';
import { asChosen } from './details';
import { admitted } from './noteCalls';
import { REFUSED } from './taskCalls';

export const PEOPLE_ACTIONS = ['people', 'people_person', 'people_faces', 'people_photo'] as const;
export type PeopleAction = (typeof PEOPLE_ACTIONS)[number];
export const isPeopleAction = (action: string): action is PeopleAction => (PEOPLE_ACTIONS as readonly string[]).includes(action);

/** The most faces one call answers. */
export const MAX_FACES = 50;
const EXTENSIONS = { 'image/webp': 'webp', 'image/jpeg': 'jpg' } as const;

export interface PeopleCallDeps {
  answer: Pick<AnswerTurnDeps, 'access' | 'structure' | 'store' | 'logger' | 'inviteDesk' | 'leavingDesk'>;
  /** Counts one call by this person; false over the limit. */
  mayCall: (action: PeopleAction, userId: number) => boolean;
}

/**
 * Lets somebody through who may read the page now, asked of Telegram and of the stored positions at every call. A
 * stranger, a member without a position and somebody whose position was taken get the same refusal, and nobody passes
 * while one of the two does not answer.
 */
export function mayReadPeople({ access, structure, logger }: Pick<AnswerTurnDeps, 'access' | 'structure' | 'logger'>, userId: number, work: (holds: boolean) => Promise<ChatOutcome>): Promise<ChatOutcome> {
  return admitted(access, userId, async (rank) => {
    const own = await structure.standing(userId, rank).catch((error: unknown) => {
      logError(logger, error, 'people_gate_failed');
      return null;
    });
    if (own === null) return { kind: 'busy' };
    return own.reads ? work(own.holds) : REFUSED;
  });
}

/** An open invite as the page shows it: never its address, and its code cannot be asked for. */
export const shownInvite = ({ id, firstName, place, createdAt, endsAt }: InviteSeen) => ({ id, firstName, words: placeWords(place), place: asChosen(place), sent: createdAt.toISOString(), ends: endsAt.toISOString() });

/**
 * What the page shows of invites: the places the reader may offer now, and the open invites they see, for the owner with
 * who sent each. Where that cannot be asked, the page stands without it.
 */
async function invitesOnPage({ access, structure, logger, inviteDesk }: PeopleCallDeps['answer'], userId: number, { people }: PeopleDirectory): Promise<Pick<PeopleDirectory, 'may'> & { invites: unknown[] }> {
  try {
    const [places, open] = await Promise.all([inviteDesk.places(userId), inviteDesk.list(userId)]);
    const names = new Map(people.map(({ key, name }) => [key, name]));
    const by = ({ inviter }: InviteSeen): { by?: string } => (userId === access.register.owner ? { by: names.get(structure.keyOf(inviter)) ?? UNNAMED_PERSON } : {});
    return { may: { invite: places }, invites: open.map((invite) => ({ ...shownInvite(invite), ...by(invite) })) };
  } catch (error) {
    logError(logger, error, 'invites_unread');
    return { may: { invite: [] }, invites: [] };
  }
}

/**
 * The calls of the People page. Who reads comes from the signed sign-in alone. A person is named by a key, and a key of
 * somebody who is not on the page, or who has no photo, is answered like one that never was.
 */
export function peopleCalls({ answer, mayCall }: PeopleCallDeps): Record<PeopleAction, (userId: number, body: Record<string, unknown>) => Promise<ChatOutcome>> {
  const { structure, store, logger, leavingDesk } = answer;
  const counted = (action: PeopleAction, userId: number, work: () => Promise<ChatOutcome>): Promise<ChatOutcome> =>
    mayReadPeople(answer, userId, async () => (mayCall(action, userId) ? work() : { kind: 'limited' }));
  const idOf = async (person: unknown): Promise<number | undefined> => (typeof person === 'string' ? (await structure.listed()).get(person) : undefined);

  return {
    people: (userId) =>
      counted('people', userId, async () => {
        const directory = await structure.directory(userId);
        const page = await withStructure(store, directory, await structure.listed());
        return { kind: 'ok', body: { ...page, ...(await invitesOnPage(answer, userId, directory)) } };
      }),

    people_person: (userId, { person }) =>
      counted('people_person', userId, async () => {
        const target = await idOf(person);
        if (target === undefined) return REFUSED;
        // Where the reader may end a place of theirs, read now; without it the page stands as it was.
        const leaving = leavingDesk.mayEnd(userId, target).catch((error: unknown) => {
          logError(logger, error, 'leaving_right_unread');
          return [];
        });
        try {
          const [username, leave] = await Promise.all([structure.usernameOf(target), leaving]);
          return { kind: 'ok', body: { username, ...(leave.length === 0 ? {} : { leave }) } };
        } catch (error) {
          logError(logger, error, 'people_username_failed');
          return { kind: 'busy' };
        }
      }),

    people_faces: (userId, { people }) =>
      counted('people_faces', userId, async () => {
        if (!Array.isArray(people) || people.length > MAX_FACES || !people.every((key) => typeof key === 'string')) return { kind: 'bad_request' };
        const listed = await structure.listed();
        const asked = [...new Set<string>(people)].flatMap((key) => (listed.has(key) ? [[key, listed.get(key)!] as const] : []));
        const thumbs = await store.pictures.thumbs(asked.map(([, id]) => id));
        const faces = asked.flatMap(([person, id]) => {
          const thumb = thumbs.get(id);
          return thumb === undefined ? [] : [{ person, type: thumb.type, data: thumb.bytes.toString('base64') }];
        });
        return { kind: 'ok', body: { faces } };
      }),

    people_photo: (userId, { person }) =>
      counted('people_photo', userId, async () => {
        const target = await idOf(person);
        const photo = target === undefined ? null : await store.pictures.photo(target);
        if (photo === null) return REFUSED;
        return { kind: 'download', download: { ...photo, disposition: `inline; filename="photo.${EXTENSIONS[photo.type]}"` } };
      }),
  };
}
