import { z } from 'zod';
import { cardFooter, commentPrefix } from '../copy';
import type { LinearClient } from '../linear/types';
import { singleLine, textBlock, truncate } from '../text';

// A pending action holds the validated input of a write tool together with
// the Linear ids it resolved to. The card text is built here from that
// payload alone, never from model text, and execution reads only the ids.

/** An existing issue's title only identifies it on a card, so it may be shortened. */
const MAX_TITLE_ON_CARD = 120;
const MAX_NAME_ON_CARD = 80;

const issueRef = {
  issueId: z.string().min(1),
  identifier: z.string().min(1),
  title: z.string(),
};

export const payloadSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('set_due_date'), askerName: z.string(), ...issueRef, dueDate: z.string().nullable() }),
  z.object({ kind: z.literal('set_state'), askerName: z.string(), ...issueRef, stateId: z.string().min(1), stateName: z.string() }),
  z.object({
    kind: z.literal('assign'),
    askerName: z.string(),
    ...issueRef,
    assigneeId: z.string().nullable(),
    assigneeName: z.string().nullable(),
  }),
  z.object({ kind: z.literal('add_comment'), askerName: z.string(), ...issueRef, body: z.string().min(1) }),
  z.object({
    kind: z.literal('create_issue'),
    askerName: z.string(),
    teamId: z.string().min(1),
    teamName: z.string(),
    /** The workspace label, shown on the card only when several are configured. */
    teamWorkspace: z.string().nullable().optional(),
    title: z.string().min(1),
    description: z.string().nullable(),
    assigneeId: z.string().nullable(),
    assigneeName: z.string().nullable(),
    dueDate: z.string().nullable(),
  }),
]);

export type ActionPayload = z.infer<typeof payloadSchema>;

export function parsePayload(value: unknown): ActionPayload | null {
  const result = payloadSchema.safeParse(value);
  return result.success ? result.data : null;
}

/** The Linear identifier an action is about; null for a new issue. */
export function payloadIdentifier(payload: ActionPayload): string | null {
  return payload.kind === 'create_issue' ? null : payload.identifier;
}

export function commentBody(askerName: string, text: string): string {
  return `${commentPrefix(askerName)}\n\n${text}`;
}

/** A name or title from Linear or the config, as one card row may show it. */
function shown(text: string, max: number = MAX_NAME_ON_CARD): string {
  return truncate(singleLine(text), max);
}

function issueLabel(identifier: string, title: string): string {
  return `${shown(identifier, 32)} "${shown(title, MAX_TITLE_ON_CARD)}"`;
}

/** A card: rows built by code, and the person's own text, which is always shown last. */
interface CardParts {
  rows: string[];
  block: { label: string; text: string } | null;
}

function cardParts(payload: ActionPayload): CardParts {
  switch (payload.kind) {
    case 'set_due_date':
      return {
        rows: [
          payload.dueDate === null
            ? `Remove the due date of ${issueLabel(payload.identifier, payload.title)}.`
            : `Set the due date of ${issueLabel(payload.identifier, payload.title)} to ${payload.dueDate}.`,
        ],
        block: null,
      };
    case 'set_state':
      return { rows: [`Move ${issueLabel(payload.identifier, payload.title)} to "${shown(payload.stateName)}".`], block: null };
    case 'assign':
      return {
        rows: [
          payload.assigneeName === null
            ? `Remove the assignee of ${issueLabel(payload.identifier, payload.title)}.`
            : `Assign ${issueLabel(payload.identifier, payload.title)} to ${shown(payload.assigneeName)}.`,
        ],
        block: null,
      };
    case 'add_comment':
      return { rows: [`Comment on ${issueLabel(payload.identifier, payload.title)}.`], block: { label: 'Text:', text: payload.body } };
    case 'create_issue':
      return {
        rows: [
          `Create an issue in ${payload.teamWorkspace ? `${shown(payload.teamWorkspace, 32)}: ` : ''}${shown(payload.teamName)}.`,
          `Title: ${singleLine(payload.title)}`,
          `Assignee: ${payload.assigneeName === null ? 'nobody' : shown(payload.assigneeName)}`,
          `Due date: ${payload.dueDate ?? 'none'}`,
        ],
        block: payload.description ? { label: 'Description:', text: payload.description } : null,
      };
  }
}

export type CardState = keyof typeof cardFooter;

/**
 * The whole card text for a state. The rows and the status are built by
 * code and come first; the comment or description follows under its own
 * label, whole, so nothing in it can pose as a row above it. `extra` is a
 * link to a created issue.
 */
export function cardText(payload: ActionPayload, state: CardState, extra?: string): string {
  const { rows, block } = cardParts(payload);
  const status = extra ? `${cardFooter[state]} ${extra}` : cardFooter[state];
  const parts = [`Change proposed for ${shown(payload.askerName)}:`, '', ...rows, '', status];
  if (block) parts.push('', block.label, textBlock(block.text));
  return parts.join('\n');
}

/** The change in a few words, for the conversation history. */
export function changeSummary(payload: ActionPayload): string {
  return payload.kind === 'create_issue' ? `create_issue in ${shown(payload.teamName)}` : `${payload.kind} ${shown(payload.identifier, 32)}`;
}

export interface ExecutionResult {
  identifier: string | null;
  /** Link to a created issue. */
  url?: string;
}

/** Runs the change in Linear with the ids resolved at validation time. */
export async function executeAction(linear: LinearClient, payload: ActionPayload): Promise<ExecutionResult> {
  switch (payload.kind) {
    case 'set_due_date':
      await linear.updateIssue(payload.issueId, { dueDate: payload.dueDate });
      return { identifier: payload.identifier };
    case 'set_state':
      await linear.updateIssue(payload.issueId, { stateId: payload.stateId });
      return { identifier: payload.identifier };
    case 'assign':
      await linear.updateIssue(payload.issueId, { assigneeId: payload.assigneeId });
      return { identifier: payload.identifier };
    case 'add_comment':
      await linear.addComment(payload.issueId, payload.body);
      return { identifier: payload.identifier };
    case 'create_issue': {
      const created = await linear.createIssue({
        teamId: payload.teamId,
        title: payload.title,
        ...(payload.description ? { description: payload.description } : {}),
        ...(payload.assigneeId ? { assigneeId: payload.assigneeId } : {}),
        ...(payload.dueDate ? { dueDate: payload.dueDate } : {}),
      });
      return { identifier: created.identifier, url: created.url };
    }
  }
}
