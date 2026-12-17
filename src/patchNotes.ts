/** One release note: what the owner can do after an update, in plain words. */
export interface PatchNote {
  /** `YYYY-MM-DD-n`, unique, listed oldest first. */
  id: string;
  title: string;
  /** One short sentence each, starting with what Rais can now do. */
  items: string[];
}

/** Every patch note, oldest first. A user-visible change adds a note at the end. */
export const PATCH_NOTES: readonly PatchNote[] = [
  {
    id: '2026-12-17-1',
    title: 'Voice, live status and safer history',
    items: [
      'Send Rais a voice message, or reply to one with a mention, and he answers what was said. Voice messages up to 5 minutes.',
      'While he works, Rais shows what he is doing with a small rotating status.',
      'Rais reads photos, images and PDFs you send or reply to.',
      'Rais deletes his record of past actions and usage after 24 months.',
      'If Rais stops running, the owner gets an alert within about ten minutes.',
      'Polls Rais makes with names shown let members add their own options, up to 12 in all.',
      'In Rais\'s answers, only links to Linear, Notion, studentsunion.uz and our own Telegram chats stay clickable; other links show as plain text.',
    ],
  },
  {
    id: '2026-12-17-2',
    title: 'Notion links and a calmer status',
    items: [
      'Notion page links on app.notion.com stay clickable again.',
      'The status line shows only Rais\'s rotating words; the typing dots at the top show he is working.',
      'Rais can search the web, up to 50 searches a person a day, and the sources he cites are clickable.',
      'When Rais proposes a change, the card is the whole answer: no extra message.',
    ],
  },
  {
    id: '2026-12-17-3',
    title: 'Pings',
    items: [
      'Ask Rais to ping who has not voted yet: he tags everyone in the chat who has not answered the poll.',
      'Ask Rais to ping anyone on the people register: he tags them, with or without a username.',
    ],
  },
];

/** The newest `count` notes, newest first. */
export function latestNotes(count: number, notes: readonly PatchNote[] = PATCH_NOTES): PatchNote[] {
  return notes.slice(-count).reverse();
}
