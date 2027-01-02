import type { PeoplePageAnswer } from '../../../src/positions/structurePlaces.js';
import type { PictureType } from '../../../src/pictures/types.js';

/**
 * What the page reads of each call; every call carries `initData`. `people_photo` `{ person }` answers with the bytes
 * of the picture, and the call `settings` carries `people: true` for somebody who may read the list.
 */
export interface PeopleReplies {
  people: PeoplePageAnswer;
  /** Asked with `{ person }`. */
  people_person: { username: string | null };
  /** Asked with `{ people }`, at most 50 keys; `data` is the thumbnail in base64. A key without a photo is left out. */
  people_faces: { faces: { person: string; type: PictureType; data: string }[] };
}

/** The document and the nodes are the page's own; no DOM types are known where this file is checked. */
export function peoplePage(options: {
  root: unknown;
  behind: unknown[];
  home(): string;
  initData: string;
  api: { routine(action: string, body: object): Promise<{ status: number; body: unknown }> };
  viewer: { open(pictures: { src: string; name: string }[], at: number, from: () => unknown): void };
  reduced(): boolean;
  webApp: unknown;
  opened(): void;
  moved(): void;
  focusElse(): void;
}): {
  open(): void;
  close(options?: { refocus?: boolean }): boolean;
  isOpen(): boolean;
  layers: { open(): boolean; close(): void }[];
};
