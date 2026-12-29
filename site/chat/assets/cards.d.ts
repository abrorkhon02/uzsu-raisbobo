import type { ChatCardItem, ChatDeck } from './chat.js';

export function sentenceOf(item: ChatCardItem): [string, string];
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
    undo(id: string): void;
    leave(id: string, step?: number): void;
    choose(id: string, step: number, choice: 'go' | 'out' | 'back'): void;
    seen(id: string): void;
    change(id: string, text: string, step: number): boolean;
    askAgain(id: string): void;
  };
}): { paint(msgs: unknown, decks: ChatDeck[], focused?: unknown): void };
