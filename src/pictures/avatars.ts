/**
 * The avatars a person may choose from; each is the file site/chat/assets/face-<key>.webp. A key is stored with the
 * person who chose it, so it never changes its subject.
 */
export const AVATARS = [
  'apricot',
  'blue-dome',
  'bread',
  'camel',
  'chapan',
  'cotton-branch',
  'doira',
  'doppi',
  'dutar',
  'grapes',
  'ikat',
  'karnay',
  'knight',
  'melon',
  'mountain',
  'plov',
  'pomegranate',
  'samovar',
  'samsa',
  'snow-leopard',
  'storks',
  'suzani',
  'tea-bowl',
  'teapot',
  'tulip',
  'walnut',
  'mosh-1',
  'mosh-2',
  'mosh-3',
  'mosh-4',
  'mosh-5',
  'mosh-6',
  'mosh-7',
  'mosh-8',
] as const;

export type Avatar = (typeof AVATARS)[number];

export const isAvatar = (key: unknown): key is Avatar => (AVATARS as readonly unknown[]).includes(key);
