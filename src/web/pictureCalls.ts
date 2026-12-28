import type { Readable } from 'node:stream';
import type { AnswerTurnDeps } from '../bot/answerTurn';
import { imageTypeOf } from '../model/files';
import { isAvatar } from '../pictures/avatars';
import { checkPicture, MAX_PHOTO_BYTES, MAX_THUMB_BYTES, type PictureRefusal } from '../pictures/check';
import type { ChatOutcome } from './chat';
import { mayReadPeople } from './peopleCalls';
import { readBody } from './rawBody';
import { REFUSED } from './taskCalls';

export const PICTURE_ACTIONS = ['picture_avatar', 'picture_remove'] as const;
export type PictureAction = (typeof PICTURE_ACTIONS)[number];
export const isPictureAction = (action: string): action is PictureAction => (PICTURE_ACTIONS as readonly string[]).includes(action);

export interface PictureCallDeps {
  answer: Pick<AnswerTurnDeps, 'access' | 'structure' | 'store' | 'logger' | 'clock'>;
  /** Counts one call by this person; false over the limit. */
  mayCall: (action: PictureAction | 'picture', userId: number) => boolean;
}

/** An own photo as the request declares it: the large picture, and right behind it the small one. */
export interface PictureInput {
  contentType: string | undefined;
  contentLength: string | undefined;
  /** How many bytes at the end are the small picture. */
  thumbBytes: string | undefined;
  body: Readable;
}

const refusal = (reason: PictureRefusal): ChatOutcome => ({ kind: 'picture_refused', reason });
const sizeOf = (header: string | undefined): number => (header !== undefined && /^\d{1,9}$/.test(header) ? Number(header) : 0);

/** The calls about pictures. One sets only one's own, whatever the request names; `holds` lets only listed people have one. */
export function pictureCalls({ answer, mayCall }: PictureCallDeps): Record<PictureAction, (userId: number, body: Record<string, unknown>) => Promise<ChatOutcome>> & { picture: (userId: number, input: PictureInput) => Promise<ChatOutcome> } {
  const { structure, store, clock } = answer;

  return {
    /** Everything the headers can decide is decided before the body is read. */
    picture: (userId, { contentType, contentLength, thumbBytes, body }) =>
      mayReadPeople(answer, userId, async (holds) => {
        if (!holds) return REFUSED;
        if (!mayCall('picture', userId)) return { kind: 'limited' };
        if (contentType?.split(';')[0]?.trim().toLowerCase() !== 'application/octet-stream') return { kind: 'bad_request' };
        const [length, small] = [sizeOf(contentLength), sizeOf(thumbBytes)];
        if (length === 0 || small === 0 || small >= length) return { kind: 'bad_request' };
        if (small > MAX_THUMB_BYTES || length - small > MAX_PHOTO_BYTES) return refusal('large');
        const bytes = await readBody(body, length, (head) => (imageTypeOf(head) === null ? ('type' as const) : null));
        if (bytes === null) return { kind: 'bad_request' };
        if (bytes === 'type') return refusal(bytes);
        const checked = checkPicture(bytes.subarray(0, length - small), bytes.subarray(length - small));
        if ('refused' in checked) return refusal(checked.refused);
        const version = await store.pictures.put(userId, checked, clock());
        return { kind: 'ok', body: { state: 'saved', face: { photo: version } } };
      }),

    picture_avatar: (userId, { avatar }) =>
      mayReadPeople(answer, userId, async (holds) => {
        if (!holds) return REFUSED;
        if (!mayCall('picture_avatar', userId)) return { kind: 'limited' };
        if (!isAvatar(avatar)) return { kind: 'bad_request' };
        await store.pictures.put(userId, { avatar }, clock());
        return { kind: 'ok', body: { state: 'saved', face: { avatar } } };
      }),

    /** One's own without `person`, or that of somebody one stands above now. */
    picture_remove: (userId, { person }) =>
      mayReadPeople(answer, userId, async () => {
        if (!mayCall('picture_remove', userId)) return { kind: 'limited' };
        let target = userId;
        if (person !== undefined && person !== structure.keyOf(userId)) {
          const named = typeof person === 'string' ? (await structure.listed()).get(person) : undefined;
          if (named === undefined) return REFUSED;
          const may = await structure.mayRemove(userId, named);
          if (may === null) return { kind: 'busy' };
          if (!may) return REFUSED;
          target = named;
        }
        await store.pictures.remove(target);
        return { kind: 'ok', body: { state: 'removed' } };
      }),
  };
}
