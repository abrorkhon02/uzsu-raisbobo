import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { CASE_KINDS, type CaseKind, type Route } from '../feedback/routes';
import { FORWARD, isClosed } from '../feedback/steps';
import { SENDER_TEXT_MAX, type CaseStatus } from '../feedback/types';

// The cases of the Feedback Toaster as rows of Rais (SPEC "The move from the Toaster"). Everything the checks of the
// tables would refuse is refused here first, since Postgres writes the refused row to its log.

/** The route of the Toaster and what it is here. Its confidential cases name no person, so they get no persons concerned. */
const ROUTES = {
  team: { route: 'team', globalOnly: false, kinds: ['IDEA', 'FEEDBACK'] },
  sensitive: { route: 'confidential', globalOnly: false, kinds: ['PERSON', 'COMPLIANCE'] },
  global: { route: 'global', globalOnly: true, kinds: CASE_KINDS },
} as const satisfies Record<string, { route: Route; globalOnly: boolean; kinds: readonly CaseKind[] }>;

/** As the Toaster names them to its members. */
const DEPARTMENTS = {
  OPERATIONS: 'Events and regions',
  INFOCOM: 'Content and social media',
  FINANCE: 'Finance and partners',
  IT: 'IT and apps',
  GENERAL: 'Leadership and general',
};
const SENTIMENTS = { POSITIVE: 'positive', NEGATIVE: 'negative' };

const EVENT_KINDS = {
  STATUS_CHANGE: 'STATUS_CHANGE',
  PUBLIC_REPLY: 'PUBLIC_REPLY',
  INTERNAL_NOTE: 'INTERNAL_NOTE',
  SUBMITTER_ADDITION: 'SENDER_ADDITION',
  WITHDRAWN: 'WITHDRAWN',
} as const;

const oneOf = <Key extends string>(known: Record<Key, unknown>) => z.enum(Object.keys(known) as [Key, ...Key[]]);
const words = z.string().regex(/\S/);
const day = z.iso.date();
const time = z.iso.datetime({ offset: true });
const telegramId = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]).pipe(z.number().int().positive());
const seq = z.number().int().nonnegative();

const caseRow = z.strictObject({
  id: z.uuid(),
  reference: z.string().regex(/^UZ-[0-9A-HJKMNP-TV-Z]{4}$/),
  access_key_hash: z.string().regex(/^[0-9a-f]{64}$/),
  anonymous: z.boolean(),
  type: z.enum(CASE_KINDS),
  department: oneOf(DEPARTMENTS).nullable(),
  region: words.nullable(),
  sentiment: oneOf(SENTIMENTS).nullable(),
  status: oneOf(FORWARD),
  body: words,
  solution: words.nullable(),
  route_key: oneOf(ROUTES),
  submitted_on: day,
  submitted_at: time.nullable(),
  closed_on: day.nullable(),
  event_seq: seq,
  submitter_id: z.uuid().nullable(),
});
const submitterRow = z.strictObject({
  id: z.uuid(),
  telegram_user_id: telegramId,
  chat_id: telegramId,
  username: z.string().max(64).nullable(),
  display_name: z.string().max(256),
});
const eventRow = z.strictObject({
  id: z.uuid(),
  case_id: z.uuid(),
  seq,
  kind: oneOf(EVENT_KINDS),
  text: words.max(SENDER_TEXT_MAX).nullable(),
  from_status: oneOf(FORWARD).nullable(),
  to_status: oneOf(FORWARD).nullable(),
  actor_reviewer_id: telegramId.nullable(),
  actor_name: z.string().max(64).nullable(),
  occurred_on: day,
  occurred_at: time.nullable(),
});
type CaseRow = z.infer<typeof caseRow>;
type EventRow = z.infer<typeof eventRow>;

