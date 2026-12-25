import type { LinearComment } from './types';

export interface ShownComment {
  id: string;
  name: string | null;
  at: string;
  text: string;
}

/** The first line of every comment Rais writes for somebody, with that person's name. */
const writtenFor = (name: string): string => `RaisBobo, for ${name}:`;
const WRITTEN_FOR = new RegExp(`^${writtenFor('(.+)')}\\n\\n?`);

export const commentBody = (askerName: string, text: string): string => `${writtenFor(askerName)}\n\n${text}`;

/** The text of a `commentBody` written for this person, any other body as it is. */
export function commentText(askerName: string, body: string): string {
  const line = commentBody(askerName, '');
  return body.startsWith(line) ? body.slice(line.length) : body;
}

/** The name of a Linear account as it may be shown; null for one shaped like an e-mail address. */
export const shownName = (name: string | null): string | null => (name?.includes('@') === true ? null : name);

/** A comment under the name it is shown by: one Rais wrote for somebody under that name without the line over it, his other ones under Rais, the rest under their author. */
export function shownComments(comments: readonly LinearComment[]): ShownComment[] {
  return comments.map(({ id, body, createdAt, authorName, own }) => {
    const writer = own ? WRITTEN_FOR.exec(body) : null;
    return { id, name: own ? (writer?.[1] ?? 'Rais') : shownName(authorName), at: createdAt, text: writer === null ? body : body.slice(writer[0].length) };
  });
}
