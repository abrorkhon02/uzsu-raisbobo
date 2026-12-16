import type { ActionFactOutcome, ActionFactSave, Store } from '../store/types';

/**
 * Where a confirmed save card writes its fact. Every save goes through this
 * one function, so the destination can change (to Notion, for example)
 * without touching the card or its press. The card's state and the fact
 * change together: a sink either saves and ends the card done, ends it
 * cancelled when the source is gone, or changes nothing.
 */
export type FactSink = (save: ActionFactSave) => Promise<ActionFactOutcome>;

/** The sink in use: RaisBobo's own saved_facts table. */
export function storeFactSink(store: Store): FactSink {
  return (save) => store.saveFactForAction(save);
}