const toasterExport = z.strictObject({ cases: z.array(caseRow), submitters: z.array(submitterRow), events: z.array(eventRow) }).superRefine(({ cases, submitters, events }, ctx) => {
  const refuse = (path: (string | number)[], message: string): void => ctx.addIssue({ code: 'custom', path, message });
  const unique = (name: string, values: readonly (string | null)[]): void => {
    const known = values.filter((value) => value !== null);
    if (new Set(known).size < known.length) refuse([name], 'is there twice');
  };
  unique('cases.id', cases.map((row) => row.id));
  unique('cases.reference', cases.map((row) => row.reference));
  unique('cases.access_key_hash', cases.map((row) => row.access_key_hash));
  unique('cases.submitter_id', cases.map((row) => row.submitter_id));
  unique('submitters.id', submitters.map((row) => row.id));
  unique('events.id', events.map((row) => row.id));

  const senders = new Set(submitters.map((row) => row.id));
  for (const [index, row] of cases.entries()) {
    const wrong = (column: keyof CaseRow, message: string): void => refuse(['cases', index, column], message);
    if (bodyOf(row).length > SENDER_TEXT_MAX) wrong('body', `is longer than ${SENDER_TEXT_MAX} characters with what goes below it`);
    if (!(ROUTES[row.route_key].kinds as readonly CaseKind[]).includes(row.type)) wrong('route_key', 'does not fit the type');
    if (row.anonymous !== (row.submitter_id === null)) wrong('submitter_id', 'does not fit anonymous');
    if (row.anonymous !== (row.submitted_at === null)) wrong('submitted_at', 'does not fit anonymous');
    if (row.submitter_id !== null && !senders.has(row.submitter_id)) wrong('submitter_id', 'has no submitter');
    if (isClosed(row.status) !== (row.closed_on !== null)) wrong('closed_on', 'does not fit the status');
    const order = events.filter((event) => event.case_id === row.id).map((event) => event.seq).sort((a, b) => a - b);
    if (order.length !== row.event_seq || order.some((value, at) => value !== at + 1)) wrong('event_seq', 'does not fit the events');
  }
  if (submitters.length !== cases.filter((row) => row.submitter_id !== null).length) refuse(['submitters'], 'are not one for each named feedback');

  const caseOf = new Map(cases.map((row) => [row.id, row]));
  for (const [index, row] of events.entries()) {
    const wrong = (column: keyof EventRow, message: string): void => refuse(['events', index, column], message);
    const of = caseOf.get(row.case_id);
    if (of === undefined) {
      wrong('case_id', 'has no feedback');
      continue;
    }
    const bySender = row.kind === 'SUBMITTER_ADDITION' || row.kind === 'WITHDRAWN';
    if (bySender !== (row.actor_reviewer_id === null)) wrong('actor_reviewer_id', 'does not fit the kind');
    if (bySender !== (row.actor_name === null)) wrong('actor_name', 'does not fit the kind');
    if ((bySender && of.anonymous) !== (row.occurred_at === null)) wrong('occurred_at', 'does not fit who acted');
    if (row.kind === 'STATUS_CHANGE' && row.to_status === null) wrong('to_status', 'is missing');
    const mayBeSilent = row.kind === 'WITHDRAWN' || (row.kind === 'STATUS_CHANGE' && row.to_status !== null && !isClosed(row.to_status));
    if (row.text === null && !mayBeSilent) wrong('text', 'is missing');
  }
});

/** The export was refused as a whole. The message names places in the file and rules, never a value. */
export class ToasterExportError extends Error {
  constructor(issues: readonly { path: readonly PropertyKey[]; code?: string; message: string }[]) {
    super(`the export is refused: ${issues.map(({ path, code, message }) => `${path.join('.') || 'file'} ${code === 'custom' ? message : code}`).join('; ')}`);
    this.name = 'ToasterExportError';
  }
}

export interface ToasterRows {
  senders: Prisma.FeedbackSenderCreateManyInput[];
  cases: (Prisma.FeedbackCaseCreateManyInput & { id: string; status: CaseStatus; route: Route })[];
  events: Prisma.FeedbackEventCreateManyInput[];
}

/** The rows of a parsed export, or a `ToasterExportError` when one value in it is not known or does not fit. */
export function toasterRows(raw: unknown): ToasterRows {
  const read = toasterExport.safeParse(raw);
  if (!read.success) throw new ToasterExportError(read.error.issues);
  const { cases, submitters, events } = read.data;
  return {
    senders: submitters.map((row) => ({ id: row.id, telegramId: BigInt(row.telegram_user_id), username: row.username, displayName: row.display_name })),
    cases: cases.map((row) => ({
      id: row.id,
      reference: row.reference,
      accessKeyHash: row.anonymous ? row.access_key_hash : null,
      anonymous: row.anonymous,
      kind: row.type,
      country: 'DE',
      route: ROUTES[row.route_key].route,
      globalOnly: ROUTES[row.route_key].globalOnly,
      subjectIds: [],
      subjectUnresolved: false,
      status: row.status,
      body: bodyOf(row),
      submittedOn: new Date(row.submitted_on),
      submittedAt: row.submitted_at === null ? null : new Date(row.submitted_at),
      closedOn: row.closed_on === null ? null : new Date(row.closed_on),
      eventSeq: row.event_seq,
      deliveryPending: !isClosed(row.status),
      senderId: row.submitter_id,
    })),
    events: events.map((row) => ({
      id: row.id,
      caseId: row.case_id,
      seq: row.seq,
      kind: EVENT_KINDS[row.kind],
      text: row.text,
      fromStatus: row.from_status,
      toStatus: row.to_status,
      actorId: row.actor_reviewer_id === null ? null : BigInt(row.actor_reviewer_id),
      actorName: row.actor_name,
      occurredOn: new Date(row.occurred_on),
      occurredAt: row.occurred_at === null ? null : new Date(row.occurred_at),
      pushPending: false,
    })),
  };
}

/** The text of a case, and below it what Rais has no field for. */
function bodyOf({ body, solution, department, region, sentiment }: CaseRow): string {
  const below = [
    solution === null ? [] : `Proposed solution: ${solution}`,
    department === null ? [] : `Department: ${DEPARTMENTS[department]}`,
    region === null ? [] : `Region: ${region}`,
    sentiment === null ? [] : `Sentiment: ${SENTIMENTS[sentiment]}`,
  ].flat();
  return below.length === 0 ? body : `${body}\n\n${below.join('\n')}`;
}
