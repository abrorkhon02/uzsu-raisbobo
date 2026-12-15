import type { NewSavedFact, SavedFact, Store } from '../store/types';

/**
 * Where a confirmed save card writes its fact. Every save goes through this
 * one function, so the destination can change (to Notion, for example)
 * without touching the card or its press.
 */
export type FactSink = (fact: NewSavedFact) => Promise<SavedFact>;

/** The sink in use: RaisBobo's own saved_facts table. */
export function storeFactSink(store: Store): FactSink {
  return (fact) => store.saveFact(fact);
}
