import type { ChatBareCard, ChatCard, ChatCardItem, ChatDeck, ChatEndedCard, ChatRow } from './chat.js';

export function sentenceOf(item: ChatCardItem): [string, string];
/** Null when the body says nothing about the cards, so that the shown ones stay. */
export function readCards(body: unknown): (ChatCard | ChatBareCard | ChatEndedCard)[] | null;
/** Returns `decks` itself when nothing changed. */
export function nextDecks(decks: ChatDeck[], listed: (ChatCard | ChatBareCard | ChatEndedCard)[] | null, rows: ChatRow[]): ChatDeck[];
export function changeCards(decks: ChatDeck[], ids: string[], change: (item: ChatCardItem) => ChatCardItem): ChatDeck[];
export function answeredCards(decks: ChatDeck[], ids: string[], results: unknown, lost?: boolean): ChatDeck[];
export function seenCards(decks: ChatDeck[]): ChatDeck[];
export function cardsBusy(decks: ChatDeck[]): boolean;
export function pressable(item: ChatCardItem): boolean;
export function deckSpots(decks: ChatDeck[], rows: ChatRow[]): { hidden: Set<ChatRow['id']>; after: Map<ChatRow['id'], string[]>; tail: string[] };
export function closedDeck(deck: ChatDeck): boolean;
export function tallyOf(items: ChatCardItem[]): string;
/** The document and the list are the page's own nodes; no DOM types are known where this file is checked. */
export function cardsView(options: {
  doc: unknown;
  reduced(): boolean;
  say(text: string): void;
  grown(): void;
  toggled(): void;
  act: {
    press(ids: string[], how: 'own' | 'cards' | 'skip'): void;
    leave(id: string, step?: number): void;
    choose(id: string, step: number, choice: 'go' | 'out' | 'back'): void;
    seen(id: string): void;
    change(id: string, text: string): boolean;
    askAgain(id: string): void;
  };
}): { paint(msgs: unknown, decks: ChatDeck[], focused?: unknown): void };
