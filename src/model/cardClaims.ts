import { languageOf, type Language } from '../language';

// An answer may speak of a confirmation card only when one was posted in the same turn: a person told to confirm a card
// that is not there believes that something was set up. Cards of the world outside (a residence card, a bank card) and
// buttons of a website are no such claim, and neither is saying that there is no card.

/** A pattern between word borders, for any alphabet. */
const words = (source: string): string => `(?<!\\p{L})(?:${source})(?!\\p{L})`;

const CARD = words('(?:confirmation )?cards?|(?:Bestätigungs)?karten?|карточк\\p{L}*|kart(?:a|ochka)\\p{L}*');
const BUTTON_NOUN = words('buttons?|Kn[oö]pf\\p{L}*|Schaltfläche|кнопк\\p{L}*|tugma\\p{L}*');
/** A button by its noun, or by what stands on it. */
const BUTTON = `${BUTTON_NOUN}|${words('do it')}`;
const ACT = words(
  'confirm|approve|press|tap|click|hit|bestätig(?:e|en|st)|drück(?:e|en|st)?|tipp(?:e|en|st)?|klick(?:e|en|st)?|подтверди(?:те|ть)?|нажми(?:те)?|нажать|tasdiqla(?:ng|sh|sangiz)?\\p{L}*|bos(?:ing|ish|sangiz)\\p{L}*',
);
const STATE = words(
  'posted|sent|ready|waiting|waits|below|above|attached|prepared|created|here|gepostet|geschickt|gesendet|erstellt|bereit|wartet|unten|oben|отправ\\p{L}*|готов\\p{L}*|ниже|выше|жд[её]т|создал\\p{L}*|создан\\p{L}*|yubor\\p{L}*|tayyor\\p{L}*|quyida\\p{L}*|yuqorida\\p{L}*|kut\\p{L}*|joyla\\p{L}*',
);
const NEAR = '[^.!?\\n]{0,60}?';
const THING = `(?:${CARD}|${BUTTON})`;
const CLAIM = new RegExp(`${ACT}${NEAR}${THING}|${THING}${NEAR}${ACT}|${STATE}${NEAR}${THING}|${THING}${NEAR}${STATE}`, 'iu');
/** Confirming as the last step, with no card named. */
const CONFIRM_STEP = new RegExp(
  words(
    "(?:confirm|approve)(?: it| this)? (?:below|above|to (?:post|set|send|save|schedule|create))|(?:waiting for|needs?) your confirmation|bestätig(?:e|en Sie)(?: es| sie| das)? (?:unten|oben)|wart\\p{L}* auf (?:deine|ihre) Bestätigung|подтверди(?:те)? ниже|жд\\p{L}* (?:вашего |твоего )?подтверждения|quyida tasdiqla\\p{L}*|tasdi[qg]\\p{L}*['’‘ʻ]?\\p{L}* kut\\p{L}*",
  ),
  'iu',
);
/** The sentence says that there is no card, or tells what Rais does when somebody asks. */
const NO_CLAIM = new RegExp(
  [
    words(`(?:no|without a|without any|kein\\p{L}*|ohne|нет|без)(?: \\p{L}+)?`) + `\\s+${THING}`,
    `${THING}\\s+${words("нет|yo['’‘ʻ]q")}`,
    words("(?:cannot|can['’]t|could not|couldn['’]t|did not|didn['’]t|won['’]t|never|not) (?:\\p{L}+ )?(?:posted|sent|created|prepared|post|send|create)"),
    words('(?:when|if|whenever) (?:you|someone|somebody|people|leadership) asks?|wenn (?:du|jemand) [^.!?\\n]{0,40}(?:bittest|fragst|bittet|fragt)|(?:если|когда) (?:вы |ты |кто-то )?(?:попрос|просит|проси)\\p{L}*'),
  ].join('|'),
  'iu',
);
/** A card that is no confirmation card. */
const OTHER_CARD =
  /(?<!\p{L})(?:(?:residence|bank|credit|debit|payment|prepaid|e-?sim|sim|health|insurance|id|identity|student|member(?:ship)?|visa|library|rail|travel|gift|business|biometric|registration|loyalty|discount|greeting|birthday|yellow|red)[ -]cards?|(?!bestätigungskarte)\p{L}{2,}-?karten?|банковск\p{L}* карт\p{L}*|bank kartas\p{L}*)(?!\p{L})/iu;
