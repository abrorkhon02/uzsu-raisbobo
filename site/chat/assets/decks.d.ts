import type { ChatBareCard, ChatCard, ChatCardItem, ChatDeck, ChatEndedCard, ChatRow } from './chat.js';

/** Null when the body says nothing about the cards, so that the shown ones stay. */
export function readCards(body: unknown): (ChatCard | ChatBareCard | ChatEndedCard)[] | null;
/** The new version of each replaced card, by the id of the old one. */
export function heirsOf(listed: (ChatCard | ChatBareCard | ChatEndedCard)[]): Map<string, string>;
/** Follows a card to its newest version; its own id while nothing took its place. */
export function newestOf(heirs: Map<string, string>, id: string): string;
/** Returns `decks` itself when nothing changed. */
export function nextDecks(decks: ChatDeck[], listed: (ChatCard | ChatBareCard | ChatEndedCard)[] | null, rows: ChatRow[]): ChatDeck[];
export function underChange(decks: ChatDeck[], typed: Set<string>, sent: Set<string>): ChatDeck[];
export function changeCards(decks: ChatDeck[], ids: string[], change: (item: ChatCardItem) => ChatCardItem): ChatDeck[];
export function answeredCards(decks: ChatDeck[], ids: string[], results: unknown, lost?: boolean): ChatDeck[];
export function undoneCards(decks: ChatDeck[], id: string, result: { state: string; undo?: boolean; restored?: 'part' } | undefined): ChatDeck[];
export function seenCards(decks: ChatDeck[]): ChatDeck[];
export function cardsBusy(decks: ChatDeck[]): boolean;
export function pressable(item: ChatCardItem): boolean;
export function deckSpots(decks: ChatDeck[], rows: ChatRow[]): { hidden: Set<ChatRow['id']>; after: Map<ChatRow['id'], string[]>; tail: string[] };
export function closedDeck(deck: ChatDeck): boolean;
