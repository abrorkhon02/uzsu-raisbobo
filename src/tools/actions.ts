import { z } from 'zod';
import { cardFooter, commentPrefix } from '../copy';
import type { LinearClient } from '../linear/types';
import { truncate } from '../text';

// A pending action holds the validated input of a write tool together with
// the Linear ids it resolved to. The card text is built here from that
// payload alone, never from model text, and execution reads only the ids.

const MAX_TITLE_ON_CARD = 120;
const MAX_DESCRIPTION_ON_CARD = 1500;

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

function issueLabel(identifier: string, title: string): string {
  return `${identifier} "${truncate(title.replace(/\s+/g, ' ').trim(), MAX_TITLE_ON_CARD)}"`;
}

/** The exact change, in plain words. */
export function describeChange(payload: ActionPayload): string {
  switch (payload.kind) {
    case 'set_due_date':
      return payload.dueDate === null
        ? `Remove the due date of ${issueLabel(payload.identifier, payload.title)}.`
        : `Set the due date of ${issueLabel(payload.identifier, payload.title)} to ${payload.dueDate}.`;
    case 'set_state':
      return `Move ${issueLabel(payload.identifier, payload.title)} to "${payload.stateName}".`;
    case 'assign':
      return payload.assigneeName === null
        ? `Remove the assignee of ${issueLabel(payload.identifier, payload.title)}.`
        : `Assign ${issueLabel(payload.identifier, payload.title)} to ${payload.assigneeName}.`;
    case 'add_comment':
      return `Comment on ${issueLabel(payload.identifier, payload.title)}:\n\n${payload.body}`;
    case 'create_issue': {
      const rows = [`Create an issue in ${payload.teamName}:`, `Title: ${payload.title}`];
      rows.push(`Assignee: ${payload.assigneeName ?? 'nobody'}`);
      rows.push(`Due date: ${payload.dueDate ?? 'none'}`);
      if (payload.description) {
        const shown = truncate(payload.description, MAX_DESCRIPTION_ON_CARD);
        rows.push(`Description:\n${shown}`);
      }
      return rows.join('\n');
    }
  }
}

export type CardState = keyof typeof cardFooter;

/** The whole card text for a state. `extra` is a link to a created issue. */
export function cardText(payload: ActionPayload, state: CardState, extra?: string): string {
  const footer = extra ? `${cardFooter[state]} ${extra}` : cardFooter[state];
  return `Change proposed for ${payload.askerName}:\n\n${describeChange(payload)}\n\n${footer}`;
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
