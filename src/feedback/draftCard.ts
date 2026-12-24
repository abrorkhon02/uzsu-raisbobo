import { InlineKeyboard } from 'grammy';
import { escapeHtml } from '../text';
import { COUNTRY_LABELS, feedbackCopy as copy, KIND_LABELS } from './copy';
import type { Concerned } from './people';
import { CASE_COUNTRIES, CASE_KINDS, type CaseCountry, type CaseKind } from './routes';
import { SUBJECTS_MAX, type NewCase } from './types';

// The card of a case that is not sent yet: what the sender chose and how it is drawn. No call to Telegram, and drawing changes nothing.

type Menu = 'main' | 'kind' | 'country' | 'person';

/** What the sender wrote and chose. */
export interface Choices {
  body: string;
  kind: CaseKind;
  country: CaseCountry;
  concerned: readonly Concerned[];
  /** Names that mean nobody or several people of the register; asked about one by one. */
  unclear: readonly { name: string; matches: readonly Concerned[] }[];
  /** The sender said that the case names nobody. */
  withoutPerson: boolean;
  globalOnly: boolean;
  anonymous: boolean;
  /** What the sender opened; `menuOf` says what the card shows. */
  menu: Menu;
}

export const newChoices = (body: string, kind: CaseKind, country: CaseCountry): Choices => ({
  body,
  kind,
  country,
  concerned: [],
  unclear: [],
  withoutPerson: false,
  globalOnly: false,
  anonymous: false,
  menu: 'main',
});

/** An unclear name is asked about first, and working with someone needs the someone. */
export function menuOf({ menu, unclear, kind, concerned, withoutPerson }: Choices): Menu {
  return unclear.length > 0 || (menu === 'main' && kind === 'PERSON' && concerned.length === 0 && !withoutPerson) ? 'person' : menu;
}

export const isFull = ({ concerned, unclear }: Choices): boolean => concerned.length + unclear.length >= SUBJECTS_MAX;

export function withPerson(choices: Choices, person: Concerned): Choices {
  return { ...choices, concerned: [...choices.concerned, person], withoutPerson: false, menu: 'main' };
}

/** What a press on the card makes of the choices. `written` turns a name into a person as it stands. */
export async function choose(choices: Choices, action: string | undefined, value: string | undefined, written: (name: string) => Promise<Concerned>): Promise<Choices> {
  const [unclear, ...others] = choices.unclear;
  switch (action) {
    case 'anonymous':
      return { ...choices, anonymous: !choices.anonymous };
    case 'global':
      return { ...choices, globalOnly: !choices.globalOnly };
    case 'kinds':
      return { ...choices, menu: 'kind' };
    case 'countries':
      return { ...choices, menu: 'country' };
    case 'person':
      return isFull(choices) ? choices : { ...choices, menu: 'person' };
    case 'noperson':
      return { ...choices, concerned: [], unclear: [], withoutPerson: true, menu: 'main' };
    case 'written':
    case 'match': {
      const person = unclear === undefined ? undefined : action === 'written' ? await written(unclear.name) : unclear.matches[Number(value)];
      return person === undefined ? choices : withPerson({ ...choices, unclear: others }, person);
    }
    default:
      return {
        ...choices,
        kind: CASE_KINDS.find((kind) => action === 'kind' && kind === value) ?? choices.kind,
        country: CASE_COUNTRIES.find((country) => action === 'country' && country === value) ?? choices.country,
        menu: 'main',
      };
  }
}

export const noReaderLine = ({ concerned }: Choices): string => (concerned.length === 0 ? copy.noReader : copy.noReaderWithNames);

/** The case as it goes to the store; the same values the card shows. */
export const factsOf = ({ kind, country, body, globalOnly, concerned }: Pick<Choices, 'kind' | 'country' | 'body' | 'globalOnly' | 'concerned'>): NewCase => ({
  kind,
  country,
  body,
  globalOnly,
  subjects: concerned.flatMap(({ subjects }) => subjects),
  // All names or none: beside ids alone the readers could not tell a person the sender chose from one a written name only may mean.
  subjectNames: concerned.some(({ nameTravels }) => nameTravels) ? concerned.map(({ name }) => name) : [],
});

/** `seenBy` names the readers and is null when there is none; only the main menu shows them. */
export function drawCard(id: string, choices: Choices, seenBy: string | null, note?: string): { text: string; keyboard: InlineKeyboard } {
  const data = (action: string, value?: string | number): string => `fb:${id}:${action}${value === undefined ? '' : `:${value}`}`;
  const { buttons } = copy;
  const keyboard = new InlineKeyboard();
  const persons = choices.concerned.length === 0 ? copy.nobody : choices.concerned.map(({ name }) => name).join(', ');
  const head = [`<b>${KIND_LABELS[choices.kind]}</b> · ${COUNTRY_LABELS[choices.country]}`, `Concerns: ${escapeHtml(persons)}`];
  const quoted = `<blockquote expandable>${escapeHtml(choices.body)}</blockquote>`;
  switch (menuOf(choices)) {
    case 'kind':
      for (const kind of CASE_KINDS) keyboard.text(KIND_LABELS[kind], data('kind', kind)).row();
      return { text: [...head, quoted].join('\n'), keyboard: keyboard.text(buttons.back, data('main')) };
    case 'country':
      for (const country of CASE_COUNTRIES) keyboard.text(COUNTRY_LABELS[country], data('country', country)).row();
      return { text: [...head, quoted].join('\n'), keyboard: keyboard.text(buttons.back, data('main')) };
    case 'person': {
      const [unclear] = choices.unclear;
      const question = unclear === undefined ? copy.askPerson : unclear.matches.length === 0 ? copy.notFound(unclear.name) : copy.which(unclear.name);
      unclear?.matches.forEach(({ name }, index) => keyboard.text(name, data('match', index)).row());
      if (unclear !== undefined) keyboard.text(buttons.asWritten, data('written')).row();
      keyboard.text(buttons.noPerson, data('noperson')).row().text(buttons.cancel, data('cancel'));
      return { text: [...head, quoted, escapeHtml(question)].join('\n'), keyboard };
    }
    case 'main': {
      const box = (on: boolean): string => (on ? '✅' : '⬜️');
      keyboard.text(buttons.kind, data('kinds')).text(buttons.country, data('countries'));
      if (!isFull(choices)) keyboard.text(buttons.person, data('person'));
      keyboard.row().text(`${box(choices.anonymous)} ${buttons.anonymous}`, data('anonymous')).row();
      keyboard.text(`${box(choices.globalOnly)} ${buttons.globalOnly}`, data('global')).row();
      if (seenBy !== null) keyboard.text(buttons.send, data('send'));
      keyboard.text(buttons.cancel, data('cancel'));
      const seen = seenBy === null ? noReaderLine(choices) : `Seen by: ${escapeHtml(seenBy)}`;
      return { text: [...head, seen, quoted, ...(choices.anonymous ? [copy.chatKeeps] : []), ...(note === undefined ? [] : [note])].join('\n'), keyboard };
    }
  }
}
