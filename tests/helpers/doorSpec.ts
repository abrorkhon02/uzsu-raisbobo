import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// The texts as docs/SPEC.md writes them. Tests compare the bot's output with
// these, so a text that drifts from the spec fails a test.

const spec = readFileSync(resolve(process.cwd(), 'docs/SPEC.md'), 'utf8');

function specWelcomeTemplate(): string {
  const heading = spec.indexOf('Welcome, HTML');
  const start = spec.indexOf('```\n', heading) + 4;
  const end = spec.indexOf('\n```', start);
  return spec.slice(start, end);
}

/** The numbered variants listed under the line that starts with `label`. */
function specVariants(label: string): string[] {
  const start = spec.indexOf(`\n${label}`);
  if (start < 0) throw new Error(`docs/SPEC.md has no list "${label}"`);
  const variants: string[] = [];
  for (const line of spec.slice(start + 1).split('\n').slice(1)) {
    const match = /^\d+\. `(.+)`$/.exec(line);
    if (match) variants.push(match[1]!);
    else if (variants.length > 0) break;
  }
  return variants;
}

/** Variant `n` (1-based) of a family; the default is the first. */
function variant(label: string, n: number): string {
  const text = specVariants(label)[n - 1];
  if (text === undefined) throw new Error(`docs/SPEC.md has no variant ${n} of "${label}"`);
  return text;
}

/** Placeholder link targets the test bot is configured with; the spec template names them as {LINK_...}. */
export const TEST_LINKS = {
  form: 'https://forms.example/form',
  notion: 'https://notion.example/page',
  infocomTeam: 'https://t.example/+infocom-team',
  operationsTeam: 'https://t.example/+operations',
  infocomContent: 'https://t.example/+infocom-content',
  itTeam: 'https://t.example/+it-team',
} as const;

const fillLinks = (template: string): string =>
  template
    .replaceAll('{LINK_FORM}', TEST_LINKS.form)
    .replaceAll('{LINK_NOTION}', TEST_LINKS.notion)
    .replaceAll('{LINK_INFOCOM_TEAM}', TEST_LINKS.infocomTeam)
    .replaceAll('{LINK_OPERATIONS_TEAM}', TEST_LINKS.operationsTeam)
    .replaceAll('{LINK_INFOCOM_CONTENT}', TEST_LINKS.infocomContent)
    .replaceAll('{LINK_IT_TEAM}', TEST_LINKS.itTeam);

const fill = (template: string, mention: string): string => template.replaceAll('{mention}', mention);

export const specWelcome = (mention: string, opening = 1, closing = 1): string =>
  fill(
    fillLinks(specWelcomeTemplate())
      .replace('{opening}', variant('Welcome opening lines:', opening))
      .replace('{closing}', variant('Welcome closing lines:', closing)),
    mention,
  );
export const specThanks = (mention: string, n = 1): string => fill(variant('Thanks line after Done', n), mention);
export const specWelcomeBack = (mention: string, n = 1): string => fill(variant('Welcome back:', n), mention);
export const specReminder = (mention: string, n = 1): string => fill(variant('Reminder:', n), mention);
export const specGoodbye = (name: string, n = 1): string => variant('Goodbye', n).replaceAll('{name}', name);
export const specTombstone = variant('Tombstone', 1);
