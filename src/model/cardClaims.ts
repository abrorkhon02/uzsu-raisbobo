// A person told to confirm a card that is not there believes that something was set up. Only the model can tell its own card
// from a residence card or a ticket machine, so this only asks: an answer is never cut or replaced for naming a card.

/** A pattern between word borders, for any alphabet. */
const words = (source: string): string => `(?<!\\p{L})(?:${source})(?!\\p{L})`;

const CARD = words('cards?|(?:Bestätigungs)?karten?|карточк\\p{L}*|kart(?:a|ochka)\\p{L}*');
const CONFIRM_OR_PRESS = words(
  'confirm(?:s|ed|ing)?|press(?:es|ed|ing)?|bestätig(?:e|en|st|t)|drück(?:e|en|st|t)?|подтверди\\p{L}*|подтвержда\\p{L}*|наж(?:ми|ать|мёте|мете)\\p{L}*|tasdiqla\\p{L}*|bos(?:ing|ish|sangiz|ib)\\p{L}*',
);
const NEAR = '[^.!?\\n]*';
/** A card's button in its quotes, "Do it" or the count of a list card, or a card and confirming or pressing in one sentence. */
const OWN_CARD = new RegExp(`["“”„«'‘’](?:do it|(?:create|do) \\d+)["“”»'‘’]|${CARD}${NEAR}${CONFIRM_OR_PRESS}|${CONFIRM_OR_PRESS}${NEAR}${CARD}`, 'iu');

/** Whether an answer may be naming a confirmation card of Rais; it can be another card, which the model is then asked. */
export function namesOwnCard(answer: string): boolean {
  return OWN_CARD.test(answer);
}

/** Sent once after an answer that names a card when none was posted and none waits. */
export const NO_CARD_POSTED = `The person has not seen that answer yet. It names a card or its button, but no card was posted in this turn, and none from the recent messages still waits. When they asked for something that needs a card, call the fitting tool now. When the answer tells them to press or confirm a card of yours that is not there, write it again without that. When it is not about a card of yours that they should press now, such as a residence card or how your cards work, that part is right and stays: with nothing else to correct, send the whole answer again unchanged, its sources line included. Do not mention this note.`;
