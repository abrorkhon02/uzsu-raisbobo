import { z } from 'zod';
import type { PeoplePlaceResult } from './peopleCards';

// What a card about somebody's Linear access holds. It imports no code of this project, only types: the union of all cards in
// `./actions` is built from these schemas while the modules load, and `./peopleCards`, which words the cards, comes after it.

/** Most places on one card. */
export const MAX_PEOPLE_PLACES = 12;
/** Most titles of open tasks a place names. */
export const MAX_TASK_TITLES = 3;
/** Most open tasks counted per place; beyond it the card says "50+". */
export const MAX_COUNTED_TASKS = 50;

const label = z.string().min(1);
const id = z.string().min(1);
/** The open tasks a person has at a place when the card is made, of those the asker may see. `teamIds`: the teams of the named ones. `all`: that is every team, as for the owner alone. */
const tasksSchema = z.object({ count: z.number().int().min(0), titles: z.array(z.string()).max(MAX_TASK_TITLES), teamIds: z.array(id).optional(), all: z.literal(true).optional() });
export type OpenTasks = z.infer<typeof tasksSchema>;

/** The person as Linear names the account of the place. */
const person = z.string().min(1);

const placeSchema = z.discriminatedUnion('do', [
  z.object({ do: z.literal('remove'), workspace: label, accountId: id, person, membershipId: id, teamId: id, teamName: z.string(), tasks: tasksSchema }),
  z.object({
    do: z.literal('suspend'),
    workspace: label,
    accountId: id,
    person,
    tasks: tasksSchema,
    /** The teams the person was to leave, when these are all of the workspace: nobody can leave the last one, so the workspace is closed. The press compares them. */
    lastTeams: z.array(z.object({ id, name: z.string() })).optional(),
  }),
  /** The teams of the asker the person comes back to; `all`: that is every team, as for the owner alone. */
  z.object({ do: z.literal('reactivate'), workspace: label, accountId: id, person, teamNames: z.array(z.string()), teamIds: z.array(id).optional(), all: z.literal(true).optional() }),
  z.object({ do: z.literal('cancel_invite'), workspace: label, inviteId: id }),
]);
export type PeoplePlaceStep = z.infer<typeof placeSchema>;

const PEOPLE_CARD_KINDS = ['linear_remove', 'linear_suspend', 'linear_reactivate', 'linear_cancel_invite'] as const;
export type PeopleCardKind = (typeof PEOPLE_CARD_KINDS)[number];

/**
 * What became of the places a card for several has got to, in their order. Written while it runs, so that one cut off by
 * a restart says of each place what is known.
 */
export const placedSchema = <T extends PeoplePlaceResult>() => z.array(z.custom<T>((one) => typeof (one as Partial<T> | null)?.outcome === 'string')).optional();

const cardOf = <K extends PeopleCardKind>(kind: K) =>
  z.object({
    kind: z.literal(kind),
    askerName: z.string(),
    /** The address of the account or the invite, the same in every place; the press compares it with the one Linear holds then. */
    email: z.string().min(3),
    /** The person as the line of an invite names them, which has no name in Linear. */
    personName: z.string().min(1),
    /** The name in the people register, when Linear calls the person otherwise. */
    registerName: z.string().optional(),
    /** The person as the card heads them: the name with the address. */
    personLabel: z.string().min(1),
    places: z.array(placeSchema).min(1).max(MAX_PEOPLE_PLACES),
    /** What the card says beside its places, such as a place that is not on it and why. */
    notes: z.array(z.string()).max(MAX_PEOPLE_PLACES).optional(),
    placed: placedSchema(),
  });

export const peopleCardSchemas = [cardOf('linear_remove'), cardOf('linear_suspend'), cardOf('linear_reactivate'), cardOf('linear_cancel_invite')] as const;
export type PeoplePayload = z.infer<(typeof peopleCardSchemas)[number]>;

export const isPeopleCardKind = (kind: string): kind is PeopleCardKind => (PEOPLE_CARD_KINDS as readonly string[]).includes(kind);
export const isPeopleAction = (payload: { kind: string }): payload is PeoplePayload => isPeopleCardKind(payload.kind);

/** Whom a card is for, as it is stored: the address it acts on, and the name beside it, which is the address when there is no other. */
export interface CardPerson {
  email: string;
  name: string;
}

/** What the model gives as the person of a changed card that stays for whom it is: it reads the card without its address. */
export const SAME_PERSON = 'same';