/** Where a button is somebody else's. */
const ELSEWHERE = /(?<!\p{L})(?:web ?sites?|web ?pages?|pages?|portal|forms?|app|menu|browser|webseite|seite|formular|сайт\p{L}*|форм\p{L}*|sayt\p{L}*)(?!\p{L})/iu;
const CARD_WORDS = new RegExp(CARD, 'giu');
const OTHER_CARDS = new RegExp(OTHER_CARD, 'giu');
const CARD_OR_BUTTON = new RegExp(`${CARD}|${BUTTON_NOUN}`, 'iu');

function claims(sentence: string, otherCard: boolean): boolean {
  if (NO_CLAIM.test(sentence)) return false;
  if (CONFIRM_STEP.test(sentence)) return true;
  if (ELSEWHERE.test(sentence) && !/do it/i.test(sentence)) return false;
  return CLAIM.test(otherCard ? sentence.replace(CARD_WORDS, '') : sentence);
}

/** Sentences and the breaks between them, in turn; joined they are the text again. */
const pieces = (text: string): string[] => text.split(/((?<=[.!?]["”'’)*_]*)\s+|\n+)/u);

/** True when an answer speaks of a card, a button or confirming as something that waits for the person. `asked` is their own text. */
export function claimsCard(answer: string, asked: string): boolean {
  const otherCard = OTHER_CARD.test(answer) || OTHER_CARD.test(asked);
  return pieces(answer).some((piece) => claims(piece, otherCard));
}

/** True when the person's own words speak of cards or buttons: an answer to them may name one, so it is never rewritten. */
export function speaksOfCards(asked: string): boolean {
  return CARD_OR_BUTTON.test(asked.replace(OTHER_CARDS, ''));
}

/** Sent once in place of an answer that names a card nobody posted; the person never sees that answer. */
export const NO_CARD_POSTED = `The person has not seen that answer: it speaks of a card, a button or confirming, but no card was posted in this turn. When they asked for something that needs a card, call the fitting tool now. Otherwise answer without a card or a button, and say plainly that nothing was set up. Only a card marked "waiting" in the recent messages is really there: when you mean that one, say that it is the earlier card. Do not mention this note.`;

const NOTHING_SET: Record<Language, string> = {
  en: 'Nothing is set up yet, no card was posted.',
  de: 'Es ist noch nichts eingerichtet, es gibt keine Karte.',
  ru: 'Пока ничего не настроено, карточки нет.',
  uz: 'Hali hech narsa sozlanmadi, karta yo‘q.',
};
/** After a change that needs no card, such as a private reminder: only the card is missing. */
const NO_CARD: Record<Language, string> = {
  en: 'There is no card to confirm.',
  de: 'Es gibt keine Karte zum Bestätigen.',
  ru: 'Карточки для подтверждения нет.',
  uz: 'Tasdiqlash uchun karta yo‘q.',
};

/** Paragraphs and what parts them, in turn: blank lines, the line above the details, and the start of a line of what was not done. */
const PARAGRAPH_BREAK = /(\n(?:[ \t]*\n)+|^---details---$|\n(?=[*_]*Not done))/mu;

/**
 * The answer with the first paragraph that names a missing card replaced by a plain sentence, and any further such
 * paragraph left out. The whole paragraph goes, since the sentences beside the claim lean on it. After a change that
 * needs no card those sentences are true, so only the claims go.
 */
export function withoutCardClaims(answer: string, asked: string, changed: boolean): string {
  const plain = (changed ? NO_CARD : NOTHING_SET)[languageOf(answer)];
  const otherCard = OTHER_CARD.test(answer) || OTHER_CARD.test(asked);
  if (changed) {
    const rest = pieces(answer).filter((piece) => !claims(piece, otherCard)).join('').trim();
    // Bold cut in half with a claim would show its stars.
    return rest === '' ? plain : (rest.match(/\*\*/g) ?? []).length % 2 === 0 ? rest : rest.replaceAll('**', '');
  }
  let said = false;
  return answer
    .split(PARAGRAPH_BREAK)
    .map((paragraph) => {
      if (!pieces(paragraph).some((piece) => claims(piece, otherCard))) return paragraph;
      const line = said ? '' : plain;
      said = true;
      return paragraph.replace(/\S(?:[\s\S]*\S)?/, line);
    })
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
