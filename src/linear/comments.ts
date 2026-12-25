import { commentPrefix } from '../copy';
import type { LinearComment } from './types';

export interface ShownComment {
  id: string;
  name: string | null;
  at: string;
  text: string;
}

/** The line Rais puts over a comment written for somebody, with that person's name. */
const WRITTEN_FOR = new RegExp(`^${commentPrefix('(.+)')}\\n\\n?`);

/** A comment under the name it is shown by: one Rais wrote for somebody under that name without the line over it, his other ones under Rais, the rest under their author. */
export function shownComments(comments: readonly LinearComment[]): ShownComment[] {
  return comments.map(({ id, body, createdAt, authorName, own }) => {
    const writer = own ? WRITTEN_FOR.exec(body) : null;
    return { id, name: own ? (writer?.[1] ?? 'Rais') : authorName?.includes('@') === true ? null : authorName, at: createdAt, text: writer === null ? body : body.slice(writer[0].length) };
  });
}
